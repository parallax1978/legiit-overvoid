-- Legiit context, discovery, production, actions, approvals and receipts.

-- ---------------------------------------------------------------------------------------------
-- Legiit directory: facts with source and date, products, destinations, audiences.
create table ov.facts (
  key text primary key,
  value jsonb not null,
  status text not null check (status in ('verified', 'conflict', 'unverified', 'blocked')),
  sources jsonb not null default '[]', -- [{url, readAt, value}]
  verified_at timestamptz,
  note text
);

create table ov.products (
  id text primary key check (id in ('marketplace', 'command_center', 'legiit_leads', 'courses', 'seller_plus', 'seller_advertising', 'other_verified')),
  name text not null,
  seller_only boolean not null default false,
  verified boolean not null default false,
  url text
);

create table ov.destinations (
  id uuid primary key default gen_random_uuid(),
  url text not null unique,
  final_url text,
  redirect_chain text[] not null default '{}',
  destination_class text not null default 'unknown' check (destination_class in ('buyer', 'seller_only', 'seller_recruitment', 'neutral', 'unknown')),
  destination_group text not null check (destination_group in ('legiit_com', 'legiit_leads', 'other')),
  product text,
  status text not null default 'unknown' check (status in ('healthy', 'failing', 'stale', 'unknown')),
  title text,
  main_offer text,
  primary_ctas jsonb not null default '[]',
  inventory jsonb not null default '{}',
  failure text,
  last_rendered_at timestamptz,
  render_hash text
);
-- The seller-recruitment class can be added by the directory but never removed (OD-10).
create or replace function ov.guard_destination_class() returns trigger language plpgsql as $$
begin
  if old.destination_class = 'seller_recruitment' and new.destination_class <> 'seller_recruitment' then
    raise exception 'a seller-recruitment destination cannot be reclassified';
  end if;
  return new;
end $$;
create trigger destinations_class_guard before update on ov.destinations for each row execute function ov.guard_destination_class();

create table ov.audiences (
  id text primary key,
  name text not null,
  kind text not null check (kind in ('segment', 'list', 'community', 'prospects', 'platform_targeting')),
  intents text[] not null,
  seller_only boolean not null default false,
  verification jsonb not null default '{}', -- {source:'first_party_seller_record', verifiedAt, allMembersVerified}
  provider_ref text,
  created_at timestamptz not null default ov.now()
);

-- ---------------------------------------------------------------------------------------------
-- Discovery: sources, signals, findings, opportunities.
create table ov.sources (
  id text primary key,
  family text not null,
  kind text not null,
  channel text,
  account_id text references ov.accounts(id),
  config jsonb not null default '{}',
  cursor jsonb not null default '{}',
  active boolean not null default true,
  next_run_at timestamptz,
  last_run_at timestamptz,
  last_found_at timestamptz,
  last_error text
);

create table ov.signals (
  id uuid primary key default gen_random_uuid(),
  source_id text not null references ov.sources(id),
  external_id text not null,
  observed_at timestamptz not null,
  payload jsonb not null,
  hash text not null,
  evidence_class text not null default 'live' check (evidence_class in ('live', 'sandbox', 'simulated', 'assisted')),
  unique (source_id, external_id)
);

create table ov.findings (
  id uuid primary key default gen_random_uuid(),
  family text not null,
  signal_ids uuid[] not null,
  kind text not null,
  summary text not null,
  quote text not null,
  url text not null,
  observed_at timestamptz not null,
  baseline jsonb not null default '{}',
  products text[] not null default '{}',
  evidence_strength numeric not null check (evidence_strength between 0 and 1),
  fresh_until timestamptz,
  created_at timestamptz not null default ov.now()
);

