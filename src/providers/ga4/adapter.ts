/**
 * Google Analytics 4 Data API adapter (v1beta). Read only. Written against the first-party documentation on
 * developers.google.com and support.google.com, read 2026-12-19; every fact used here is cited in SOURCES.
 *
 * Authentication: the account's OAuth 2.0 access token with scope analytics.readonly (analytics also works). The
 * property is the account's external id (the numeric GA4 property id; "properties/123" is accepted too).
 *
 * What the read does (ga4.sessions.read, readKind "visits"):
 * - runReport by date with hostName + landingPagePlusQueryString (the landing URL; the latter "does not include the
 *   hostname"), newVsReturning, and the metrics sessions and engagedSessions.
 * - GA4 reports aggregates, so each row is expanded into one item per session with a deterministic id
 *   `ga4:<property>:<date>:<sha256 of the row's dimensions>:<index>`. Re-reading a day therefore adds only the
 *   sessions that arrived since the last reading.
 * - engagedSessions is "the number of sessions that lasted longer than 10 seconds, or had a key event, or had 2 or
 *   more screen views" (API schema; the Help Center states the same definition). The first engagedSessions sessions of
 *   a row carry engagedBySource: true and the rest false; GA4 does not say which sessions of a row were engaged, and
 *   the per-row count is all the visit ledger needs.
 * - Freshness: "Data processing can take 24-48 hours. During that time, data in your reports may change", and "some
 *   data can arrive late, potentially up to 7 days delayed" (Data freshness). Every read therefore re-reads the
 *   trailing 7 days; days older than that are complete and are not read again (cursor lastCompleteDate).
 */
import type { FailureInfo } from "../../core/recovery";
import { failureOf, missingCredential, okResponse, request, sha256Hex, type HttpResult } from "../http";
import type { DiscoveryItem, OperationSpec, ProviderAdapter, ProviderContext, ReadResult, Restriction } from "../types";

const READ_AT = "2026-12-19";
const REF = "https://developers.google.com/analytics/devguides/reporting/data/v1";
export const SOURCES = {
  runReport: `${REF}/rest/v1beta/properties/runReport`,
  response: `${REF}/rest/v1beta/RunReportResponse`,
  row: `${REF}/rest/v1beta/Row`,
  dimensionValue: `${REF}/rest/v1beta/DimensionValue`,
  responseMetaData: `${REF}/rest/v1beta/ResponseMetaData`,
  dateRange: `${REF}/rest/v1beta/DateRange`,
  getMetadata: `${REF}/rest/v1beta/properties/getMetadata`,
  dimensionMetadata: `${REF}/rest/v1beta/DimensionMetadata`,
  metricMetadata: `${REF}/rest/v1beta/MetricMetadata`,
  schema: `${REF}/api-schema`,
  quotas: `${REF}/quotas`,
  errors: `${REF}/errors`,
  engagedSession: "https://support.google.com/analytics/answer/12195621",
  freshness: "https://support.google.com/analytics/answer/11198161",
} as const;
const src = (url: string) => ({ url, readAt: READ_AT });

export const OP_SESSIONS = "ga4.sessions.read";
const HOST = "ga4";
/** "Some data can arrive late, potentially up to 7 days delayed" (Data freshness, prior-day processing timeline). */
export const LATE_DATA_DAYS = 7;
/** "The API returns a maximum of 250,000 rows per request, no matter how many you ask for" (runReport). */
const MAX_LIMIT = 250_000;
export const DIMENSIONS = ["date", "hostName", "landingPagePlusQueryString", "newVsReturning"] as const;
export const METRICS = ["sessions", "engagedSessions"] as const;
/** Placeholder values GA4 uses where a value is missing or rolled up; they carry no landing page. */
const NO_VALUE = new Set(["", "(not set)", "(other)"]);

const R_READ: Restriction = {
  summary: "Reading the connected property's own reports through the official Data API is allowed for a user with access to the property.",
  automated: "allowed",
  conditions: [
    "OAuth scope analytics.readonly (or analytics) granted by a user with access to the property.",
    "Stay within the property's token quotas (standard property: 200,000 tokens per day, 40,000 per hour, 14,000 per project per hour, 10 concurrent requests, 10 server errors per project per hour).",
  ],
  sources: [src(SOURCES.runReport), src(SOURCES.quotas)],
};

