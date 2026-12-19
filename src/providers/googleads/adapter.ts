/**
 * Google Ads API adapter (REST interface, API v26). Written against the first-party documentation on
 * developers.google.com and support.google.com, read 2026-12-19; every fact used here is cited in SOURCES.
 *
 * Version: v26 is the latest version on the sunset-dates page (released 2026-10-14, minor v26.3 on 2026-12-09,
 * sunset November 2027). The base URL carries the version (HOSTS in ./index.ts); request paths do not.
 *
 * Authentication: the account's OAuth 2.0 access token (scope https://www.googleapis.com/auth/adwords) in
 * `Authorization: Bearer`; `login-customer-id` (digits, no hyphens) when the request names a manager account. Google
 * sunset developer tokens in September 2026: access levels now belong to the Google Cloud project that issued the
 * OAuth client, and the `developer-token` header "is optional and ignored by the API servers". The adapter still
 * sends it when one is stored under "app:googleads" and never requires it.
 *
 * Paid rules this adapter enforces (OD-27), in code, before and around every call:
 * - Launch (googleads.campaigns.create) runs only on an execute call the engine makes after the purchase approval
 *   was recorded and consumed (dispatch). The approved maximum total includes a declared reserve; the platform
 *   enforced total is the approved maximum minus the reserve (core/money enforcedCap) and must equal
 *   approved.totalBudgetMinor exactly.
 * - The total is enforced by a campaign total budget: a non-shared CampaignBudget with period CUSTOM_PERIOD and
 *   total_amount_micros, which Google supports for Search campaigns with a start and end date of 3 to 90 days. Google
 *   documents "You will never be charged more than your total budget." Anything the platform cannot enforce this way
 *   (another campaign type, a longer window, a shared budget, a portfolio bidding strategy) is refused.
 * - One atomic googleAds:mutate (partial_failure false) creates the budget, a PAUSED campaign with explicit dates,
 *   network settings, bidding, EU political advertising declaration and location setting, its location and language
 *   criteria, one ad group, its keywords and one responsive search ad. The same request is sent with validate_only
 *   first. The campaign is then read back with GAQL and compared with the approval; only a matching read-back is
 *   enabled. Any failure after creation leaves the campaign PAUSED and returns `failed` with the campaign id.
 * - Pause and budget reduction touch exactly one campaign named in the payload, which must be listed in
 *   payload.managedCampaignIds, and are refused on explicitly shared budgets (or budgets referenced by more than one
 *   campaign) and portfolio bidding strategies, where a change could move spend elsewhere. A reduction never goes
 *   below what the campaign has already spent.
 * - Billing, plan, account budget and credit operations do not exist in this adapter.
 *
 * Launch request (ExecuteInput.payload, as the paid pipeline builds it):
 *   approved: { totalBudgetMinor, maxTotalMinor, reserveMinor, currency, startsAt, endsAt (ISO instants),
 *               sharedBudget: false, portfolioBidding: false, bidding: { strategy, portfolio?, maxCpcMinor? },
 *               placements?: { network?: "search" | "search_and_partners" }, locations: ISO country codes }
 *   campaign: { destination, creative: { headlines[], descriptions[] }, targeting: { languages[], keywords[],
 *               expansion: { broadMatch } } }
 *   name?: base campaign name; loginCustomerId?; googleAds?: explicit overrides (matchType, path1, path2,
 *   containsEuPoliticalAdvertising, positiveGeoTargetType).
 * Pause request: { campaignId, managedCampaignIds }. Reduce request: { campaignId, managedCampaignIds,
 *   newAmountMinor, currency, budgetKind?: "total" | "daily" }.
 */
import type { FailureInfo } from "../../core/recovery";
import { enforcedCap } from "../../core/money";
import { failureOf, missingCredential, okResponse, redact, request, sha256Hex, statusOf, summarise, type HttpResult } from "../http";
import type { DiscoveryItem, ExecuteResult, MetricItem, OperationSpec, ProviderAdapter, ProviderContext, ReadResult, ReconcileResult, Restriction } from "../types";

const READ_AT = "2026-12-19";
export const GOOGLE_ADS_API_VERSION = "v26";
export const SOURCES = {
  sunsetDates: "https://developers.google.com/google-ads/api/docs/sunset-dates",
  callStructure: "https://developers.google.com/google-ads/api/docs/concepts/call-structure",
  restAuth: "https://developers.google.com/google-ads/api/docs/rest/auth",
  restExamples: "https://developers.google.com/google-ads/api/docs/rest/examples",
  firstCall: "https://developers.google.com/google-ads/api/docs/get-started/make-first-call",
  devTokenSunset: "https://developers.google.com/ads/blog/posts/2026/09/new-onboarding-experience-for-google-ads-api",
  accessLevels: "https://developers.google.com/google-ads/api/docs/api-policy/access-levels",
  quotas: "https://developers.google.com/google-ads/api/docs/best-practices/quotas",
  rateLimits: "https://developers.google.com/google-ads/api/docs/best-practices/rate-limits",
  errorTypes: "https://developers.google.com/google-ads/api/docs/best-practices/error-types",
  commonErrors: "https://developers.google.com/google-ads/api/docs/best-practices/common-errors",
  handleErrors: "https://developers.google.com/google-ads/api/docs/get-started/handle-errors",
  authenticationError: "https://developers.google.com/google-ads/api/reference/rpc/v26/AuthenticationErrorEnum.AuthenticationError",
  quotaErrorDetails: "https://developers.google.com/google-ads/api/reference/rpc/v26/QuotaErrorDetails",
  testing: "https://developers.google.com/google-ads/api/docs/best-practices/testing",
  mutating: "https://developers.google.com/google-ads/api/docs/mutating/overview",
  mutateRequest: "https://developers.google.com/google-ads/api/reference/rpc/v26/MutateGoogleAdsRequest",
  mutateResponse: "https://developers.google.com/google-ads/api/reference/rpc/v26/MutateGoogleAdsResponse",
  mutateOperation: "https://developers.google.com/google-ads/api/reference/rpc/v26/MutateOperation",
  mutateOperationResponse: "https://developers.google.com/google-ads/api/reference/rpc/v26/MutateOperationResponse",
  campaignOperation: "https://developers.google.com/google-ads/api/reference/rpc/v26/CampaignOperation",
  campaignBudget: "https://developers.google.com/google-ads/api/reference/rpc/v26/CampaignBudget",
  createBudgets: "https://developers.google.com/google-ads/api/docs/campaigns/budgets/create-budgets",
  totalBudgetsHelp: "https://support.google.com/google-ads/answer/10486938",
  totalBudgetsFaq: "https://support.google.com/google-ads/answer/15137812",
  campaign: "https://developers.google.com/google-ads/api/reference/rpc/v26/Campaign",
  createCampaigns: "https://developers.google.com/google-ads/api/docs/campaigns/create-campaigns",
  campaignFields: "https://developers.google.com/google-ads/api/fields/v26/campaign",
  locationTargeting: "https://developers.google.com/google-ads/api/docs/targeting/location-targeting",
  geoTargetConstantFields: "https://developers.google.com/google-ads/api/fields/v26/geo_target_constant",
  languageConstantFields: "https://developers.google.com/google-ads/api/fields/v26/language_constant",
  languageConstant: "https://developers.google.com/google-ads/api/reference/rpc/v26/LanguageConstant",
  addAdGroups: "https://developers.google.com/google-ads/api/samples/add-ad-groups",
  createRsa: "https://developers.google.com/google-ads/api/docs/responsive-search-ads/create-responsive-search-ads",
  rsaOverview: "https://developers.google.com/google-ads/api/docs/responsive-search-ads/overview",
  rsaHelp: "https://support.google.com/google-ads/answer/7684791",
  policySummary: "https://developers.google.com/google-ads/api/reference/rpc/v26/AdGroupAdPolicySummary",
  approvalStatus: "https://developers.google.com/google-ads/api/reference/rpc/v26/PolicyApprovalStatusEnum.PolicyApprovalStatus",
  searchRequest: "https://developers.google.com/google-ads/api/reference/rpc/v26/SearchGoogleAdsRequest",
  searchResponse: "https://developers.google.com/google-ads/api/reference/rpc/v26/SearchGoogleAdsResponse",
  dateRanges: "https://developers.google.com/google-ads/api/docs/query/date-ranges",
} as const;
const src = (url: string) => ({ url, readAt: READ_AT });
const API = `https://googleads.googleapis.com/${GOOGLE_ADS_API_VERSION}`;

