/**
 * Google Search Console API adapter (Search Analytics). Read only. Written against the first-party documentation on
 * developers.google.com, read 2026-12-19; every fact used here is cited in SOURCES.
 *
 * Authentication: the account's OAuth 2.0 access token with scope webmasters.readonly (webmasters also works). The
 * property is the account's external id exactly as Search Console defines it ("sc-domain:example.com" or a URL-prefix
 * property such as "https://www.example.com/"), percent-encoded in the path as the documentation's example does.
 *
 * What the read does (gsc.searchanalytics.query):
 * 1. Finds the most recent day with final data, by the documented method: a query grouped by date over the past 10
 *    days (rows grouped by date come back oldest first). Data is "typically available after 2-3 days"; asking the API
 *    which day is final is more exact than subtracting a fixed delay.
 * 2. Reads the recent period ending on that day and the previous period of the same length, grouped by page, query
 *    and country, paging with startRow in batches of the documented maximum of 25,000 rows until a page comes back
 *    empty (the documented end condition).
 * 3. Emits one DiscoveryItem per (page, query, country) of the recent period.
 * 4. With params.searchDemand: also one item per search where Legiit's best page is not on the first page of results
 *    (D-109). The rows come sorted by clicks and are cut at maxItems, so without this the searches people make and
 *    Legiit does not win were read and thrown away.
 * The period length is an operating choice, not a provider fact: the read refuses to run without params.periodDays.
 */
import type { FailureInfo } from "../../core/recovery";
import { failureOf, missingCredential, okResponse, request, sha256Hex, type HttpResult } from "../http";
import type { DiscoveryItem, OperationSpec, ProviderAdapter, ProviderContext, ReadResult, Restriction } from "../types";

const READ_AT = "2026-12-19";
export const SOURCES = {
  query: "https://developers.google.com/webmaster-tools/v1/searchanalytics/query",
  allYourData: "https://developers.google.com/webmaster-tools/v1/how-tos/all-your-data",
  searchAnalytics: "https://developers.google.com/webmaster-tools/v1/how-tos/search_analytics",
  limits: "https://developers.google.com/webmaster-tools/limits",
  errors: "https://developers.google.com/webmaster-tools/v1/errors",
  sitesGet: "https://developers.google.com/webmaster-tools/v1/sites/get",
  sites: "https://developers.google.com/webmaster-tools/v1/sites",
} as const;
const src = (url: string) => ({ url, readAt: READ_AT });

export const OP_QUERY = "gsc.searchanalytics.query";
const HOST = "gsc";
/** "Current max response size" for rowLimit (all-your-data; query reference: range 1–25,000). */
export const MAX_ROW_LIMIT = 25_000;
/** The documented availability check: "a simple query grouped by date over the past 10 days" (all-your-data). */
const AVAILABILITY_LOOKBACK_DAYS = 10;
/** startDate and endDate are Pacific Time dates (query reference). */
const PROPERTY_DATE_TZ = "America/Los_Angeles";

const R_READ: Restriction = {
  summary: "Reading the connected property's own Search Analytics data through the official API is allowed for a user with access to the property.",
  automated: "allowed",
  conditions: [
    "OAuth scope webmasters.readonly (or webmasters) granted by a user with access to the property.",
    "Stay within the documented usage limits: 1,200 queries per minute per site and per user, 40,000 per minute and 30,000,000 per day per project, plus the short-term (10-minute) and long-term (1-day) load quotas.",
    "Avoid repeatedly querying the same data (limits page); the read skips a period it has already read.",
  ],
  sources: [src(SOURCES.query), src(SOURCES.limits)],
};

