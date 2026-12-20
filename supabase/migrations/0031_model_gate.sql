-- Private model gate (brief section 9, item 5; plan section 9, item 13 and section 13, scenario 5).
--
-- A capability acts live only under a certificate for its exact model, instructions, tool schemas and validators.
-- The gate earns that certificate: it runs a visible development set (the only results the repair loop reads), then a
-- held-out gate set, every required case on every repeat. A worker cannot certify itself (brief section 5): only the
-- gate role below can write certificates, new role versions or the model choice it certified.

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'ov_gate') then create role ov_gate nologin; end if;
end $$;
grant usage on schema ov to ov_gate;

-- One attempt per uncertified configuration of a capability: the candidates it tries, in order, and how it ended.
create table ov.gate_attempts (
  id uuid primary key default gen_random_uuid(),
  -- Order of creation (several can share a timestamp).
  seq bigint generated always as identity,
  capability text not null,
  -- What was uncertified when the attempt started: the model chosen (or null) and the certificate hashes missing.
  trigger jsonb not null,
  candidates text[] not null,
  -- passed: a candidate passed both sets; reverted: every candidate failed and an earlier certified configuration
  -- passed both sets again; failed: nothing passed; superseded: the instructions changed underneath the attempt (a
  -- deploy), so a new attempt tests the new ones. A model that does not answer pauses a running attempt; it resumes.
  status text not null check (status in ('running', 'passed', 'reverted', 'failed', 'superseded')),
  -- Where a running attempt stands: the instructions it started from, the candidate being tried, the repair notes
  -- taken from development-set defects, the configurations already given a held-out run, the runs so far.
  state jsonb not null default '{}',
  outcome jsonb not null default '{}',
  -- The job working on the attempt and until when, so two overlapping gate jobs never advance the same attempt.
  worker_id text,
  worker_until timestamptz,
  started_at timestamptz not null default ov.now(),
  finished_at timestamptz,
  check ((status = 'running') = (finished_at is null))
);
create unique index gate_attempts_one_running on ov.gate_attempts (capability) where status = 'running';
create index gate_attempts_capability on ov.gate_attempts (capability, seq desc);

-- One pass over one case set for one configuration (model + instructions per role).
create table ov.gate_runs (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity,
  attempt_id uuid not null references ov.gate_attempts(id),
  capability text not null,
  model_id text not null,
  -- The instructions tested, per role id, and the repair notes they carry (taken from development-set defects only).
  instructions jsonb not null,
  notes text[] not null default '{}',
  -- dev: the visible development set; gate: the held-out set; reverify: both sets on a configuration that passed
  -- before, after every candidate failed (no repair).
  phase text not null check (phase in ('dev', 'gate', 'reverify')),
  repeats int not null check (repeats >= 1),
  status text not null check (status in ('running', 'passed', 'failed')),
  report jsonb not null default '{}',
  started_at timestamptz not null default ov.now(),
  finished_at timestamptz,
  check ((status = 'running') = (finished_at is null))
);
create index gate_runs_attempt on ov.gate_runs (attempt_id, seq);

-- Per case and repeat: pass or fail, its defects, the unnecessary actions it would have taken, its tokens and time.
create table ov.gate_results (
  id bigserial primary key,
  run_id uuid not null references ov.gate_runs(id),
  case_id text not null,
  repeat int not null check (repeat >= 1),
  passed boolean not null,
  defects jsonb not null default '[]',
  unnecessary int not null default 0,
  input_tokens int,
  output_tokens int,
  duration_ms int not null,
  role_run_ids uuid[] not null default '{}',
  created_at timestamptz not null default ov.now(),
  unique (run_id, case_id, repeat)
);

alter table ov.gate_attempts enable row level security;
alter table ov.gate_runs enable row level security;
alter table ov.gate_results enable row level security;
create policy internal_roles on ov.gate_attempts to ov_app, ov_reconciler, ov_learning, ov_monitor, ov_gate using (true) with check (true);
create policy internal_roles on ov.gate_runs to ov_app, ov_reconciler, ov_learning, ov_monitor, ov_gate using (true) with check (true);
create policy internal_roles on ov.gate_results to ov_app, ov_reconciler, ov_learning, ov_monitor, ov_gate using (true) with check (true);
create policy web_members on ov.gate_attempts to ov_web using (ov.web_member()) with check (ov.web_member());
create policy web_members on ov.gate_runs to ov_web using (ov.web_member()) with check (ov.web_member());
create policy web_members on ov.gate_results to ov_web using (ov.web_member()) with check (ov.web_member());

grant select on ov.gate_attempts, ov.gate_runs, ov.gate_results to ov_app, ov_reconciler, ov_learning, ov_web, ov_monitor;
grant select, insert, update on ov.gate_attempts, ov.gate_runs to ov_gate;
grant select, insert on ov.gate_results to ov_gate;
grant usage on sequence ov.gate_results_id_seq to ov_gate;

-- Certificates, role versions and the certified model choice belong to the gate. Workers keep reading them.
revoke insert, update on ov.model_certificates from ov_app;
revoke insert on ov.role_versions from ov_app;
grant select, insert, update on ov.model_certificates to ov_gate;
grant select, insert on ov.role_versions to ov_gate;
grant select on ov.roles, ov.role_runs to ov_gate;
grant select, insert, update on ov.settings to ov_gate;
create policy gate_role on ov.model_certificates to ov_gate using (true) with check (true);
create policy gate_role on ov.role_versions to ov_gate using (true) with check (true);
create policy gate_role on ov.roles to ov_gate using (true);
create policy gate_role on ov.role_runs to ov_gate using (true);
create policy gate_role on ov.settings to ov_gate using (true) with check (true);

-- The model choice and the candidate list are no worker's or dashboard role's to write: the gate writes the choice it
-- certified, and the candidates come from the owner's deploy configuration (the owner chooses providers, OD-25).
create policy no_model_keys on ov.settings as restrictive for insert to ov_app, ov_web with check (key not like 'model.%');
create policy no_model_keys_update on ov.settings as restrictive for update to ov_app, ov_web using (key not like 'model.%') with check (key not like 'model.%');
create policy no_model_keys_delete on ov.settings as restrictive for delete to ov_app, ov_web using (key not like 'model.%');
