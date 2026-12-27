/**
 * Records shaped like the ones production holds, for the briefing, blocker and team-task tests (database and browser):
 * held opportunities with the reason selection records, accounts connected for reading only, search readings and
 * developer tickets. Local test data only: every name and address is made up and nothing here reaches a provider.
 */
import type pg from "pg";

const HOUR = 3_600_000;
export const NOT_READY = "not ready: no granted channel or verified destination";
export const NO_LIVE_READ = "not ready: waiting for a read of the live page and its revision";

export interface SeedOpportunity {
  key: string;
  family: string;
  workKind?: string;
  angle: string;
  products?: string[];
  score?: number | null;
  state?: string;
  reason?: string | null;
  /** More of what selection records with the reason, e.g. `needs` (what the piece waits for) or `campaign`. */
  decision?: Record<string, unknown>;
  meta?: Record<string, unknown>;
  accountId?: string | null;
  destinationUrl?: string | null;
  finding?: { kind: string; summary: string; quote?: string; url: string; baseline?: Record<string, unknown>; meta?: Record<string, unknown> };
  hoursAgo?: number;
  now?: Date;
}

/** One held opportunity with its finding and intake gate record, as ingestion and selection leave it. */
export async function seedOpportunity(su: pg.Pool, o: SeedOpportunity): Promise<string> {
  const now = o.now ?? new Date();
  const at = new Date(now.getTime() - (o.hoursAgo ?? 3) * HOUR);
  const f = o.finding ?? { kind: "demand", summary: o.angle, url: `https://evidence.example/${encodeURIComponent(o.key)}` };
  const finding = (await su.query(`insert into ov.findings (family, signal_ids, kind, summary, quote, url, observed_at, evidence_strength, baseline, meta) values ($1, '{}', $2, $3, $4, $5, $6, 0.8, $7, $8) returning id`, [o.family, f.kind, f.summary, f.quote ?? f.summary, f.url, at, f.baseline ?? {}, f.meta ?? {}])).rows[0].id;
  const gate = (await su.query(`insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome) values ('intake', 'opportunity', $1, 'h', 'seller-rule/5', true, 'pass') returning id`, [o.key])).rows[0].id;
  const state = o.state ?? "scored";
  const reason = o.reason === undefined ? NOT_READY : o.reason;
  return (
    await su.query(
      `insert into ov.opportunities (family, dedupe_key, origin, objective, owner_role, angle, products, state, work_kind, score_value, finding_ids, decision, intake_gate_id, next_check_at, created_at, updated_at, meta, account_id, destination_url, audience_intents)
       values ($1, $2, 'fixture', 'buyer_acquisition', 'strategist', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12, $13, $14, $15, '{buyers_of_services}') returning id`,
      [o.family, o.key, o.angle, o.products ?? [], state, o.workKind ?? "original", o.score === undefined ? 0.5 : o.score, [finding], reason ? { reason, priorityClass: "primary", ...o.decision } : null, gate, new Date(now.getTime() + 24 * HOUR), at, o.meta ?? {}, o.accountId ?? null, o.destinationUrl ?? null],
    )
  ).rows[0].id as string;
}

/** An account as an integration leaves it when it is connected for reading only: bound, with a grant of read operations. */
export async function seedAccount(su: pg.Pool, a: { id: string; channel: string; provider: string; identity?: "legiit" | "chris_personal"; name?: string; operations: string[]; signIn?: string }): Promise<void> {
  const identity = a.identity ?? "legiit";
  const owner = (await su.query(`insert into ov.users (email, display_name, is_owner) values ('owner@example.test', 'Owner', true) on conflict (email) do update set display_name = ov.users.display_name returning id`)).rows[0].id;
  await su.query(`insert into ov.user_roles (user_id, role) values ($1, 'owner') on conflict do nothing`, [owner]);
  await su.query(`insert into ov.connections (provider, identity, status, scopes, products, auth_kind, last_checked_at) values ($1, $2, 'connected', '{}', $3, $4, now())`, [a.signIn ?? a.provider, identity, [a.provider], a.signIn ? "oauth2" : "api_key"]);
  await su.query(`insert into ov.accounts (id, identity, channel, provider, external_id, display_name) values ($1, $2, $3, $4, $5, $6) on conflict do nothing`, [a.id, identity, a.channel, a.provider, `ext-${a.id}`, a.name ?? a.id]);
  if (a.operations.length) await su.query(`insert into ov.grants (account_id, identity, operations, granted_by) values ($1, $2, $3, $4)`, [a.id, identity, a.operations, owner]);
  for (const op of a.operations) await su.query(`insert into ov.capability_status (operation, account_id, status) values ($1, $2, 'tested_in_sandbox') on conflict do nothing`, [op, a.id]);
}

