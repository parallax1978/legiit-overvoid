-- The learning role (learning and calibration) sets and tunes frequency, timing, follow-ups, listening volume and
-- measurement from provider limits, the account's own history and verified results (OD-20, OD-22), and nothing else.
-- Plan section 10: database grants stop it from touching evaluator criteria, campaign limits, approvals and the rest.
-- Grants are per table, and the operating-choice registry holds both kinds of value in one table, so this trigger
-- names the keys learning may write. Evaluator criteria (learning.min_sample, learning.rollout_share), the
-- experimentation share, paid limits, retention, review expiry and every other key stay with the owner and the deploy.
-- The list matches LEARNABLE_CHOICE_KEYS in src/core/operating-choices.ts; a test keeps the two in step.
create or replace function ov.learning_choice_keys() returns text[] language sql immutable as $$
  select array[
    'posting.max_per_day',
    'posting.min_gap_minutes',
    'newsletter.min_days_between_issues',
    'outreach.max_new_per_day',
    'outreach.follow_up_max',
    'outreach.follow_up_gap_days',
    'listening.max_reads_per_cycle',
    'measurement.evaluate_after_hours',
    'timing.active_hours_utc',
    'timing.quiet_hours_utc',
    'schedule.cadence_seconds',
    'scheduler.pulse_interval_seconds',
    'monitor.pulse_late_after_seconds',
    'monitor.incident_after_seconds'
  ]::text[]
$$;

create or replace function ov.guard_learning_choice() returns trigger language plpgsql as $$
begin
  if current_user = 'ov_learning' and not (new.key = any (ov.learning_choice_keys())) then
    raise exception 'the learning role may not set %', new.key using errcode = '42501';
  end if;
  return new;
end $$;

create trigger learning_guard before insert or update on ov.operating_choices
  for each row execute function ov.guard_learning_choice();
