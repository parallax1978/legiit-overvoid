/**
 * Pinterest API v5 ads reporting emulator, built from Pinterest's published OpenAPI description and guides read
 * 2026-12-19 (see src/providers/pinterestads/adapter.ts SOURCES). It implements only what the documentation states:
 * - GET /v5/ad_accounts/{ad_account_id} returning {id, name, currency, time_zone, ...}.
 * - GET /v5/ad_accounts/{ad_account_id}/analytics and /campaigns/analytics: start_date, end_date (UTC, start at most
 *   90 days back, range at most 90 days), columns (comma-separated), granularity (TOTAL, DAY, HOUR, WEEK, MONTH; this
 *   emulator serves TOTAL and DAY), reporting_timezone (PINTEREST_TIME_ZONE default; AD_ACCOUNT_TIME_ZONE fails with
 *   400 when the account has no time zone), campaign_ids (repeated, 1-250, required for campaign analytics). Returns
 *   an array of rows {AD_ACCOUNT_ID | CAMPAIGN_ID, DATE (time-based granularity only), <columns>}.
 * - GET /v5/ad_accounts/{ad_account_id}/campaigns: campaign_ids (repeated, at most 250), entity_statuses (repeated,
 *   default ACTIVE and PAUSED), page_size (1-250, default 25), bookmark. Returns {items, bookmark}.
 * - Errors {code, message}: 400, 401, 403, 404, 429. Rate limit headers x-ratelimit-limit, x-ratelimit-remaining and
 *   x-ratelimit-reset (seconds). ads_analytics Standard access: 300 requests per minute per user per app.
 * Numeric error codes in bodies are placeholders: the documentation gives only an example (code 2, "AdAccount not
 * found.").
 */
import { bearer, json, type EmulatedRequest, type EmulatedResponse } from "./router";

export interface PinterestCampaign {
  id: string;
  accountId: string;
  name: string;
  status: "ACTIVE" | "PAUSED" | "ARCHIVED" | "DRAFT" | "DELETED_DRAFT";
  createdTime: number; // unix seconds
}

export interface PinterestCampaignDay {
  accountId: string;
  campaignId: string;
  date: string; // YYYY-MM-DD (UTC)
  spendMicros: number;
  impressions: number;
  outboundClicks: number;
  conversions: number;
  engagements: number;
}

export interface PinterestAdAccount {
  id: string;
  name: string;
  currency: string;
  timeZone: string | null;
}

export interface PinterestadsEmulator {
  host: string;
  handle: (req: EmulatedRequest) => EmulatedResponse;
  accounts: Map<string, PinterestAdAccount>;
  campaigns: Map<string, PinterestCampaign>;
  days: PinterestCampaignDay[];
  /** token -> ad account ids the token's user can read */
  tokens: Map<string, Set<string>>;
  /** ads_analytics requests per minute per user (Standard access: 300). */
  analyticsPerMinute: number;
  addAccount(a: PinterestAdAccount): void;
  addCampaign(c: PinterestCampaign): void;
  authorize(token: string, accountId: string): void;
  seed(d: PinterestCampaignDay): void;
}

const API = "/v5";
const isYmd = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
const COLUMNS = new Set(["SPEND_IN_MICRO_DOLLAR", "IMPRESSION_1", "OUTBOUND_CLICK_1", "TOTAL_CONVERSIONS", "TOTAL_ENGAGEMENT", "CLICKTHROUGH_1"]);
const STATUSES = new Set(["ACTIVE", "PAUSED", "ARCHIVED", "DRAFT", "DELETED_DRAFT"]);