export const GSC_OPERATIONS: OperationSpec[] = [
  {
    id: OP_QUERY, provider: "gsc", channel: "analytics", title: "Search Analytics: pages, queries and countries (recent vs previous period)", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "discovery",
    restriction: R_READ,
    endpoint: { method: "POST", url: "https://www.googleapis.com/webmasters/v3/sites/{siteUrl}/searchAnalytics/query", docs: SOURCES.query },
    limits: {
      note: "rowLimit 1–25,000 per request (default 1,000), paged with startRow; at most 50,000 rows per day per search type are exposed; 1,200 QPM per site and per user; 40,000 QPM and 30,000,000 QPD per project; grouping by page and query together is the most expensive kind of query; quota errors: wait 15 minutes (short-term load quota).",
      source: src(SOURCES.limits),
    },
    metricsDelayHours: { value: 72, source: src(SOURCES.allYourData) }, // "typically available after 2-3 days"
  },
];

interface GscRow { keys?: string[]; clicks?: number; impressions?: number; ctr?: number; position?: number }

/** Google API errors: `{error:{code,message,errors:[{domain,reason,message}]}}` (errors page). */
function refine(status: number, body: any): Partial<FailureInfo> | null {
  const reason = String(body?.error?.errors?.[0]?.reason ?? "");
  const message = String(body?.error?.message ?? reason ?? "").slice(0, 300);
  if (status === 401) return { class: "auth_expired", message: `Google rejected the access token (401 ${reason || "unauthorized"}).` };
  // The limits page: every quota event returns the same quota-exceeded error; for the short-term load quota, "wait 15 minutes and retry".
  if (reason === "quotaExceeded") return { class: "rate_limited", message: `Search Console quota exceeded: ${message}`, retryAfterSeconds: 15 * 60 };
  if (["rateLimitExceeded", "userRateLimitExceeded", "servingLimitExceeded", "limitExceeded", "concurrentLimitExceeded", "dailyLimitExceeded"].includes(reason)) return { class: "rate_limited", message: `Search Console rate limit (${reason}): ${message}` };
  if (reason === "insufficientPermissions" || reason === "forbidden") return { class: "setup_required", message: `The connected Google user has no access to this Search Console property (${reason}).` };
  if (reason === "accessNotConfigured") return { class: "setup_required", message: "The Search Console API is not enabled for the Google Cloud project (accessNotConfigured)." };
  if (reason === "notFound") return { class: "not_found", message: `Search Console reports the property was not found: ${message}` };
  return null;
}

function readFailure(ctx: ProviderContext, r: HttpResult): Error {
  const f = failureOf(ctx, r, { refine });
  return Object.assign(new Error(`gsc read failed: ${f.class}: ${f.message}`), { failure: f });
}
const fail = (f: FailureInfo) => Object.assign(new Error(`gsc read failed: ${f.class}: ${f.message}`), { failure: f });

/** YYYY-MM-DD of `d` in a time zone. */
export function dateIn(tz: string, d: Date): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
export const addDays = (ymd: string, n: number): string => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const isYmd = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);

const queryPath = (site: string) => `/webmasters/v3/sites/${encodeURIComponent(site)}/searchAnalytics/query`;

async function query(ctx: ProviderContext, token: string, site: string, body: Record<string, unknown>): Promise<HttpResult> {
  return request(ctx, { hostKey: HOST, path: queryPath(site), method: "POST", token, json: body });
}

/** All rows of one query, paging with startRow until an empty page (the documented end condition). */
async function allRows(ctx: ProviderContext, token: string, site: string, startDate: string, endDate: string, counter: { calls: number }): Promise<GscRow[]> {
  const rows: GscRow[] = [];
  for (let startRow = 0; ; startRow += MAX_ROW_LIMIT) {
    counter.calls++;
    const r = await query(ctx, token, site, {
      startDate, endDate,
      dimensions: ["page", "query", "country"],
      type: "web", // set explicitly (default is web)
      dataState: "final", // set explicitly: finalized data only (the documented default)
      aggregationType: "auto",
      rowLimit: MAX_ROW_LIMIT,
      startRow,
    });
    const ok = okResponse(r);
    if (!ok) throw readFailure(ctx, r);
    const page = (ok.body?.rows ?? []) as GscRow[];
    if (!page.length) return rows;
    rows.push(...page);
  }
}

/** Google shows ten results on a page, so a best position past 10 is not on the first one. */
const FIRST_PAGE = 10;
/** How many of these searches one reading keeps, most shown first. */
const DEMAND_KEPT = 1000;