create table ov.seller_gate_records (
  id uuid primary key default gen_random_uuid(),
  gate text not null check (gate in ('intake', 'work_order', 'audience', 'send')),
  subject_type text not null,
  subject_id text not null,
  subject_hash text not null,
  rule_version text not null,
  passed boolean not null,
  outcome text not null check (outcome in ('pass', 'retire', 'skip', 'defer')),
  violations jsonb not null default '[]',
  created_at timestamptz not null default ov.now()
);
create index seller_gate_subject on ov.seller_gate_records (subject_type, subject_id, gate);

create table ov.opportunities (
  id uuid primary key default gen_random_uuid(),
  family text not null,
  origin text not null,
  finding_ids uuid[] not null default '{}',
  products text[] not null,
  objective text not null,
  audience_intents text[] not null default '{}',
  angle text not null,
  channel text,
  account_id text references ov.accounts(id),
  destination_url text, -- optional: link-free mentions are first-class
  mention_target text,
  locale text,
  deadline timestamptz,
  next_check_at timestamptz,
  state text not null default 'detected' check (state in ('detected', 'scored', 'selected', 'declined', 'expired', 'acted', 'retired')),
  score jsonb,
  score_value numeric,
  qualifies boolean,
  trial_candidate boolean,
  decision jsonb,
  owner_role text not null,
  intake_gate_id uuid references ov.seller_gate_records(id),
  dedupe_key text unique,
  evidence_class text not null default 'live',
  created_at timestamptz not null default ov.now(),
  updated_at timestamptz not null default ov.now(),
  -- Every opportunity carries evidence (no opportunity without evidence) and passes the intake gate before scoring.
  check (array_length(finding_ids, 1) >= 1 or origin in ('cmo_direction', 'calendar_roll')),
  check (state = 'detected' or state = 'retired' or intake_gate_id is not null),
  check (state not in ('detected', 'scored', 'selected') or next_check_at is not null or deadline is not null)
);

create table ov.missed_windows (
  id uuid primary key default gen_random_uuid(),
  opportunity_id uuid not null references ov.opportunities(id),
  stage text not null,
  reason text not null,
  in_review boolean not null default false, -- expired while waiting for a person: not a defect
  created_at timestamptz not null default ov.now()
);

create table ov.defects (
  id uuid primary key default gen_random_uuid(),
  kind text not null,
  subject text not null,
  detail jsonb not null default '{}',
  regression_case text,
  created_at timestamptz not null default ov.now()
);

-- ---------------------------------------------------------------------------------------------
-- Production: work orders and immutable asset versions.
create table ov.work_orders (
  id uuid primary key default gen_random_uuid(),
  opportunity_id uuid references ov.opportunities(id),
  family text not null,
  channel text not null,
  account_id text references ov.accounts(id),
  kind text not null,
  audience jsonb not null,
  evidence jsonb not null,
  angle text not null,
  destination_url text,
  mention_target text,
  measurement jsonb not null, -- {period, metrics, nextDecisionAt}
  role text not null,
  next_decision_at timestamptz not null,
  state text not null default 'queued' check (state in ('queued', 'producing', 'checking', 'repairing', 'eligible', 'scheduled', 'measuring', 'learning', 'closed', 'retired', 'blocked')),
  input_versions jsonb not null default '{}',
  work_order_gate_id uuid references ov.seller_gate_records(id),
  playbook_version_id uuid,
  is_trial boolean not null default false,
  evidence_class text not null default 'live',
  created_at timestamptz not null default ov.now(),
  updated_at timestamptz not null default ov.now(),
  check (state in ('queued', 'retired', 'blocked') or work_order_gate_id is not null)
);

create table ov.assets (
  id uuid primary key default gen_random_uuid(),
  work_order_id uuid references ov.work_orders(id),
  kind text not null,
  channel text not null,
  derived_from uuid[] not null default '{}', -- inputs: a reply draft's descendants stay replies
  created_at timestamptz not null default ov.now()
);

