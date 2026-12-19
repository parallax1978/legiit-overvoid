/**
 * X Ads API (version 12) reporting adapter. Reporting only: Overvoid reads results here and never launches, budgets
 * or pauses on X. Launch stays inactive until this platform's API access is approved and an enforceable total cap is
 * confirmed for it (owner rule), so the adapter declares no write operation and `execute` always refuses.
 *
 * Written against X's documentation on docs.x.com read 2026-12-19 (SOURCES). This adapter belongs to Legiit Overvoid
 * only and shares nothing with any other X product.
 *
 * Authentication: an OAuth 2.0 user access token with scope ads.read as a Bearer token (OAuth 1.0a is disabled for
 * newly created apps). The token's user must have access to the ads account. The external account id is the ads
 * account id.
 *
 * Reads (synchronous analytics GET stats/accounts/:account_id: at most 20 entity ids, at most 7 days per request,
 * whole hours, one placement per request; placements ALL_ON_TWITTER, SPOTLIGHT and TREND are each requested and
 * summed, as the documentation advises to match Ads Manager):
 * - read(): daily rows for the account, from params.since (or the cursor) to the last complete day in the account's
 *   time zone. BILLING is not available at ACCOUNT level, so the rows sum the account's funding instruments
 *   (entity FUNDING_INSTRUMENT, granularity DAY, start and end aligned to midnight in the account time zone). Spend is
 *   "generally final within 3 days", so the cursor moves back to three days before today and those days are read again.
 * - metrics(): lifetime totals per campaign. Campaign creation times come from GET accounts/:id/campaigns (deleted
 *   and draft included); the Active Entities endpoint gives the periods each campaign's metrics apply to; TOTAL stats
 *   are summed over 7-day chunks of those periods. A listed campaign with no active period has 0 for every metric;
 *   ids the account does not list are null. The current partial hour is not included (times are whole hours).
 * - probe(): GET accounts/:account_id only.
 *
 * Money: billed_charge_local_micro is "Total spend in micros" in the funding instrument's currency (ISO 4217);
 * spend_minor = micros / 10^(6 - precision), rounded half up, with the precision X documents per currency (2 for most,
 * 0 for VND, KRW, CLP and JPY, 3 for KWD, IQD, BHD and TND), falling back to the runtime's currency data.
 *
 * Metric names: impressions (impressions), clicks (url_clicks: "Total clicks on the link or Website Card in an ad,
 * including earned"; not available at funding instrument level, so null in read()), engagements (engagements:
 * "Total number of engagements"), spend_minor (billed_charge_local_micro). conversions is null: web conversion metrics
 * are "JSON object" values whose shape the documentation does not give. A null metric value in a successful response
 * counts as 0 ("the values are equivalent").
 */
import type { FailureInfo } from "../../core/recovery";
import { failureOf, missingCredential, okResponse, request, type HttpResult } from "../http";
import type { DiscoveryItem, MetricItem, OperationSpec, ProviderAdapter, ProviderContext, ReadResult, Restriction } from "../types";

const READ_AT = "2026-12-19";
export const SOURCES = {
  analytics: "https://docs.x.com/x-ads-api/analytics.md",
  gettingStarted: "https://docs.x.com/x-ads-api/getting-started.md",
  authentication: "https://docs.x.com/x-ads-api/fundamentals/making-authenticated-requests.md",
  versioning: "https://docs.x.com/x-ads-api/fundamentals/versioning.md",
  errors: "https://docs.x.com/x-ads-api/fundamentals/error-codes-and-responses.md",
  rateLimiting: "https://docs.x.com/x-ads-api/fundamentals/rate-limiting.md",
  currency: "https://docs.x.com/x-ads-api/fundamentals/currency.md",
  timezones: "https://docs.x.com/x-ads-api/fundamentals/timezones.md",
  pagination: "https://docs.x.com/x-ads-api/fundamentals/pagination.md",
  campaignManagement: "https://docs.x.com/x-ads-api/campaign-management/reference.md",
} as const;
const src = (url: string) => ({ url, readAt: READ_AT });

