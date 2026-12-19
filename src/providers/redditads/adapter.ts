/**
 * Reddit Ads API (v3) reporting adapter. Reporting only: Overvoid reads results here and never launches, budgets or
 * pauses on Reddit. Launch stays inactive until this platform's API access is approved and an enforceable total cap
 * is confirmed for it (owner rule), so the adapter declares no write operation and `execute` always refuses.
 *
 * Written against Reddit's first-party documentation on ads-api.reddit.com, read 2026-12-19 (SOURCES). The API
 * reference pages render their OpenAPI schema in the browser; the schema was read from the documentation site's own
 * page bundle.
 *
 * Authentication: the account's OAuth2 access token (scope adsread) as a Bearer token. The external account id is
 * the ad account id.
 *
 * Reads:
 * - read(): POST /api/v3/ad_accounts/{id}/reports with breakdowns ["DATE"] from params.since (or the cursor) to the
 *   current hour, in the ad account's time zone (time_zone_id from Get Ad Account). One row per day.
 * - metrics(): the same report with breakdowns ["CAMPAIGN_ID"] from the start of the documented 24-month delivery
 *   history ("Delivery data goes back by 24 months") to the current hour: lifetime totals for campaigns that are at
 *   most 24 months old. Ids the report does not return come back null.
 * - probe(): GET /api/v3/ad_accounts/{id} only.
 *
 * Money: SPEND is an integer in microcurrency ("Divide by 1 million: SPEND"); spend_minor = micros / 10^(6 -
 * exponent), rounded half up, with the exponent of the account currency (Get Ad Account `currency`, ISO 4217).
 *
 * Metric names: impressions (IMPRESSIONS), clicks (CLICKS: "number of clicks detected"), conversions
 * (KEY_CONVERSION_TOTAL_COUNT: "The key conversion total count"), spend_minor (SPEND). engagements is not emitted
 * (null): the report has no engagement total.
 */
import type { FailureInfo } from "../../core/recovery";
import { failureOf, missingCredential, okResponse, request, type HttpResult } from "../http";
import type { DiscoveryItem, MetricItem, OperationSpec, ProviderAdapter, ProviderContext, ReadResult, Restriction } from "../types";

const READ_AT = "2026-12-19";
export const SOURCES = {
  getReport: "https://ads-api.reddit.com/docs/v3/api/get-a-report",
  getAdAccount: "https://ads-api.reddit.com/docs/v3/api/get-ad-account",
  introduction: "https://ads-api.reddit.com/docs/v3/api/reddit-advertising-api",
  rateLimiting: "https://ads-api.reddit.com/docs/v3/guides/quick-start/rate-limiting",
  authenticate: "https://ads-api.reddit.com/docs/v3/guides/quick-start/authenticate",
  createDevApp: "https://ads-api.reddit.com/docs/v3/guides/quick-start/create-dev-app",
  createCampaign: "https://ads-api.reddit.com/docs/v3/api/create-campaign",
  createAdGroup: "https://ads-api.reddit.com/docs/v3/api/create-ad-group",
  history: "https://ads-api.reddit.com/docs/v3/history",
} as const;
const src = (url: string) => ({ url, readAt: READ_AT });

export const OP_REPORTING = "redditads.reporting.read";
const HOST = "redditads";
const API = "/api/v3";
/** page.size maximum 1,000 (Get A Report). */
export const MAX_PAGE_SIZE = 1_000;
/** "Delivery data goes back by 24 months" (Get A Report); 730 days stays inside it. */
export const DELIVERY_HISTORY_DAYS = 730;
const FIELDS = ["IMPRESSIONS", "CLICKS", "SPEND", "KEY_CONVERSION_TOTAL_COUNT"] as const;
const USER_AGENT = "overvoid-reporting/1"; // "Include custom User-Agent headers with your request" (rate limiting guide)

const R_READ: Restriction = {
  summary:
    "Reading the authorized ad account's own reports through the Reddit Ads API is allowed with an OAuth2 token carrying the adsread scope. The Ads API is open to all developers without allowlisting, subject to the Ads API Terms. Launch, budget and pause are not used: they stay inactive until API access is approved and an enforceable total cap is confirmed (owner rule).",
  automated: "allowed_with_conditions",
  conditions: [
    "A developer application created by a business admin in Business > Developer Portal, and an access/refresh token from the authorization flow with scope adsread for the Reddit user that can see the ad account.",
    "Use of the Ads API and Reddit Data is governed by the Ads API Terms.",
    "Reporting rate limit policy ads-reporting: 60 requests per 60 seconds per authorized instance; 429 responses carry RateLimit and RateLimit-Policy headers.",
  ],
  sources: [src(SOURCES.introduction), src(SOURCES.authenticate), src(SOURCES.getReport), src(SOURCES.rateLimiting)],
  alternative:
    "No launch, budget or pause through the API. Proposals are prepared for a person to set up in Reddit Ads Manager; the Reddit Ads API documentation describes no bulk upload file format, so no bulk file is produced.",
};

