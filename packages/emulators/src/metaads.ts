/**
 * Meta Marketing API (Graph v27.0) emulator for tests and simulation, built from the documented shapes cited in
 * src/providers/metaads/adapter.ts SOURCES (read 2026-12-19). What it implements:
 * - GET /act_{id} (currency, timezone_name, account_status), GET /act_{id}/campaigns (limit, after, paging).
 * - POST /act_{id}/adcreatives, /campaigns, /adsets, /ads: form fields with JSON-encoded objects and arrays;
 *   execution_options ["validate_only"] validates and returns {success:true} without creating; creates return {id}
 *   (campaigns and ad sets {id, success}). X-Client-Idempotent-Key (1–128 of [A-Za-z0-9_-]) replays the original
 *   response for 7 days; the same key with a different request is error 100/1349016.
 * - Documented validation: special_ad_categories required; status ACTIVE or PAUSED on create; budget at campaign or ad
 *   set level, not both; is_adset_budget_sharing_enabled required when the budget is at ad set level; lifetime_budget
 *   needs end_time; targeting countries required; bid_amount required for bid-cap and cost-cap strategies; EU targeting
 *   needs dsa_payor (3858079) and dsa_beneficiary (3858081); lowering a budget below 110% of the amount spent is
 *   refused.
 * - GET /{id} (campaign, ad set, ad, creative) with fields; POST /{id} updates (status, budgets); GET /{campaign}/adsets
 *   and /{campaign}/ads; GET /{id}/insights and /act_{id}/insights (date_preset, time_range, level, filtering) with
 *   spend as a decimal string in the account currency and counts as strings.
 * - Errors as {error:{message,type,code,error_subcode,fbtrace_id}}: 190 for an unknown token, 200 for an account the
 *   token cannot manage, 100/33 for an unknown object, 17 with X-Business-Use-Case-Usage and X-Ad-Account-Usage
 *   headers when throttled, 613/4841018 for a second edit within 30 seconds when enforceEditInterval is on.
 * Effective status of an ad is derived: CAMPAIGN_PAUSED / ADSET_PAUSED under a paused parent, otherwise its review
 * state (PENDING_REVIEW until setAdReview).
 */
import { bearer, json, type EmulatedRequest, type EmulatedResponse } from "./router";

export interface MetaAccount { id: string; currency: string; timezoneName: string; accountStatus: number }
export interface MetaCampaign { id: string; accountId: string; name: string; objective: string; status: string; specialAdCategories: string[]; buyingType: string; dailyBudget: number | null; lifetimeBudget: number | null; sharing: boolean | null; bidStrategy: string | null; lastEdit: number }
export interface MetaAdSet { id: string; accountId: string; campaignId: string; name: string; status: string; lifetimeBudget: number | null; dailyBudget: number | null; startTime: number | null; endTime: number | null; bidStrategy: string | null; bidAmount: number | null; billingEvent: string; optimizationGoal: string; targeting: any; dsaPayor: string | null; dsaBeneficiary: string | null; lastEdit: number }
export interface MetaCreative { id: string; accountId: string; name: string; objectStorySpec: any; degreesOfFreedomSpec: any }
export interface MetaAd { id: string; accountId: string; adsetId: string; campaignId: string; name: string; status: string; creativeId: string; review: string }
export interface MetaInsightRow { campaignId: string; adsetId: string | null; date: string; spendMinor: number; impressions: number; clicks: number; linkClicks: number }

export interface MetaAdsEmulator {
  host: string;
  handle: (req: EmulatedRequest) => EmulatedResponse;
  accounts: Map<string, MetaAccount>;
  campaigns: Map<string, MetaCampaign>;
  adsets: Map<string, MetaAdSet>;
  creatives: Map<string, MetaCreative>;
  ads: Map<string, MetaAd>;
  insights: MetaInsightRow[];
  /** Idempotency-key replays answered from the store. */
  replays: number;
  addAccount(a: { id: string; currency: string; timezoneName?: string; accountStatus?: number }): void;
  grant(token: string, accountId: string): void;
  seedCampaign(c: { accountId: string; name: string; status?: string; lifetimeBudget?: number | null; dailyBudget?: number | null; sharing?: boolean; adSets?: Array<{ lifetimeBudget?: number | null; dailyBudget?: number | null }> }): { campaign: MetaCampaign; adSets: MetaAdSet[] };
  addInsights(r: Partial<MetaInsightRow> & { campaignId: string; date: string; spendMinor: number }): void;
  setAdReview(campaignId: string, review: "ACTIVE" | "PENDING_REVIEW" | "DISAPPROVED" | "WITH_ISSUES"): void;
  /** Called when an object is created; tests use it to make the platform store something different. */
  tamper: ((kind: "campaign" | "adset" | "ad", obj: any) => void) | null;
  throttle(times: number, opts?: { code?: number; subcode?: number; regainMinutes?: number; resetSeconds?: number }): void;
  /** Enforce "one edit per object every 30 seconds" (613/4841018), counting creation as an edit. */
  enforceEditInterval: boolean;
  pageSize: number;
}

