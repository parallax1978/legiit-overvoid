/**
 * Pinterest API v5 ads reporting adapter. Reporting only: Overvoid reads results here and never launches, budgets
 * or pauses on Pinterest. Launch stays inactive until this platform's API access is approved and an enforceable total
 * cap is confirmed for it (owner rule), so the adapter declares no write operation and `execute` always refuses.
 *
 * Written against Pinterest's first-party documentation read 2026-12-19 (SOURCES). The API reference renders in the
 * browser; its content was read from Pinterest's published OpenAPI description (github.com/pinterest/api-description,
 * v5/openapi.yaml), and the guides (ads reporting, rate limits, getting started, metrics glossary) as served pages.
 *
 * Authentication: the account's OAuth access token with scope ads:read as a Bearer token. The token's user must own
 * the ad account or hold Admin, Analyst or Campaign Manager access to it. The external account id is the ad account id.
 *
 * Reads:
 * - read(): GET /v5/ad_accounts/{id}/analytics with granularity DAY, reporting_timezone PINTEREST_TIME_ZONE (UTC
 *   dates), from params.since (or the cursor) to today (UTC). Synchronous analytics reach back at most 90 days, so an
 *   older start is moved to the earliest allowed date.
 * - metrics(): lists the requested campaigns (every entity status), then GET /v5/ad_accounts/{id}/campaigns/analytics
 *   with granularity TOTAL from the earliest allowed date (90 days back) to today. That total is the campaign's
 *   lifetime total only when the campaign was created inside the window; for older campaigns, and for ids the
 *   account does not list, every metric is null (lifetime totals beyond 90 days would need the asynchronous report
 *   flow, which this adapter does not implement).
 * - probe(): GET /v5/ad_accounts/{id} only.
 *
 * Money: SPEND_IN_MICRO_DOLLAR is "the spend in the micro currency (millionth of a currency unit) of the advertiser"
 * (for a GBP account, GBP microunits); spend_minor = micros / 10^(6 - exponent), rounded half up, with the exponent
 * of the ad account currency (Get ad account `currency`, ISO 4217).
 *
 * Metric names: impressions (IMPRESSION_1: first-order ad impressions), clicks (OUTBOUND_CLICK_1: first-order
 * outbound clicks, "actions that lead them to a destination off Pinterest"), conversions (TOTAL_CONVERSIONS: "the
 * total number of conversions for the requested reporting period"), engagements (TOTAL_ENGAGEMENT: the glossary's
 * Engagements, "saves, Pin clicks, outbound clicks, carousel card swipes, secondary creative (collections) clicks"),
 * spend_minor (SPEND_IN_MICRO_DOLLAR). "If a column has no value, it may not be returned": a missing column is null.
 */
import type { FailureInfo } from "../../core/recovery";
import { failureOf, missingCredential, okResponse, request, type HttpResult } from "../http";
import type { DiscoveryItem, MetricItem, OperationSpec, ProviderAdapter, ProviderContext, ReadResult, Restriction } from "../types";

const READ_AT = "2026-12-19";
export const SOURCES = {
  openapi: "https://github.com/pinterest/api-description/blob/main/v5/openapi.yaml",
  adAccountAnalytics: "https://developers.pinterest.com/docs/api/v5/ad_account-analytics",
  campaignAnalytics: "https://developers.pinterest.com/docs/api/v5/campaigns-analytics",
  campaignsList: "https://developers.pinterest.com/docs/api/v5/campaigns-list",
  adAccountGet: "https://developers.pinterest.com/docs/api/v5/ad_accounts-get",
  adsReporting: "https://developers.pinterest.com/docs/analytics-and-reports/ads-reporting/",
  metricsGlossary: "https://developers.pinterest.com/docs/analytics-and-reports/metrics-glossary/",
  rateLimits: "https://developers.pinterest.com/docs/reference/rate-limits/",
  gettingStarted: "https://developers.pinterest.com/docs/getting-started/",
  bulkEditor: "https://help.pinterest.com/en/business/article/use-the-bulk-editor",
} as const;
const src = (url: string) => ({ url, readAt: READ_AT });

