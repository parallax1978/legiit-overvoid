/**
 * LinkedIn Marketing API (version 202611) reporting emulator, built from the documentation read 2026-12-19 (see
 * src/providers/linkedinads/adapter.ts SOURCES). It implements only what the documentation states:
 * - GET /rest/adAccounts/{id} returning {id, name, currency, status, test, type, ...}.
 * - GET /rest/adAnalytics?q=analytics with pivot (ACCOUNT or CAMPAIGN here), timeGranularity (DAILY, ALL),
 *   dateRange=(start:(year,month,day),end:(...)) in UTC, inclusive, end optional (defaults to today), the accounts or
 *   campaigns facet as List(urn,...), fields (at most 20; default impressions and clicks). Response {elements,
 *   paging}; no pagination; empty elements when there is no activity or no read access. costInLocalCurrency is a
 *   decimal string.
 * - Linkedin-Version and X-Restli-Protocol-Version: 2.0.0 headers; 426 for a deprecated version.
 * - Errors {message, serviceErrorCode, status} (the adAnalytics table adds code names): 400 MISSING_FIELD,
 *   INVALID_VALUE_FOR_FIELD, START_DATE_AFTER_END_DATE, DATE_TOO_EARLY (before the ten-year retention), 401
 *   EMPTY_ACCESS_TOKEN, 403 USER_NOT_AUTHORIZED, 404, 429 TOO_MANY_REQUESTS (no reset header is documented).
 * serviceErrorCode values are placeholders equal to the status: the documentation gives no table of them.
 */
import { bearer, json, type EmulatedRequest, type EmulatedResponse } from "./router";

export interface LinkedinCampaignDay {
  accountId: string;
  campaignId: string;
  date: string; // YYYY-MM-DD (UTC)
  cost: string; // decimal string in the account currency
  impressions: number;
  landingPageClicks: number;
  conversions: number;
  engagements: number;
}

export interface LinkedinAdAccount {
  id: string;
  name: string;
  currency: string;
}

export interface LinkedinadsEmulator {
  host: string;
  handle: (req: EmulatedRequest) => EmulatedResponse;
  accounts: Map<string, LinkedinAdAccount>;
  days: LinkedinCampaignDay[];
  /** token -> ad account ids the member has a role on */
  tokens: Map<string, Set<string>>;
  /** Versions answered with 426 (deprecated). */
  deprecatedVersions: Set<string>;
  /** adAnalytics requests allowed before TOO_MANY_REQUESTS (stands in for the 45M metric values / 5 min limit). */
  analyticsBudget: number;
  addAccount(a: LinkedinAdAccount): void;
  authorize(token: string, accountId: string): void;
  seed(d: LinkedinCampaignDay): void;
}

const isYmd = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
const DATE = /\(year:(\d+),month:(\d+),day:(\d+)\)/;
const ymd = (m: RegExpExecArray) => `${m[1]!.padStart(4, "0")}-${m[2]!.padStart(2, "0")}-${m[3]!.padStart(2, "0")}`;
const dateObj = (s: string) => ({ year: Number(s.slice(0, 4)), month: Number(s.slice(5, 7)), day: Number(s.slice(8, 10)) });
/** Exact decimal addition of non-negative decimal strings. */
function addDecimal(a: string, b: string): string {
  const [ai = "0", af = ""] = a.split(".");
  const [bi = "0", bf = ""] = b.split(".");
  const n = Math.max(af.length, bf.length);
  const sum = BigInt(ai + af.padEnd(n, "0")) + BigInt(bi + bf.padEnd(n, "0"));
  if (n === 0) return `${sum}.0`;
  const s = sum.toString().padStart(n + 1, "0");
  return `${s.slice(0, -n)}.${s.slice(-n)}`;
}

