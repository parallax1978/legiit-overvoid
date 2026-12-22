-- Web search as a discovery source, and what each provider call actually cost (D-054).

-- When the search engine dated the page, and its title, travel with a found page to its reader.
alter table ov.found_pages add column published_at timestamptz;
alter table ov.found_pages add column title text;

-- The exact charge the model provider reports for a call, where it reports one (null: not reported, priced from the
-- recorded rates instead), with the provider's own id for reconciliation.
alter table ov.role_runs add column cost_usd numeric(14, 8);
alter table ov.role_runs add column generation_id text;

-- Provider calls that are billed on their own and are not role runs: web searches, the CMO chat, media generation.
create table ov.provider_charges (
  id bigint generated always as identity primary key,
  at timestamptz not null default ov.now(),
  provider text not null,                       -- who bills it, e.g. ai_gateway
  kind text not null check (kind in ('search', 'chat', 'media', 'other')),
  purpose text not null default 'live' check (purpose in ('live', 'gate', 'evaluation')),
  model_id text,
  reference text,                               -- the provider's own id for the call
  cost_usd numeric(14, 8),                      -- null: the provider reported none
  usage jsonb not null default '{}',
  ok boolean not null default true,
  detail text
);
create unique index provider_charges_reference on ov.provider_charges (provider, reference) where reference is not null;
create index provider_charges_at on ov.provider_charges (at desc);
alter table ov.provider_charges enable row level security;
create policy internal_roles on ov.provider_charges to ov_app, ov_reconciler, ov_learning, ov_monitor using (true) with check (true);
create policy web_members on ov.provider_charges to ov_web using (ov.web_member()) with check (ov.web_member());
grant select on ov.provider_charges to ov_app, ov_reconciler, ov_learning, ov_web, ov_monitor;
grant insert on ov.provider_charges to ov_app, ov_web;
grant usage on all sequences in schema ov to ov_app, ov_reconciler, ov_learning, ov_web, ov_monitor;

alter table ov.costs drop constraint costs_category_check;
alter table ov.costs add constraint costs_category_check check (category in ('hosting', 'database', 'workflow', 'model', 'search', 'render', 'api', 'email', 'ad_spend', 'other'));
