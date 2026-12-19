/**
 * Bing Webmaster Tools API adapter (JSON protocol). Read only. Written against the first-party documentation on
 * learn.microsoft.com, read 2026-12-19; every fact used here is cited in SOURCES.
 *
 * Protocol: JSON GET `https://ssl.bing.com/webmaster/api.svc/json/METHOD_NAME?apikey=API_KEY&param=VALUE`. The legacy
 * SOAP and POX protocols were retired on 31 August 2026; this adapter uses only the JSON endpoints. The API key is
 * generated per user in Bing Webmaster Tools (Settings, API Access) and works for all of that user's verified sites;
 * it comes from the vault as the account's credential and is sent only as the documented `apikey` parameter.
 * Responses wrap the result in `d`; dates use the `/Date(ms±hhmm)/` form. On any exception the API answers HTTP 400
 * with `{"ErrorCode":n,"Message":"..."}` (ApiErrorCode enum), so failures are classified from ErrorCode.
 *
 * What the read does (bing.querystats.read): GetQueryStats (top queries) and GetPageStats (top pages; the page URL
 * comes in the `Query` field), mapped to DiscoveryItems with Search Console's metric names where Bing reports the same
 * thing (clicks, impressions, position) and null where it does not (ctr, prevClicks). "The data will be updated every
 * week" (both method pages); the cursor keeps the newest `Date` seen and later reads return only newer rows.
 */
import type { FailureInfo } from "../../core/recovery";
import { failureOf, missingCredential, okResponse, request, sha256Hex, type HttpResult } from "../http";
import type { DiscoveryItem, OperationSpec, ProviderAdapter, ProviderContext, ReadResult, Restriction } from "../types";

const READ_AT = "2026-12-19";
const API = "https://learn.microsoft.com/en-us/dotnet/api/microsoft.bing.webmaster.api.interfaces";
export const SOURCES = {
  overview: "https://learn.microsoft.com/en-us/bingwebmaster/",
  access: "https://learn.microsoft.com/en-us/bingwebmaster/getting-access",
  protocols: "https://learn.microsoft.com/en-us/bingwebmaster/api-protocols",
  gettingStarted: "https://learn.microsoft.com/en-us/bingwebmaster/getting-started",
  getQueryStats: `${API}.iwebmasterapi.getquerystats`,
  getPageStats: `${API}.iwebmasterapi.getpagestats`,
  getUserSites: `${API}.iwebmasterapi.getusersites`,
  queryStats: `${API}.querystats`,
  errorCodes: `${API}.apierrorcode`,
} as const;
const src = (url: string) => ({ url, readAt: READ_AT });

export const OP_QUERYSTATS = "bing.querystats.read";
const HOST = "bing";
const JSON_BASE = "/webmaster/api.svc/json";

const R_READ: Restriction = {
  summary: "Reading the user's own verified site statistics through the official Webmaster API is allowed with the user's API key (or OAuth 2.0).",
  automated: "allowed",
  conditions: [
    "The site is added and verified in Bing Webmaster Tools under the user whose API key is used.",
    "Do not give the API key to a third party; a compromised key is deleted and regenerated in Bing Webmaster Tools.",
    "Throttling is reported as ErrorCode ThrottleUser (4) or ThrottleHost (5); no numeric limit is published.",
  ],
  sources: [src(SOURCES.access), src(SOURCES.errorCodes)],
};

export const BING_OPERATIONS: OperationSpec[] = [
  {
    id: OP_QUERYSTATS, provider: "bing", channel: "analytics", title: "Bing search: top queries and top pages (clicks, impressions, position)", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "discovery",
    restriction: R_READ,
    endpoint: { method: "GET", url: "https://ssl.bing.com/webmaster/api.svc/json/GetQueryStats?siteUrl={siteUrl}&apikey={apikey}", docs: SOURCES.getQueryStats },
    limits: { note: "No numeric rate limit is published; throttling comes back as ErrorCode 4 (ThrottleUser) or 5 (ThrottleHost). One API key per user. The query and page statistics are updated every week.", source: src(SOURCES.errorCodes) },
    metricsDelayHours: { value: 168, source: src(SOURCES.getQueryStats) }, // "The data will be updated every week."
  },
];

