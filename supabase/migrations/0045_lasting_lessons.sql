-- Lasting lessons (D-047). Marketing knowledge accumulates for the system's whole life: a lesson is never ended by
-- the passing of time. Time triggers re-evaluation (every learning pass, on its recorded cadence); only evidence that
-- meets the recorded sample changes a conclusion (learn.ts). Absence of recent evidence and evidence below the sample
-- keep the lesson in force, and say so.
--
-- What this keeps:
-- - every lesson row, whatever its status (no role may delete one);
-- - an append-only history of each lesson: when it was learned, each change in its evidence state on re-evaluation,
--   promotion, rollback, withdrawal, replacement and reversal, with the reason and the aggregate figures behind it
--   (arms, means, samples, z). Aggregates only: no message, contact or raw event is copied here, so retention of raw
--   data (retention.raw_events_days, retention.raw_text_days) is unaffected and needs nothing from these rows;
-- - the lineage of conclusions: a lesson names the earlier lesson on the same question it follows (`supersedes`).
--
-- This concerns marketing knowledge only. Offers, coupons, credentials, grants, approvals, certificates, product facts
-- and operating-choice trials keep their own expiry rules unchanged.

alter table ov.lessons alter column expires_at drop not null;
comment on column ov.lessons.expires_at is 'Historical only (before D-047 a lesson lapsed after learning.horizon_days). New lessons leave it null; nothing reads it.';
alter table ov.lessons add column supersedes uuid references ov.lessons(id);
-- The latest re-evaluation: when, the evidence state found (confirmed, not_contradicted, insufficient,
-- no_recent_evidence) and the figures it rested on.
alter table ov.lessons add column reviewed_at timestamptz;
alter table ov.lessons add column review jsonb not null default '{}';

create table ov.lesson_events (
  id uuid primary key default gen_random_uuid(),
  -- Insertion order: several events of one pass share its time.
  seq bigint generated always as identity,
  lesson_id uuid not null references ov.lessons(id),
  at timestamptz not null default ov.now(),
  kind text not null check (kind in (
    'learned',            -- first recorded, with the comparison it rests on
    'confirmed',          -- re-evaluated: evidence meeting the recorded sample still supports it
    'not_contradicted',   -- re-evaluated: evidence meeting the sample neither supports nor contradicts it significantly
    'insufficient',       -- re-evaluated: new evidence below the recorded sample; kept unchanged
    'no_recent_evidence', -- re-evaluated: no verified result in its scope within the results window; kept unchanged
    'promoted',           -- applied work held up against the arm it replaced: rolled out further
    'rolled_back',        -- applied work fell significantly below the arm it replaced
    'withdrawn',          -- later results at the recorded sample no longer show the difference
    'replaced',           -- a newer comparison preferred another arm
    'reversed',           -- the arm it had set aside now leads: an approach that lost has been recognized as better
    'fit_cleared',        -- the account's results for the product are no longer below its other work
    'reinstated'          -- had lapsed by time alone before D-047; restored as the latest conclusion on its question
  )),
  status_before text,
  status_after text not null,
  detail jsonb not null default '{}',
  evidence_class text not null
);
create index lesson_events_lesson on ov.lesson_events (lesson_id, seq);
create index lessons_question on ov.lessons (scope, dimension, created_at desc);

alter table ov.lesson_events enable row level security;
create policy internal_roles on ov.lesson_events to ov_app, ov_reconciler, ov_learning, ov_monitor using (true) with check (true);
create policy web_members on ov.lesson_events to ov_web using (ov.web_member()) with check (ov.web_member());
grant select on ov.lesson_events to ov_app, ov_reconciler, ov_learning, ov_web, ov_monitor;
grant insert on ov.lesson_events to ov_learning;
grant usage on all sequences in schema ov to ov_app, ov_reconciler, ov_learning, ov_web, ov_monitor;
create trigger production_evidence before insert or update of evidence_class on ov.lesson_events for each row execute function ov.guard_production_evidence();

-- Work that tested an arm a lesson set aside (the recorded exploration share, D-047), beside the work that applied the
-- lesson (ov.lesson_applications). Production interleaves the two at the recorded share and learning judges both.
create table ov.lesson_explorations (
  lesson_id uuid not null references ov.lessons(id),
  work_order_id uuid not null references ov.work_orders(id),
  explored_at timestamptz not null default ov.now(),
  primary key (lesson_id, work_order_id)
);
alter table ov.lesson_explorations enable row level security;
create policy internal_roles on ov.lesson_explorations to ov_app, ov_reconciler, ov_learning, ov_monitor using (true) with check (true);
create policy web_members on ov.lesson_explorations to ov_web using (ov.web_member()) with check (ov.web_member());
grant select on ov.lesson_explorations to ov_app, ov_reconciler, ov_learning, ov_web, ov_monitor;
grant insert on ov.lesson_explorations to ov_app;

-- The history is evidence: never edited or removed once written.
create or replace function ov.guard_lesson_events() returns trigger language plpgsql as $$
begin
  raise exception 'lesson history is append-only; record a new event';
end $$;
create trigger lesson_events_immutable before update or delete on ov.lesson_events for each row execute function ov.guard_lesson_events();

-- A lesson is never removed, and time alone never ends one: only the learning rules change its status, and never to
-- 'expired' (kept for rows that lapsed before this migration).
create or replace function ov.guard_lessons() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'lessons are kept for the life of the system; change a status instead';
  end if;
  if new.status = 'expired' and old.status is distinct from 'expired' then
    raise exception 'a lesson is not ended by time; re-evaluation changes it only on evidence (D-047)';
  end if;
  return new;
end $$;
create trigger lessons_kept before update or delete on ov.lessons for each row execute function ov.guard_lessons();

-- Lessons that lapsed by time alone are restored where each is still the latest conclusion on its question (no later
-- lesson for the same scope and dimension, none active). The next learning pass re-evaluates them on current results.
with latest as (
  select distinct on (scope, dimension) id, scope, dimension, status, evidence_class
    from ov.lessons where dimension is not null order by scope, dimension, created_at desc, id desc
), restored as (
  update ov.lessons l set status = 'active'
    from latest
   where l.id = latest.id and latest.status = 'expired'
     and not exists (select 1 from ov.lessons a where a.scope = latest.scope and a.dimension = latest.dimension and a.status = 'active')
  returning l.id, l.evidence_class
)
insert into ov.lesson_events (lesson_id, kind, status_before, status_after, detail, evidence_class)
select id, 'reinstated', 'expired', 'active', jsonb_build_object('why', 'it had lapsed by time alone; time no longer ends a lesson, and no later lesson answers the same question'), evidence_class
  from restored;
