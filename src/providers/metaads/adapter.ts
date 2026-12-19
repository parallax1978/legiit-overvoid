/**
 * Meta Marketing API adapter (Graph API v27.0) for paid campaigns on Facebook and Instagram. Written against the
 * first-party documentation on developers.facebook.com, read 2026-12-19; every fact used here is cited in SOURCES.
 *
 * Version: v27.0 is the latest Marketing API version in the changelog (released 2026-11-04). The base URL carries the
 * version (HOSTS in ./index.ts); request paths do not. The host key is "metaads"; "graph" belongs to the organic
 * Facebook adapter.
 *
 * Authentication: the ad account's user or system-user access token with ads_management (and ads_read for reports) in
 * `Authorization: Bearer`. The external account id is the ad account id (act_<id>).
 *
 * Paid rules this adapter enforces (OD-27), in code, before and around every call:
 * - Launch (metaads.campaigns.create) runs only on an execute call the engine makes after the purchase approval was
 *   recorded and consumed. The platform-enforced total is the approved maximum minus the declared reserve
 *   (core/money enforcedCap) and must equal approved.totalBudgetMinor exactly.
 * - The total is enforced by one ad set's lifetime_budget with an end_time: "You won't be charged more than your
 *   lifetime budget for your ad set's results unless you change your delivery settings." The campaign carries no
 *   budget (campaign budget, "Advantage campaign budget", is refused: it distributes the budget across the campaign's
 *   ad sets, so spend could move between approved targeting groups) and is_adset_budget_sharing_enabled is false (ad
 *   set budget sharing lets up to 20% of one ad set's budget go to other ad sets of the campaign).
 * - Order: creative (no spend), then the campaign created PAUSED, then the ad set and the ad (ACTIVE, held by the paused
 *   campaign: "paused campaigns pause their children"). Every create is sent with execution_options validate_only
 *   first, and for real with its own X-Client-Idempotent-Key derived from the action key, so a resent create is
 *   answered with the original object. The campaign, ad set and ad are read back and compared with the approval; only
 *   a matching read-back is enabled (campaign status ACTIVE). Any failure after the campaign exists leaves it PAUSED
 *   and returns `failed` with its id.
 * - Pause and budget reduction touch exactly one campaign named in the payload and listed in managedCampaignIds, on
 *   this ad account. A reduction is refused under ad set budget sharing, lowers only, and never goes below what Meta
 *   accepts: "the new value must be at least 10% greater than the current amount spent already".
 * - Billing, spend-cap, plan and credit operations do not exist in this adapter.
 *
 * Launch request (ExecuteInput.payload, as the paid pipeline builds it):
 *   approved: { totalBudgetMinor, maxTotalMinor, reserveMinor, currency, startsAt, endsAt, sharedBudget: false,
 *               portfolioBidding: false, bidding: { strategy, maxCpcMinor? }, placements: { platforms[] },
 *               locations: ISO country codes }
 *   campaign: { objective, destination, creative: { headline, text, descriptions[] }, targeting: { languages[] } }
 *   metaAds: { pageId (required), objective?, specialAdCategories?, optimizationGoal?, billingEvent?, callToAction?,
 *              picture?, imageHash?, advantageAudience?: 0 | 1, creativeFeaturesOptIn?: string[], locales?: number[],
 *              dsaPayor?, dsaBeneficiary?, campaignBudget?: true (refused) }
 * Pause request: { campaignId, managedCampaignIds }. Reduce request: { campaignId, managedCampaignIds, newAmountMinor,
 *   currency, adSetId? }.
 */
import type { FailureInfo } from "../../core/recovery";
import { enforcedCap } from "../../core/money";
import { failureOf, missingCredential, okResponse, redact, request, sha256Hex, statusOf, summarise, type HttpResult } from "../http";
import type { DiscoveryItem, ExecuteResult, MetricItem, OperationSpec, ProviderAdapter, ProviderContext, ReadResult, ReconcileResult, Restriction } from "../types";

const READ_AT = "2026-12-19";
export const META_MARKETING_API_VERSION = "v27.0";
export const SOURCES = {
  changelog: "https://developers.facebook.com/docs/marketing-api/marketing-api-changelog",
  v27: "https://developers.facebook.com/blog/post/2026/11/04/introducing-graph-api-v27-and-marketing-api-v27/",
  v24: "https://developers.facebook.com/documentation/ads-commerce/marketing-api/marketing-api-changelog/version24.0",
  campaign: "https://developers.facebook.com/documentation/ads-commerce/marketing-api/reference/ad-campaign-group",
  adSet: "https://developers.facebook.com/documentation/ads-commerce/marketing-api/reference/ad-campaign",
  ad: "https://developers.facebook.com/documentation/ads-commerce/marketing-api/reference/adgroup.md",
  createCreative: "https://developers.facebook.com/documentation/ads-commerce/marketing-api/get-started/basic-ad-creation/create-an-ad-creative",
  callToAction: "https://developers.facebook.com/docs/marketing-api/reference/ad-creative-link-data-call-to-action/",
  advantageCreative: "https://developers.facebook.com/documentation/ads-commerce/marketing-api/creative/advantage-creative/get-started.md",
  advantageAudience: "https://developers.facebook.com/documentation/ads-commerce/marketing-api/audiences/reference/targeting-expansion/advantage-audience",
  budgets: "https://developers.facebook.com/documentation/ads-commerce/marketing-api/bidding/overview/budgets.md",
  idempotency: "https://developers.facebook.com/documentation/ads-commerce/marketing-api/idempotent-requests",
  insights: "https://developers.facebook.com/documentation/ads-commerce/marketing-api/insights.md",
  accountInsights: "https://developers.facebook.com/documentation/ads-commerce/marketing-api/reference/ad-account/insights",
  campaignInsights: "https://developers.facebook.com/documentation/ads-commerce/marketing-api/reference/ad-campaign-group/insights",
  adAccount: "https://developers.facebook.com/documentation/ads-commerce/marketing-api/reference/ad-account.md",
  accountCampaigns: "https://developers.facebook.com/documentation/ads-commerce/marketing-api/reference/ad-account/campaigns.md",
  rateLimiting: "https://developers.facebook.com/documentation/ads-commerce/marketing-api/overview/rate-limiting.md",
  authorization: "https://developers.facebook.com/documentation/ads-commerce/marketing-api/get-started/authorization.md",
  graphErrors: "https://developers.facebook.com/docs/graph-api/guides/error-handling",
  bearer: "https://developers.facebook.com/documentation/business-messaging/whatsapp/access-tokens",
} as const;
const src = (url: string) => ({ url, readAt: READ_AT });
const API = `https://graph.facebook.com/${META_MARKETING_API_VERSION}`;

export const OP_CREATE = "metaads.campaigns.create";
export const OP_PAUSE = "metaads.campaigns.pause";
export const OP_REDUCE = "metaads.budgets.reduce";
export const OP_INSIGHTS = "metaads.insights.read";
const HOST = "metaads";

