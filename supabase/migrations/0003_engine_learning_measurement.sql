-- Engine, learning, measurement, contacts, conversations, paid path, exceptions.

-- ---------------------------------------------------------------------------------------------
-- One scheduling authority: the jobs table (plan section 9, item 3).
create table ov.jobs (
  id uuid primary key default gen_random_uuid(),
  key text not null unique, -- duplicate-prevention key
  class text not null,
  payload jsonb not null default '{}',
  state text not null default 'queued' check (state in ('queued', 'running', 'succeeded', 'failed', 'deferred', 'dead', 'cancelled')),
  fairness_key text not null default 'default', -- channel or family, for fair claiming
  due_at timestamptz not null,
  lease_no int not null default 0, -- fencing token: every write carries it
  lease_until timestamptz,
  attempts int not null default 0,
  last_error text,
  defer_reason text,
  wake_condition text,
  result jsonb,
  evidence_class text not null default 'live',
  created_at timestamptz not null default ov.now(),
  updated_at timestamptz not null default ov.now(),
  check (state <> 'running' or lease_until is not null),
  check (state <> 'deferred' or wake_condition is not null or due_at is not null)
);
create index jobs_due on ov.jobs (state, due_at);
create index jobs_lease on ov.jobs (state, lease_until);

create table ov.job_runs (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references ov.jobs(id),
  lease_no int not null,
  started_at timestamptz not null,
  finished_at timestamptz,
  outcome text,
  error text,
  usage jsonb not null default '{}', -- {events, inputTokens, outputTokens, renderSeconds, providerCalls}
  executor text not null default 'durable'
);

create table ov.schedules (
  id text primary key, -- e.g. report_daily, calendar_roll
  job_class text not null,
  choice_key text not null, -- the operating choice that sets its cadence
  next_due_at timestamptz not null,
  active boolean not null default true
);

create table ov.heartbeats (
  name text primary key, -- 'tick', 'monitor', 'recovery'
  at timestamptz not null,
  detail jsonb not null default '{}'
);

create table ov.incidents (
  id uuid primary key default gen_random_uuid(),
  kind text not null, -- pulse_missing, starvation, database_unreachable, monitor_missing, channel_degraded, usage_outlier
  scope text not null,
  opened_at timestamptz not null default ov.now(),
  closed_at timestamptz,
  detail jsonb not null default '{}',
  repeats int not null default 0
);
create unique index incidents_one_open on ov.incidents (kind, scope) where closed_at is null;

create table ov.alert_outbox (
  id uuid primary key default gen_random_uuid(),
  incident_id uuid references ov.incidents(id),
  exception_id uuid,
  destination text not null,
  payload jsonb not null,
  state text not null default 'pending' check (state in ('pending', 'sent', 'confirmed', 'failed')),
  attempts int not null default 0,
  next_attempt_at timestamptz not null default ov.now(),
  created_at timestamptz not null default ov.now(),
  confirmed_at timestamptz,
  confirmation text
);

create table ov.recovery_requests (
  id bigserial primary key,
  requested_at timestamptz not null default ov.now(),
  reason text not null,
  handled_at timestamptz,
  http_request_id bigint
);

-- ---------------------------------------------------------------------------------------------
-- Operating choices (OD-20 to OD-23): versioned with their basis. Simulation never writes production records.
create table ov.operating_choices (
  id uuid primary key default gen_random_uuid(),
  key text not null,
  scope text not null,
  version int not null,
  value jsonb not null,
  unit text not null,
  status text not null check (status in ('verified', 'trial', 'labelled_assumption')),
  basis jsonb not null,
  method text not null check (length(method) > 0),
  change_trigger text not null check (length(change_trigger) > 0),
  rationale text not null check (length(rationale) > 0),
  uncertainty text not null,
  applicability text not null,
  trial jsonb,
  evidence_class text not null check (evidence_class in ('live', 'sandbox', 'simulated', 'assisted')),
  created_at timestamptz not null default ov.now(),
  created_by text not null,
  superseded_at timestamptz,
  unique (key, scope, version),
  check (status <> 'trial' or trial is not null)
);
create unique index operating_choices_current on ov.operating_choices (key, scope) where superseded_at is null;

