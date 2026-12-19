-- The Overvoid marketing site (channel overvoid_site): pages served from deterministic templates on the configured
-- marketing host, their immutable versions, redirects with version history, idempotency records for the site API and
-- per-version counters. Contract: docs/contracts/site-api.md. Server code: src/site.
--
-- Roles. The site API authenticates a bearer key and writes as the worker role (ov_app). Public pages are served by
-- the ingest role (ov_ingest), which can read what is live and add to the counters, nothing else. The dashboard role
-- reads everything for private previews; the reconciler, learning and monitor roles read.

-- ---------------------------------------------------------------------------------------------
-- Pages. A page's slug, kind and owner never change. What is live is a control version and, while a variant runs, a
-- variant version with its share; state_hash covers exactly that (src/site/document.ts pageStateHash). Every
-- change to the live state is a new state hash and an audit entry naming the request that made it.
create table ov.site_pages (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9]([a-z0-9-]{0,78}[a-z0-9])?$'),
  kind text not null check (kind in ('landing', 'tool', 'event', 'article')),
  account_id text not null references ov.accounts(id),
  live_version_id uuid,
  variant_version_id uuid,
  variant_share numeric check (variant_share > 0 and variant_share < 1),
  state_hash text not null check (state_hash ~ '^[0-9a-f]{64}$'),
  external_ref text not null, -- the request that created the page
  last_external_ref text not null, -- the request that made the current state
  last_action_key text,
  created_at timestamptz not null default ov.now(),
  updated_at timestamptz not null default ov.now(),
  check ((variant_version_id is null) = (variant_share is null)),
  check (variant_version_id is null or variant_version_id <> live_version_id)
);
create index site_pages_external_ref on ov.site_pages (external_ref);
create index site_pages_last_external_ref on ov.site_pages (last_external_ref);

-- Page versions: written once, never changed or removed. A version records the document, its content hash, the
-- operation and action that produced it and the request's external reference.
create table ov.site_page_versions (
  id uuid primary key default gen_random_uuid(),
  page_id uuid not null references ov.site_pages(id),
  seq int not null check (seq >= 1),
  role text not null check (role in ('control', 'variant')),
  document jsonb not null,
  content_hash text not null check (content_hash ~ '^[0-9a-f]{64}$'),
  operation text not null check (operation in ('site.pages.publish', 'site.pages.update')),
  action_key text,
  external_ref text not null,
  created_at timestamptz not null default ov.now(),
  unique (page_id, seq),
  unique (id, page_id)
);
create index site_page_versions_hash on ov.site_page_versions (page_id, content_hash);
create trigger site_page_versions_append_only before update or delete on ov.site_page_versions for each row execute function ov.guard_append_only();

-- A page can only point at its own versions.
alter table ov.site_pages add constraint site_pages_live_version foreign key (live_version_id, id) references ov.site_page_versions (id, page_id);
alter table ov.site_pages add constraint site_pages_variant_version foreign key (variant_version_id, id) references ov.site_page_versions (id, page_id);

create or replace function ov.guard_site_page() returns trigger language plpgsql as $$
begin
  if new.slug is distinct from old.slug or new.kind is distinct from old.kind or new.account_id is distinct from old.account_id
     or new.external_ref is distinct from old.external_ref or new.created_at is distinct from old.created_at then
    raise exception 'a site page''s slug, kind, owner and origin are immutable';
  end if;
  if old.live_version_id is not null and new.live_version_id is null then
    raise exception 'a live site page always has a live version';
  end if;
  return new;
end $$;
create trigger site_pages_guard before update on ov.site_pages for each row execute function ov.guard_site_page();
create trigger site_pages_no_delete before delete on ov.site_pages for each row execute function ov.guard_append_only();

-- ---------------------------------------------------------------------------------------------
-- Redirects on the marketing host. The current state points at the latest version; every change, including a revert
-- to an earlier target, is a new version (a revert is just another exact version).
create table ov.site_redirects (
  id uuid primary key default gen_random_uuid(),
  path text not null unique check (path ~ '^/[A-Za-z0-9][A-Za-z0-9._~/-]{0,199}$' and path !~ '^/(r|_next|api|\.well-known)(/|$)'),
  account_id text not null references ov.accounts(id),
  current_version_id uuid,
  state_hash text not null check (state_hash ~ '^[0-9a-f]{64}$'),
  last_external_ref text not null,
  last_action_key text,
  created_at timestamptz not null default ov.now(),
  updated_at timestamptz not null default ov.now()
);
create index site_redirects_last_external_ref on ov.site_redirects (last_external_ref);

create table ov.site_redirect_versions (
  id uuid primary key default gen_random_uuid(),
  redirect_id uuid not null references ov.site_redirects(id),
  seq int not null check (seq >= 1),
  target text check (target ~ '^https://'), -- null: the path no longer redirects
  status int check (status in (301, 302, 307, 308)),
  state_hash text not null check (state_hash ~ '^[0-9a-f]{64}$'),
  action_key text,
  external_ref text not null,
  created_at timestamptz not null default ov.now(),
  unique (redirect_id, seq),
  unique (id, redirect_id),
  check ((target is null) = (status is null))
);
create trigger site_redirect_versions_append_only before update or delete on ov.site_redirect_versions for each row execute function ov.guard_append_only();
alter table ov.site_redirects add constraint site_redirects_current_version foreign key (current_version_id, id) references ov.site_redirect_versions (id, redirect_id);