export const GA4_OPERATIONS: OperationSpec[] = [
  {
    id: OP_SESSIONS, provider: "ga4", channel: "analytics", title: "Sessions by landing URL, new or returning, and engagement (visit ledger)", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "visits",
    restriction: R_READ,
    endpoint: { method: "POST", url: "https://analyticsdata.googleapis.com/v1beta/properties/{propertyId}:runReport", docs: SOURCES.runReport },
    limits: {
      note: "Token quotas per property (standard / 360): 200,000 / 2,000,000 per day; 40,000 / 400,000 per hour; 14,000 / 140,000 per project per hour; 10 / 50 concurrent requests; 10 / 50 server errors per project per hour. Most requests cost 10 or fewer tokens. At most 250,000 rows per request (default limit 10,000), paged with offset.",
      source: src(SOURCES.quotas),
    },
    // Daily data: 12 hours for standard properties (Data freshness); it may still change for 24-48 hours and late data can arrive for up to 7 days.
    metricsDelayHours: { value: 12, source: src(SOURCES.freshness) },
  },
];

/** Data API errors: `{error:{code,message,status}}` (errors page). */
function refine(status: number, body: any): Partial<FailureInfo> | null {
  const st = String(body?.error?.status ?? "");
  const message = String(body?.error?.message ?? st).slice(0, 300);
  if (status === 401 || st === "UNAUTHENTICATED") return { class: "auth_expired", message: `Google rejected the access token (${status} ${st || "UNAUTHENTICATED"}).` };
  if (st === "PERMISSION_DENIED") return { class: "setup_required", message: `The connected Google user has no access to this GA4 property, or the Data API is not enabled for the project: ${message}` };
  if (status === 429 || st === "RESOURCE_EXHAUSTED") return { class: "rate_limited", message: `GA4 property or project quota exhausted: ${message}` };
  return null;
}

function readFailure(ctx: ProviderContext, r: HttpResult): Error {
  const f = failureOf(ctx, r, { refine });
  return Object.assign(new Error(`ga4 read failed: ${f.class}: ${f.message}`), { failure: f });
}
const fail = (f: FailureInfo) => Object.assign(new Error(`ga4 read failed: ${f.class}: ${f.message}`), { failure: f });

