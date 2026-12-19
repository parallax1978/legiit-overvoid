-- The database-side alert path (Supabase pg_cron + pg_net) now counts an alert as received only when the
-- destination's own HTTP response says so, and its retry spacing comes from recorded operating choices.
--
-- Before: an alert was marked 'sent' the moment pg_net queued the request, and retries were spaced by a
-- constant 300-second fallback when the lateness choice was missing. Both broke owner decisions 20 and 24.
--
-- pg_net queues the request and writes the outcome to net._http_response (id, status_code, timed_out,
-- error_msg, created) asynchronously; responses are kept for a limited time (pg_net's ttl setting). So each
-- run first reads the outcome of the previous post, then posts what is still unconfirmed and due.

alter table ov.alert_outbox add column if not exists http_request_id bigint;
alter table ov.alert_outbox add column if not exists http_sent_at timestamptz;

-- The retry spacing for alert delivery, read from the same operating choices the application-side delivery job
-- uses (job_class:alert_deliver first, then global). Null when either has no record: the caller then schedules
-- no guessed retry and says why.
create or replace function ov.alert_retry_seconds(p_attempts int) returns numeric language sql stable as $$
  with c as (
    select key, (value #>> '{}')::numeric v,
           row_number() over (partition by key order by (scope = 'global')) rn
    from ov.operating_choices
    where key in ('jobs.retry_base_seconds', 'jobs.retry_cap_seconds')
      and scope in ('job_class:alert_deliver', 'global') and superseded_at is null
  )
  , b as (
    select (select v from c where key = 'jobs.retry_base_seconds' and rn = 1) base,
           (select v from c where key = 'jobs.retry_cap_seconds' and rn = 1) cap
  )
  -- least() skips nulls, so a missing record must be caught explicitly rather than silently dropping the cap.
  select case when base is null or cap is null then null
              else greatest(1, ceil(random() * least(cap, base * power(2, greatest(0, p_attempts - 1))))) end
  from b
$$;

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
                                          body := r.payload || jsonb_build_object('alert_id', r.id)),
          -- With no recorded retry spacing the alert is posted once and waits for its answer; nothing guesses an interval.
          next_attempt_at = case when v_wait is null then 'infinity'::timestamptz else now() + make_interval(secs => v_wait) end,
          confirmation = case when v_wait is null then 'posted; no retry: jobs.retry_base_seconds or jobs.retry_cap_seconds has no operating-choice record' else confirmation end
          where id = r.id;
      end loop;
    end $b$;
    $f$;
  end if;
end $$;
