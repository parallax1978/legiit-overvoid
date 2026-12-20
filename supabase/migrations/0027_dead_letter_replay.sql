-- Dead-letter list with selective replay (plan section 11). A job that ran out of attempts stays dead, with its last
-- error, until an operator replays it from the dashboard. The dashboard can move a job only from dead to queued, due
-- now, with its attempts counted afresh; the replay is attributed to the person. The run itself re-checks everything
-- it always checks (pause, grants, every approval, the seller rule), so a replay can never bypass a review.
alter table ov.jobs add column replays int not null default 0;
alter table ov.jobs add column replayed_by uuid references ov.users(id);
alter table ov.jobs add column replayed_at timestamptz;

grant update (state) on ov.jobs to ov_web;
create trigger web_guard before update on ov.jobs for each row execute function ov.guard_web_write('operator', 'dashboard');

create or replace function ov.stamp_web_replay() returns trigger language plpgsql as $$
begin
  if current_user <> 'ov_web' then return new; end if;
  if old.state <> 'dead' or new.state <> 'queued' then
    raise exception 'the dashboard can only replay a dead job (% -> %)', old.state, new.state;
  end if;
  new.due_at := ov.now();
  new.attempts := 0;
  new.lease_until := null;
  new.updated_at := ov.now();
  new.replays := old.replays + 1;
  new.replayed_by := ov.actor_id();
  new.replayed_at := ov.now();
  return new;
end $$;
create trigger web_stamp before update on ov.jobs for each row execute function ov.stamp_web_replay();