/** Each search of two words or more whose best page is past the first page of results, over every country, most shown first. */
export function searchDemand(rows: GscRow[]): Array<{ query: string; impressions: number; clicks: number; position: number; page: string }> {
  const queries = new Map<string, Map<string, { impressions: number; clicks: number; weighted: number }>>();
  for (const r of rows) {
    const [page = "", q = ""] = r.keys ?? [];
    const i = num(r.impressions);
    const pos = num(r.position);
    if (!page || !q.trim().includes(" ") || !i || pos === null) continue;
    const pages = queries.get(q) ?? new Map();
    const p = pages.get(page) ?? { impressions: 0, clicks: 0, weighted: 0 };
    pages.set(page, { impressions: p.impressions + i, clicks: p.clicks + (num(r.clicks) ?? 0), weighted: p.weighted + pos * i });
    queries.set(q, pages);
  }
  return [...queries].map(([search, pages]) => {
    const all = [...pages].map(([page, p]) => ({ page, impressions: p.impressions, clicks: p.clicks, position: p.weighted / p.impressions }));
    const best = all.reduce((a, b) => (b.position < a.position ? b : a));
    return { query: search, impressions: all.reduce((n, p) => n + p.impressions, 0), clicks: all.reduce((n, p) => n + p.clicks, 0), position: best.position, page: best.page };
  }).filter((d) => d.position > FIRST_PAGE).sort((a, b) => b.impressions - a.impressions || a.query.localeCompare(b.query)).slice(0, DEMAND_KEPT);
}

const num = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) ? x : null);
const keyOf = (k: string[] | undefined) => JSON.stringify([k?.[0] ?? "", k?.[1] ?? "", k?.[2] ?? ""]);

