/**
 * Google Search Console API emulator (Search Analytics and sites.get), built from the documented request and response
 * shapes on developers.google.com (read 2026-12-19; see src/providers/gsc/adapter.ts SOURCES). It implements only
 * what the documentation states:
 * - POST /webmasters/v3/sites/{siteUrl}/searchAnalytics/query with startDate and endDate (YYYY-MM-DD, inclusive,
 *   start <= end), dimensions (no repeats), type, dataState ("final" by default: only finalized days; "all" adds
 *   fresh days), aggregationType, rowLimit 1–25,000 (default 1,000) and startRow >= 0 (past the end: zero rows).
 * - Rows: keys in the requested dimension order, clicks, impressions, ctr (0–1) and position; sorted by clicks
 *   descending, or by date ascending when grouped by date; days without data are omitted.
 * - GET /webmasters/v3/sites/{siteUrl}: the Sites resource {siteUrl, permissionLevel}.
 * - Google API errors `{error:{code,message,errors:[{domain,reason,message}]}}`: 401 unauthorized for an unknown
 *   token, 403 insufficientPermissions for a property the user cannot see, 400 invalidParameter for bad input, 403
 *   quotaExceeded when the per-site queries-per-minute quota (1,200) is used up.
 * Modelled dimensions are page, query, country and date (the ones the adapter uses). Aggregated position is the
 * impression-weighted mean of the seeded positions (the documentation names it "average search position" without a
 * formula; this is the emulator's choice).
 */
import { bearer, json, type EmulatedRequest, type EmulatedResponse } from "./router";

export type GscPermission = "siteOwner" | "siteFullUser" | "siteRestrictedUser" | "siteUnverifiedUser";

export interface GscDailyRow {
  site: string;
  date: string; // YYYY-MM-DD (Pacific Time)
  page: string;
  query: string;
  country: string; // as the API returns it, e.g. "usa"
  clicks: number;
  impressions: number;
  position: number;
}

export interface GscEmulator {
  host: string;
  handle: (req: EmulatedRequest) => EmulatedResponse;
  rows: GscDailyRow[];
  /** token -> property -> permission level */
  tokens: Map<string, Map<string, GscPermission>>;
  grant(token: string, site: string, level?: GscPermission): void;
  seed(row: Omit<GscDailyRow, "position"> & { position?: number }): void;
  /** Latest day whose data is final; null means every seeded day is final. */
  finalThrough: string | null;
  /** Per-site queries per minute (documented 1,200). */
  perSiteQpm: number;
}

const googleError = (code: number, reason: string, message: string): EmulatedResponse => json(code, { error: { code, message, errors: [{ domain: "global", reason, message }] } });
const isYmd = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
const MODELLED = new Set(["page", "query", "country", "date"]);
const ALLOWED_DIMENSIONS = new Set(["country", "device", "page", "query", "searchAppearance", "date", "hour", "brandedClassification"]);
const BODY_FIELDS = new Set(["startDate", "endDate", "dimensions", "type", "searchType", "scope", "dimensionFilterGroups", "aggregationType", "rowLimit", "startRow", "dataState"]);

