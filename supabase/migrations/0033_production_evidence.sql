-- Simulation stays isolated (OD-23, plan section 9 item 18). Every row that carries an evidence class records where its
-- evidence came from: live, sandbox, simulated or assisted (a person acting from a prepared file). Production learning
-- and operating choices already read live records only (learnableClasses, requireChoice); this makes the database
-- itself refuse simulated and sandbox evidence once it is production, on every table that carries the class, so test
-- content, sandbox results or a simulated forecast can never reach production reports, learning, choices or the outbox
-- by any write path, including one added later. Assisted records are real outcomes and stay accepted.
-- A row cannot be relabelled to slip past the check either: an update of the class is checked the same way.
create or replace function ov.guard_production_evidence() returns trigger language plpgsql security definer set search_path = ov, pg_catalog as $$
begin
  if new.evidence_class in ('simulated', 'sandbox') and exists (select 1 from ov.env_identity where id = 1 and name = 'production') then
    raise exception 'a production database accepts no % evidence (%.%)', new.evidence_class, tg_table_schema, tg_table_name using errcode = '23514';
  end if;
  return new;
end $$;

-- Every table that carries an evidence class when this runs (role runs, lessons and retest observations included).
-- A later migration that adds the column to a table adds this trigger with it; tests/db/production-evidence.test.ts
-- fails when one does not.
do $$
declare t text;
begin
  for t in
    select c.table_name from information_schema.columns c join information_schema.tables tb using (table_schema, table_name)
    where c.table_schema = 'ov' and c.column_name = 'evidence_class' and tb.table_type = 'BASE TABLE' order by 1
  loop
    execute format('create trigger production_evidence before insert or update of evidence_class on ov.%I for each row execute function ov.guard_production_evidence()', t);
  end loop;
end $$;
