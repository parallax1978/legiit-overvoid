/**
 * TikTok API for Business (Marketing API v1.3) reporting adapter. Reporting only: Overvoid reads results here and
 * never launches, budgets or pauses on TikTok. Launch stays inactive until this platform's API access is approved and
 * an enforceable total cap is confirmed for it (owner rule), so the adapter declares no write operation and
 * `execute` always refuses.
 *
 * Written against TikTok's first-party documentation read 2026-12-19 (SOURCES). The documentation portal renders in
 * the browser; its pages were read as text from the portal's own content service and cross-checked against the
 * OpenAPI file in TikTok's SDK repository (github.com/tiktok/tiktok-business-api-sdk).
 *
 * Authentication: the account's long-term access token from the advertiser authorization flow, sent in the
 * `Access-Token` header (not `Authorization: Bearer`). The external account id is the advertiser id.
 *
 * Reads:
 * - read(): one row per day for the advertiser (BASIC report, data_level AUCTION_ADVERTISER, dimensions
 *   ["advertiser_id","stat_time_day"]), from params.since (or the cursor) to today in the advertiser's time zone,
 *   in windows of at most 30 days (the documented maximum when dimensions contain stat_time_day).
 * - metrics(): lifetime totals per campaign (query_lifetime = true, data_level AUCTION_CAMPAIGN, dimensions
 *   ["campaign_id"]), filtered by campaign_ids (at most 100 per request) and campaign_status STATUS_ALL so deleted
 *   campaigns are included.
 * - probe(): GET /advertiser/info/ only.
 *
 * Money: report metrics are strings "based on the currency set by the advertiser's account"; the currency comes
 * from /advertiser/info/ (ISO 4217). spend_minor = spend in currency units x 10^exponent, rounded half up to the
 * nearest minor unit. A cost value of "-" (documented for some groupings) is unknown, never zero.
 *
 * Metric names: impressions (impressions), clicks (clicks: "Clicks (destination)"), conversions (conversion: the
 * optimization event), spend_minor (spend). engagements is not emitted (null): TikTok's `engagements` metric is
 * "Clicks (all)", not an engagement total.
 */
import type { FailureInfo } from "../../core/recovery";
import { failureOf, missingCredential, okResponse, request, type HttpResult } from "../http";
import type { DiscoveryItem, MetricItem, OperationSpec, ProviderAdapter, ProviderContext, ReadResult, Restriction } from "../types";

const READ_AT = "2026-12-19";
export const SOURCES = {
  syncReport: "https://business-api.tiktok.com/portal/docs?id=1740302848100353",
  basicReports: "https://business-api.tiktok.com/portal/docs?id=1738864915188737",
  dimensions: "https://business-api.tiktok.com/portal/docs?id=1751443956638721",
  metrics: "https://business-api.tiktok.com/portal/docs?id=1751443967255553",
  returnCodes: "https://business-api.tiktok.com/portal/docs?id=1737172488964097",
  rateLimits: "https://business-api.tiktok.com/portal/docs?id=1740029171730433",
  advertiserInfo: "https://business-api.tiktok.com/portal/docs?id=1739593083610113",
  authentication: "https://business-api.tiktok.com/portal/docs?id=1739965624038402",
  apiReference: "https://business-api.tiktok.com/portal/docs?id=1735713875563521",
  registerDeveloper: "https://business-api.tiktok.com/portal/docs?id=1738855176671234",
  createApp: "https://business-api.tiktok.com/portal/docs?id=1738855242728450",
  budget: "https://business-api.tiktok.com/portal/docs?id=1739381246298114",
  createAdGroup: "https://business-api.tiktok.com/portal/docs?id=1738857874837506",
  sdkSpec: "https://github.com/tiktok/tiktok-business-api-sdk/blob/main/yml_files/report_integrated_get.yml",
} as const;
const src = (url: string) => ({ url, readAt: READ_AT });

export const OP_REPORTING = "tiktokads.reporting.read";
const HOST = "tiktokads";
const API = "/open_api/v1.3";
/** "When dimensions contains stat_time_day, the query time range cannot exceed 30 days" (sync report reference). */
export const MAX_DAILY_RANGE_DAYS = 30;
/** campaign_ids filter: "you can pass in up to 100 IDs at a time" (sync report reference). */
export const MAX_FILTER_IDS = 100;
/** page_size value range 1-1,000 (sync report reference). */
export const MAX_PAGE_SIZE = 1_000;
/** "For QPM limit, you need to wait 5 minutes before you can make API requests again" (rate limits). */
const QPM_SUSPENSION_SECONDS = 300;
const REPORT_METRICS = ["spend", "impressions", "clicks", "conversion"] as const;

