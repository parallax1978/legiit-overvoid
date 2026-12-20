-- Commissioning (scenario 8).
--
-- 1. The monitor asks for recovery at most once per late window. Before, it asked again on every timer run once the
--    previous request had been posted, so a recovery route that kept failing was called every minute. Now a pulse
--    that stays missing is retried once per recorded late window (monitor.pulse_late_after_seconds, an operating choice
--    with its basis), and the incident with its one alert opens at the recorded incident threshold as before.
-- 2. The database timer is installed idempotently by name: a changed schedule replaces the job instead of relying on
--    pg_cron's behaviour for a repeated name.
create or replace function ov.monitor_check(p_now timestamptz default ov.now()) returns jsonb language plpgsql as $$
declare
  v_late numeric := ov.choice_seconds('monitor.pulse_late_after_seconds');
  v_incident numeric := ov.choice_seconds('monitor.incident_after_seconds');
  v_starve_h numeric := ov.choice_seconds('monitor.starvation_after_hours');
  v_last_tick timestamptz;
  v_age numeric;
  v_out jsonb := '{}';
  v_overdue int;
  v_verified int;
  v_stage text;
begin
  insert into ov.heartbeats (name, at) values ('monitor', p_now) on conflict (name) do update set at = excluded.at;
  if exists (select 1 from ov.pause_controls where scope_kind = 'org' and scope_id = 'org' and paused) then
    return jsonb_build_object('status', 'paused'); -- a deliberate pause never triggers recovery or an alert
  end if;
  if v_late is null or v_incident is null then
    perform ov.open_incident('monitor_unconfigured', 'global', jsonb_build_object('missing', 'monitor operating choices'), p_now);
    return jsonb_build_object('status', 'unconfigured');
  end if;
  select at into v_last_tick from ov.heartbeats where name = 'tick';
  v_age := extract(epoch from (p_now - coalesce(v_last_tick, (select created_at from ov.env_identity where id = 1), p_now)));
  v_out := jsonb_build_object('tick_age_seconds', v_age);
  if v_age > v_late then
    -- One request per late window, posted or not: a failing recovery route is retried at that pace, not every run.
    if not exists (select 1 from ov.recovery_requests where requested_at > p_now - make_interval(secs => v_late)) then
      insert into ov.recovery_requests (requested_at, reason) values (p_now, format('pulse late: %s s%s', round(v_age)::text, case when v_last_tick is null then ' since installation, never ran' else '' end));
    end if;
    v_out := v_out || jsonb_build_object('recovery_requested', true);
  end if;
  if v_age > v_incident then
    perform ov.open_incident('pulse_missing', 'global', jsonb_build_object('last_tick', v_last_tick, 'age_seconds', v_age), p_now);
    v_out := v_out || jsonb_build_object('incident', 'pulse_missing');
  else
    perform ov.close_incident('pulse_missing', 'global', p_now);
  end if;
  -- Starvation: work that needs no review is able to go, yet nothing is verified as delivered.
  -- Waiting for a person or a provider counts as waiting, never as starvation.
  if v_starve_h is not null then
    select count(*) into v_overdue from ov.actions a
      where a.state in ('eligible', 'scheduled') and a.wake_at < p_now - make_interval(hours => v_starve_h::int)
        and not exists (select 1 from ov.pause_controls pc where pc.paused and ((pc.scope_kind = 'channel' and pc.scope_id = a.channel) or (pc.scope_kind = 'account' and pc.scope_id = a.account_id)));
    select count(*) into v_verified from ov.actions where state = 'verified' and verified_at > p_now - make_interval(hours => v_starve_h::int);
    if v_overdue > 0 and v_verified = 0 then
      select case when exists (select 1 from ov.actions where state = 'uncertain') then 'reconcile'
                  when exists (select 1 from ov.actions where state = 'dispatching') then 'dispatch'
                  else 'schedule' end into v_stage;
      perform ov.open_incident('starvation', 'global', jsonb_build_object('overdue', v_overdue, 'stage', v_stage), p_now);
      v_out := v_out || jsonb_build_object('starvation', v_stage);
    else
      perform ov.close_incident('starvation', 'global', p_now);
    end if;
  end if;
  return v_out;
end $$;

do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') and exists (select 1 from pg_available_extensions where name = 'pg_net') then
    execute $f$
    create or replace function ov.install_monitor_timer() returns text language plpgsql security definer set search_path = ov, public as $b$
    declare v_cron text; v_job bigint;
    begin
      select value #>> '{}' into v_cron from ov.operating_choices where key = 'monitor.timer_cron' and scope = 'global' and superseded_at is null;
      if v_cron is null then raise exception 'monitor.timer_cron has no operating-choice record'; end if;
      -- One job by name: an earlier schedule is removed first (cron.unschedule(job_id bigint)), then the current one set.
      for v_job in select jobid from cron.job where jobname = 'overvoid-monitor' loop
        perform cron.unschedule(v_job);
      end loop;
      perform cron.schedule('overvoid-monitor', v_cron, 'select ov.monitor_check(); select ov.dispatch_recovery_and_alerts();');
      return v_cron;
    end $b$;
    $f$;
  end if;
end $$;
