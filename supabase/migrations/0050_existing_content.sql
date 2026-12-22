-- Existing content is judged by who it speaks to (OD-09, OD-10; D-056). An article, a video or an episode published
-- years ago recruits on Overvoid's behalf when it is refreshed, clipped or linked, whatever the new wording says. Each
-- verdict on such a page is kept here for good:
-- - a page found recruiting, by the code check or by the seller-rule classifier, stays blocked: no later reading,
--   model, approval, retry or new wording lifts it;
-- - a clearance covers exactly the title and text that were read (content_hash), and only while the certificate the
--   classifier ran under is valid. Without one, work on the page waits.
create table ov.content_clearances (
  id uuid primary key default gen_random_uuid(),
  -- The page without its fragment, utm parameters and trailing slash.
  page text not null,
  title text,
  content_hash text not null,
  decided_by text not null check (decided_by in ('code', 'classifier')),
  rule_version text not null,
  recruits boolean not null,
  reason text,
  run_id uuid,
  cert_hash text,
  job_id uuid,
  created_at timestamptz not null default ov.now(),
  -- Code can block a page and never clear one.
  check (decided_by = 'classifier' or recruits),
  check (decided_by = 'code' or cert_hash is not null)
);
create index content_clearances_page on ov.content_clearances (page, created_at desc);
alter table ov.content_clearances enable row level security;
create policy internal_roles on ov.content_clearances to ov_app, ov_reconciler, ov_learning, ov_monitor using (true) with check (true);
create policy web_members on ov.content_clearances to ov_web using (ov.web_member()) with check (ov.web_member());
grant select on ov.content_clearances to ov_app, ov_reconciler, ov_learning, ov_web, ov_monitor;
grant insert on ov.content_clearances to ov_app;
create trigger content_clearances_immutable before update or delete on ov.content_clearances for each row execute function ov.guard_clearances();