export const gscAdapter: ProviderAdapter = {
  id: "gsc",
  hostKeys: [HOST],
  operations: GSC_OPERATIONS,

  async execute() {
    return { outcome: "failed", failure: { class: "policy_denial", message: "read-only" } };
  },

  async reconcile() {
    return { state: "unknown", evidence: {} };
  },

  async read(ctx, input): Promise<ReadResult> {
    if (input.operation !== OP_QUERY) throw new Error(`gsc: unknown read operation ${input.operation}`);
    // The period length is an operating choice the engine's registry supplies; there is no preset value.
    const periodDays = Number(input.params.periodDays);
    if (!Number.isInteger(periodDays) || periodDays < 1) throw fail({ class: "setup_required", message: "no recorded period" });
    const site = input.externalAccountId;
    if (!site) throw fail({ class: "setup_required", message: "no Search Console property on the account" });
    const token = input.accountId ? await ctx.credential(input.accountId) : null;
    if (!token) throw fail(missingCredential(input.accountId));
    const counter = { calls: 0 };
    const cursor = input.cursor as { lastEndDate?: string; demand?: boolean };
    const demand = input.params.searchDemand === true;

    // 1. The latest day with final data (documented availability check).
    const today = dateIn(PROPERTY_DATE_TZ, ctx.now());
    counter.calls++;
    const avail = await query(ctx, token, site, { startDate: addDays(today, -AVAILABILITY_LOOKBACK_DAYS), endDate: today, dimensions: ["date"], type: "web", dataState: "final", rowLimit: MAX_ROW_LIMIT, startRow: 0 });
    const availOk = okResponse(avail);
    if (!availOk) throw readFailure(ctx, avail);
    const dates = ((availOk.body?.rows ?? []) as GscRow[]).map((r) => r.keys?.[0]).filter(isYmd).sort();
    const latest = dates.at(-1);
    if (!latest) return { items: [], cursor, usage: { reads: counter.calls } };
    // Already read the period ending on this day: do not query the same data again (limits page).
    // Except once, when that reading was made before the searches of step 4 were kept.
    if (isYmd(cursor.lastEndDate) && latest <= cursor.lastEndDate && (!demand || cursor.demand)) return { items: [], cursor, usage: { reads: counter.calls } };

    // 2. Recent period and the previous period of equal length.
    const recent = { start: addDays(latest, -(periodDays - 1)), end: latest };
    const previous = { start: addDays(latest, -(2 * periodDays - 1)), end: addDays(latest, -periodDays) };
    const recentRows = await allRows(ctx, token, site, recent.start, recent.end, counter);
    const prevRows = await allRows(ctx, token, site, previous.start, previous.end, counter);

    const prevClicks = new Map<string, number>();
    for (const r of prevRows) prevClicks.set(keyOf(r.keys), (prevClicks.get(keyOf(r.keys)) ?? 0) + (num(r.clicks) ?? 0));
    // The property's own click-through rate at each rounded position, across this batch.
    const byPos = new Map<number, { clicks: number; impressions: number }>();
    for (const r of recentRows) {
      const pos = num(r.position);
      const c = num(r.clicks);
      const i = num(r.impressions);
      if (pos === null || c === null || i === null) continue;
      const b = byPos.get(Math.round(pos)) ?? { clicks: 0, impressions: 0 };
      b.clicks += c;
      b.impressions += i;
      byPos.set(Math.round(pos), b);
    }

    const observedAt = ctx.now().toISOString();
    const maxItems = Number(input.params.maxItems);
    const take = Number.isInteger(maxItems) && maxItems > 0 ? recentRows.slice(0, maxItems) : recentRows; // rows come sorted by clicks, descending
    const items: DiscoveryItem[] = [];
    for (const r of take) {
      const [page = "", q = "", country = ""] = r.keys ?? [];
      const pos = num(r.position);
      const bucket = pos === null ? undefined : byPos.get(Math.round(pos));
      items.push({
        externalId: `gsc:${latest}:${(await sha256Hex(JSON.stringify([site, page, q, country]))).slice(0, 40)}`,
        observedAt,
        url: page,
        text: q,
        kind: "query",
        author: null,
        metrics: {
          clicks: num(r.clicks),
          impressions: num(r.impressions),
          ctr: num(r.ctr),
          position: pos,
          // Same page, query and country in the previous period; 0 when it is not among the rows returned there.
          prevClicks: prevClicks.get(keyOf(r.keys)) ?? 0,
        },
        meta: {
          query: q,
          country, // as returned (ISO 3166-1 alpha-3, e.g. "usa")
          page,
          expectedCtr: bucket && bucket.impressions > 0 ? bucket.clicks / bucket.impressions : null,
          period: recent,
          previousPeriod: previous,
          searchType: "web",
          dataState: "final",
          property: site,
        },
      });
    }
    // One item per search and month: a search seen every day is stored once, not daily.
    if (demand) {
      for (const d of searchDemand(recentRows)) {
        items.push({
          externalId: `gsc-demand:${latest.slice(0, 7)}:${(await sha256Hex(JSON.stringify([site, d.query]))).slice(0, 40)}`,
          observedAt, url: d.page, text: d.query, kind: "search_demand", author: null,
          metrics: { clicks: d.clicks, impressions: d.impressions, position: d.position },
          meta: { query: d.query, page: d.page, period: recent, searchType: "web", dataState: "final", property: site },
        });
      }
    }
    return { items, cursor: { lastEndDate: latest, ...(demand ? { demand: true } : {}) }, usage: { reads: counter.calls } };
  },

  async probe(ctx, input) {
    // Read-only: sites.get for the property.
    const token = await ctx.credential(input.accountId);
    if (!token) return { ok: false, detail: "no credential for this account" };
    const r = await request(ctx, { hostKey: HOST, path: `/webmasters/v3/sites/${encodeURIComponent(input.externalAccountId)}`, token });
    const ok = okResponse(r);
    if (!ok) {
      const f = failureOf(ctx, r, { refine });
      return { ok: false, detail: `${f.class}: ${f.message}` };
    }
    const level = String(ok.body?.permissionLevel ?? "");
    if (level === "siteUnverifiedUser") return { ok: false, detail: "the connected user is not verified for this property (siteUnverifiedUser)" };
    return { ok: true, detail: `sites.get succeeded (permissionLevel ${level || "not reported"})` };
  },
};
