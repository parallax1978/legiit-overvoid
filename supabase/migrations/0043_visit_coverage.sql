-- Visits are counted from evidence of each source's actual coverage, never from the first and last visit it reported
-- (OD-03, OD-05, OD-06, OD-08, OD-22, OD-24; brief section 7; src/measurement/visit-sources.ts). Before this, a source
-- was taken to cover a site from the first to the last day it reported a visit there, so a tag that reported visits on
-- days 1 and 3 suppressed GA4 on day 2 even while the tag was down all of day 2. Expand-only:
-- - ov.visit_coverage: positive evidence per source and interval. 'covered' rows are what a collection path proved:
--   a successful read of a visits source states the interval it read completely (GA4 the reporting days it read, in
--   the property's time zone, up to the time of the read; Clicky from the last session it had already read to the
--   time of the read); the first-party tag covers a UTC day on which the events route stored an unfiltered event from
--   that site. 'outage' rows are a confirmed failure of a source for an interval (recordVisitOutage). A row is scoped
--   to a site, to a read account (every site that account has reported a session on), or to every site the source
--   measures. Visit counts alone never create either kind of row.
-- - ov.visit_source_sites: the sites a read account has reported a session on, so its account-wide coverage applies
--   to them.
-- - ov.visit_sites.coverage: per site, the intervals no counted source covers (unknown: excluded from decisions that
--   need reliable visit data), with the first and latest evidenced instants; rule: the decision rule the site was last
--   decided under (a site decided under an older rule is decided again).

create table ov.visit_coverage (
  id bigint generated always as identity primary key,
  -- 'tag', or the read operation (ga4.sessions.read, clicky.visitors.read).
  source text not null,
  -- The read account the evidence came from; null when it is not tied to one account (the tag).
  account_id text,
  -- The site it covers; null: every site the account (or, with no account, the source) reports.
  site text,
  status text not null check (status in ('covered', 'outage')),
  from_at timestamptz not null,
  to_at timestamptz not null,
  -- The calendar the source dates its visits in, and whether it dates them by reporting day (GA4) rather than per visit.
  calendar text,
  reporting_day boolean not null default false,
  -- What proves it: the read and its range, the stored events, or who confirmed the outage and why.
  basis jsonb not null default '{}',
  recorded_by text not null,
  recorded_at timestamptz not null,
  evidence_class text not null check (evidence_class in ('live', 'sandbox', 'simulated', 'assisted')),
  check (to_at > from_at)
);
create index visit_coverage_by_site on ov.visit_coverage (site, source, from_at);
create index visit_coverage_by_account on ov.visit_coverage (source, account_id, from_at) where site is null;

create table ov.visit_source_sites (
  source text not null,
  account_id text not null,
  site text not null,
  first_seen_at timestamptz not null,
  primary key (source, account_id, site)
);
create index visit_source_sites_by_site on ov.visit_source_sites (site);

alter table ov.visit_sites add column coverage jsonb not null default '{}', add column rule text;

-- The sites GA4 and Clicky accounts already reported, from the property or site id their session ids carry
-- (ga4:<property>:..., clicky:<site id>:...). Another read source's sites are associated by its next session.
insert into ov.visit_source_sites (source, account_id, site, first_seen_at)
select e.source, a.id, v.site, min(e.received_at)
  from ov.visits v
  join ov.events_raw e on e.event_id = v.event_id
  join ov.accounts a on regexp_replace(a.external_id, '^properties/', '') = split_part(e.event_id, ':', 2)
 where v.site is not null
   and ((e.source = 'ga4.sessions.read' and split_part(e.event_id, ':', 1) = 'ga4') or (e.source = 'clicky.visitors.read' and split_part(e.event_id, ':', 1) = 'clicky'))
   and exists (select 1 from ov.grants g where g.account_id = a.id and e.source = any(g.operations))
 group by 1, 2, 3
on conflict do nothing;

-- The tag's evidence already stored: a UTC day with an unfiltered event from a site's own pages. Payloads pruned by
-- retention no longer carry the page and give no evidence (those days read unknown unless another source covers them).
insert into ov.visit_coverage (source, site, status, from_at, to_at, calendar, basis, recorded_by, recorded_at, evidence_class)
select 'tag', d.site, 'covered', d.day, d.day + interval '1 day', 'UTC', jsonb_build_object('events', d.n, 'backfill', '0043'), 'migration 0043', now(), c.evidence_class
  from (
    select nullif(regexp_replace(lower(substring(e.payload ->> 'page_url' from '^[a-zA-Z][a-zA-Z0-9+.-]*://(?:[^@/?#]*@)?([^/?#:]+)')), '^www\.', ''), '') as site,
           (date_trunc('day', e.received_at at time zone 'UTC') at time zone 'UTC') as day, count(*)::int as n,
           (select x.name from ov.env_identity x where x.id = 1) as env
      from ov.events_raw e
     where e.source = 'tag' and e.payload ? 'page_url' and coalesce(e.payload -> 'ingest' ->> 'filter', '') = ''
     group by 1, 2
  ) d
  cross join lateral (select case d.env when 'production' then 'live' when 'staging' then 'sandbox' else 'simulated' end as evidence_class) c
 where d.site is not null;

alter table ov.visit_coverage enable row level security;
create policy internal_roles on ov.visit_coverage to ov_app, ov_reconciler, ov_learning, ov_monitor using (true) with check (true);
create policy web_members on ov.visit_coverage to ov_web using (ov.web_member()) with check (ov.web_member());
grant select on ov.visit_coverage to ov_app, ov_reconciler, ov_learning, ov_web, ov_monitor;
grant insert, update, delete on ov.visit_coverage to ov_reconciler;

alter table ov.visit_source_sites enable row level security;
create policy internal_roles on ov.visit_source_sites to ov_app, ov_reconciler, ov_learning, ov_monitor using (true) with check (true);
create policy web_members on ov.visit_source_sites to ov_web using (ov.web_member()) with check (ov.web_member());
grant select on ov.visit_source_sites to ov_app, ov_reconciler, ov_learning, ov_web, ov_monitor;
grant insert, update on ov.visit_source_sites to ov_reconciler;

-- Simulation stays isolated (OD-23, migration 0033): a production database refuses simulated and sandbox rows.
create trigger production_evidence before insert or update of evidence_class on ov.visit_coverage for each row execute function ov.guard_production_evidence();
