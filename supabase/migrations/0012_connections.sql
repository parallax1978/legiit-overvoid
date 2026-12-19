-- Connections and credentials (plan section 14). Provider tokens and keys live in Supabase Vault; these tables keep
-- only reference names, expiry and what each sign-in covers. Discovery stores candidates; a person binds each asset
-- to an identity. Nothing here creates a grant: credentials, reachability and deployment grant no publishing rights.

-- ---------------------------------------------------------------------------------------------
-- Connections: one authorization (an OAuth sign-in or an API key) for one identity.
alter table ov.connections
  add column auth_kind text not null default 'oauth2' check (auth_kind in ('oauth2', 'api_key')),
  add column products text[] not null default '{}',          -- adapter ids this authorization serves
  add column refresh_secret_ref text,                        -- vault name of the refresh token, if any
  add column refresh_expires_at timestamptz,                 -- when the provider says the refresh token stops working
  add column token_issued_at timestamptz,                    -- when the current access token was issued
  add column external_user text,                             -- the provider's id for the person or key that authorized
  add column display_name text,
  add column meta jsonb not null default '{}',               -- non-secret settings entered with a key (e.g. a MAX domain)
  add column connected_by uuid references ov.users(id),
  add column updated_at timestamptz not null default ov.now(),
  add column revoked_at timestamptz;
create unique index connections_one_per_user on ov.connections (provider, identity, external_user) where external_user is not null;

alter table ov.accounts add column connection_id uuid references ov.connections(id);

-- Superstar SEO is excluded completely (owner decision 7): no account or candidate may name it.
create or replace function ov.names_excluded_brand(variadic p text[]) returns boolean language sql immutable as $$
  select exists (select 1 from unnest(p) t where lower(regexp_replace(coalesce(t, ''), '[^a-zA-Z0-9]', '', 'g')) like '%superstarseo%');
$$;
alter table ov.accounts add constraint accounts_no_excluded_brand check (not ov.names_excluded_brand(id, external_id, display_name));

-- ---------------------------------------------------------------------------------------------
-- One-time OAuth state. The browser carries an HMAC-signed token naming this row; the row is used once.
create table ov.oauth_states (
  id uuid primary key default gen_random_uuid(),
  sign_in text not null,
  identity text not null references ov.identities(id),
  products text[] not null,
  created_by uuid not null references ov.users(id),
  created_at timestamptz not null default ov.now(),
  expires_at timestamptz not null,
  used_at timestamptz
);

-- Assets a connection can reach, found by verified read endpoints. Candidates only: binding is a person's act.
create table ov.connection_candidates (
  id uuid primary key default gen_random_uuid(),
  connection_id uuid not null references ov.connections(id) on delete cascade,
  provider text not null,
  channel text not null,
  external_id text not null,
  display_name text not null,
  detail jsonb not null default '{}',
  discovered_at timestamptz not null default ov.now(),
  last_seen_at timestamptz not null default ov.now(),
  bound_account_id text references ov.accounts(id),
  unique (connection_id, provider, external_id),
  check (not ov.names_excluded_brand(external_id, display_name))
);

