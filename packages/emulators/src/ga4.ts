/**
 * Google Analytics 4 Data API (v1beta) emulator, built from the documented request and response shapes on
 * developers.google.com (read 2026-12-19; see src/providers/ga4/adapter.ts SOURCES). It implements only what the
 * documentation states:
 * - POST /v1beta/properties/{id}:runReport with dateRanges (YYYY-MM-DD, NdaysAgo, yesterday or today; relative dates
 *   in the property's reporting time zone), dimensions, metrics, limit and offset (int64 strings; limit positive, at
 *   most 250,000 rows returned whatever is asked) and keepEmptyRows (false: rows whose metrics are all 0 are omitted).
 * - RunReportResponse: dimensionHeaders, metricHeaders, rows of {dimensionValues:[{value}], metricValues:[{value}]}
 *   in request order, rowCount (total rows, independent of limit and offset), metadata {currencyCode, timeZone},
 *   kind "analyticsData#runReport". The `date` dimension is YYYYMMDD; newVsReturning is "new" or "returning" (GA4
 *   also reports "(not set)").
 * - GET /v1beta/properties/{id}/metadata: {name, dimensions:[{apiName,...}], metrics:[{apiName,...}]}.
 * - Errors `{error:{code,message,status}}`: 401 UNAUTHENTICATED (unknown token), 403 PERMISSION_DENIED (no access to
 *   the property), 400 INVALID_ARGUMENT (bad request), 429 RESOURCE_EXHAUSTED (quota bucket at zero).
 * Modelled dimensions: date, hostName, landingPagePlusQueryString, newVsReturning; metrics: sessions, engagedSessions.
 */
import { bearer, json, type EmulatedRequest, type EmulatedResponse } from "./router";

export interface Ga4SessionRow {
  property: string;
  date: string; // YYYY-MM-DD in the property's time zone
  hostName: string;
  landingPagePlusQueryString: string;
  newVsReturning: string; // "new" | "returning" | "(not set)"
  sessions: number;
  engagedSessions: number;
}

export interface Ga4Emulator {
  host: string;
  handle: (req: EmulatedRequest) => EmulatedResponse;
  rows: Ga4SessionRow[];
  /** token -> property ids the user can read */
  tokens: Map<string, Set<string>>;
  grant(token: string, property: string): void;
  seed(row: Ga4SessionRow): Ga4SessionRow;
  /** The property's reporting time zone (IANA). */
  timeZone: string;
  /** A quota bucket is at zero: every request is answered 429 RESOURCE_EXHAUSTED. */
  exhausted: boolean;
  /** "The API may return fewer rows" than the limit asks for (runReport): the most rows one response carries. */
  maxRowsPerResponse: number;
}

const KNOWN_DIMENSIONS = ["date", "hostName", "landingPagePlusQueryString", "newVsReturning"] as const;
const KNOWN_METRICS = ["sessions", "engagedSessions"] as const;
const apiError = (code: number, status: string, message: string): EmulatedResponse => json(code, { error: { code, message, status } });

