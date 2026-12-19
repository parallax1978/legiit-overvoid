-- Supabase only: schedule the independent monitor with pg_cron and post recovery calls and alerts with pg_net.
-- Locally and in tests these extensions are absent; the harness calls ov.monitor_check() directly.
-- The schedule itself is an operating choice: ov.install_monitor_timer() reads monitor.timer_cron, never a constant.
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') and exists (select 1 from pg_available_extensions where name = 'pg_net') then
    create extension if not exists pg_cron;
    create extension if not exists pg_net;

    execute $f$
    create or replace function ov.dispatch_recovery_and_alerts() returns void language plpgsql security definer set search_path = ov, public as $b$
    declare r record; v_url text; v_secret text;
    begin
      select value #>> '{}' into v_url from ov.settings where key = 'recovery_url';
      select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'overvoid_recovery_token';
      for r in select * from ov.recovery_requests where handled_at is null order by id limit 1 loop
        update ov.recovery_requests set http_request_id = net.http_post(
          url := v_url, headers := jsonb_build_object('authorization', 'Bearer ' || v_secret, 'content-type', 'application/json'),
          body := jsonb_build_object('reason', r.reason, 'request', r.id)), handled_at = now() where id = r.id;
      end loop;
      for r in select o.*, d.secret_ref from ov.alert_outbox o join ov.alert_destinations d on d.id = o.destination
               where o.state in ('pending', 'sent') and o.next_attempt_at <= now() loop
        perform net.http_post(url := (select decrypted_secret from vault.decrypted_secrets where name = r.secret_ref),
          headers := jsonb_build_object('content-type', 'application/json'), body := r.payload || jsonb_build_object('alert_id', r.id));
        update ov.alert_outbox set state = 'sent', attempts = attempts + 1,
          next_attempt_at = now() + make_interval(secs => coalesce(ov.choice_seconds('monitor.pulse_late_after_seconds'), 300) * least(attempts + 1, 12))
          where id = r.id;
      end loop;
    end $b$;
    $f$;

    execute $f$
    create or replace function ov.install_monitor_timer() returns text language plpgsql security definer set search_path = ov, public as $b$
    declare v_cron text;
    begin
      select value #>> '{}' into v_cron from ov.operating_choices where key = 'monitor.timer_cron' and scope = 'global' and superseded_at is null;
      if v_cron is null then raise exception 'monitor.timer_cron has no operating-choice record'; end if;
      perform cron.schedule('overvoid-monitor', v_cron, 'select ov.monitor_check(); select ov.dispatch_recovery_and_alerts();');
      return v_cron;
    end $b$;
    $f$;
  end if;
end $$;
