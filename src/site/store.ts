/**
 * Database access for the marketing site. One reading of the live state serves the API (and so the adapter's read
 * operation), the public pages, the private previews and the family 07/08 sources, so every one of them sees the same
 * state hash.
 */
import type pg from "pg";
import { all, one } from "../db/pool";
import { contentHash, pageStateHash, redirectStateHash, type PageDocument, type PageState, type RedirectState } from "./document";

export interface PageRow {
  id: string;
  slug: string;
  kind: string;
  account_id: string;
  live_version_id: string;
  variant_version_id: string | null;
  variant_share: string | number | null;
  state_hash: string;
  external_ref: string;
  last_external_ref: string;
  last_action_key: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface LivePage {
  row: PageRow;
  state: PageState;
  controlHash: string;
  variantHash: string | null;
  stateHash: string;
}

const PAGE_COLS = `p.id, p.slug, p.kind, p.account_id, p.live_version_id, p.variant_version_id, p.variant_share, p.state_hash, p.external_ref, p.last_external_ref, p.last_action_key, p.created_at, p.updated_at`;

async function hydrate(c: pg.PoolClient, row: PageRow | undefined): Promise<LivePage | null> {
  if (!row || !row.live_version_id) return null;
  const vs = await all<{ id: string; document: PageDocument; content_hash: string }>(c, `select id, document, content_hash from ov.site_page_versions where id = any($1::uuid[])`, [[row.live_version_id, row.variant_version_id].filter(Boolean)]);
  const control = vs.find((v) => v.id === row.live_version_id);
  const variant = row.variant_version_id ? vs.find((v) => v.id === row.variant_version_id) : null;
  if (!control || (row.variant_version_id && !variant)) return null;
  const share = row.variant_share === null ? null : Number(row.variant_share);
  return {
    row,
    state: { control: control.document, variant: variant && share !== null ? { document: variant.document, share } : null },
    controlHash: control.content_hash,
    variantHash: variant?.content_hash ?? null,
    stateHash: row.state_hash,
  };
}

export async function livePageBySlug(c: pg.PoolClient, slug: string, opts: { forUpdate?: boolean } = {}): Promise<LivePage | null> {
  return hydrate(c, await one<PageRow>(c, `select ${PAGE_COLS} from ov.site_pages p where p.slug = $1${opts.forUpdate ? " for update" : ""}`, [slug]));
}

export async function livePagesWhere(c: pg.PoolClient, where: { externalRef?: string; slug?: string; accountId?: string }): Promise<LivePage[]> {
  const conds: string[] = [];
  const params: unknown[] = [];
  if (where.externalRef) {
    params.push(where.externalRef);
    conds.push(`(p.external_ref = $${params.length} or p.last_external_ref = $${params.length})`);
  }
  if (where.slug) {
    params.push(where.slug);
    conds.push(`p.slug = $${params.length}`);
  }
  if (where.accountId) {
    params.push(where.accountId);
    conds.push(`p.account_id = $${params.length}`);
  }
  const rows = await all<PageRow>(c, `select ${PAGE_COLS} from ov.site_pages p ${conds.length ? `where ${conds.join(" and ")}` : ""} order by p.slug limit 500`, params);
  const out: LivePage[] = [];
  for (const r of rows) {
    const p = await hydrate(c, r);
    if (p) out.push(p);
  }
  return out;
}

/** A version of a page by its content hash (the live version a change was approved against, for previews). */
export async function versionByHash(c: pg.PoolClient, slug: string, hash: string): Promise<PageDocument | null> {
  const r = await one<{ document: PageDocument }>(c, `select v.document from ov.site_page_versions v join ov.site_pages p on p.id = v.page_id where p.slug = $1 and v.content_hash = $2 order by v.seq desc limit 1`, [slug, hash]);
  return r?.document ?? null;
}

/**
 * The page state a state hash names, rebuilt from the page's versions: the control and variant whose hashes and share
 * produce exactly that state hash. Used to show a reviewer the live state an approval binds to.
 */
export async function pageStateByHash(c: pg.PoolClient, slug: string, stateHash: string): Promise<PageState | null> {
  const live = await livePageBySlug(c, slug);
  if (live && live.stateHash === stateHash) return live.state;
  // Not the current state: search the page's history (states are recorded in the audit log of every change).
  const hist = await all<{ detail: any }>(c, `select detail from ov.audit_log where action in ('site.page.publish', 'site.page.update') and subject = $1 and detail->>'toState' = $2 order by id desc limit 1`, [`page:${slug}`, stateHash]);
  const d = hist[0]?.detail;
  if (!d) return null;
  const control = d.controlHash ? await versionByHash(c, slug, d.controlHash) : null;
  const variant = d.variantHash ? await versionByHash(c, slug, d.variantHash) : null;
  if (!control || (d.variantHash && !variant)) return null;
  const state: PageState = { control, variant: variant ? { document: variant, share: Number(d.variantShare) } : null };
  return pageStateHash({ control: contentHash(control), variant: variant ? { hash: contentHash(variant), share: Number(d.variantShare) } : null }) === stateHash ? state : null;
}

export interface RedirectRow {
  id: string | null;
  path: string;
  target: string | null;
  status: 301 | 302 | 307 | 308 | null;
  state_hash: string;
  last_external_ref: string | null;
  last_action_key: string | null;
  account_id: string | null;
}

/** The current redirect at a path. A path that never redirected has the empty state (target null). */
export async function redirectAt(c: pg.PoolClient, path: string, opts: { forUpdate?: boolean } = {}): Promise<RedirectRow> {
  const r = await one<any>(
    c,
    `select r.id, r.path, v.target, v.status, r.state_hash, r.last_external_ref, r.last_action_key, r.account_id
       from ov.site_redirects r left join ov.site_redirect_versions v on v.id = r.current_version_id where r.path = $1${opts.forUpdate ? " for update of r" : ""}`,
    [path],
  );
  if (r) return { ...r, status: r.status === null ? null : (Number(r.status) as RedirectRow["status"]) };
  const empty: RedirectState = { path, target: null, status: null };
  return { id: null, path, target: null, status: null, state_hash: redirectStateHash(empty), last_external_ref: null, last_action_key: null, account_id: null };
}

export async function redirectHistory(c: pg.PoolClient, redirectId: string): Promise<Array<{ seq: number; target: string | null; status: number | null; stateHash: string; actionKey: string | null; createdAt: string }>> {
  const rows = await all(c, `select seq, target, status, state_hash, action_key, created_at from ov.site_redirect_versions where redirect_id = $1 order by seq`, [redirectId]);
  return rows.map((r) => ({ seq: r.seq, target: r.target, status: r.status, stateHash: r.state_hash, actionKey: r.action_key, createdAt: new Date(r.created_at).toISOString() }));
}

export interface PageStats {
  versionHash: string;
  views: number;
  ctaClicks: number;
  toolUses: number;
  filtered: number;
  firstDay: string | null;
  lastDay: string | null;
  days: number;
}

/** Counters per version of a page, over every day or since a day. */
export async function pageStats(c: pg.PoolClient, pageId: string, since?: Date): Promise<PageStats[]> {
  const rows = await all(
    c,
    `select version_hash, sum(views)::int views, sum(cta_clicks)::int cta, sum(tool_uses)::int tools, sum(filtered)::int filtered, min(day) first, max(day) last, count(*)::int days
       from ov.site_page_stats where page_id = $1 and ($2::date is null or day >= $2::date) group by version_hash`,
    [pageId, since ? since.toISOString().slice(0, 10) : null],
  );
  return rows.map((r) => ({ versionHash: r.version_hash, views: r.views, ctaClicks: r.cta, toolUses: r.tools, filtered: r.filtered, firstDay: r.first ? new Date(r.first).toISOString().slice(0, 10) : null, lastDay: r.last ? new Date(r.last).toISOString().slice(0, 10) : null, days: r.days }));
}

export const pageUrl = (origin: string | null, slug: string): string | null => (origin ? `${origin}/${slug}` : null);
export { assetIdForPage, assetIdForRedirect } from "./document";
