-- Defence in depth for dashboard writes (owner decision 18; plan section 9, item 17). The web role (ov_web) can write
-- only what a person's role allows, and every write is attributed to the signed-in person. The application checks the
-- same rules first; these guards hold even if application code were bypassed. Jobs, the reconciler, learning and the
-- monitor run under their own roles and are unaffected.

create or replace function ov.actor_id() returns uuid language plpgsql stable as $$
begin
  return nullif(current_setting('ov.actor_user_id', true), '')::uuid;
exception when invalid_text_representation then
  return null;
end $$;

create or replace function ov.actor_via() returns text language sql stable as $$
  select coalesce(current_setting('ov.actor_via', true), '');
$$;

-- True when the acting person is active and holds one of the roles; the owner holds every staff authority.
create or replace function ov.actor_has_role(p_roles text[]) returns boolean language sql stable security definer set search_path = ov as $$
  select exists (select 1 from ov.users u join ov.user_roles r on r.user_id = u.id
                 where u.id = ov.actor_id() and u.active and (r.role = any(p_roles) or (r.role = 'owner' and u.is_owner)));
$$;

create or replace function ov.actor_is_owner() returns boolean language sql stable security definer set search_path = ov as $$
  select exists (select 1 from ov.users u join ov.user_roles r on r.user_id = u.id
                 where u.id = ov.actor_id() and u.active and u.is_owner and r.role = 'owner');
$$;

-- Generic guard: TG_ARGV[0] is a comma-separated role list, TG_ARGV[1] the allowed channels ("dashboard" or
-- "dashboard,chat"). Rows that belong to Chris's personal identity need the owner.
create or replace function ov.guard_web_write() returns trigger language plpgsql as $$
declare v_roles text[] := string_to_array(tg_argv[0], ','); v_via text[] := string_to_array(tg_argv[1], ','); v_identity text;
begin
  if current_user <> 'ov_web' then return coalesce(new, old); end if;
  if ov.actor_id() is null or not (ov.actor_via() = any(v_via)) then
    raise exception 'a signed-in person on the dashboard is required to change %', tg_table_name;
  end if;
  if not ov.actor_has_role(v_roles) then
    raise exception 'role % required to change %', tg_argv[0], tg_table_name;
  end if;
  if tg_op <> 'DELETE' and to_jsonb(new) ? 'identity' then
    v_identity := to_jsonb(new)->>'identity';
    if v_identity = 'chris_personal' and not ov.actor_is_owner() then
      raise exception 'only the owner can change connections, accounts or grants for his personal identity';
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

create trigger web_guard before insert or update or delete on ov.pause_controls for each row execute function ov.guard_web_write('operator', 'dashboard,chat');
create trigger web_guard before insert or update or delete on ov.grants for each row execute function ov.guard_web_write('operator', 'dashboard');
create trigger web_guard before insert or update or delete on ov.accounts for each row execute function ov.guard_web_write('operator', 'dashboard');
create trigger web_guard before insert or update or delete on ov.connections for each row execute function ov.guard_web_write('operator', 'dashboard');
create trigger web_guard before insert or update or delete on ov.alert_destinations for each row execute function ov.guard_web_write('operator', 'dashboard');
create trigger web_guard before insert or update or delete on ov.settings for each row execute function ov.guard_web_write('operator', 'dashboard');
create trigger web_guard before insert or update or delete on ov.users for each row execute function ov.guard_web_write('owner', 'dashboard');
create trigger web_guard before insert or update or delete on ov.user_roles for each row execute function ov.guard_web_write('owner', 'dashboard');
create trigger web_guard before insert or update or delete on ov.shared_instructions for each row execute function ov.guard_web_write('instruction_editor', 'dashboard,chat');
create trigger web_guard before insert or update or delete on ov.cmo_directions for each row execute function ov.guard_web_write('instruction_editor', 'dashboard,chat');
create trigger web_guard before update on ov.paid_proposals for each row execute function ov.guard_web_write('purchase_approver', 'dashboard');

-- Attribution: whoever is signed in is recorded, whatever the client sent.
create or replace function ov.stamp_web_actor() returns trigger language plpgsql as $$
begin
  if current_user <> 'ov_web' then return new; end if;
  case tg_table_name
    when 'pause_controls' then new.changed_by := ov.actor_id(); new.changed_at := ov.now();
    when 'grants' then if tg_op = 'INSERT' then new.granted_by := ov.actor_id(); end if;
    when 'shared_instructions' then if tg_op = 'INSERT' then new.created_by := ov.actor_id(); end if;
    when 'cmo_directions' then if tg_op = 'INSERT' then new.created_by := ov.actor_id(); end if;
    when 'paid_proposals' then if new.requested is distinct from old.requested then new.requested_by := ov.actor_id(); end if;
    else null;
  end case;
  return new;