/** Objectives accepted on create (ODAX). Overvoid's "qualified_visits" maps to OUTCOME_TRAFFIC. */
const OBJECTIVES = new Set(["OUTCOME_AWARENESS", "OUTCOME_ENGAGEMENT", "OUTCOME_LEADS", "OUTCOME_SALES", "OUTCOME_TRAFFIC", "OUTCOME_APP_PROMOTION"]);
const SPECIAL_AD_CATEGORIES = new Set(["NONE", "EMPLOYMENT", "HOUSING", "CREDIT", "ISSUES_ELECTIONS_POLITICS", "ONLINE_GAMBLING_AND_GAMING", "FINANCIAL_PRODUCTS_SERVICES"]);
/** Advantage+ creative features (creative_features_spec keys); all opted out unless the approval opts one in. */
export const CREATIVE_FEATURES = ["adapt_to_placement", "add_text_overlay", "creative_stickers", "description_automation", "enhance_cta", "image_animation", "image_background_gen", "image_brightness_and_contrast", "image_templates", "image_text_translation", "image_touchups", "image_uncrop", "inline_comment", "media_type_automation", "pac_relaxation", "product_extensions", "reveal_details_over_time", "text_optimizations", "text_translation", "translate_voiceover", "video_auto_crop", "video_filtering", "video_uncrop"];
/** EU member states: ad sets targeting them need dsa_payor and dsa_beneficiary (errors 3858079 and 3858081). */
const EU = new Set(["AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE"]);

const ACCESS_CONDITIONS = [
  "The token has ads_management (ads_read for reports). Standard access to these permissions suffices for ad accounts the app's own business owns or is assigned; ads on other businesses' accounts need Advanced access through App Review.",
  "Marketing API Access Tier: Limited (the default, for development, lower rate limits) or Full (granted after 500 Marketing API calls in 15 days with an error rate under 15%).",
  "Business verification is required for some data and features; system users are limited to 1 (+1 admin) on Limited and 10 (+1 admin) on Full.",
];
const R_LAUNCH: Restriction = {
  summary: "Campaign, ad set, creative and ad creation through the Marketing API are permitted with ads_management. A platform-enforced total exists as an ad set lifetime_budget with an end_time; Overvoid launches one ad set carrying the whole approved total, no campaign budget and no ad set budget sharing.",
  automated: "allowed_with_conditions",
  conditions: [
    ...ACCESS_CONDITIONS,
    "Every launch carries its own recorded purchase approval; the campaign is created PAUSED, read back and compared with the approval before it is set ACTIVE.",
    "special_ad_categories is required on every campaign (NONE when none applies).",
    "lifetime_budget requires end_time; budgets are set at campaign or ad set level, never both; is_adset_budget_sharing_enabled is required when the budget is at ad set level.",
    "Ad sets targeting the EU need dsa_payor and dsa_beneficiary.",
    "Ads go to review (PENDING_REVIEW) before they can deliver.",
    "Advantage+ creative enhancements and Advantage+ audience are set explicitly (opted out unless the approval opts in), so delivered creative and reach match the approval.",
  ],
  sources: [src(SOURCES.campaign), src(SOURCES.adSet), src(SOURCES.ad), src(SOURCES.budgets), src(SOURCES.v24), src(SOURCES.idempotency), src(SOURCES.advantageCreative), src(SOURCES.advantageAudience), src(SOURCES.authorization)],
};
const R_STOP: Restriction = {
  summary: "Status and budget updates on the account's own campaigns and ad sets are permitted with ads_management. Overvoid changes only managed campaigns named in the request, refuses reductions under ad set budget sharing, and never lowers a budget below what Meta accepts (at least 10% above the amount already spent).",
  automated: "allowed_with_conditions",
  conditions: [...ACCESS_CONDITIONS, "Only a campaign listed in managedCampaignIds on this ad account.", "Budget changes are limited (613/1487632: more than 4 budget changes per hour per ad set); one edit per object every 30 seconds (613/4841018)."],
  sources: [src(SOURCES.campaign), src(SOURCES.adSet), src(SOURCES.rateLimiting)],
};
const R_READ: Restriction = {
  summary: "Insights reads are permitted with ads_read on the account's campaigns.",
  automated: "allowed",
  conditions: ["Insights calls have their own throttling (X-FB-Ads-Insights-Throttle) and count toward the ads_insights business use case."],
  sources: [src(SOURCES.insights), src(SOURCES.accountInsights), src(SOURCES.rateLimiting)],
};
const LIMITS_NOTE = "Business use case rate limits by access tier (Limited: lower; Full: higher), reported in X-Business-Use-Case-Usage and X-Ad-Account-Usage; more than 100 create or edit calls per second per app and ad account are refused (613/5044001); one edit per object every 30 seconds (613/4841018); more than 4 budget changes per hour per ad set (613/1487632).";

export const META_ADS_OPERATIONS: OperationSpec[] = [
  {
    id: OP_CREATE, provider: "metaads", channel: "meta_ads", title: "Launch an approved campaign (paused, ad set lifetime budget, read back, then active)",
    spendEffect: "may_commit_or_increase", actionKinds: ["paid_launch"], verification: "provider_read", isRead: false,
    restriction: R_LAUNCH,
    endpoint: { method: "POST", url: `${API}/act_{adAccountId}/campaigns`, docs: SOURCES.campaign },
    limits: { note: LIMITS_NOTE, source: src(SOURCES.rateLimiting) },
  },
  {
    id: OP_PAUSE, provider: "metaads", channel: "meta_ads", title: "Pause one managed campaign",
    spendEffect: "reduce_or_stop", actionKinds: ["paid_pause"], verification: "provider_read", isRead: false,
    restriction: R_STOP,
    endpoint: { method: "POST", url: `${API}/{campaignId}`, docs: SOURCES.campaign },
    limits: { note: LIMITS_NOTE, source: src(SOURCES.rateLimiting) },
  },
  {
    id: OP_REDUCE, provider: "metaads", channel: "meta_ads", title: "Lower the budget of one managed campaign's ad set (or its campaign budget)",
    spendEffect: "reduce_or_stop", actionKinds: ["paid_reduce"], verification: "provider_read", isRead: false,
    restriction: R_STOP,
    endpoint: { method: "POST", url: `${API}/{adSetId}`, docs: SOURCES.adSet },
    limits: { note: LIMITS_NOTE, source: src(SOURCES.rateLimiting) },
  },
  {
    id: OP_INSIGHTS, provider: "metaads", channel: "meta_ads", title: "Campaign spend, impressions, clicks and actions (Insights)",
    spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "metrics",
    restriction: R_READ,
    endpoint: { method: "GET", url: `${API}/act_{adAccountId}/insights`, docs: SOURCES.accountInsights },
    limits: { note: LIMITS_NOTE, source: src(SOURCES.rateLimiting) },
  },
];

// ---------------------------------------------------------------------------------------------------------------
// Errors.
// ---------------------------------------------------------------------------------------------------------------

interface GraphError { code: number; subcode: number | null; message: string }
function graphError(body: any): GraphError | null {
  const e = body?.error;
  if (!e || typeof e !== "object") return null;
  return { code: Number(e.code), subcode: e.error_subcode === undefined || e.error_subcode === null ? null : Number(e.error_subcode), message: redact(String(e.error_user_msg ?? e.message ?? "")).slice(0, 200) };
}

const AUTH_SUBCODES = new Set([458, 459, 460, 463, 464, 467, 492]);
const RATE_CODES = new Set([4, 17, 32, 341, 613, 80000, 80003, 80004, 80014]);

export function refine(status: number, body: any): Partial<FailureInfo> | null {
  const e = graphError(body);
  if (!e) return status === 401 ? { class: "auth_expired", message: "Meta rejected the access token (401)." } : null;
  const tag = `Graph error ${e.code}${e.subcode ? `/${e.subcode}` : ""}: ${e.message}`;
  if (e.code === 190 || e.code === 102 || (e.subcode !== null && AUTH_SUBCODES.has(e.subcode))) return { class: "auth_expired", message: `${tag}. Reconnect the ad account.` };
  if (RATE_CODES.has(e.code)) return { class: "rate_limited", message: tag };
  if (e.code === 10 || (e.code >= 200 && e.code <= 299)) return { class: "setup_required", message: `${tag}. The token lacks ads_management or access to this ad account.` };
  if (e.code === 2635) return { class: "setup_required", message: `${tag}. The API version is no longer supported.` };
  if (e.code === 368) return { class: "hard_refusal", message: `${tag} (temporarily blocked for policy violations).` };
  if (e.code === 2641) return { class: "policy_denial", message: `${tag} (the targeting includes restricted locations).` };
  if (e.subcode === 1349016) return { class: "content_defect", message: `${tag} (the idempotency key was used with a different request).` };
  if (e.code === 1 || e.code === 2) return { class: "transient", message: tag };
  if (e.code === 100 && e.subcode === 33) return { class: "not_found", message: tag };
  return { class: "content_defect", message: tag };
}