export const OP_CREATE = "googleads.campaigns.create";
export const OP_PAUSE = "googleads.campaigns.pause";
export const OP_REDUCE = "googleads.budgets.reduce";
export const OP_REPORT = "googleads.reporting.read";
const HOST = "googleads";
/** Optional: developer tokens were sunset in September 2026 and the header is ignored (devTokenSunset). */
const APP_CREDENTIAL = "app:googleads";

/** Campaign total budgets: Search campaigns with set start and end dates, between 3 and 90 days (totalBudgetsHelp). */
const TOTAL_BUDGET_MIN_DAYS = 3;
const TOTAL_BUDGET_MAX_DAYS = 90;
/** Responsive search ads: 3–15 headlines of up to 30 characters, 2–4 descriptions of up to 90, paths up to 15. */
const RSA = { headlines: [3, 15], descriptions: [2, 4], headlineChars: 30, descriptionChars: 90, pathChars: 15 } as const;

const ACCESS_CONDITIONS = [
  "The Google Cloud project that issued the OAuth client has Explorer, Basic or Standard access to the Google Ads API (Test access reaches test accounts only: CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION). Explorer allows 2,880 operations a day against production accounts, Basic 15,000, Standard unlimited.",
  "The OAuth user has access to the customer account (or a manager account named in login-customer-id).",
  "Basic and Standard applications require brand verification of the Cloud project; Standard involves a manual audit of about 10 business days.",
];

const R_LAUNCH: Restriction = {
  summary: "Campaign creation through the API is permitted with production access. A platform-enforced lifetime cap exists only as a campaign total budget (non-shared, CUSTOM_PERIOD, 3–90 days) on supported campaign types; Overvoid launches Search campaigns that way and refuses anything it cannot cap.",
  automated: "allowed_with_conditions",
  conditions: [
    ...ACCESS_CONDITIONS,
    "Every launch carries its own recorded purchase approval; the campaign is created PAUSED, read back and compared with the approval before it is enabled.",
    "Campaign total budget: non-shared, period CUSTOM_PERIOD, total_amount_micros, Search campaigns with start and end dates 3 to 90 days apart; the budget type cannot change after creation; accelerated delivery is not available.",
    "No portfolio bidding strategy and no shared budget.",
    "contains_eu_political_advertising is declared explicitly on every campaign (required, with exceptions, from v26).",
    "Responsive search ads: 3–15 headlines (30 characters), 2–4 descriptions (90 characters), display paths up to 15 characters.",
  ],
  sources: [src(SOURCES.createBudgets), src(SOURCES.totalBudgetsHelp), src(SOURCES.totalBudgetsFaq), src(SOURCES.campaignBudget), src(SOURCES.createCampaigns), src(SOURCES.accessLevels), src(SOURCES.devTokenSunset), src(SOURCES.rsaHelp), src(SOURCES.rsaOverview)],
};
const R_STOP: Restriction = {
  summary: "Status and budget updates on campaigns the account owns are permitted. Overvoid changes only managed campaigns named in the request and refuses where a change could move spend to other campaigns (shared budgets, portfolio bidding).",
  automated: "allowed_with_conditions",
  conditions: [...ACCESS_CONDITIONS, "Only a campaign listed in managedCampaignIds; never a campaign on an explicitly shared budget or a portfolio bidding strategy.", "A budget is only lowered, never below the amount already spent."],
  sources: [src(SOURCES.campaignOperation), src(SOURCES.campaignBudget), src(SOURCES.accessLevels)],
};
const R_READ: Restriction = {
  summary: "Reporting through GoogleAdsService.Search is read-only and permitted at every access level (Standard access with reporting-only permissible use allows only Search, SearchStream and other read-only calls).",
  automated: "allowed",
  conditions: ["A Search request counts as one operation against the daily quota; paginated requests with a valid page token are not counted."],
  sources: [src(SOURCES.accessLevels), src(SOURCES.quotas)],
};
const QUOTA_NOTE = "Daily operations by access level: Explorer 2,880 against production accounts, Basic 15,000, Standard unlimited; at most 10,000 mutate operations per request; requests over the rate limit get RESOURCE_TEMPORARILY_EXHAUSTED (retry with exponential backoff and jitter).";

export const GOOGLE_ADS_OPERATIONS: OperationSpec[] = [
  {
    id: OP_CREATE, provider: "googleads", channel: "google_ads", title: "Launch an approved Search campaign (paused, total budget, read back, then enabled)",
    spendEffect: "may_commit_or_increase", actionKinds: ["paid_launch"], verification: "provider_read", isRead: false,
    restriction: R_LAUNCH,
    endpoint: { method: "POST", url: `${API}/customers/{customerId}/googleAds:mutate`, docs: SOURCES.mutateRequest },
    limits: { note: QUOTA_NOTE, source: src(SOURCES.quotas) },
    creativeLimits: { headlines: { min: RSA.headlines[0], max: RSA.headlines[1], maxChars: RSA.headlineChars }, descriptions: { min: RSA.descriptions[0], max: RSA.descriptions[1], maxChars: RSA.descriptionChars }, source: src(SOURCES.rsaHelp) },
  },
  {
    id: OP_PAUSE, provider: "googleads", channel: "google_ads", title: "Pause one managed campaign",
    spendEffect: "reduce_or_stop", actionKinds: ["paid_pause"], verification: "provider_read", isRead: false,
    restriction: R_STOP,
    endpoint: { method: "POST", url: `${API}/customers/{customerId}/campaigns:mutate`, docs: SOURCES.campaignOperation },
    limits: { note: QUOTA_NOTE, source: src(SOURCES.quotas) },
  },
  {
    id: OP_REDUCE, provider: "googleads", channel: "google_ads", title: "Lower the non-shared budget of one managed campaign",
    spendEffect: "reduce_or_stop", actionKinds: ["paid_reduce"], verification: "provider_read", isRead: false,
    restriction: R_STOP,
    endpoint: { method: "POST", url: `${API}/customers/{customerId}/campaignBudgets:mutate`, docs: SOURCES.campaignBudget },
    limits: { note: QUOTA_NOTE, source: src(SOURCES.quotas) },
  },
  {
    id: OP_REPORT, provider: "googleads", channel: "google_ads", title: "Campaign cost, impressions, clicks and conversions (GAQL)",
    spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "metrics",
    restriction: R_READ,
    endpoint: { method: "POST", url: `${API}/customers/{customerId}/googleAds:search`, docs: SOURCES.searchRequest },
    limits: { note: QUOTA_NOTE, source: src(SOURCES.quotas) },
  },
];

// ---------------------------------------------------------------------------------------------------------------
// Errors: GoogleAdsFailure inside the google.rpc.Status details.
// ---------------------------------------------------------------------------------------------------------------

export interface AdsError {
  kind: string; // e.g. "authenticationError"
  value: string; // e.g. "OAUTH_TOKEN_EXPIRED"
  message: string;
  retryDelaySeconds: number | null;
}

/**
 * The errors of a GoogleAdsFailure. The handle-errors page shows the Status with `code`, `message` and `details` at
 * the top level; Google's REST JSON wraps the Status in `error` (unconfirmed which one the REST endpoint uses for
 * every error, so both are read).
 */
export function adsErrors(body: any): AdsError[] {
  const status = body?.error && typeof body.error === "object" ? body.error : body;
  const details: any[] = Array.isArray(status?.details) ? status.details : [];
  const out: AdsError[] = [];
  for (const d of details) {
    if (!String(d?.["@type"] ?? "").endsWith("GoogleAdsFailure")) continue;
    for (const e of Array.isArray(d.errors) ? d.errors : []) {
      const [kind, value] = Object.entries(e?.errorCode ?? {})[0] ?? ["", ""];
      const delay = String(e?.details?.quotaErrorDetails?.retryDelay ?? "");
      const m = /^(\d+(?:\.\d+)?)s$/.exec(delay);
      out.push({ kind: String(kind), value: String(value), message: redact(String(e?.message ?? "")).slice(0, 200), retryDelaySeconds: m ? Number(m[1]) : null });
    }
  }
  return out;
}

