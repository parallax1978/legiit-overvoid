-- The retest record (family 05 and any source that asks the same question again): one row per observation of a
-- retest key (for the AI answer panel: panel version, answer surface and question), with the state compared between
-- runs and whether it changed since the previous observation of that key. The source's own interval is set from it
-- (src/engine/pipeline/retest.ts): unchanged answers lengthen it, changed citations shorten it.
create table ov.retest_observations (
  id bigserial primary key,
  source_id text not null references ov.sources(id),
  retest_key text not null,
  state_hash text not null,
  state jsonb not null,
  changed boolean, -- null for the first observation of a key
  observed_at timestamptz not null,
  evidence_class text not null default 'live' check (evidence_class in ('live', 'sandbox', 'simulated', 'assisted'))
);
create index retest_observations_by_key on ov.retest_observations (source_id, retest_key, observed_at desc);

alter table ov.retest_observations enable row level security;
create policy internal_roles on ov.retest_observations to ov_app, ov_reconciler, ov_learning, ov_monitor using (true) with check (true);
create policy web_members on ov.retest_observations to ov_web using (ov.web_member()) with check (ov.web_member());
grant select on ov.retest_observations to ov_app, ov_reconciler, ov_learning, ov_web, ov_monitor;
grant insert on ov.retest_observations to ov_app;
grant usage on sequence ov.retest_observations_id_seq to ov_app;

-- A change to published content is planned against the latest read of that URL (src/engine/pipeline/context.ts).
create index if not exists signals_by_url on ov.signals ((payload->>'url'), observed_at desc);