/** Seconds until access returns: X-Business-Use-Case-Usage estimated_time_to_regain_access (minutes) and
 * X-Ad-Account-Usage reset_time_duration (seconds); the longest wins. One edit per object every 30 seconds otherwise. */
export function usageResetSeconds(headers: Headers | null, body: any): number | null {
  let wait: number | null = null;
  const take = (s: number) => (wait = Math.max(wait ?? 0, s));
  try {
    const buc = JSON.parse(headers?.get("x-business-use-case-usage") ?? "null") as Record<string, Array<{ estimated_time_to_regain_access?: number }>> | null;
    for (const list of Object.values(buc ?? {})) for (const x of Array.isArray(list) ? list : []) if (typeof x?.estimated_time_to_regain_access === "number" && x.estimated_time_to_regain_access > 0) take(x.estimated_time_to_regain_access * 60);
  } catch {
    /* not JSON */
  }
  try {
    const acct = JSON.parse(headers?.get("x-ad-account-usage") ?? "null") as { reset_time_duration?: number } | null;
    if (typeof acct?.reset_time_duration === "number" && acct.reset_time_duration > 0) take(acct.reset_time_duration);
  } catch {
    /* not JSON */
  }
  if (wait === null && graphError(body)?.subcode === 4841018) take(30);
  return wait;
}

function metaFailure(ctx: ProviderContext, r: HttpResult): FailureInfo {
  const f = failureOf(ctx, r, { refine });
  if (r.kind === "response" && f.class === "rate_limited") {
    const s = usageResetSeconds(r.headers, r.body);
    if (s !== null) f.retryAfterSeconds = s;
  }
  return f;
}
function readFailure(ctx: ProviderContext, r: HttpResult): Error {
  const f = metaFailure(ctx, r);
  return Object.assign(new Error(`metaads read failed: ${f.class}: ${f.message}`), { failure: f });
}

// ---------------------------------------------------------------------------------------------------------------
// Plumbing.
// ---------------------------------------------------------------------------------------------------------------

interface Session { token: string; account: string; accountDigits: string }
const isFailure = (x: unknown): x is FailureInfo => !!x && typeof x === "object" && "class" in x && "message" in x;
const isId = (s: unknown) => /^\d{1,25}$/.test(String(s ?? ""));
const deny = (message: string): FailureInfo => ({ class: "policy_denial", message });
const defect = (message: string): FailureInfo => ({ class: "content_defect", message });

async function session(ctx: ProviderContext, accountId: string, externalAccountId: string): Promise<Session | FailureInfo> {
  const token = await ctx.credential(accountId);
  if (!token) return missingCredential(accountId);
  const digits = String(externalAccountId ?? "").replace(/^act_/, "");
  if (!isId(digits)) return { class: "setup_required", message: "the Meta ad account id must be act_<digits>" };
  return { token, account: `act_${digits}`, accountDigits: digits };
}

const get = (ctx: ProviderContext, s: Session, path: string, query: Record<string, string | number> = {}) => request(ctx, { hostKey: HOST, path, method: "GET", token: s.token, query });
const post = (ctx: ProviderContext, s: Session, path: string, form: Record<string, string>, headers: Record<string, string> = {}) => request(ctx, { hostKey: HOST, path, method: "POST", token: s.token, form, headers });

/** Form value: Graph accepts JSON-encoded arrays and objects in form fields. */
const enc = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));
const formOf = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, enc(v)]));

// ---------------------------------------------------------------------------------------------------------------
// Money and time.
// ---------------------------------------------------------------------------------------------------------------

export function currencyExponent(code: string): number | null {
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency: code }).resolvedOptions().maximumFractionDigits ?? null;
  } catch {
    return null;
  }
}
/** Insights spend is a decimal string in the account currency (e.g. "5339.5"); to minor units. */
export function spendToMinor(spend: unknown, currency: string): number | null {
  const exp = currencyExponent(currency);
  if (exp === null || spend === undefined || spend === null || spend === "") return null;
  const n = Number(spend);
  return Number.isFinite(n) ? Math.round(n * 10 ** exp) : null;
}
/** A Graph time as epoch milliseconds: UNIX seconds or an ISO 8601 string ("2027-01-19T00:00:00+0000"). */
export function graphTimeMs(v: unknown): number | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v === "number" || /^\d+$/.test(String(v))) return Number(v) * 1000;
  const s = String(v).replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}
const int = (v: unknown): number | null => (v === undefined || v === null || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);

// ---------------------------------------------------------------------------------------------------------------
// Launch plan.
// ---------------------------------------------------------------------------------------------------------------

export interface MetaPlan {
  name: string;
  keyBase: string;
  currency: string;
  totalMinor: number;
  startsAt: Date;
  endsAt: Date;
  objective: string;
  specialAdCategories: string[];
  bidStrategy: "LOWEST_COST_WITHOUT_CAP" | "LOWEST_COST_WITH_BID_CAP";
  bidAmountMinor: number | null;
  billingEvent: string;
  optimizationGoal: string;
  countries: string[];
  platforms: string[];
  advantageAudience: 0 | 1;
  locales: number[] | null;
  dsaPayor: string | null;
  dsaBeneficiary: string | null;
  pageId: string;
  link: string;
  headline: string;
  message: string;
  description: string | null;
  callToAction: string;
  picture: string | null;
  imageHash: string | null;
  featuresOptIn: Set<string>;
}

export async function uniqueCampaignName(payload: Record<string, any>, actionKey: string): Promise<string> {
  const raw = String(payload.name ?? payload.campaign?.name ?? payload.campaign?.creative?.headline ?? "Overvoid campaign");
  const base = [...raw].map((ch) => (ch.charCodeAt(0) < 32 ? " " : ch)).join("").replace(/\s+/g, " ").trim().slice(0, 100) || "Overvoid campaign";
  return `${base} [ov-${(await sha256Hex(actionKey)).slice(0, 16)}]`;
}

