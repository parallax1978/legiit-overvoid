/**
 * Bing Webmaster Tools API emulator (JSON protocol), built from the documented request and response shapes on
 * learn.microsoft.com (read 2026-12-19; see src/providers/bing/adapter.ts SOURCES). It implements only what the
 * documentation states:
 * - GET /webmaster/api.svc/json/GetQueryStats?siteUrl=&apikey= and GetPageStats (same QueryStats shape; for pages the
 *   page URL is in `Query`), answered as `{"d":[{"__type":"QueryStats:#Microsoft.Bing.Webmaster.Api",
 *   "AvgClickPosition","AvgImpressionPosition","Clicks","Date":"/Date(ms-0700)/","Impressions","Query"}]}`.
 * - GET /webmaster/api.svc/json/GetUserSites?apikey= -> `{"d":[{"__type":"Site:#...","AuthenticationCode",
 *   "DnsVerificationCode","IsVerified","Url"}]}`.
 * - Errors: HTTP 400 with `{"ErrorCode":n,"Message":"Name"}` (ApiErrorCode): 3 InvalidApiKey for an unknown key,
 *   4 ThrottleUser when throttled, 8 InvalidParameter for a missing siteUrl.
 * unconfirmed: the error for a site that is not among the key user's sites is not documented; the emulator answers
 * 14 NotAuthorized.
 */
import { json, type EmulatedRequest, type EmulatedResponse } from "./router";

export interface BingStatRecord {
  site: string;
  kind: "query" | "page";
  key: string; // the query, or the page URL for page statistics
  date: string; // ISO date-time
  clicks: number;
  impressions: number;
  avgClickPosition: number;
  avgImpressionPosition: number;
}

export interface BingEmulator {
  host: string;
  handle: (req: EmulatedRequest) => EmulatedResponse;
  /** apikey -> site URL -> verified */
  keys: Map<string, Map<string, boolean>>;
  stats: BingStatRecord[];
  addSite(apikey: string, site: string, verified?: boolean): void;
  seed(r: BingStatRecord): void;
  /** Answer every call with ThrottleUser. */
  throttled: boolean;
}

const fault = (code: number, name: string): EmulatedResponse => json(400, { ErrorCode: code, Message: name });
/** WCF JSON date as the documentation shows it, with a -0700 offset suffix. */
const wcfDate = (iso: string) => `/Date(${Date.parse(iso)}-0700)/`;

export function createBingEmulator(opts: { now: () => Date; host?: string }): BingEmulator {
  const host = opts.host ?? "bing.emulator.local";
  const keys = new Map<string, Map<string, boolean>>();
  const stats: BingStatRecord[] = [];
  const emu: BingEmulator = {
    host, keys, stats, throttled: false,
    addSite(apikey, site, verified = true) {
      const m = keys.get(apikey) ?? new Map<string, boolean>();
      m.set(site, verified);
      keys.set(apikey, m);
    },
    seed: (r) => void stats.push(r),
    handle: (req) => handle(req),
  };

  function handle(req: EmulatedRequest): EmulatedResponse {
    const m = /^\/webmaster\/api\.svc\/json\/([A-Za-z]+)$/.exec(req.url.pathname);
    if (!m || req.method !== "GET") return json(404, { error: `emulator: no route for ${req.method} ${req.url.pathname}` });
    const sites = keys.get(req.url.searchParams.get("apikey") ?? "");
    if (!sites) return fault(3, "InvalidApiKey");
    if (emu.throttled) return fault(4, "ThrottleUser");
    const method = m[1]!;
    if (method === "GetUserSites") {
      return json(200, { d: [...sites.entries()].map(([Url, IsVerified]) => ({ __type: "Site:#Microsoft.Bing.Webmaster.Api", AuthenticationCode: "0123456789ABCDEF0123456789ABCDEF", DnsVerificationCode: `0123456789abcdef0123456789abcdef.${new URL(Url).hostname}`, IsVerified, Url })) });
    }
    if (method === "GetQueryStats" || method === "GetPageStats") {
      const site = req.url.searchParams.get("siteUrl");
      if (!site) return fault(8, "InvalidParameter");
      if (sites.get(site) !== true) return fault(14, "NotAuthorized");
      const kind = method === "GetQueryStats" ? "query" : "page";
      return json(200, {
        d: stats.filter((s) => s.site === site && s.kind === kind).map((s) => ({
          __type: "QueryStats:#Microsoft.Bing.Webmaster.Api",
          AvgClickPosition: s.avgClickPosition,
          AvgImpressionPosition: s.avgImpressionPosition,
          Clicks: s.clicks,
          Date: wcfDate(s.date),
          Impressions: s.impressions,
          Query: s.key,
        })),
      });
    }
    return json(404, { error: `emulator: method ${method} is not modelled` });
  }

  return emu;
}
