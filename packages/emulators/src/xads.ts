/**
 * X Ads API (version 12) reporting emulator, built from the documentation read 2026-12-19 (see
 * src/providers/xads/adapter.ts SOURCES). It implements only what the documentation states:
 * - GET /12/accounts/:account_id -> {data:{id, name, timezone, timezone_switch_at, approval_status, ...}, request}.
 * - GET /12/accounts/:account_id/funding_instruments and /campaigns (with_deleted, with_draft, campaign_ids up to
 *   200, count 1-1000 default 200, cursor; responses {data, next_cursor, request}); campaigns carry id, currency,
 *   created_at, total_budget_amount_local_micro, deleted.
 * - GET /12/stats/accounts/:account_id: entity, entity_ids (up to 20), start_time and end_time (ISO 8601, whole hours,
 *   end exclusive, at most 7 days; DAY needs both aligned to midnight in the account time zone), granularity (DAY,
 *   HOUR, TOTAL; this emulator serves DAY and TOTAL), metric_groups (ENGAGEMENT, BILLING here; BILLING not available
 *   for ACCOUNT), placement (exactly one of ALL_ON_TWITTER, SPOTLIGHT, TREND). Response {data_type:"stats",
 *   time_series_length, data:[{id, id_data:[{segment:null, metrics:{name:[ints]|null}}]}], request}. Metrics with no
 *   activity are null. url_clicks and clicks are not reported for ACCOUNT and FUNDING_INSTRUMENT.
 * - GET /12/stats/accounts/:account_id/active_entities: entity, start_time, end_time (whole hours), campaign_ids ->
 *   data [{entity_id, activity_start_time, activity_end_time, placements}].
 * - Errors {errors:[{code, message, parameter?}], request}: 400 INVALID_PARAMETER / MISSING_PARAMETER, 401
 *   UNAUTHORIZED_ACCESS, 403 ACCOUNT_NOT_FOUND (no access), 404 ROUTE_NOT_FOUND, 429 TOO_MANY_REQUESTS with
 *   x-rate-limit-limit, x-rate-limit-remaining and x-rate-limit-reset (epoch seconds). Synchronous analytics: 250
 *   requests per 15 minutes per user token.
 */
import { bearer, json, type EmulatedRequest, type EmulatedResponse } from "./router";

export interface XAdsAccount {
  id: string;
  name: string;
  timezone: string;
}
export interface XFundingInstrument {
  id: string;
  accountId: string;
  currency: string;
}
export interface XCampaign {
  id: string;
  accountId: string;
  fundingInstrumentId: string;
  name: string;
  createdAt: string; // ISO UTC
  deleted?: boolean;
  draft?: boolean;
}
/** One hour of delivery for a campaign on one placement. */
export interface XCampaignHour {
  campaignId: string;
  at: string; // ISO UTC, whole hour
  placement: "ALL_ON_TWITTER" | "SPOTLIGHT" | "TREND";
  spendMicros: number;
  impressions: number;
  urlClicks: number;
  engagements: number;
}

export interface XadsEmulator {
  host: string;
  handle: (req: EmulatedRequest) => EmulatedResponse;
  accounts: Map<string, XAdsAccount>;
  fundingInstruments: Map<string, XFundingInstrument>;
  campaigns: Map<string, XCampaign>;
  hours: XCampaignHour[];
  /** token -> ads account ids the user can access */
  tokens: Map<string, Set<string>>;
  /** Synchronous analytics requests per 15-minute window per token (documented: 250). */
  analyticsPer15Min: number;
  addAccount(a: XAdsAccount): void;
  addFundingInstrument(f: XFundingInstrument): void;
  addCampaign(c: XCampaign): void;
  authorize(token: string, accountId: string): void;
  seed(h: XCampaignHour): void;
}