export async function planLaunch(payload: Record<string, any>, actionKey: string, now: Date, opts: { checkStart?: boolean } = {}): Promise<MetaPlan | FailureInfo> {
  const a = payload.approved;
  const m = payload.metaAds ?? {};
  if (!a || typeof a !== "object") return deny("no approved proposal terms in the launch request");
  if (a.sharedBudget !== false) return deny("the approval must state a non-shared budget (sharedBudget: false)");
  if (a.portfolioBidding !== false || a.bidding?.portfolio === true) return deny("portfolio bidding is refused");
  if (m.campaignBudget === true) return deny("a campaign budget (Advantage campaign budget) distributes spend across ad sets, so spend could move between approved targeting groups; Overvoid sets the total on one ad set");
  let cap: number;
  try {
    cap = enforcedCap(Number(a.maxTotalMinor), Number(a.reserveMinor));
  } catch (e) {
    return deny(`approved maximum and reserve are invalid: ${(e as Error).message}`);
  }
  if (!Number.isInteger(cap) || Number(a.totalBudgetMinor) !== cap) return deny(`the platform-enforced total must be the approved maximum minus the reserve (${cap}); the request says ${a.totalBudgetMinor}`);
  const currency = String(a.currency ?? "").toUpperCase();
  if (currencyExponent(currency) === null) return defect(`unknown currency ${a.currency}`);
  const startsApproved = new Date(String(a.startsAt));
  const endsAt = new Date(String(a.endsAt));
  if (!Number.isFinite(startsApproved.getTime()) || !Number.isFinite(endsAt.getTime())) return defect("approved start and end must be ISO date-times");
  const startsAt = new Date(Math.ceil(Math.max(startsApproved.getTime(), now.getTime() + 60_000) / 1000) * 1000);
  if (opts.checkStart !== false && endsAt.getTime() <= startsAt.getTime() + 3_600_000) return deny("the approved end must be later than the launch");
  const strategy = String(a.bidding?.strategy ?? "");
  const maxCpc = a.bidding?.maxCpcMinor === undefined || a.bidding?.maxCpcMinor === null ? null : Number(a.bidding.maxCpcMinor);
  let bidStrategy: MetaPlan["bidStrategy"];
  if (strategy === "maximize_clicks") bidStrategy = "LOWEST_COST_WITHOUT_CAP";
  else if (strategy === "manual_cpc" && maxCpc !== null && Number.isInteger(maxCpc) && maxCpc > 0) bidStrategy = "LOWEST_COST_WITH_BID_CAP";
  else return defect(`bidding strategy ${strategy || "(none)"} is not one this adapter launches (maximize_clicks, or manual_cpc with maxCpcMinor)`);
  const objective = String(m.objective ?? (payload.campaign?.objective === "qualified_visits" ? "OUTCOME_TRAFFIC" : payload.campaign?.objective ?? ""));
  if (!OBJECTIVES.has(objective)) return defect(`objective ${objective || "(none)"} is not a Marketing API objective`);
  const cats = Array.isArray(m.specialAdCategories) ? m.specialAdCategories.map(String) : ["NONE"];
  if (!cats.length || cats.some((c: string) => !SPECIAL_AD_CATEGORIES.has(c)) || (cats.includes("NONE") && cats.length > 1)) return defect("special_ad_categories must be NONE or documented categories");
  const countries = (Array.isArray(a.locations) ? a.locations : []).map((c: unknown) => String(c).toUpperCase());
  if (!countries.length || countries.some((c: string) => !/^[A-Z]{2}$/.test(c))) return defect("approved locations must be ISO 3166-1 alpha-2 country codes");
  const platforms = (Array.isArray(a.placements?.platforms) ? a.placements.platforms : Array.isArray(payload.campaign?.placements?.platforms) ? payload.campaign.placements.platforms : []).map(String);
  if (!platforms.length || platforms.some((p: string) => !["facebook", "instagram", "messenger", "audience_network", "threads"].includes(p))) return defect("approved placements must name publisher platforms (facebook, instagram, ...)");
  const dsaPayor = m.dsaPayor ? String(m.dsaPayor) : null;
  const dsaBeneficiary = m.dsaBeneficiary ? String(m.dsaBeneficiary) : null;
  if (countries.some((c: string) => EU.has(c)) && (!dsaPayor || !dsaBeneficiary)) return defect("ad sets targeting the EU need dsa_payor and dsa_beneficiary (who pays for and who benefits from the ads)");
  if (!m.pageId || !isId(m.pageId)) return { class: "setup_required", message: "Meta link ads run from a Facebook Page: the launch request needs metaAds.pageId" };
  const c = payload.campaign?.creative ?? {};
  const link = String(payload.campaign?.destination ?? "");
  if (!link.startsWith("https://")) return defect("the ad needs an https destination");
  const headline = String(c.headline ?? (Array.isArray(c.headlines) ? (c.headlines[0] ?? "") : "")).trim();
  const message = String(c.text ?? "").trim();
  if (!headline || !message) return defect("the approved creative needs a headline and primary text");
  const optIn = new Set<string>((Array.isArray(m.creativeFeaturesOptIn) ? m.creativeFeaturesOptIn : []).map(String));
  if ([...optIn].some((f) => !CREATIVE_FEATURES.includes(f))) return defect("creativeFeaturesOptIn names an unknown Advantage+ creative feature");
  const locales = Array.isArray(m.locales) ? m.locales.map(Number) : null;
  if (locales && locales.some((l: number) => !Number.isInteger(l))) return defect("locales are Meta locale keys (integers)");
  const name = await uniqueCampaignName(payload, actionKey);
  return {
    name, keyBase: `ov-${(await sha256Hex(actionKey)).slice(0, 32)}`, currency, totalMinor: cap, startsAt, endsAt, objective, specialAdCategories: cats,
    bidStrategy, bidAmountMinor: bidStrategy === "LOWEST_COST_WITH_BID_CAP" ? maxCpc : null,
    billingEvent: String(m.billingEvent ?? "IMPRESSIONS"), optimizationGoal: String(m.optimizationGoal ?? "LINK_CLICKS"),
    countries, platforms, advantageAudience: m.advantageAudience === 1 ? 1 : 0, locales, dsaPayor, dsaBeneficiary,
    pageId: String(m.pageId), link, headline, message, description: Array.isArray(c.descriptions) && c.descriptions[0] ? String(c.descriptions[0]) : null,
    callToAction: String(m.callToAction ?? "LEARN_MORE").toUpperCase(), picture: m.picture ? String(m.picture) : null, imageHash: m.imageHash ? String(m.imageHash) : null, featuresOptIn: optIn,
  };
}

export function targetingOf(p: MetaPlan): Record<string, unknown> {
  return {
    geo_locations: { countries: p.countries },
    publisher_platforms: p.platforms,
    ...(p.locales ? { locales: p.locales } : {}),
    targeting_automation: { advantage_audience: p.advantageAudience },
  };
}

export function createBodies(s: Session, p: MetaPlan) {
  return {
    creative: {
      name: `${p.name} creative`,
      object_story_spec: { page_id: p.pageId, link_data: { link: p.link, message: p.message, name: p.headline, ...(p.description ? { description: p.description } : {}), ...(p.picture ? { picture: p.picture } : {}), ...(p.imageHash ? { image_hash: p.imageHash } : {}), call_to_action: { type: p.callToAction, value: { link: p.link } } } },
      degrees_of_freedom_spec: { creative_features_spec: Object.fromEntries(CREATIVE_FEATURES.map((f) => [f, { enroll_status: p.featuresOptIn.has(f) ? "OPT_IN" : "OPT_OUT" }])) },
    },
    campaign: { name: p.name, objective: p.objective, status: "PAUSED", special_ad_categories: p.specialAdCategories, buying_type: "AUCTION", is_adset_budget_sharing_enabled: false },
    adSet: (campaignId: string) => ({
      name: `${p.name} ad set`, campaign_id: campaignId, status: "ACTIVE", lifetime_budget: String(p.totalMinor),
      start_time: String(Math.floor(p.startsAt.getTime() / 1000)), end_time: String(Math.floor(p.endsAt.getTime() / 1000)),
      bid_strategy: p.bidStrategy, ...(p.bidAmountMinor !== null ? { bid_amount: String(p.bidAmountMinor) } : {}),
      billing_event: p.billingEvent, optimization_goal: p.optimizationGoal, targeting: targetingOf(p),
      ...(p.dsaPayor ? { dsa_payor: p.dsaPayor } : {}), ...(p.dsaBeneficiary ? { dsa_beneficiary: p.dsaBeneficiary } : {}),
    }),
    ad: (adSetId: string, creativeId: string) => ({ name: `${p.name} ad`, adset_id: adSetId, creative: { creative_id: creativeId }, status: "ACTIVE" }),
    account: s.account,
  };
}