const AUTH_EXPIRED = new Set(["OAUTH_TOKEN_EXPIRED", "OAUTH_TOKEN_INVALID", "OAUTH_TOKEN_REVOKED", "OAUTH_TOKEN_DISABLED", "OAUTH_TOKEN_HEADER_INVALID", "AUTHENTICATION_ERROR", "GOOGLE_ACCOUNT_AUTHENTICATION_FAILED", "GOOGLE_ACCOUNT_COOKIE_INVALID", "LOGIN_COOKIE_INVALID", "LOGIN_COOKIE_REQUIRED", "GOOGLE_ACCOUNT_USER_AND_ADS_USER_MISMATCH", "USER_ID_INVALID"]);
const POLICY_KINDS = new Set(["policyFindingError", "policyViolationError", "policyValidationParameterError"]);

/** Map a Google Ads failure to the engine's failure classes. */
export function refine(status: number, body: any): Partial<FailureInfo> | null {
  const errs = adsErrors(body);
  const first = errs[0];
  if (!first) return status === 401 ? { class: "auth_expired", message: "Google Ads rejected the access token (401)." } : null;
  const tag = errs.map((e) => `${e.kind}.${e.value}${e.message ? ` (${e.message})` : ""}`).join("; ").slice(0, 300);
  const has = (kind: string, value?: string) => errs.some((e) => e.kind === kind && (!value || e.value === value));
  if (has("quotaError")) {
    // QuotaErrorDetails.retry_delay, when present; otherwise the Retry-After header classifyHttp already read.
    const delay = errs.find((e) => e.retryDelaySeconds !== null)?.retryDelaySeconds;
    return delay !== undefined && delay !== null ? { class: "rate_limited", message: tag, retryAfterSeconds: delay } : { class: "rate_limited", message: tag };
  }
  if (has("authenticationError")) {
    const v = errs.find((e) => e.kind === "authenticationError")!.value;
    return AUTH_EXPIRED.has(v) ? { class: "auth_expired", message: `${tag}. Reconnect the Google Ads account.` } : { class: "setup_required", message: `${tag}. The Google account or Cloud organization is not set up for this customer.` };
  }
  if (has("authorizationError")) return { class: "setup_required", message: `${tag}. The Cloud project's access level or the user's access to this customer does not allow the operation.` };
  if (has("internalError")) return { class: "transient", message: tag };
  if (errs.some((e) => POLICY_KINDS.has(e.kind))) return { class: "policy_denial", message: tag };
  if (has("campaignError", "DUPLICATE_CAMPAIGN_NAME")) return { class: "policy_denial", message: `${tag}. A campaign with this action's unique name already exists; it is never created twice.` };
  if (errs.some((e) => /^(billingSetupError|accountBudgetError|accountBudgetProposalError|paymentsAccountError)$/.test(e.kind))) return { class: "setup_required", message: `${tag}. Billing is set up by the account owner, outside Overvoid.` };
  if (status === 404 || has("requestError", "RESOURCE_NOT_FOUND")) return { class: "not_found", message: tag };
  return { class: "content_defect", message: tag };
}

function adsFailure(ctx: ProviderContext, r: HttpResult): FailureInfo {
  return failureOf(ctx, r, { refine });
}

function readFailure(ctx: ProviderContext, r: HttpResult): Error {
  const f = adsFailure(ctx, r);
  return Object.assign(new Error(`googleads read failed: ${f.class}: ${f.message}`), { failure: f });
}

// ---------------------------------------------------------------------------------------------------------------
// Request plumbing.
// ---------------------------------------------------------------------------------------------------------------

interface Session {
  token: string;
  customerId: string;
  headers: Record<string, string>;
  requestIds: string[];
}

const digits = (s: unknown) => String(s ?? "").replace(/-/g, "");

/** Credentials and headers for a call on this customer, or the failure that stops it before any call. */
async function session(ctx: ProviderContext, accountId: string, externalAccountId: string, payload: Record<string, any> = {}): Promise<Session | FailureInfo> {
  const token = await ctx.credential(accountId);
  if (!token) return missingCredential(accountId);
  const customerId = digits(externalAccountId);
  if (!/^\d{1,20}$/.test(customerId)) return { class: "setup_required", message: "the Google Ads customer id must be digits (hyphens removed)" };
  const headers: Record<string, string> = {};
  const login = digits(payload.loginCustomerId);
  if (login) {
    if (!/^\d{1,20}$/.test(login)) return { class: "content_defect", message: "login-customer-id must be digits" };
    headers["login-customer-id"] = login;
  }
  const dev = await ctx.credential(APP_CREDENTIAL);
  if (dev) headers["developer-token"] = dev;
  return { token, customerId, headers, requestIds: [] };
}

const isFailure = (x: unknown): x is FailureInfo => !!x && typeof x === "object" && "class" in x && "message" in x;

async function post(ctx: ProviderContext, s: Session, path: string, body: unknown): Promise<HttpResult> {
  const r = await request(ctx, { hostKey: HOST, path: `/customers/${s.customerId}/${path}`, method: "POST", token: s.token, json: body, headers: s.headers });
  if (r.kind === "response") {
    const id = r.headers.get("request-id");
    if (id) s.requestIds.push(id);
  }
  return r;
}

/** GAQL search with paging (page size is fixed by the API; page_size is no longer accepted). */
async function search(ctx: ProviderContext, s: Session, query: string, maxPages = 20): Promise<{ rows: any[] } | { error: HttpResult }> {
  const rows: any[] = [];
  let pageToken: string | undefined;
  for (let i = 0; i < maxPages; i++) {
    const r = await post(ctx, s, "googleAds:search", pageToken ? { query, pageToken } : { query });
    const ok = okResponse(r);
    if (!ok) return { error: r };
    rows.push(...(ok.body?.results ?? []));
    pageToken = ok.body?.nextPageToken;
    if (!pageToken) break;
  }
  return { rows };
}

const int = (v: unknown): number | null => (v === undefined || v === null || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const gaqlString = (s: string) => `'${s.replace(/[\\'"\r\n]/g, "")}'`;
const isId = (s: unknown) => /^\d{1,20}$/.test(String(s ?? ""));

// ---------------------------------------------------------------------------------------------------------------
// Money and time.
// ---------------------------------------------------------------------------------------------------------------

/** Minor-unit exponent of a currency (ISO 4217 minor units as Intl reports them; unconfirmed where CLDR and ISO differ). */
export function currencyExponent(code: string): number | null {
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency: code }).resolvedOptions().maximumFractionDigits ?? null;
  } catch {
    return null;
  }
}
/** Micros of the account currency (1,000,000 micros per unit) to the currency's minor units. */
export function microsToMinor(micros: number, currency: string): number | null {
  const exp = currencyExponent(currency);
  return exp === null ? null : Math.round(micros / 10 ** (6 - exp));
}
export function minorToMicros(minor: number, currency: string): number | null {
  const exp = currencyExponent(currency);
  return exp === null || !Number.isInteger(minor) ? null : minor * 10 ** (6 - exp);
}

/** "yyyy-MM-dd HH:mm:ss" in the customer's time zone (Campaign.start_date_time / end_date_time format). */
export function accountDateTime(at: Date, timeZone: string): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(at).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Launch plan: what the approved proposal becomes on Google Ads.
// ---------------------------------------------------------------------------------------------------------------

type Strategy = "manual_cpc" | "maximize_clicks" | "maximize_conversions";
const BIDDING_TYPE: Record<Strategy, string> = { manual_cpc: "MANUAL_CPC", maximize_clicks: "TARGET_SPEND", maximize_conversions: "MAXIMIZE_CONVERSIONS" };

