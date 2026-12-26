-- A plan waits for the owner (Chris, 2026-12-26; D-103). Until now a strategy was a version Overvoid wrote and put to
-- work at once: nobody could approve it, turn it down or change its wording. From here a new version is stored as
-- "waiting" and sets nothing in motion. Overvoid works from the newest version the owner approved, and goes on doing
-- so while another waits. The owner can also change a plan's wording himself, and leave a proposed campaign out
-- before he approves the plan.
--
--   waiting   written, not yet decided
--   approved  the owner approved it; the newest approved version is the plan in use
--   rejected  the owner turned it down
--   replaced  a newer version was written before this one was decided
alter table ov.strategies
  add column state text not null default 'waiting' check (state in ('waiting', 'approved', 'rejected', 'replaced')),
  add column decided_by uuid references ov.users(id),
  add column decided_at timestamptz,
  add column decision_note text check (decision_note is null or length(decision_note) <= 2000),
  -- Keys of the campaigns this plan proposes that the owner left out: no campaign is prepared for one.
  add column left_out text[] not null default '{}',
  -- The wording as the model wrote it, kept from the first time a person changes it.
  add column original_body jsonb,
  add column edited_by uuid references ov.users(id),
  add column edited_at timestamptz;

-- Every version written before this rule was put to work when it was written: each was the plan in use in its time.
-- Nobody approved one, so none carries a name; the screen says so and offers the owner his own approval.
update ov.strategies set state = 'approved';
create index strategies_in_use on ov.strategies (version desc) where state = 'approved';

-- The owner decides a plan and may reword it. Nothing else about it can be changed from the dashboard: not what it
-- was written from, not who wrote it, not its place in the history.
grant update on ov.strategies to ov_web;
create trigger web_guard before insert or update or delete on ov.strategies for each row execute function ov.guard_web_write('owner', 'dashboard');
create function ov.web_decides_plan_only() returns trigger language plpgsql set search_path = '' as $$
begin
  if current_user <> 'ov_web' then return new; end if;
  if (new.id, new.version, new.inputs, new.input_hash, new.reason, new.role_run_id, new.evidence_class, new.created_at)
     is distinct from (old.id, old.version, old.inputs, old.input_hash, old.reason, old.role_run_id, old.evidence_class, old.created_at) then
    raise exception 'only a plan''s decision, its wording and the campaigns left out can be changed from the dashboard';
  end if;
  return new;
end $$;
create trigger web_plan_only before update on ov.strategies for each row execute function ov.web_decides_plan_only();
