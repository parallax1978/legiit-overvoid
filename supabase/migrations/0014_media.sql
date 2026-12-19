-- Media: recorded source footage with its rights, and the ledger of rendered media.
--
-- media_sources: owned or licensed source files (video or audio) a person has recorded, with the rights record that
-- allows Overvoid to cut, caption and publish them. A clip is made only from a source whose rights are recorded,
-- unexpired and not revoked; anything else is refused. The bytes live in the media store under storage_key.
create table ov.media_sources (
  id uuid primary key default gen_random_uuid(),
  account_id text references ov.accounts(id),
  -- What the source is known as elsewhere, e.g. a YouTube video id or a podcast enclosure URL.
  external_ref text not null,
  kind text not null check (kind in ('video', 'audio')),
  storage_key text not null,
  content_type text not null,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  -- { holder, basis: owned|licensed, licence, identities: [people who appear and consented], recordedBy, recordedAt, expiresAt }
  rights jsonb not null,
  -- Transcript segments in source time: [{ start, end, text }].
  transcript jsonb not null default '[]',
  recorded_by uuid references ov.users(id),
  created_at timestamptz not null default ov.now(),
  revoked_at timestamptz,
  unique (external_ref, sha256)
);
create index media_sources_ref on ov.media_sources (external_ref) where revoked_at is null;
grant select on ov.media_sources to ov_app, ov_reconciler, ov_learning, ov_monitor;
grant select, insert, update on ov.media_sources to ov_web;
alter table ov.media_sources enable row level security;
create policy internal_roles on ov.media_sources to ov_app, ov_reconciler, ov_learning, ov_monitor using (true) with check (true);
create policy web_members on ov.media_sources to ov_web using (ov.web_member()) with check (ov.web_member());

-- media_assets: every rendered and stored item, with the validation it passed and its rights. Rows are written
-- once; a re-render of the same input finds its row (unique input hash per work order and form).
create table ov.media_assets (
  id uuid primary key default gen_random_uuid(),
  work_order_id uuid not null references ov.work_orders(id),
  form text not null,
  kind text not null check (kind in ('image', 'video')),
  store text not null,
  storage_key text not null,
  url text not null,
  content_type text not null,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  bytes bigint not null check (bytes > 0),
  width int not null,
  height int not null,
  duration_seconds numeric,
  rights jsonb not null,
  validation jsonb not null,
  image_text jsonb not null default '[]',
  source_id uuid references ov.media_sources(id),
  input_hash text not null,
  created_at timestamptz not null default ov.now(),
  unique (work_order_id, form, input_hash)
);
create index media_assets_wo on ov.media_assets (work_order_id);
grant select, insert on ov.media_assets to ov_app;
grant select on ov.media_assets to ov_reconciler, ov_learning, ov_web, ov_monitor;
alter table ov.media_assets enable row level security;
create policy internal_roles on ov.media_assets to ov_app, ov_reconciler, ov_learning, ov_monitor using (true) with check (true);
create policy web_members on ov.media_assets to ov_web using (ov.web_member()) with check (ov.web_member());