/** QueryStats (GetQueryStats, GetPageStats): AvgClickPosition, AvgImpressionPosition, Clicks, Date, Impressions, Query. */
interface QueryStats { AvgClickPosition?: number; AvgImpressionPosition?: number; Clicks?: number; Date?: string; Impressions?: number; Query?: string }

/** ApiErrorCode names by value (ApiErrorCode enum page). */
const ERROR_NAMES: Record<number, string> = { 0: "None", 1: "InternalError", 2: "UnknownError", 3: "InvalidApiKey", 4: "ThrottleUser", 5: "ThrottleHost", 6: "UserBlocked", 7: "InvalidUrl", 8: "InvalidParameter", 9: "TooManySites", 10: "UserNotFound", 11: "NotFound", 12: "AlreadyExists", 13: "NotAllowed", 14: "NotAuthorized", 15: "UnexpectedState", 16: "Deprecated" };

function refine(_status: number, body: any): Partial<FailureInfo> | null {
  const code = Number(body?.ErrorCode);
  if (!Number.isInteger(code)) return null;
  const name = ERROR_NAMES[code] ?? `ErrorCode ${code}`;
  const m = `Bing Webmaster API: ${name}${body?.Message && body.Message !== name ? ` (${String(body.Message).slice(0, 200)})` : ""}`;
  switch (code) {
    case 3: return { class: "auth_expired", message: `${m}. Generate a new API key in Bing Webmaster Tools and save it on the connection.` };
    case 4:
    case 5: return { class: "rate_limited", message: m };
    case 1:
    case 2: return { class: "transient", message: m };
    case 6: return { class: "hard_refusal", message: m };
    // unconfirmed: the documentation does not say which code a site outside the user's verified sites returns; all of
    // these mean the key's user cannot read this site.
    case 7:
    case 10:
    case 13:
    case 14: return { class: "setup_required", message: `${m}. The site must be added and verified in Bing Webmaster Tools for the user who owns the API key.` };
    case 11: return { class: "not_found", message: m };
    case 16: return { class: "setup_required", message: `${m}. Bing reports this method is deprecated.` };
    case 8: return { class: "content_defect", message: m };
    default: return { class: "hard_refusal", message: m };
  }
}

function readFailure(ctx: ProviderContext, r: HttpResult): Error {
  const f = failureOf(ctx, r, { refine });
  return Object.assign(new Error(`bing read failed: ${f.class}: ${f.message}`), { failure: f });
}
const fail = (f: FailureInfo) => Object.assign(new Error(`bing read failed: ${f.class}: ${f.message}`), { failure: f });

/** `/Date(1316156400000-0700)/` -> epoch milliseconds (the number is UTC milliseconds; the offset is informational). */
export function parseBingDate(s: unknown): number | null {
  const m = /^\/Date\((-?\d+)([+-]\d{4})?\)\/$/.exec(String(s ?? ""));
  return m ? Number(m[1]) : null;
}

const num = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) ? x : null);

async function call(ctx: ProviderContext, method: string, apikey: string, query: Record<string, string> = {}): Promise<HttpResult> {
  return request(ctx, { hostKey: HOST, path: `${JSON_BASE}/${method}`, query: { ...query, apikey } });
}