export interface LaunchPlan {
  name: string;
  currency: string;
  totalMinor: number;
  startsAt: Date;
  endsAt: Date;
  strategy: Strategy;
  maxCpcMinor: number | null;
  network: { targetGoogleSearch: boolean; targetSearchNetwork: boolean; targetContentNetwork: boolean; targetPartnerSearchNetwork: boolean };
  euPolitical: "CONTAINS_EU_POLITICAL_ADVERTISING" | "DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING";
  positiveGeoTargetType: "PRESENCE" | "PRESENCE_OR_INTEREST";
  countries: string[];
  languages: string[];
  keywords: Array<{ text: string; matchType: "EXACT" | "PHRASE" | "BROAD" }>;
  finalUrl: string;
  headlines: string[];
  descriptions: string[];
  path1: string | null;
  path2: string | null;
}

/** Unique, GAQL-safe campaign name carrying a key derived from the action key (reconciliation finds it by name). */
export async function uniqueCampaignName(payload: Record<string, any>, actionKey: string): Promise<string> {
  const raw = String(payload.name ?? payload.campaign?.name ?? payload.campaign?.creative?.headline ?? "Overvoid campaign");
  // Control characters, quotes and backslashes are dropped so the name is safe inside a GAQL string literal.
  const base = [...raw].map((ch) => (ch.charCodeAt(0) < 32 || ch === "'" || ch === '"' || ch === "\\" ? " " : ch)).join("").replace(/\s+/g, " ").trim().slice(0, 100) || "Overvoid campaign";
  return `${base} [ov-${(await sha256Hex(actionKey)).slice(0, 16)}]`;
}

const deny = (message: string): FailureInfo => ({ class: "policy_denial", message });
const defect = (message: string): FailureInfo => ({ class: "content_defect", message });

export async function planLaunch(payload: Record<string, any>, actionKey: string, now: Date, opts: { checkWindow?: boolean } = {}): Promise<LaunchPlan | FailureInfo> {
  const a = payload.approved;
  if (!a || typeof a !== "object") return deny("no approved proposal terms in the launch request");
  if (a.sharedBudget !== false) return deny("the approval must state a non-shared budget (sharedBudget: false)");
  if (a.portfolioBidding !== false || a.bidding?.portfolio === true || a.bidding?.portfolioStrategy) return deny("portfolio bidding strategies are refused: spend could move between campaigns");
  const max = Number(a.maxTotalMinor);
  const reserve = Number(a.reserveMinor);
  let cap: number;
  try {
    cap = enforcedCap(max, reserve);
  } catch (e) {
    return deny(`approved maximum and reserve are invalid: ${(e as Error).message}`);
  }
  if (!Number.isInteger(cap) || Number(a.totalBudgetMinor) !== cap) return deny(`the platform-enforced total must be the approved maximum minus the reserve (${cap}); the request says ${a.totalBudgetMinor}`);
  const currency = String(a.currency ?? "").toUpperCase();
  if (currencyExponent(currency) === null) return defect(`unknown currency ${a.currency}`);
  const startsAtApproved = new Date(String(a.startsAt));
  const endsAt = new Date(String(a.endsAt));
  if (!Number.isFinite(startsAtApproved.getTime()) || !Number.isFinite(endsAt.getTime())) return defect("approved start and end must be ISO date-times");
  // The campaign cannot start before the launch; it starts at the approved start or, if that has passed, one minute
  // from now. The end date never moves.
  const startsAt = new Date(Math.ceil(Math.max(startsAtApproved.getTime(), now.getTime() + 60_000) / 1000) * 1000);
  const days = (endsAt.getTime() - startsAt.getTime()) / 86_400_000;
  if (opts.checkWindow !== false && (days < TOTAL_BUDGET_MIN_DAYS || days > TOTAL_BUDGET_MAX_DAYS)) return deny(`a campaign total budget needs a flight of ${TOTAL_BUDGET_MIN_DAYS} to ${TOTAL_BUDGET_MAX_DAYS} days; this one is ${days.toFixed(2)} days from now, so the total cannot be platform-enforced`);
  const strategy = String(a.bidding?.strategy ?? "") as Strategy;
  if (!(strategy in BIDDING_TYPE)) return defect(`bidding strategy ${a.bidding?.strategy ?? "(none)"} is not one this adapter launches with a total budget (manual_cpc, maximize_clicks, maximize_conversions)`);
  const maxCpcMinor = a.bidding?.maxCpcMinor === undefined || a.bidding?.maxCpcMinor === null ? null : Number(a.bidding.maxCpcMinor);
  if (maxCpcMinor !== null && !(Number.isInteger(maxCpcMinor) && maxCpcMinor > 0)) return defect("maxCpcMinor must be a positive integer");
  if (strategy === "manual_cpc" && maxCpcMinor === null) return defect("manual CPC needs an approved maximum cost per click (bidding.maxCpcMinor)");
  const network = String(a.placements?.network ?? payload.campaign?.placements?.network ?? "search");
  if (network !== "search" && network !== "search_and_partners") return defect(`placement ${network} is not a Search network setting`);
  const countries = (Array.isArray(a.locations) ? a.locations : []).map((c: unknown) => String(c).toUpperCase());
  if (!countries.length || countries.some((c: string) => !/^[A-Z]{2}$/.test(c))) return defect("approved locations must be ISO 3166-1 alpha-2 country codes");
  const t = payload.campaign?.targeting ?? {};
  const languages = (Array.isArray(t.languages) ? t.languages : []).map((l: unknown) => String(l));
  if (languages.some((l: string) => !/^[a-z]{2,3}(_[A-Z]{2})?$/.test(l))) return defect("languages must be language codes such as en or en_GB");
  const g = payload.googleAds ?? {};
  const matchType = (g.matchType ?? (t.expansion?.broadMatch === true ? "BROAD" : "EXACT")) as LaunchPlan["keywords"][number]["matchType"];
  if (!["EXACT", "PHRASE", "BROAD"].includes(matchType)) return defect(`keyword match type ${matchType} is not EXACT, PHRASE or BROAD`);
  const keywords = [...new Set((Array.isArray(t.keywords) ? t.keywords : []).map((k: unknown) => String(k).trim()).filter(Boolean))].map((text) => ({ text: text as string, matchType }));
  if (!keywords.length) return defect("a Search campaign needs at least one approved keyword");
  const finalUrl = String(payload.campaign?.destination ?? "");
  if (!finalUrl.startsWith("https://")) return defect("the ad needs an https destination (final URL)");
  const c = payload.campaign?.creative ?? {};
  const headlines = [...new Set((c.headlines ?? []).map((h: unknown) => String(h).trim()).filter(Boolean))] as string[];
  const descriptions = [...new Set((c.descriptions ?? []).map((d: unknown) => String(d).trim()).filter(Boolean))] as string[];
  if (headlines.length < RSA.headlines[0] || headlines.length > RSA.headlines[1]) return defect(`a responsive search ad needs ${RSA.headlines[0]}–${RSA.headlines[1]} headlines; the approved creative has ${headlines.length}`);
  if (descriptions.length < RSA.descriptions[0] || descriptions.length > RSA.descriptions[1]) return defect(`a responsive search ad needs ${RSA.descriptions[0]}–${RSA.descriptions[1]} descriptions; the approved creative has ${descriptions.length}`);
  const longH = headlines.find((h) => [...h].length > RSA.headlineChars);
  if (longH) return defect(`headline over ${RSA.headlineChars} characters: "${longH}" (the approved creative is never truncated)`);
  const longD = descriptions.find((d) => [...d].length > RSA.descriptionChars);
  if (longD) return defect(`description over ${RSA.descriptionChars} characters: "${longD}"`);
  const path1 = g.path1 ? String(g.path1) : null;
  const path2 = g.path2 ? String(g.path2) : null;
  if ((path1 && [...path1].length > RSA.pathChars) || (path2 && [...path2].length > RSA.pathChars) || (path2 && !path1)) return defect("display paths are up to 15 characters and path2 needs path1");
  // Legiit buyer campaigns are not political: the declaration is explicit and a proposal can state otherwise.
  const euPolitical = g.containsEuPoliticalAdvertising === true ? "CONTAINS_EU_POLITICAL_ADVERTISING" : "DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING";
  // The approval names locations; PRESENCE reaches people in them. Interest-based reach outside them is an expansion
  // the proposal must state.
  const positiveGeoTargetType = g.positiveGeoTargetType === "PRESENCE_OR_INTEREST" ? "PRESENCE_OR_INTEREST" : "PRESENCE";
  return {
    name: await uniqueCampaignName(payload, actionKey), currency, totalMinor: cap, startsAt, endsAt, strategy, maxCpcMinor,
    network: { targetGoogleSearch: true, targetSearchNetwork: network === "search_and_partners", targetContentNetwork: false, targetPartnerSearchNetwork: false },
    euPolitical, positiveGeoTargetType, countries, languages, keywords, finalUrl, headlines, descriptions, path1, path2,
  };
}

