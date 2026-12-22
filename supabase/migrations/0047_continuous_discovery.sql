-- Continuous discovery (D-053).
--
-- 1. A saved signal carries whether it has been processed. Before this, a signal stored while no model was qualified
--    (or during a provider outage) was never looked at again: only the signals a run had just inserted were extracted.
--    Now each one stays 'pending' until its findings are stored in the same transaction that marks it done, so it is
--    processed exactly once, by whichever run gets to it first.
-- 2. Every read of a source leaves a record of what it did: read something new, found nothing changed, failed, or was
--    held and why, with the next run. "Done" alone no longer hides a source that never read anything.

alter table ov.signals add column extraction text not null default 'done' check (extraction in ('done', 'pending', 'claimed', 'failed'));
alter table ov.signals add column extraction_job uuid;
alter table ov.signals add column extraction_attempts int not null default 0;
alter table ov.signals add column extraction_error text;
comment on column ov.signals.extraction is 'pending: stored, not yet turned into findings; claimed: a running job holds it; done; failed: this one item failed on its own three times while others succeeded';
create index signals_unprocessed on ov.signals (source_id, observed_at desc) where extraction in ('pending', 'claimed');

alter table ov.sources add column last_outcome text check (last_outcome in ('read', 'unchanged', 'failed', 'held'));
alter table ov.sources add column last_outcome_detail text;
alter table ov.sources add column last_success_at timestamptz;
alter table ov.sources add column consecutive_failures int not null default 0;

create table ov.source_reads (
  id bigint generated always as identity primary key,
  source_id text not null references ov.sources(id),
  job_id uuid,
  at timestamptz not null default ov.now(),
  outcome text not null check (outcome in ('read', 'unchanged', 'failed', 'held')),
  detail text,
  items int not null default 0,
  new_items int not null default 0,
  findings int not null default 0,
  opportunities int not null default 0,
  waiting int not null default 0,
  next_run_at timestamptz
);
create index source_reads_recent on ov.source_reads (source_id, at desc);
create index source_reads_at on ov.source_reads (at desc);
alter table ov.source_reads enable row level security;
create policy internal_roles on ov.source_reads to ov_app, ov_reconciler, ov_learning, ov_monitor using (true) with check (true);
create policy web_members on ov.source_reads to ov_web using (ov.web_member()) with check (ov.web_member());
grant select on ov.source_reads to ov_app, ov_reconciler, ov_learning, ov_web, ov_monitor;
grant insert on ov.source_reads to ov_app;
grant usage on all sequences in schema ov to ov_app, ov_reconciler, ov_learning, ov_web, ov_monitor;