create table ov.scoring_models (
  version int primary key,
  model jsonb not null,
  created_at timestamptz not null default ov.now(),
  evidence jsonb not null default '[]'
);

-- Playbooks and roles are data, versioned and immutable.
create table ov.playbooks (
  id text primary key,
  family text not null,
  name text not null
);
create table ov.playbook_versions (
  id uuid primary key default gen_random_uuid(),
  playbook_id text not null references ov.playbooks(id),
  version int not null,
  definition jsonb not null,
  status text not null check (status in ('active', 'trial', 'rolled_back', 'retired', 'candidate')),
  rollout_share numeric not null default 1 check (rollout_share between 0 and 1),
  rollback_trigger jsonb not null default '{}',
  evidence jsonb not null default '[]',
  parent_version_id uuid references ov.playbook_versions(id),
  created_at timestamptz not null default ov.now(),
  unique (playbook_id, version)
);

create table ov.roles (
  id text primary key,
  name text not null,
  kind text not null check (kind in ('lead', 'specialist', 'reviewer', 'extractor', 'classifier'))
);
create table ov.role_versions (
  id uuid primary key default gen_random_uuid(),
  role_id text not null references ov.roles(id),
  version int not null,
  instructions text not null,
  model_config jsonb not null,
  tool_allowlist text[] not null default '{}',
  input_schema jsonb not null,
  output_schema jsonb not null,
  quality_bar jsonb not null default '{}',
  time_limit_seconds int not null,
  hash text not null,
  created_at timestamptz not null default ov.now(),
  unique (role_id, version)
);

create table ov.lessons (
  id uuid primary key default gen_random_uuid(),
  scope text not null,
  statement text not null,
  evidence jsonb not null,
  status text not null default 'active' check (status in ('active', 'expired', 'rolled_back', 'superseded')),
  applied_count int not null default 0,
  created_at timestamptz not null default ov.now(),
  expires_at timestamptz not null
);
create table ov.lesson_applications (
  lesson_id uuid not null references ov.lessons(id),
  work_order_id uuid not null references ov.work_orders(id),
  applied_at timestamptz not null default ov.now(),
  primary key (lesson_id, work_order_id)
);

create table ov.experiments (
  id uuid primary key default gen_random_uuid(),
  hypothesis text not null,
  arms jsonb not null,
  metric text not null,
  min_sample int not null,
  state text not null default 'running' check (state in ('running', 'decided', 'abandoned')),
  started_at timestamptz not null default ov.now(),
  decision_at timestamptz,
  result jsonb
);

-- ---------------------------------------------------------------------------------------------
-- Measurement. Raw and filtered events with reasons; versioned metric definitions.
create table ov.metric_definitions (
  metric text not null,
  version int not null,
  definition jsonb not null,
  created_at timestamptz not null default ov.now(),
  primary key (metric, version)
);

create table ov.events_raw (
  id uuid primary key default gen_random_uuid(),
  event_id text not null unique, -- de-duplication
  source text not null,
  received_at timestamptz not null default ov.now(),
  payload jsonb not null
);

create table ov.visits (
  event_id text primary key references ov.events_raw(event_id),
  occurred_at timestamptz not null,
  session_key text,
  filter_reason text check (filter_reason in ('bot', 'staff', 'preview', 'synthetic', 'link_scanner', 'prefetch')),
  measurable boolean not null,
  qualified boolean not null,
  destination_group text not null check (destination_group in ('legiit_com', 'legiit_leads', 'other')),
  visitor_status text not null check (visitor_status in ('new', 'returning', 'unknown')), -- from the visit's own evidence
  seller_status text not null default 'unknown' check (seller_status in ('verified_existing_seller', 'not_seller', 'unknown')),
  campaign_id text,
  asset_id uuid,
  placement_id text,
  variant_id text,
  action_id uuid references ov.actions(id),
  landing_url text,
  metric_version int not null,
  evidence_class text not null check (evidence_class in ('live', 'sandbox', 'simulated', 'assisted'))
);

