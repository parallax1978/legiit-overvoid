/**
 * LinkedIn Marketing API (Advertising API) reporting adapter. Reporting only: Overvoid reads results here and never
 * launches, budgets or pauses on LinkedIn. Launch stays inactive until this platform's API access is approved and an
 * enforceable total cap is confirmed for it (owner rule), so the adapter declares no write operation and `execute`
 * always refuses.
 *
 * Written against LinkedIn's documentation on learn.microsoft.com read 2026-12-19 (SOURCES), Marketing API version
 * 202611 (the latest listed).
 *
 * Authentication: the member's OAuth access token (permissions r_ads_reporting for analytics and r_ads for the ad
 * account's currency) as a Bearer token, with the headers Linkedin-Version: 202611 and X-Restli-Protocol-Version:
 * 2.0.0. The member needs a role on the ad account (VIEWER is enough to read). The external account id is the
 * sponsored ad account id (digits).
 *
 * Reads (the adAnalytics Analytics finder; no pagination; at most 15,000 elements per response):
 * - read(): pivot ACCOUNT, timeGranularity DAILY, accounts facet, dateRange from params.since (or the cursor) to
 *   today. Dates are UTC.
 * - metrics(): pivot CAMPAIGN, timeGranularity ALL, accounts facet, dateRange starting at the first month inside the
 *   documented ten-year retention for performance data and open-ended (end defaults to today): lifetime totals for
 *   every campaign of the account; requested ids the response does not include come back null.
 * - probe(): GET /rest/adAccounts/{id} only.
 *
 * Money: costInLocalCurrency is a BigDecimal string in the account's currency ("Cost in the account's local
 * currency", e.g. "19.91833"); spend_minor = amount x 10^exponent rounded half up, with the exponent of the ad
 * account currency (GET adAccounts `currency`).
 *
 * Metric names: impressions (impressions), clicks (landingPageClicks: "clicks which take the user to the creative
 * landing page"), conversions (externalWebsiteConversions), engagements (totalEngagements: "The count of all user
 * interactions with the ad unit"), spend_minor (costInLocalCurrency).
 */
import type { FailureInfo } from "../../core/recovery";
import { failureOf, missingCredential, okResponse, request, type HttpResult } from "../http";
import type { DiscoveryItem, MetricItem, OperationSpec, ProviderAdapter, ProviderContext, ReadResult, Restriction } from "../types";

const READ_AT = "2026-12-19";
export const SOURCES = {
  reporting: "https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads-reporting/ads-reporting?view=li-lms-2026-11",
  schema: "https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads-reporting/ads-reporting-schema?view=li-lms-2026-11",
  accounts: "https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/account-structure/create-and-manage-accounts?view=li-lms-2026-11",
  campaigns: "https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/account-structure/create-and-manage-campaigns?view=li-lms-2026-11",
  errors: "https://learn.microsoft.com/en-us/linkedin/shared/api-guide/concepts/error-handling",
  rateLimits: "https://learn.microsoft.com/en-us/linkedin/shared/api-guide/concepts/rate-limits",
  access: "https://learn.microsoft.com/en-us/linkedin/marketing/increasing-access",
  versioning: "https://learn.microsoft.com/en-us/linkedin/marketing/versioning",
} as const;
const src = (url: string) => ({ url, readAt: READ_AT });

export const OP_REPORTING = "linkedinads.reporting.read";
const HOST = "linkedinads";
export const LINKEDIN_VERSION = "202611";
/** "Requests for performance data ... are retained for ten (10) years." */
const RETENTION_YEARS = 10;
/** TOO_MANY_REQUESTS: "More than 45 million metric values were requested in a 5-minute window." */
const DATA_THROTTLE_WINDOW_SECONDS = 300;
const FIELDS = ["dateRange", "pivotValues", "impressions", "landingPageClicks", "costInLocalCurrency", "externalWebsiteConversions", "totalEngagements"] as const;

const R_READ: Restriction = {
  summary:
    "Reading the authorized ad account's own analytics through the adAnalytics endpoint is allowed for a developer app approved for the Advertising API, with a member token holding r_ads_reporting (and r_ads to read the account's currency) and a role on the ad account. Launch, budget and pause are not used: they stay inactive until API access is approved and an enforceable total cap is confirmed (owner rule).",
  automated: "allowed_with_conditions",
  conditions: [
    "A LinkedIn developer app approved for the Advertising API (Development tier: read-only access for unlimited ad accounts the member administers; Standard tier is a separate application and only matters for editing).",
    "A member access token with r_ads_reporting and r_ads, for a member with a role on the ad account (VIEWER reads).",
    "Requests send Linkedin-Version (YYYYMM) and X-Restli-Protocol-Version: 2.0.0; versions are sunset about a year after release (426 when deprecated).",
    "Daily application and member call limits are set per app and shown in the Developer Portal; they reset at midnight UTC. adAnalytics also throttles above 45 million metric values per 5 minutes.",
  ],
  sources: [src(SOURCES.reporting), src(SOURCES.access), src(SOURCES.rateLimits), src(SOURCES.accounts)],
  alternative:
    "No launch, budget or pause through the API. Proposals are prepared for a person to set up in LinkedIn Campaign Manager; the Marketing API documentation describes no bulk upload file format, so no bulk file is produced.",
};