export const bingAdapter: ProviderAdapter = {
  id: "bing",
  hostKeys: [HOST],
  operations: BING_OPERATIONS,

  async execute() {
    return { outcome: "failed", failure: { class: "policy_denial", message: "read-only" } };
  },

  async reconcile() {
    return { state: "unknown", evidence: {} };
  },

  async read(ctx, input): Promise<ReadResult> {
    if (input.operation !== OP_QUERYSTATS) throw new Error(`bing: unknown read operation ${input.operation}`);
    const site = input.externalAccountId;
    if (!site) throw fail({ class: "setup_required", message: "no Bing Webmaster site URL on the account" });
    const apikey = input.accountId ? await ctx.credential(input.accountId) : null;
    if (!apikey) throw fail(missingCredential(input.accountId));
    const cursor = input.cursor as { lastDate?: string };
    const since = cursor.lastDate ? Date.parse(cursor.lastDate) : NaN;

    const sets: Array<{ kind: "query" | "page"; rows: QueryStats[] }> = [];
    for (const [method, kind] of [["GetQueryStats", "query"], ["GetPageStats", "page"]] as const) {
      const r = await call(ctx, method, apikey, { siteUrl: site });
      const ok = okResponse(r);
      if (!ok) throw readFailure(ctx, r);
      if (ok.body && typeof ok.body === "object" && "ErrorCode" in ok.body) throw readFailure(ctx, { ...ok, status: 400 });
      sets.push({ kind, rows: Array.isArray(ok.body?.d) ? ok.body.d : [] });
    }

    const items: DiscoveryItem[] = [];
    let newest = Number.isFinite(since) ? since : -Infinity;
    for (const { kind, rows } of sets) {
      // The property's own click-through rate at each rounded impression position, across this batch and kind.
      const byPos = new Map<number, { clicks: number; impressions: number }>();
      for (const r of rows) {
        const pos = num(r.AvgImpressionPosition);
        const c = num(r.Clicks);
        const i = num(r.Impressions);
        if (pos === null || c === null || i === null) continue;
        const b = byPos.get(Math.round(pos)) ?? { clicks: 0, impressions: 0 };
        b.clicks += c;
        b.impressions += i;
        byPos.set(Math.round(pos), b);
      }
      for (const r of rows) {
        const at = parseBingDate(r.Date);
        const key = String(r.Query ?? "");
        if (at === null || !key) continue;
        if (Number.isFinite(since) && at <= since) continue; // already read
        newest = Math.max(newest, at);
        const pos = num(r.AvgImpressionPosition);
        const bucket = pos === null ? undefined : byPos.get(Math.round(pos));
        const observedAt = new Date(at).toISOString();
        items.push({
          externalId: `bing:${kind}:${observedAt.slice(0, 10)}:${(await sha256Hex(JSON.stringify([site, kind, key, at]))).slice(0, 40)}`,
          observedAt,
          url: kind === "page" ? key : site,
          text: key,
          kind,
          author: null,
          metrics: {
            clicks: num(r.Clicks),
            impressions: num(r.Impressions),
            ctr: null, // Bing does not report a click-through rate
            // unconfirmed: the reference gives no definitions; AvgImpressionPosition is taken as the counterpart of
            // Search Console's average position (an average over impressions). AvgClickPosition is kept in meta.
            position: pos,
            prevClicks: null, // Bing reports no previous-period comparison
          },
          meta: {
            ...(kind === "query" ? { query: key, page: null } : { query: null, page: key }),
            country: null, // Bing reports no country for these statistics
            avgClickPosition: num(r.AvgClickPosition),
            avgImpressionPosition: pos,
            expectedCtr: bucket && bucket.impressions > 0 ? bucket.clicks / bucket.impressions : null,
            statsDate: observedAt,
            site,
            source: "bing",
          },
        });
      }
    }
    const maxItems = Number(input.params.maxItems);
    const out = Number.isInteger(maxItems) && maxItems > 0 ? items.slice(0, maxItems) : items;
    return { items: out, cursor: Number.isFinite(newest) ? { lastDate: new Date(newest).toISOString() } : cursor, usage: { reads: 2 } };
  },

  async probe(ctx, input) {
    // Read-only: GetUserSites, and the account's site must be listed and verified.
    const apikey = await ctx.credential(input.accountId);
    if (!apikey) return { ok: false, detail: "no API key for this account" };
    const r = await call(ctx, "GetUserSites", apikey);
    const ok = okResponse(r);
    if (!ok || (ok.body && typeof ok.body === "object" && "ErrorCode" in ok.body)) {
      const f = failureOf(ctx, ok ? { ...ok, status: 400 } : r, { refine });
      return { ok: false, detail: `${f.class}: ${f.message}` };
    }
    const norm = (u: string) => u.trim().toLowerCase().replace(/\/+$/, "");
    const site = ((ok.body?.d ?? []) as Array<{ Url?: string; IsVerified?: boolean }>).find((s) => norm(String(s.Url ?? "")) === norm(input.externalAccountId));
    if (!site) return { ok: false, detail: "the site is not among the API key user's sites in Bing Webmaster Tools" };
    if (site.IsVerified !== true) return { ok: false, detail: "the site is added but not verified in Bing Webmaster Tools" };
    return { ok: true, detail: "GetUserSites lists the site as verified" };
  },
};
