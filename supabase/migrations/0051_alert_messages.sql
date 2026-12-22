-- Alerts a person can read, at the destination Chris chose (item 8, D-059).
--
-- 1. Slack's incoming webhooks refuse a message without `text`, and Discord's refuse one without `content`. Every alert
--    now carries a plain sentence, and each receiver gets the shape it accepts, from the database's own post and from
--    the application's alike.
-- 2. The host keeps one entry, OV_ALERT_URL, which the scheduler's own alert path needs when the database is down. The
--    running application copies it into the vault, so the independent monitor uses the same destination. The function
--    below is the only way in: it writes that one vault entry and that one destination, and returns no value.

create or replace function ov.alert_text(p jsonb) returns text language sql stable set search_path = ov, pg_catalog as $$
  select concat_ws(E'\n',
    case
      when nullif(p->>'text', '') is not null then p->>'text'
      when p->>'kind' = 'exception' then 'Legiit Overvoid needs attention: ' || coalesce(p->>'summary', p->>'exceptionKind')
      when p->>'kind' = 'pulse_missing' then 'Legiit Overvoid''s scheduler has stopped: last run ' || coalesce(to_char((p->'detail'->>'last_tick')::timestamptz at time zone 'UTC', 'YYYY-MM-DD HH24:MI') || ' UTC', 'never recorded') || '. The monitor has asked it to recover.'
      when p->>'kind' = 'monitor_unconfigured' then 'Legiit Overvoid''s independent monitor has no recorded thresholds, so it cannot tell a late scheduler from a normal one.'
      when p->>'kind' = 'starvation' then 'Legiit Overvoid has ' || coalesce(p->'detail'->>'overdue', 'some') || ' finished item(s) past their time and nothing has been delivered. Work is stuck at: ' || coalesce(p->'detail'->>'stage', 'unknown') || '.'
      else 'Legiit Overvoid incident: ' || replace(coalesce(p->>'kind', 'unknown'), '_', ' ') || coalesce(' (' || nullif(p->>'scope', 'global') || ')', '')
    end,
    'Smallest fix: ' || nullif(p->>'smallestFix', ''),
    'If nobody answers: ' || nullif(p->>'ifNoAnswer', ''),
    (select regexp_replace(value #>> '{}', '/api/recover$', '') from ov.settings where key = 'recovery_url'));
$$;

create or replace function ov.alert_body(p_url text, p_id uuid, p jsonb) returns jsonb language sql stable set search_path = ov, pg_catalog as $$
  select case
    when p_url ~ '^https://hooks\.slack\.com/' then jsonb_build_object('text', ov.alert_text(p))
    when p_url ~ '^https://(?:[a-z]+\.)?discord(?:app)?\.com/api/webhooks/' then jsonb_build_object('content', left(ov.alert_text(p), 2000))
    else p || jsonb_build_object('text', ov.alert_text(p), 'alert_id', p_id)
  end;
$$;
grant execute on function ov.alert_text(jsonb), ov.alert_body(text, uuid, jsonb) to ov_app, ov_monitor;

create or replace function ov.sync_alert_destination(p_url text) returns text language plpgsql security definer set search_path = ov, pg_catalog as $$
declare v_id uuid; v_current text; v_open int;
begin
  if p_url is null or length(p_url) > 2000 or p_url !~ '^https://[^/@[:space:]]+(/[^[:space:]]*)?$' then raise exception 'an alert destination is an https address'; end if;
  if not exists (select 1 from pg_namespace where nspname = 'vault') then return 'no_vault'; end if;
  execute 'select id, decrypted_secret from vault.decrypted_secrets where name = $1' into v_id, v_current using 'overvoid_alert_url';
  if v_current = p_url and exists (select 1 from ov.alert_destinations where id = 'owner' and secret_ref = 'overvoid_alert_url') then return 'unchanged'; end if;
  if v_id is null then
    execute 'select vault.create_secret($1, $2, $3)' using p_url, 'overvoid_alert_url', 'Overvoid: the alert destination Chris chose';
  else
    execute 'select vault.update_secret($1, $2, $3, $4)' using v_id, p_url, 'overvoid_alert_url', 'Overvoid: the alert destination Chris chose';
  end if;
  insert into ov.alert_destinations (id, kind, secret_ref, active) values ('owner', 'webhook', 'overvoid_alert_url', true)
    on conflict (id) do update set secret_ref = excluded.secret_ref, active = true;
  -- One message, so the receiver's answer shows it accepts Overvoid's alerts, and what was raised before it existed is named.
  select count(*) into v_open from ov.exceptions where state = 'open';
  insert into ov.alert_outbox (destination, payload, next_attempt_at)
    values ('owner', jsonb_build_object('kind', 'destination_set', 'text', 'Legiit Overvoid will send its alerts and daily summary here.' || case when v_open > 0 then ' ' || v_open || ' item(s) already need attention on the dashboard.' else ' Nothing needs attention right now.' end), ov.now());
  return 'set';
end $$;
revoke all on function ov.sync_alert_destination(text) from public;
grant execute on function ov.sync_alert_destination(text) to ov_app;

-- The database's own post, unchanged from 0016 except for the message shape.
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') and exists (select 1 from pg_available_extensions where name = 'pg_net') then
    execute $f$
    create or replace function ov.dispatch_recovery_and_alerts() returns void language plpgsql security definer set search_path = ov, public as $b$
    declare r record; v_url text; v_secret text; v_resp record; v_wait numeric; v_dest text;
    begin
      -- Recovery calls. The tick marks every open request handled when it runs, so a post that fails leaves
      -- the pulse late and the monitor files a fresh request after the recorded lateness.
      select value #>> '{}' into v_url from ov.settings where key = 'recovery_url';
      select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'overvoid_recovery_token';
      if v_url is not null and v_secret is not null then
        for r in select * from ov.recovery_requests where handled_at is null order by id limit 1 loop
          update ov.recovery_requests set http_request_id = net.http_post(
            url := v_url, headers := jsonb_build_object('authorization', 'Bearer ' || v_secret, 'content-type', 'application/json'),
            body := jsonb_build_object('reason', r.reason, 'request', r.id)), handled_at = now() where id = r.id;
        end loop;
      end if;

      -- 1. Read the outcome of earlier posts. Only a 2xx from the destination confirms receipt.
      for r in select o.id, o.http_request_id, o.attempts from ov.alert_outbox o
               where o.state = 'sent' and o.http_request_id is not null loop
        select status_code, timed_out, error_msg into v_resp from net._http_response where id = r.http_request_id;
        if not found then
          continue; -- not answered yet; if it is still unanswered when the retry falls due, step 2 posts again
        end if;
        if v_resp.status_code between 200 and 299 then
          update ov.alert_outbox set state = 'confirmed', confirmed_at = now(), confirmation = 'HTTP ' || v_resp.status_code,
            http_request_id = null where id = r.id;
        else
          update ov.alert_outbox set state = 'failed', http_request_id = null,
            confirmation = coalesce('HTTP ' || v_resp.status_code, case when v_resp.timed_out then 'timed out' end, 'no response: ' || left(coalesce(v_resp.error_msg, 'unknown'), 200))
            where id = r.id;
        end if;
      end loop;

      -- 2. Post what is unconfirmed and due: new alerts, failed ones, and sent ones whose answer never came.
      for r in select o.*, d.secret_ref from ov.alert_outbox o join ov.alert_destinations d on d.id = o.destination
               where d.active and o.state in ('pending', 'sent', 'failed') and o.next_attempt_at <= now() loop
        select decrypted_secret into v_dest from vault.decrypted_secrets where name = r.secret_ref;
        v_wait := ov.alert_retry_seconds(r.attempts + 1);
        if v_dest is null then
          update ov.alert_outbox set state = 'failed', attempts = attempts + 1, confirmation = 'no destination URL in the vault',
            next_attempt_at = case when v_wait is null then 'infinity'::timestamptz else now() + make_interval(secs => v_wait) end
            where id = r.id;
          continue;
        end if;
        update ov.alert_outbox set state = 'sent', attempts = attempts + 1, http_sent_at = now(),
          http_request_id = net.http_post(url := v_dest, headers := jsonb_build_object('content-type', 'application/json'),
                                          body := ov.alert_body(v_dest, r.id, r.payload)),
          -- With no recorded retry spacing the alert is posted once and waits for its answer; nothing guesses an interval.
          next_attempt_at = case when v_wait is null then 'infinity'::timestamptz else now() + make_interval(secs => v_wait) end,
          confirmation = case when v_wait is null then 'posted; no retry: jobs.retry_base_seconds or jobs.retry_cap_seconds has no operating-choice record' else confirmation end
          where id = r.id;
      end loop;
    end $b$;
    $f$;
  end if;
end $$;