create table ov.asset_versions (
  id uuid primary key default gen_random_uuid(),
  asset_id uuid not null references ov.assets(id),
  version int not null,
  content jsonb not null,
  content_hash text not null,
  inputs jsonb not null default '{}',
  quality jsonb not null default '{}',
  quality_passed boolean not null default false,
  model_cert_hash text,
  rights jsonb not null default '[]',
  claims text[] not null default '{}',
  created_at timestamptz not null default ov.now(),
  unique (asset_id, version)
);
create or replace function ov.guard_asset_version() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'asset versions are immutable'; end if;
  if new.content is distinct from old.content or new.content_hash <> old.content_hash or new.version <> old.version or new.asset_id <> old.asset_id then
    raise exception 'asset versions are immutable: create a new version';
  end if;
  return new;
end $$;
create trigger asset_versions_immutable before update or delete on ov.asset_versions for each row execute function ov.guard_asset_version();

-- ---------------------------------------------------------------------------------------------
-- Decisions waiting: one entry per item (a conversation reply, a live target, a pitch, a proposal).
-- A newer draft replaces the older one in the same entry; each requirement is tracked separately.
create table ov.decision_items (
  id uuid primary key default gen_random_uuid(),
  item_key text not null, -- e.g. conversation:<id>, live:<asset>, pitch:<id>, proposal:<id>
  title text not null,
  summary text not null,
  preview jsonb not null default '{}', -- exact content, before/after for live changes, recipients, attachments
  state text not null default 'waiting' check (state in ('waiting', 'approved', 'rejected', 'expired', 'superseded', 'sent')),
  current_action_id uuid,
  requested_at timestamptz not null default ov.now(),
  request_count int not null default 1,
  expires_at timestamptz,
  resolved_at timestamptz
);
create unique index decision_items_one_waiting on ov.decision_items (item_key) where state = 'waiting';

create table ov.approval_decisions (
  id uuid primary key default gen_random_uuid(),
  decision_item_id uuid not null references ov.decision_items(id),
  decider_user_id uuid not null references ov.users(id),
  verdict text not null check (verdict in ('approve', 'reject')),
  covers jsonb not null, -- [ApprovalScope]: each requirement scope this decision explicitly covers
  step_up boolean not null default false,
  decided_at timestamptz not null default ov.now(),
  note text
);

-- ---------------------------------------------------------------------------------------------
-- Actions: the outbox. One transaction inserts the action under a unique key; then one provider call.
create table ov.actions (
  id uuid primary key default gen_random_uuid(),
  action_key text not null unique,
  work_order_id uuid references ov.work_orders(id),
  asset_version_id uuid references ov.asset_versions(id),
  channel text not null,
  operation text not null,
  spend_effect text check (spend_effect in ('none', 'reduce_or_stop', 'may_commit_or_increase', 'provider_plan_or_billing')),
  account_id text references ov.accounts(id),
  kind text not null,
  recipients jsonb not null default '[]',
  attachments jsonb not null default '[]',
  live_target jsonb,
  conversation_id uuid,
  payload jsonb not null default '{}',
  content_hash text not null,
  state text not null default 'eligible' check (state in ('eligible', 'pending_review', 'scheduled', 'dispatching', 'submitted', 'uncertain', 'verified', 'delivered_not_public', 'failed', 'unverified', 'declined', 'expired', 'voided', 'retired', 'skipped', 'deferred')),
  requirement_kinds text[] not null default '{}', -- persisted at creation: turning a control off releases none (OD-16)
  decision_item_id uuid references ov.decision_items(id),
  send_gate_id uuid references ov.seller_gate_records(id),
  wake_at timestamptz,
  job_key text,
  attempts int not null default 0,
  dispatch_seq int not null default 0, -- bumped by every dispatch evaluation; keys the next dispatch job
  external_id text,
  public_url text,
  submitted_at timestamptz,
  verified_at timestamptz,
  last_policy jsonb,
  state_reason text,
  evidence_class text not null default 'live' check (evidence_class in ('live', 'sandbox', 'simulated', 'assisted')),
  created_at timestamptz not null default ov.now(),
  updated_at timestamptz not null default ov.now(),
  -- Invariant: every non-terminal state has a wake time, a job, a reconciliation rule or a named decision.
  check (state <> 'pending_review' or decision_item_id is not null),
  check (state not in ('eligible', 'scheduled', 'deferred') or wake_at is not null),
  check (state not in ('dispatching', 'submitted', 'uncertain') or job_key is not null),
  -- No external call without a passed send-gate record for this exact asset version (OD-10).
  check (state not in ('dispatching', 'submitted', 'uncertain', 'verified', 'delivered_not_public', 'unverified') or kind in ('read', 'internal', 'paid_reduce', 'paid_pause') or send_gate_id is not null)
);
create index actions_state_wake on ov.actions (state, wake_at);
create index actions_conversation on ov.actions (conversation_id);

