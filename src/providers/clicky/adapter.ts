/**
 * Clicky Analytics API adapter (stats API v4). Read only. Written against the first-party documentation on
 * clicky.com/help/api, read 2026-12-19; every fact used here is cited in SOURCES.
 *
 * Authentication: every request carries the site's `site_id` (the account's external id) and `sitekey` (the
 * account's credential). Requests are sent as POST, which the documentation recommends because it keeps sitekeys out
 * of server logs and proxy caches.
 *
 * What the read does (clicky.visitors.read, readKind "visits"): type=visitors-list, "a list of visitors to your
 * website, in reverse chronological order", one item per visitor session, limited with visitor-details to the fields
 * the visit ledger uses (no IP address, location or other personal data is requested):
 * - time: "the 'raw' Unix time of the visit"
 * - session_id: "the session ID for this visit"
 * - landing_page: named as a visitors-list field in the visitor-details example
 * - time_total: "the amount of time in seconds that this visitor was / has been on you site"
 * - actions: "the number of actions performed" (page views, downloads and outbound link clicks)
 * The documented list has no new-or-returning field for a session, so analyticsFlag is not set.
 */
import type { FailureInfo } from "../../core/recovery";
import { failureOf, missingCredential, okResponse, request, type HttpResult } from "../http";
import type { DiscoveryItem, OperationSpec, ProviderAdapter, ProviderContext, ReadResult, Restriction } from "../types";

const READ_AT = "2026-12-19";
export const SOURCES = {
  api: "https://clicky.com/help/api",
} as const;
const src = (url: string) => ({ url, readAt: READ_AT });

export const OP_VISITORS = "clicky.visitors.read";
const HOST = "clicky";
const PATH = "/api/stats/4";
/** "Max limit of 1,000 items (use the "page" parameter to get additional items, in batches of 1,000)". */
const PAGE_LIMIT = 1_000;
/** "Max date range of 31 days" for visitors-list (an invalid or too-large range silently becomes "today"). */
const MAX_RANGE_DAYS = 31;
const VISITOR_DETAILS = "time,session_id,landing_page,time_total,actions";

const R_READ: Restriction = {
  summary: "Reading the site's own visitor sessions through the official Clicky API with the site's sitekey is allowed.",
  automated: "allowed",
  conditions: [
    "Max one simultaneous request per IP address per site ID: requests are made one after another.",
    "visitors-list: at most 1,000 items per request (paged in batches of 1,000) and a date range of at most 31 days.",
    "Free accounts: the last 30 days of history and 100 results per request.",
  ],
  sources: [src(SOURCES.api)],
};

export const CLICKY_OPERATIONS: OperationSpec[] = [
  {
    id: OP_VISITORS, provider: "clicky", channel: "analytics", title: "Visitor sessions with landing page and engagement (visit ledger)", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "visits",
    restriction: R_READ,
    endpoint: { method: "POST", url: "https://api.clicky.com/api/stats/4", docs: SOURCES.api },
    limits: { note: "One simultaneous request per IP per site ID; visitors-list at most 1,000 items per request and 31 days per range; free accounts 100 results per request and 30 days of history. Responses are cached for 1 minute (premium and trial) or 15 minutes (free); polling faster gains nothing.", source: src(SOURCES.api) },
    metricsDelayHours: { value: 0.25, source: src(SOURCES.api) }, // free accounts are cached for 15 minutes (premium: 1 minute)
  },
];

interface ClickyVisitor { time?: string | number; session_id?: string | number; landing_page?: string; time_total?: string | number; actions?: string | number }

/**
 * unconfirmed: the documentation shows no error body. An `error` string in the JSON (top level or in the first array
 * element) is treated as a refusal and classified by its wording; HTTP errors use the shared mapping.
 */
function bodyError(body: any): string | null {
  const e = Array.isArray(body) ? body[0]?.error : body?.error;
  return typeof e === "string" && e ? e : null;
}
function classifyError(message: string): FailureInfo {
  const m = message.slice(0, 300);
  if (/sitekey|site_id|site id|authenticat|unauthori[sz]ed|invalid site/i.test(m)) return { class: "auth_expired", message: `Clicky refused the site credentials: ${m}` };
  if (/simultaneous|too many|rate|throttl/i.test(m)) return { class: "rate_limited", message: `Clicky rate limit: ${m}` };
  if (/premium|upgrade|\bpro\b|plan/i.test(m)) return { class: "plan_limit", message: `Clicky plan limit: ${m}` };
  return { class: "hard_refusal", message: `Clicky error: ${m}` };
}

function readFailure(ctx: ProviderContext, r: HttpResult): Error {
  const f = failureOf(ctx, r);
  return Object.assign(new Error(`clicky read failed: ${f.class}: ${f.message}`), { failure: f });
}
const fail = (f: FailureInfo) => Object.assign(new Error(`clicky read failed: ${f.class}: ${f.message}`), { failure: f });

const num = (x: unknown): number | null => {
  const n = typeof x === "number" ? x : typeof x === "string" && x.trim() !== "" ? Number(x) : NaN;
  return Number.isFinite(n) ? n : null;
};

/** The landing page as an absolute http(s) URL, or null. unconfirmed: the documentation does not say whether
 * landing_page is absolute; a bare path cannot be placed on a host and stays unknown. */