-- Per-account secondary secrets derived from a connection (a Facebook Page's access token).
create table ov.account_credentials (
  account_id text not null references ov.accounts(id),
  kind text not null check (kind in ('page_token')),
  connection_id uuid not null references ov.connections(id),
  secret_ref text not null,
  expires_at timestamptz,
  created_at timestamptz not null default ov.now(),
  primary key (account_id, kind)
);

-- Application-level keys that belong to no identity (an app-only bearer, a developer token, an answer engine key).
create table ov.app_credentials (
  key text primary key check (key ~ '^(app|ai):[a-z_]+$'),
  secret_ref text not null,
  updated_by uuid references ov.users(id),
  updated_at timestamptz not null default ov.now()
);

grant select, insert, update on ov.oauth_states, ov.connection_candidates to ov_web;
grant select, insert, update, delete on ov.app_credentials to ov_web;
grant select, delete on ov.account_credentials to ov_web;
grant select, insert, update on ov.connection_candidates to ov_app;
grant select, insert, update, delete on ov.account_credentials to ov_app;
grant select on ov.oauth_states, ov.app_credentials to ov_app;
grant select on ov.oauth_states, ov.connection_candidates, ov.account_credentials, ov.app_credentials to ov_reconciler, ov_learning, ov_monitor;
do $$
declare t text;
begin
  foreach t in array array['oauth_states', 'connection_candidates', 'account_credentials', 'app_credentials'] loop
    execute format('alter table ov.%I enable row level security', t);
    execute format('create policy internal_roles on ov.%I to ov_app, ov_reconciler, ov_learning, ov_monitor using (true) with check (true)', t);
    execute format('create policy web_members on ov.%I to ov_web using (ov.web_member()) with check (ov.web_member())', t);
  end loop;
end $$;

-- A connection that stopped working (revoked, expired, error) moves its accounts' operations to needs_connection.
-- It only ever lowers a status, and never for a connection that is connected, so it cannot enable anything.
create or replace function ov.connection_needs_connection(p_connection uuid, p_fix text) returns integer
language plpgsql security definer set search_path = ov, pg_catalog as $$
declare n integer;
begin
  if exists (select 1 from ov.connections where id = p_connection and status = 'connected') then
    raise exception 'connection % is connected', p_connection;
  end if;
  update ov.capability_status cs set status = 'needs_connection', fix = p_fix, last_check_at = ov.now()
   where cs.account_id in (select a.id from ov.accounts a where a.connection_id = p_connection)
     and cs.status not in ('blocked', 'unsupported', 'needs_connection');
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function ov.connection_needs_connection(uuid, text) from public;
grant execute on function ov.connection_needs_connection(uuid, text) to ov_app, ov_web;

-- ---------------------------------------------------------------------------------------------
-- Vault access (Supabase only). Secret names are confined to the ov/ prefix, so these functions can never read the
-- monitor's own vault entries; the one exception is reading the URL of an active alert destination. Reads are for workers (ov_app) only; the dashboard can store and delete, never read.
-- Locally and in tests the vault schema is absent and nothing is installed; the application then reports every
-- stored credential as unavailable. Run `select ov.install_vault_access()` after enabling Vault on an existing
-- database.
create or replace function ov.install_vault_access() returns boolean language plpgsql as $$
begin
  if not exists (select 1 from pg_namespace where nspname = 'vault') then return false; end if;
  execute $f$
  create or replace function ov.secret_put(p_name text, p_value text, p_description text default '') returns void
  language plpgsql security definer set search_path = ov, pg_catalog as $b$
  declare v_id uuid;
  begin
    if p_name is null or p_name !~ '^ov/[a-z]+/[0-9a-f-]{36}(/[a-z_]+)?$' then raise exception 'secret name is outside ov/'; end if;
    if p_value is null or p_value = '' then raise exception 'empty secret'; end if;
    select id into v_id from vault.secrets where name = p_name;
    if v_id is null then
      perform vault.create_secret(p_value, p_name, coalesce(p_description, ''));
    else
      perform vault.update_secret(v_id, p_value, p_name, coalesce(p_description, ''));
    end if;
  end $b$;
  $f$;
  execute $f$
  create or replace function ov.secret_get(p_name text) returns text
  language sql stable security definer set search_path = ov, pg_catalog as $b$
    select decrypted_secret from vault.decrypted_secrets where name = p_name
      and (p_name ~ '^ov/[a-z]+/[0-9a-f-]{36}(/[a-z_]+)?$'
           -- an alert destination's URL (0004 keeps its vault name in alert_destinations.secret_ref), never the monitor's token
           or (p_name <> 'overvoid_recovery_token' and exists (select 1 from ov.alert_destinations d where d.secret_ref = p_name and d.active)));
  $b$;
  $f$;
  execute $f$
  create or replace function ov.secret_delete(p_name text) returns void
  language plpgsql security definer set search_path = ov, pg_catalog as $b$
  begin
    if p_name is null or p_name !~ '^ov/[a-z]+/[0-9a-f-]{36}(/[a-z_]+)?$' then raise exception 'secret name is outside ov/'; end if;
    delete from vault.secrets where name = p_name;
  end $b$;
  $f$;
  execute 'revoke all on function ov.secret_put(text, text, text) from public';
  execute 'revoke all on function ov.secret_get(text) from public';
  execute 'revoke all on function ov.secret_delete(text) from public';
  execute 'grant execute on function ov.secret_put(text, text, text) to ov_app, ov_web';
  execute 'grant execute on function ov.secret_get(text) to ov_app';
  execute 'grant execute on function ov.secret_delete(text) to ov_app, ov_web';
  return true;
end $$;
revoke all on function ov.install_vault_access() from public;
select ov.install_vault_access();