export const OP_REPORTING = "xads.reporting.read";
const HOST = "xads";
const API = "/12";
export const PLACEMENTS = ["ALL_ON_TWITTER", "SPOTLIGHT", "TREND"] as const;
/** "A maximum time range (end_time - start_time) of 7 days is allowed." */
const MAX_RANGE_MS = 7 * 86_400_000;
/** "Up to 20 entity IDs may be provided." */
const MAX_ENTITY_IDS = 20;
/** campaign_ids on campaigns and active_entities: "Up to 200 IDs may be provided." */
const MAX_CAMPAIGN_IDS = 200;
/** "Spend metrics are generally final within 3 days of the event." */
const SPEND_SETTLE_DAYS = 3;
const HOUR = 3_600_000;

const R_READ: Restriction = {
  summary:
    "Reading the authorized ads account's own analytics through the X Ads API is allowed for a developer app approved for Ads API access, with an OAuth 2.0 user token carrying ads.read for a user with access to the ads account. Launch, budget and pause are not used: they stay inactive until API access is approved and an enforceable total cap is confirmed (owner rule).",
  automated: "allowed_with_conditions",
  conditions: [
    "An X developer account and developer App, and approval through the Ads API Access Form for that app (Standard Access covers Analytics).",
    "An OAuth 2.0 user access token with the ads.read scope (new apps cannot use OAuth 1.0a); user tokens must be regenerated after the app is approved.",
    "Synchronous analytics: 250 requests per 15 minutes per user token; at most 20 entity ids and 7 days per request; one placement per request. On 429 retry only at or after x-rate-limit-reset (or x-account-rate-limit-reset where returned).",
  ],
  sources: [src(SOURCES.gettingStarted), src(SOURCES.authentication), src(SOURCES.analytics), src(SOURCES.rateLimiting)],
  alternative:
    "No launch, budget or pause through the API. Proposals are prepared for a person to set up in X Ads Manager; the X Ads API documentation describes no bulk upload file format, so no bulk file is produced.",
};

export const XADS_OPERATIONS: OperationSpec[] = [
  {
    id: OP_REPORTING,
    provider: "xads",
    channel: "x_ads",
    title: "Reporting: daily ads account spend and results; lifetime totals per campaign",
    spendEffect: "none",
    actionKinds: [],
    verification: "none",
    isRead: true,
    readKind: "metrics",
    restriction: R_READ,
    endpoint: { method: "GET", url: "https://ads-api.x.com/12/stats/accounts/:account_id", docs: SOURCES.analytics },
    limits: {
      per15Min: 250,
      note: "Synchronous analytics: 250 requests per 15-minute window per user token (category). Core entity reads 10,000 per 15 minutes (ad account level); other account reads 2,000. At most 20 entity ids, 7 days and one placement per stats request.",
      source: src(SOURCES.rateLimiting),
    },
  },
];

// ---------------------------------------------------------------------------------------------------------------
// Money and time

const X_PRECISION: Record<string, number> = { VND: 0, KRW: 0, CLP: 0, JPY: 0, KWD: 3, IQD: 3, BHD: 3, TND: 3 };
const X_TWO = ["AED", "VEF", "PKR", "IDR", "HKD", "QAR", "PHP", "NZD", "INR", "EUR", "ARS", "THB", "MXN", "EGP", "DZD", "SAR", "LBP", "COP", "TRY", "SGD", "MAD", "AUD", "USD", "MYR", "CAD", "BRL", "GBP"];
for (const c of X_TWO) X_PRECISION[c] = 2;

/** Decimal places of a currency: X's documented precision first, then the runtime's currency data; null when unknown. */
export function currencyExponent(code: unknown): number | null {
  if (typeof code !== "string" || !/^[A-Z]{3}$/.test(code)) return null;
  if (code in X_PRECISION) return X_PRECISION[code]!;
  try {
    const d = new Intl.NumberFormat("en", { style: "currency", currency: code }).resolvedOptions().maximumFractionDigits;
    return typeof d === "number" ? d : null;
  } catch {
    return null;
  }
}