create or replace function ov.guard_site_redirect() returns trigger language plpgsql as $$
begin
  if new.path is distinct from old.path or new.account_id is distinct from old.account_id or new.created_at is distinct from old.created_at then
    raise exception 'a site redirect''s path, owner and creation time are immutable';
  end if;
  return new;
end $$;
create trigger site_redirects_guard before update on ov.site_redirects for each row execute function ov.guard_site_redirect();
create trigger site_redirects_no_delete before delete on ov.site_redirects for each row execute function ov.guard_append_only();

-- ---------------------------------------------------------------------------------------------
-- Idempotency: a write repeated with the same key gets the first answer; the same key with another request is refused.
create table ov.site_idempotency (
  account_id text not null references ov.accounts(id),
  key text not null check (length(key) between 1 and 200),
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  status int not null,
  body jsonb not null,
  created_at timestamptz not null default ov.now(),
  primary key (account_id, key)
);
create trigger site_idempotency_append_only before update or delete on ov.site_idempotency for each row execute function ov.guard_append_only();

-- ---------------------------------------------------------------------------------------------
-- Counters per page version and day: views, calls to action followed and calculator uses, split into requests that
-- prove nothing about their sender and requests the ingest classification filtered (crawlers, scanners, prefetch).
create table ov.site_page_stats (
  page_id uuid not null references ov.site_pages(id),
  version_hash text not null check (version_hash ~ '^[0-9a-f]{64}$'),
  day date not null,
  views int not null default 0 check (views >= 0),
  cta_clicks int not null default 0 check (cta_clicks >= 0),
  tool_uses int not null default 0 check (tool_uses >= 0),
  filtered int not null default 0 check (filtered >= 0),
  primary key (page_id, version_hash, day)
);

-- ---------------------------------------------------------------------------------------------
-- Grants and row-level security
grant select, insert, update on ov.site_pages, ov.site_redirects to ov_app;
grant select, insert on ov.site_page_versions, ov.site_redirect_versions, ov.site_idempotency to ov_app;
grant select on ov.site_page_stats to ov_app;
grant select on ov.site_pages, ov.site_page_versions, ov.site_redirects, ov.site_redirect_versions, ov.site_page_stats to ov_reconciler, ov_learning, ov_web, ov_monitor;
grant select on ov.site_pages, ov.site_page_versions, ov.site_redirects, ov.site_redirect_versions to ov_ingest;
grant select, insert, update on ov.site_page_stats to ov_ingest;

alter table ov.site_pages enable row level security;
alter table ov.site_page_versions enable row level security;
alter table ov.site_redirects enable row level security;
alter table ov.site_redirect_versions enable row level security;
alter table ov.site_idempotency enable row level security;
alter table ov.site_page_stats enable row level security;

create policy internal_roles on ov.site_pages to ov_app, ov_reconciler, ov_learning, ov_monitor using (true) with check (true);
create policy web_members on ov.site_pages to ov_web using (ov.web_member()) with check (ov.web_member());
create policy ingest_read on ov.site_pages for select to ov_ingest using (live_version_id is not null);

create policy internal_roles on ov.site_page_versions to ov_app, ov_reconciler, ov_learning, ov_monitor using (true) with check (true);
create policy web_members on ov.site_page_versions to ov_web using (ov.web_member()) with check (ov.web_member());
-- The public reads only versions that are live now.
create policy ingest_read on ov.site_page_versions for select to ov_ingest
  using (exists (select 1 from ov.site_pages p where p.id = site_page_versions.page_id and (p.live_version_id = site_page_versions.id or p.variant_version_id = site_page_versions.id)));

create policy internal_roles on ov.site_redirects to ov_app, ov_reconciler, ov_learning, ov_monitor using (true) with check (true);
create policy web_members on ov.site_redirects to ov_web using (ov.web_member()) with check (ov.web_member());
create policy ingest_read on ov.site_redirects for select to ov_ingest using (true);

create policy internal_roles on ov.site_redirect_versions to ov_app, ov_reconciler, ov_learning, ov_monitor using (true) with check (true);
create policy web_members on ov.site_redirect_versions to ov_web using (ov.web_member()) with check (ov.web_member());
create policy ingest_read on ov.site_redirect_versions for select to ov_ingest
  using (exists (select 1 from ov.site_redirects r where r.id = site_redirect_versions.redirect_id and r.current_version_id = site_redirect_versions.id));

create policy internal_roles on ov.site_idempotency to ov_app using (true) with check (true);

create policy internal_roles on ov.site_page_stats to ov_app, ov_reconciler, ov_learning, ov_monitor using (true) with check (true);
create policy web_members on ov.site_page_stats to ov_web using (ov.web_member()) with check (ov.web_member());
-- Counters only for versions that are live now.
create or replace function ov.site_version_is_live(p_page uuid, p_hash text) returns boolean language sql stable as $$
  select exists (select 1 from ov.site_page_versions v join ov.site_pages p on p.id = v.page_id
                  where v.page_id = p_page and v.content_hash = p_hash and (p.live_version_id = v.id or p.variant_version_id = v.id))
$$;
create policy ingest_count on ov.site_page_stats to ov_ingest
  using (ov.site_version_is_live(site_page_stats.page_id, site_page_stats.version_hash))
  with check (ov.site_version_is_live(site_page_stats.page_id, site_page_stats.version_hash));