function dateIn(tz: string, d: Date): string {
  let fmt: Intl.DateTimeFormat;
  try {
    fmt = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
  } catch {
    fmt = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", year: "numeric", month: "2-digit", day: "2-digit" });
  }
  const p = Object.fromEntries(fmt.formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
const addDays = (ymd: string, n: number): string => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const isYmd = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
const propertyIdOf = (s: string) => s.replace(/^properties\//, "");

/** Landing URL from hostName and landingPagePlusQueryString; null when either is missing or rolled up. */
function landingUrl(host: string, pathAndQuery: string): string | null {
  if (NO_VALUE.has(host) || NO_VALUE.has(pathAndQuery)) return null;
  // unconfirmed: GA4 reports no scheme for the landing page; https is assumed.
  try {
    return new URL(`https://${host}${pathAndQuery.startsWith("/") ? "" : "/"}${pathAndQuery}`).toString();
  } catch {
    return null;
  }
}

const runReportPath = (property: string) => `/v1beta/properties/${encodeURIComponent(property)}:runReport`;

export const ga4Adapter: ProviderAdapter = {
  id: "ga4",
  hostKeys: [HOST],
  operations: GA4_OPERATIONS,

  async execute() {
    return { outcome: "failed", failure: { class: "policy_denial", message: "read-only" } };
  },

  async reconcile() {
    return { state: "unknown", evidence: {} };
  },

  async read(ctx, input): Promise<ReadResult> {
    if (input.operation !== OP_SESSIONS) throw new Error(`ga4: unknown read operation ${input.operation}`);
    if (!input.externalAccountId) throw fail({ class: "setup_required", message: "no GA4 property on the account" });
    const property = propertyIdOf(input.externalAccountId);
    const token = input.accountId ? await ctx.credential(input.accountId) : null;
    if (!token) throw fail(missingCredential(input.accountId));
    const cursor = input.cursor as { lastCompleteDate?: string };
    // Dates after lastCompleteDate may still change, so they are read again. Without a cursor the first reading covers
    // only the late-data window (or a start date the caller passes for a backfill).
    const startDate = isYmd(cursor.lastCompleteDate) ? addDays(cursor.lastCompleteDate, 1) : isYmd(input.params.startDate) ? input.params.startDate : `${LATE_DATA_DAYS}daysAgo`;

    const items: DiscoveryItem[] = [];
    let calls = 0;
    let timeZone: string | null = null;
    for (let offset = 0; ; ) {
      calls++;
      const r = await request(ctx, {
        hostKey: HOST,
        path: runReportPath(property),
        method: "POST",
        token,
        json: {
          dateRanges: [{ startDate, endDate: "today" }], // relative dates use the property's reporting time zone
          dimensions: DIMENSIONS.map((name) => ({ name })),
          metrics: METRICS.map((name) => ({ name })),
          limit: String(MAX_LIMIT),
          offset: String(offset),
          keepEmptyRows: false,
        },
      });
      const ok = okResponse(r);
      if (!ok) throw readFailure(ctx, r);
      const body = ok.body ?? {};
      timeZone ??= typeof body.metadata?.timeZone === "string" ? body.metadata.timeZone : null;
      const dimIndex = new Map<string, number>(((body.dimensionHeaders ?? []) as Array<{ name: string }>).map((h, i) => [h.name, i]));
      const metIndex = new Map<string, number>(((body.metricHeaders ?? []) as Array<{ name: string }>).map((h, i) => [h.name, i]));
      const rows = (body.rows ?? []) as Array<{ dimensionValues?: Array<{ value?: string }>; metricValues?: Array<{ value?: string }> }>;
      for (const row of rows) {
        const dim = (name: string) => String(row.dimensionValues?.[dimIndex.get(name) ?? -1]?.value ?? "");
        const met = (name: string) => {
          const v = Number(row.metricValues?.[metIndex.get(name) ?? -1]?.value);
          return Number.isFinite(v) && v >= 0 ? Math.floor(v) : null;
        };
        const raw = dim("date");
        if (!/^\d{8}$/.test(raw)) continue;
        const date = `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
        const sessions = met("sessions");
        if (!sessions) continue;
        const engaged = met("engagedSessions");
        const host = dim("hostName");
        const pathAndQuery = dim("landingPagePlusQueryString");
        const nvr = dim("newVsReturning");
        const landing = landingUrl(host, pathAndQuery);
        const rowHash = await sha256Hex(JSON.stringify([host, pathAndQuery, nvr]));
        for (let i = 0; i < sessions; i++) {
          const eventId = `ga4:${property}:${date}:${rowHash}:${i}`;
          const meta: Record<string, unknown> = { eventId, consent: "unknown", source: "ga4" };
          if (landing) meta.landingUrl = landing;
          // A session with no landing page ("(not set)") is still on the host GA4 reports: the visit ledger needs the
          // site to tell whether another source reports the same visits there.
          else if (!NO_VALUE.has(host)) meta.site = host;
          if (nvr === "new" || nvr === "returning") meta.analyticsFlag = nvr;
          // Unknown engaged count: no engagement evidence at all (never "not engaged").
          if (engaged !== null) meta.engagedBySource = i < engaged;
          items.push({ externalId: eventId, observedAt: `${date}T00:00:00.000Z`, url: landing ?? "", text: landing ?? "", kind: "session", author: null, meta });
        }
      }
      offset += rows.length;
      const total = Number(body.rowCount ?? 0);
      if (!rows.length || offset >= total) break;
    }

    // A GA4 date is a day in the property's reporting time zone, not a UTC day: the visit ledger needs that calendar to
    // tell which of these sessions another source, timed in UTC, may also have seen (src/measurement/visit-sources.ts).
    for (const it of items) {
      it.meta!.reportingDay = true;
      if (timeZone) it.meta!.reportingTimeZone = timeZone;
    }

    // Days older than the late-data window are complete; they are not read again.
    const today = dateIn(timeZone ?? "UTC", ctx.now());
    const completeThrough = addDays(today, -(LATE_DATA_DAYS + 1));
    const prior = isYmd(cursor.lastCompleteDate) ? cursor.lastCompleteDate : null;
    // What this read covered: every reporting day from its start date through today (so far), in the property's
    // reporting time zone. "NdaysAgo" is resolved the way the API resolves it, from today in that zone. Rows that
    // arrive later for these days (late data) are added by the next reading.
    const from = isYmd(startDate) ? startDate : addDays(today, -Number(/^(\d+)daysAgo$/.exec(startDate)?.[1] ?? 0));
    return { items, cursor: { lastCompleteDate: prior && prior > completeThrough ? prior : completeThrough }, usage: { reads: calls }, covered: { days: [from <= today ? from : today, today], calendar: timeZone } };
  },

  async probe(ctx, input) {
    // Read-only: getMetadata for the property, and every dimension and metric the read uses must exist there.
    const token = await ctx.credential(input.accountId);
    if (!token) return { ok: false, detail: "no credential for this account" };
    const property = propertyIdOf(input.externalAccountId);
    const r = await request(ctx, { hostKey: HOST, path: `/v1beta/properties/${encodeURIComponent(property)}/metadata`, token });
    const ok = okResponse(r);
    if (!ok) {
      const f = failureOf(ctx, r, { refine });
      return { ok: false, detail: `${f.class}: ${f.message}` };
    }
    const dims = new Set(((ok.body?.dimensions ?? []) as Array<{ apiName?: string }>).map((d) => d.apiName));
    const mets = new Set(((ok.body?.metrics ?? []) as Array<{ apiName?: string }>).map((m) => m.apiName));
    const missing = [...DIMENSIONS.filter((d) => !dims.has(d)), ...METRICS.filter((m) => !mets.has(m))];
    if (missing.length) return { ok: false, detail: `the property's metadata lacks ${missing.join(", ")}` };
    return { ok: true, detail: "getMetadata succeeded; every dimension and metric the read uses is available" };
  },
};
