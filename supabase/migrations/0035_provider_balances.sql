-- Prepaid credit balances, as each provider reports them (plan section 4: "one low-balance warning is sent ahead of
-- time from the measured burn rate"). Read once per cost collection from providers that document a balance endpoint
-- (AI Gateway GET /v1/credits, X GET /2/usage/credits). The burn rate is measured from these readings themselves, so it
-- needs no rate card; a rise between readings is a top-up and starts a new measurement. Overvoid never tops up.
create table ov.provider_balances (
  id bigserial primary key,
  provider text not null,
  amount_minor bigint not null,
  currency text not null,
  detail text not null,
  observed_at timestamptz not null,
  evidence_class text not null check (evidence_class in ('live', 'sandbox', 'simulated', 'assisted'))
);
create index provider_balances_by_provider on ov.provider_balances (provider, observed_at desc);

alter table ov.provider_balances enable row level security;
create policy internal_roles on ov.provider_balances to ov_app, ov_reconciler, ov_learning, ov_monitor using (true) with check (true);
create policy web_members on ov.provider_balances to ov_web using (ov.web_member()) with check (ov.web_member());
grant select on ov.provider_balances to ov_app, ov_reconciler, ov_learning, ov_web, ov_monitor;
grant insert on ov.provider_balances to ov_app;
grant usage on sequence ov.provider_balances_id_seq to ov_app;

-- Simulation stays isolated (OD-23, migration 0033): a production database refuses simulated and sandbox readings.
create trigger production_evidence before insert or update of evidence_class on ov.provider_balances for each row execute function ov.guard_production_evidence();