end $$;
create trigger web_stamp before insert or update on ov.pause_controls for each row execute function ov.stamp_web_actor();
create trigger web_stamp before insert or update on ov.grants for each row execute function ov.stamp_web_actor();
create trigger web_stamp before insert or update on ov.shared_instructions for each row execute function ov.stamp_web_actor();
create trigger web_stamp before insert or update on ov.cmo_directions for each row execute function ov.stamp_web_actor();
create trigger web_stamp before update on ov.paid_proposals for each row execute function ov.stamp_web_actor();

-- A decision is always the signed-in person's own, made on the dashboard: the chat, a job or a deploy cannot decide.
-- Only ov_web holds insert on approval_decisions (0004), so no other role can record one at all.
create or replace function ov.guard_approval_decision() returns trigger language plpgsql as $$
begin
  if current_user = 'ov_web' and (ov.actor_via() <> 'dashboard' or new.decider_user_id is distinct from ov.actor_id()) then
    raise exception 'a decision can only be recorded by the signed-in person on the dashboard';
  end if;
  return new;
end $$;
create trigger approval_decisions_guard before insert on ov.approval_decisions for each row execute function ov.guard_approval_decision();
create trigger approval_decisions_append_only before update or delete on ov.approval_decisions for each row execute function ov.guard_append_only();

-- The web role moves an action only out of pending review, and to "scheduled" only when every requirement is satisfied.
-- Dispatch re-checks every requirement, scope and authority again before anything is sent.
create or replace function ov.guard_web_action() returns trigger language plpgsql as $$
begin
  if current_user <> 'ov_web' then return new; end if;
  if ov.actor_via() <> 'dashboard' or ov.actor_id() is null then raise exception 'actions change only through a dashboard decision'; end if;
  if old.state <> 'pending_review' or new.state not in ('scheduled', 'declined', 'pending_review') then
    raise exception 'the dashboard can only release or decline an action waiting for review (% -> %)', old.state, new.state;
  end if;
  if new.state = 'scheduled' and exists (select 1 from ov.action_requirements r where r.action_id = new.id and r.state <> 'satisfied') then
    raise exception 'action % still has open requirements', new.id;
  end if;
  if new.payload is distinct from old.payload or new.recipients is distinct from old.recipients or new.attachments is distinct from old.attachments
     or new.live_target is distinct from old.live_target or new.account_id is distinct from old.account_id or new.asset_version_id is distinct from old.asset_version_id
     or new.operation is distinct from old.operation or new.content_hash is distinct from old.content_hash then
    raise exception 'a decision cannot change what an action sends';
  end if;
  return new;
end $$;
create trigger web_action_guard before update on ov.actions for each row execute function ov.guard_web_action();

-- The owner removes a staff role from the dashboard (the guard above still requires the owner).
grant delete on ov.user_roles to ov_web;

-- The clock must name the system clock explicitly: inside a function whose search path puts ov first (for example
-- the review-control guard), an unqualified now() resolved to ov.now() itself and recursed when no test clock was set.
create or replace function ov.now() returns timestamptz language sql stable as $$
  select coalesce(nullif(current_setting('ov.now', true), '')::timestamptz, pg_catalog.now())
$$;

-- A job class isolated for unusual usage is released by an operator on the dashboard, attributed to them. It can be
-- isolated again later (the monitor re-isolates a released class whose usage again runs far outside its range).
grant update on ov.job_class_isolation to ov_app;
create trigger web_guard before update on ov.job_class_isolation for each row execute function ov.guard_web_write('operator', 'dashboard');
create or replace function ov.stamp_web_release() returns trigger language plpgsql as $$
begin
  if current_user = 'ov_web' then
    if new.job_class is distinct from old.job_class or new.isolated_at is distinct from old.isolated_at or new.reason is distinct from old.reason then
      raise exception 'the dashboard can only release an isolated job class';
    end if;
    new.released_by := ov.actor_id();
    new.released_at := coalesce(new.released_at, ov.now());
  end if;
  return new;
end $$;
create trigger web_stamp before update on ov.job_class_isolation for each row execute function ov.stamp_web_release();