const API = "/12";
const WHOLE_HOUR = /^\d{4}-\d{2}-\d{2}T\d{2}:00:00Z$/;
const PLACEMENTS = new Set(["ALL_ON_TWITTER", "SPOTLIGHT", "TREND"]);
const ENTITIES = new Set(["ACCOUNT", "CAMPAIGN", "FUNDING_INSTRUMENT", "LINE_ITEM", "PROMOTED_ACCOUNT", "PROMOTED_TWEET"]);
const iso = (t: number) => new Date(t).toISOString().replace(/\.\d{3}Z$/, "Z");

function localDateHour(tz: string, t: number): { date: string; hms: string } {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hms: `${p.hour}:${p.minute}:${p.second}` };
}

export function createXadsEmulator(opts: { now: () => Date; host?: string }): XadsEmulator {
  const host = opts.host ?? "xads.emulator.local";
  const accounts = new Map<string, XAdsAccount>();
  const fundingInstruments = new Map<string, XFundingInstrument>();
  const campaigns = new Map<string, XCampaign>();
  const hours: XCampaignHour[] = [];
  const tokens = new Map<string, Set<string>>();
  const windows = new Map<string, { start: number; count: number }>();

  const emu: XadsEmulator = {
    host, accounts, fundingInstruments, campaigns, hours, tokens, analyticsPer15Min: 250,
    addAccount: (a) => void accounts.set(a.id, a),
    addFundingInstrument: (f) => void fundingInstruments.set(f.id, f),
    addCampaign: (c) => void campaigns.set(c.id, c),
    authorize(token, accountId) {
      const s = tokens.get(token) ?? new Set<string>();
      s.add(accountId);
      tokens.set(token, s);
    },
    seed: (h) => void hours.push(h),
    handle: (req) => handle(req),
  };

  const err = (status: number, code: string, message: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) => json(status, { errors: [{ code, message, ...extra }], request: { params: {} } }, headers);

  function handle(req: EmulatedRequest): EmulatedResponse {
    const p = req.url.pathname;
    const m = new RegExp(`^${API}/(stats/)?accounts/([^/]+)(/[a-z_]+)?$`).exec(p);
    if (!m || req.method !== "GET") return err(404, "ROUTE_NOT_FOUND", "The requested resource could not be found");
    const token = bearer(req);
    const allowed = token ? tokens.get(token) : undefined;
    if (!allowed) return err(401, "UNAUTHORIZED_ACCESS", "This request is not properly authenticated");
    const accountId = decodeURIComponent(m[2]!);
    const account = accounts.get(accountId);
    if (!account || !allowed.has(accountId)) return err(403, "ACCOUNT_NOT_FOUND", `User does not have access to account ${accountId}`);
    const q = req.url.searchParams;
    if (m[1]) {
      const now = opts.now().getTime();
      let w = windows.get(token!);
      if (!w || now - w.start >= 15 * 60_000) w = { start: now, count: 0 };
      w.count++;
      windows.set(token!, w);
      const reset = Math.ceil((w.start + 15 * 60_000) / 1000);
      const headers = { "x-rate-limit-limit": String(emu.analyticsPer15Min), "x-rate-limit-remaining": String(Math.max(0, emu.analyticsPer15Min - w.count)), "x-rate-limit-reset": String(reset) };
      if (w.count > emu.analyticsPer15Min) return err(429, "TOO_MANY_REQUESTS", "Rate limit exceeded", {}, headers);
      if (!m[3]) return statsEndpoint(account, q, headers);
      if (m[3] === "/active_entities") return activeEntities(account, q, headers);
      return err(404, "ROUTE_NOT_FOUND", "The requested resource could not be found");
    }
    if (!m[3]) return json(200, { data: { id: account.id, name: account.name, timezone: account.timezone, timezone_switch_at: "2016-07-21T07:00:00Z", approval_status: "ACCEPTED", deleted: false }, request: { params: { account_id: account.id } } });
    if (m[3] === "/funding_instruments") return list(q, [...fundingInstruments.values()].filter((f) => f.accountId === account.id).map((f) => ({ id: f.id, account_id: f.accountId, currency: f.currency, deleted: false })));
    if (m[3] === "/campaigns") {
      const ids = q.get("campaign_ids")?.split(",").filter(Boolean) ?? [];
      if (ids.length > 200) return err(400, "INVALID_PARAMETER", "Up to 200 IDs may be provided", { parameter: "campaign_ids" });
      const withDeleted = q.get("with_deleted") === "true";
      const withDraft = q.get("with_draft") === "true";
      const rows = [...campaigns.values()].filter((c) => c.accountId === account.id && (!ids.length || ids.includes(c.id)) && (withDeleted || !c.deleted) && (withDraft || !c.draft));
      return list(
        q,
        rows.map((c) => ({ id: c.id, name: c.name, funding_instrument_id: c.fundingInstrumentId, currency: fundingInstruments.get(c.fundingInstrumentId)?.currency ?? null, created_at: c.createdAt, updated_at: c.createdAt, deleted: !!c.deleted, total_budget_amount_local_micro: null, daily_budget_amount_local_micro: null })),
      );
    }
    return err(404, "ROUTE_NOT_FOUND", "The requested resource could not be found");
  }

  function list(q: URLSearchParams, rows: unknown[]): EmulatedResponse {
    const count = Number(q.get("count") ?? 200);
    if (!Number.isInteger(count) || count < 1 || count > 1000) return err(400, "INVALID_PARAMETER", "count must be between 1 and 1000", { parameter: "count" });
    const offset = Number(q.get("cursor") ?? 0);
    return json(200, { data: rows.slice(offset, offset + count), next_cursor: offset + count < rows.length ? String(offset + count) : null, request: { params: Object.fromEntries(q) } });
  }

  function campaignOf(entity: string, id: string): (c: XCampaign) => boolean {
    if (entity === "CAMPAIGN") return (c) => c.id === id;
    if (entity === "FUNDING_INSTRUMENT") return (c) => c.fundingInstrumentId === id;
    return (c) => c.accountId === id;
  }

  function statsEndpoint(account: XAdsAccount, q: URLSearchParams, headers: Record<string, string>): EmulatedResponse {
    const bad = (parameter: string, message: string, code = "INVALID_PARAMETER") => err(400, code, message, { parameter }, headers);
    for (const k of ["entity", "entity_ids", "start_time", "end_time", "granularity", "metric_groups", "placement"]) if (!q.get(k)) return bad(k, `${k} is required`, "MISSING_PARAMETER");
    const entity = q.get("entity")!;
    if (!ENTITIES.has(entity)) return bad("entity", `Invalid entity ${entity}`);
    const ids = q.get("entity_ids")!.split(",");
    if (ids.length > 20) return bad("entity_ids", "Up to 20 entity IDs may be provided");
    const startS = q.get("start_time")!;
    const endS = q.get("end_time")!;
    if (!WHOLE_HOUR.test(startS) || !WHOLE_HOUR.test(endS)) return bad("start_time", "Must be expressed in whole hours");
    const start = Date.parse(startS);
    const end = Date.parse(endS);
    if (end <= start) return bad("end_time", "end_time must be after start_time", "INVALID_TIME_WINDOW");
    if (end - start > 7 * 86_400_000) return bad("end_time", "A maximum time range of 7 days is allowed", "INVALID_TIME_WINDOW");
    const gran = q.get("granularity")!;
    if (gran !== "DAY" && gran !== "TOTAL") return bad("granularity", `Unsupported granularity ${gran}`);
    if (gran === "DAY" && (localDateHour(account.timezone, start).hms !== "00:00:00" || localDateHour(account.timezone, end).hms !== "00:00:00")) return bad("start_time", "DAY granularity requires times aligned with midnight in the account time zone");
    const groups = q.get("metric_groups")!.split(",");
    for (const g of groups) if (g !== "ENGAGEMENT" && g !== "BILLING") return bad("metric_groups", `Unsupported metric group ${g}`);
    if (entity === "ACCOUNT" && groups.includes("BILLING")) return bad("metric_groups", "BILLING is not available for ACCOUNT");
    const placement = q.get("placement")!;
    if (!PLACEMENTS.has(placement)) return bad("placement", "Only a single value of ALL_ON_TWITTER, SPOTLIGHT or TREND is accepted");

    const buckets: number[] = [];
    if (gran === "TOTAL") buckets.push(start);
    else for (let t = start; t < end; ) {
      buckets.push(t);
      const d = localDateHour(account.timezone, t).date;
      let n = t + 20 * 3_600_000;
      while (localDateHour(account.timezone, n).date === d) n += 3_600_000;
      t = n;
    }
    const bucketOf = (t: number) => (gran === "TOTAL" ? 0 : buckets.findIndex((b, i) => t >= b && t < (buckets[i + 1] ?? end)));
    const accountLevel = entity === "ACCOUNT" || entity === "FUNDING_INSTRUMENT";
    const data = ids.map((id) => {
      const inScope = campaignOf(entity, id);
      const series = { spend: Array(buckets.length).fill(0), impressions: Array(buckets.length).fill(0), url: Array(buckets.length).fill(0), eng: Array(buckets.length).fill(0) };
      let any = false;
      for (const h of hours) {
        const c = campaigns.get(h.campaignId);
        const t = Date.parse(h.at);
        if (!c || c.accountId !== account.id || !inScope(c) || h.placement !== placement || t < start || t >= end) continue;
        const i = bucketOf(t);
        series.spend[i] += h.spendMicros;
        series.impressions[i] += h.impressions;
        series.url[i] += h.urlClicks;
        series.eng[i] += h.engagements;
        any = true;
      }
      const v = (xs: number[]) => (any ? xs : null);
      const metrics: Record<string, unknown> = {};
      if (groups.includes("ENGAGEMENT")) Object.assign(metrics, { impressions: v(series.impressions), engagements: v(series.eng), ...(accountLevel ? {} : { url_clicks: v(series.url), clicks: v(series.url) }) });
      if (groups.includes("BILLING")) Object.assign(metrics, { billed_charge_local_micro: v(series.spend), billed_engagements: null });
      return { id, id_data: [{ segment: null, metrics }] };
    });
    return json(200, { data_type: "stats", time_series_length: buckets.length, data, request: { params: { entity, entity_ids: ids, start_time: startS, end_time: endS, granularity: gran, placement, metric_groups: groups } } }, headers);
  }

  function activeEntities(account: XAdsAccount, q: URLSearchParams, headers: Record<string, string>): EmulatedResponse {
    const entity = q.get("entity");
    const startS = q.get("start_time") ?? "";
    const endS = q.get("end_time") ?? "";
    if (entity !== "CAMPAIGN") return err(400, "INVALID_PARAMETER", "This emulator serves entity=CAMPAIGN", { parameter: "entity" }, headers);
    if (!WHOLE_HOUR.test(startS) || !WHOLE_HOUR.test(endS)) return err(400, "INVALID_PARAMETER", "Must be expressed in whole hours", { parameter: "start_time" }, headers);
    const ids = q.get("campaign_ids")?.split(",").filter(Boolean) ?? [];
    if (ids.length > 200) return err(400, "INVALID_PARAMETER", "Up to 200 IDs may be provided", { parameter: "campaign_ids" }, headers);
    const start = Date.parse(startS);
    const end = Date.parse(endS);
    const by = new Map<string, { min: number; max: number; placements: Set<string> }>();
    for (const h of hours) {
      const c = campaigns.get(h.campaignId);
      const t = Date.parse(h.at);
      if (!c || c.accountId !== account.id || (ids.length && !ids.includes(c.id)) || t < start || t >= end) continue;
      const e = by.get(c.id) ?? { min: t, max: t, placements: new Set<string>() };
      e.min = Math.min(e.min, t);
      e.max = Math.max(e.max, t + 3_599_000);
      e.placements.add(h.placement);
      by.set(c.id, e);
    }
    return json(200, { data: [...by.entries()].map(([id, e]) => ({ entity_id: id, activity_start_time: iso(e.min), activity_end_time: iso(e.max), placements: [...e.placements] })), request: { params: Object.fromEntries(q) } }, headers);
  }

  return emu;
}