let trace = 0;
export function metaError(status: number, code: number, message: string, opts: { subcode?: number; type?: string; headers?: Record<string, string> } = {}): EmulatedResponse {
  const error: Record<string, unknown> = { message, type: opts.type ?? "OAuthException", code, fbtrace_id: `emu${(trace += 1)}` };
  if (opts.subcode !== undefined) error.error_subcode = opts.subcode;
  return json(status, { error }, opts.headers ?? {});
}

const OBJECTIVES = new Set(["OUTCOME_AWARENESS", "OUTCOME_ENGAGEMENT", "OUTCOME_LEADS", "OUTCOME_SALES", "OUTCOME_TRAFFIC", "OUTCOME_APP_PROMOTION"]);
const EU = new Set(["AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE"]);
/** account_id on objects is the numeric id, without the act_ prefix. */
const numeric = (accountId: string) => accountId.replace(/^act_/, "");
const exponent = (currency: string) => new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;

function parseValue(v: unknown): any {
  if (typeof v !== "string") return v;
  const t = v.trim();
  if (/^[[{]/.test(t)) {
    try {
      return JSON.parse(t);
    } catch {
      return v;
    }
  }
  return v;
}

/** Seconds since epoch from a Graph time parameter (UNIX seconds or "2015-03-12 23:59:59-07:00"). */
function timeParam(v: unknown): number | null {
  if (v === undefined || v === null || v === "") return null;
  if (/^\d+$/.test(String(v))) return Number(v);
  const t = Date.parse(String(v).replace(" ", "T"));
  return Number.isFinite(t) ? Math.floor(t / 1000) : null;
}
const iso = (s: number | null) => (s === null ? undefined : new Date(s * 1000).toISOString().replace(".000Z", "+0000"));

export function createMetaAdsEmulator(opts: { now: () => Date; host?: string }): MetaAdsEmulator {
  const host = opts.host ?? "metaads.emulator.local";
  const accounts = new Map<string, MetaAccount>();
  const access = new Map<string, Set<string>>();
  const campaigns = new Map<string, MetaCampaign>();
  const adsets = new Map<string, MetaAdSet>();
  const creatives = new Map<string, MetaCreative>();
  const ads = new Map<string, MetaAd>();
  const insights: MetaInsightRow[] = [];
  const idem = new Map<string, { body: string; response: EmulatedResponse; at: number }>();
  let nextId = 120_000_000_000_000;
  let throttled = { left: 0, code: 17, subcode: 2446079, regainMinutes: 5, resetSeconds: 300 };
  const newId = () => String(nextId++);
  const nowS = () => Math.floor(opts.now().getTime() / 1000);

  const tokenAccounts = (token: string | null) => (token ? access.get(token) ?? null : null);

  // ---------------------------------------------------------------------------------------------------------------
  // Views.
  // ---------------------------------------------------------------------------------------------------------------

  const campaignView = (c: MetaCampaign): Record<string, unknown> => ({
    id: c.id, name: c.name, status: c.status, configured_status: c.status, effective_status: c.status, objective: c.objective, special_ad_categories: c.specialAdCategories,
    ...(c.dailyBudget !== null ? { daily_budget: String(c.dailyBudget) } : {}), ...(c.lifetimeBudget !== null ? { lifetime_budget: String(c.lifetimeBudget) } : {}),
    ...(c.sharing !== null ? { is_adset_budget_sharing_enabled: c.sharing } : {}), buying_type: c.buyingType, ...(c.bidStrategy ? { bid_strategy: c.bidStrategy } : {}), account_id: numeric(c.accountId),
  });
  const adSetView = (a: MetaAdSet): Record<string, unknown> => {
    const parent = campaigns.get(a.campaignId);
    return {
      id: a.id, name: a.name, campaign_id: a.campaignId, account_id: numeric(a.accountId), status: a.status, effective_status: parent?.status === "PAUSED" ? "CAMPAIGN_PAUSED" : a.status,
      ...(a.lifetimeBudget !== null ? { lifetime_budget: String(a.lifetimeBudget) } : {}), ...(a.dailyBudget !== null ? { daily_budget: String(a.dailyBudget) } : {}),
      start_time: iso(a.startTime), end_time: iso(a.endTime), ...(a.bidStrategy ? { bid_strategy: a.bidStrategy } : {}), ...(a.bidAmount !== null ? { bid_amount: a.bidAmount } : {}),
      billing_event: a.billingEvent, optimization_goal: a.optimizationGoal, targeting: a.targeting, ...(a.dsaPayor ? { dsa_payor: a.dsaPayor } : {}), ...(a.dsaBeneficiary ? { dsa_beneficiary: a.dsaBeneficiary } : {}),
    };
  };
  const adEffective = (a: MetaAd) => {
    if (a.status === "PAUSED") return "PAUSED";
    if (a.review === "DISAPPROVED" || a.review === "WITH_ISSUES") return a.review;
    if (campaigns.get(a.campaignId)?.status === "PAUSED") return "CAMPAIGN_PAUSED";
    if (adsets.get(a.adsetId)?.status === "PAUSED") return "ADSET_PAUSED";
    return a.review;
  };
  const adView = (a: MetaAd): Record<string, unknown> => ({ id: a.id, name: a.name, adset_id: a.adsetId, campaign_id: a.campaignId, account_id: numeric(a.accountId), status: a.status, configured_status: a.status, effective_status: adEffective(a), creative: { id: a.creativeId } });
  const creativeView = (c: MetaCreative): Record<string, unknown> => ({ id: c.id, name: c.name, object_story_spec: c.objectStorySpec, degrees_of_freedom_spec: c.degreesOfFreedomSpec, account_id: numeric(c.accountId) });

  const pick = (obj: Record<string, unknown>, fields: string | null) => {
    if (!fields) return { id: obj.id };
    const out: Record<string, unknown> = {};
    for (const f of fields.split(",").map((s) => s.trim())) if (obj[f] !== undefined) out[f] = obj[f];
    return out;
  };

  function page(items: unknown[], req: EmulatedRequest): EmulatedResponse {
    const limit = Math.min(Number(req.url.searchParams.get("limit") ?? api.pageSize) || api.pageSize, api.pageSize);
    const after = req.url.searchParams.get("after");
    const start = after ? Number(Buffer.from(after, "base64url").toString()) : 0;
    if (!Number.isInteger(start) || start < 0) return metaError(400, 100, "(#100) Invalid cursor");
    const slice = items.slice(start, start + limit);
    const end = start + slice.length;
    const paging: Record<string, unknown> = { cursors: { before: Buffer.from(String(start)).toString("base64url"), after: Buffer.from(String(end)).toString("base64url") } };
    if (end < items.length) {
      const next = new URL(req.url);
      next.searchParams.set("after", Buffer.from(String(end)).toString("base64url"));
      paging.next = next.toString();
    }
    return json(200, { data: slice, paging });
  }

  function insightRows(rows: MetaInsightRow[], req: EmulatedRequest, currency: string, level: "campaign" | "adset" | "account", byCampaign: boolean): Record<string, unknown>[] {
    const preset = req.url.searchParams.get("date_preset");
    const range = parseValue(req.url.searchParams.get("time_range") ?? "");
    const today = opts.now().toISOString().slice(0, 10);
    const inWindow = (d: string) => (range && typeof range === "object" ? d >= range.since && d <= range.until : preset === "today" ? d === today : true);
    const filtering = parseValue(req.url.searchParams.get("filtering") ?? "");
    const ids: string[] | null = Array.isArray(filtering) ? (filtering.find((f: any) => f.field === "campaign.id" && f.operator === "IN")?.value ?? null) : null;
    const kept = rows.filter((r) => inWindow(r.date) && (!ids || ids.includes(r.campaignId)));
    const groups = new Map<string, MetaInsightRow[]>();
    for (const r of kept) groups.set(byCampaign ? r.campaignId : "all", [...(groups.get(byCampaign ? r.campaignId : "all") ?? []), r]);
    const exp = exponent(currency);
    return [...groups.entries()].map(([key, g]) => {
      const sum = (k: "spendMinor" | "impressions" | "clicks" | "linkClicks") => g.reduce((a, r) => a + r[k], 0);
      return {
        ...(byCampaign && level === "campaign" ? { campaign_id: key, campaign_name: campaigns.get(key)?.name ?? "" } : {}),
        spend: (sum("spendMinor") / 10 ** exp).toFixed(exp),
        impressions: String(sum("impressions")),
        clicks: String(sum("clicks")),
        actions: [{ action_type: "link_click", value: String(sum("linkClicks")) }],
        account_currency: currency,
        date_start: g.map((r) => r.date).sort()[0],
        date_stop: g.map((r) => r.date).sort().at(-1),
      };
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Creates.
  // ---------------------------------------------------------------------------------------------------------------

  type Out = EmulatedResponse;
  const bad = (message: string, subcode?: number) => metaError(400, 100, `(#100) ${message}`, { subcode, type: "OAuthException" });

  function createCampaign(acct: MetaAccount, f: Record<string, any>, commit: boolean): Out {
    if (!f.name) return bad("The parameter name is required");
    if (!OBJECTIVES.has(String(f.objective))) return bad("Param objective must be one of the documented objectives");
    if (f.special_ad_categories === undefined) return bad("The parameter special_ad_categories is required");
    if (!["ACTIVE", "PAUSED"].includes(String(f.status ?? "ACTIVE"))) return bad("Only ACTIVE and PAUSED are valid during creation");
    const daily = f.daily_budget !== undefined ? Number(f.daily_budget) : null;
    const lifetime = f.lifetime_budget !== undefined ? Number(f.lifetime_budget) : null;
    const sharing = f.is_adset_budget_sharing_enabled === undefined ? null : String(f.is_adset_budget_sharing_enabled) === "true";
    if (daily === null && lifetime === null && sharing === null) return bad("is_adset_budget_sharing_enabled is required when the budget is set at ad set level");
    if (!commit) return json(200, { success: true });
    const c: MetaCampaign = { id: newId(), accountId: acct.id, name: String(f.name), objective: String(f.objective), status: String(f.status ?? "ACTIVE"), specialAdCategories: Array.isArray(f.special_ad_categories) ? f.special_ad_categories.map(String) : [], buyingType: String(f.buying_type ?? "AUCTION"), dailyBudget: daily, lifetimeBudget: lifetime, sharing, bidStrategy: f.bid_strategy ?? null, lastEdit: nowS() };
    campaigns.set(c.id, c);
    api.tamper?.("campaign", c);
    return json(200, { id: c.id, success: true });
  }

  function createAdSet(acct: MetaAccount, f: Record<string, any>, commit: boolean): Out {
    const parent = campaigns.get(String(f.campaign_id ?? ""));
    if (!parent || parent.accountId !== acct.id) return bad("Param campaign_id must be a campaign of this ad account");
    if (!f.name) return bad("The parameter name is required");
    if (!["ACTIVE", "PAUSED"].includes(String(f.status ?? "ACTIVE"))) return bad("Only ACTIVE and PAUSED are valid during creation");
    const lifetime = f.lifetime_budget !== undefined ? Number(f.lifetime_budget) : null;
    const daily = f.daily_budget !== undefined ? Number(f.daily_budget) : null;
    const cbo = parent.dailyBudget !== null || parent.lifetimeBudget !== null;
    if (cbo && (lifetime !== null || daily !== null)) return bad("Budget is set at campaign level; an ad set budget cannot also be set");
    if (!cbo && lifetime === null && daily === null) return bad("An ad set budget is required when the campaign has no budget");
    const end = timeParam(f.end_time);
    if (lifetime !== null && end === null) return bad("end_time is required when lifetime_budget is specified");
    const countries = f.targeting?.geo_locations?.countries;
    if (!Array.isArray(countries) || !countries.length) return bad("targeting countries is required");
    if (!f.billing_event || !f.optimization_goal) return bad("billing_event and optimization_goal are required");
    if (["LOWEST_COST_WITH_BID_CAP", "COST_CAP"].includes(String(f.bid_strategy)) && f.bid_amount === undefined) return bad("bid_amount is required for this bid strategy");
    if (countries.some((c: string) => EU.has(c))) {
      if (!f.dsa_payor) return bad("Missing payor for ad sets targeting the EU", 3858079);
      if (!f.dsa_beneficiary) return bad("Missing beneficiary for ad sets targeting the EU", 3858081);
    }
    if (!commit) return json(200, { success: true });
    const a: MetaAdSet = { id: newId(), accountId: acct.id, campaignId: parent.id, name: String(f.name), status: String(f.status ?? "ACTIVE"), lifetimeBudget: lifetime, dailyBudget: daily, startTime: timeParam(f.start_time) ?? nowS(), endTime: end, bidStrategy: f.bid_strategy ?? "LOWEST_COST_WITHOUT_CAP", bidAmount: f.bid_amount !== undefined ? Number(f.bid_amount) : null, billingEvent: String(f.billing_event), optimizationGoal: String(f.optimization_goal), targeting: structuredClone(f.targeting), dsaPayor: f.dsa_payor ?? null, dsaBeneficiary: f.dsa_beneficiary ?? null, lastEdit: nowS() };
    adsets.set(a.id, a);
    api.tamper?.("adset", a);
    return json(200, { id: a.id, success: true });
  }

  function createCreative(acct: MetaAccount, f: Record<string, any>, commit: boolean): Out {
    const spec = f.object_story_spec;
    if (!spec?.page_id) return bad("object_story_spec page_id is required");
    if (!spec?.link_data?.link) return bad("link_data link is required");
    if (!commit) return json(200, { success: true });
    const c: MetaCreative = { id: newId(), accountId: acct.id, name: String(f.name ?? ""), objectStorySpec: spec, degreesOfFreedomSpec: f.degrees_of_freedom_spec ?? null };
    creatives.set(c.id, c);
    return json(200, { id: c.id });
  }

  function createAd(acct: MetaAccount, f: Record<string, any>, commit: boolean): Out {
    const set = adsets.get(String(f.adset_id ?? ""));
    if (!set || set.accountId !== acct.id) return bad("Param adset_id must be an ad set of this ad account");
    const creativeId = String(f.creative?.creative_id ?? "");
    if (!creatives.has(creativeId)) return bad("creative_id must be a creative of this ad account");
    if (!["ACTIVE", "PAUSED"].includes(String(f.status ?? "ACTIVE"))) return bad("Only ACTIVE and PAUSED are valid during creation");
    if (!commit) return json(200, { success: true });
    const a: MetaAd = { id: newId(), accountId: acct.id, adsetId: set.id, campaignId: set.campaignId, name: String(f.name ?? ""), status: String(f.status ?? "ACTIVE"), creativeId, review: "PENDING_REVIEW" };
    ads.set(a.id, a);
    api.tamper?.("ad", a);
    return json(200, { id: a.id });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Updates.
  // ---------------------------------------------------------------------------------------------------------------

  function spentMinor(campaignId: string, adsetId: string | null): number {
    return insights.filter((r) => r.campaignId === campaignId && (!adsetId || r.adsetId === adsetId || r.adsetId === null)).reduce((a, r) => a + r.spendMinor, 0);
  }

  function update(id: string, f: Record<string, any>): Out {
    const c = campaigns.get(id);
    const a = adsets.get(id);
    const ad = ads.get(id);
    const obj = c ?? a;
    if (api.enforceEditInterval && obj && nowS() - obj.lastEdit < 30) return metaError(400, 613, "(#613) Calls to this api have exceeded the rate limit: one edit per object every 30 seconds", { subcode: 4841018 });
    if (f.status !== undefined && !["ACTIVE", "PAUSED", "DELETED", "ARCHIVED"].includes(String(f.status))) return bad("Invalid status");
    for (const k of ["lifetime_budget", "daily_budget"] as const) {
      if (f[k] === undefined) continue;
      if (!obj) return bad(`${k} cannot be set on this object`);
      const v = Number(f[k]);
      const cur = k === "lifetime_budget" ? obj.lifetimeBudget : obj.dailyBudget;
      if (cur === null) return bad(`${k} is not the budget type of this object`);
      const spent = c ? spentMinor(c.id, null) : spentMinor(a!.campaignId, a!.id);
      if (v < cur && v < Math.ceil(spent * 1.1)) return bad("When lowering a budget, the new value must be at least 10% greater than the current amount spent already");
    }
    if (c) {
      if (f.status !== undefined) c.status = String(f.status);
      if (f.lifetime_budget !== undefined) c.lifetimeBudget = Number(f.lifetime_budget);
      if (f.daily_budget !== undefined) c.dailyBudget = Number(f.daily_budget);
      c.lastEdit = nowS();
    } else if (a) {
      if (f.status !== undefined) a.status = String(f.status);
      if (f.lifetime_budget !== undefined) a.lifetimeBudget = Number(f.lifetime_budget);
      if (f.daily_budget !== undefined) a.dailyBudget = Number(f.daily_budget);
      a.lastEdit = nowS();
    } else if (ad) {
      if (f.status !== undefined) ad.status = String(f.status);
    } else return metaError(400, 100, `Unsupported post request. Object with ID '${id}' does not exist`, { subcode: 33, type: "GraphMethodException" });
    return json(200, { success: true });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Router.
  // ---------------------------------------------------------------------------------------------------------------

  const ownerOf = (id: string): string | null => campaigns.get(id)?.accountId ?? adsets.get(id)?.accountId ?? ads.get(id)?.accountId ?? creatives.get(id)?.accountId ?? null;

  const handle = (req: EmulatedRequest): EmulatedResponse => {
    if (throttled.left > 0) {
      throttled.left--;
      return metaError(400, throttled.code, "(#17) User request limit reached", {
        subcode: throttled.subcode,
        headers: {
          "x-business-use-case-usage": JSON.stringify({ emu: [{ type: "ads_management", call_count: 100, total_cputime: 100, total_time: 100, estimated_time_to_regain_access: throttled.regainMinutes }] }),
          "x-ad-account-usage": JSON.stringify({ acc_id_util_pct: 100, reset_time_duration: throttled.resetSeconds, ads_api_access_tier: "development_access" }),
        },
      });
    }
    const mine = tokenAccounts(bearer(req));
    if (!mine) return metaError(400, 190, "Invalid OAuth access token - Cannot parse access token");
    const path = req.url.pathname.replace(/^\/v\d+\.\d+/, "");
    const parts = path.split("/").filter(Boolean);
    const fields = req.url.searchParams.get("fields");
    const form: Record<string, any> = req.body && typeof req.body === "object" ? Object.fromEntries(Object.entries(req.body).map(([k, v]) => [k, parseValue(v)])) : {};

    // Ad account and its edges.
    if (parts[0]?.startsWith("act_")) {
      const acct = accounts.get(parts[0]);
      if (!acct) return metaError(400, 100, `Unsupported get request. Object with ID '${parts[0]}' does not exist`, { subcode: 33, type: "GraphMethodException" });
      if (!mine.has(acct.id)) return metaError(403, 200, "(#200) Ad account owner has NOT grant ads_management or ads_read permission");
      const edge = parts[1];
      if (req.method === "GET" && !edge) return json(200, pick({ id: acct.id, account_id: acct.id.replace("act_", ""), currency: acct.currency, timezone_name: acct.timezoneName, account_status: acct.accountStatus }, fields));
      if (req.method === "GET" && edge === "campaigns") return page([...campaigns.values()].filter((c) => c.accountId === acct.id).map((c) => pick(campaignView(c), fields)), req);
      if (req.method === "GET" && edge === "insights") {
        const level = (req.url.searchParams.get("level") ?? "account") as "campaign" | "account";
        return page(insightRows(insights.filter((r) => campaigns.get(r.campaignId)?.accountId === acct.id), req, acct.currency, level, level === "campaign"), req);
      }
      if (req.method === "POST" && edge && ["campaigns", "adsets", "adcreatives", "ads"].includes(edge)) {
        const validateOnly = Array.isArray(form.execution_options) && form.execution_options.includes("validate_only");
        const key = req.headers.get("x-client-idempotent-key");
        if (key !== null && !/^[A-Za-z0-9_-]{1,128}$/.test(key)) return bad("Invalid idempotency key");
        const storeKey = key ? `${acct.id}/${edge}/${key}` : null;
        const prior = storeKey ? idem.get(storeKey) : undefined;
        if (prior && nowS() - prior.at < 7 * 86_400) {
          if (prior.body !== req.rawBody) return metaError(400, 100, "(#100) The idempotency key was used with a different request", { subcode: 1349016 });
          api.replays++;
          return prior.response;
        }
        const fn = edge === "campaigns" ? createCampaign : edge === "adsets" ? createAdSet : edge === "adcreatives" ? createCreative : createAd;
        const res = fn(acct, form, !validateOnly);
        if (storeKey && !validateOnly && res.status === 200) idem.set(storeKey, { body: req.rawBody ?? "", response: res, at: nowS() });
        return res;
      }
      return metaError(400, 100, `(#100) Unsupported ${req.method} on ${path}`);
    }

    // Objects and their edges.
    const id = parts[0] ?? "";
    const owner = ownerOf(id);
    if (!owner) return metaError(400, 100, `Unsupported request. Object with ID '${id}' does not exist, cannot be loaded due to missing permissions, or does not support this operation.`, { subcode: 33, type: "GraphMethodException" });
    if (!mine.has(owner)) return metaError(403, 200, "(#200) The user does not have permission to manage this object");
    const edge = parts[1];
    if (req.method === "POST" && !edge) return update(id, form);
    if (req.method !== "GET") return metaError(400, 100, `(#100) Unsupported ${req.method}`);
    if (!edge) {
      const view = campaigns.has(id) ? campaignView(campaigns.get(id)!) : adsets.has(id) ? adSetView(adsets.get(id)!) : ads.has(id) ? adView(ads.get(id)!) : creativeView(creatives.get(id)!);
      return json(200, pick(view, fields));
    }
    if (edge === "adsets" && campaigns.has(id)) return page([...adsets.values()].filter((a) => a.campaignId === id).map((a) => pick(adSetView(a), fields)), req);
    if (edge === "ads" && campaigns.has(id)) return page([...ads.values()].filter((a) => a.campaignId === id).map((a) => pick(adView(a), fields)), req);
    if (edge === "insights") {
      const currency = accounts.get(owner)!.currency;
      const rows = campaigns.has(id) ? insights.filter((r) => r.campaignId === id) : adsets.has(id) ? insights.filter((r) => r.adsetId === id) : [];
      return page(insightRows(rows, req, currency, campaigns.has(id) ? "campaign" : "adset", false), req);
    }
    return metaError(400, 100, `(#100) Unknown edge ${edge}`);
  };

  const api: MetaAdsEmulator = {
    host, handle, accounts, campaigns, adsets, creatives, ads, insights, replays: 0,
    addAccount: (a) => void accounts.set(a.id, { id: a.id, currency: a.currency, timezoneName: a.timezoneName ?? "America/Los_Angeles", accountStatus: a.accountStatus ?? 1 }),
    grant: (token, accountId) => void access.set(token, new Set([...(access.get(token) ?? []), accountId])),
    seedCampaign: (s) => {
      const c: MetaCampaign = { id: newId(), accountId: s.accountId, name: s.name, objective: "OUTCOME_TRAFFIC", status: s.status ?? "ACTIVE", specialAdCategories: [], buyingType: "AUCTION", dailyBudget: s.dailyBudget ?? null, lifetimeBudget: s.lifetimeBudget ?? null, sharing: s.sharing ?? false, bidStrategy: null, lastEdit: 0 };
      campaigns.set(c.id, c);
      const sets = (s.adSets ?? []).map((x) => {
        const a: MetaAdSet = { id: newId(), accountId: s.accountId, campaignId: c.id, name: `${s.name} set`, status: "ACTIVE", lifetimeBudget: x.lifetimeBudget ?? null, dailyBudget: x.dailyBudget ?? null, startTime: 0, endTime: x.lifetimeBudget ? nowS() + 30 * 86_400 : null, bidStrategy: "LOWEST_COST_WITHOUT_CAP", bidAmount: null, billingEvent: "IMPRESSIONS", optimizationGoal: "LINK_CLICKS", targeting: { geo_locations: { countries: ["US"] } }, dsaPayor: null, dsaBeneficiary: null, lastEdit: 0 };
        adsets.set(a.id, a);
        return a;
      });
      return { campaign: c, adSets: sets };
    },
    addInsights: (r) => void insights.push({ adsetId: null, impressions: 0, clicks: 0, linkClicks: 0, ...r }),
    setAdReview: (campaignId, review) => {
      for (const a of ads.values()) if (a.campaignId === campaignId) a.review = review;
    },
    tamper: null,
    throttle: (times, o = {}) => void (throttled = { left: times, code: o.code ?? 17, subcode: o.subcode ?? 2446079, regainMinutes: o.regainMinutes ?? 5, resetSeconds: o.resetSeconds ?? 300 }),
    enforceEditInterval: false,
    pageSize: 100,
  };
  return api;
}
