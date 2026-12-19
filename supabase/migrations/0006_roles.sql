-- Role runs: every background role run through runRole(), with its certificate hash, served model, prompt hash and
-- usage. Used for cost reporting, replay by prompt hash and the certificate check at every send.

create table ov.role_runs (
  id uuid primary key default gen_random_uuid(),
  role_id text not null references ov.roles(id),
  role_version int not null,
  capability text not null,
  purpose text not null check (purpose in ('live', 'gate', 'simulation')),
  cert_hash text not null,
  certified boolean not null,
  model_id text not null,
  served_model_id text,
  prompt_hash text not null,
  output_hash text,
  status text not null check (status in ('ok', 'defects', 'schema_invalid', 'model_mismatch', 'timeout', 'error')),
  defects jsonb not null default '[]',
  input_tokens int,
  output_tokens int,
  duration_ms int not null,
  job_id uuid references ov.jobs(id),
  evidence_class text not null default 'live' check (evidence_class in ('live', 'sandbox', 'simulated', 'assisted')),
  created_at timestamptz not null default ov.now()
);
create index role_runs_role on ov.role_runs (role_id, created_at);
create index role_runs_cert on ov.role_runs (cert_hash);

grant insert on ov.role_runs to ov_app;
grant select on ov.role_runs to ov_app, ov_reconciler, ov_learning, ov_web, ov_monitor;
grant insert, update on ov.model_certificates to ov_app;
grant insert on ov.roles, ov.role_versions to ov_app;

alter table ov.role_runs enable row level security;
create policy internal_roles on ov.role_runs to ov_app, ov_reconciler, ov_learning, ov_monitor using (true) with check (true);
create policy web_members on ov.role_runs to ov_web using (ov.web_member()) with check (ov.web_member());

-- Role versions are immutable: a change is a new version (and so a new certificate hash).
create or replace function ov.guard_role_versions() returns trigger language plpgsql as $$
begin
  raise exception 'role versions are immutable; insert a new version';
end $$;
create trigger role_versions_immutable before update or delete on ov.role_versions for each row execute function ov.guard_role_versions();