const R_READ: Restriction = {
  summary:
    "Reading the authorized advertiser's own spend and performance through /report/integrated/get/ is allowed for an approved developer app with the Reporting permission scope. Launch, budget and pause are not used: they stay inactive until API access is approved and an enforceable total cap is confirmed (owner rule).",
  automated: "allowed_with_conditions",
  conditions: [
    "A TikTok for Business developer account (company email and website; reviewed), and a developer app approved by TikTok (review 2-3 business days) with the scope of permission 'Reporting > Consolidated Report' and 'Ad Account Management > Ad Account Information > Read Ad Account Information'.",
    "A long-term access token obtained through the advertiser authorization flow for the advertiser account.",
    "Developer-app rate limits apply (Basic level by default: 10 QPS, 600 QPM, 864,000 QPD); code 40100 means throttled.",
    "The sync report returns data for at most 20,000 ads; larger accounts must filter by campaign_ids in batches of up to 100.",
  ],
  sources: [src(SOURCES.syncReport), src(SOURCES.apiReference), src(SOURCES.createApp), src(SOURCES.rateLimits)],
  alternative:
    "No launch, budget or pause through the API. Proposals are prepared for a person to set up in TikTok Ads Manager; TikTok documents no bulk upload file format in the Marketing API documentation, so no bulk file is produced.",
};

export const TIKTOKADS_OPERATIONS: OperationSpec[] = [
  {
    id: OP_REPORTING,
    provider: "tiktokads",
    channel: "tiktok_ads",
    title: "Reporting: daily advertiser spend and results; lifetime totals per campaign",
    spendEffect: "none",
    actionKinds: [],
    verification: "none",
    isRead: true,
    readKind: "metrics",
    restriction: R_READ,
    endpoint: { method: "GET", url: "https://business-api.tiktok.com/open_api/v1.3/report/integrated/get/", docs: SOURCES.syncReport },
    limits: {
      note: "Developer-app level (Basic, default): 10 QPS, 600 QPM, 864,000 QPD; higher levels on application. stat_time_day ranges at most 30 days per request; ranges without a time dimension at most 365 days; page_size 1-1,000; up to 20,000 ads per sync report; filters take up to 100 ids.",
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

/** A decimal amount in currency units (string or number) to integer minor units, rounded half up; null when unknown. */
export function decimalToMinor(v: unknown, exponent: number | null): number | null {
  if (exponent === null) return null;
  const s = typeof v === "number" ? (Number.isFinite(v) ? v.toFixed(12) : "") : typeof v === "string" ? v.trim() : "";
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(s);
  if (!m) return null;
  const frac = (m[3] ?? "").padEnd(exponent + 1, "0");
  const whole = Number(`${m[2]}${frac.slice(0, exponent)}`);
  const roundUp = Number(frac[exponent]) >= 5 ? 1 : 0;
  const minor = whole + roundUp;
  return m[1] === "-" ? -minor : minor;
}

const toNum = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim())) return Number(v);
  return null;
};
export const isYmd = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
export const addDays = (ymd: string, n: number): string => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** YYYY-MM-DD of `d` in an IANA time zone. */
export function dateIn(tz: string, d: Date): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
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

/** TikTok return codes "take precedence over HTTP status codes" (return codes appendix). */
export function codeFailure(code: number, message: string): FailureInfo {
  const msg = `TikTok return code ${code}: ${String(message ?? "").slice(0, 200)}`;
  if ([40100, 40016, 40133].includes(code)) return { class: "rate_limited", message: msg, retryAfterSeconds: QPM_SUSPENSION_SECONDS };
  if ([40102, 40103, 40104, 40105, 40106].includes(code)) return { class: "auth_expired", message: msg };
  if ([40001, 40125].includes(code)) return { class: "setup_required", message: `${msg} (the app or user lacks the permission for this advertiser)` };
  if ([40000, 40002, 40011].includes(code)) return { class: "content_defect", message: msg };
  if ([40007, 40300].includes(code)) return { class: "not_found", message: msg };
  if (code >= 50000 && code < 60000) return { class: "transient", message: msg };
  if (code === 60001) return { class: "transient", message: msg };
  return { class: "hard_refusal", message: msg };
}

