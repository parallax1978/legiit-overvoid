-- Ten private drafts a day instead of three (the owner's own decision, 2026-12-27: "Raise it to 10"; D-111).
-- Changes that one recorded limit and nothing else: no draft, due time, permission or approval is touched.
-- Expand-only and safe to run again. On a new installation this table is still empty when migrations run.
do $ov_drafts$
declare
  r ov.operating_choices%rowtype;
begin
  select * into r from ov.operating_choices where key = 'preview.max_per_day' and scope = 'global' and superseded_at is null;
  if not found or r.value <> to_jsonb(3) then
    return;
  end if;
  update ov.operating_choices set superseded_at = ov.now() where id = r.id;
  insert into ov.operating_choices (key, scope, version, value, unit, status, basis, method, change_trigger, rationale, uncertainty, applicability, trial, evidence_class, created_at, created_by)
  values (
    r.key, r.scope, (select max(version) + 1 from ov.operating_choices where key = r.key and scope = r.scope), to_jsonb(10), r.unit, r.status, r.basis, r.method,
    'The owner changes it.',
    'The owner raised the limit from three to ten on 2026-12-27, so articles, emails, pages and posts are not kept waiting for one another. Drafts measured about $0.22 of model work each that day, so about $2.20 a day at most. A ceiling, never a target.',
    r.uncertainty, r.applicability, null, r.evidence_class, ov.now(), 'owner-instruction');
end $ov_drafts$;