export const REDDITADS_OPERATIONS: OperationSpec[] = [
  {
    id: OP_REPORTING,
    provider: "redditads",
    channel: "reddit_ads",
    title: "Reporting: daily account spend and results; lifetime totals per campaign",
    spendEffect: "none",
    actionKinds: [],
    verification: "none",
    isRead: true,
    readKind: "metrics",
    restriction: R_READ,
    endpoint: { method: "POST", url: "https://ads-api.reddit.com/api/v3/ad_accounts/{ad_account_id}/reports", docs: SOURCES.getReport },
    limits: {
      note: "Policy ads-reporting: 60 requests per 60-second window per authorized user. Up to 3 breakdowns (4 with COUNTRY and REGION); HOUR breakdowns at most 7 days per request; page.size at most 1,000; delivery data goes back 24 months; metrics may take up to 6 hours to stabilize and late conversions are applied in the daily refresh.",
      source: src(SOURCES.getReport),
    },
  },
];

// ---------------------------------------------------------------------------------------------------------------
// Money and dates

/** Minor-unit exponent of an ISO 4217 currency from the runtime's currency data; null when unknown. */
export function currencyExponent(code: unknown): number | null {
  if (typeof code !== "string" || !/^[A-Z]{3}$/.test(code)) return null;
  try {
    const d = new Intl.NumberFormat("en", { style: "currency", currency: code }).resolvedOptions().maximumFractionDigits;
    return typeof d === "number" ? d : null;
  } catch {
    return null;
  }
}

/** Integer micro-units of a currency to minor units, rounded half up; null when unknown. */
export function microsToMinor(v: unknown, exponent: number | null): number | null {
  if (exponent === null || exponent > 6) return null;
  const n = typeof v === "number" ? v : typeof v === "string" && /^-?\d+$/.test(v.trim()) ? Number(v) : NaN;
  if (!Number.isFinite(n) || !Number.isInteger(n)) return null;
  return Math.round(n / 10 ** (6 - exponent));
}

const toNum = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : null);
export const isYmd = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

/** Local date and hour of `d` in an IANA time zone. */
function localParts(tz: string, d: Date): { date: string; hour: string } {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: String(p.hour).padStart(2, "0") };
}
/** "YYYY-MM-DDTHH:00:00Z" (the documented format) for the hour containing `d` in the time zone. */
const hourStamp = (tz: string, d: Date) => {
  const p = localParts(tz, d);
  return `${p.date}T${p.hour}:00:00Z`;
};
const validTz = (tz: unknown): tz is string => {
  if (typeof tz !== "string" || !tz) return false;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: tz }).resolvedOptions().timeZone.length > 0;
  } catch {
    return false;
  }
};

// ---------------------------------------------------------------------------------------------------------------
// Failures

/** Reddit errors: `{error:{code,message,fields?}}` with 400, 401, 403 (insufficient scopes), 404, 429 and 5xx. */
function refine(status: number, body: any): Partial<FailureInfo> | null {
  const message = String(body?.error?.message ?? "").slice(0, 200);
  if (status === 401) return { class: "auth_expired", message: `Reddit rejected the bearer token: ${message}` };
  if (status === 403) return { class: "setup_required", message: `Insufficient authentication scopes or no access to the ad account (adsread needed): ${message}` };
  return null;
}

/** Seconds until the exhausted policy resets, from `RateLimit: "policy";r=0;t=42, ...` (rate limiting guide). */
export function rateLimitResetSeconds(headers: Headers): number | null {
  const v = headers.get("ratelimit");
  if (!v) return null;
  let exhausted: number | null = null;
  let any: number | null = null;
  for (const part of v.split(",")) {
    const r = /;\s*r=(\d+)/.exec(part);
    const t = /;\s*t=(\d+)/.exec(part);
    if (!t) continue;
    const secs = Number(t[1]);
    any = any === null ? secs : Math.max(any, secs);
    if (r && Number(r[1]) === 0) exhausted = exhausted === null ? secs : Math.max(exhausted, secs);
  }
  // "On a 429 the exhausted policy reports r=0" (Get A Report); without one, wait for the longest window.
  return exhausted ?? any;
}

