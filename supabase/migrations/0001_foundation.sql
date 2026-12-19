-- Legiit Overvoid: foundation schema. Postgres is the only business truth.
-- Owner decisions referenced as OD-nn (docs/BRIEF.md).

create extension if not exists pgcrypto;

create schema if not exists ov;
create schema if not exists ov_contacts; -- contact data stored apart from analytics

-- The engine's clock. Each transaction sets ov.now from the engine clock (real time in production, the fake clock in
-- simulation), so every recorded timestamp follows the same clock as the decisions that wrote it.
create or replace function ov.now() returns timestamptz language sql stable as $$
  select coalesce(nullif(current_setting('ov.now', true), '')::timestamptz, now())
$$;

-- Database roles. The runtime login switches into one of these per transaction (SET LOCAL ROLE), so grants apply.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'ov_app') then create role ov_app nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'ov_reconciler') then create role ov_reconciler nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'ov_learning') then create role ov_learning nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'ov_web') then create role ov_web nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'ov_monitor') then create role ov_monitor nologin; end if;
end $$;

grant usage on schema ov to ov_app, ov_reconciler, ov_learning, ov_web, ov_monitor;
grant usage on schema ov_contacts to ov_app, ov_reconciler, ov_web;

-- ---------------------------------------------------------------------------------------------
-- Environment identity: checked when adapters start. Emulator hosts are refused in production, real hosts elsewhere.
create table ov.env_identity (
  id int primary key default 1 check (id = 1),
  name text not null check (name in ('production', 'staging', 'test', 'simulation')),
  target_kind text not null check (target_kind in ('real', 'emulator')),
  project_ref text not null,
  created_at timestamptz not null default ov.now(),
  check ((name = 'production') = (target_kind = 'real'))
);

-- ---------------------------------------------------------------------------------------------
-- People, roles and owner-only authority (OD-16, OD-18)
create table ov.users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  display_name text not null,
  is_owner boolean not null default false,
  mfa_enrolled boolean not null default false,
  active boolean not null default true,
  created_at timestamptz not null default ov.now()
);
create unique index users_single_owner on ov.users ((true)) where is_owner; -- the owner role is Chris's alone

create table ov.user_roles (
  user_id uuid not null references ov.users(id) on delete cascade,
  role text not null check (role in ('owner', 'reviewer', 'instruction_editor', 'purchase_approver', 'operator', 'viewer')),
  granted_by uuid references ov.users(id),
  granted_at timestamptz not null default ov.now(),
  primary key (user_id, role)
);
create or replace function ov.guard_owner_role() returns trigger language plpgsql as $$
begin
  if new.role = 'owner' and not exists (select 1 from ov.users u where u.id = new.user_id and u.is_owner) then
    raise exception 'only the owner account can hold the owner role';
  end if;
  return new;
end $$;
create trigger user_roles_owner before insert or update on ov.user_roles for each row execute function ov.guard_owner_role();

-- Actor context for owner-only changes: set by the authenticated dashboard route, never by jobs, chat or deploys.
create or replace function ov.actor_is_owner_on_dashboard() returns boolean language sql stable as $$
  select coalesce(current_setting('ov.actor_via', true), '') = 'dashboard'
     and exists (select 1 from ov.users u join ov.user_roles r on r.user_id = u.id
                 where u.id::text = coalesce(current_setting('ov.actor_user_id', true), '') and u.is_owner and u.active and r.role = 'owner');
$$;

-- ---------------------------------------------------------------------------------------------
-- Identities and accounts (OD-07). Superstar SEO is excluded completely: only these two identities exist.
create table ov.identities (
  id text primary key check (id in ('legiit', 'chris_personal')),
  display_name text not null
);
insert into ov.identities values ('legiit', 'Legiit'), ('chris_personal', 'Chris M. Walker (personal accounts)');

create table ov.accounts (
  id text primary key,
  identity text not null references ov.identities(id),
  channel text not null,
  provider text not null,
  external_id text not null,
  display_name text not null,
  created_at timestamptz not null default ov.now(),
  unique (provider, external_id),
  unique (id, identity)
);

create table ov.connections (
  id uuid primary key default gen_random_uuid(),
  provider text not null,
  identity text not null references ov.identities(id),
  status text not null check (status in ('connected', 'expired', 'revoked', 'error', 'pending')),
  scopes text[] not null default '{}',
  secret_ref text, -- reference into the vault; never the secret itself
  expires_at timestamptz,
  last_checked_at timestamptz,
  last_error text,
  created_at timestamptz not null default ov.now()
);

