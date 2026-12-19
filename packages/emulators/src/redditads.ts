/**
 * Reddit Ads API (v3) reporting emulator, built from the documented request and response shapes read 2026-12-19
 * (see src/providers/redditads/adapter.ts SOURCES). It implements only what the documentation states:
 * - GET /api/v3/ad_accounts/{ad_account_id} returning data {id, name, currency (ISO 4217), time_zone_id}.
 * - POST /api/v3/ad_accounts/{ad_account_id}/reports with body {data:{breakdowns, fields, starts_at, ends_at,
 *   time_zone_id}}: starts_at, ends_at and fields required; times in "YYYY-MM-DDTHH:00:00Z" (hourly granularity) in
 *   time_zone_id; up to 3 breakdowns; HOUR at most 7 days; query page.size at most 1,000 and page.token. Response
 *   {data:{metrics:[...], metrics_updated_at}, pagination:{next_url, previous_url}} with lowercase metric keys,
 *   spend as integer microcurrency.
 * - Errors {error:{code, message, fields?}}: 400 bad request, 401 bad bearer token, 403 insufficient scopes, 404
 *   not found, 429 too many requests with RateLimit-Policy and RateLimit headers (r = remaining, t = seconds until
 *   the window resets). Policy ads-reporting: 60 requests per 60 seconds; ads-campaign-management-read: 400 per 60.
 *
 * Seeded rows are per campaign and date in the account's own time zone; a report includes the dates from the
 * starts_at date to the ends_at date.
 */
import { bearer, json, type EmulatedRequest, type EmulatedResponse } from "./router";

export interface RedditCampaignDay {
  accountId: string;
  campaignId: string;
  date: string; // YYYY-MM-DD in the account time zone
  spendMicros: number;
  impressions: number;
  clicks: number;
  conversions: number;
}

export interface RedditAdAccount {
  id: string;
  name: string;
  currency: string;
  timeZoneId: string;
}

export interface RedditadsEmulator {
  host: string;
  handle: (req: EmulatedRequest) => EmulatedResponse;
  accounts: Map<string, RedditAdAccount>;
  days: RedditCampaignDay[];
  /** token -> {accounts, scopes} */
  tokens: Map<string, { accounts: Set<string>; scopes: Set<string> }>;
  /** Report requests per 60-second window (documented ads-reporting quota: 60). */
  reportQuota: number;
  /** Rows per page the emulator serves at most (the API maximum is 1,000; lower it to exercise pagination). */
  servePageSize: number;
  addAccount(a: RedditAdAccount): void;
  authorize(token: string, accountId: string, scopes?: string[]): void;
  seed(d: RedditCampaignDay): void;
}

const API = "/api/v3";
const STAMP = /^(\d{4}-\d{2}-\d{2})T(\d{2}):00:00Z$/;
const BREAKDOWNS = new Set(["AD_ACCOUNT_ID", "AD_GROUP_ID", "AD_ID", "CAMPAIGN_ID", "COUNTRY", "DATE", "HOUR"]);
const FIELDS = new Set(["ACCOUNT_ID", "CAMPAIGN_ID", "DATE", "IMPRESSIONS", "CLICKS", "SPEND", "KEY_CONVERSION_TOTAL_COUNT", "CURRENCY"]);

