-- Operating proof kept apart from current health (plan sections 14 and 19). Expand-only.
--
-- 1. A pulse called by hand (the deploy command's own installation proof, or a person with the token) is logged as
--    'manual', apart from the host scheduler's pulses and the monitor's recoveries, so it can never count as a scheduled
--    cycle. The tuning and the pulse gate already read only via = 'pulse'.
-- 2. Each pulse records the jobs it claimed with the lease it gave each, so the results a cycle stored can be traced to
--    that cycle's own runs: two jobs that ran in one cycle are one cycle, not two, and a job retried by a later cycle
--    is that later cycle's result.
-- 3. Unattended operation, once proven (two distinct scheduled cycles with stored results and the monitor's missed-run
--    recovery or a confirmed alert), is recorded once with its evidence and evidence class. The pulse log it was read
--    from is pruned by the weekly tuning; the proof stays. A stale heartbeat later changes current health, never this.
alter table ov.pulse_log drop constraint pulse_log_via_check;
alter table ov.pulse_log add constraint pulse_log_via_check check (via in ('pulse', 'recovery', 'manual'));
alter table ov.pulse_log add column jobs jsonb not null default '[]'; -- [{"id": job id, "lease": lease number}]
create index if not exists job_runs_job_lease on ov.job_runs (job_id, lease_no);

create table ov.operating_proofs (
  stage text not null check (stage in ('unattended')),
  evidence_class text not null check (evidence_class in ('live', 'sandbox', 'simulated', 'assisted')),
  proven_at timestamptz not null,
  evidence jsonb not null,
  primary key (stage, evidence_class)
);
alter table ov.operating_proofs enable row level security;
create policy internal_roles on ov.operating_proofs to ov_app, ov_reconciler, ov_learning, ov_monitor using (true) with check (true);
create policy web_members on ov.operating_proofs to ov_web using (ov.web_member()) with check (ov.web_member());
grant select on ov.operating_proofs to ov_app, ov_reconciler, ov_learning, ov_web, ov_monitor;
grant insert on ov.operating_proofs to ov_app;

-- Simulation stays isolated (OD-23, migration 0033): a production database refuses a simulated or sandbox proof.
create trigger production_evidence before insert or update of evidence_class on ov.operating_proofs for each row execute function ov.guard_production_evidence();
