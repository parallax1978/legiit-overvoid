-- Correction 2 (D-050): exploration is counted by usable outcome evidence, and a lesson changes only on evidence that
-- contradicts it or invalidates what it was learned from.

-- What each learning pass read from a matured verified result: the metrics on which the work had a value. Exploration
-- counts work with a reading on the lesson's metric (usable) or still able to produce one (in progress); work that
-- ended without one no longer counts toward the sample a re-evaluation needs (src/engine/pipeline/exploration.ts).
create table ov.learning_readings (
  work_order_id uuid primary key references ov.work_orders(id),
  metrics text[] not null,
  read_at timestamptz not null,
  evidence_class text not null
);
alter table ov.learning_readings enable row level security;
create policy internal_roles on ov.learning_readings to ov_app, ov_reconciler, ov_learning, ov_monitor using (true) with check (true);
create policy web_members on ov.learning_readings to ov_web using (ov.web_member()) with check (ov.web_member());
grant select on ov.learning_readings to ov_app, ov_reconciler, ov_learning, ov_web, ov_monitor;
grant insert, update on ov.learning_readings to ov_learning;
create trigger production_evidence before insert or update of evidence_class on ov.learning_readings for each row execute function ov.guard_production_evidence();

-- The evidence states a re-evaluation can find, and the grounds on which a lesson changes, kept apart in its history:
-- insufficient (below the sample), inconclusive (enough results, consistent with the lesson), contradicted (the
-- difference it rests on is significantly smaller now) and invalidated (its own results, read again, no longer show it).
alter table ov.lesson_events drop constraint lesson_events_kind_check;
alter table ov.lesson_events add constraint lesson_events_kind_check check (kind in (
  'learned', 'confirmed', 'not_contradicted', 'inconclusive', 'insufficient', 'no_recent_evidence', 'promoted', 'rolled_back',
  'withdrawn', 'contradicted', 'invalidated', 'replaced', 'reversed', 'fit_cleared', 'reinstated'
));
