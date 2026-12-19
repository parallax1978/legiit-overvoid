-- Paid path (OD-27): proposals carry their source, their draft and what a person must still supply; managed
-- campaigns record the approved limits and each check. Provider billing, plans and credits have no table here:
-- they are Chris's alone, outside Overvoid (OD-26).

alter table ov.accounts add column meta jsonb not null default '{}'; -- provider facts read from the account (e.g. ads currency)

alter table ov.paid_proposals add column kind text not null default 'campaign' check (kind in ('campaign', 'fee'));
alter table ov.paid_proposals add column work_order_id uuid references ov.work_orders(id);
alter table ov.paid_proposals add column opportunity_id uuid references ov.opportunities(id);
alter table ov.paid_proposals add column conversation_id uuid references ov.conversations(id);
alter table ov.paid_proposals add column dedupe_key text;
-- The drafted proposal before a version exists: spec without the missing values, asset version, evidence, action draft.
alter table ov.paid_proposals add column draft jsonb not null default '{}';
-- What a person must supply before a version can exist (for example the amount when no evidence sizes it).
alter table ov.paid_proposals add column needs text[] not null default '{}';
-- Values a person supplied from the dashboard; a new version is built from them (role ov_web writes only these).
alter table ov.paid_proposals add column requested jsonb;
alter table ov.paid_proposals add column requested_by uuid references ov.users(id);
alter table ov.paid_proposals add column current_version_id uuid references ov.paid_proposal_versions(id);
alter table ov.paid_proposals add column state_reason text;
alter table ov.paid_proposals add column updated_at timestamptz not null default ov.now();
create unique index paid_proposals_one_open on ov.paid_proposals (dedupe_key) where state in ('draft', 'waiting', 'approved') and dedupe_key is not null;

alter table ov.managed_campaigns add column launch_action_id uuid unique references ov.actions(id);
alter table ov.managed_campaigns add column proposal_id uuid references ov.paid_proposals(id);
alter table ov.managed_campaigns add column currency text;
alter table ov.managed_campaigns add column approved_max_minor bigint;
alter table ov.managed_campaigns add column enforced_cap_minor bigint;
alter table ov.managed_campaigns add column ends_at timestamptz;
alter table ov.managed_campaigns add column created_at timestamptz not null default ov.now();
alter table ov.managed_campaigns add column last_check jsonb;
alter table ov.managed_campaigns add column state_reason text;
alter table ov.managed_campaigns add column stop_action_id uuid references ov.actions(id);
-- A handed-over campaign gives management scope only, never spending rights: it has no approved version.
alter table ov.managed_campaigns add constraint managed_created_has_approval check (origin <> 'created' or approved_version_id is not null);

-- The dashboard supplies requested values only; it can never set a proposal's state, version or approval.
revoke insert, update on ov.paid_proposals from ov_web;
grant update (requested, requested_by, updated_at) on ov.paid_proposals to ov_web;
-- The approval is used up only by dispatch, in the same transaction that records the launch.
revoke insert on ov.spend_reservations from ov_web;
