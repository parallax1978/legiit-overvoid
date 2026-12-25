-- The Overview's briefing opens with what happened since the reader's previous visit. Two timestamps per person keep
-- that: when they last opened the Overview, and when the visit before it ended. Nothing else is recorded about a
-- visit, and the timestamps grant nothing.
alter table ov.users add column overview_seen_at timestamptz;
alter table ov.users add column overview_seen_before timestamptz;

-- Notes the signed-in person's own visit and returns the time the briefing counts from (null on a first visit).
-- A new visit begins when the Overview was last opened more than p_gap ago; until then the same visit continues, so
-- reloading the screen or changing its period does not move the point the briefing counts from.
create or replace function ov.web_note_visit(p_at timestamptz, p_gap interval) returns timestamptz
language sql volatile security definer set search_path = ov as $$
  update ov.users set
    overview_seen_before = case when overview_seen_at is not null and overview_seen_at < p_at - p_gap then overview_seen_at else overview_seen_before end,
    overview_seen_at = greatest(overview_seen_at, p_at)
  where id = ov.actor_id() and active
  returning overview_seen_before;
$$;
revoke all on function ov.web_note_visit(timestamptz, interval) from public;
grant execute on function ov.web_note_visit(timestamptz, interval) to ov_web;
