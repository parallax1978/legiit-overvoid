-- Automatic model selection per task (docs/DECISIONS.md, D-044).
--
-- A certificate now names the tier of work its cases covered (routine or demanding) and the revision of the gate's
-- cases it passed; a demanding certificate is earned only on every routine and every demanding case. Certificates
-- issued before this migration name neither, so their hashes match no configuration any more and the scheduled gate
-- certifies again (no installation was deployed when this was written).
alter table ov.model_certificates add column tier text check (tier in ('routine', 'demanding'));
alter table ov.model_certificates add column gate_revision text;

-- The tier a gate run can earn: a routine run scores only the routine cases of its set, a demanding run every case.
-- Every configured candidate now runs the held-out set under the same final instructions, at the tier its development
-- run earned, so each model is certified for exactly the tiers it passed.
alter table ov.gate_runs add column tier text not null default 'demanding' check (tier in ('routine', 'demanding'));

-- Every model call records the tier of its task, whether the served model is the one asked for (verified, a
-- documented alias, unverified when the provider named none, or a mismatch), why it was chosen with the alternatives,
-- and the task it belongs to (a failover or an escalation is a second call of the same task).
alter table ov.role_runs add column tier text check (tier in ('routine', 'demanding'));
alter table ov.role_runs add column identity text check (identity in ('verified', 'alias', 'unverified', 'mismatch'));
alter table ov.role_runs add column selection jsonb;
alter table ov.role_runs add column task_key text;
alter table ov.role_runs drop constraint role_runs_status_check;
alter table ov.role_runs add constraint role_runs_status_check check (status in ('ok', 'defects', 'schema_invalid', 'model_mismatch', 'timeout', 'rate_limited', 'unavailable', 'error'));
create index role_runs_task on ov.role_runs (task_key);
create index role_runs_role_model on ov.role_runs (role_id, model_id, created_at desc);

-- Clearance of the exact outgoing content (D-044): the seller-rule classifier's and the reviewer's verdicts on the
-- texts and links the provider will receive, bound by a hash of them and by the two certificates they ran under. A
-- send, and every retry of it, needs a clearance for its current surface whose two certificates are still valid; a
-- changed message or a revoked qualification needs a new one, made on exactly what goes out. A recruitment verdict on
-- any surface of a version blocks that version for good: no later clearance lifts it.
create table ov.clearances (
  id uuid primary key default gen_random_uuid(),
  asset_version_id uuid not null references ov.asset_versions(id),
  surface_hash text not null,
  classifier_run_id uuid references ov.role_runs(id),
  classifier_cert_hash text not null,
  recruits boolean not null,
  classifier_reason text,
  -- The reviewer runs only on a surface the classifier cleared: a recruitment verdict needs no second opinion.
  reviewer_run_id uuid references ov.role_runs(id),
  reviewer_cert_hash text,
  review_pass boolean,
  review jsonb not null default '{}',
  source text not null check (source in ('produce', 'dispatch')),
  action_id uuid references ov.actions(id),
  created_at timestamptz not null default ov.now(),
  check (recruits or (reviewer_cert_hash is not null and review_pass is not null))
);
create index clearances_version on ov.clearances (asset_version_id, surface_hash, created_at desc);

alter table ov.clearances enable row level security;
create policy internal_roles on ov.clearances to ov_app, ov_reconciler, ov_learning, ov_monitor using (true) with check (true);
create policy web_members on ov.clearances to ov_web using (ov.web_member()) with check (ov.web_member());
grant select on ov.clearances to ov_app, ov_reconciler, ov_learning, ov_web, ov_monitor;
grant insert on ov.clearances to ov_app;

-- A clearance is evidence: never edited or removed once written.
create or replace function ov.guard_clearances() returns trigger language plpgsql as $$
begin
  raise exception 'clearances are immutable; record a new one';
end $$;
create trigger clearances_immutable before update or delete on ov.clearances for each row execute function ov.guard_clearances();
