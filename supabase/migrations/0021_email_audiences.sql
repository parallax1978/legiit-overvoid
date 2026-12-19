-- Email audiences and list membership (family 14; OD-08, OD-12, OD-14; plan section 3 "Email newsletters and return
-- campaigns": "selects eligible contacts").
--
-- An audience is one or more of the email provider's lists, recorded by the person granting the account with its
-- intents and, where it is one, the first-party Legiit record it is (the existing-seller record behind Seller Plus,
-- or the existing-customer record behind return campaigns). Membership is read from the provider and stored here, so
-- an issue goes to exactly the contacts chosen for it: one per address, never a suppressed address, and no seller-only
-- contact in a buyer issue. Seller and customer status come only from those first-party records; unknown stays unknown.
alter table ov.audiences add column lists text[] not null default '{}';
alter table ov.audiences add column updated_at timestamptz not null default ov.now();
grant insert, update on ov.audiences to ov_web;

create table ov_contacts.list_members (
  account_id text not null references ov.accounts(id),
  external_id text not null, -- the provider's id for this address on this list (GetResponse contactId)
  list_ref text not null, -- "campaign:<id>" (a GetResponse list)
  email_norm text not null, -- lower-cased address
  joined_at timestamptz,
  seen_at timestamptz not null, -- start of the latest membership pass that saw it
  removed_at timestamptz, -- not seen in a completed pass: unsubscribed, bounced or removed at the provider
  primary key (account_id, external_id)
);
create index list_members_current on ov_contacts.list_members (account_id, list_ref) where removed_at is null;
create index list_members_email on ov_contacts.list_members (email_norm);
grant select, insert, update on ov_contacts.list_members to ov_app;
grant select on ov_contacts.list_members to ov_reconciler, ov_web;
alter table ov_contacts.list_members enable row level security;
create policy internal_roles on ov_contacts.list_members to ov_app, ov_reconciler, ov_learning, ov_monitor using (true) with check (true);
create policy web_members on ov_contacts.list_members to ov_web using (ov.web_member()) with check (ov.web_member());

-- Which first-party record set a contact's seller or customer status ({seller: {source, at}, customer: {source, at}}).
alter table ov_contacts.contacts add column status_basis jsonb not null default '{}';