interface Account {
  currency: string;
  timeZone: string;
}

async function readAccount(ctx: ProviderContext, s: Session): Promise<Account | FailureInfo> {
  const r = await search(ctx, s, "SELECT customer.id, customer.currency_code, customer.time_zone FROM customer LIMIT 1");
  if ("error" in r) return adsFailure(ctx, r.error);
  const c = r.rows[0]?.customer;
  if (!c?.currencyCode || !c?.timeZone) return { class: "transient", message: "the customer read returned no currency or time zone" };
  return { currency: String(c.currencyCode), timeZone: String(c.timeZone) };
}

async function resolveConstants(ctx: ProviderContext, s: Session, plan: LaunchPlan): Promise<{ geo: string[]; lang: string[] } | FailureInfo> {
  // target_type values follow Google's geotargets list ("Country"); unconfirmed on the fields page, which lists the field only.
  const g = await search(ctx, s, `SELECT geo_target_constant.resource_name, geo_target_constant.country_code FROM geo_target_constant WHERE geo_target_constant.country_code IN (${plan.countries.map(gaqlString).join(", ")}) AND geo_target_constant.target_type = 'Country' AND geo_target_constant.status = 'ENABLED'`);
  if ("error" in g) return adsFailure(ctx, g.error);
  const byCountry = new Map<string, string>(g.rows.map((r) => [String(r.geoTargetConstant?.countryCode), String(r.geoTargetConstant?.resourceName)]));
  const missing = plan.countries.filter((c) => !byCountry.has(c));
  if (missing.length) return defect(`no Google Ads country target for ${missing.join(", ")}`);
  let lang: string[] = [];
  if (plan.languages.length) {
    const l = await search(ctx, s, `SELECT language_constant.resource_name, language_constant.code FROM language_constant WHERE language_constant.code IN (${plan.languages.map(gaqlString).join(", ")})`);
    if ("error" in l) return adsFailure(ctx, l.error);
    const byCode = new Map<string, string>(l.rows.map((r) => [String(r.languageConstant?.code), String(r.languageConstant?.resourceName)]));
    const missingL = plan.languages.filter((c) => !byCode.has(c));
    if (missingL.length) return defect(`no Google Ads language constant for ${missingL.join(", ")}`);
    lang = plan.languages.map((c) => byCode.get(c)!);
  }
  return { geo: plan.countries.map((c) => byCountry.get(c)!), lang };
}

/** The atomic operation list: budget, paused campaign, criteria, ad group, keywords, responsive search ad. */
export function launchOperations(customerId: string, plan: LaunchPlan, account: Account, constants: { geo: string[]; lang: string[] }): unknown[] {
  const budget = `customers/${customerId}/campaignBudgets/-1`;
  const campaign = `customers/${customerId}/campaigns/-2`;
  const adGroup = `customers/${customerId}/adGroups/-3`;
  const micros = (minor: number) => minorToMicros(minor, plan.currency)!;
  const bidding: Record<string, unknown> =
    plan.strategy === "manual_cpc" ? { manualCpc: {} } : plan.strategy === "maximize_clicks" ? { targetSpend: plan.maxCpcMinor !== null ? { cpcBidCeilingMicros: String(micros(plan.maxCpcMinor)) } : {} } : { maximizeConversions: {} };
  return [
    { campaignBudgetOperation: { create: { resourceName: budget, name: `${plan.name} budget`, period: "CUSTOM_PERIOD", totalAmountMicros: String(micros(plan.totalMinor)), explicitlyShared: false, deliveryMethod: "STANDARD" } } },
    {
      campaignOperation: {
        create: {
          resourceName: campaign,
          name: plan.name,
          status: "PAUSED",
          advertisingChannelType: "SEARCH",
          campaignBudget: budget,
          startDateTime: accountDateTime(plan.startsAt, account.timeZone),
          endDateTime: accountDateTime(plan.endsAt, account.timeZone),
          networkSettings: plan.network,
          containsEuPoliticalAdvertising: plan.euPolitical,
          geoTargetTypeSetting: { positiveGeoTargetType: plan.positiveGeoTargetType, negativeGeoTargetType: "PRESENCE" },
          ...bidding,
        },
      },
    },
    ...constants.geo.map((g) => ({ campaignCriterionOperation: { create: { campaign, location: { geoTargetConstant: g } } } })),
    ...constants.lang.map((l) => ({ campaignCriterionOperation: { create: { campaign, language: { languageConstant: l } } } })),
    { adGroupOperation: { create: { resourceName: adGroup, name: `${plan.name} ad group`, campaign, status: "ENABLED", type: "SEARCH_STANDARD", ...(plan.strategy === "manual_cpc" ? { cpcBidMicros: String(micros(plan.maxCpcMinor!)) } : {}) } } },
    ...plan.keywords.map((k) => ({ adGroupCriterionOperation: { create: { adGroup, status: "ENABLED", keyword: { text: k.text, matchType: k.matchType } } } })),
    {
      adGroupAdOperation: {
        create: {
          adGroup,
          status: "ENABLED",
          ad: { finalUrls: [plan.finalUrl], responsiveSearchAd: { headlines: plan.headlines.map((text) => ({ text })), descriptions: plan.descriptions.map((text) => ({ text })), ...(plan.path1 ? { path1: plan.path1 } : {}), ...(plan.path2 ? { path2: plan.path2 } : {}) } },
        },
      },
    },
  ];
}

const READBACK_FIELDS = [
  "campaign.id", "campaign.name", "campaign.status", "campaign.advertising_channel_type", "campaign.start_date_time", "campaign.end_date_time",
  "campaign.network_settings.target_google_search", "campaign.network_settings.target_search_network", "campaign.network_settings.target_content_network", "campaign.network_settings.target_partner_search_network",
  "campaign.bidding_strategy", "campaign.bidding_strategy_type", "campaign.contains_eu_political_advertising", "campaign.geo_target_type_setting.positive_geo_target_type",
  "campaign_budget.resource_name", "campaign_budget.period", "campaign_budget.total_amount_micros", "campaign_budget.amount_micros", "campaign_budget.explicitly_shared", "campaign_budget.reference_count", "campaign_budget.delivery_method",
].join(", ");

async function readCampaign(ctx: ProviderContext, s: Session, where: string): Promise<{ rows: any[] } | { error: HttpResult }> {
  return search(ctx, s, `SELECT ${READBACK_FIELDS} FROM campaign WHERE ${where}`);
}

export interface ReadBack {
  campaignId: string;
  status: string;
  sharedBudget: boolean;
  portfolioBidding: boolean;
  budgetResourceName: string | null;
  period: string | null;
  totalAmountMicros: number | null;
  amountMicros: number | null;
  referenceCount: number | null;
  startDateTime: string | null;
  endDateTime: string | null;
  biddingStrategyType: string | null;
  raw: unknown;
}

function readBackOf(row: any): ReadBack {
  const c = row?.campaign ?? {};
  const b = row?.campaignBudget ?? {};
  const refs = int(b.referenceCount);
  return {
    campaignId: String(c.id ?? ""),
    status: String(c.status ?? ""),
    // A budget is shared when it says so or when more than one campaign uses it.
    sharedBudget: b.explicitlyShared === true || (refs !== null && refs > 1),
    portfolioBidding: !!c.biddingStrategy,
    budgetResourceName: b.resourceName ?? null,
    period: b.period ?? null,
    totalAmountMicros: int(b.totalAmountMicros),
    amountMicros: int(b.amountMicros),
    referenceCount: refs,
    startDateTime: c.startDateTime ?? null,
    endDateTime: c.endDateTime ?? null,
    biddingStrategyType: c.biddingStrategyType ?? null,
    raw: summarise(row),
  };
}