export const LINKEDINADS_OPERATIONS: OperationSpec[] = [
  {
    id: OP_REPORTING,
    provider: "linkedinads",
    channel: "linkedin_ads",
    title: "Reporting: daily ad account spend and results; lifetime totals per campaign",
    spendEffect: "none",
    actionKinds: [],
    verification: "none",
    isRead: true,
    readKind: "metrics",
    restriction: R_READ,
    endpoint: { method: "GET", url: "https://api.linkedin.com/rest/adAnalytics?q=analytics", docs: SOURCES.reporting },
    limits: {
      note: "Daily per-application and per-member call limits are not published; each app's limits appear in the Developer Portal (Analytics tab) and reset at midnight UTC. adAnalytics: at most 45 million metric values per 5-minute window, at most 20 fields per request, at most 15,000 elements per response, no pagination.",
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
  const minor = whole + (Number(frac[exponent]) >= 5 ? 1 : 0);
  return m[1] === "-" ? -minor : minor;
}

const toNum = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : null);
export const isYmd = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
const utcDate = (d: Date) => d.toISOString().slice(0, 10);
/** Rest.li Date object for a YYYY-MM-DD date. */
const restliDate = (ymd: string) => `(year:${Number(ymd.slice(0, 4))},month:${Number(ymd.slice(5, 7))},day:${Number(ymd.slice(8, 10))})`;
const ymdOf = (d: any): string | null => {
  const y = Number(d?.year);
  const m = Number(d?.month);
  const day = Number(d?.day);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(day)) return null;
  const s = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return isYmd(s) ? s : null;
};
/** First day of the month RETENTION_YEARS back, plus one month, so the start stays inside the retention period. */
export function retentionStart(now: Date): string {
  const y = now.getUTCFullYear() - RETENTION_YEARS;
  const m = now.getUTCMonth() + 1; // the month after this month, ten years back
  const d = new Date(Date.UTC(y, m, 1));
  return utcDate(d);
}
const secondsToUtcMidnight = (now: Date) => Math.ceil((Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1) - now.getTime()) / 1000);

// ---------------------------------------------------------------------------------------------------------------
// Failures

function refine(status: number, body: any): Partial<FailureInfo> | null {
  const message = String(body?.message ?? "").slice(0, 200);
  if (status === 401) return { class: "auth_expired", message: `LinkedIn rejected the access token: ${message}` };
  if (status === 403) return { class: "setup_required", message: `No access to this ad account's data (r_ads_reporting and an ad account role needed): ${message}` };
  if (status === 426) return { class: "hard_refusal", message: `Linkedin-Version ${LINKEDIN_VERSION} is deprecated; the adapter needs a newer version: ${message}` };
  if (status === 414) return { class: "content_defect", message: `Request URL too long: ${message}` };
  return null;
}

function failure(ctx: ProviderContext, r: HttpResult): FailureInfo {
  const f = failureOf(ctx, r, { refine });
  if (r.kind === "response" && f.class === "rate_limited" && (f.retryAfterSeconds === undefined || f.retryAfterSeconds === null)) {
    // Daily call limits answer "Resource level throttle limit ..." and reset at midnight UTC; the adAnalytics data
    // throttle (TOO_MANY_REQUESTS) is counted over a 5-minute window.
    const message = String(r.body?.message ?? "");
    f.retryAfterSeconds = /resource level throttle/i.test(message) ? secondsToUtcMidnight(ctx.now()) : DATA_THROTTLE_WINDOW_SECONDS;
  }
  return f;
}
const fail = (f: FailureInfo) => Object.assign(new Error(`linkedinads read failed: ${f.class}: ${f.message}`), { failure: f });

// ---------------------------------------------------------------------------------------------------------------
// Calls

const HEADERS = { "Linkedin-Version": LINKEDIN_VERSION, "X-Restli-Protocol-Version": "2.0.0" };

async function getJson(ctx: ProviderContext, token: string, path: string, counter: { calls: number }): Promise<any> {
  counter.calls++;
  const r = await request(ctx, { hostKey: HOST, path, token, headers: HEADERS });
  const ok = okResponse(r);
  if (!ok) throw fail(failure(ctx, r));
  return ok.body;
}

async function accountCurrency(ctx: ProviderContext, token: string, accountId: string, counter: { calls: number }): Promise<string | null> {
  const b = await getJson(ctx, token, `/rest/adAccounts/${encodeURIComponent(accountId)}`, counter);
  return typeof b?.currency === "string" ? b.currency : null;
}

/** The Analytics finder URL. Rest.li 2.0 syntax is written as is; URNs inside List() are percent-encoded. */
function analyticsPath(accountId: string, pivot: "ACCOUNT" | "CAMPAIGN", granularity: "DAILY" | "ALL", start: string, end: string | null): string {
  const range = `(start:${restliDate(start)}${end ? `,end:${restliDate(end)}` : ""})`;
  return `/rest/adAnalytics?q=analytics&pivot=${pivot}&timeGranularity=${granularity}&dateRange=${range}&accounts=List(${encodeURIComponent(`urn:li:sponsoredAccount:${accountId}`)})&fields=${FIELDS.join(",")}`;
}