function failure(ctx: ProviderContext, r: HttpResult): FailureInfo {
  const f = failureOf(ctx, r, { refine });
  if (r.kind === "response" && f.class === "rate_limited" && (f.retryAfterSeconds === undefined || f.retryAfterSeconds === null)) f.retryAfterSeconds = rateLimitResetSeconds(r.headers);
  return f;
}
const fail = (f: FailureInfo) => Object.assign(new Error(`redditads read failed: ${f.class}: ${f.message}`), { failure: f });

// ---------------------------------------------------------------------------------------------------------------
// Calls

interface Account {
  currency: string | null;
  timeZone: string | null;
}

async function getAccount(ctx: ProviderContext, token: string, accountId: string, counter: { calls: number }): Promise<Account> {
  counter.calls++;
  const r = await request(ctx, { hostKey: HOST, path: `${API}/ad_accounts/${encodeURIComponent(accountId)}`, token, headers: { "user-agent": USER_AGENT } });
  const ok = okResponse(r);
  if (!ok) throw fail(failure(ctx, r));
  const d = ok.body?.data ?? {};
  return { currency: typeof d.currency === "string" ? d.currency : null, timeZone: typeof d.time_zone_id === "string" ? d.time_zone_id : null };
}

/** All pages of one report. next_url is followed directly with the same request body (Get A Report pagination). */
async function reportRows(ctx: ProviderContext, token: string, accountId: string, data: Record<string, unknown>, counter: { calls: number }): Promise<any[]> {
  const rows: any[] = [];
  const allowedHost = new URL(ctx.baseUrl(HOST)).host;
  let path = `${API}/ad_accounts/${encodeURIComponent(accountId)}/reports`;
  let query: Record<string, number> | undefined = { "page.size": MAX_PAGE_SIZE };
  for (;;) {
    counter.calls++;
    // unconfirmed: the documentation says to follow next_url directly; that it takes the same POST body is assumed.
    const r = await request(ctx, { hostKey: HOST, path, method: "POST", token, headers: { "user-agent": USER_AGENT }, json: { data }, query });
    const ok = okResponse(r);
    if (!ok) throw fail(failure(ctx, r));
    rows.push(...((ok.body?.data?.metrics ?? []) as any[]));
    const next = ok.body?.pagination?.next_url;
    if (typeof next !== "string" || !next) return rows;
    let u: URL;
    try {
      u = new URL(next);
    } catch {
      return rows;
    }
    if (u.host !== allowedHost) throw fail({ class: "hard_refusal", message: `next_url points to another host (${u.host}); not followed` });
    path = u.toString();
    query = undefined;
  }
}

function values(row: any, exponent: number | null): Record<string, number | null> {
  return { spend_minor: microsToMinor(row?.spend, exponent), impressions: toNum(row?.impressions), clicks: toNum(row?.clicks), conversions: toNum(row?.key_conversion_total_count), engagements: null };
}

async function tokenFor(ctx: ProviderContext, accountId: string | null): Promise<string> {
  const token = accountId ? await ctx.credential(accountId) : null;
  if (!token) throw fail(missingCredential(accountId));
  return token;
}

function sinceDate(v: unknown, tz: string): string | null {
  if (isYmd(v)) return v;
  if (typeof v === "string" && !Number.isNaN(Date.parse(v))) return localParts(tz, new Date(v)).date;
  return null;
}

