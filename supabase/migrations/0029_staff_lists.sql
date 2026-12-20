-- Staff lists that steer discovery (task 19): listening queries, AI answer-panel questions, and the public pages
-- discovery reads (watched prospect pages, podcast feeds, podcast shows, event pages). They steer work the way shared
-- instructions do, so the instruction editor (or the owner) changes them from the dashboard; every change is
-- attributed. Code still applies the owner decisions to every item: a query or question worded to recruit sellers is
-- never listened for or asked, and every page is fetched only as a public address.
create table ov.staff_lists (
  key text primary key check (key in ('listening_queries', 'ai_panel_questions', 'watched_pages', 'podcast_feeds', 'podcast_shows', 'speaking_events')),
  items jsonb not null default '[]' check (jsonb_typeof(items) = 'array'),
  updated_by uuid references ov.users(id),
  updated_at timestamptz not null default ov.now()
);
alter table ov.staff_lists enable row level security;
create policy internal_roles on ov.staff_lists to ov_app, ov_reconciler, ov_learning, ov_monitor using (true) with check (true);
create policy web_members on ov.staff_lists to ov_web using (ov.web_member()) with check (ov.web_member());
grant select on ov.staff_lists to ov_app, ov_reconciler, ov_learning, ov_monitor, ov_web;
grant insert, update (items) on ov.staff_lists to ov_web;

create trigger web_guard before insert or update or delete on ov.staff_lists for each row execute function ov.guard_web_write('instruction_editor', 'dashboard');

create or replace function ov.stamp_staff_list() returns trigger language plpgsql as $$
begin
  if current_user = 'ov_web' then new.updated_by := ov.actor_id(); end if;
  new.updated_at := ov.now();
  return new;
end $$;
create trigger stamp before insert or update on ov.staff_lists for each row execute function ov.stamp_staff_list();

-- A changed list takes effect at the next pulse: the source sync that applies it is queued once per change.
create or replace function ov.queue_sources_sync() returns trigger language plpgsql security definer set search_path = ov, pg_temp as $$
begin
  insert into ov.jobs (key, class, payload, due_at, fairness_key)
  values ('sources_sync:lists:' || new.key || ':' || extract(epoch from ov.now())::bigint, 'sources_sync', jsonb_build_object('list', new.key), ov.now(), 'sources_sync')
  on conflict (key) do nothing;
  return null;
end $$;
create trigger queue_sync after insert or update on ov.staff_lists for each row execute function ov.queue_sources_sync();