function absoluteUrl(s: unknown): string | null {
  if (typeof s !== "string" || !s) return null;
  try {
    const u = new URL(s.startsWith("//") ? `https:${s}` : s);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Visitor records from a visitors-list JSON response. unconfirmed: the documentation gives no JSON sample; the
 * shape read here is an array of `{type, dates:[{date, items:[...]}]}`, and a bare array of items is accepted too. */
function visitorsOf(body: any): ClickyVisitor[] {
  if (!Array.isArray(body)) return [];
  const out: ClickyVisitor[] = [];
  for (const block of body) {
    if (block && Array.isArray(block.dates)) for (const d of block.dates) out.push(...((Array.isArray(d?.items) ? d.items : []) as ClickyVisitor[]));
    else if (block && (block.session_id !== undefined || block.time !== undefined)) out.push(block as ClickyVisitor);
  }
  return out;
}

async function visitorsList(ctx: ProviderContext, siteId: string, sitekey: string, extra: Record<string, string>): Promise<HttpResult> {
  return request(ctx, { hostKey: HOST, path: PATH, method: "POST", form: { site_id: siteId, sitekey, type: "visitors-list", output: "json", "visitor-details": VISITOR_DETAILS, ...extra } });
}

export const clickyAdapter: ProviderAdapter = {
  id: "clicky",
  hostKeys: [HOST],
  operations: CLICKY_OPERATIONS,

  async execute() {
    return { outcome: "failed", failure: { class: "policy_denial", message: "read-only" } };
  },

  async reconcile() {
    return { state: "unknown", evidence: {} };
  },

  async read(ctx, input): Promise<ReadResult> {
    if (input.operation !== OP_VISITORS) throw new Error(`clicky: unknown read operation ${input.operation}`);
    const siteId = input.externalAccountId;
    if (!siteId) throw fail({ class: "setup_required", message: "no Clicky site_id on the account" });
    const sitekey = input.accountId ? await ctx.credential(input.accountId) : null;
    if (!sitekey) throw fail(missingCredential(input.accountId));
    const cursor = input.cursor as { lastTime?: number };
    const lastTime = typeof cursor.lastTime === "number" && Number.isFinite(cursor.lastTime) ? cursor.lastTime : null;
    // Relative dates use the site's own calendar ("last-X-days" includes today). From the cursor: every day since the
    // last session seen, plus one for the time-zone boundary, capped at the 31-day maximum. Without a cursor: today.
    const nowSec = Math.floor(ctx.now().getTime() / 1000);
    const days = lastTime === null ? 1 : Math.min(MAX_RANGE_DAYS, Math.max(1, Math.ceil((nowSec - lastTime) / 86_400) + 1));
    const date = days === 1 ? "today" : `last-${days}-days`;

    const items: DiscoveryItem[] = [];
    const seen = new Set<string>();
    let newest = lastTime ?? -Infinity;
    let calls = 0;
    for (let page = 1; ; page++) {
      calls++;
      const r = await visitorsList(ctx, siteId, sitekey, { date, limit: String(PAGE_LIMIT), page: String(page) });
      const ok = okResponse(r);
      if (!ok) throw readFailure(ctx, r);
      const err = bodyError(ok.body);
      if (err) throw fail(classifyError(err));
      const visitors = visitorsOf(ok.body);
      let fresh = 0;
      let reachedSeen = false;
      for (const v of visitors) {
        const t = num(v.time);
        const sid = v.session_id === undefined || v.session_id === null ? "" : String(v.session_id);
        if (t === null || !sid) continue;
        if (lastTime !== null && t < lastTime) {
          reachedSeen = true; // newest first: everything after this was read before
          continue;
        }
        if (seen.has(sid)) continue;
        seen.add(sid);
        fresh++;
        newest = Math.max(newest, t);
        const landing = absoluteUrl(v.landing_page);
        const eventId = `clicky:${siteId}:${sid}`;
        const meta: Record<string, unknown> = { eventId, consent: "unknown", source: "clicky" };
        if (landing) meta.landingUrl = landing;
        const secs = num(v.time_total);
        if (secs !== null) meta.engagementSeconds = secs;
        // Clicky's actions count page views, downloads and outbound link clicks together.
        const actions = num(v.actions);
        if (actions !== null) meta.pageViews = actions;
        items.push({ externalId: eventId, observedAt: new Date(t * 1000).toISOString(), url: landing ?? "", text: landing ?? "", kind: "session", author: null, meta });
      }
      // Stop at an empty page, at sessions already read, or when a page brings nothing new (guards against a page
      // number past the end being answered with the last page again).
      if (!visitors.length || reachedSeen || fresh === 0) break;
    }
    // What this read covered: from the last session already read (every later session was listed, newest first,
    // until that one) to now, no further back than the range surely reaches: the site's time zone is not reported,
    // and a range of N days that ends today reaches at least N - 1 whole days back from now in any zone. A first read
    // without a cursor ("today" in that unknown zone) proves no interval.
    const reach = nowSec - (days - 1) * 86_400;
    const covered = lastTime === null ? undefined : { from: new Date(Math.max(lastTime, reach) * 1000).toISOString(), to: new Date(nowSec * 1000).toISOString() };
    return { items, cursor: Number.isFinite(newest) ? { lastTime: newest } : cursor, usage: { reads: calls }, ...(covered && covered.from < covered.to ? { covered } : {}) };
  },

  async probe(ctx, input) {
    // Read-only: one visitors-list row for today.
    const sitekey = await ctx.credential(input.accountId);
    if (!sitekey) return { ok: false, detail: "no sitekey for this account" };
    const r = await request(ctx, { hostKey: HOST, path: PATH, method: "POST", form: { site_id: input.externalAccountId, sitekey, type: "visitors-list", output: "json", date: "today", limit: "1", "visitor-details": "session_id" } });
    const ok = okResponse(r);
    if (!ok) {
      const f = failureOf(ctx, r);
      return { ok: false, detail: `${f.class}: ${f.message}` };
    }
    const err = bodyError(ok.body);
    if (err) {
      const f = classifyError(err);
      return { ok: false, detail: `${f.class}: ${f.message}` };
    }
    return { ok: true, detail: "visitors-list read succeeded" };
  },
};