export const redditadsAdapter: ProviderAdapter = {
  id: "redditads",
  hostKeys: [HOST],
  operations: REDDITADS_OPERATIONS,

  async execute() {
    return { outcome: "failed", failure: { class: "policy_denial", message: "reporting only" } };
  },

  async reconcile() {
    return { state: "not_found", evidence: { reason: "reporting only; nothing is ever sent" } };
  },

  async read(ctx, input): Promise<ReadResult> {
    if (input.operation !== OP_REPORTING) throw new Error(`redditads: unknown read operation ${input.operation}`);
    const accountId = input.externalAccountId;
    if (!accountId) throw fail({ class: "setup_required", message: "no Reddit ad account id on the account" });
    const token = await tokenFor(ctx, input.accountId);
    const cursor = input.cursor as { since?: string };
    const rawSince = input.params.since ?? cursor.since;
    if (rawSince === undefined || rawSince === null) throw fail({ class: "setup_required", message: "no start date (params.since) and no cursor" });
    const counter = { calls: 0 };
    const acct = await getAccount(ctx, token, accountId, counter);
    if (!validTz(acct.timeZone)) throw fail({ class: "setup_required", message: `ad account time zone not usable: ${String(acct.timeZone)}` });
    const since = sinceDate(rawSince, acct.timeZone);
    if (!since) throw fail({ class: "content_defect", message: `since is not a date: ${String(rawSince)}` });
    const nowLocal = localParts(acct.timeZone, ctx.now());
    const startsAt = `${since}T00:00:00Z`;
    const endsAt = hourStamp(acct.timeZone, ctx.now());
    // Times are whole hours; nothing has completed yet when the range is empty.
    if (startsAt >= endsAt) return { items: [], cursor: { since }, usage: { reads: counter.calls } };
    const exponent = currencyExponent(acct.currency);
    const rows = await reportRows(ctx, token, accountId, { breakdowns: ["DATE"], fields: ["DATE", ...FIELDS], starts_at: startsAt, ends_at: endsAt, time_zone_id: acct.timeZone }, counter);
    const observedAt = ctx.now().toISOString();
    const items: DiscoveryItem[] = [];
    for (const row of rows) {
      const date = String(row?.date ?? "").slice(0, 10);
      if (!isYmd(date)) continue;
      items.push({
        externalId: `redditads:${accountId}:${date}`,
        observedAt,
        url: "",
        text: `Reddit ad account ${accountId} ${date}`,
        kind: "account_day",
        metrics: values(row, exponent),
        meta: { provider: "redditads", accountId, date, currency: acct.currency, timeZone: acct.timeZone },
      });
    }
    items.sort((a, b) => String(a.meta?.date).localeCompare(String(b.meta?.date)));
    // Metrics stabilize over hours and late conversions arrive in the daily refresh: the next read starts at today again.
    return { items, cursor: { since: nowLocal.date }, usage: { reads: counter.calls } };
  },

  async metrics(ctx, input) {
    const accountId = input.externalAccountId;
    if (!accountId) throw fail({ class: "setup_required", message: "no Reddit ad account id on the account" });
    const token = await tokenFor(ctx, input.accountId);
    const counter = { calls: 0 };
    const acct = await getAccount(ctx, token, accountId, counter);
    if (!validTz(acct.timeZone)) throw fail({ class: "setup_required", message: `ad account time zone not usable: ${String(acct.timeZone)}` });
    const exponent = currencyExponent(acct.currency);
    const start = hourStamp(acct.timeZone, new Date(ctx.now().getTime() - DELIVERY_HISTORY_DAYS * 86_400_000));
    const rows = await reportRows(ctx, token, accountId, { breakdowns: ["CAMPAIGN_ID"], fields: ["CAMPAIGN_ID", ...FIELDS], starts_at: start, ends_at: hourStamp(acct.timeZone, ctx.now()), time_zone_id: acct.timeZone }, counter);
    const found = new Map<string, Record<string, number | null>>();
    for (const row of rows) {
      const id = String(row?.campaign_id ?? "");
      if (id) found.set(id, values(row, exponent));
    }
    const observedAt = ctx.now().toISOString();
    const items: MetricItem[] = [];
    for (const id of input.externalIds) {
      const v = found.get(id);
      for (const metric of ["spend_minor", "impressions", "clicks", "conversions", "engagements"]) items.push({ externalId: id, metric, value: v ? (v[metric] ?? null) : null, observedAt });
    }
    return { items };
  },

  async probe(ctx, input) {
    const token = await ctx.credential(input.accountId);
    if (!token) return { ok: false, detail: "missing_credential" };
    if (!input.externalAccountId) return { ok: false, detail: "no ad account id" };
    try {
      const a = await getAccount(ctx, token, input.externalAccountId, { calls: 0 });
      return { ok: true, detail: `ad account ${input.externalAccountId} readable (currency ${a.currency ?? "unknown"}, time zone ${a.timeZone ?? "unknown"})` };
    } catch (e) {
      const f = (e as { failure?: FailureInfo }).failure;
      return { ok: false, detail: f ? `${f.class}: ${f.message}` : String((e as Error).message) };
    }
  },
};