export function microsToMinor(v: unknown, exponent: number | null): number | null {
  if (exponent === null || exponent > 6 || typeof v !== "number" || !Number.isFinite(v)) return null;
  return Math.round(v / 10 ** (6 - exponent));
}

export const isYmd = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
export const addDays = (ymd: string, n: number): string => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const iso = (t: number) => new Date(t).toISOString().replace(/\.\d{3}Z$/, "Z");
const floorHour = (t: number) => Math.floor(t / HOUR) * HOUR;
const ceilHour = (t: number) => Math.ceil(t / HOUR) * HOUR;

function zoneParts(tz: string, t: number) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), h: Number(p.hour), mi: Number(p.minute), s: Number(p.second) };
}
/** YYYY-MM-DD of instant `t` in the time zone. */
export function dateIn(tz: string, t: number): string {
  const p = zoneParts(tz, t);
  return `${String(p.y).padStart(4, "0")}-${String(p.m).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
}
/** The UTC instant of midnight starting local date `ymd` in the time zone. */
export function zonedMidnight(tz: string, ymd: string): number {
  const base = Date.parse(`${ymd}T00:00:00Z`);
  const offset = (t: number) => {
    const p = zoneParts(tz, t);
    return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - t;
  };
  let t = base - offset(base);
  t = base - offset(t);
  return t;
}
const validTz = (tz: unknown): tz is string => {
  if (typeof tz !== "string" || !tz) return false;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: tz }).resolvedOptions().timeZone.length > 0;
  } catch {
    return false;
  }
};

// ---------------------------------------------------------------------------------------------------------------
// Failures

/** X errors: {errors:[{code, message, ...}]}. */
function refine(status: number, body: any): Partial<FailureInfo> | null {
  const e = Array.isArray(body?.errors) ? body.errors[0] : null;
  const code = String(e?.code ?? "");
  const message = `${code}: ${String(e?.message ?? "").slice(0, 200)}`;
  if (status === 401) return { class: "auth_expired", message: `X rejected the access token (${message})` };
  if (status === 403) {
    if (["ACCOUNT_LOCKED_OUT", "CURRENT_USER_SUSPENDED", "MALWARE_STATUS"].includes(code)) return { class: "hard_refusal", message };
    return { class: "setup_required", message: `No Ads API access to this account (${message})` };
  }
  return null;
}

/** On 429, the ad account level reset takes precedence over the user level one (rate limiting guide). */
function failure(ctx: ProviderContext, r: HttpResult): FailureInfo {
  const f = failureOf(ctx, r, { refine });
  if (r.kind === "response" && f.class === "rate_limited") {
    // unconfirmed: reset headers carry an epoch second, as in REST API v1.1 rate limiting.
    const acct = Number(r.headers.get("x-account-rate-limit-reset"));
    if (Number.isFinite(acct) && acct > 0) f.retryAfterSeconds = Math.max(0, Math.ceil(acct - ctx.now().getTime() / 1000));
  }
  return f;
}
const fail = (f: FailureInfo) => Object.assign(new Error(`xads read failed: ${f.class}: ${f.message}`), { failure: f });

// ---------------------------------------------------------------------------------------------------------------
// Calls

async function getJson(ctx: ProviderContext, token: string, path: string, query: Record<string, string | number | boolean>, counter: { calls: number }): Promise<any> {
  counter.calls++;
  const r = await request(ctx, { hostKey: HOST, path, token, query });
  const ok = okResponse(r);
  if (!ok) throw fail(failure(ctx, r));
  return ok.body;
}

/** All pages of a cursor-paginated list. */
async function listAll(ctx: ProviderContext, token: string, path: string, query: Record<string, string | number | boolean>, counter: { calls: number }): Promise<any[]> {
  const out: any[] = [];
  let cursor: string | null = null;
  do {
    const b: any = await getJson(ctx, token, path, { ...query, count: 1000, ...(cursor ? { cursor } : {}) }, counter);
    out.push(...((b?.data ?? []) as any[]));
    cursor = typeof b?.next_cursor === "string" && b.next_cursor ? b.next_cursor : null;
  } while (cursor);
  return out;
}

interface Sums {
  spend: number;
  impressions: number;
  urlClicks: number;
  engagements: number;
}
const sumArr = (v: unknown): number => (Array.isArray(v) ? v.reduce((a: number, x) => a + (typeof x === "number" && Number.isFinite(x) ? x : 0), 0) : 0);
const at = (v: unknown, i: number): number => (Array.isArray(v) && typeof v[i] === "number" && Number.isFinite(v[i]) ? (v[i] as number) : 0);

async function stats(ctx: ProviderContext, token: string, accountId: string, q: { entity: string; ids: string[]; start: number; end: number; granularity: "DAY" | "TOTAL"; placement: string }, counter: { calls: number }): Promise<any[]> {
  const b = await getJson(
    ctx,
    token,
    `${API}/stats/accounts/${encodeURIComponent(accountId)}`,
    { entity: q.entity, entity_ids: q.ids.join(","), start_time: iso(q.start), end_time: iso(q.end), granularity: q.granularity, metric_groups: "ENGAGEMENT,BILLING", placement: q.placement },
    counter,
  );
  return (b?.data ?? []) as any[];
}

async function tokenFor(ctx: ProviderContext, accountId: string | null): Promise<string> {
  const token = accountId ? await ctx.credential(accountId) : null;
  if (!token) throw fail(missingCredential(accountId));
  return token;
}

function sinceDate(v: unknown, tz: string): string | null {
  if (isYmd(v)) return v;
  if (typeof v === "string" && !Number.isNaN(Date.parse(v))) return dateIn(tz, Date.parse(v));
  return null;
}

const chunk = <T>(xs: T[], n: number): T[][] => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

export const xadsAdapter: ProviderAdapter = {
  id: "xads",
  hostKeys: [HOST],
  operations: XADS_OPERATIONS,

  async execute() {
    return { outcome: "failed", failure: { class: "policy_denial", message: "reporting only" } };
  },

  async reconcile() {
    return { state: "not_found", evidence: { reason: "reporting only; nothing is ever sent" } };
  },

  async read(ctx, input): Promise<ReadResult> {
    if (input.operation !== OP_REPORTING) throw new Error(`xads: unknown read operation ${input.operation}`);
    const accountId = input.externalAccountId;
    if (!accountId) throw fail({ class: "setup_required", message: "no X ads account id on the account" });
    const token = await tokenFor(ctx, input.accountId);
    const cursor = input.cursor as { since?: string };
    const rawSince = input.params.since ?? cursor.since;
    if (rawSince === undefined || rawSince === null) throw fail({ class: "setup_required", message: "no start date (params.since) and no cursor" });
    const counter = { calls: 0 };
    const acct = (await getJson(ctx, token, `${API}/accounts/${encodeURIComponent(accountId)}`, {}, counter))?.data ?? {};
    const tz = acct.timezone;
    if (!validTz(tz)) throw fail({ class: "setup_required", message: `account time zone not usable: ${String(tz)}` });
    const since = sinceDate(rawSince, tz);
    if (!since) throw fail({ class: "content_defect", message: `since is not a date: ${String(rawSince)}` });
    const today = dateIn(tz, ctx.now().getTime());
    const nextCursor = { since: addDays(today, -SPEND_SETTLE_DAYS) < since ? since : addDays(today, -SPEND_SETTLE_DAYS) };
    if (since >= today) return { items: [], cursor: { since }, usage: { reads: counter.calls } };
    const fis = await listAll(ctx, token, `${API}/accounts/${encodeURIComponent(accountId)}/funding_instruments`, { with_deleted: true }, counter);
    const currencies = [...new Set(fis.map((f) => f?.currency).filter((c): c is string => typeof c === "string"))];
    const currency = currencies.length === 1 ? currencies[0]! : null; // mixed or unknown currencies: spend unknown
    const exponent = currencyExponent(currency);
    const fiIds = fis.map((f) => String(f?.id ?? "")).filter(Boolean);
    const byDay = new Map<string, Sums>();
    for (let start = since; start < today; start = addDays(start, 7)) {
      const end = addDays(start, 7) < today ? addDays(start, 7) : today;
      const startT = zonedMidnight(tz, start);
      const endT = zonedMidnight(tz, end);
      const days: string[] = [];
      for (let d = start; d < end; d = addDays(d, 1)) days.push(d);
      for (const ids of chunk(fiIds, MAX_ENTITY_IDS)) {
        for (const placement of PLACEMENTS) {
          for (const row of await stats(ctx, token, accountId, { entity: "FUNDING_INSTRUMENT", ids, start: startT, end: endT, granularity: "DAY", placement }, counter)) {
            for (const seg of (row?.id_data ?? []) as any[]) {
              const m = seg?.metrics ?? {};
              days.forEach((d, i) => {
                const s = byDay.get(d) ?? { spend: 0, impressions: 0, urlClicks: 0, engagements: 0 };
                s.spend += at(m.billed_charge_local_micro, i);
                s.impressions += at(m.impressions, i);
                s.engagements += at(m.engagements, i);
                byDay.set(d, s);
              });
            }
          }
        }
      }
      for (const d of days) if (!byDay.has(d)) byDay.set(d, { spend: 0, impressions: 0, urlClicks: 0, engagements: 0 });
    }
    const observedAt = ctx.now().toISOString();
    const items: DiscoveryItem[] = [...byDay.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, s]) => ({
        externalId: `xads:${accountId}:${date}`,
        observedAt,
        url: "",
        text: `X ads account ${accountId} ${date}`,
        kind: "account_day",
        metrics: { spend_minor: microsToMinor(s.spend, exponent), impressions: s.impressions, clicks: null, conversions: null, engagements: s.engagements },
        meta: { provider: "xads", accountId, date, currency, timeZone: tz, fundingInstruments: fiIds.length },
      }));
    return { items, cursor: nextCursor, usage: { reads: counter.calls } };
  },

  async metrics(ctx, input) {
    const accountId = input.externalAccountId;
    if (!accountId) throw fail({ class: "setup_required", message: "no X ads account id on the account" });
    const token = await tokenFor(ctx, input.accountId);
    const counter = { calls: 0 };
    const nowHour = floorHour(ctx.now().getTime());
    const ids = [...new Set(input.externalIds)];
    const campaigns = new Map<string, { created: number; currency: string | null }>();
    for (const batch of chunk(ids, MAX_CAMPAIGN_IDS)) {
      for (const c of await listAll(ctx, token, `${API}/accounts/${encodeURIComponent(accountId)}/campaigns`, { campaign_ids: batch.join(","), with_deleted: true, with_draft: true }, counter)) {
        const id = String(c?.id ?? "");
        const created = Date.parse(String(c?.created_at ?? ""));
        if (batch.includes(id) && Number.isFinite(created)) campaigns.set(id, { created: floorHour(created), currency: typeof c?.currency === "string" ? c.currency : null });
      }
    }
    const totals = new Map<string, Sums>();
    for (const id of campaigns.keys()) totals.set(id, { spend: 0, impressions: 0, urlClicks: 0, engagements: 0 });
    // Active periods per campaign: the time ranges each campaign's metric changes apply to.
    const spans = new Map<string, { start: number; end: number; placements: string[] }>();
    for (const batch of chunk([...campaigns.keys()], MAX_CAMPAIGN_IDS)) {
      const from = Math.min(...batch.map((id) => campaigns.get(id)!.created));
      if (from >= nowHour) continue;
      // unconfirmed: the documentation states no maximum range for active_entities; the whole lifetime is asked at once.
      const b = await getJson(ctx, token, `${API}/stats/accounts/${encodeURIComponent(accountId)}/active_entities`, { entity: "CAMPAIGN", campaign_ids: batch.join(","), start_time: iso(from), end_time: iso(nowHour) }, counter);
      for (const e of (b?.data ?? []) as any[]) {
        const id = String(e?.entity_id ?? "");
        const c = campaigns.get(id);
        if (!c) continue;
        const s = Math.max(c.created, floorHour(Date.parse(String(e?.activity_start_time))));
        const en = Math.min(nowHour, ceilHour(Date.parse(String(e?.activity_end_time))));
        if (!Number.isFinite(s) || !Number.isFinite(en) || en <= s) continue;
        const placements = ((e?.placements ?? []) as unknown[]).map(String).filter((p) => (PLACEMENTS as readonly string[]).includes(p));
        const prev = spans.get(id);
        spans.set(id, prev ? { start: Math.min(prev.start, s), end: Math.max(prev.end, en), placements: [...new Set([...prev.placements, ...placements])] } : { start: s, end: en, placements });
      }
    }
    // 7-day chunks on one grid so campaigns that share a chunk and placement share a request (up to 20 ids).
    if (spans.size) {
      const origin = Math.min(...[...spans.values()].map((s) => s.start));
      const groups = new Map<string, { start: number; end: number; placement: string; ids: string[] }>();
      for (const [id, span] of spans) {
        for (let k = Math.floor((span.start - origin) / MAX_RANGE_MS); origin + k * MAX_RANGE_MS < span.end; k++) {
          const start = origin + k * MAX_RANGE_MS;
          const end = Math.min(start + MAX_RANGE_MS, nowHour);
          for (const placement of span.placements) {
            const key = `${k}|${placement}`;
            const g = groups.get(key) ?? { start, end, placement, ids: [] };
            g.ids.push(id);
            groups.set(key, g);
          }
        }
      }
      for (const g of groups.values()) {
        for (const ids20 of chunk(g.ids, MAX_ENTITY_IDS)) {
          for (const row of await stats(ctx, token, accountId, { entity: "CAMPAIGN", ids: ids20, start: g.start, end: g.end, granularity: "TOTAL", placement: g.placement }, counter)) {
            const t = totals.get(String(row?.id ?? ""));
            if (!t) continue;
            for (const seg of (row?.id_data ?? []) as any[]) {
              const m = seg?.metrics ?? {};
              t.spend += sumArr(m.billed_charge_local_micro);
              t.impressions += sumArr(m.impressions);
              t.urlClicks += sumArr(m.url_clicks);
              t.engagements += sumArr(m.engagements);
            }
          }
        }
      }
    }
    const observedAt = ctx.now().toISOString();
    const items: MetricItem[] = [];
    for (const id of input.externalIds) {
      const t = totals.get(id);
      const c = campaigns.get(id);
      const v: Record<string, number | null> = t && c ? { spend_minor: microsToMinor(t.spend, currencyExponent(c.currency)), impressions: t.impressions, clicks: t.urlClicks, conversions: null, engagements: t.engagements } : {};
      for (const metric of ["spend_minor", "impressions", "clicks", "conversions", "engagements"]) items.push({ externalId: id, metric, value: v[metric] ?? null, observedAt });
    }
    return { items };
  },

  async probe(ctx, input) {
    const token = await ctx.credential(input.accountId);
    if (!token) return { ok: false, detail: "missing_credential" };
    if (!input.externalAccountId) return { ok: false, detail: "no ads account id" };
    try {
      const a = (await getJson(ctx, token, `${API}/accounts/${encodeURIComponent(input.externalAccountId)}`, {}, { calls: 0 }))?.data ?? {};
      return { ok: true, detail: `ads account ${input.externalAccountId} readable (approval ${String(a.approval_status ?? "unknown")}, time zone ${String(a.timezone ?? "unknown")})` };
    } catch (e) {
      const f = (e as { failure?: FailureInfo }).failure;
      return { ok: false, detail: f ? `${f.class}: ${f.message}` : String((e as Error).message) };
    }
  },
};