create table ov.outcomes (
  id uuid primary key default gen_random_uuid(),
  event_id text unique,
  type text not null,
  registration_type text check (registration_type in ('buyer', 'seller', 'unknown')),
  excluded boolean not null, -- seller registrations, recruitment leads, first listings, unclear registrations (OD-11)
  action_id uuid references ov.actions(id),
  campaign_id text,
  occurred_at timestamptz not null,
  value jsonb not null default '{}',
  evidence_class text not null
);

create table ov.awareness (
  id uuid primary key default gen_random_uuid(),
  outlet text not null,
  url text not null unique,
  verified_at timestamptz not null,
  relevance numeric not null,
  locale text,
  campaign_id text,
  action_id uuid references ov.actions(id),
  evidence_class text not null
);

create table ov.action_metrics (
  action_id uuid not null references ov.actions(id),
  metric text not null,
  observed_at timestamptz not null,
  age_hours numeric not null,
  value numeric, -- null = not reported (unknown, never zero)
  source text not null,
  evidence_class text not null,
  primary key (action_id, metric, observed_at)
);

create table ov.metrics_daily (
  day date not null,
  metric text not null,
  scope text not null,
  value numeric,
  unit text not null,
  evidence_class text not null,
  source text not null,
  primary key (day, metric, scope, evidence_class)
);

create table ov.costs (
  id uuid primary key default gen_random_uuid(),
  provider text not null,
  category text not null check (category in ('hosting', 'database', 'workflow', 'model', 'render', 'api', 'email', 'ad_spend', 'other')),
  amount_minor bigint, -- null = unknown
  currency text not null default 'USD',
  usage jsonb not null default '{}',
  period_start timestamptz not null,
  period_end timestamptz not null,
  basis text not null check (basis in ('provider_report', 'estimate')),
  job_class text,
  created_at timestamptz not null default ov.now()
);

-- ---------------------------------------------------------------------------------------------
-- Contacts (own schema), suppressions, conversations and sequences.
create table ov_contacts.contacts (
  id uuid primary key default gen_random_uuid(),
  email text,
  handle text,
  name text,
  organization text,
  source text not null, -- where the contact came from (first-party list, public page url)
  country text,
  eligibility jsonb not null default '{}', -- {status:'eligible'|'not_established', basis, checkedAt}
  seller_status text not null default 'unknown' check (seller_status in ('verified_existing_seller', 'not_seller', 'unknown')),
  customer_status text not null default 'unknown' check (customer_status in ('existing_customer', 'not_customer', 'unknown')),
  created_at timestamptz not null default ov.now(),
  unique (email)
);
create table ov_contacts.suppressions (
  address text primary key, -- lower-cased email or handle
  reason text not null check (reason in ('opt_out', 'unsubscribe', 'complaint', 'bounce', 'manual', 'legal')),
  source text not null,
  at timestamptz not null default ov.now()
);

create table ov.conversations (
  id uuid primary key default gen_random_uuid(),
  channel text not null,
  account_id text references ov.accounts(id),
  contact_id uuid references ov_contacts.contacts(id),
  handle text,
  external_thread_id text,
  state text not null default 'open' check (state in ('open', 'stopped', 'closed')),
  routed_to text, -- 'support' for refunds, disputes and selling questions
  last_inbound_at timestamptz,
  created_at timestamptz not null default ov.now(),
  unique (channel, external_thread_id)
);
create table ov.inbound_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references ov.conversations(id),
  external_id text not null unique,
  received_at timestamptz not null,
  body text not null, -- raw external text: only tool-less extraction roles read it
  classification jsonb,
  evidence_class text not null
);
create table ov.sequences (
  id uuid primary key default gen_random_uuid(),
  kind text not null, -- cold_outreach, partner, pr, creator, podcast_pitch
  contact_id uuid references ov_contacts.contacts(id),
  account_id text references ov.accounts(id),
  conversation_id uuid references ov.conversations(id),
  opportunity_id uuid references ov.opportunities(id),
  state text not null default 'active' check (state in ('active', 'stopped', 'completed')),
  step int not null default 0,
  next_at timestamptz,
  stopped_reason text,
  created_at timestamptz not null default ov.now(),
  check (state <> 'active' or next_at is not null)
);