export const OP_REPORTING = "pinterestads.reporting.read";
const HOST = "pinterestads";
const API = "/v5";
/** Synchronous analytics: "up to 90 days before the current date in UTC time, with a maximum time range of 90 days". */
export const MAX_LOOKBACK_DAYS = 90;
/** campaign_ids: maxItems 250 (campaigns list and campaign analytics). */
export const MAX_CAMPAIGN_IDS = 250;
/** page_size maximum 250 (campaigns list). */
const MAX_PAGE_SIZE = 250;
const COLUMNS = ["SPEND_IN_MICRO_DOLLAR", "IMPRESSION_1", "OUTBOUND_CLICK_1", "TOTAL_CONVERSIONS", "TOTAL_ENGAGEMENT"] as const;
const ALL_STATUSES = ["ACTIVE", "PAUSED", "ARCHIVED", "DRAFT", "DELETED_DRAFT"] as const;

const R_READ: Restriction = {
  summary:
    "Reading the authorized ad account's own analytics through the Pinterest API v5 is allowed for an app with Trial or Standard access and a token with the ads:read scope whose user owns the ad account or holds Admin, Analyst or Campaign Manager access. Launch, budget and pause are not used: they stay inactive until API access is approved and an enforceable total cap is confirmed (owner rule).",
  automated: "allowed_with_conditions",
  conditions: [
    "A Pinterest developer app approved by Pinterest (Trial access is requested with a form and reviewed; Standard access is a further upgrade).",
    "An OAuth access token with scope ads:read for a user with access to the ad account (Owner, Admin, Analyst or Campaign Manager).",
    "Rate limit category ads_analytics: Trial 1,000 requests per day per app; Standard 300 requests per minute per user per app. ads_read (account and campaign reads): Trial 1,000 per day; Standard 1,000 per minute.",
    "Synchronous analytics reach back at most 90 days (UTC) with a range of at most 90 days.",
  ],
  sources: [src(SOURCES.openapi), src(SOURCES.adsReporting), src(SOURCES.rateLimits), src(SOURCES.gettingStarted)],
  alternative:
    "No launch, budget or pause through the API. Proposals are prepared for a person to set up in Pinterest Ads Manager. Ads Manager has a bulk editor whose CSV template is downloaded from Ads Manager, but its column layout is not published, so no bulk file is produced.",
};