create or replace function ov.guard_action() returns trigger language plpgsql as $$
declare g record;
begin
  -- The send gate must have passed for this exact asset version.
  if new.send_gate_id is not null and (tg_op = 'INSERT' or new.send_gate_id is distinct from old.send_gate_id) then
    select * into g from ov.seller_gate_records where id = new.send_gate_id;
    if not g.passed or g.gate <> 'send' or g.subject_type <> 'asset_version' or g.subject_id <> new.asset_version_id::text then
      raise exception 'send gate % does not cover asset version %', new.send_gate_id, new.asset_version_id;
    end if;
  end if;
  -- Only the reconciler records delivery (plan section 9, item 8).
  if new.state in ('verified', 'delivered_not_public', 'unverified') and (tg_op = 'INSERT' or new.state is distinct from old.state) and current_user <> 'ov_reconciler' then
    raise exception 'only the reconciler can record delivery states (role %)', current_user;
  end if;
  -- Terminal states are final; an unconfirmed action is never retried automatically.
  if tg_op = 'UPDATE' and old.state in ('verified', 'unverified', 'declined', 'expired', 'voided', 'retired', 'skipped') and new.state <> old.state then
    raise exception 'action % is final (%)', old.id, old.state;
  end if;
  new.updated_at := ov.now();
  return new;
end $$;
create trigger actions_guard before insert or update on ov.actions for each row execute function ov.guard_action();

-- One row per requirement on an action. Pending reviews are tracked apart from failures and deliveries.
create table ov.action_requirements (
  action_id uuid not null references ov.actions(id),
  kind text not null,
  scope jsonb not null,
  scope_hash text not null,
  state text not null default 'open' check (state in ('open', 'satisfied', 'rejected', 'void', 'expired')),
  decision_id uuid references ov.approval_decisions(id),
  updated_at timestamptz not null default ov.now(),
  primary key (action_id, kind)
);

-- Receipts: evidence of delivery. Only the reconciler writes verification evidence.
create table ov.receipts (
  id uuid primary key default gen_random_uuid(),
  action_id uuid not null references ov.actions(id),
  kind text not null check (kind in ('submitted', 'provider_confirmed', 'public_verified', 'delivered_not_public', 'private_evidence', 'failed', 'unverified', 'reconcile_probe')),
  evidence jsonb not null,
  external_id text,
  evidence_class text not null check (evidence_class in ('live', 'sandbox', 'simulated', 'assisted')),
  observed_at timestamptz not null default ov.now(),
  recorded_by text not null default current_user
);
create or replace function ov.guard_receipt() returns trigger language plpgsql as $$
begin
  if new.kind in ('public_verified', 'delivered_not_public', 'private_evidence', 'unverified') and current_user <> 'ov_reconciler' then
    raise exception 'only the reconciler records verification evidence';
  end if;
  return new;
end $$;
create trigger receipts_guard before insert on ov.receipts for each row execute function ov.guard_receipt();
create trigger receipts_append_only before update or delete on ov.receipts for each row execute function ov.guard_append_only();
