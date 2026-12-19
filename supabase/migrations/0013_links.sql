-- First-party measurement: tag event ingestion, short links and their redirects (plan section 10, "Measurement").

-- ---------------------------------------------------------------------------------------------
-- Ingest role. The public event route and the short-link redirect run unauthenticated, so they get a role that can
-- only record tag and redirect events, quarantine malformed ones and read short links. Nothing else.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'ov_ingest') then create role ov_ingest nologin; end if;
end $$;
grant usage on schema ov to ov_ingest;

-- ---------------------------------------------------------------------------------------------
-- Short links. A link's target never changes: a changed destination is a new link, and changing what a live
-- published link points to is a change to published content, which goes through review B (OD-15). No role is
-- granted update or delete; the trigger also refuses a changed target, code or attribution for the table owner.
create table ov.links (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[0-9a-hjkmnp-tv-z]{8}$'), -- see src/measurement/links.ts for the collision analysis
  target_url text not null check (target_url ~ '^https://'),
  work_order_id uuid references ov.work_orders(id),
  campaign_id text, -- the ov_c value the target carries
  asset_id uuid references ov.assets(id),
  placement_id text,
  variant_id text,
  created_at timestamptz not null default ov.now(),
  active boolean not null default true
);
-- One link per work order, asset, placement, variant and target: a retried production step reuses it.
create unique index links_identity on ov.links (work_order_id, coalesce(asset_id::text, ''), coalesce(placement_id, ''), coalesce(variant_id, ''), target_url) where work_order_id is not null;

create or replace function ov.guard_link_target() returns trigger language plpgsql as $$
begin
  if new.target_url is distinct from old.target_url or new.code is distinct from old.code
     or new.work_order_id is distinct from old.work_order_id or new.campaign_id is distinct from old.campaign_id
     or new.asset_id is distinct from old.asset_id or new.placement_id is distinct from old.placement_id
     or new.variant_id is distinct from old.variant_id or new.created_at is distinct from old.created_at then
    raise exception 'a short link''s target and attribution are immutable: a changed destination is a new link';
  end if;
  return new;
end $$;
create trigger links_immutable before update on ov.links for each row execute function ov.guard_link_target();

grant select, insert on ov.links to ov_app;
grant select on ov.links to ov_reconciler, ov_learning, ov_web, ov_monitor, ov_ingest;
alter table ov.links enable row level security;
create policy internal_roles on ov.links to ov_app, ov_reconciler, ov_learning, ov_monitor using (true) with check (true);
create policy web_members on ov.links to ov_web using (ov.web_member()) with check (ov.web_member());
create policy ingest_read on ov.links for select to ov_ingest using (true);

-- ---------------------------------------------------------------------------------------------
-- Raw events. The ingest role may add only tag and redirect events. De-duplication (on conflict (event_id)) needs
-- the event_id column of those events readable; no other column and no other source is.
grant insert on ov.events_raw to ov_ingest;
grant select (event_id) on ov.events_raw to ov_ingest;
create policy ingest_insert on ov.events_raw for insert to ov_ingest with check (source in ('tag', 'redirect'));
create policy ingest_dedupe on ov.events_raw for select to ov_ingest using (source in ('tag', 'redirect'));

-- Tag events are turned into visits by the tag_visits job, which marks each event once it has been read.
alter table ov.events_raw add column processed_at timestamptz;
grant update (processed_at) on ov.events_raw to ov_reconciler;
create index events_raw_tag_pending on ov.events_raw (received_at, id) where source = 'tag' and processed_at is null;
create index events_raw_tag_session on ov.events_raw ((payload->>'session_key')) where source = 'tag';
create index events_raw_tag_page on ov.events_raw ((payload->>'page_event_id')) where source = 'tag';
create index events_raw_source_received on ov.events_raw (source, received_at);
-- A visit's session key can be learnt after the visit is first recorded (consent given after the landing page loaded).
grant update (session_key) on ov.visits to ov_reconciler;

-- Malformed events are quarantined with their reason, never stored as events (brief section 7).
create table ov.events_quarantine (
  id uuid primary key default gen_random_uuid(),
  source text not null,
  received_at timestamptz not null default ov.now(),
  origin text,
  reason text not null,
  body text -- as received, within the route's size cap; null when the body was over the cap
);
create index events_quarantine_received on ov.events_quarantine (received_at);
grant insert on ov.events_quarantine to ov_ingest;
grant select on ov.events_quarantine to ov_app, ov_reconciler, ov_learning, ov_web, ov_monitor;
alter table ov.events_quarantine enable row level security;
create policy internal_roles on ov.events_quarantine to ov_app, ov_reconciler, ov_learning, ov_monitor using (true) with check (true);
create policy web_members on ov.events_quarantine to ov_web using (ov.web_member()) with check (ov.web_member());
create policy ingest_insert on ov.events_quarantine for insert to ov_ingest with check (source in ('tag', 'redirect'));