const fail = (f: FailureInfo) => Object.assign(new Error(`tiktokads read failed: ${f.class}: ${f.message}`), { failure: f });

/** A 2xx with code 0 is success; a 2xx with another code fails by that code; anything else fails by HTTP status. */
function okData(ctx: ProviderContext, r: HttpResult): any {
  const ok = okResponse(r);
  if (!ok) throw fail(failureOf(ctx, r));
  const code = ok.body?.code;
  if (code === 0) return ok.body?.data ?? {};
  if (typeof code === "number") throw fail(codeFailure(code, String(ok.body?.message ?? "")));
  throw fail({ class: "transient", message: "TikTok answered without a return code" });
}

// ---------------------------------------------------------------------------------------------------------------
// Calls

interface AdvertiserInfo {
  currency: string | null;
  timezone: string | null;
  name: string | null;
}

async function advertiserInfo(ctx: ProviderContext, token: string, advertiserId: string, counter: { calls: number }): Promise<AdvertiserInfo> {
  counter.calls++;
  const r = await request(ctx, {
    hostKey: HOST,
    path: `${API}/advertiser/info/`,
    headers: { "Access-Token": token },
    query: { advertiser_ids: JSON.stringify([advertiserId]), fields: JSON.stringify(["advertiser_id", "currency", "timezone", "name"]) },
  });
  const data = okData(ctx, r);
  const row = ((data?.list ?? []) as any[]).find((x) => String(x?.advertiser_id) === advertiserId) ?? null;
  if (!row) throw fail({ class: "not_found", message: `advertiser ${advertiserId} not returned by /advertiser/info/` });
  return { currency: typeof row.currency === "string" ? row.currency : null, timezone: typeof row.timezone === "string" ? row.timezone : null, name: typeof row.name === "string" ? row.name : null };
}

/** All pages of one sync report. */
async function reportRows(ctx: ProviderContext, token: string, query: Record<string, string | number | boolean>, counter: { calls: number }): Promise<any[]> {
  const rows: any[] = [];
  for (let page = 1; ; page++) {
    counter.calls++;
    const r = await request(ctx, { hostKey: HOST, path: `${API}/report/integrated/get/`, headers: { "Access-Token": token }, query: { ...query, page, page_size: MAX_PAGE_SIZE } });
    const data = okData(ctx, r);
    rows.push(...((data?.list ?? []) as any[]));
    const totalPage = Number(data?.page_info?.total_page ?? 1);
    if (!Number.isFinite(totalPage) || page >= totalPage) return rows;
  }
}

function metricValues(m: any, exponent: number | null): Record<string, number | null> {
  return {
    spend_minor: decimalToMinor(m?.spend, exponent),
    impressions: toNum(m?.impressions),
    clicks: toNum(m?.clicks),
    conversions: toNum(m?.conversion),
    engagements: null,
  };
}

async function tokenFor(ctx: ProviderContext, accountId: string | null): Promise<string> {
  const token = accountId ? await ctx.credential(accountId) : null;
  if (!token) throw fail(missingCredential(accountId));
  return token;
}

/** `since` as a date in the account's time zone: YYYY-MM-DD as given, an ISO timestamp converted. */
function sinceDate(v: unknown, tz: string): string | null {
  if (isYmd(v)) return v;
  if (typeof v === "string" && !Number.isNaN(Date.parse(v))) return dateIn(tz, new Date(v));
  return null;
}