export function createRedditadsEmulator(opts: { now: () => Date; host?: string }): RedditadsEmulator {
  const host = opts.host ?? "redditads.emulator.local";
  const accounts = new Map<string, RedditAdAccount>();
  const days: RedditCampaignDay[] = [];
  const tokens = new Map<string, { accounts: Set<string>; scopes: Set<string> }>();
  const windows = new Map<string, { start: number; count: number }>();

  const emu: RedditadsEmulator = {
    host, accounts, days, tokens, reportQuota: 60, servePageSize: 1000,
    addAccount: (a) => void accounts.set(a.id, a),
    authorize(token, accountId, scopes = ["adsread"]) {
      const t = tokens.get(token) ?? { accounts: new Set<string>(), scopes: new Set<string>() };
      t.accounts.add(accountId);
      for (const s of scopes) t.scopes.add(s);
      tokens.set(token, t);
    },
    seed: (d) => void days.push(d),
    handle: (req) => handle(req),
  };

  const err = (status: number, message: string, headers: Record<string, string> = {}, fields?: Array<{ field: string; message: string }>) => json(status, { error: { code: status, message, ...(fields ? { fields } : {}) } }, headers);

  /** Count one request against a policy; returns the RateLimit headers and whether the quota is exceeded. */
  function limit(policy: string, quota: number, key: string): { headers: Record<string, string>; exceeded: boolean } {
    const now = opts.now().getTime();
    const k = `${policy}:${key}`;
    let w = windows.get(k);
    if (!w || now - w.start >= 60_000) w = { start: now, count: 0 };
    w.count++;
    windows.set(k, w);
    const remaining = Math.max(0, quota - w.count);
    const reset = Math.max(1, Math.ceil((w.start + 60_000 - now) / 1000));
    return { headers: { "ratelimit-policy": `"${policy}";q=${quota};w=60`, ratelimit: `"${policy}";r=${remaining};t=${reset}` }, exceeded: w.count > quota };
  }

  function handle(req: EmulatedRequest): EmulatedResponse {
    const m = new RegExp(`^${API}/ad_accounts/([^/]+)(/reports)?$`).exec(req.url.pathname);
    if (!m || (m[2] ? req.method !== "POST" : req.method !== "GET")) return err(404, "The specified resource was not found.");
    const token = bearer(req);
    const grant = token ? tokens.get(token) : undefined;
    if (!grant) return err(401, "Bad bearer token provided.");
    if (!grant.scopes.has("adsread")) return err(403, "Insufficient authentication scopes.");
    const accountId = decodeURIComponent(m[1]!);
    const account = accounts.get(accountId);
    if (!account || !grant.accounts.has(accountId)) return err(404, "The specified resource was not found.");
    if (!m[2]) {
      const rl = limit("ads-campaign-management-read", 400, token!);
      if (rl.exceeded) return err(429, "Too many requests.", rl.headers);
      return json(200, { data: { id: account.id, name: account.name, currency: account.currency, time_zone_id: account.timeZoneId } }, rl.headers);
    }
    const rl = limit("ads-reporting", emu.reportQuota, token!);
    if (rl.exceeded) return err(429, "Too many requests.", rl.headers);
    return report(req, account, rl.headers);
  }

  function report(req: EmulatedRequest, account: RedditAdAccount, headers: Record<string, string>): EmulatedResponse {
    const bad = (field: string, message: string) => err(400, "Bad request.", headers, [{ field, message }]);
    const sizeRaw = req.url.searchParams.get("page.size");
    const size = sizeRaw === null || sizeRaw === "" ? 1000 : Number(sizeRaw);
    if (!Number.isInteger(size) || size < 1 || size > 1000) return bad("page.size", "Must be at most 1000.");
    const offset = Number(req.url.searchParams.get("page.token") ?? 0);
    if (!Number.isInteger(offset) || offset < 0) return bad("page.token", "Invalid page token.");
    const data = req.body?.data;
    if (!data || typeof data !== "object") return bad("data", "Required.");
    const fields: unknown = data.fields;
    if (!Array.isArray(fields) || !fields.length) return bad("data.fields", "Required.");
    for (const f of fields) if (!FIELDS.has(String(f))) return bad("data.fields", `Unsupported field ${String(f)}.`);
    const breakdowns: string[] = Array.isArray(data.breakdowns) ? data.breakdowns.map(String) : [];
    if (breakdowns.length > 3) return bad("data.breakdowns", "Up to 3 items.");
    for (const b of breakdowns) if (!BREAKDOWNS.has(b)) return bad("data.breakdowns", `Unsupported breakdown ${b}.`);
    const s = STAMP.exec(String(data.starts_at ?? ""));
    const e = STAMP.exec(String(data.ends_at ?? ""));
    if (!s) return bad("data.starts_at", "Must follow the YYYY-MM-DDTHH:00:00Z format.");
    if (!e) return bad("data.ends_at", "Must follow the YYYY-MM-DDTHH:00:00Z format.");
    if (String(data.ends_at) <= String(data.starts_at)) return bad("data.ends_at", "Must be after starts_at.");
    if (breakdowns.includes("HOUR") && Date.parse(String(data.ends_at)) - Date.parse(String(data.starts_at)) > 7 * 86_400_000) return bad("data.breakdowns", "HOUR is limited to date ranges of 7 days or less.");
    if (data.time_zone_id !== undefined && data.time_zone_id !== account.timeZoneId) return bad("data.time_zone_id", "This emulator serves only the account time zone.");

    const startDate = s[1]!;
    const endDate = e[1]!;
    const rows = days.filter((d) => d.accountId === account.id && d.date >= startDate && d.date <= endDate);
    const groups = new Map<string, { key: Record<string, string>; spend: number; impressions: number; clicks: number; conversions: number }>();
    for (const d of rows) {
      const key: Record<string, string> = {};
      for (const b of breakdowns) {
        if (b === "DATE") key.date = d.date;
        else if (b === "CAMPAIGN_ID") key.campaign_id = d.campaignId;
        else if (b === "AD_ACCOUNT_ID") key.account_id = d.accountId;
      }
      const k = JSON.stringify(key);
      const g = groups.get(k) ?? { key, spend: 0, impressions: 0, clicks: 0, conversions: 0 };
      g.spend += d.spendMicros;
      g.impressions += d.impressions;
      g.clicks += d.clicks;
      g.conversions += d.conversions;
      groups.set(k, g);
    }
    const all = [...groups.values()].map((g) => {
      const row: Record<string, unknown> = { ...g.key };
      for (const f of fields as string[]) {
        if (f === "IMPRESSIONS") row.impressions = g.impressions;
        else if (f === "CLICKS") row.clicks = g.clicks;
        else if (f === "SPEND") row.spend = g.spend;
        else if (f === "KEY_CONVERSION_TOTAL_COUNT") row.key_conversion_total_count = g.conversions;
        else if (f === "CURRENCY") row.currency = account.currency;
        else if (f === "ACCOUNT_ID") row.account_id = account.id;
      }
      return row;
    });
    const pageSize = Math.min(size, emu.servePageSize);
    const page = all.slice(offset, offset + pageSize);
    const nextOffset = offset + pageSize;
    const base = `https://${host}${API}/ad_accounts/${encodeURIComponent(account.id)}/reports`;
    return json(
      200,
      {
        data: { metrics: page, metrics_updated_at: opts.now().toISOString() },
        pagination: { next_url: nextOffset < all.length ? `${base}?page.token=${nextOffset}&page.size=${size}` : null, previous_url: offset > 0 ? `${base}?page.token=${Math.max(0, offset - pageSize)}&page.size=${size}` : null },
      },
      headers,
    );
  }

  return emu;
}
