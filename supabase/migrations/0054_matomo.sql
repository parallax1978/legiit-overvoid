-- Matomo as a website-analytics source (owner instruction, 2026-12-25: "Legiit already has Matomo installed at
-- https://analytics.legiit.com. Use our existing installation and account. ... Once connected and verified, use
-- Matomo as the primary website analytics source. Preserve existing analytics integrations without double-counting
-- traffic. ... Use available Matomo goals, historical data and ecommerce information.").
--
-- Expand-only, and safe to run again:
-- 1. A new version of the operating choice measurement.visit_source_precedence, at every scope that holds one, with
--    Matomo's read first and the sources it already ranked after it, in their order. On a new installation this table
--    is still empty when migrations run; the installation's first version already ranks Matomo first
--    (src/core/choice-seed.ts). Nothing else about the visit ledger changes: Matomo counts for a site's day only where
--    its read stated it covered the day, and where it has no evidence the existing fall-back rules apply unchanged
--    (src/measurement/visit-sources.ts). The other sources keep reading and keep their own totals.
-- 2. ov.goal_days: what a visits source reports about goals and ecommerce orders, per day of its own calendar, for
--    the whole site ('site': existing business activity, never Overvoid's), for the visits that carry Overvoid's link
--    marker ('overvoid'), and per piece of work ('work'). No existing table fits: ov.outcomes holds one row per event,
--    and an aggregated report gives a day's count and revenue. `counted` is decided by application code when the row
--    is written (src/measurement/goal-days.ts): only a buyer's order or purchase may count; a goal that looks like a
--    seller or freelancer sign-up or listing, or a sign-up of unclear type, is stored as not counted with the reason
--    (OD-09, OD-11). The learning system does not read this table.

do $ov_matomo$
declare
  r record;
  v_value jsonb;
  v_source jsonb := jsonb_build_object(
    'url', 'https://developer.matomo.org/api-reference/api',
    'title', 'Matomo Reporting API',
    'readAt', '2026-12-25',
    'applicability', 'Matomo reports aggregated visits per day in the site''s own time zone; a visit through one of Overvoid''s links is told apart by the ov_c marker in its landing address');
begin
  for r in
    select * from ov.operating_choices
     where key = 'measurement.visit_source_precedence' and superseded_at is null
       and jsonb_typeof(value) = 'array' and coalesce(value ->> 0, '') <> 'matomo.visits.read'
     order by scope
  loop
    v_value := jsonb_build_array('matomo.visits.read')
      || coalesce((select jsonb_agg(x order by ord) from jsonb_array_elements(r.value) with ordinality as t(x, ord) where x <> to_jsonb('matomo.visits.read'::text)), '[]'::jsonb);
    update ov.operating_choices set superseded_at = ov.now() where id = r.id;
    insert into ov.operating_choices (key, scope, version, value, unit, status, basis, method, change_trigger, rationale, uncertainty, applicability, trial, evidence_class, created_at, created_by)
    values (
      r.key, r.scope,
      (select max(version) + 1 from ov.operating_choices where key = r.key and scope = r.scope),
      v_value, r.unit, r.status,
      jsonb_set(r.basis, '{providerRequirements}', coalesce(r.basis -> 'providerRequirements', '[]'::jsonb) || jsonb_build_array(v_source)),
      r.method, r.change_trigger,
      'Matomo first, on the owner''s instruction of 2026-12-25: "Once connected and verified, use Matomo as the primary website analytics source." Matomo counts for a site''s day only where its read stated that it covered the day and could tell Overvoid''s visits apart; where it has no evidence for a day the sources after it count under the unchanged fall-back rules, and they keep their own totals. The sources after Matomo keep the order of version '
        || r.version || ', whose reasoning was: ' || r.rationale,
      r.uncertainty, r.applicability, r.trial, r.evidence_class, ov.now(), 'migration 0054 (owner instruction 2026-12-25)');
  end loop;
end $ov_matomo$;

create table if not exists ov.goal_days (
  -- The read operation the figures came from (matomo.visits.read) and its account.
  source text not null,
  account_id text not null,
  -- A day in the source's own reporting calendar.
  day date not null,
  calendar text,
  -- 'site': every visit to the site. 'overvoid': visits whose landing address carries ov_c. 'work': one work order's.
  scope text not null check (scope in ('site', 'overvoid', 'work')),
  -- scope 'work': the work order id the landing address carried in ov_c; '' otherwise.
  campaign_id text not null default '',
  -- The source's goal id, or 'ecommerceOrder'.
  goal text not null,
  goal_name text not null,
  ecommerce boolean not null default false,
  conversions integer not null check (conversions >= 0),
  visits_converted integer not null check (visits_converted >= 0),
  revenue numeric not null default 0,
  currency text,
  -- Whether the goal may be reported as a result, the reason when it may not, and the rule that decided.
  counted boolean not null,
  reason text not null default '',
  rule_version text not null,
  -- scope 'work': the delivered action the day is credited to (inside its attribution window); null: not credited.
  action_id uuid references ov.actions(id),
  evidence_class text not null check (evidence_class in ('live', 'sandbox', 'simulated', 'assisted')),
  read_at timestamptz not null,
  primary key (source, account_id, day, scope, campaign_id, goal),
  check ((scope = 'work') = (campaign_id <> '')),
  check (counted or length(reason) > 0),
  check (action_id is null or scope = 'work')
);
create index if not exists goal_days_by_day on ov.goal_days (day, scope);

alter table ov.goal_days enable row level security;
drop policy if exists internal_roles on ov.goal_days;
create policy internal_roles on ov.goal_days to ov_app, ov_reconciler, ov_learning, ov_monitor using (true) with check (true);
drop policy if exists web_members on ov.goal_days;
create policy web_members on ov.goal_days to ov_web using (ov.web_member()) with check (ov.web_member());
grant select on ov.goal_days to ov_app, ov_reconciler, ov_learning, ov_web, ov_monitor;
grant insert, update on ov.goal_days to ov_reconciler;

-- Simulation stays isolated (OD-23, migration 0033): a production database refuses simulated and sandbox rows.
drop trigger if exists production_evidence on ov.goal_days;
create trigger production_evidence before insert or update of evidence_class on ov.goal_days for each row execute function ov.guard_production_evidence();