const sameSet = (a: unknown, b: string[]) => Array.isArray(a) && a.length === b.length && b.every((x) => a.map(String).includes(x));
const noCategories = (v: unknown) => !Array.isArray(v) || v.length === 0 || (v.length === 1 && v[0] === "NONE");

/** Every difference between what Meta stored and the approval (empty when they match). */
export function compareLaunch(p: MetaPlan, campaign: any, adSet: any, ad: any | null, expect: { status: "PAUSED" | "ACTIVE"; checkStart: boolean; creativeId?: string | null }): string[] {
  const d: string[] = [];
  const eq = (what: string, got: unknown, want: unknown) => {
    if (got !== want) d.push(`${what}: platform has ${JSON.stringify(got ?? null)}, approved ${JSON.stringify(want)}`);
  };
  eq("campaign.status", campaign?.status, expect.status);
  eq("campaign.name", campaign?.name, p.name);
  eq("campaign.objective", campaign?.objective, p.objective);
  if (p.specialAdCategories.includes("NONE") ? !noCategories(campaign?.special_ad_categories) : !sameSet(campaign?.special_ad_categories, p.specialAdCategories)) d.push(`campaign.special_ad_categories: platform has ${JSON.stringify(campaign?.special_ad_categories ?? null)}`);
  if ((int(campaign?.lifetime_budget) ?? 0) > 0 || (int(campaign?.daily_budget) ?? 0) > 0) d.push("campaign has a campaign-level budget");
  if (campaign?.is_adset_budget_sharing_enabled === true) d.push("campaign.is_adset_budget_sharing_enabled is true");
  eq("adset.campaign_id", String(adSet?.campaign_id ?? ""), String(campaign?.id ?? ""));
  eq("adset.lifetime_budget", int(adSet?.lifetime_budget), p.totalMinor);
  if ((int(adSet?.daily_budget) ?? 0) > 0) d.push("ad set has a daily budget");
  eq("adset.end_time", graphTimeMs(adSet?.end_time), p.endsAt.getTime() - (p.endsAt.getTime() % 1000));
  if (expect.checkStart) eq("adset.start_time", graphTimeMs(adSet?.start_time), p.startsAt.getTime());
  eq("adset.bid_strategy", adSet?.bid_strategy, p.bidStrategy);
  if (p.bidAmountMinor !== null) eq("adset.bid_amount", int(adSet?.bid_amount), p.bidAmountMinor);
  eq("adset.billing_event", adSet?.billing_event, p.billingEvent);
  eq("adset.optimization_goal", adSet?.optimization_goal, p.optimizationGoal);
  const t = adSet?.targeting ?? {};
  if (!sameSet(t.geo_locations?.countries, p.countries)) d.push(`adset.targeting.geo_locations.countries: platform has ${JSON.stringify(t.geo_locations?.countries ?? null)}, approved ${JSON.stringify(p.countries)}`);
  if (Object.keys(t.geo_locations ?? {}).some((k) => k !== "countries" && k !== "location_types")) d.push("adset.targeting.geo_locations has locations beyond the approved countries");
  if (!sameSet(t.publisher_platforms, p.platforms)) d.push(`adset.targeting.publisher_platforms: platform has ${JSON.stringify(t.publisher_platforms ?? null)}, approved ${JSON.stringify(p.platforms)}`);
  eq("adset.targeting.targeting_automation.advantage_audience", int(t.targeting_automation?.advantage_audience), p.advantageAudience);
  if (ad !== null) {
    eq("ad.adset_id", String(ad?.adset_id ?? ""), String(adSet?.id ?? ""));
    if (expect.creativeId) eq("ad.creative.id", String(ad?.creative?.id ?? ""), expect.creativeId);
  }
  return d;
}

const CAMPAIGN_FIELDS = "id,name,status,effective_status,objective,special_ad_categories,daily_budget,lifetime_budget,is_adset_budget_sharing_enabled,buying_type,bid_strategy,account_id";
const ADSET_FIELDS = "id,name,campaign_id,status,effective_status,lifetime_budget,daily_budget,budget_remaining,start_time,end_time,bid_strategy,bid_amount,billing_event,optimization_goal,targeting";
const AD_FIELDS = "id,name,adset_id,campaign_id,status,effective_status,creative";

interface Account { currency: string; timezone: string | null; status: number | null }
async function readAccount(ctx: ProviderContext, s: Session): Promise<Account | FailureInfo> {
  const r = await get(ctx, s, `/${s.account}`, { fields: "id,currency,timezone_name,account_status" });
  const ok = okResponse(r);
  if (!ok) return metaFailure(ctx, r);
  if (!ok.body?.currency) return { class: "transient", message: "the ad account read returned no currency" };
  return { currency: String(ok.body.currency), timezone: ok.body.timezone_name ?? null, status: int(ok.body.account_status) };
}

/** A create: validate_only first (nothing is created), then the real request with its idempotency key. */
async function create(ctx: ProviderContext, s: Session, edge: string, body: Record<string, unknown>, key: string): Promise<{ id: string } | { failed: FailureInfo } | { unknown: string }> {
  const v = await post(ctx, s, `/${s.account}/${edge}`, formOf({ ...body, execution_options: ["validate_only"] }));
  if (!okResponse(v)) return { failed: v.kind === "transport" ? { class: "transient", message: `validation request: ${v.error}` } : metaFailure(ctx, v) };
  const r = await post(ctx, s, `/${s.account}/${edge}`, formOf(body), { "X-Client-Idempotent-Key": key });
  if (r.kind === "transport") return { unknown: `${r.error} after the ${edge} create was sent` };
  if (r.status >= 500) return { unknown: `Meta answered ${r.status} to the ${edge} create` };
  if (r.status < 200 || r.status >= 300) return { failed: metaFailure(ctx, r) };
  const id = r.body?.id;
  return isId(id) ? { id: String(id) } : { unknown: `Meta answered ${r.status} to the ${edge} create without an id` };
}

