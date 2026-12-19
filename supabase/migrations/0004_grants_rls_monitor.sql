-- Grants, row-level security and the independent monitor.

create table ov.alert_destinations (
  id text primary key,
  kind text not null check (kind in ('webhook')),
  secret_ref text not null, -- vault reference to the destination URL (it may embed a token)
  active boolean not null default true,
  created_at timestamptz not null default ov.now()
);

create table ov.settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default ov.now()
);

-- ---------------------------------------------------------------------------------------------
-- Grants. Workers, the reconciler, learning, the web app and the monitor each get only what they need.
grant select on all tables in schema ov to ov_app, ov_reconciler, ov_learning, ov_web, ov_monitor;
grant usage on all sequences in schema ov to ov_app, ov_reconciler, ov_learning, ov_web, ov_monitor;
grant insert on ov.audit_log to ov_app, ov_reconciler, ov_learning, ov_web, ov_monitor;

-- Application workers
grant insert, update on ov.sources, ov.signals, ov.findings, ov.opportunities, ov.missed_windows, ov.defects,
  ov.work_orders, ov.assets, ov.actions, ov.action_requirements, ov.decision_items, ov.seller_gate_records,
  ov.jobs, ov.job_runs, ov.schedules, ov.heartbeats, ov.incidents, ov.alert_outbox, ov.recovery_requests, ov.exceptions,
  ov.events_raw, ov.visits, ov.outcomes, ov.costs, ov.conversations, ov.inbound_messages, ov.sequences,
  ov.paid_proposals, ov.paid_proposal_versions, ov.managed_campaigns, ov.spend_reservations, ov.reports,
  ov.facts, ov.destinations, ov.capability_status, ov.connections, ov.model_certificates, ov.cmo_directions, ov.settings
  to ov_app;
grant insert on ov.asset_versions, ov.receipts to ov_app; -- asset versions are immutable; receipts guarded by trigger
grant update (quality, quality_passed) on ov.asset_versions to ov_app;
grant select, insert, update on all tables in schema ov_contacts to ov_app;
revoke delete on ov_contacts.suppressions from ov_app;

-- Reconciler: the only role that records delivery
grant update on ov.actions, ov.jobs, ov.job_runs, ov.action_requirements, ov.decision_items, ov.capability_status to ov_reconciler;
grant insert on ov.jobs, ov.capability_status, ov.exceptions, ov.alert_outbox to ov_reconciler;
grant insert on ov.receipts, ov.action_metrics, ov.awareness, ov.visits, ov.outcomes, ov.job_runs, ov.audit_log to ov_reconciler;
grant select on all tables in schema ov_contacts to ov_reconciler;
grant insert on ov_contacts.suppressions to ov_reconciler;

-- Learning: may write lessons, experiments, playbook versions, operating choices and scoring models only.
-- No grant on priorities, review controls, approvals, grants, consent, suppression, metric definitions,
-- campaign limits, pause controls or audit history (OD-02, OD-16).
grant insert, update on ov.lessons, ov.lesson_applications, ov.experiments, ov.playbook_versions, ov.operating_choices, ov.metrics_daily to ov_learning;
grant insert on ov.scoring_models to ov_learning;
grant update on ov.jobs, ov.job_runs to ov_learning;
grant insert on ov.jobs to ov_learning;
grant insert on ov.job_runs to ov_learning;

-- Web app (signed-in staff and owner)
grant insert on ov.approval_decisions, ov.priorities, ov.shared_instructions, ov.cmo_directions, ov.audit_log to ov_web;
grant update on ov.decision_items, ov.action_requirements, ov.actions, ov.review_controls, ov.exceptions, ov.shared_instructions, ov.cmo_directions to ov_web;
grant insert, update on ov.pause_controls, ov.grants, ov.users, ov.user_roles, ov.accounts, ov.connections, ov.alert_destinations, ov.settings, ov.paid_proposals to ov_web;
grant insert on ov.jobs, ov.spend_reservations to ov_web;
grant select on all tables in schema ov_contacts to ov_web;

-- Monitor
grant insert, update on ov.heartbeats, ov.incidents, ov.alert_outbox, ov.recovery_requests to ov_monitor;

-- Nothing for Supabase's API roles, if present.
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then execute 'revoke all on schema ov, ov_contacts from anon'; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then execute 'revoke all on schema ov, ov_contacts from authenticated'; end if;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Row-level security on every table.
create or replace function ov.web_member() returns boolean language sql stable security definer set search_path = ov as $$
  select exists (select 1 from ov.users u join ov.user_roles r on r.user_id = u.id
                 where u.id::text = coalesce(current_setting('ov.actor_user_id', true), '') and u.active);
$$;

do $$
declare t record;
begin
  for t in select schemaname, tablename from pg_tables where schemaname in ('ov', 'ov_contacts') loop
    execute format('alter table %I.%I enable row level security', t.schemaname, t.tablename);
    execute format('create policy internal_roles on %I.%I to ov_app, ov_reconciler, ov_learning, ov_monitor using (true) with check (true)', t.schemaname, t.tablename);
    execute format('create policy web_members on %I.%I to ov_web using (ov.web_member()) with check (ov.web_member())', t.schemaname, t.tablename);
  end loop;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Independent monitor (plan section 11). Runs from a database timer, apart from the pulse.
-- Thresholds come from operating choices; with none recorded it opens one incident saying so.
create or replace function ov.choice_seconds(p_key text) returns numeric language sql stable as $$
  select (value #>> '{}')::numeric from ov.operating_choices where key = p_key and scope = 'global' and superseded_at is null;
$$;

create or replace function ov.open_incident(p_kind text, p_scope text, p_detail jsonb, p_at timestamptz) returns uuid language plpgsql as $$
declare v_id uuid; v_new boolean := false;
begin
  select id into v_id from ov.incidents where kind = p_kind and scope = p_scope and closed_at is null;
  if v_id is null then
    insert into ov.incidents (kind, scope, opened_at, detail) values (p_kind, p_scope, p_at, p_detail) returning id into v_id;
    v_new := true;
  else
    update ov.incidents set repeats = repeats + 1, detail = p_detail where id = v_id; -- repeats consolidated
  end if;
  if v_new then
    -- One notification per incident, straight from the database, to every active destination.
    insert into ov.alert_outbox (incident_id, destination, payload, next_attempt_at)
    select v_id, d.id, jsonb_build_object('kind', p_kind, 'scope', p_scope, 'detail', p_detail, 'opened_at', p_at), p_at
    from ov.alert_destinations d where d.active;
  end if;
  return v_id;
end $$;

create or replace function ov.close_incident(p_kind text, p_scope text, p_at timestamptz) returns void language sql as $$
  update ov.incidents set closed_at = p_at where kind = p_kind and scope = p_scope and closed_at is null;
$$;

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
  v_age := case when v_last_tick is null then null else extract(epoch from (p_now - v_last_tick)) end;
  v_out := jsonb_build_object('tick_age_seconds', v_age);
  if v_age is null or v_age > v_late then
    if not exists (select 1 from ov.recovery_requests where handled_at is null and requested_at > p_now - make_interval(secs => v_late)) then
      insert into ov.recovery_requests (requested_at, reason) values (p_now, format('pulse late: %s s', coalesce(v_age::text, 'never')));
    end if;
    v_out := v_out || jsonb_build_object('recovery_requested', true);
  end if;
  if v_age is null or v_age > v_incident then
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

grant execute on function ov.monitor_check(timestamptz), ov.open_incident(text, text, jsonb, timestamptz), ov.close_incident(text, text, timestamptz), ov.choice_seconds(text) to ov_monitor, ov_app;
