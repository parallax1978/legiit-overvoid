-- Marketing intelligence (D-070): the strategy the virtual CMO keeps, the campaigns it proposes from it and the
-- assignments it prepares for people.
--
-- A strategy is written by the marketing lead role from the evidence on record (what prospective customers wrote, what
-- Legiit's own pages say about each product, measured search demand, what is connected). Each version is kept: the
-- newest one directs research, the briefs writers work from and the campaigns that are prepared. A campaign is a
-- proposal planned from one of its themes; its pieces are ordinary opportunities, so every existing check, review and
-- approval applies to them. A team task is work only a person can do, written so it can be handed over as it is.

create table ov.strategies (
  id uuid primary key default gen_random_uuid(),
  version int not null unique check (version > 0),
  -- The marketing lead's answer (src/roles/specs.ts CmoOut): summary, positioning, audiences, themes, research,
  -- needs, campaign seeds and what changed.
  body jsonb not null,
  -- What it was written from, by id: evidence findings, facts, search rows, channels, directions. For drill-down.
  inputs jsonb not null default '{}',
  -- A hash of those inputs: the same evidence is never paid for twice.
  input_hash text not null,
  -- Why this version was written: 'first', 'owner asked', 'evidence changed', 'weekly review'.
  reason text not null check (length(reason) between 1 and 400),
  role_run_id uuid references ov.role_runs(id),
  evidence_class text not null default 'live' check (evidence_class in ('live', 'sandbox', 'simulated', 'assisted')),
  created_at timestamptz not null default ov.now()
);
create index strategies_latest on ov.strategies (version desc);

create table ov.campaigns (
  id uuid primary key default gen_random_uuid(),
  key text not null unique check (key ~ '^[a-z0-9][a-z0-9_-]{0,79}$'),
  strategy_id uuid not null references ov.strategies(id),
  product text not null,
  title text not null check (length(title) between 1 and 200),
  -- proposed: planned, its pieces are being written. ready: every piece is written or was turned down by the editor.
  -- approved / declined: a person decided. closed: finished or replaced.
  state text not null default 'proposed' check (state in ('proposed', 'ready', 'approved', 'declined', 'closed')),
  -- The seed the strategy named (theme, why now) and the planner's proposal (src/roles/specs.ts PlannerOut).
  seed jsonb not null,
  proposal jsonb not null,
  -- What the proposal was planned from, by id (evidence, facts, search rows), for drill-down.
  inputs jsonb not null default '{}',
  role_run_id uuid references ov.role_runs(id),
  decided_by uuid references ov.users(id),
  decided_at timestamptz,
  decision_note text check (decision_note is null or length(decision_note) <= 2000),
  evidence_class text not null default 'live' check (evidence_class in ('live', 'sandbox', 'simulated', 'assisted')),
  created_at timestamptz not null default ov.now(),
  updated_at timestamptz not null default ov.now()
);
create index campaigns_recent on ov.campaigns (created_at desc);

-- An assignment for a person: what is wrong or possible, the evidence, why it matters, exact steps, links, who should
-- do it, what should come of it and how to tell it is done. One row per thing to do (key), so the same need is never
-- asked for twice; a need that goes away closes its task.
create table ov.team_tasks (
  id uuid primary key default gen_random_uuid(),
  key text not null unique check (length(key) between 1 and 200),
  title text not null check (length(title) between 1 and 200),
  department text not null check (department in ('owner', 'developer', 'marketer', 'writer', 'designer', 'other')),
  state text not null default 'open' check (state in ('open', 'assigned', 'done', 'verified', 'dismissed')),
  -- Who has it: a name as the owner typed it, and the member when it is one of Overvoid's own users.
  assignee text check (assignee is null or length(assignee) <= 120),
  assignee_user uuid references ov.users(id),
  -- What doing it is worth, for ordering (higher first), with what the figure is and where it comes from. Null: unknown.
  value numeric,
  value_basis text not null default '' check (length(value_basis) <= 400),
  -- { problem, evidence: [{text, url?}], importance, instructions: [..], urls: [{label, url}], expected, criteria: [..],
  --   unlocks, meanwhile }
  body jsonb not null,
  -- Where it came from: { kind: 'blocker' | 'ticket_group' | 'handoff' | 'measurement_gap' | 'editorial_brief' |
  -- 'campaign' | 'strategy', ref }
  source jsonb not null default '{}',
  -- How Overvoid can check it was done: { kind: 'none' | 'integration' | 'grant' | 'page' | 'tickets' | 'fact', ... }
  verify jsonb not null default '{"kind":"none"}',
  -- The last automatic check: { at, ok, detail }
  verification jsonb,
  completed_by uuid references ov.users(id),
  completed_at timestamptz,
  evidence_class text not null default 'live' check (evidence_class in ('live', 'sandbox', 'simulated', 'assisted')),
  created_at timestamptz not null default ov.now(),
  updated_at timestamptz not null default ov.now()
);
create index team_tasks_open on ov.team_tasks (state, value desc nulls last, created_at);

grant select on ov.strategies, ov.campaigns, ov.team_tasks to ov_app, ov_reconciler, ov_learning, ov_monitor, ov_web;
grant insert, update on ov.strategies, ov.campaigns, ov.team_tasks to ov_app;
grant update on ov.campaigns, ov.team_tasks to ov_web;
do $$
declare t text;
begin
  foreach t in array array['strategies', 'campaigns', 'team_tasks'] loop
    execute format('alter table ov.%I enable row level security', t);
    execute format('create policy internal_roles on ov.%I to ov_app, ov_reconciler, ov_learning, ov_monitor using (true) with check (true)', t);
    execute format('create policy web_members on ov.%I to ov_web using (ov.web_member()) with check (ov.web_member())', t);
  end loop;
end $$;

-- A person decides a campaign as they review other work; anyone with a working role can take, finish or dismiss a task.
create trigger web_guard before insert or update or delete on ov.campaigns for each row execute function ov.guard_web_write('reviewer', 'dashboard');
create trigger web_guard before insert or update or delete on ov.team_tasks for each row execute function ov.guard_web_write('reviewer,operator,instruction_editor,purchase_approver', 'dashboard');

-- The dashboard changes only a campaign's decision and a task's handling, never what Overvoid wrote in them.
create function ov.web_changes_decision_only() returns trigger language plpgsql set search_path = '' as $$
begin
  if current_user <> 'ov_web' then return new; end if;
  if tg_table_name = 'campaigns' then
    if (new.key, new.strategy_id, new.product, new.title, new.seed, new.proposal, new.inputs, new.role_run_id, new.evidence_class, new.created_at)
       is distinct from (old.key, old.strategy_id, old.product, old.title, old.seed, old.proposal, old.inputs, old.role_run_id, old.evidence_class, old.created_at) then
      raise exception 'only a campaign''s decision can be changed from the dashboard';
    end if;
  else
    if (new.key, new.title, new.department, new.value, new.value_basis, new.body, new.source, new.verify, new.verification, new.evidence_class, new.created_at)
       is distinct from (old.key, old.title, old.department, old.value, old.value_basis, old.body, old.source, old.verify, old.verification, old.evidence_class, old.created_at) then
      raise exception 'only who has a task and whether it is done can be changed from the dashboard';
    end if;
  end if;
  return new;
end $$;
create trigger web_decision_only before update on ov.campaigns for each row execute function ov.web_changes_decision_only();
create trigger web_decision_only before update on ov.team_tasks for each row execute function ov.web_changes_decision_only();

-- Approve before publishing (Chris, 2026-12-25; D-073): the owner's option to have a person approve every original
-- piece before it is published or sent. It works like reviews A and B (owner-only switch, audited, a missing row is
-- off) and adds to them; it replaces nothing. It starts ON in the production install, where Chris asked that nothing be
-- published automatically during this work, and off everywhere else, so ordinary original work still runs under the
-- standing permissions (owner decision 13) unless the owner asks for this.
alter table ov.review_controls drop constraint review_controls_control_check;
alter table ov.review_controls add constraint review_controls_control_check check (control in ('review_a', 'review_b', 'review_o'));
-- OD-23: simulated and sandbox rows never enter the production database (0033). The three tables above carry an
-- evidence class, so each gets the same guard as every other table that does.
drop trigger if exists production_evidence on ov.strategies;
create trigger production_evidence before insert or update of evidence_class on ov.strategies for each row execute function ov.guard_production_evidence();
drop trigger if exists production_evidence on ov.campaigns;
create trigger production_evidence before insert or update of evidence_class on ov.campaigns for each row execute function ov.guard_production_evidence();
drop trigger if exists production_evidence on ov.team_tasks;
create trigger production_evidence before insert or update of evidence_class on ov.team_tasks for each row execute function ov.guard_production_evidence();

alter table ov.review_controls disable trigger review_controls_guard;
insert into ov.review_controls (control, enabled)
  values ('review_o', exists (select 1 from ov.env_identity where name = 'production'))
  on conflict (control) do nothing;
alter table ov.review_controls enable trigger review_controls_guard;