/** A blog article with one open proposal to improve it, and what search shows it gets (the reading selection ranks by). */
export async function seedBlogImprovement(su: pg.Pool, a: { slug: string; title: string; reasons: string[]; impressions?: number | null; clicks?: number | null; position?: number | null; score?: number; now?: Date }): Promise<string> {
  const url = `https://legiit.com/blog/${a.slug}`;
  const now = a.now ?? new Date();
  if (a.impressions !== undefined && a.impressions !== null) {
    await su.query(`insert into ov.sources (id, family, kind, config, active, next_run_at) values ('seed:gsc', '04-seo', 'gsc.pages', '{}', false, 'infinity') on conflict (id) do nothing`);
    const item = { externalId: `${url}#search`, observedAt: now.toISOString(), url, text: a.title, kind: "page", metrics: { impressions: a.impressions, clicks: a.clicks ?? 0, position: a.position ?? null, prevClicks: 0 }, meta: { query: a.title.toLowerCase(), country: "us" } };
    await su.query(`insert into ov.signals (source_id, external_id, observed_at, payload, hash, evidence_class) values ('seed:gsc', $1, $2, $3, $4, 'simulated') on conflict do nothing`, [item.externalId, now, item, `h-${a.slug}`]);
  }
  const summary = a.reasons.includes("dated_title") ? `"${a.title}" still presents an old year as current` : a.reasons.includes("no_internal_links") ? `"${a.title}" has no internal links` : `${url} gets fewer clicks than the site's own rate at its position`;
  return seedOpportunity(su, {
    key: `seed:blog:${a.slug}`, family: "04-seo", workKind: "modify_published", angle: `Refresh ${url}: ${summary}`, products: [], score: a.score ?? 0.4, reason: NO_LIVE_READ, now,
    meta: { liveUrl: url, before: { title: a.title, body: null }, stateHash: null, reason: a.reasons[0], reasons: a.reasons },
    finding: { kind: a.reasons[0] ?? "dated_title", summary, quote: a.impressions ? `${a.impressions} impressions, ${a.clicks ?? 0} clicks` : a.title, url, meta: { title: a.title } },
  });
}

const RENDER_ISSUES = ["soft_404", "login_gated", "app_shell_empty", "relative_og_url", "missing_canonical", "category_lists_everything", "empty_inventory"];

/**
 * An open ticket with the key the pipeline gives it (kind, page and the finding it came from): a page defect found by
 * opening the page comes from a "site_issue" finding, a search ticket from the search finding of the same name.
 */
export async function seedTicket(su: pg.Pool, t: { kind: string; url: string; family?: string; detail?: Record<string, unknown>; at?: Date }): Promise<void> {
  const finding = RENDER_ISSUES.includes(t.kind) ? `site_issue:${t.kind}` : t.kind.replace(/^seo_/, "");
  await su.query(`insert into ov.tickets (family, url, kind, detail, dedupe_key, created_at) values ($1, $2, $3, $4, $5, coalesce($6, ov.now())) on conflict (dedupe_key) do nothing`, [t.family ?? "04-seo", t.url, t.kind, t.detail ?? {}, `${t.kind}:${t.url}:${finding}`, t.at ?? null]);
  // A search ticket stands on what Google's current reading shows for the page.
  if (t.kind.startsWith("seo_") && typeof t.detail?.quote === "string") await seedSearchFinding(su, { kind: finding, url: t.url, quote: t.detail.quote, at: t.at });
}