async function launch(ctx: ProviderContext, input: { accountId: string; externalAccountId: string; actionKey: string; payload: Record<string, any> }): Promise<ExecuteResult> {
  const s = await session(ctx, input.accountId, input.externalAccountId);
  if (isFailure(s)) return { outcome: "failed", failure: s };
  const plan = await planLaunch(input.payload, input.actionKey, ctx.now());
  if (isFailure(plan)) return { outcome: "failed", failure: plan };
  const account = await readAccount(ctx, s);
  if (isFailure(account)) return { outcome: "failed", failure: account };
  if (account.status !== 1) return { outcome: "failed", failure: { class: "setup_required", message: `the ad account is not active (account_status ${account.status}); billing and account status are handled by the owner outside Overvoid` } };
  if (account.currency !== plan.currency) return { outcome: "failed", failure: deny(`the approval is in ${plan.currency} but the ad account bills in ${account.currency}`) };
  const bodies = createBodies(s, plan);
  const ids: Record<string, string> = {};

  const creative = await create(ctx, s, "adcreatives", bodies.creative, `${plan.keyBase}-creative`);
  if ("unknown" in creative) return { outcome: "unknown", reason: `${creative.unknown}; no campaign was created yet` };
  if ("failed" in creative) return { outcome: "failed", failure: creative.failed };
  ids.creative = creative.id;

  const campaign = await create(ctx, s, "campaigns", bodies.campaign, `${plan.keyBase}-campaign`);
  if ("unknown" in campaign) return { outcome: "unknown", reason: `${campaign.unknown}; campaign "${plan.name}"` };
  if ("failed" in campaign) return { outcome: "failed", failure: campaign.failed };
  const campaignId = campaign.id;
  ids.campaign = campaignId;
  const leftPaused = (f: FailureInfo, why: string): ExecuteResult => ({ outcome: "failed", failure: { ...f, message: `campaign ${campaignId} was created and left PAUSED: ${why}: ${f.message}`.slice(0, 600) } });
  const unknownAfter = (why: string): ExecuteResult => ({ outcome: "unknown", reason: `${why}; campaign ${campaignId} is PAUSED` });

  const adSet = await create(ctx, s, "adsets", bodies.adSet(campaignId), `${plan.keyBase}-adset`);
  if ("unknown" in adSet) return unknownAfter(adSet.unknown);
  if ("failed" in adSet) return leftPaused(adSet.failed, "ad set refused");
  ids.adSet = adSet.id;
  const ad = await create(ctx, s, "ads", bodies.ad(adSet.id, creative.id), `${plan.keyBase}-ad`);
  if ("unknown" in ad) return unknownAfter(ad.unknown);
  if ("failed" in ad) return leftPaused(ad.failed, "ad refused");
  ids.ad = ad.id;

  // Read back what Meta stored and compare with the approval before anything can deliver.
  const rc = await get(ctx, s, `/${campaignId}`, { fields: CAMPAIGN_FIELDS });
  const ra = await get(ctx, s, `/${adSet.id}`, { fields: ADSET_FIELDS });
  const rd = await get(ctx, s, `/${ad.id}`, { fields: AD_FIELDS });
  const c = okResponse(rc)?.body;
  const as = okResponse(ra)?.body;
  const a = okResponse(rd)?.body;
  if (!c || !as || !a) return leftPaused(metaFailure(ctx, !c ? rc : !as ? ra : rd), "read-back failed");
  if (String(c.account_id ?? s.accountDigits) !== s.accountDigits) return leftPaused(deny("the campaign is not on this ad account"), "read-back");
  const diffs = compareLaunch(plan, c, as, a, { status: "PAUSED", checkStart: true, creativeId: creative.id });
  if (diffs.length) return leftPaused(deny(diffs.join("; ")), "read-back does not match the approval");

  // Enable: one update of exactly this campaign.
  const e = await post(ctx, s, `/${campaignId}`, { status: "ACTIVE" });
  if (e.kind === "transport") return { outcome: "unknown", reason: `${e.error} after the enable request for campaign ${campaignId}` };
  if (e.status >= 500) return { outcome: "unknown", reason: `Meta answered ${e.status} to the enable request for campaign ${campaignId}` };
  if (e.status < 200 || e.status >= 300) return leftPaused(metaFailure(ctx, e), "enable refused");
  return { outcome: "submitted", externalId: campaignId, publicUrl: null, raw: { ids, campaignName: plan.name, readBack: readBackOf(c, as, "ACTIVE") } };
}