function values(e: any, exponent: number | null): Record<string, number | null> {
  return {
    spend_minor: decimalToMinor(e?.costInLocalCurrency, exponent),
    impressions: toNum(e?.impressions),
    clicks: toNum(e?.landingPageClicks),
    conversions: toNum(e?.externalWebsiteConversions),
    engagements: toNum(e?.totalEngagements),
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

export const linkedinadsAdapter: ProviderAdapter = {
  id: "linkedinads",
  hostKeys: [HOST],
  operations: LINKEDINADS_OPERATIONS,

  async execute() {
    return { outcome: "failed", failure: { class: "policy_denial", message: "reporting only" } };
  },

  async reconcile() {
    return { state: "not_found", evidence: { reason: "reporting only; nothing is ever sent" } };
  },

  async read(ctx, input): Promise<ReadResult> {
    if (input.operation !== OP_REPORTING) throw new Error(`linkedinads: unknown read operation ${input.operation}`);
    const accountId = input.externalAccountId;
    if (!accountId || !/^\d+$/.test(accountId)) throw fail({ class: "setup_required", message: "no LinkedIn ad account id (digits) on the account" });
    const token = await tokenFor(ctx, input.accountId);
    const cursor = input.cursor as { since?: string };
    const rawSince = input.params.since ?? cursor.since;
    if (rawSince === undefined || rawSince === null) throw fail({ class: "setup_required", message: "no start date (params.since) and no cursor" });
    const since = sinceDate(rawSince);
    if (!since) throw fail({ class: "content_defect", message: `since is not a date: ${String(rawSince)}` });
    const today = utcDate(ctx.now());
    const counter = { calls: 0 };
    const currency = await accountCurrency(ctx, token, accountId, counter);
    if (since > today) return { items: [], cursor: { since }, usage: { reads: counter.calls } };
    const exponent = currencyExponent(currency);
    const body = await getJson(ctx, token, analyticsPath(accountId, "ACCOUNT", "DAILY", since, today), counter);
    const observedAt = ctx.now().toISOString();
    const items: DiscoveryItem[] = [];
    for (const e of (body?.elements ?? []) as any[]) {
      const date = ymdOf(e?.dateRange?.start);
      if (!date) continue;
      items.push({
        externalId: `linkedinads:${accountId}:${date}`,
        observedAt,
        url: "",
        text: `LinkedIn ad account ${accountId} ${date}`,
        kind: "account_day",
        metrics: values(e, exponent),
        meta: { provider: "linkedinads", accountId, date, currency, timeZone: "UTC" },
      });
    }
    items.sort((a, b) => String(a.meta?.date).localeCompare(String(b.meta?.date)));
    // Metrics are near real-time but today is not over: the next read starts from today again.
    return { items, cursor: { since: today }, usage: { reads: counter.calls } };
  },

  async metrics(ctx, input) {
    const accountId = input.externalAccountId;
    if (!accountId || !/^\d+$/.test(accountId)) throw fail({ class: "setup_required", message: "no LinkedIn ad account id (digits) on the account" });
    const token = await tokenFor(ctx, input.accountId);
    const counter = { calls: 0 };
    const exponent = currencyExponent(await accountCurrency(ctx, token, accountId, counter));
    const body = await getJson(ctx, token, analyticsPath(accountId, "CAMPAIGN", "ALL", retentionStart(ctx.now()), null), counter);
    const found = new Map<string, Record<string, number | null>>();
    for (const e of (body?.elements ?? []) as any[]) {
      const urn = String((e?.pivotValues ?? [])[0] ?? "");
      const m = /^urn:li:sponsoredCampaign:(\d+)$/.exec(urn);
      if (m) found.set(m[1]!, values(e, exponent));
    }
    const observedAt = ctx.now().toISOString();
    const items: MetricItem[] = [];
    for (const raw of input.externalIds) {
      const id = /^urn:li:sponsoredCampaign:(\d+)$/.exec(raw)?.[1] ?? raw;
      const v = found.get(id);
      for (const metric of ["spend_minor", "impressions", "clicks", "conversions", "engagements"]) items.push({ externalId: raw, metric, value: v ? (v[metric] ?? null) : null, observedAt });
    }
    return { items };
  },

  async probe(ctx, input) {
    const token = await ctx.credential(input.accountId);
    if (!token) return { ok: false, detail: "missing_credential" };
    if (!input.externalAccountId) return { ok: false, detail: "no ad account id" };
    try {
      const currency = await accountCurrency(ctx, token, input.externalAccountId, { calls: 0 });
      return { ok: true, detail: `ad account ${input.externalAccountId} readable (currency ${currency ?? "unknown"})` };
    } catch (e) {
      const f = (e as { failure?: FailureInfo }).failure;
      return { ok: false, detail: f ? `${f.class}: ${f.message}` : String((e as Error).message) };
    }
  },
};