-- ---------------------------------------------------------------------------------------------
-- Paid path (OD-27).
create table ov.paid_proposals (
  id uuid primary key default gen_random_uuid(),
  platform text not null,
  account_id text references ov.accounts(id),
  state text not null default 'draft' check (state in ('draft', 'waiting', 'approved', 'launched', 'declined', 'lapsed', 'superseded')),
  merged_into uuid references ov.paid_proposals(id),
  created_at timestamptz not null default ov.now()
);
create table ov.paid_proposal_versions (
  id uuid primary key default gen_random_uuid(),
  proposal_id uuid not null references ov.paid_proposals(id),
  version int not null,
  spec jsonb not null, -- campaign, placements, targeting, creative, bids, schedule
  max_total_minor bigint not null check (max_total_minor > 0),
  reserve_minor bigint not null check (reserve_minor >= 0),
  currency text not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  evidence jsonb not null,
  hash text not null,
  created_at timestamptz not null default ov.now(),
  unique (proposal_id, version),
  check (reserve_minor < max_total_minor and ends_at > starts_at)
);
create table ov.managed_campaigns (
  id uuid primary key default gen_random_uuid(),
  platform text not null,
  account_id text references ov.accounts(id),
  external_campaign_id text not null,
  origin text not null check (origin in ('created', 'handed_over')),
  shared_budget boolean not null,
  portfolio_bidding boolean not null,
  approved_version_id uuid references ov.paid_proposal_versions(id),
  state text not null check (state in ('paused_created', 'active', 'paused_by_system', 'ended')),
  spend_minor bigint,
  spend_reported_at timestamptz,
  unique (platform, external_campaign_id)
);
-- An approval is used up in the same transaction that records the launch: at most one launch per approval.
create table ov.spend_reservations (
  id uuid primary key default gen_random_uuid(),
  proposal_version_id uuid not null references ov.paid_proposal_versions(id),
  decision_id uuid not null unique references ov.approval_decisions(id),
  consumed_at timestamptz not null default ov.now(),
  launch_action_id uuid unique references ov.actions(id)
);

-- ---------------------------------------------------------------------------------------------
-- Exceptions (sent once), shared instructions, CMO directions, reports.
create table ov.exceptions (
  id uuid primary key default gen_random_uuid(),
  kind text not null,
  scope text not null,
  summary text not null,
  tried jsonb not null default '[]',
  if_no_answer text not null,
  smallest_fix text,
  state text not null default 'open' check (state in ('open', 'resolved', 'superseded')),
  created_at timestamptz not null default ov.now(),
  resolved_at timestamptz
);
create unique index exceptions_one_open on ov.exceptions (kind, scope) where state = 'open';

create table ov.shared_instructions (
  id uuid primary key default gen_random_uuid(),
  scope text not null, -- 'global', 'family:<id>', 'channel:<id>'
  text text not null,
  structured jsonb not null default '{}',
  created_by uuid not null references ov.users(id),
  created_at timestamptz not null default ov.now(),
  active boolean not null default true
);
create table ov.cmo_directions (
  id uuid primary key default gen_random_uuid(),
  text text not null,
  structured jsonb not null,
  created_by uuid not null references ov.users(id),
  created_at timestamptz not null default ov.now(),
  status text not null default 'active' check (status in ('active', 'done', 'withdrawn'))
);
create table ov.reports (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('daily', 'weekly', 'exception')),
  period_start timestamptz not null,
  period_end timestamptz not null,
  body jsonb not null,
  material boolean not null,
  sent_at timestamptz,
  created_at timestamptz not null default ov.now(),
  unique (kind, period_start)
);