export function createLinkedinadsEmulator(opts: { now: () => Date; host?: string }): LinkedinadsEmulator {
  const host = opts.host ?? "linkedinads.emulator.local";
  const accounts = new Map<string, LinkedinAdAccount>();
  const days: LinkedinCampaignDay[] = [];
  const tokens = new Map<string, Set<string>>();
  let used = 0;

  const emu: LinkedinadsEmulator = {
    host, accounts, days, tokens, deprecatedVersions: new Set(), analyticsBudget: Number.POSITIVE_INFINITY,
    addAccount: (a) => void accounts.set(a.id, a),
    authorize(token, accountId) {
      const s = tokens.get(token) ?? new Set<string>();
      s.add(accountId);
      tokens.set(token, s);
    },
    seed: (d) => void days.push(d),
    handle: (req) => handle(req),
  };

  const err = (status: number, message: string, code?: string) => json(status, { message, serviceErrorCode: status, status, ...(code ? { code } : {}) });

  function handle(req: EmulatedRequest): EmulatedResponse {
    const path = req.url.pathname;
    const acct = /^\/rest\/adAccounts\/(\d+)$/.exec(path);
    if (req.method !== "GET" || (!acct && path !== "/rest/adAnalytics")) return err(404, "Not Found");
    const version = req.headers.get("linkedin-version");
    if (!version || !/^\d{6}$/.test(version)) return err(400, "A valid Linkedin-Version header is required", "MISSING_FIELD");
    if (emu.deprecatedVersions.has(version)) return err(426, `Requested version ${version} is not active`);
    const token = bearer(req);
    if (!token) return err(401, "Empty oauth2_access_token", "EMPTY_ACCESS_TOKEN");
    const allowed = tokens.get(token);
    if (!allowed) return err(401, "Invalid access token", "EMPTY_ACCESS_TOKEN");
    if (acct) {
      const a = accounts.get(acct[1]!);
      if (!a) return err(404, "Not Found");
      if (!allowed.has(a.id)) return err(403, "Not enough permissions to access: adAccounts", "USER_NOT_AUTHORIZED");
      return json(200, { id: Number(a.id), name: a.name, currency: a.currency, status: "ACTIVE", test: false, type: "BUSINESS", servingStatuses: ["RUNNABLE"] });
    }
    if (req.headers.get("x-restli-protocol-version") !== "2.0.0") return err(400, "X-Restli-Protocol-Version 2.0.0 is required", "MISSING_FIELD");
    return analytics(req.url.searchParams, allowed);
  }

  function analytics(q: URLSearchParams, allowed: Set<string>): EmulatedResponse {
    if (q.get("q") !== "analytics") return err(400, "q=analytics is required", "MISSING_FIELD");
    const pivot = q.get("pivot");
    if (!pivot) return err(400, "pivot is required", "MISSING_FIELD");
    if (pivot !== "ACCOUNT" && pivot !== "CAMPAIGN") return err(400, `Invalid value for pivot: ${pivot}`, "INVALID_VALUE_FOR_FIELD");
    const gran = q.get("timeGranularity");
    if (gran !== "DAILY" && gran !== "ALL") return err(400, `Invalid value for timeGranularity: ${String(gran)}`, "INVALID_VALUE_FOR_FIELD");
    const range = q.get("dateRange") ?? "";
    const startM = /start:(\(year:\d+,month:\d+,day:\d+\))/.exec(range);
    if (!startM) return err(400, "dateRange.start is required", "MISSING_FIELD");
    const start = ymd(DATE.exec(startM[1]!)!);
    const endM = /end:(\(year:\d+,month:\d+,day:\d+\))/.exec(range);
    const today = opts.now().toISOString().slice(0, 10);
    const end = endM ? ymd(DATE.exec(endM[1]!)!) : today;
    if (!isYmd(start) || !isYmd(end)) return err(400, "Invalid dateRange", "INVALID_VALUE_FOR_FIELD");
    if (start > end) return err(400, "dateRange.start must not be after dateRange.end", "START_DATE_AFTER_END_DATE");
    const n = opts.now();
    const earliest = new Date(Date.UTC(n.getUTCFullYear() - 10, n.getUTCMonth(), n.getUTCDate())).toISOString().slice(0, 10);
    if (start < earliest) return err(400, "The date value is before the allowed minimum", "DATE_TOO_EARLY");
    const fieldsRaw = q.get("fields");
    const fields = fieldsRaw ? fieldsRaw.split(",") : ["impressions", "clicks"];
    if (fields.length > 20) return err(400, "At most 20 fields can be requested", "INVALID_VALUE_FOR_FIELD");
    const facet = /^List\((.*)\)$/.exec(q.get("accounts") ?? "");
    if (!facet) return err(400, "A facet (accounts or campaigns) is required", "MISSING_FIELD");
    const accountIds = facet[1]!.split(",").map((u) => /^urn:li:sponsoredAccount:(\d+)$/.exec(u)?.[1] ?? null);
    if (accountIds.some((x) => x === null)) return err(400, "Invalid value for accounts", "INVALID_VALUE_FOR_FIELD");
    if (++used > emu.analyticsBudget) return err(429, "Too many requests", "TOO_MANY_REQUESTS");
    // No read access gives an empty response.
    const readable = new Set(accountIds.filter((id): id is string => id !== null && allowed.has(id)));
    const rows = days.filter((d) => readable.has(d.accountId) && d.date >= start && d.date <= end);
    const groups = new Map<string, { pivot: string; start: string; end: string; d: { cost: string; impressions: number; landingPageClicks: number; conversions: number; engagements: number } }>();
    for (const r of rows) {
      const pv = pivot === "ACCOUNT" ? `urn:li:sponsoredAccount:${r.accountId}` : `urn:li:sponsoredCampaign:${r.campaignId}`;
      const k = `${pv}|${gran === "DAILY" ? r.date : ""}`;
      const g = groups.get(k) ?? { pivot: pv, start: gran === "DAILY" ? r.date : start, end: gran === "DAILY" ? r.date : end, d: { cost: "0.0", impressions: 0, landingPageClicks: 0, conversions: 0, engagements: 0 } };
      g.d.cost = addDecimal(g.d.cost, r.cost);
      g.d.impressions += r.impressions;
      g.d.landingPageClicks += r.landingPageClicks;
      g.d.conversions += r.conversions;
      g.d.engagements += r.engagements;
      groups.set(k, g);
    }
    const elements = [...groups.values()].map((g) => {
      const e: Record<string, unknown> = {};
      for (const f of fields) {
        if (f === "dateRange") e.dateRange = { start: dateObj(g.start), end: dateObj(g.end) };
        else if (f === "pivotValues") e.pivotValues = [g.pivot];
        else if (f === "impressions") e.impressions = g.d.impressions;
        else if (f === "landingPageClicks") e.landingPageClicks = g.d.landingPageClicks;
        else if (f === "clicks") e.clicks = g.d.landingPageClicks;
        else if (f === "costInLocalCurrency") e.costInLocalCurrency = g.d.cost;
        else if (f === "externalWebsiteConversions") e.externalWebsiteConversions = g.d.conversions;
        else if (f === "totalEngagements") e.totalEngagements = g.d.engagements;
      }
      return e;
    });
    return json(200, { elements, paging: { count: 10, links: [], start: 0 } });
  }

  return emu;
}