export function createGscEmulator(opts: { now: () => Date; host?: string }): GscEmulator {
  const host = opts.host ?? "gsc.emulator.local";
  const rows: GscDailyRow[] = [];
  const tokens = new Map<string, Map<string, GscPermission>>();
  const minute = new Map<string, { start: number; count: number }>();

  const emu: GscEmulator = {
    host, rows, tokens, finalThrough: null, perSiteQpm: 1_200,
    grant(token, site, level = "siteOwner") {
      const m = tokens.get(token) ?? new Map<string, GscPermission>();
      m.set(site, level);
      tokens.set(token, m);
    },
    seed: (r) => void rows.push({ ...r, position: r.position ?? 1 }),
    handle: (req) => handle(req),
  };

  function overQuota(site: string): boolean {
    const now = opts.now().getTime();
    let w = minute.get(site);
    if (!w || now - w.start >= 60_000) {
      w = { start: now, count: 0 };
      minute.set(site, w);
    }
    w.count++;
    return w.count > emu.perSiteQpm;
  }

  function access(req: EmulatedRequest, site: string): EmulatedResponse | GscPermission {
    const t = bearer(req);
    const sites = t ? tokens.get(t) : undefined;
    if (!sites) return googleError(401, "unauthorized", "Request had invalid authentication credentials.");
    const level = sites.get(site);
    if (!level) return googleError(403, "insufficientPermissions", `User does not have sufficient permission for site '${site}'.`);
    return level;
  }

  function searchAnalytics(req: EmulatedRequest, site: string): EmulatedResponse {
    const level = access(req, site);
    if (typeof level !== "string") return level;
    if (level === "siteUnverifiedUser") return googleError(403, "insufficientPermissions", `User does not have sufficient permission for site '${site}'.`);
    if (overQuota(site)) return googleError(403, "quotaExceeded", "Search Analytics load quota exceeded.");
    const b = (req.body ?? {}) as Record<string, any>;
    const unknown = Object.keys(b).filter((k) => !BODY_FIELDS.has(k));
    if (unknown.length) return googleError(400, "invalidParameter", `Invalid JSON payload received. Unknown name "${unknown[0]}".`);
    if (!isYmd(b.startDate) || !isYmd(b.endDate)) return googleError(400, "required", "startDate and endDate are required in YYYY-MM-DD format.");
    if (b.startDate > b.endDate) return googleError(400, "invalidParameter", "startDate must be earlier than or equal to endDate.");
    const dims: string[] = Array.isArray(b.dimensions) ? b.dimensions : [];
    if (new Set(dims).size !== dims.length) return googleError(400, "invalidParameter", "A dimension may not appear twice.");
    for (const d of dims) {
      if (!ALLOWED_DIMENSIONS.has(d)) return googleError(400, "invalidParameter", `Invalid dimension: ${d}`);
      if (!MODELLED.has(d)) return googleError(400, "invalidParameter", `emulator: dimension ${d} is not modelled`);
    }
    const type = b.type ?? "web";
    if (!["discover", "googleNews", "news", "image", "video", "web", "webMultimodal"].includes(type)) return googleError(400, "invalidParameter", `Invalid type: ${type}`);
    const dataState = b.dataState ?? "final";
    if (!["final", "all", "hourly_all"].includes(dataState)) return googleError(400, "invalidParameter", `Invalid dataState: ${dataState}`);
    const rowLimit = b.rowLimit ?? 1_000;
    if (!Number.isInteger(rowLimit) || rowLimit < 1 || rowLimit > 25_000) return googleError(400, "invalidParameter", "rowLimit must be between 1 and 25000.");
    const startRow = b.startRow ?? 0;
    if (!Number.isInteger(startRow) || startRow < 0) return googleError(400, "invalidParameter", "startRow must be non-negative.");

    const groups = new Map<string, { k: string; keys: string[]; clicks: number; impressions: number; posWeighted: number }>();
    for (const r of rows) {
      if (r.site !== site || r.date < b.startDate || r.date > b.endDate) continue;
      if (type !== "web") continue; // only web search data is seeded
      if (dataState === "final" && emu.finalThrough && r.date > emu.finalThrough) continue;
      const keys = dims.map((d) => String((r as unknown as Record<string, unknown>)[d]));
      const k = JSON.stringify(keys);
      const g = groups.get(k) ?? { k, keys, clicks: 0, impressions: 0, posWeighted: 0 };
      g.clicks += r.clicks;
      g.impressions += r.impressions;
      g.posWeighted += r.position * r.impressions;
      groups.set(k, g);
    }
    let out = [...groups.values()];
    const di = dims.indexOf("date");
    out = di >= 0 ? out.sort((a, b2) => (a.keys[di]! < b2.keys[di]! ? -1 : a.keys[di]! > b2.keys[di]! ? 1 : 0)) : out.sort((a, b2) => b2.clicks - a.clicks || (a.k < b2.k ? -1 : a.k > b2.k ? 1 : 0));
    const page = out.slice(startRow, startRow + rowLimit).map((g) => ({
      keys: g.keys,
      clicks: g.clicks,
      impressions: g.impressions,
      ctr: g.impressions > 0 ? g.clicks / g.impressions : 0,
      position: g.impressions > 0 ? g.posWeighted / g.impressions : 0,
    }));
    const body: Record<string, unknown> = { responseAggregationType: dims.includes("page") ? "byPage" : "byProperty" };
    if (page.length) body.rows = page;
    return json(200, body);
  }

  function handle(req: EmulatedRequest): EmulatedResponse {
    const path = req.url.pathname;
    const q = /^\/webmasters\/v3\/sites\/([^/]+)\/searchAnalytics\/query$/.exec(path);
    if (q && req.method === "POST") return searchAnalytics(req, decodeURIComponent(q[1]!));
    const s = /^\/webmasters\/v3\/sites\/([^/]+)$/.exec(path);
    if (s && req.method === "GET") {
      const site = decodeURIComponent(s[1]!);
      const level = access(req, site);
      if (typeof level !== "string") return level;
      return json(200, { siteUrl: site, permissionLevel: level });
    }
    return googleError(404, "notFound", `No route for ${req.method} ${path}`);
  }

  return emu;
}