export const tiktokadsAdapter: ProviderAdapter = {
  id: "tiktokads",
  hostKeys: [HOST],
  operations: TIKTOKADS_OPERATIONS,

  async execute() {
    return { outcome: "failed", failure: { class: "policy_denial", message: "reporting only" } };
  },

  async reconcile() {
    return { state: "not_found", evidence: { reason: "reporting only; nothing is ever sent" } };
  },

  async read(ctx, input): Promise<ReadResult> {
    if (input.operation !== OP_REPORTING) throw new Error(`tiktokads: unknown read operation ${input.operation}`);
    const advertiserId = input.externalAccountId;
    if (!advertiserId) throw fail({ class: "setup_required", message: "no TikTok advertiser id on the account" });
    const token = await tokenFor(ctx, input.accountId);
    const cursor = input.cursor as { since?: string };
    const rawSince = input.params.since ?? cursor.since;
    if (rawSince === undefined || rawSince === null) throw fail({ class: "setup_required", message: "no start date (params.since) and no cursor" });
    const counter = { calls: 0 };
    const info = await advertiserInfo(ctx, token, advertiserId, counter);
    if (!validTz(info.timezone)) throw fail({ class: "setup_required", message: `advertiser time zone not usable: ${String(info.timezone)}` });
    const since = sinceDate(rawSince, info.timezone);
    if (!since) throw fail({ class: "content_defect", message: `since is not a date: ${String(rawSince)}` });
    const today = dateIn(info.timezone, ctx.now());
    if (since > today) return { items: [], cursor: { since }, usage: { reads: counter.calls } };
    const exponent = currencyExponent(info.currency);
    const observedAt = ctx.now().toISOString();
    const items: DiscoveryItem[] = [];
    for (let start = since; start <= today; start = addDays(start, MAX_DAILY_RANGE_DAYS)) {
      const end = addDays(start, MAX_DAILY_RANGE_DAYS - 1) < today ? addDays(start, MAX_DAILY_RANGE_DAYS - 1) : today;
      const rows = await reportRows(
        ctx,
        token,
        {
          advertiser_id: advertiserId,
          service_type: "AUCTION",
          report_type: "BASIC",
          data_level: "AUCTION_ADVERTISER",
          dimensions: JSON.stringify(["advertiser_id", "stat_time_day"]),
          metrics: JSON.stringify(REPORT_METRICS),
          start_date: start,
          end_date: end,
          query_lifetime: false,
        },
        counter,
      );
      for (const row of rows) {
        const date = String(row?.dimensions?.stat_time_day ?? "").slice(0, 10);
        if (!isYmd(date)) continue;
        items.push({
          externalId: `tiktokads:${advertiserId}:${date}`,
          observedAt,
          url: "",
          text: `TikTok advertiser ${advertiserId} ${date}`,
          kind: "account_day",
          metrics: metricValues(row?.metrics, exponent),
          meta: { provider: "tiktokads", accountId: advertiserId, date, currency: info.currency, timeZone: info.timezone },
        });
      }
    }
    items.sort((a, b) => String(a.meta?.date).localeCompare(String(b.meta?.date)));
    // The latest day may still be filling in: the next read starts from it again.
    return { items, cursor: { since: today }, usage: { reads: counter.calls } };
  },

  async metrics(ctx, input) {
    const advertiserId = input.externalAccountId;
    if (!advertiserId) throw fail({ class: "setup_required", message: "no TikTok advertiser id on the account" });
    const token = await tokenFor(ctx, input.accountId);
    const counter = { calls: 0 };
    const info = await advertiserInfo(ctx, token, advertiserId, counter);
    const exponent = currencyExponent(info.currency);
    const ids = [...new Set(input.externalIds)];
    const found = new Map<string, Record<string, number | null>>();
    for (let i = 0; i < ids.length; i += MAX_FILTER_IDS) {
      const batch = ids.slice(i, i + MAX_FILTER_IDS);
      const rows = await reportRows(
        ctx,
        token,
        {
          advertiser_id: advertiserId,
          service_type: "AUCTION",
          report_type: "BASIC",
          data_level: "AUCTION_CAMPAIGN",
          dimensions: JSON.stringify(["campaign_id"]),
          metrics: JSON.stringify(REPORT_METRICS),
          query_lifetime: true,
          filtering: JSON.stringify([
            { field_name: "campaign_ids", filter_type: "IN", filter_value: JSON.stringify(batch) },
            { field_name: "campaign_status", filter_type: "IN", filter_value: JSON.stringify(["STATUS_ALL"]) },
          ]),
        },
        counter,
      );
      for (const row of rows) {
        const id = String(row?.dimensions?.campaign_id ?? "");
        if (batch.includes(id)) found.set(id, metricValues(row?.metrics, exponent));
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
    if (!input.externalAccountId) return { ok: false, detail: "no advertiser id" };
    try {
      const info = await advertiserInfo(ctx, token, input.externalAccountId, { calls: 0 });
      return { ok: true, detail: `advertiser ${input.externalAccountId} readable (currency ${info.currency ?? "unknown"}, time zone ${info.timezone ?? "unknown"})` };
    } catch (e) {
      const f = (e as { failure?: FailureInfo }).failure;
      return { ok: false, detail: f ? `${f.class}: ${f.message}` : String((e as Error).message) };
    }
  },
};
