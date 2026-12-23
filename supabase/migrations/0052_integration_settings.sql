-- Marketing integrations managed from the dashboard (D-069).
--
-- Every marketing setting that used to live only in the host's environment (OAuth clients, the alert destination,
-- per-account addresses, tracking origins, the chat's model, an optional AI Gateway key) can now be entered,
-- replaced and removed on the dashboard. This extends the vault-backed store of migration 0012: secret values go to
-- the vault under the same ov/app/<uuid> names, and this table keeps only the reference, or the value itself when it
-- is not a secret. A row that is `removed` is kept on purpose: it says the owner took the setting away, so a value
-- left in the host's environment is never used again.
--
-- Only these names can be stored. The database connection, the scheduler and recovery tokens, sign-in, the state
-- secret, deployment and hosting credentials are not integrations and stay in the host's own secret store.

create table ov.integration_settings (
  name text primary key check (
    name ~ '^OV_OAUTH_(GOOGLE|META|THREADS|X|LINKEDIN|TIKTOK|PINTEREST|MICROSOFT)_(CLIENT_ID|CLIENT_SECRET)$'
    or name ~ '^OV_HOST_[A-Z0-9_]+$'
    or name in ('OV_OAUTH_META_CONFIG_ID', 'OV_ALERT_URL', 'OV_EVENT_ORIGINS', 'OV_SITE_ORIGIN', 'OV_SHORT_LINK_BASE', 'OV_CMO_MODEL', 'AI_GATEWAY_API_KEY')),
  secret boolean not null,
  value text,
  secret_ref text unique,
  removed boolean not null default false,
  updated_by uuid references ov.users(id),
  updated_at timestamptz not null default ov.now(),
  -- A secret is never stored in this table, only its vault name.
  constraint integration_settings_shape check (
    (removed and value is null and secret_ref is null)
    or (not removed and secret and value is null and secret_ref is not null)
    or (not removed and not secret and value is not null and secret_ref is null)),
  constraint integration_settings_secret_names check (secret = (name ~ '_CLIENT_SECRET$' or name in ('OV_ALERT_URL', 'AI_GATEWAY_API_KEY')))
);

-- The latest check of each integration's credentials: what was asked, in words a person can act on. Never a value.
create table ov.integration_checks (
  integration text primary key check (integration ~ '^[a-z0-9_:]{1,60}$'),
  outcome text not null check (outcome in ('passed', 'refused', 'unconfirmed')),
  detail text not null check (length(detail) <= 1000),
  checked_at timestamptz not null default ov.now(),
  checked_by uuid references ov.users(id)
);

-- Setup steps a person did on the provider's own site and ticked off, so a setup can be left and resumed.
create table ov.integration_steps (
  integration text not null check (integration ~ '^[a-z0-9_:]{1,60}$'),
  step text not null check (step ~ '^[a-z0-9_]{1,60}$'),
  done_by uuid references ov.users(id),
  done_at timestamptz not null default ov.now(),
  primary key (integration, step)
);

grant select, insert, update on ov.integration_settings to ov_web;
grant select, insert, update on ov.integration_checks to ov_web;
grant select, insert, delete on ov.integration_steps to ov_web;
grant select on ov.integration_settings, ov.integration_checks, ov.integration_steps to ov_app, ov_reconciler, ov_learning, ov_monitor;
do $$
declare t text;
begin
  foreach t in array array['integration_settings', 'integration_checks', 'integration_steps'] loop
    execute format('alter table ov.%I enable row level security', t);
    execute format('create policy internal_roles on ov.%I to ov_app, ov_reconciler, ov_learning, ov_monitor using (true) with check (true)', t);
    execute format('create policy web_members on ov.%I to ov_web using (ov.web_member()) with check (ov.web_member())', t);
  end loop;
end $$;

-- Application credentials belong to the owner alone. Connecting an account with a person's own key or sign-in stays
-- with the operator role, as before.
create trigger web_guard before insert or update or delete on ov.integration_settings for each row execute function ov.guard_web_write('owner', 'dashboard');
create trigger web_guard before insert or update or delete on ov.app_credentials for each row execute function ov.guard_web_write('owner', 'dashboard');
create trigger web_guard before insert or update or delete on ov.integration_checks for each row execute function ov.guard_web_write('operator', 'dashboard');
create trigger web_guard before insert or update or delete on ov.integration_steps for each row execute function ov.guard_web_write('operator', 'dashboard');

-- Whoever is signed in is recorded, whatever the client sent.
create or replace function ov.stamp_integration_actor() returns trigger language plpgsql as $$
begin
  if current_user <> 'ov_web' then return new; end if;
  case tg_table_name
    when 'integration_checks' then new.checked_by := ov.actor_id();
    when 'integration_steps' then new.done_by := ov.actor_id();
    else new.updated_by := ov.actor_id();
  end case;
  return new;
end $$;
create trigger web_stamp before insert or update on ov.integration_settings for each row execute function ov.stamp_integration_actor();
create trigger web_stamp before insert or update on ov.app_credentials for each row execute function ov.stamp_integration_actor();
create trigger web_stamp before insert or update on ov.integration_checks for each row execute function ov.stamp_integration_actor();
create trigger web_stamp before insert on ov.integration_steps for each row execute function ov.stamp_integration_actor();

-- Taking the alert destination away stops the database's own posts too (the monitor and the daily summary).
create or replace function ov.clear_alert_destination() returns boolean language plpgsql security definer set search_path = ov, pg_catalog as $$
declare v_had boolean;
begin
  update ov.alert_destinations set active = false where id = 'owner' and active;
  v_had := found;
  if exists (select 1 from pg_namespace where nspname = 'vault') then
    execute 'delete from vault.secrets where name = $1' using 'overvoid_alert_url';
  end if;
  return v_had;
end $$;
revoke all on function ov.clear_alert_destination() from public;
grant execute on function ov.clear_alert_destination() to ov_app;

-- The model candidates are the owner's choice of which models Overvoid may try. The web role still cannot touch any
-- model setting directly (0031); this function is the one way in, for the signed-in owner on the dashboard. It
-- changes the list only: every model still has to pass the private gate before it does any work, and the gate's
-- certificates and choices are untouched. The marker keeps a later deploy from writing its own list over the owner's.
create or replace function ov.set_model_configuration(p_key text, p_value jsonb) returns void language plpgsql security definer set search_path = ov, pg_catalog as $$
begin
  if not ov.actor_is_owner() or ov.actor_via() <> 'dashboard' then raise exception 'only the owner can change the models, on the dashboard'; end if;
  if p_key not in ('model.candidates', 'model.aliases') then raise exception 'not a model setting the dashboard manages'; end if;
  insert into ov.settings (key, value, updated_at) values (p_key, p_value, ov.now())
    on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at;
  insert into ov.settings (key, value, updated_at) values (p_key || '.managed_on', '"dashboard"', ov.now())
    on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at;
end $$;
revoke all on function ov.set_model_configuration(text, jsonb) from public;
grant execute on function ov.set_model_configuration(text, jsonb) to ov_web;