/** Every difference between the read-back and the approved plan (empty when they match). */
export function compareLaunch(row: any, plan: LaunchPlan, account: Account, expectStatus: "PAUSED" | "ENABLED"): string[] {
  const c = row?.campaign ?? {};
  const b = row?.campaignBudget ?? {};
  const n = c.networkSettings ?? {};
  const diffs: string[] = [];
  const eq = (what: string, got: unknown, want: unknown) => {
    if (got !== want) diffs.push(`${what}: platform has ${JSON.stringify(got ?? null)}, approved ${JSON.stringify(want)}`);
  };
  eq("status", c.status, expectStatus);
  eq("name", c.name, plan.name);
  eq("advertising_channel_type", c.advertisingChannelType, "SEARCH");
  eq("start_date_time", c.startDateTime, accountDateTime(plan.startsAt, account.timeZone));
  eq("end_date_time", c.endDateTime, accountDateTime(plan.endsAt, account.timeZone));
  // Booleans read as false when absent (proto3 JSON may omit defaults; unconfirmed for these optional fields).
  eq("network_settings.target_google_search", n.targetGoogleSearch === true, plan.network.targetGoogleSearch);
  eq("network_settings.target_search_network", n.targetSearchNetwork === true, plan.network.targetSearchNetwork);
  eq("network_settings.target_content_network", n.targetContentNetwork === true, plan.network.targetContentNetwork);
  eq("network_settings.target_partner_search_network", n.targetPartnerSearchNetwork === true, plan.network.targetPartnerSearchNetwork);
  eq("bidding_strategy (portfolio)", c.biddingStrategy ? String(c.biddingStrategy) : null, null);
  eq("bidding_strategy_type", c.biddingStrategyType, BIDDING_TYPE[plan.strategy]);
  eq("contains_eu_political_advertising", c.containsEuPoliticalAdvertising, plan.euPolitical);
  eq("geo_target_type_setting.positive_geo_target_type", c.geoTargetTypeSetting?.positiveGeoTargetType, plan.positiveGeoTargetType);
  eq("campaign_budget.period", b.period, "CUSTOM_PERIOD");
  eq("campaign_budget.total_amount_micros", int(b.totalAmountMicros), minorToMicros(plan.totalMinor, plan.currency));
  eq("campaign_budget.explicitly_shared", b.explicitlyShared === true, false);
  eq("campaign_budget.delivery_method", b.deliveryMethod, "STANDARD");
  const refs = int(b.referenceCount);
  if (refs !== null && refs > 1) diffs.push(`campaign_budget.reference_count: ${refs} campaigns use the budget`);
  return diffs;
}

async function launch(ctx: ProviderContext, input: { accountId: string; externalAccountId: string; actionKey: string; payload: Record<string, any> }): Promise<ExecuteResult> {
  const s = await session(ctx, input.accountId, input.externalAccountId, input.payload);
  if (isFailure(s)) return { outcome: "failed", failure: s };
  const plan = await planLaunch(input.payload, input.actionKey, ctx.now());
  if (isFailure(plan)) return { outcome: "failed", failure: plan };
  const account = await readAccount(ctx, s);
  if (isFailure(account)) return { outcome: "failed", failure: account };
  if (account.currency !== plan.currency) return { outcome: "failed", failure: deny(`the approval is in ${plan.currency} but the Google Ads account bills in ${account.currency}`) };
  const constants = await resolveConstants(ctx, s, plan);
  if (isFailure(constants)) return { outcome: "failed", failure: constants };
  const mutateOperations = launchOperations(s.customerId, plan, account, constants);

  // 1. validate_only: the whole request is validated and nothing is created.
  const v = await post(ctx, s, "googleAds:mutate", { mutateOperations, partialFailure: false, validateOnly: true });
  if (!okResponse(v)) return { outcome: "failed", failure: v.kind === "transport" ? { class: "transient", message: `validation request: ${v.error}` } : adsFailure(ctx, v) };

  // 2. The atomic create: everything succeeds or nothing is created.
  const r = await post(ctx, s, "googleAds:mutate", { mutateOperations, partialFailure: false, validateOnly: false, responseContentType: "RESOURCE_NAME_ONLY" });
  if (r.kind === "transport") return { outcome: "unknown", reason: `${r.error} after the create request was sent; campaign "${plan.name}"` };
  if (r.status >= 500) return { outcome: "unknown", reason: `Google Ads answered ${r.status} to the create request; campaign "${plan.name}" may exist` };
  if (r.status < 200 || r.status >= 300) return { outcome: "failed", failure: adsFailure(ctx, r) };
  const results: any[] = r.body?.mutateOperationResponses ?? [];
  const campaignRn = results.map((x) => x?.campaignResult?.resourceName).find(Boolean) as string | undefined;
  const campaignId = campaignRn?.split("/").pop();
  if (!campaignId || !isId(campaignId)) return { outcome: "unknown", reason: `Google Ads answered ${r.status} without the campaign resource name` };
  const evidence: Record<string, unknown> = { campaignId, campaignName: plan.name, resources: results.map((x) => Object.values(x ?? {})[0]).map((x: any) => x?.resourceName ?? null), partialFailure: false };
  const leftPaused = (f: FailureInfo, why: string): ExecuteResult => ({ outcome: "failed", failure: { ...f, message: `campaign ${campaignId} was created and left PAUSED: ${why}: ${f.message}`.slice(0, 600) } });

  // 3. Read back and compare with the approval before anything can serve.
  const rb = await readCampaign(ctx, s, `campaign.id = ${campaignId}`);
  if ("error" in rb) return leftPaused(adsFailure(ctx, rb.error), "read-back failed");
  const row = rb.rows[0];
  if (!row) return leftPaused({ class: "no_progress", message: "the campaign was not returned by the read-back" }, "read-back empty");
  const diffs = compareLaunch(row, plan, account, "PAUSED");
  if (diffs.length) return leftPaused(deny(diffs.join("; ")), "read-back does not match the approval");

  // 4. Enable: one update naming exactly this campaign.
  const e = await post(ctx, s, "campaigns:mutate", { operations: [{ update: { resourceName: `customers/${s.customerId}/campaigns/${campaignId}`, status: "ENABLED" }, updateMask: "status" }], partialFailure: false, validateOnly: false });
  if (e.kind === "transport") return { outcome: "unknown", reason: `${e.error} after the enable request for campaign ${campaignId}` };
  if (e.status >= 500) return { outcome: "unknown", reason: `Google Ads answered ${e.status} to the enable request for campaign ${campaignId}` };
  if (e.status < 200 || e.status >= 300) return leftPaused(adsFailure(ctx, e), "enable refused");
  return { outcome: "submitted", externalId: campaignId, publicUrl: null, raw: { ...evidence, readBack: { ...readBackOf(row), status: "ENABLED" }, requestIds: s.requestIds } };
}

// ---------------------------------------------------------------------------------------------------------------
// Pause and reduce: exactly one managed campaign, never where spend could move elsewhere.
// ---------------------------------------------------------------------------------------------------------------

function managedTarget(payload: Record<string, any>): string | FailureInfo {
  const id = String(payload.campaignId ?? "");
  const managed: string[] = Array.isArray(payload.managedCampaignIds) ? payload.managedCampaignIds.map(String) : [];
  if (!isId(id)) return deny("the request must name one campaign id");
  if (!managed.includes(id)) return deny(`campaign ${id} is not a managed campaign; unrelated campaigns are never touched`);
  return id;
}

async function stopTarget(ctx: ProviderContext, s: Session, id: string): Promise<ReadBack | FailureInfo> {
  const r = await readCampaign(ctx, s, `campaign.id = ${id}`);
  if ("error" in r) return adsFailure(ctx, r.error);
  const row = r.rows[0];
  if (!row || row.campaign?.status === "REMOVED") return { class: "not_found", message: `campaign ${id} not found` };
  const rb = readBackOf(row);
  if (rb.sharedBudget) return deny(`campaign ${id} uses a shared budget: pausing or reducing it could move spend to other campaigns`);
  if (rb.portfolioBidding) return deny(`campaign ${id} uses a portfolio bidding strategy: a change could move spend to other campaigns`);
  return rb;
}