/** A finding from a reading of Search Console (or of Bing), current for two weeks from when it was read. */
export async function seedSearchFinding(su: pg.Pool, f: { kind: string; url: string; quote: string; at?: Date; engine?: "gsc.pages" | "bing.queries"; query?: string; country?: string }): Promise<void> {
  const kind = f.engine ?? "gsc.pages";
  const source = `seed:${kind}`;
  await su.query(`insert into ov.sources (id, family, kind, config, active, next_run_at) values ($1, '04-seo', $2, '{}', false, 'infinity') on conflict (id) do nothing`, [source, kind]);
  await su.query(
    `insert into ov.findings (family, signal_ids, kind, summary, quote, url, observed_at, products, evidence_strength, fresh_until, meta, source_id, dedupe_key)
     values ('04-seo', '{}', $1, 'a page in search', $2, $3, coalesce($4, ov.now()), '{}', 0.8, coalesce($4, ov.now()) + interval '14 days', $5, $6, $7) on conflict do nothing`,
    [f.kind, f.quote, f.url, f.at ?? null, { query: f.query ?? null, country: f.country ?? null, page: f.url }, source, `${source}:${f.kind}:${f.url}:${f.quote}:${f.query ?? ""}`],
  );
}

/** What Overvoid recorded when it opened a Legiit page as a visitor does: the problems it saw there, if any. */
export async function seedPageReading(su: pg.Pool, r: { url: string; issues: string[]; at: Date }): Promise<void> {
  await su.query(`insert into ov.sources (id, family, kind, config, active, next_run_at) values ('seed:render', '04-seo', 'legiit.render', '{}', false, 'infinity') on conflict (id) do nothing`);
  const item = { externalId: `${r.url}#${r.at.toISOString()}`, observedAt: r.at.toISOString(), url: r.url, text: "Page", kind: "page", meta: { requestedUrl: r.url, issues: r.issues, evidence: r.issues.map((i) => `${i}: seen on the page`).join("; ") } };
  await su.query(`insert into ov.signals (source_id, external_id, observed_at, payload, hash, evidence_class) values ('seed:render', $1, $2, $3, $4, 'simulated') on conflict do nothing`, [item.externalId, r.at, item, `h-${item.externalId}`]);
}

/** A reading of a blog article from the public feed: its title and how many links to Legiit it carries. */
export async function seedArticleReading(su: pg.Pool, r: { url: string; title: string; internalLinks: number; at: Date }): Promise<void> {
  await su.query(`insert into ov.sources (id, family, kind, config, active, next_run_at) values ('seed:blog', '04-seo', 'blog.inventory', '{}', false, 'infinity') on conflict (id) do nothing`);
  const item = { externalId: `${r.url}#${r.at.toISOString()}`, observedAt: r.at.toISOString(), url: r.url, text: r.title, kind: "post", meta: { internalLinks: r.internalLinks, stateHash: null } };
  await su.query(`insert into ov.signals (source_id, external_id, observed_at, payload, hash, evidence_class) values ('seed:blog', $1, $2, $3, $4, 'simulated') on conflict do nothing`, [item.externalId, r.at, item, `h-${item.externalId}`]);
}

/** A campaign as the planner leaves it (a proposal until a person decides), under a minimal strategy. Returns its id. */
export async function seedCampaign(su: pg.Pool, k: { key: string; title: string; state?: "proposed" | "ready" | "approved" | "declined" | "closed"; product?: string; planned?: boolean }): Promise<string> {
  const strategy =
    (await su.query(`select id from ov.strategies order by version desc limit 1`)).rows[0]?.id ??
    (await su.query(`insert into ov.strategies (version, body, input_hash, reason, evidence_class, state) values (1, $1, 'seed', 'first', 'simulated', 'approved') returning id`, [{ summary: "Seeded strategy.", themes: [], needs: [], campaigns: [] }])).rows[0].id;
  return (
    await su.query(`insert into ov.campaigns (key, strategy_id, product, title, state, seed, proposal, evidence_class) values ($1, $2, $3, $4, $5, '{}', $6::jsonb, 'simulated') returning id`, [k.key, strategy, k.product ?? "marketplace", k.title, k.state ?? "proposed", k.planned === false ? "null" : "{}"])
  ).rows[0].id as string;
}
