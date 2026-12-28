-- What companies with the same buyers do, what their customers complain about, and what is changing in how businesses
-- hire: read every Sunday, the ground for Monday's three big campaigns (D-123). Expand-only.
create table if not exists ov.market_notes (
  url text primary key,
  kind text not null check (kind in ('rival', 'complaint', 'change')),
  site text not null,
  title text not null,
  says text not null,
  question text not null,
  first_seen timestamptz not null,
  last_seen timestamptz not null,
  -- In how many weeks it was seen: what a company keeps doing counts for more than what it did once.
  weeks int not null default 1
);
alter table ov.market_notes enable row level security;
drop policy if exists internal_roles on ov.market_notes;
drop policy if exists web_members on ov.market_notes;
create policy internal_roles on ov.market_notes to ov_app, ov_reconciler, ov_learning, ov_monitor using (true) with check (true);
create policy web_members on ov.market_notes to ov_web using (ov.web_member()) with check (ov.web_member());
grant select on ov.market_notes to ov_app, ov_reconciler, ov_learning, ov_monitor, ov_web;
grant insert, update on ov.market_notes to ov_app;

-- Read on 28 December 2026 for the first three campaigns.
insert into ov.market_notes (url, kind, site, title, says, question, first_seen, last_seen) values
  ('https://searchengineland.com/only-30-of-smbs-would-recommend-their-current-seo-provider-survey-finds-319076', 'complaint', 'searchengineland.com', 'Only 30% of SMBs would recommend their current SEO provider, survey finds', 'A Backlinko survey: 30% of small businesses would recommend their SEO provider. 44% of those who left one were dissatisfied with the results, 34% with how it responded.', 'SEO agency complaints', '2026-12-28', '2026-12-28'),
  ('https://nz.trustpilot.com/review/www.fiverr.com?page=8', 'complaint', 'trustpilot.com', 'Fiverr reviews', 'Buyers write that refunds are left to the freelancer, that disputes take long, and that AI work was sold as made by a person.', 'Fiverr buyer complaints', '2026-12-28', '2026-12-28'),
  ('https://clutch.co/', 'rival', 'clutch.co', 'Clutch price guides', 'Its price guides are its most-linked pages: the one on web design has links from 1,150 other sites (Ahrefs, 28 December 2026).', 'Clutch most-linked pages', '2026-12-28', '2026-12-28'),
  ('https://agencyanalytics.com/', 'rival', 'agencyanalytics.com', 'AgencyAnalytics yearly benchmarks', 'Its yearly benchmark report has links from 309 other sites (Ahrefs, 28 December 2026).', 'AgencyAnalytics most-linked pages', '2026-12-28', '2026-12-28')
on conflict (url) do nothing;
