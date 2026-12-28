-- One agent engine (the owner's order of 28 December 2026, D-125): a marketing lead that makes the strategy, a lead for
-- every channel, and the workers they start. Every run, choice, refusal and lesson is a row. Expand-only.

create table if not exists ov.agent_runs (
  id uuid primary key default gen_random_uuid(),
  role text not null check (role in ('marketing_lead', 'channel_lead', 'worker')),
  channel text,
  goal text not null,
  why text not null default '',
  parent_id uuid references ov.agent_runs (id),
  strategy_version int,
  state text not null default 'queued' check (state in ('queued', 'running', 'done', 'failed', 'stopped')),
  session_id text,
  -- What it was working on last, in a few words, and when it last moved.
  doing text,
  created_at timestamptz not null default ov.now(),
  started_at timestamptz,
  last_seen_at timestamptz,
  finished_at timestamptz,
  -- How often it was told to go on since it last moved, and the error it stopped on.
  nudges int not null default 0,
  report text,
  error text,
  model_calls int not null default 0,
  cost_usd numeric not null default 0,
  evidence_class text not null default 'live'
);
create index if not exists agent_runs_state on ov.agent_runs (state, created_at);
create index if not exists agent_runs_channel on ov.agent_runs (channel, created_at desc);
-- One marketing lead and one lead per channel at a time.
create unique index if not exists agent_runs_one_lead on ov.agent_runs (role, coalesce(channel, '')) where role <> 'worker' and state in ('queued', 'running');

-- The marketing lead's strategy. A change is a new version; the latest one is in force.
create table if not exists ov.agent_strategies (
  version int generated always as identity primary key,
  run_id uuid references ov.agent_runs (id),
  created_at timestamptz not null default ov.now(),
  summary text not null,
  why text not null,
  -- [{key, name, who, reach, whyLegiit, whyCare, spreads, lasts, channels:[{channel, job}], measure}]
  bets jsonb not null,
  stop jsonb not null default '[]',
  turned_down jsonb not null default '[]',
  changed text not null default '',
  evidence_class text not null default 'live'
);

-- What each channel lead chose from the strategy, and what it turned down with the reason.
create table if not exists ov.channel_plans (
  id uuid primary key default gen_random_uuid(),
  channel text not null,
  run_id uuid references ov.agent_runs (id),
  strategy_version int,
  created_at timestamptz not null default ov.now(),
  summary text not null,
  chosen jsonb not null,
  turned_down jsonb not null default '[]',
  evidence_class text not null default 'live'
);
create index if not exists channel_plans_channel on ov.channel_plans (channel, created_at desc);

-- What agents did, saw and learned, read before choosing what is next.
create table if not exists ov.agent_notes (
  id uuid primary key default gen_random_uuid(),
  run_id uuid references ov.agent_runs (id),
  channel text,
  kind text not null check (kind in ('did', 'result', 'lesson', 'fact')),
  text text not null,
  source text,
  created_at timestamptz not null default ov.now(),
  evidence_class text not null default 'live'
);
create index if not exists agent_notes_channel on ov.agent_notes (channel, created_at desc);

-- What one lead tells or asks another.
create table if not exists ov.agent_messages (
  id uuid primary key default gen_random_uuid(),
  run_id uuid references ov.agent_runs (id),
  from_channel text not null,
  to_channel text not null,
  text text not null,
  created_at timestamptz not null default ov.now(),
  read_at timestamptz
);
create index if not exists agent_messages_to on ov.agent_messages (to_channel, created_at desc);

-- What the owner has to connect or decide before a lead can do more. One open row for each thing.
create table if not exists ov.agent_asks (
  key text primary key,
  channel text not null,
  what text not null,
  why text not null,
  steps text not null default '',
  created_at timestamptz not null default ov.now(),
  updated_at timestamptz not null default ov.now(),
  closed_at timestamptz
);

-- Pictures an agent made, before a piece carries them.
create table if not exists ov.agent_images (
  id uuid primary key default gen_random_uuid(),
  run_id uuid references ov.agent_runs (id),
  prompt text not null,
  model_id text not null,
  entry jsonb not null,
  created_at timestamptz not null default ov.now()
);

do $$
declare t text;
begin
  foreach t in array array['agent_runs', 'agent_strategies', 'channel_plans', 'agent_notes', 'agent_messages', 'agent_asks', 'agent_images'] loop
    execute format('alter table ov.%I enable row level security', t);
    execute format('drop policy if exists internal_roles on ov.%I', t);
    execute format('drop policy if exists web_members on ov.%I', t);
    execute format('create policy internal_roles on ov.%I to ov_app, ov_reconciler, ov_learning, ov_monitor using (true) with check (true)', t);
    execute format('create policy web_members on ov.%I to ov_web using (ov.web_member()) with check (ov.web_member())', t);
    execute format('grant select on ov.%I to ov_app, ov_reconciler, ov_learning, ov_monitor, ov_web', t);
    execute format('grant insert, update on ov.%I to ov_app', t);
  end loop;
end $$;

-- What used to decide ends here. Sources that only fed ideas stop reading; the ones that measure keep reading. Ideas
-- that code picked and nobody started are retired. Finished drafts, results, and who was written to or opted out stay.
update ov.sources set active = false
  where kind not in ('bing.queries', 'gsc.pages', 'blog.inventory', 'discourse.topics', 'legiit.render', 'legiit.sitemap', 'site.pages', 'ops.health', 'tools.prices', 'youtube.own', 'results.review');
update ov.jobs set state = 'cancelled', updated_at = ov.now()
  where state in ('queued', 'deferred') and (class in ('select', 'strategy', 'campaign_plan')
    or (class = 'discover' and payload->>'sourceId' in (select id::text from ov.sources where not active)));
update ov.opportunities set state = 'retired', updated_at = ov.now(), decision = coalesce(decision, '{}'::jsonb) || '{"reason": "the agents choose the work now (D-125)"}'::jsonb
  where state in ('detected', 'scored');
-- A type of work is no longer shut off when its usage jumps.
update ov.job_class_isolation set released_at = ov.now() where released_at is null;

-- The marketing lead makes the strategy now; the old scheduled strategy job is gone.
delete from ov.schedules where job_class in ('strategy', 'select', 'campaign_plan', 'market_study', 'campaign_ideas');
