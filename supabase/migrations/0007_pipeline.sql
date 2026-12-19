-- Pipeline fields: what kind of work an opportunity leads to, the exact operation and form a work order produces,
-- the variant it tests, and structured lesson preferences that the learning rules write and new work applies.

alter table ov.opportunities add column work_kind text not null default 'original'
  check (work_kind in ('original', 'newsletter', 'return_campaign', 'cold_outreach', 'follow_up', 'reply', 'requested_item', 'modify_published', 'paid_launch', 'paid_reduce', 'paid_pause', 'purchase', 'internal', 'ticket'));
alter table ov.opportunities add column meta jsonb not null default '{}';
alter table ov.opportunities add column components jsonb not null default '{}';

alter table ov.findings add column meta jsonb not null default '{}';
alter table ov.findings add column source_id text references ov.sources(id);
alter table ov.findings add column dedupe_key text unique;

alter table ov.work_orders add column operation text;
alter table ov.work_orders add column form text;
alter table ov.work_orders add column action_kind text;
alter table ov.work_orders add column variant jsonb not null default '{}';
alter table ov.work_orders add column meta jsonb not null default '{}';
alter table ov.work_orders add column products text[] not null default '{}';
alter table ov.work_orders add column objective text;
alter table ov.work_orders add column audience_gate_id uuid references ov.seller_gate_records(id);

-- Structured lesson: which arm of which dimension to prefer, for which scope. Statement stays human-readable.
alter table ov.lessons add column dimension text;
alter table ov.lessons add column prefer jsonb;
alter table ov.lessons add column metric text;
alter table ov.lessons add column baseline jsonb not null default '{}';
alter table ov.lessons add column evidence_class text not null default 'live';
alter table ov.lessons add column rollback_trigger jsonb not null default '{}';
alter table ov.lessons add column playbook_version_id uuid references ov.playbook_versions(id);

-- SEO and developer tickets (URL-level), written by families 04, 05 and 08 for Legiit developers.
create table ov.tickets (
  id uuid primary key default gen_random_uuid(),
  family text not null,
  url text not null,
  kind text not null,
  detail jsonb not null,
  state text not null default 'open' check (state in ('open', 'resolved', 'wont_fix')),
  dedupe_key text not null unique,
  created_at timestamptz not null default ov.now(),
  resolved_at timestamptz
);
grant select, insert, update on ov.tickets to ov_app;
grant select on ov.tickets to ov_reconciler, ov_learning, ov_web, ov_monitor;
alter table ov.tickets enable row level security;
create policy internal_roles on ov.tickets to ov_app, ov_reconciler, ov_learning, ov_monitor using (true) with check (true);
create policy web_members on ov.tickets to ov_web using (ov.web_member()) with check (ov.web_member());

-- The learning role writes lessons and playbook versions; it may not touch priorities, review controls, approvals,
-- suppressions, metric definitions or campaign limits (no grants exist for those).
grant insert, update on ov.lessons, ov.playbook_versions, ov.playbooks, ov.experiments to ov_learning;
grant insert on ov.scoring_models to ov_learning;

-- Production records which lessons a work order applied (the learning role judges the change from these).
grant insert on ov.lesson_applications to ov_app;
-- Measurement rounds are scheduled by the reconciler role; the learning role reads everything it judges.
grant insert, update on ov.playbooks to ov_learning;
-- Lists and segments belong to the account that holds them (an email provider account, an ad account).
alter table ov.audiences add column account_id text references ov.accounts(id);
-- The rolling 30-day calendar is stored nightly as a report row (what is scheduled, waiting and due for a check).
alter table ov.reports drop constraint reports_kind_check;
alter table ov.reports add constraint reports_kind_check check (kind in ('daily', 'weekly', 'exception', 'calendar'));
-- Outreach sequences carry the pitch they continue, the family that opened them and when they stopped.
alter table ov.sequences
  add column stopped_at timestamptz,
  add column family text,
  add column first_action_id uuid references ov.actions(id),
  add column meta jsonb not null default '{}';
-- Visit ingestion runs as the reconciler role: measurement is recorded apart from the workers that produce work.
grant insert on ov.events_raw to ov_reconciler;
-- A job class whose usage runs far outside its own measured range is isolated (not paused: a pause is a person's
-- deliberate act). An operator releases it from the dashboard; everything else keeps running meanwhile.
create table ov.job_class_isolation (
  job_class text primary key,
  isolated_at timestamptz not null,
  reason text not null,
  released_at timestamptz,
  released_by uuid references ov.users(id)
);
grant select, insert on ov.job_class_isolation to ov_app;
grant select on ov.job_class_isolation to ov_reconciler, ov_learning, ov_monitor;
grant select, update on ov.job_class_isolation to ov_web;
alter table ov.job_class_isolation enable row level security;
create policy internal_roles on ov.job_class_isolation to ov_app, ov_reconciler, ov_learning, ov_monitor using (true) with check (true);
create policy web_members on ov.job_class_isolation to ov_web using (ov.web_member()) with check (ov.web_member());