async function pause(ctx: ProviderContext, input: { accountId: string; externalAccountId: string; payload: Record<string, any> }): Promise<ExecuteResult> {
  const id = managedTarget(input.payload);
  if (isFailure(id)) return { outcome: "failed", failure: id };
  const s = await session(ctx, input.accountId, input.externalAccountId, input.payload);
  if (isFailure(s)) return { outcome: "failed", failure: s };
  const rb = await stopTarget(ctx, s, id);
  if (isFailure(rb)) return { outcome: "failed", failure: rb };
  if (rb.status === "PAUSED") return { outcome: "submitted", externalId: id, publicUrl: null, raw: { alreadyPaused: true, requestIds: s.requestIds } };
  const r = await post(ctx, s, "campaigns:mutate", { operations: [{ update: { resourceName: `customers/${s.customerId}/campaigns/${id}`, status: "PAUSED" }, updateMask: "status" }], partialFailure: false, validateOnly: false });
  if (r.kind === "transport") return { outcome: "unknown", reason: `${r.error} after the pause request for campaign ${id}` };
  if (r.status >= 500) return { outcome: "unknown", reason: `Google Ads answered ${r.status} to the pause request for campaign ${id}` };
  if (r.status < 200 || r.status >= 300) return { outcome: "failed", failure: adsFailure(ctx, r) };
  return { outcome: "submitted", externalId: id, publicUrl: null, raw: { paused: `customers/${s.customerId}/campaigns/${id}`, requestIds: s.requestIds } };
}

async function reduce(ctx: ProviderContext, input: { accountId: string; externalAccountId: string; payload: Record<string, any> }): Promise<ExecuteResult> {
  const id = managedTarget(input.payload);
  if (isFailure(id)) return { outcome: "failed", failure: id };
  const newMinor = Number(input.payload.newAmountMinor);
  if (!Number.isInteger(newMinor) || newMinor <= 0) return { outcome: "failed", failure: defect("newAmountMinor must be a positive integer") };
  const s = await session(ctx, input.accountId, input.externalAccountId, input.payload);
  if (isFailure(s)) return { outcome: "failed", failure: s };
  const rb = await stopTarget(ctx, s, id);
  if (isFailure(rb)) return { outcome: "failed", failure: rb };
  const account = await readAccount(ctx, s);
  if (isFailure(account)) return { outcome: "failed", failure: account };
  const currency = String(input.payload.currency ?? account.currency).toUpperCase();
  if (currency !== account.currency) return { outcome: "failed", failure: deny(`the reduction is in ${currency} but the account bills in ${account.currency}`) };
  const isTotal = rb.period === "CUSTOM_PERIOD";
  const kind = input.payload.budgetKind;
  if (kind && kind !== (isTotal ? "total" : "daily")) return { outcome: "failed", failure: deny(`the request reduces a ${kind} budget but campaign ${id} has a ${isTotal ? "total" : "daily"} budget`) };
  const current = isTotal ? rb.totalAmountMicros : rb.amountMicros;
  const next = minorToMicros(newMinor, currency);
  if (current === null || next === null || !rb.budgetResourceName) return { outcome: "failed", failure: { class: "transient", message: "the current budget could not be read" } };
  if (next >= current) return { outcome: "failed", failure: deny(`a reduction must lower the budget: ${next} micros is not below ${current}`) };
  if (isTotal) {
    // A total budget is never lowered below what the campaign has already spent (lifetime metrics; GAQL with no date
    // filter reports all time according to Google's API forum, unconfirmed on a first-party page).
    const m = await search(ctx, s, `SELECT campaign.id, metrics.cost_micros FROM campaign WHERE campaign.id = ${id}`);
    if ("error" in m) return { outcome: "failed", failure: adsFailure(ctx, m.error) };
    const spent = int(m.rows[0]?.metrics?.costMicros);
    if (spent === null) return { outcome: "failed", failure: deny(`spend so far on campaign ${id} is unknown, so a lower total cannot be checked against it`) };
    if (next < spent) return { outcome: "failed", failure: deny(`the new total (${next} micros) is below what campaign ${id} has already spent (${spent} micros)`) };
  }
  const field = isTotal ? "total_amount_micros" : "amount_micros";
  const r = await post(ctx, s, "campaignBudgets:mutate", { operations: [{ update: { resourceName: rb.budgetResourceName, [isTotal ? "totalAmountMicros" : "amountMicros"]: String(next) }, updateMask: field }], partialFailure: false, validateOnly: false });
  if (r.kind === "transport") return { outcome: "unknown", reason: `${r.error} after the budget update for campaign ${id}` };
  if (r.status >= 500) return { outcome: "unknown", reason: `Google Ads answered ${r.status} to the budget update for campaign ${id}` };
  if (r.status < 200 || r.status >= 300) return { outcome: "failed", failure: adsFailure(ctx, r) };
  return { outcome: "submitted", externalId: id, publicUrl: null, raw: { budget: rb.budgetResourceName, field, fromMicros: current, toMicros: next, requestIds: s.requestIds } };
}

// ---------------------------------------------------------------------------------------------------------------
// Reconcile: reads only.
// ---------------------------------------------------------------------------------------------------------------

async function reconcileLaunch(ctx: ProviderContext, s: Session, input: { actionKey: string; externalId: string | null; payload: Record<string, any> }): Promise<ReconcileResult> {
  const name = await uniqueCampaignName(input.payload, input.actionKey);
  const where = input.externalId && isId(input.externalId) ? `campaign.id = ${input.externalId}` : `campaign.name = ${gaqlString(name)} AND campaign.status != 'REMOVED'`;
  const r = await readCampaign(ctx, s, where);
  if ("error" in r) return { state: "unknown", evidence: { reason: "campaign read failed", status: statusOf(r.error) } };
  if (!r.rows.length) return { state: "not_found", evidence: { searched: input.externalId ? `campaign ${input.externalId}` : `campaign named "${name}"` } };
  if (r.rows.length > 1) return { state: "unknown", evidence: { reason: "more than one campaign carries this action's name", campaignIds: r.rows.map((x) => x.campaign?.id) } };
  const row = r.rows[0];
  const rb = readBackOf(row);
  const evidence: Record<string, unknown> = { externalId: rb.campaignId, campaignName: row.campaign?.name, readBack: rb, matchedOn: input.externalId ? "campaign id" : "unique campaign name" };
  if (rb.status === "PAUSED") return { state: "failed", evidence: { ...evidence, reason: "the campaign exists but was never enabled: it stays PAUSED; enabling it needs a fresh approval" } };
  if (rb.status !== "ENABLED") return { state: "failed", evidence: { ...evidence, reason: `campaign status ${rb.status}` } };
  // The approved terms the read-back must still show. The start may legitimately be the launch time (when the approved
  // start had passed), so it is not compared here; it was compared before the campaign was enabled.
  const account = await readAccount(ctx, s);
  if (isFailure(account)) return { state: "unknown", evidence: { ...evidence, reason: `account read failed: ${account.class}` } };
  const plan = await planLaunch(input.payload, input.actionKey, ctx.now(), { checkWindow: false });
  if (isFailure(plan)) return { state: "unknown", evidence: { ...evidence, reason: `approved terms could not be rebuilt: ${plan.message}` } };
  const diffs = compareLaunch(row, plan, account, "ENABLED").filter((d) => !d.startsWith("start_date_time"));
  if (diffs.length) return { state: "failed", evidence: { ...evidence, mismatch: diffs, needsPause: true } };
  const ads = await search(ctx, s, `SELECT ad_group_ad.ad.id, ad_group_ad.status, ad_group_ad.policy_summary.approval_status, ad_group_ad.policy_summary.review_status FROM ad_group_ad WHERE campaign.id = ${rb.campaignId}`);
  if ("error" in ads) return { state: "submitted", evidence: { ...evidence, adReview: "could not be read" } };
  const approvals = ads.rows.map((x) => String(x.adGroupAd?.policySummary?.approvalStatus ?? "UNSPECIFIED"));
  if (approvals.some((a) => a === "APPROVED" || a === "APPROVED_LIMITED")) return { state: "verified", externalId: rb.campaignId, publicUrl: null, evidence: { ...evidence, adApproval: approvals, method: "GAQL read-back: campaign ENABLED with the approved settings and an approved ad" } };
  if (approvals.length && approvals.every((a) => a === "DISAPPROVED")) return { state: "delivered_not_public", evidence: { ...evidence, adApproval: approvals, reason: "every ad is disapproved: the campaign cannot serve" } };
  return { state: "submitted", evidence: { ...evidence, adApproval: approvals, reason: "ads are still under review" } };
}