function readBackOf(c: any, as: any | null, status?: string) {
  return {
    campaignId: String(c?.id ?? ""),
    status: status ?? c?.status ?? null,
    // Ad set budget sharing lets part of one ad set's budget go to the campaign's other ad sets.
    sharedBudget: c?.is_adset_budget_sharing_enabled === true,
    portfolioBidding: false,
    campaignBudget: (int(c?.lifetime_budget) ?? 0) > 0 || (int(c?.daily_budget) ?? 0) > 0,
    adSetId: as?.id ?? null,
    lifetimeBudgetMinor: int(as?.lifetime_budget),
    endTime: as?.end_time ?? null,
    raw: summarise({ campaign: c, adSet: as }),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Pause and reduce.
// ---------------------------------------------------------------------------------------------------------------

function managedTarget(payload: Record<string, any>): string | FailureInfo {
  const id = String(payload.campaignId ?? "");
  const managed: string[] = Array.isArray(payload.managedCampaignIds) ? payload.managedCampaignIds.map(String) : [];
  if (!isId(id)) return deny("the request must name one campaign id");
  if (!managed.includes(id)) return deny(`campaign ${id} is not a managed campaign; unrelated campaigns are never touched`);
  return id;
}

async function readManaged(ctx: ProviderContext, s: Session, id: string): Promise<any | FailureInfo> {
  const r = await get(ctx, s, `/${id}`, { fields: CAMPAIGN_FIELDS });
  const ok = okResponse(r);
  if (!ok) return metaFailure(ctx, r);
  if (String(ok.body?.account_id ?? "") !== s.accountDigits) return deny(`campaign ${id} is not on ad account ${s.account}`);
  if (ok.body?.status === "DELETED" || ok.body?.status === "ARCHIVED") return { class: "not_found", message: `campaign ${id} is ${ok.body.status}` };
  return ok.body;
}

async function pause(ctx: ProviderContext, input: { accountId: string; externalAccountId: string; payload: Record<string, any> }): Promise<ExecuteResult> {
  const id = managedTarget(input.payload);
  if (isFailure(id)) return { outcome: "failed", failure: id };
  const s = await session(ctx, input.accountId, input.externalAccountId);
  if (isFailure(s)) return { outcome: "failed", failure: s };
  const c = await readManaged(ctx, s, id);
  if (isFailure(c)) return { outcome: "failed", failure: c };
  if (c.status === "PAUSED") return { outcome: "submitted", externalId: id, publicUrl: null, raw: { alreadyPaused: true } };
  // Pausing a whole campaign stops all its ad sets; Meta has no budget shared between campaigns, so nothing moves.
  const r = await post(ctx, s, `/${id}`, { status: "PAUSED" });
  if (r.kind === "transport") return { outcome: "unknown", reason: `${r.error} after the pause request for campaign ${id}` };
  if (r.status >= 500) return { outcome: "unknown", reason: `Meta answered ${r.status} to the pause request for campaign ${id}` };
  if (r.status < 200 || r.status >= 300) return { outcome: "failed", failure: metaFailure(ctx, r) };
  return { outcome: "submitted", externalId: id, publicUrl: null, raw: { paused: id } };
}

async function spentMinor(ctx: ProviderContext, s: Session, objectId: string, datePreset: "maximum" | "today", currency: string): Promise<number | null | FailureInfo> {
  const r = await get(ctx, s, `/${objectId}/insights`, { fields: "spend,account_currency", date_preset: datePreset });
  const ok = okResponse(r);
  if (!ok) return metaFailure(ctx, r);
  const rows: any[] = ok.body?.data ?? [];
  if (!rows.length) return 0; // no delivery in the window: nothing spent
  return spendToMinor(rows[0]?.spend, String(rows[0]?.account_currency ?? currency));
}

async function reduce(ctx: ProviderContext, input: { accountId: string; externalAccountId: string; payload: Record<string, any> }): Promise<ExecuteResult> {
  const id = managedTarget(input.payload);
  if (isFailure(id)) return { outcome: "failed", failure: id };
  const newMinor = Number(input.payload.newAmountMinor);
  if (!Number.isInteger(newMinor) || newMinor <= 0) return { outcome: "failed", failure: defect("newAmountMinor must be a positive integer") };
  const s = await session(ctx, input.accountId, input.externalAccountId);
  if (isFailure(s)) return { outcome: "failed", failure: s };
  const c = await readManaged(ctx, s, id);
  if (isFailure(c)) return { outcome: "failed", failure: c };
  if (c.is_adset_budget_sharing_enabled === true) return { outcome: "failed", failure: deny(`campaign ${id} uses ad set budget sharing: budgets flow between its ad sets`) };
  const account = await readAccount(ctx, s);
  if (isFailure(account)) return { outcome: "failed", failure: account };
  const currency = String(input.payload.currency ?? account.currency).toUpperCase();
  if (currency !== account.currency) return { outcome: "failed", failure: deny(`the reduction is in ${currency} but the ad account bills in ${account.currency}`) };

  // The budget lives on the campaign (campaign budget) or on its ad sets.
  let target: { id: string; lifetime: number | null; daily: number | null };
  if ((int(c.lifetime_budget) ?? 0) > 0 || (int(c.daily_budget) ?? 0) > 0) {
    target = { id, lifetime: int(c.lifetime_budget), daily: int(c.daily_budget) };
  } else {
    const r = await get(ctx, s, `/${id}/adsets`, { fields: "id,campaign_id,lifetime_budget,daily_budget,status", limit: 100 });
    const ok = okResponse(r);
    if (!ok) return { outcome: "failed", failure: metaFailure(ctx, r) };
    const sets: any[] = (ok.body?.data ?? []).filter((x: any) => String(x.campaign_id ?? id) === id);
    const wanted = input.payload.adSetId ? sets.find((x) => String(x.id) === String(input.payload.adSetId)) : sets.length === 1 ? sets[0] : undefined;
    if (!wanted) return { outcome: "failed", failure: deny(input.payload.adSetId ? `ad set ${input.payload.adSetId} is not in campaign ${id}` : `campaign ${id} has ${sets.length} ad sets: the request must name the ad set`) };
    target = { id: String(wanted.id), lifetime: int(wanted.lifetime_budget), daily: int(wanted.daily_budget) };
  }
  const isLifetime = (target.lifetime ?? 0) > 0;
  const current = isLifetime ? target.lifetime! : target.daily;
  if (!current || current <= 0) return { outcome: "failed", failure: { class: "transient", message: "the current budget could not be read" } };
  if (newMinor >= current) return { outcome: "failed", failure: deny(`a reduction must lower the budget: ${newMinor} is not below ${current}`) };
  // "When lowering a lifetime or daily budget, the new value must be at least 10% greater than the current amount
  // spent already." For a daily budget the amount spent is read for today (unconfirmed which window Meta applies).
  const spent = await spentMinor(ctx, s, target.id, isLifetime ? "maximum" : "today", account.currency);
  if (isFailure(spent)) return { outcome: "failed", failure: spent };
  if (spent === null) return { outcome: "failed", failure: deny("the amount already spent is unknown, so the new budget cannot be checked against it") };
  const floor = Math.ceil(spent * 1.1);
  if (newMinor < floor) return { outcome: "failed", failure: deny(`the new budget (${newMinor}) must be at least 10% above the amount already spent (${spent}): at least ${floor}`) };
  const field = isLifetime ? "lifetime_budget" : "daily_budget";
  const r = await post(ctx, s, `/${target.id}`, { [field]: String(newMinor) });
  if (r.kind === "transport") return { outcome: "unknown", reason: `${r.error} after the budget update of ${target.id}` };
  if (r.status >= 500) return { outcome: "unknown", reason: `Meta answered ${r.status} to the budget update of ${target.id}` };
  if (r.status < 200 || r.status >= 300) return { outcome: "failed", failure: metaFailure(ctx, r) };
  return { outcome: "submitted", externalId: id, publicUrl: null, raw: { object: target.id, field, from: current, to: newMinor, spent } };
}

// ---------------------------------------------------------------------------------------------------------------
// Reconcile: reads only.
// ---------------------------------------------------------------------------------------------------------------

async function findByName(ctx: ProviderContext, s: Session, name: string): Promise<any[] | HttpResult> {
  const found: any[] = [];
  let after: string | undefined;
  for (let i = 0; i < 50; i++) {
    const r = await get(ctx, s, `/${s.account}/campaigns`, { fields: "id,name,status,effective_status", limit: 100, ...(after ? { after } : {}) });
    const ok = okResponse(r);
    if (!ok) return r;
    found.push(...((ok.body?.data ?? []) as any[]).filter((c) => c.name === name));
    after = ok.body?.paging?.next ? ok.body?.paging?.cursors?.after : undefined;
    if (!after) break;
  }
  return found;
}

const NOT_SERVING = new Set(["DISAPPROVED", "WITH_ISSUES", "PENDING_BILLING_INFO"]);

async function reconcileLaunch(ctx: ProviderContext, s: Session, input: { actionKey: string; externalId: string | null; payload: Record<string, any> }): Promise<ReconcileResult> {
  const name = await uniqueCampaignName(input.payload, input.actionKey);
  let id = input.externalId && isId(input.externalId) ? input.externalId : null;
  if (!id) {
    const found = await findByName(ctx, s, name);
    if (!Array.isArray(found)) return { state: "unknown", evidence: { reason: "campaign list failed", status: statusOf(found) } };
    if (!found.length) return { state: "not_found", evidence: { searched: `campaign named "${name}"` } };
    if (found.length > 1) return { state: "unknown", evidence: { reason: "more than one campaign carries this action's name", campaignIds: found.map((c) => c.id) } };
    id = String(found[0].id);
  }
  const rc = await get(ctx, s, `/${id}`, { fields: CAMPAIGN_FIELDS });
  const c = okResponse(rc)?.body;
  if (!c) return rc.kind === "response" && graphError(rc.body)?.subcode === 33 ? { state: "not_found", evidence: { campaignId: id } } : { state: "unknown", evidence: { reason: "campaign read failed", status: statusOf(rc) } };
  const evidence: Record<string, unknown> = { externalId: id, campaignName: c.name, matchedOn: input.externalId ? "campaign id" : "unique campaign name" };
  if (c.status === "PAUSED") return { state: "failed", evidence: { ...evidence, readBack: readBackOf(c, null), reason: "the campaign exists but was never set ACTIVE: it stays PAUSED; activating it needs a fresh approval" } };
  if (c.status !== "ACTIVE") return { state: "failed", evidence: { ...evidence, reason: `campaign status ${c.status}` } };
  const rs = await get(ctx, s, `/${id}/adsets`, { fields: ADSET_FIELDS, limit: 100 });
  const sets: any[] | undefined = okResponse(rs)?.body?.data;
  if (!sets) return { state: "unknown", evidence: { ...evidence, reason: "ad set read failed" } };
  const plan = await planLaunch(input.payload, input.actionKey, ctx.now(), { checkStart: false });
  if (isFailure(plan)) return { state: "unknown", evidence: { ...evidence, reason: `approved terms could not be rebuilt: ${plan.message}` } };
  const diffs = sets.length === 1 ? compareLaunch(plan, c, sets[0], null, { status: "ACTIVE", checkStart: false }) : [`campaign has ${sets.length} ad sets, approved 1`];
  const readBack = readBackOf(c, sets[0] ?? null);
  if (diffs.length) return { state: "failed", evidence: { ...evidence, readBack, mismatch: diffs, needsPause: true } };
  const ra = await get(ctx, s, `/${id}/ads`, { fields: "id,status,effective_status", limit: 100 });
  const ads: any[] | undefined = okResponse(ra)?.body?.data;
  if (!ads) return { state: "submitted", evidence: { ...evidence, readBack, adReview: "could not be read" } };
  const statuses = ads.map((a) => String(a.effective_status ?? ""));
  if (statuses.includes("ACTIVE")) return { state: "verified", externalId: id, publicUrl: null, evidence: { ...evidence, readBack, adStatus: statuses, method: "Graph read-back: campaign ACTIVE with the approved ad set and an active ad" } };
  if (statuses.length && statuses.every((x) => NOT_SERVING.has(x))) return { state: "delivered_not_public", evidence: { ...evidence, readBack, adStatus: statuses, reason: "no ad can deliver (disapproved, with issues or pending billing)" } };
  return { state: "submitted", evidence: { ...evidence, readBack, adStatus: statuses, reason: "ads are still in review" } };
}

export const metaAdsAdapter: ProviderAdapter = {
  id: "metaads",
  hostKeys: [HOST],
  operations: META_ADS_OPERATIONS,

  // The launch planner without the network: the Page, EU payor and beneficiary, objective, placements and creative.
  async preflight(input) {
    if (input.operation !== OP_CREATE) return null;
    const r = await planLaunch(input.payload, input.actionKey, input.now);
    return "class" in r ? r : null;
  },

  async execute(ctx, input): Promise<ExecuteResult> {
    const spec = META_ADS_OPERATIONS.find((o) => o.id === input.operation);
    if (!spec || spec.isRead) return { outcome: "failed", failure: deny(`unknown write operation ${input.operation}`) };
    if (input.operation === OP_CREATE) return launch(ctx, input);
    if (input.operation === OP_PAUSE) return pause(ctx, input);
    return reduce(ctx, input);
  },

  async reconcile(ctx, input): Promise<ReconcileResult> {
    const s = await session(ctx, input.accountId, input.externalAccountId);
    if (isFailure(s)) return { state: "unknown", evidence: { reason: s.message } };
    if (input.operation === OP_CREATE) return reconcileLaunch(ctx, s, input);
    const id = input.externalId ?? String(input.payload.campaignId ?? "");
    if (!isId(id)) return { state: "unknown", evidence: { reason: "no campaign id to check" } };
    const c = await readManaged(ctx, s, id);
    if (isFailure(c)) return c.class === "not_found" ? { state: "not_found", evidence: { campaignId: id } } : { state: "unknown", evidence: { campaignId: id, reason: c.message } };
    if (input.operation === OP_PAUSE) return c.status === "PAUSED" ? { state: "verified", externalId: id, evidence: { campaignId: id, status: c.status, method: "Graph read of campaign status" } } : { state: "not_found", evidence: { campaignId: id, status: c.status } };
    const want = Number(input.payload.newAmountMinor);
    const campaignLevel = (int(c.lifetime_budget) ?? 0) > 0 || (int(c.daily_budget) ?? 0) > 0;
    let budgets: number[];
    if (campaignLevel) budgets = [int(c.lifetime_budget) ?? 0, int(c.daily_budget) ?? 0];
    else {
      const r = await get(ctx, s, `/${id}/adsets`, { fields: "id,lifetime_budget,daily_budget", limit: 100 });
      const sets: any[] | undefined = okResponse(r)?.body?.data;
      if (!sets) return { state: "unknown", evidence: { campaignId: id, reason: "ad set read failed" } };
      const chosen = input.payload.adSetId ? sets.filter((x) => String(x.id) === String(input.payload.adSetId)) : sets;
      budgets = chosen.flatMap((x) => [int(x.lifetime_budget) ?? 0, int(x.daily_budget) ?? 0]);
    }
    return budgets.includes(want) ? { state: "verified", externalId: id, evidence: { campaignId: id, budgetMinor: want, method: "Graph read of the budget" } } : { state: "not_found", evidence: { campaignId: id, budgets, wanted: want } };
  },

  async read(ctx, input): Promise<ReadResult> {
    if (input.operation !== OP_INSIGHTS) throw new Error(`metaads: unknown read operation ${input.operation}`);
    if (!input.accountId || !input.externalAccountId) throw Object.assign(new Error("metaads read: no account"), { failure: missingCredential(input.accountId) });
    const s = await session(ctx, input.accountId, input.externalAccountId);
    if (isFailure(s)) throw Object.assign(new Error(`metaads read: ${s.message}`), { failure: s });
    const ids = (Array.isArray(input.params.campaignIds) ? input.params.campaignIds : []).map(String).filter(isId);
    const date = (x: unknown) => (typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x) ? x : null);
    const since = date(input.params.since);
    const until = date(input.params.until);
    const query: Record<string, string | number> = { level: "campaign", fields: "campaign_id,campaign_name,spend,impressions,clicks,actions,account_currency", limit: 100 };
    if (since && until) query.time_range = JSON.stringify({ since, until });
    else query.date_preset = "maximum";
    if (ids.length) query.filtering = JSON.stringify([{ field: "campaign.id", operator: "IN", value: ids }]);
    if (typeof input.cursor.after === "string") query.after = input.cursor.after;
    const r = await get(ctx, s, `/${s.account}/insights`, query);
    const ok = okResponse(r);
    if (!ok) throw readFailure(ctx, r);
    const observedAt = ctx.now().toISOString();
    const items: DiscoveryItem[] = ((ok.body?.data ?? []) as any[]).map((row) => ({
      externalId: String(row.campaign_id ?? ""),
      observedAt,
      url: "",
      text: String(row.campaign_name ?? ""),
      kind: "campaign",
      author: null,
      metrics: metricValues(row),
      meta: { currency: row.account_currency ?? null, spend: row.spend ?? null, since, until },
    }));
    const after = ok.body?.paging?.next ? ok.body?.paging?.cursors?.after : undefined;
    return { items, cursor: after ? { after } : {}, usage: { reads: 1 } };
  },

  async metrics(ctx, input): Promise<{ items: MetricItem[] }> {
    const observedAt = ctx.now().toISOString();
    const names = ["spend_minor", "impressions", "clicks", "link_clicks", "conversions"];
    const unknown = (id: string): MetricItem[] => names.map((metric) => ({ externalId: id, metric, value: null, observedAt }));
    if (!input.externalIds.length) return { items: [] };
    const s = await session(ctx, input.accountId, input.externalAccountId);
    if (isFailure(s)) throw Object.assign(new Error(`metaads metrics: ${s.message}`), { failure: s });
    const items: MetricItem[] = [];
    for (const id of input.externalIds) {
      if (!isId(id)) {
        items.push(...unknown(id));
        continue;
      }
      // Lifetime totals of the campaign (date_preset maximum: up to 37 months).
      const r = await get(ctx, s, `/${id}/insights`, { fields: "spend,impressions,clicks,actions,account_currency", date_preset: "maximum" });
      const ok = okResponse(r);
      if (!ok) {
        if (r.kind === "response" && graphError(r.body)?.code === 100 && graphError(r.body)?.subcode === 33) {
          items.push(...unknown(id));
          continue;
        }
        throw readFailure(ctx, r);
      }
      const row = (ok.body?.data ?? [])[0];
      if (!row) {
        // No insights row: Meta reported nothing for the campaign. Unknown, never zero.
        items.push(...unknown(id));
        continue;
      }
      const v = metricValues(row);
      for (const metric of names) items.push({ externalId: id, metric, value: v[metric] ?? null, observedAt });
    }
    return { items };
  },

  async probe(ctx, input) {
    const s = await session(ctx, input.accountId, input.externalAccountId);
    if (isFailure(s)) return { ok: false, detail: `${s.class}: ${s.message}` };
    const a = await readAccount(ctx, s);
    if (isFailure(a)) return { ok: false, detail: `${a.class}: ${a.message}` };
    return { ok: a.status === 1, detail: `ad account read succeeded (currency ${a.currency}, account_status ${a.status})` };
  },
};

/** Metric values of one insights row. conversions stays null: which action types count as a conversion for Legiit is
 * not something the insights row states, so it is never guessed from `actions`. */
function metricValues(row: any): Record<string, number | null> {
  const link = Array.isArray(row?.actions) ? row.actions.find((x: any) => x?.action_type === "link_click") : undefined;
  return {
    spend_minor: spendToMinor(row?.spend, String(row?.account_currency ?? "")),
    impressions: int(row?.impressions),
    clicks: int(row?.clicks),
    link_clicks: link ? int(link.value) : null,
    conversions: null,
  };
}