-- Standing grants: one per account, bound to the account's identity by a composite key (a mismatch is refused).
create table ov.grants (
  id uuid primary key default gen_random_uuid(),
  account_id text not null,
  identity text not null,
  operations text[] not null,
  audiences jsonb not null default '[]',
  domains text[] not null default '{}',
  exclusions jsonb not null default '[]',
  brand_rules jsonb not null default '{}',
  limits jsonb not null default '{}',
  granted_by uuid not null references ov.users(id),
  granted_at timestamptz not null default ov.now(),
  expires_at timestamptz,
  revoked_at timestamptz,
  foreign key (account_id, identity) references ov.accounts(id, identity)
);
create unique index grants_one_active on ov.grants (account_id) where revoked_at is null;

create table ov.capability_status (
  operation text not null,
  account_id text not null default '*',
  status text not null check (status in ('unsupported', 'manual', 'needs_connection', 'needs_review', 'implemented_unverified', 'tested_in_sandbox', 'verified_live', 'degraded', 'blocked')),
  last_check_at timestamptz,
  fix text,
  restriction jsonb not null default '{}', -- verified platform restriction for this operation, with source and date
  primary key (operation, account_id)
);

create table ov.model_certificates (
  id uuid primary key default gen_random_uuid(),
  capability text not null,
  model_id text not null, -- dated model id the gate passed
  instructions_hash text not null,
  tools_hash text not null,
  validators_hash text not null,
  cert_hash text not null unique,
  passed_at timestamptz not null default ov.now(),
  valid boolean not null default true,
  report jsonb not null default '{}'
);

-- ---------------------------------------------------------------------------------------------
-- Pause controls at organisation, campaign, account, channel and spend-category level.
create table ov.pause_controls (
  scope_kind text not null check (scope_kind in ('org', 'campaign', 'account', 'channel', 'spend_category', 'family')),
  scope_id text not null,
  paused boolean not null,
  changed_by uuid references ov.users(id),
  changed_at timestamptz not null default ov.now(),
  reason text,
  primary key (scope_kind, scope_id)
);

-- Review controls A and B (OD-14 to OD-16): on at install, owner-only, independent, audited.
create table ov.review_controls (
  control text primary key check (control in ('review_a', 'review_b')),
  enabled boolean not null,
  changed_by uuid references ov.users(id),
  changed_at timestamptz not null default ov.now()
);
insert into ov.review_controls (control, enabled) values ('review_a', true), ('review_b', true);
create table ov.review_control_history (
  id bigserial primary key,
  control text not null,
  enabled boolean not null,
  changed_by uuid,
  changed_at timestamptz not null default ov.now()
);
create or replace function ov.guard_review_controls() returns trigger language plpgsql security definer set search_path = ov, pg_catalog as $$
begin
  if tg_op <> 'UPDATE' then raise exception 'review controls cannot be added or removed'; end if;
  if new.control <> old.control then raise exception 'control id is fixed'; end if;
  if not ov.actor_is_owner_on_dashboard() then
    raise exception 'only the owner, signed in on the dashboard, can change review controls (OD-16)';
  end if;
  new.changed_at := ov.now();
  new.changed_by := current_setting('ov.actor_user_id', true)::uuid;
  insert into ov.review_control_history (control, enabled, changed_by) values (new.control, new.enabled, new.changed_by);
  return new;
end $$;
create trigger review_controls_guard before insert or update or delete on ov.review_controls for each row execute function ov.guard_review_controls();

-- Chris's priorities (OD-01, OD-02): owner-only; learning cannot change them.
create table ov.priorities (
  version int primary key,
  record jsonb not null,
  set_by uuid references ov.users(id),
  set_at timestamptz not null default ov.now()
);
create or replace function ov.guard_priorities() returns trigger language plpgsql as $$
begin
  if tg_op <> 'INSERT' then raise exception 'priority versions are immutable'; end if;
  if (select count(*) from ov.priorities) > 0 and not ov.actor_is_owner_on_dashboard() then
    raise exception 'only the owner can change priorities';
  end if;
  return new;
end $$;
create trigger priorities_guard before insert or update or delete on ov.priorities for each row execute function ov.guard_priorities();

-- ---------------------------------------------------------------------------------------------
-- Audit log: append-only.
create table ov.audit_log (
  id bigserial primary key,
  at timestamptz not null default ov.now(),
  actor text not null,
  action text not null,
  subject text,
  detail jsonb not null default '{}'
);
create or replace function ov.guard_append_only() returns trigger language plpgsql as $$
begin raise exception '% is append-only', tg_table_name; end $$;
create trigger audit_append_only before update or delete on ov.audit_log for each row execute function ov.guard_append_only();
