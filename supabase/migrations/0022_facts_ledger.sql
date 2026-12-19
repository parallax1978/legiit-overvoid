-- The facts ledger, staff-recorded part (brief, "Persistent data": "Prefer first-party records and approved facts over
-- model memory. Keep source URL or record ID, supporting excerpt, date, permissions, freshness and claim scope").
--
-- Authorized staff (the owner and instruction editors) record a claim or an event on the dashboard with the public page
-- it comes from and the excerpt they copied from that page (src/engine/pipeline/facts.ts). The record is unverified,
-- and nothing reads an unverified fact, until the verification job (ov_app) reads that page and finds the excerpt, and
-- an event's title, on it. Staff never mark a fact verified themselves; they record only claim.* and event.* keys, and
-- never over a fact that came from another source (one without `recordedBy`). Who recorded it and when are stamped
-- from the signed-in person and the clock, whatever the client sent.

grant insert, update on ov.facts to ov_web;

-- The owner or an instruction editor, on the dashboard (not the chat). Row-level security already admits only active
-- members (0004).
create trigger web_guard before insert or update on ov.facts for each row execute function ov.guard_web_write('instruction_editor', 'dashboard');

create or replace function ov.guard_web_fact() returns trigger language plpgsql as $$
declare v_src jsonb;
begin
  if current_user <> 'ov_web' then return new; end if;
  if new.status <> 'unverified' or new.verified_at is not null then
    raise exception 'staff record a fact as unverified; only the verification job marks it verified, against its source page';
  end if;
  if new.key !~ '^(claim|event)\.[a-z0-9]+(-[a-z0-9]+)*$' then
    raise exception 'staff record claim.<name> and event.<name> facts only (not %)', new.key;
  end if;
  if tg_op = 'UPDATE' and (new.key is distinct from old.key or not coalesce(old.sources->0 ? 'recordedBy', false)) then
    raise exception 'fact % comes from another source and is not recorded over from the dashboard', old.key;
  end if;
  if jsonb_typeof(new.sources) = 'array' and jsonb_array_length(new.sources) = 1 then v_src := new.sources->0; end if;
  if v_src is null or jsonb_typeof(v_src) <> 'object' or coalesce(v_src->>'url', '') !~ '^https?://' or coalesce(v_src->>'excerpt', '') = '' then
    raise exception 'a recorded fact names its one source page and the excerpt copied from it';
  end if;
  -- Earlier readings of the page do not carry over to a new record; the value's age restarts only when it changed.
  new.sources := jsonb_build_array((v_src - 'readAt' - 'finalUrl') || jsonb_build_object(
    'recordedBy', ov.actor_id()::text,
    'recordedAt', ov.now(),
    'valueSince', case when tg_op = 'UPDATE' and new.value = old.value then coalesce(old.sources->0->'valueSince', old.sources->0->'recordedAt') else to_jsonb(ov.now()) end));
  return new;
end $$;
create trigger web_guard_fact before insert or update on ov.facts for each row execute function ov.guard_web_fact();