export const PINTERESTADS_OPERATIONS: OperationSpec[] = [
  {
    id: OP_REPORTING,
    provider: "pinterestads",
    channel: "pinterest_ads",
    title: "Reporting: daily ad account spend and results; campaign totals within the 90-day window",
    spendEffect: "none",
    actionKinds: [],
    verification: "none",
    isRead: true,
    readKind: "metrics",
    restriction: R_READ,
    endpoint: { method: "GET", url: "https://api.pinterest.com/v5/ad_accounts/{ad_account_id}/analytics", docs: SOURCES.adAccountAnalytics },
    limits: {
      perDay: 1_000,
      note: "ads_analytics category: Trial access 1,000 requests per day per app (perDay); Standard access 300 requests per minute per user per app. Universal limits: Trial 1,000 per day; Standard 100 per second per user per app. Responses carry x-ratelimit-limit, x-ratelimit-remaining and x-ratelimit-reset.",
      source: src(SOURCES.rateLimits),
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

/** Micro-units of a currency to minor units, rounded half up; null when unknown. */
export function microsToMinor(v: unknown, exponent: number | null): number | null {
  if (exponent === null || exponent > 6) return null;
  const n = typeof v === "number" ? v : typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : NaN;
  if (!Number.isFinite(n)) return null;
  return Math.round(n / 10 ** (6 - exponent));
}

const toNum = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : null);
export const isYmd = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
export const addDays = (ymd: string, n: number): string => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const utcDate = (d: Date) => d.toISOString().slice(0, 10);

// ---------------------------------------------------------------------------------------------------------------
// Failures

/** Pinterest errors are {code, message}; 403 means the user lacks the needed access to the resource. */
function refine(status: number, body: any): Partial<FailureInfo> | null {
  const message = String(body?.message ?? "").slice(0, 200);
  if (status === 401) return { class: "auth_expired", message: `Pinterest rejected the access token: ${message}` };
  if (status === 403 && !/quota|limit|plan|upgrade/i.test(message)) return { class: "setup_required", message: `No access to this ad account (Owner, Admin, Analyst or Campaign Manager and ads:read needed): ${message}` };
  return null;
}
const failure = (ctx: ProviderContext, r: HttpResult): FailureInfo => failureOf(ctx, r, { resetIsEpoch: false, refine });
const fail = (f: FailureInfo) => Object.assign(new Error(`pinterestads read failed: ${f.class}: ${f.message}`), { failure: f });

// ---------------------------------------------------------------------------------------------------------------
// Calls

interface Account {
  currency: string | null;
  timeZone: string | null;
}

async function getJson(ctx: ProviderContext, token: string, path: string, counter: { calls: number }, query?: Record<string, string | number | Array<string | number>>): Promise<any> {
  counter.calls++;
  const r = await request(ctx, { hostKey: HOST, path, token, query });
  const ok = okResponse(r);
  if (!ok) throw fail(failure(ctx, r));
  return ok.body;
}

async function getAccount(ctx: ProviderContext, token: string, accountId: string, counter: { calls: number }): Promise<Account> {
  const b = await getJson(ctx, token, `${API}/ad_accounts/${encodeURIComponent(accountId)}`, counter);
  return { currency: typeof b?.currency === "string" ? b.currency : null, timeZone: typeof b?.time_zone === "string" ? b.time_zone : null };
}

/** Repeated query parameters (OpenAPI form style, explode true: the default for campaign_ids and entity_statuses). */
const repeated = (name: string, list: readonly string[]) => list.map((v) => `${name}=${encodeURIComponent(v)}`).join("&");

function values(row: any, exponent: number | null): Record<string, number | null> {
  return {
    spend_minor: microsToMinor(row?.SPEND_IN_MICRO_DOLLAR, exponent),
    impressions: toNum(row?.IMPRESSION_1),
    // unconfirmed: the column-to-definition mapping (OUTBOUND_CLICK_1 = Outbound clicks, TOTAL_ENGAGEMENT = Engagements)
    // is by name; Pinterest's metric definitions endpoint needs a token.
    clicks: toNum(row?.OUTBOUND_CLICK_1),
    conversions: toNum(row?.TOTAL_CONVERSIONS),
    engagements: toNum(row?.TOTAL_ENGAGEMENT),
  };
}

async function tokenFor(ctx: ProviderContext, accountId: string | null): Promise<string> {
  const token = accountId ? await ctx.credential(accountId) : null;
  if (!token) throw fail(missingCredential(accountId));
  return token;
}

function sinceDate(v: unknown): string | null {
  if (isYmd(v)) return v;
  if (typeof v === "string" && !Number.isNaN(Date.parse(v))) return utcDate(new Date(v));
  return null;
}

export const pinterestadsAdapter: ProviderAdapter = {
  id: "pinterestads",
  hostKeys: [HOST],
  operations: PINTERESTADS_OPERATIONS,

  async execute() {
    return { outcome: "failed", failure: { class: "policy_denial", message: "reporting only" } };
  },

  async reconcile() {
    return { state: "not_found", evidence: { reason: "reporting only; nothing is ever sent" } };
  },

  async read(ctx, input): Promise<ReadResult> {
    if (input.operation !== OP_REPORTING) throw new Error(`pinterestads: unknown read operation ${input.operation}`);
    const accountId = input.externalAccountId;
    if (!accountId) throw fail({ class: "setup_required", message: "no Pinterest ad account id on the account" });
    const token = await tokenFor(ctx, input.accountId);
    const cursor = input.cursor as { since?: string };
    const rawSince = input.params.since ?? cursor.since;
    if (rawSince === undefined || rawSince === null) throw fail({ class: "setup_required", message: "no start date (params.since) and no cursor" });
    const requested = sinceDate(rawSince);
    if (!requested) throw fail({ class: "content_defect", message: `since is not a date: ${String(rawSince)}` });
    const counter = { calls: 0 };
    const acct = await getAccount(ctx, token, accountId, counter);
    const today = utcDate(ctx.now());
    const earliest = addDays(today, -MAX_LOOKBACK_DAYS);
    const since = requested < earliest ? earliest : requested;
    if (since > today) return { items: [], cursor: { since: requested }, usage: { reads: counter.calls } };
    const exponent = currencyExponent(acct.currency);
    const rows = await getJson(ctx, token, `${API}/ad_accounts/${encodeURIComponent(accountId)}/analytics`, counter, {
      start_date: since,
      end_date: today,
      columns: [...COLUMNS],
      granularity: "DAY",
      reporting_timezone: "PINTEREST_TIME_ZONE",
    });
    const observedAt = ctx.now().toISOString();
    const items: DiscoveryItem[] = [];
    for (const row of Array.isArray(rows) ? rows : []) {
      const date = String(row?.DATE ?? "").slice(0, 10);
      if (!isYmd(date)) continue;
      items.push({
        externalId: `pinterestads:${accountId}:${date}`,
        observedAt,
        url: "",
        text: `Pinterest ad account ${accountId} ${date}`,
        kind: "account_day",
        metrics: values(row, exponent),
        meta: { provider: "pinterestads", accountId, date, currency: acct.currency, timeZone: "UTC", ...(requested < earliest ? { truncatedFrom: requested } : {}) },
      });
    }
    items.sort((a, b) => String(a.meta?.date).localeCompare(String(b.meta?.date)));
    // The current UTC day is still filling in: the next read starts from it again.
    return { items, cursor: { since: today }, usage: { reads: counter.calls } };
  },

  async metrics(ctx, input) {
    const accountId = input.externalAccountId;
    if (!accountId) throw fail({ class: "setup_required", message: "no Pinterest ad account id on the account" });
    const token = await tokenFor(ctx, input.accountId);
    const counter = { calls: 0 };
    const acct = await getAccount(ctx, token, accountId, counter);
    const exponent = currencyExponent(acct.currency);
    const today = utcDate(ctx.now());
    const earliest = addDays(today, -MAX_LOOKBACK_DAYS);
    const windowStartSec = Date.parse(`${earliest}T00:00:00Z`) / 1000;
    const ids = [...new Set(input.externalIds)].filter((id) => /^\d+$/.test(id));
    const inWindow: string[] = [];
    for (let i = 0; i < ids.length; i += MAX_CAMPAIGN_IDS) {
      const batch = ids.slice(i, i + MAX_CAMPAIGN_IDS);
      let bookmark: string | null = null;
      do {
        const qs: string = `${repeated("campaign_ids", batch)}&${repeated("entity_statuses", ALL_STATUSES)}&page_size=${MAX_PAGE_SIZE}${bookmark ? `&bookmark=${encodeURIComponent(bookmark)}` : ""}`;
        const page: any = await getJson(ctx, token, `${API}/ad_accounts/${encodeURIComponent(accountId)}/campaigns?${qs}`, counter);
        for (const c of (page?.items ?? []) as any[]) {
          const id = String(c?.id ?? "");
          if (batch.includes(id) && typeof c?.created_time === "number" && c.created_time >= windowStartSec) inWindow.push(id);
        }
        bookmark = typeof page?.bookmark === "string" && page.bookmark ? page.bookmark : null;
      } while (bookmark);
    }
    const found = new Map<string, Record<string, number | null>>();
    for (let i = 0; i < inWindow.length; i += MAX_CAMPAIGN_IDS) {
      const batch = inWindow.slice(i, i + MAX_CAMPAIGN_IDS);
      const qs = `start_date=${earliest}&end_date=${today}&${repeated("campaign_ids", batch)}&columns=${COLUMNS.join(",")}&granularity=TOTAL&reporting_timezone=PINTEREST_TIME_ZONE`;
      const rows = await getJson(ctx, token, `${API}/ad_accounts/${encodeURIComponent(accountId)}/campaigns/analytics?${qs}`, counter);
      for (const row of Array.isArray(rows) ? rows : []) {
        const id = String(row?.CAMPAIGN_ID ?? "");
        if (batch.includes(id)) found.set(id, values(row, exponent));
      }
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
      return { ok: true, detail: `ad account ${input.externalAccountId} readable (currency ${a.currency ?? "unknown"})` };
    } catch (e) {
      const f = (e as { failure?: FailureInfo }).failure;
      return { ok: false, detail: f ? `${f.class}: ${f.message}` : String((e as Error).message) };
    }
  },
};
