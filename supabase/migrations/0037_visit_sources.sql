-- One real visit counts once (OD-03, OD-06; brief section 7). GA4, Clicky and the first-party tag can each report the
-- same visit under ids that have nothing in common, and no identity is invented across them. Instead, on each site,
-- where two sources cover the same days, only the visits of the source the operating choice
-- measurement.visit_source_precedence ranks first are counted (src/measurement/visit-sources.ts). Expand-only:
-- - ov.visits.site: the site a visit landed on (lower-cased host without a leading "www."), from its landing URL or,
--   for an aggregate row with no landing page, the host the source reported;
-- - ov.visits.counted: whether the visit counts in reporting, costs and learning. A visit another, higher-ranked source
--   also covers is kept, so the totals of each source stay available for diagnosis;
-- - ov.visit_sites: per site, the day span each source covers, the precedence applied, the spans each source is not
--   counted in, and the spans left unresolved (two sources the precedence does not rank), as last decided.

alter table ov.visits add column site text, add column counted boolean not null default true;

update ov.visits
   set site = nullif(regexp_replace(lower(substring(landing_url from '^[a-zA-Z][a-zA-Z0-9+.-]*://(?:[^@/?#]*@)?([^/?#:]+)')), '^www\.', ''), '')
 where landing_url is not null and site is null;

create index visits_by_site on ov.visits (site, occurred_at);
create index visits_by_group on ov.visits (destination_group, occurred_at);
create index visits_by_action on ov.visits (action_id) where action_id is not null;

create table ov.visit_sites (
  site text primary key,
  spans jsonb not null default '[]',       -- [{source, first, last}]: UTC days each source reported a visit on the site
  precedence text[] not null default '{}', -- the precedence in force when this was decided
  suppressed jsonb not null default '{}',  -- {source: [[from, to], ...]}: days its visits are kept but not counted
  unresolved jsonb not null default '[]',  -- [{from, to, sources}]: overlaps of unranked sources; visits there read unknown
  decided_at timestamptz not null
);

alter table ov.visit_sites enable row level security;
create policy internal_roles on ov.visit_sites to ov_app, ov_reconciler, ov_learning, ov_monitor using (true) with check (true);
create policy web_members on ov.visit_sites to ov_web using (ov.web_member()) with check (ov.web_member());
grant select on ov.visit_sites to ov_app, ov_reconciler, ov_learning, ov_web, ov_monitor;
grant insert, update on ov.visit_sites to ov_reconciler;
grant update (counted) on ov.visits to ov_reconciler;
