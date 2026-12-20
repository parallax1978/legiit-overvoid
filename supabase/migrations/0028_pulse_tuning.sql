-- Scheduler pulse and monitor thresholds tuned from the deployed system's own runs (OD-20, plan sections 7 and 11).
-- Every pulse that reaches the tick is logged with what it claimed. The weekly tuning job reads one window of these
-- rows (pulse gaps, empty pulses) with dispatch pickup latency, missed windows and recovery durations, records the
-- new interval and thresholds with their measurements, then deletes rows older than that window: the tuning is the
-- only analysis that reads them, and the record it writes keeps the aggregates.
create table ov.pulse_log (
  id bigserial primary key,
  at timestamptz not null,
  via text not null check (via in ('pulse', 'recovery')),
  claimed int not null
);
create index pulse_log_at on ov.pulse_log (at);
alter table ov.pulse_log enable row level security;
create policy internal_roles on ov.pulse_log to ov_app, ov_reconciler, ov_learning, ov_monitor using (true) with check (true);
create policy web_members on ov.pulse_log to ov_web using (ov.web_member()) with check (ov.web_member());
grant select, insert, delete on ov.pulse_log to ov_app;
grant usage on sequence ov.pulse_log_id_seq to ov_app;
grant select on ov.pulse_log to ov_reconciler, ov_learning, ov_monitor, ov_web;