export function createPinterestadsEmulator(opts: { now: () => Date; host?: string }): PinterestadsEmulator {
  const host = opts.host ?? "pinterestads.emulator.local";
  const accounts = new Map<string, PinterestAdAccount>();
  const campaigns = new Map<string, PinterestCampaign>();
  const days: PinterestCampaignDay[] = [];
  const tokens = new Map<string, Set<string>>();
  const minute = new Map<string, { start: number; count: number }>();

  const emu: PinterestadsEmulator = {
    host, accounts, campaigns, days, tokens, analyticsPerMinute: 300,
    addAccount: (a) => void accounts.set(a.id, a),
    addCampaign: (c) => void campaigns.set(c.id, c),
    authorize(token, accountId) {
      const s = tokens.get(token) ?? new Set<string>();
      s.add(accountId);
      tokens.set(token, s);
    },
    seed: (d) => void days.push(d),
    handle: (req) => handle(req),
  };

  const err = (status: number, code: number, message: string, headers: Record<string, string> = {}) => json(status, { code, message }, headers);

  function analyticsLimit(token: string): { headers: Record<string, string>; exceeded: boolean } {
    const now = opts.now().getTime();
    let w = minute.get(token);
    if (!w || now - w.start >= 60_000) w = { start: now, count: 0 };
    w.count++;
    minute.set(token, w);
    const reset = Math.max(1, Math.ceil((w.start + 60_000 - now) / 1000));
    return { headers: { "x-ratelimit-limit": `${emu.analyticsPerMinute}`, "x-ratelimit-remaining": `${Math.max(0, emu.analyticsPerMinute - w.count)}`, "x-ratelimit-reset": `${reset}` }, exceeded: w.count > emu.analyticsPerMinute };
  }

  function handle(req: EmulatedRequest): EmulatedResponse {
    const m = new RegExp(`^${API}/ad_accounts/([^/]+)(/analytics|/campaigns|/campaigns/analytics)?$`).exec(req.url.pathname);
    if (!m || req.method !== "GET") return err(404, 404, "Not found.");
    const token = bearer(req);
    const allowed = token ? tokens.get(token) : undefined;
    if (!allowed) return err(401, 2, "Authentication failed.");
    const accountId = decodeURIComponent(m[1]!);
    const account = accounts.get(accountId);
    if (!account) return err(404, 2, "AdAccount not found.");
    if (!allowed.has(accountId)) return err(403, 29, "You are not permitted to access that resource.");
    const q = req.url.searchParams;
    if (!m[2]) return json(200, { id: account.id, name: account.name, currency: account.currency, time_zone: account.timeZone, country: "US", created_time: 1_700_000_000, updated_time: 1_700_000_000, owner: { username: "test-owner" }, permissions: ["ADMIN"] });
    if (m[2] === "/campaigns") return listCampaigns(account, q);
    const rl = analyticsLimit(token!);
    if (rl.exceeded) return err(429, 8, "You have exceeded your rate limit. Try again later.", rl.headers);
    return analytics(account, q, m[2] === "/campaigns/analytics", rl.headers);
  }

  function listCampaigns(account: PinterestAdAccount, q: URLSearchParams): EmulatedResponse {
    const ids = q.getAll("campaign_ids");
    if (ids.length > 250) return err(400, 1, "campaign_ids: at most 250 items.");
    const statuses = q.getAll("entity_statuses");
    for (const s of statuses) if (!STATUSES.has(s)) return err(400, 1, `entity_statuses: invalid value ${s}.`);
    const wanted = new Set(statuses.length ? statuses : ["ACTIVE", "PAUSED"]);
    const size = Number(q.get("page_size") ?? 25);
    if (!Number.isInteger(size) || size < 1 || size > 250) return err(400, 1, "page_size: must be between 1 and 250.");
    const offset = Number(q.get("bookmark") ?? 0);
    const all = [...campaigns.values()].filter((c) => c.accountId === account.id && wanted.has(c.status) && (!ids.length || ids.includes(c.id)));
    const page = all.slice(offset, offset + size);
    return json(200, {
      items: page.map((c) => ({ id: c.id, ad_account_id: c.accountId, name: c.name, status: c.status, created_time: c.createdTime, updated_time: c.createdTime })),
      bookmark: offset + size < all.length ? String(offset + size) : null,
    });
  }

  function analytics(account: PinterestAdAccount, q: URLSearchParams, byCampaign: boolean, headers: Record<string, string>): EmulatedResponse {
    const bad = (message: string) => err(400, 1, message, headers);
    const start = q.get("start_date");
    const end = q.get("end_date");
    if (!isYmd(start) || !isYmd(end)) return bad("start_date and end_date are required (YYYY-MM-DD).");
    const today = opts.now().toISOString().slice(0, 10);
    if (daysBetween(start, today) > 90) return bad("start_date cannot be more than 90 days back from today.");
    if (end < start) return bad("end_date must not be before start_date.");
    if (daysBetween(start, end) > 90) return bad("end_date cannot be more than 90 days past start_date.");
    const columnsRaw = q.get("columns");
    if (!columnsRaw) return bad("columns is required.");
    const columns = columnsRaw.split(",");
    for (const c of columns) if (!COLUMNS.has(c)) return bad(`columns: unsupported value ${c}.`);
    const granularity = q.get("granularity");
    if (granularity !== "TOTAL" && granularity !== "DAY") return bad("granularity is required (this emulator serves TOTAL and DAY).");
    const tz = q.get("reporting_timezone");
    if (tz !== null && tz !== "PINTEREST_TIME_ZONE" && tz !== "AD_ACCOUNT_TIME_ZONE") return bad("reporting_timezone: invalid value.");
    if (tz === "AD_ACCOUNT_TIME_ZONE" && !account.timeZone) return bad("The ad account has no time zone configured.");
    let ids: string[] = [];
    if (byCampaign) {
      ids = q.getAll("campaign_ids");
      if (ids.length < 1 || ids.length > 250) return bad("campaign_ids: between 1 and 250 items are required.");
    }
    const rows = days.filter((d) => d.accountId === account.id && d.date >= start && d.date <= end && (!byCampaign || ids.includes(d.campaignId)));
    const groups = new Map<string, { key: Record<string, string>; d: Omit<PinterestCampaignDay, "accountId" | "campaignId" | "date"> }>();
    for (const r of rows) {
      const key: Record<string, string> = byCampaign ? { CAMPAIGN_ID: r.campaignId } : { AD_ACCOUNT_ID: account.id };
      if (granularity === "DAY") key.DATE = r.date;
      const k = JSON.stringify(key);
      const g = groups.get(k) ?? { key, d: { spendMicros: 0, impressions: 0, outboundClicks: 0, conversions: 0, engagements: 0 } };
      g.d.spendMicros += r.spendMicros;
      g.d.impressions += r.impressions;
      g.d.outboundClicks += r.outboundClicks;
      g.d.conversions += r.conversions;
      g.d.engagements += r.engagements;
      groups.set(k, g);
    }
    const out = [...groups.values()].map(({ key, d }) => {
      const row: Record<string, unknown> = { ...key };
      for (const c of columns) {
        if (c === "SPEND_IN_MICRO_DOLLAR") row[c] = d.spendMicros;
        else if (c === "IMPRESSION_1") row[c] = d.impressions;
        else if (c === "OUTBOUND_CLICK_1") row[c] = d.outboundClicks;
        else if (c === "TOTAL_CONVERSIONS") row[c] = d.conversions;
        else if (c === "TOTAL_ENGAGEMENT") row[c] = d.engagements;
      }
      return row;
    });
    return json(200, out, headers);
  }

  return emu;
}