function dateIn(tz: string, d: Date): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
const addDays = (ymd: string, n: number): string => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export function createGa4Emulator(opts: { now: () => Date; host?: string }): Ga4Emulator {
  const host = opts.host ?? "ga4.emulator.local";
  const rows: Ga4SessionRow[] = [];
  const tokens = new Map<string, Set<string>>();

  const emu: Ga4Emulator = {
    host, rows, tokens, timeZone: "America/New_York", exhausted: false, maxRowsPerResponse: 250_000,
    grant(token, property) {
      const s = tokens.get(token) ?? new Set<string>();
      s.add(property);
      tokens.set(token, s);
    },
    seed(r) {
      rows.push(r);
      return r;
    },
    handle: (req) => handle(req),
  };

  /** Resolve a DateRange date in the property's reporting time zone; null when malformed. */
  function resolve(s: unknown): string | null {
    if (typeof s !== "string") return null;
    const today = dateIn(emu.timeZone, opts.now());
    if (s === "today") return today;
    if (s === "yesterday") return addDays(today, -1);
    const ago = /^(\d+)daysAgo$/.exec(s);
    if (ago) return addDays(today, -Number(ago[1]));
    return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) ? s : null;
  }

  function access(req: EmulatedRequest, property: string): EmulatedResponse | null {
    const t = bearer(req);
    const props = t ? tokens.get(t) : undefined;
    if (!props) return apiError(401, "UNAUTHENTICATED", "Request had invalid authentication credentials. Expected OAuth 2 access token.");
    if (!props.has(property)) return apiError(403, "PERMISSION_DENIED", "User does not have sufficient permissions for this property.");
    if (emu.exhausted) return apiError(429, "RESOURCE_EXHAUSTED", "Exhausted property tokens per hour for this property.");
    return null;
  }

  function runReport(req: EmulatedRequest, property: string): EmulatedResponse {
    const denied = access(req, property);
    if (denied) return denied;
    const b = (req.body ?? {}) as Record<string, any>;
    const ranges = Array.isArray(b.dateRanges) ? b.dateRanges : [];
    if (!ranges.length) return apiError(400, "INVALID_ARGUMENT", "dateRanges must be specified.");
    const resolved: Array<[string, string]> = [];
    for (const r of ranges) {
      const s = resolve(r?.startDate);
      const e = resolve(r?.endDate);
      if (!s || !e) return apiError(400, "INVALID_ARGUMENT", "Invalid date in dateRanges.");
      if (s > e) return apiError(400, "INVALID_ARGUMENT", "Date range end must be after start.");
      resolved.push([s, e]);
    }
    const dims: string[] = (Array.isArray(b.dimensions) ? b.dimensions : []).map((d: any) => String(d?.name ?? ""));
    const mets: string[] = (Array.isArray(b.metrics) ? b.metrics : []).map((m: any) => String(m?.name ?? ""));
    for (const d of dims) if (!(KNOWN_DIMENSIONS as readonly string[]).includes(d)) return apiError(400, "INVALID_ARGUMENT", `Field ${d} is not a valid dimension.`);
    for (const m of mets) if (!(KNOWN_METRICS as readonly string[]).includes(m)) return apiError(400, "INVALID_ARGUMENT", `Field ${m} is not a valid metric.`);
    const limit = b.limit === undefined ? 10_000 : Number(b.limit);
    if (!Number.isInteger(limit) || limit <= 0) return apiError(400, "INVALID_ARGUMENT", "limit must be positive.");
    const offset = b.offset === undefined ? 0 : Number(b.offset);
    if (!Number.isInteger(offset) || offset < 0) return apiError(400, "INVALID_ARGUMENT", "offset must be non-negative.");

    const groups = new Map<string, { k: string; dims: string[]; mets: number[] }>();
    for (const r of rows) {
      if (r.property !== property || !resolved.some(([s, e]) => r.date >= s && r.date <= e)) continue;
      const dv = dims.map((d) => (d === "date" ? r.date.replace(/-/g, "") : String((r as unknown as Record<string, unknown>)[d])));
      const k = JSON.stringify(dv);
      const g = groups.get(k) ?? { k, dims: dv, mets: mets.map(() => 0) };
      mets.forEach((m, i) => (g.mets[i]! += Number((r as unknown as Record<string, unknown>)[m] ?? 0)));
      groups.set(k, g);
    }
    let all = [...groups.values()];
    if (b.keepEmptyRows !== true) all = all.filter((g) => g.mets.some((v) => v !== 0));
    all.sort((a, c) => (a.k < c.k ? -1 : a.k > c.k ? 1 : 0));
    const page = all.slice(offset, offset + Math.min(limit, 250_000, emu.maxRowsPerResponse));
    const body: Record<string, unknown> = {
      dimensionHeaders: dims.map((name) => ({ name })),
      metricHeaders: mets.map((name) => ({ name, type: "TYPE_INTEGER" })),
      rowCount: all.length,
      metadata: { currencyCode: "USD", timeZone: emu.timeZone },
      kind: "analyticsData#runReport",
    };
    if (page.length) body.rows = page.map((g) => ({ dimensionValues: g.dims.map((value) => ({ value })), metricValues: g.mets.map((v) => ({ value: String(v) })) }));
    return json(200, body);
  }

  function handle(req: EmulatedRequest): EmulatedResponse {
    const path = req.url.pathname;
    const run = /^\/v1beta\/properties\/(\d+):runReport$/.exec(path);
    if (run && req.method === "POST") return runReport(req, run[1]!);
    const meta = /^\/v1beta\/properties\/(\d+)\/metadata$/.exec(path);
    if (meta && req.method === "GET") {
      const denied = access(req, meta[1]!);
      if (denied) return denied;
      return json(200, {
        name: `properties/${meta[1]}/metadata`,
        dimensions: KNOWN_DIMENSIONS.map((apiName) => ({ apiName, uiName: apiName, description: "", category: "" })),
        metrics: KNOWN_METRICS.map((apiName) => ({ apiName, uiName: apiName, description: "", type: "TYPE_INTEGER", category: "" })),
      });
    }
    return apiError(404, "NOT_FOUND", `No route for ${req.method} ${path}`);
  }

  return emu;
}
