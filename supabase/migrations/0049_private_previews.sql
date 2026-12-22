-- Private previews (D-055): finished work for an opportunity that is ready except for a connected account. It exists to
-- be read in the dashboard. It names no account, can never become an action, and is never planned, scheduled, delivered,
-- measured or learned from. When an account is granted, the opportunity is planned again from the start with every check.
alter table ov.work_orders add column preview boolean not null default false;
alter table ov.work_orders drop constraint work_orders_state_check;
alter table ov.work_orders add constraint work_orders_state_check
  check (state in ('queued', 'producing', 'checking', 'repairing', 'eligible', 'scheduled', 'measuring', 'learning', 'closed', 'retired', 'blocked', 'preview'));
alter table ov.work_orders add constraint work_orders_preview_check
  check ((not preview or (account_id is null and action_kind = 'original' and state in ('queued', 'producing', 'repairing', 'preview', 'retired', 'blocked'))) and (state <> 'preview' or preview));
create index work_orders_preview on ov.work_orders (created_at desc) where preview;

create function ov.preview_stays_private() returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_table_name = 'work_orders' then
    if old.preview is distinct from new.preview then raise exception 'a private preview cannot be turned into sendable work, or the reverse'; end if;
    return new;
  end if;
  if exists (select 1 from ov.work_orders w where w.id = new.work_order_id and w.preview)
     or exists (select 1 from ov.asset_versions v join ov.assets a on a.id = v.asset_id join ov.work_orders w on w.id = a.work_order_id where v.id = new.asset_version_id and w.preview) then
    raise exception 'a private preview can never be sent: its opportunity is planned again on a granted account';
  end if;
  return new;
end $$;
create trigger preview_flag_is_final before update of preview on ov.work_orders for each row execute function ov.preview_stays_private();
create trigger preview_never_sent before insert or update of work_order_id, asset_version_id on ov.actions for each row execute function ov.preview_stays_private();
