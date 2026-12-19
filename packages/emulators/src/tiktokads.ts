/**
 * TikTok API for Business (v1.3) reporting emulator, built from the documented request and response shapes read
 * 2026-12-19 (see src/providers/tiktokads/adapter.ts SOURCES). It implements only what the documentation states:
 * - GET /open_api/v1.3/advertiser/info/ (Access-Token header; advertiser_ids and fields as JSON arrays) returning
 *   data.list[] with advertiser_id, name, currency (ISO 4217) and timezone.
 * - GET /open_api/v1.3/report/integrated/get/ for BASIC reports at AUCTION_ADVERTISER and AUCTION_CAMPAIGN level:
 *   dimensions (one ID dimension and/or stat_time_day), metrics (default ["spend","impressions"]), start_date and
 *   end_date (closed interval, advertiser time zone; required unless query_lifetime; at most 30 days with
 *   stat_time_day, 365 without), query_lifetime (stat_time_day not allowed), filtering (campaign_ids IN, at most
 *   100; campaign_status, default STATUS_NOT_DELETE), page and page_size 1-1,000; metric values are strings;
 *   stat_time_day is "YYYY-MM-DD 00:00:00"; data.page_info {page, page_size, total_number, total_page}.
 * - Return codes in an HTTP 200 body {code, message, request_id, data}: 0 OK, 40002 parameter error, 40001 no
 *   permission for the advertiser, 40105 invalid access token, 40100 requests made too frequently (developer-app
 *   QPM limit). Unknown paths answer HTTP 404.
 */
import { json, type EmulatedRequest, type EmulatedResponse } from "./router";

export interface TiktokCampaignDay {
  advertiserId: string;
  campaignId: string;
  date: string; // YYYY-MM-DD in the advertiser's time zone
  spend: number; // currency units
  impressions: number;
  clicks: number;
  conversion: number;
}

export interface TiktokAdvertiser {
  advertiserId: string;
  name: string;
  currency: string;
  timezone: string;
}

export interface TiktokadsEmulator {
  host: string;
  handle: (req: EmulatedRequest) => EmulatedResponse;
  advertisers: Map<string, TiktokAdvertiser>;
  days: TiktokCampaignDay[];
  deletedCampaigns: Set<string>;
  /** token -> advertiser ids the token is authorized for */
  tokens: Map<string, Set<string>>;
  /** Developer-app queries per minute (Basic level: 600). */
  qpm: number;
  addAdvertiser(a: TiktokAdvertiser): void;
  authorize(token: string, advertiserId: string): void;
  seed(d: TiktokCampaignDay): void;
}

const API = "/open_api/v1.3";
const isYmd = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