export const googleAdsAdapter: ProviderAdapter = {
  id: "googleads",
  hostKeys: [HOST],
  operations: GOOGLE_ADS_OPERATIONS,

  // The same launch planner the execute call runs, without the network: an approval is never spent on terms that
  // the platform cannot take (creative limits, keywords, a flight the total budget cannot cover, bidding).
  async preflight(input) {
    if (input.operation !== OP_CREATE) return null;
    const r = await planLaunch(input.payload, input.actionKey, input.now);
    return "class" in r ? r : null;
  },

  async execute(ctx, input): Promise<ExecuteResult> {
    const spec = GOOGLE_ADS_OPERATIONS.find((o) => o.id === input.operation);
    if (!spec || spec.isRead) return { outcome: "failed", failure: deny(`unknown write operation ${input.operation}`) };
    if (spec.spendEffect === "provider_plan_or_billing") return { outcome: "failed", failure: deny("provider plan and billing changes are outside Overvoid") };
    if (input.operation === OP_CREATE) return launch(ctx, input);
    if (input.operation === OP_PAUSE) return pause(ctx, input);
    return reduce(ctx, input);
  },

  async reconcile(ctx, input): Promise<ReconcileResult> {
    const s = await session(ctx, input.accountId, input.externalAccountId, input.payload);
    if (isFailure(s)) return { state: "unknown", evidence: { reason: s.message } };
    if (input.operation === OP_CREATE) return reconcileLaunch(ctx, s, input);
    const id = input.externalId ?? String(input.payload.campaignId ?? "");
    if (!isId(id)) return { state: "unknown", evidence: { reason: "no campaign id to check" } };
    const r = await readCampaign(ctx, s, `campaign.id = ${id}`);
    if ("error" in r) return { state: "unknown", evidence: { reason: "campaign read failed", status: statusOf(r.error) } };
    const row = r.rows[0];
    if (!row) return { state: "not_found", evidence: { campaignId: id } };
    const rb = readBackOf(row);
    if (input.operation === OP_PAUSE) {
      return rb.status === "PAUSED" ? { state: "verified", externalId: id, evidence: { campaignId: id, status: rb.status, method: "GAQL read of campaign.status" } } : { state: "not_found", evidence: { campaignId: id, status: rb.status, reason: "the campaign is not paused" } };
    }
    const account = await readAccount(ctx, s);
    const want = isFailure(account) ? null : minorToMicros(Number(input.payload.newAmountMinor), account.currency);
    const got = rb.period === "CUSTOM_PERIOD" ? rb.totalAmountMicros : rb.amountMicros;
    if (want === null || got === null) return { state: "unknown", evidence: { campaignId: id, reason: "budget or currency could not be read" } };
    return got === want ? { state: "verified", externalId: id, evidence: { campaignId: id, budget: rb.budgetResourceName, micros: got, method: "GAQL read of the campaign budget" } } : { state: "not_found", evidence: { campaignId: id, micros: got, wanted: want } };
  },

  async read(ctx, input): Promise<ReadResult> {
    if (input.operation !== OP_REPORT) throw new Error(`googleads: unknown read operation ${input.operation}`);
    if (!input.accountId || !input.externalAccountId) throw Object.assign(new Error("googleads read: no account"), { failure: missingCredential(input.accountId) });
    const s = await session(ctx, input.accountId, input.externalAccountId, input.params as Record<string, any>);
    if (isFailure(s)) throw Object.assign(new Error(`googleads read: ${s.message}`), { failure: s });
    const ids = (Array.isArray(input.params.campaignIds) ? input.params.campaignIds : []).map(String).filter(isId);
    const date = (x: unknown) => (typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x) ? x : null);
    const since = date(input.params.since);
    const until = date(input.params.until);
    const where = [ids.length ? `campaign.id IN (${ids.join(", ")})` : null, since && until ? `segments.date BETWEEN '${since}' AND '${until}'` : null].filter(Boolean).join(" AND ");
    const query = `SELECT campaign.id, campaign.name, campaign.status, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions FROM campaign${where ? ` WHERE ${where}` : ""}`;
    const pageToken = typeof input.cursor.pageToken === "string" ? input.cursor.pageToken : undefined;
    const acct = await readAccount(ctx, s);
    if (isFailure(acct)) throw Object.assign(new Error(`googleads read failed: ${acct.class}: ${acct.message}`), { failure: acct });
    const r = await post(ctx, s, "googleAds:search", pageToken ? { query, pageToken } : { query });
    const ok = okResponse(r);
    if (!ok) throw readFailure(ctx, r);
    const observedAt = ctx.now().toISOString();
    const items: DiscoveryItem[] = ((ok.body?.results ?? []) as any[]).map((row) => {
      const m = row.metrics ?? {};
      const cost = int(m.costMicros);
      return {
        externalId: String(row.campaign?.id ?? ""),
        observedAt,
        url: "",
        text: String(row.campaign?.name ?? ""),
        kind: "campaign",
        author: null,
        metrics: { spend_minor: cost === null ? null : microsToMinor(cost, acct.currency), impressions: int(m.impressions), clicks: int(m.clicks), conversions: int(m.conversions) },
        meta: { status: row.campaign?.status ?? null, currency: acct.currency, costMicros: cost, since, until },
      };
    });
    return { items, cursor: ok.body?.nextPageToken ? { pageToken: ok.body.nextPageToken } : {}, usage: { reads: 2 } };
  },

  async metrics(ctx, input): Promise<{ items: MetricItem[] }> {
    const observedAt = ctx.now().toISOString();
    const names = ["spend_minor", "impressions", "clicks", "conversions"];
    const unknown = (id: string): MetricItem[] => names.map((metric) => ({ externalId: id, metric, value: null, observedAt }));
    const ids = input.externalIds.filter(isId);
    if (!ids.length) return { items: input.externalIds.flatMap(unknown) };
    const s = await session(ctx, input.accountId, input.externalAccountId);
    if (isFailure(s)) throw Object.assign(new Error(`googleads metrics: ${s.message}`), { failure: s });
    const acct = await readAccount(ctx, s);
    if (isFailure(acct)) throw Object.assign(new Error(`googleads metrics failed: ${acct.class}: ${acct.message}`), { failure: acct });
    // No date filter: lifetime totals of each campaign (Google's documented date-range page does not state the
    // default; unconfirmed that an undated query covers all time, as Google's API forum answers say).
    const r = await search(ctx, s, `SELECT campaign.id, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions FROM campaign WHERE campaign.id IN (${ids.join(", ")})`);
    if ("error" in r) throw readFailure(ctx, r.error);
    const byId = new Map<string, any>(r.rows.map((row) => [String(row.campaign?.id), row.metrics ?? {}]));
    const items: MetricItem[] = [];
    for (const id of input.externalIds) {
      const m = byId.get(id);
      if (!m) {
        // Not returned is unknown, never zero.
        items.push(...unknown(id));
        continue;
      }
      const cost = int(m.costMicros);
      items.push(
        { externalId: id, metric: "spend_minor", value: cost === null ? null : microsToMinor(cost, acct.currency), observedAt },
        { externalId: id, metric: "impressions", value: int(m.impressions), observedAt },
        { externalId: id, metric: "clicks", value: int(m.clicks), observedAt },
        { externalId: id, metric: "conversions", value: int(m.conversions), observedAt },
      );
    }
    return { items };
  },

  async probe(ctx, input) {
    // Read-only: one GAQL search of the customer. No validate_only mutate, no campaign.
    const s = await session(ctx, input.accountId, input.externalAccountId);
    if (isFailure(s)) return { ok: false, detail: `${s.class}: ${s.message}` };
    const a = await readAccount(ctx, s);
    if (isFailure(a)) return { ok: false, detail: `${a.class}: ${a.message}` };
    return { ok: true, detail: `customer read succeeded (currency ${a.currency}, time zone ${a.timeZone}); write access depends on the Cloud project's access level` };
  },
};
