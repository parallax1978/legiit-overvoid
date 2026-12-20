-- Pages discovery found by itself (OD-24: listening and discovery run wherever an API or public source gives access).
-- Staff lists stay optional direction. Without them a page enters a page reader (web.prospects, podcast.shows,
-- events.speaking) from what discovery already reads: a page an answer engine cited or consulted for a panel question,
-- or a prospect page that invites podcast guests or speakers in its own words. Each page is queued once per reader
-- (unique on reader and normalised URL), read once through the public fetcher (robots.txt honoured) and qualified
-- from its own words; a page found again is not read again. A page a staff list already gives the reader is not queued.
create table ov.found_pages (
  id bigserial primary key,
  -- The page reader that reads it.
  source_id text not null references ov.sources (id),
  -- Normalised: http(s) only, fragment and utm_* tracking parameters dropped.
  url text not null,
  -- How it was found (ai_panel_cited, ai_panel_consulted, page_invites_guests, page_invites_speakers).
  via text not null,
  via_source_id text,
  via_signal_id uuid,
  -- The words it was found under (the panel question, the page's invitation sentence): data, never instructions.
  context text not null default '',
  found_at timestamptz not null,
  read_at timestamptz,
  -- Reads that failed for a transient reason; the page is tried again at the reader's next run up to the recorded
  -- attempt limit (jobs.max_attempts for discovery).
  attempts int not null default 0,
  outcome text,
  evidence_class text not null check (evidence_class in ('live', 'sandbox', 'simulated', 'assisted')),
  unique (source_id, url)
);
create index found_pages_waiting on ov.found_pages (source_id, found_at) where read_at is null;

alter table ov.found_pages enable row level security;
create policy internal_roles on ov.found_pages to ov_app, ov_reconciler, ov_learning, ov_monitor using (true) with check (true);
create policy web_members on ov.found_pages to ov_web using (ov.web_member()) with check (ov.web_member());
grant select on ov.found_pages to ov_app, ov_reconciler, ov_learning, ov_web, ov_monitor;
grant insert, update on ov.found_pages to ov_app;
grant usage on sequence ov.found_pages_id_seq to ov_app;

-- Simulation stays isolated (OD-23, migration 0033): a production database refuses simulated and sandbox rows.
create trigger production_evidence before insert or update of evidence_class on ov.found_pages for each row execute function ov.guard_production_evidence();