export function createTiktokadsEmulator(opts: { now: () => Date; host?: string }): TiktokadsEmulator {
  const host = opts.host ?? "tiktokads.emulator.local";
  const advertisers = new Map<string, TiktokAdvertiser>();
  const days: TiktokCampaignDay[] = [];
  const tokens = new Map<string, Set<string>>();
  const deletedCampaigns = new Set<string>();
  let minute = { start: 0, count: 0 };
  let seq = 0;

  const emu: TiktokadsEmulator = {
    host, advertisers, days, tokens, deletedCampaigns, qpm: 600,
    addAdvertiser: (a) => void advertisers.set(a.advertiserId, a),
    authorize(token, advertiserId) {
      const s = tokens.get(token) ?? new Set<string>();
      s.add(advertiserId);
      tokens.set(token, s);
    },
    seed: (d) => void days.push(d),
    handle: (req) => handle(req),
  };

  const reply = (code: number, message: string, data: unknown = {}): EmulatedResponse => json(200, { code, message, request_id: `req-${++seq}`, data });
  const parseList = (v: string | null): unknown[] | null => {
    if (v === null) return null;
    try {
      const x = JSON.parse(v);
      return Array.isArray(x) ? x : null;
    } catch {
      return null;
    }
  };

  function throttled(): boolean {
    const now = opts.now().getTime();
    if (now - minute.start >= 60_000) minute = { start: now, count: 0 };
    minute.count++;
    return minute.count > emu.qpm;
  }

  function handle(req: EmulatedRequest): EmulatedResponse {
    const path = req.url.pathname;
    if (req.method !== "GET" || (path !== `${API}/advertiser/info/` && path !== `${API}/report/integrated/get/`)) return { status: 404, body: "404 page not found" };
    const token = req.headers.get("access-token");
    if (!token) return reply(40104, "Access token is empty.");
    const allowed = tokens.get(token);
    if (!allowed) return reply(40105, "Access token is incorrect or has been revoked.");
    if (throttled()) return reply(40100, "Requests made too frequently.");
    const q = req.url.searchParams;
    if (path === `${API}/advertiser/info/`) {
      const ids = parseList(q.get("advertiser_ids"));
      if (!ids || !ids.length) return reply(40002, "advertiser_ids: field is required and must be a JSON array of strings.");
      for (const id of ids) if (!allowed.has(String(id))) return reply(40001, `No permission to operate advertiser ${String(id)}.`);
      return reply(0, "OK", { list: ids.map((id) => advertisers.get(String(id))).filter(Boolean).map((a) => ({ advertiser_id: a!.advertiserId, name: a!.name, currency: a!.currency, timezone: a!.timezone })) });
    }
    return report(q, allowed);
  }

  function report(q: URLSearchParams, allowed: Set<string>): EmulatedResponse {
    const advertiserId = q.get("advertiser_id");
    if (!advertiserId) return reply(40002, "advertiser_id: field is required.");
    if (!allowed.has(advertiserId)) return reply(40001, `No permission to operate advertiser ${advertiserId}.`);
    if (q.get("report_type") !== "BASIC") return reply(40002, "report_type: invalid value.");
    const level = q.get("data_level");
    if (level !== "AUCTION_ADVERTISER" && level !== "AUCTION_CAMPAIGN") return reply(40002, "data_level: field is required when report_type is BASIC.");
    const service = q.get("service_type");
    if (service !== null && service !== "AUCTION") return reply(40002, "service_type: invalid value.");
    const dims = parseList(q.get("dimensions"))?.map(String);
    if (!dims || !dims.length) return reply(40002, "dimensions: field is required.");
    const idDims = dims.filter((d) => ["advertiser_id", "campaign_id"].includes(d));
    const timeDims = dims.filter((d) => d === "stat_time_day");
    if (idDims.length + timeDims.length !== dims.length || idDims.length > 1 || timeDims.length > 1) return reply(40002, "dimensions: unsupported dimension grouping.");
    const metrics = (parseList(q.get("metrics")) ?? ["spend", "impressions"]).map(String);
    const lifetime = q.get("query_lifetime") === "true";
    let start: string | null = null;
    let end: string | null = null;
    if (lifetime) {
      if (timeDims.length) return reply(40002, "dimensions can not contain stat_time_day when query_lifetime is true.");
    } else {
      start = q.get("start_date");
      end = q.get("end_date");
      if (!isYmd(start) || !isYmd(end)) return reply(40002, "start_date and end_date are required in the format YYYY-MM-DD.");
      if (end < start) return reply(40002, "end_date must not be earlier than start_date.");
      const span = daysBetween(start, end) + 1;
      if (timeDims.length && span > 30) return reply(40002, "When dimensions contains stat_time_day, the query time range cannot exceed 30 days.");
      if (span > 365) return reply(40002, "The query time range cannot exceed 365 days.");
    }
    const page = Number(q.get("page") ?? 1);
    const pageSize = Number(q.get("page_size") ?? 10);
    if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 1000) return reply(40002, "page_size: value range 1-1,000.");
    let campaignIds: Set<string> | null = null;
    let includeDeleted = false;
    const filtering = q.get("filtering");
    if (filtering !== null) {
      const fl = parseList(filtering);
      if (!fl) return reply(40002, "filtering: must be a JSON array.");
      for (const f of fl as Array<{ field_name?: string; filter_type?: string; filter_value?: string }>) {
        if (!f || !f.field_name || !f.filter_type || f.filter_value === undefined) return reply(40002, "filtering: field_name, filter_type and filter_value are required together.");
        const values = parseList(f.filter_value);
        if (f.filter_type !== "IN" || !values) return reply(40002, "filtering: IN needs a JSON array string.");
        if (f.field_name === "campaign_ids") {
          if (values.length > 100) return reply(40002, "filtering: up to 100 IDs at a time.");
          campaignIds = new Set(values.map(String));
        } else if (f.field_name === "campaign_status") {
          includeDeleted = values.map(String).includes("STATUS_ALL");
        } else return reply(40002, `filtering: unsupported field ${f.field_name}.`);
      }
    }

    const rows = days.filter((d) => d.advertiserId === advertiserId && (lifetime || (d.date >= start! && d.date <= end!)) && (!campaignIds || campaignIds.has(d.campaignId)) && (includeDeleted || !deletedCampaigns.has(d.campaignId)));
    const groups = new Map<string, { dims: Record<string, string>; spend: number; impressions: number; clicks: number; conversion: number }>();
    for (const d of rows) {
      const key: Record<string, string> = {};
      for (const dim of dims) key[dim] = dim === "advertiser_id" ? d.advertiserId : dim === "campaign_id" ? d.campaignId : `${d.date} 00:00:00`;
      const k = JSON.stringify(key);
      const g = groups.get(k) ?? { dims: key, spend: 0, impressions: 0, clicks: 0, conversion: 0 };
      g.spend += d.spend;
      g.impressions += d.impressions;
      g.clicks += d.clicks;
      g.conversion += d.conversion;
      groups.set(k, g);
    }
    const all = [...groups.values()].map((g) => {
      const m: Record<string, string> = {};
      for (const name of metrics) {
        if (name === "spend") m.spend = g.spend.toFixed(2);
        else if (name === "impressions" || name === "clicks" || name === "conversion") m[name] = String(g[name]);
      }
      return { dimensions: g.dims, metrics: m };
    });
    const totalPage = Math.max(1, Math.ceil(all.length / pageSize));
    return reply(0, "OK", { page_info: { page, page_size: pageSize, total_number: all.length, total_page: totalPage }, list: all.slice((page - 1) * pageSize, page * pageSize) });
  }

  return emu;
}
