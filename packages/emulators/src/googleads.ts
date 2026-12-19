/**
 * Google Ads API (REST, v26) emulator for tests and simulation, built from the documented shapes cited in
 * src/providers/googleads/adapter.ts SOURCES (read 2026-12-19). What it implements:
 * - POST /customers/{id}/googleAds:mutate: MutateGoogleAdsRequest with mutateOperations (campaign budget, campaign,
 *   campaign criterion, ad group, ad group criterion and ad group ad creates), negative temporary resource names
 *   referenced by later operations, all-or-nothing when partialFailure is false, validateOnly (validates and returns
 *   an empty response, nothing is created), mutateOperationResponses with the created resource names.
 * - POST /customers/{id}/campaigns:mutate and /campaignBudgets:mutate: update operations with an updateMask.
 * - POST /customers/{id}/googleAds:search: a small GAQL subset (SELECT ... FROM ... WHERE a AND b ... LIMIT n with =,
 *   !=, IN, BETWEEN) over customer, campaign (with its campaign_budget and metrics), ad_group_ad, geo_target_constant
 *   and language_constant; fixed page size (10,000 documented; settable here) and nextPageToken.
 * - Documented validation: campaign status defaults to ENABLED on create; DUPLICATE_CAMPAIGN_NAME; a total budget is
 *   period CUSTOM_PERIOD with total_amount_micros and without amount_micros, must not be explicitly shared, and its
 *   campaign needs an end date (END_DATE_TIME_REQUIRED_FOR_TOTAL_BUDGET); the budget period cannot change; RSAs need
 *   3–15 headlines of up to 30 characters and 2–4 descriptions of up to 90; contains_eu_political_advertising is
 *   required on new campaigns (v26).
 * - Errors as google.rpc.Status with a GoogleAdsFailure detail: 401 OAUTH_TOKEN_INVALID for an unknown token, 403
 *   USER_PERMISSION_DENIED for a customer the token cannot access, 429 QuotaError RESOURCE_EXHAUSTED with
 *   QuotaErrorDetails.retry_delay, 400 for validation errors. A `request-id` header on every response.
 * Error codes whose exact enum names the cited pages do not show are prefixed EMULATOR_ so they are never mistaken for
 * Google's own. Ad review ("accepted but not serving") is set with setAdReview.
 */
import { bearer, json, type EmulatedRequest, type EmulatedResponse } from "./router";

export interface GadsBudget {
  id: string;
  customerId: string;
  name: string;
  period: string;
  amountMicros: string | null;
  totalAmountMicros: string | null;
  explicitlyShared: boolean;
  deliveryMethod: string;
  status: string;
}
export interface GadsCampaign {
  id: string;
  customerId: string;
  name: string;
  status: string;
  advertisingChannelType: string;
  budgetId: string;
  startDateTime: string | null;
  endDateTime: string | null;
  networkSettings: Record<string, boolean>;
  biddingStrategy: string | null;
  biddingStrategyType: string;
  bidding: Record<string, unknown>;
  containsEuPoliticalAdvertising: string;
  geoTargetTypeSetting: Record<string, string>;
}
export interface GadsCriterion { id: string; campaignId: string; kind: "location" | "language"; constant: string }
export interface GadsAdGroup { id: string; campaignId: string; name: string; status: string; type: string; cpcBidMicros: string | null }
export interface GadsKeyword { id: string; adGroupId: string; campaignId: string; text: string; matchType: string; status: string }
export interface GadsAd { id: string; adGroupId: string; campaignId: string; status: string; finalUrls: string[]; headlines: string[]; descriptions: string[]; path1: string | null; path2: string | null; approvalStatus: string; reviewStatus: string }
export interface GadsDaily { campaignId: string; date: string; costMicros: number; impressions: number; clicks: number; conversions: number }

export interface GoogleAdsEmulator {
  host: string;
  handle: (req: EmulatedRequest) => EmulatedResponse;
  customers: Map<string, { currencyCode: string; timeZone: string }>;
  budgets: Map<string, GadsBudget>;
  campaigns: Map<string, GadsCampaign>;
  criteria: GadsCriterion[];
  adGroups: Map<string, GadsAdGroup>;
  keywords: GadsKeyword[];
  ads: Map<string, GadsAd>;
  daily: GadsDaily[];
  /** Headers of each request, without credentials (developer-token presence only). */
  seen: Array<{ path: string; loginCustomerId: string | null; developerToken: boolean }>;
  addCustomer(id: string, c: { currencyCode: string; timeZone: string }): void;
  /** token -> customer ids it can access (directly, or through a manager given in login-customer-id). */
  grant(token: string, customerId: string): void;
  addManager(managerId: string, clientIds: string[]): void;
  addGeo(countryCode: string, id: string, targetType?: string): void;
  addLanguage(code: string, id: string): void;
  addMetrics(campaignId: string, date: string, m: { costMicros: number; impressions: number; clicks: number; conversions: number }): void;
  /** An existing campaign (not created by Overvoid), e.g. on a shared budget or portfolio strategy. */
  seedCampaign(c: { customerId: string; name: string; status?: string; budget: Partial<GadsBudget>; biddingStrategy?: string | null; biddingStrategyType?: string }): GadsCampaign;
  setAdReview(campaignId: string, approvalStatus: string, reviewStatus?: string): void;
  /** Called on every campaign as it is committed; tests use it to make the platform store something different. */
  tamper: ((c: GadsCampaign, b: GadsBudget) => void) | null;
  /** The next `times` requests get 429 RESOURCE_EXHAUSTED with this retry delay. */
  throttle(times: number, retryDelaySeconds: number): void;
  pageSize: number;
}

export function googleAdsFailure(httpStatus: number, errors: Array<{ kind: string; value: string; message?: string; retryDelaySeconds?: number }>, requestId = "emu-request"): EmulatedResponse {
  const status = ({ 400: "INVALID_ARGUMENT", 401: "UNAUTHENTICATED", 403: "PERMISSION_DENIED", 404: "NOT_FOUND", 429: "RESOURCE_EXHAUSTED", 500: "INTERNAL" } as Record<number, string>)[httpStatus] ?? "UNKNOWN";
  return json(
    httpStatus,
    {
      error: {
        code: httpStatus,
        message: errors[0]?.message ?? status,
        status,
        details: [
          {
            "@type": "type.googleapis.com/google.ads.googleads.v26.errors.GoogleAdsFailure",
            errors: errors.map((e) => ({ errorCode: { [e.kind]: e.value }, message: e.message ?? e.value, ...(e.retryDelaySeconds !== undefined ? { details: { quotaErrorDetails: { rateScope: "DEVELOPER", rateName: "Requests per developer per day", retryDelay: `${e.retryDelaySeconds}s` } } } : {}) })),
            requestId,
          },
        ],
      },
    },
    { "request-id": requestId },
  );
}

// ---------------------------------------------------------------------------------------------------------------
// GAQL subset.
// ---------------------------------------------------------------------------------------------------------------

type Cond = { field: string; op: "=" | "!=" | "IN" | "BETWEEN" | ">" | "<" | ">=" | "<="; values: string[] };
interface Query { select: string[]; from: string; where: Cond[]; limit: number | null }

function parseGaql(q: string): Query | string {
  const m = /^\s*SELECT\s+(.+?)\s+FROM\s+([a-z_]+)(?:\s+WHERE\s+(.+?))?(?:\s+ORDER\s+BY\s+.+?)?(?:\s+LIMIT\s+(\d+))?\s*$/is.exec(q);
  if (!m) return "query does not parse";
  const select = m[1]!.split(",").map((s) => s.trim()).filter(Boolean);
  const where: Cond[] = [];
  if (m[3]) {
    const re = /\s*('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|\(|\)|,|!=|>=|<=|=|>|<|[A-Za-z_][\w.]*|-?\d+(?:\.\d+)?)/y;
    const toks: string[] = [];
    let t: RegExpExecArray | null;
    re.lastIndex = 0;
    while (re.lastIndex < m[3].length && (t = re.exec(m[3]))) toks.push(t[1]!);
    if (re.lastIndex < m[3].trimEnd().length) return "unexpected input in WHERE";
    const lit = (s: string | undefined) => (s === undefined ? "" : /^['"]/.test(s) ? s.slice(1, -1) : /^(TRUE|FALSE)$/i.test(s) ? s.toLowerCase() : s);
    let i = 0;
    while (i < toks.length) {
      const field = toks[i++]!;
      const op = toks[i++]?.toUpperCase();
      if (op === "IN") {
        if (toks[i++] !== "(") return "IN needs (";
        const values: string[] = [];
        while (i < toks.length && toks[i] !== ")") {
          if (toks[i] !== ",") values.push(lit(toks[i]));
          i++;
        }
        i++;
        where.push({ field, op: "IN", values });
      } else if (op === "BETWEEN") {
        const a = lit(toks[i++]);
        if (toks[i++]?.toUpperCase() !== "AND") return "BETWEEN needs AND";
        where.push({ field, op: "BETWEEN", values: [a, lit(toks[i++])] });
      } else if (op && ["=", "!=", ">", "<", ">=", "<="].includes(op)) {
        where.push({ field, op: op as Cond["op"], values: [lit(toks[i++])] });
      } else return `unsupported operator ${op}`;
      if (i < toks.length && toks[i++]!.toUpperCase() !== "AND") return "conditions are joined with AND";
    }
  }
  return { select, from: m[2]!, where, limit: m[4] ? Number(m[4]) : null };
}

const camel = (s: string) => s.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
const pathOf = (field: string) => field.split(".").map(camel);
function getPath(obj: any, path: string[]): unknown {
  let cur = obj;
  for (const p of path) {
    if (cur === null || cur === undefined) return undefined;
    cur = cur[p];
  }
  return cur;
}
function setPath(obj: any, path: string[], v: unknown) {
  let cur = obj;
  for (const p of path.slice(0, -1)) cur = cur[p] ??= {};
  cur[path[path.length - 1]!] = v;
}
function matches(row: any, c: Cond): boolean {
  if (c.field === "segments.date") return true; // applied to metrics, not to rows
  const v = getPath(row, pathOf(c.field));
  const s = v === undefined || v === null ? "" : String(v);
  switch (c.op) {
    case "=":
      return s === c.values[0];
    case "!=":
      return s !== c.values[0];
    case "IN":
      return c.values.includes(s);
    case "BETWEEN":
      return s >= c.values[0]! && s <= c.values[1]!;
    case ">":
      return Number(s) > Number(c.values[0]);
    case "<":
      return Number(s) < Number(c.values[0]);
    case ">=":
      return Number(s) >= Number(c.values[0]);
    case "<=":
      return Number(s) <= Number(c.values[0]);
  }
}

export function createGoogleAdsEmulator(opts: { now: () => Date; host?: string }): GoogleAdsEmulator {
  const host = opts.host ?? "googleads.emulator.local";
  const customers = new Map<string, { currencyCode: string; timeZone: string }>();
  const access = new Map<string, Set<string>>();
  const managers = new Map<string, Set<string>>();
  const geos: Array<{ id: string; countryCode: string; targetType: string; status: string }> = [];
  const langs: Array<{ id: string; code: string }> = [];
  const budgets = new Map<string, GadsBudget>();
  const campaigns = new Map<string, GadsCampaign>();
  const criteria: GadsCriterion[] = [];
  const adGroups = new Map<string, GadsAdGroup>();
  const keywords: GadsKeyword[] = [];
  const ads = new Map<string, GadsAd>();
  const daily: GadsDaily[] = [];
  const seen: GoogleAdsEmulator["seen"] = [];
  let nextId = 9_000_000_000;
  let requestSeq = 0;
  let throttled: { left: number; delay: number } = { left: 0, delay: 0 };
  const newId = () => String(nextId++);

  const rn = {
    budget: (b: GadsBudget) => `customers/${b.customerId}/campaignBudgets/${b.id}`,
    campaign: (c: GadsCampaign) => `customers/${c.customerId}/campaigns/${c.id}`,
  };

  const refCount = (budgetId: string) => [...campaigns.values()].filter((c) => c.budgetId === budgetId && c.status !== "REMOVED").length;

  function campaignRow(c: GadsCampaign, dateRange: [string, string] | null, withMetrics: boolean): any {
    const b = budgets.get(c.budgetId)!;
    const row: any = {
      campaign: {
        resourceName: rn.campaign(c),
        id: c.id,
        name: c.name,
        status: c.status,
        advertisingChannelType: c.advertisingChannelType,
        startDateTime: c.startDateTime ?? undefined,
        endDateTime: c.endDateTime ?? undefined,
        networkSettings: { ...c.networkSettings },
        biddingStrategy: c.biddingStrategy ?? undefined,
        biddingStrategyType: c.biddingStrategyType,
        containsEuPoliticalAdvertising: c.containsEuPoliticalAdvertising,
        geoTargetTypeSetting: { ...c.geoTargetTypeSetting },
        campaignBudget: rn.budget(b),
        ...c.bidding,
      },
      campaignBudget: {
        resourceName: rn.budget(b),
        id: b.id,
        name: b.name,
        period: b.period,
        amountMicros: b.amountMicros ?? undefined,
        totalAmountMicros: b.totalAmountMicros ?? undefined,
        explicitlyShared: b.explicitlyShared,
        referenceCount: String(refCount(b.id)),
        deliveryMethod: b.deliveryMethod,
        status: b.status,
      },
    };
    if (withMetrics) {
      const days = daily.filter((d) => d.campaignId === c.id && (!dateRange || (d.date >= dateRange[0] && d.date <= dateRange[1])));
      const sum = (k: "costMicros" | "impressions" | "clicks" | "conversions") => days.reduce((a, d) => a + d[k], 0);
      row.metrics = { costMicros: String(sum("costMicros")), impressions: String(sum("impressions")), clicks: String(sum("clicks")), conversions: sum("conversions") };
    }
    return row;
  }

  function rowsFor(customerId: string, q: Query): any[] | null {
    const range = q.where.find((c) => c.field === "segments.date" && c.op === "BETWEEN");
    const dateRange = range ? ([range.values[0]!, range.values[1]!] as [string, string]) : null;
    const wantsMetrics = q.select.some((s) => s.startsWith("metrics."));
    switch (q.from) {
      case "customer": {
        const c = customers.get(customerId)!;
        return [{ customer: { resourceName: `customers/${customerId}`, id: customerId, currencyCode: c.currencyCode, timeZone: c.timeZone } }];
      }
      case "campaign":
        return [...campaigns.values()].filter((c) => c.customerId === customerId).map((c) => campaignRow(c, dateRange, wantsMetrics));
      case "ad_group_ad":
        return [...ads.values()]
          .filter((a) => campaigns.get(a.campaignId)?.customerId === customerId)
          .map((a) => ({
            adGroupAd: { resourceName: `customers/${customerId}/adGroupAds/${a.adGroupId}~${a.id}`, status: a.status, ad: { id: a.id, finalUrls: a.finalUrls }, policySummary: { approvalStatus: a.approvalStatus, reviewStatus: a.reviewStatus } },
            adGroup: { id: a.adGroupId },
            campaign: { id: a.campaignId, resourceName: `customers/${customerId}/campaigns/${a.campaignId}` },
          }));
      case "geo_target_constant":
        return geos.map((g) => ({ geoTargetConstant: { resourceName: `geoTargetConstants/${g.id}`, id: g.id, countryCode: g.countryCode, targetType: g.targetType, status: g.status } }));
      case "language_constant":
        return langs.map((l) => ({ languageConstant: { resourceName: `languageConstants/${l.id}`, id: l.id, code: l.code } }));
      default:
        return null;
    }
  }

  function project(row: any, select: string[]): any {
    const out: any = {};
    for (const f of select) {
      const v = getPath(row, pathOf(f));
      if (v !== undefined) setPath(out, pathOf(f), v);
    }
    return out;
  }

  // -------------------------------------------------------------------------------------------------------------
  // Mutations.
  // -------------------------------------------------------------------------------------------------------------

  type Err = { kind: string; value: string; message?: string };
  const BIDDING_FIELDS: Record<string, string> = { manualCpc: "MANUAL_CPC", targetSpend: "TARGET_SPEND", maximizeConversions: "MAXIMIZE_CONVERSIONS", targetCpa: "TARGET_CPA", targetRoas: "TARGET_ROAS", targetImpressionShare: "TARGET_IMPRESSION_SHARE", maximizeConversionValue: "MAXIMIZE_CONVERSION_VALUE" };
  const DATE_TIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

  function applyMutate(customerId: string, ops: any[]): { results: any[]; commit: () => void } | { errors: Err[] } {
    const temp = new Map<string, string>(); // temporary resource name -> real id
    const staged = { budgets: new Map<string, GadsBudget>(), campaigns: new Map<string, GadsCampaign>(), criteria: [] as GadsCriterion[], adGroups: new Map<string, GadsAdGroup>(), keywords: [] as GadsKeyword[], ads: new Map<string, GadsAd>() };
    const results: any[] = [];
    const errors: Err[] = [];
    const resolve = (ref: unknown, kind: string): string | null => {
      const s = String(ref ?? "");
      if (temp.has(s)) return temp.get(s)!;
      const m = new RegExp(`^customers/${customerId}/${kind}/(\\d+)$`).exec(s);
      return m ? m[1]! : null;
    };
    const minUnit = (micros: number) => micros % 10_000 === 0; // one hundredth of a unit for two-decimal currencies
    for (const [i, op] of ops.entries()) {
      const fail = (kind: string, value: string, message?: string) => errors.push({ kind, value, message: `operation ${i}: ${message ?? value}` });
      if (op.campaignBudgetOperation?.create) {
        const c = op.campaignBudgetOperation.create;
        const period = c.period ?? "DAILY";
        if (!c.name) fail("requestError", "REQUIRED_FIELD_MISSING", "name");
        if (period === "CUSTOM_PERIOD") {
          if (c.totalAmountMicros === undefined) fail("requestError", "REQUIRED_FIELD_MISSING", "total_amount_micros");
          if (c.amountMicros !== undefined) fail("campaignBudgetError", "EMULATOR_AMOUNT_AND_TOTAL_SET", "total_amount_micros cannot be combined with amount_micros");
          if (c.explicitlyShared !== false) fail("campaignBudgetError", "EMULATOR_TOTAL_BUDGET_MUST_NOT_BE_SHARED", "explicitly_shared must be false for a total budget");
        } else if (c.amountMicros === undefined) fail("requestError", "REQUIRED_FIELD_MISSING", "amount_micros");
        const amt = Number(c.totalAmountMicros ?? c.amountMicros ?? 0);
        if (amt > 0 && !minUnit(amt)) fail("campaignBudgetError", "NON_MULTIPLE_OF_MINIMUM_CURRENCY_UNIT");
        if (amt <= 0) fail("campaignBudgetError", "MONEY_AMOUNT_LESS_THAN_CURRENCY_MINIMUM_CPC");
        const b: GadsBudget = { id: newId(), customerId, name: String(c.name ?? ""), period, amountMicros: c.amountMicros !== undefined ? String(c.amountMicros) : null, totalAmountMicros: c.totalAmountMicros !== undefined ? String(c.totalAmountMicros) : null, explicitlyShared: c.explicitlyShared ?? true, deliveryMethod: c.deliveryMethod ?? "STANDARD", status: "ENABLED" };
        if (c.resourceName) temp.set(c.resourceName, b.id);
        staged.budgets.set(b.id, b);
        results.push({ campaignBudgetResult: { resourceName: rn.budget(b) } });
      } else if (op.campaignOperation?.create) {
        const c = op.campaignOperation.create;
        if (!c.name) fail("requestError", "REQUIRED_FIELD_MISSING", "name");
        if (!c.advertisingChannelType) fail("requestError", "REQUIRED_FIELD_MISSING", "advertising_channel_type");
        if (!c.containsEuPoliticalAdvertising) fail("requestError", "REQUIRED_FIELD_MISSING", "contains_eu_political_advertising");
        const dup = [...campaigns.values(), ...staged.campaigns.values()].some((x) => x.customerId === customerId && x.name === c.name && x.status !== "REMOVED");
        if (dup) fail("campaignError", "DUPLICATE_CAMPAIGN_NAME");
        const budgetId = resolve(c.campaignBudget, "campaignBudgets");
        const budget = budgetId ? staged.budgets.get(budgetId) ?? budgets.get(budgetId) : undefined;
        if (!budget) fail("requestError", "REQUIRED_FIELD_MISSING", "campaign_budget");
        if (budget?.period === "CUSTOM_PERIOD" && !c.endDateTime) fail("campaignError", "END_DATE_TIME_REQUIRED_FOR_TOTAL_BUDGET");
        for (const f of ["startDateTime", "endDateTime"]) if (c[f] !== undefined && !DATE_TIME.test(String(c[f]))) fail("dateError", "EMULATOR_INVALID_DATE_TIME_FORMAT", f);
        if (c.startDateTime && c.endDateTime && String(c.endDateTime) <= String(c.startDateTime)) fail("dateRangeError", "EMULATOR_END_BEFORE_START");
        const biddingKeys = Object.keys(BIDDING_FIELDS).filter((k) => c[k] !== undefined);
        if (biddingKeys.length + (c.biddingStrategy ? 1 : 0) !== 1) fail("campaignError", "EMULATOR_ONE_BIDDING_SCHEME", "exactly one bidding scheme");
        const camp: GadsCampaign = {
          id: newId(), customerId, name: String(c.name ?? ""), status: c.status ?? "ENABLED", advertisingChannelType: String(c.advertisingChannelType ?? ""), budgetId: budgetId ?? "",
          startDateTime: c.startDateTime ?? null, endDateTime: c.endDateTime ?? null,
          networkSettings: { targetGoogleSearch: !!c.networkSettings?.targetGoogleSearch, targetSearchNetwork: !!c.networkSettings?.targetSearchNetwork, targetContentNetwork: !!c.networkSettings?.targetContentNetwork, targetPartnerSearchNetwork: !!c.networkSettings?.targetPartnerSearchNetwork },
          biddingStrategy: c.biddingStrategy ?? null, biddingStrategyType: c.biddingStrategy ? "TARGET_SPEND" : BIDDING_FIELDS[biddingKeys[0] ?? ""] ?? "UNSPECIFIED",
          bidding: Object.fromEntries(biddingKeys.map((k) => [k, c[k]])),
          containsEuPoliticalAdvertising: String(c.containsEuPoliticalAdvertising ?? ""),
          geoTargetTypeSetting: { positiveGeoTargetType: c.geoTargetTypeSetting?.positiveGeoTargetType ?? "PRESENCE_OR_INTEREST", negativeGeoTargetType: c.geoTargetTypeSetting?.negativeGeoTargetType ?? "PRESENCE" },
        };
        if (c.resourceName) temp.set(c.resourceName, camp.id);
        staged.campaigns.set(camp.id, camp);
        results.push({ campaignResult: { resourceName: rn.campaign(camp) } });
      } else if (op.campaignCriterionOperation?.create) {
        const c = op.campaignCriterionOperation.create;
        const campaignId = resolve(c.campaign, "campaigns");
        if (!campaignId) fail("requestError", "REQUIRED_FIELD_MISSING", "campaign");
        const geo = c.location?.geoTargetConstant;
        const lang = c.language?.languageConstant;
        if (geo && !geos.some((g) => `geoTargetConstants/${g.id}` === geo)) fail("criterionError", "EMULATOR_INVALID_GEO_TARGET_CONSTANT");
        if (lang && !langs.some((l) => `languageConstants/${l.id}` === lang)) fail("criterionError", "EMULATOR_INVALID_LANGUAGE_CONSTANT");
        if (!geo && !lang) fail("requestError", "REQUIRED_FIELD_MISSING", "criterion");
        const cr: GadsCriterion = { id: newId(), campaignId: campaignId ?? "", kind: geo ? "location" : "language", constant: String(geo ?? lang ?? "") };
        staged.criteria.push(cr);
        results.push({ campaignCriterionResult: { resourceName: `customers/${customerId}/campaignCriteria/${cr.campaignId}~${cr.id}` } });
      } else if (op.adGroupOperation?.create) {
        const c = op.adGroupOperation.create;
        const campaignId = resolve(c.campaign, "campaigns");
        if (!campaignId) fail("requestError", "REQUIRED_FIELD_MISSING", "campaign");
        if (!c.name) fail("requestError", "REQUIRED_FIELD_MISSING", "name");
        const g: GadsAdGroup = { id: newId(), campaignId: campaignId ?? "", name: String(c.name ?? ""), status: c.status ?? "ENABLED", type: c.type ?? "SEARCH_STANDARD", cpcBidMicros: c.cpcBidMicros ?? null };
        if (c.resourceName) temp.set(c.resourceName, g.id);
        staged.adGroups.set(g.id, g);
        results.push({ adGroupResult: { resourceName: `customers/${customerId}/adGroups/${g.id}` } });
      } else if (op.adGroupCriterionOperation?.create) {
        const c = op.adGroupCriterionOperation.create;
        const adGroupId = resolve(c.adGroup, "adGroups");
        const g = adGroupId ? staged.adGroups.get(adGroupId) ?? adGroups.get(adGroupId) : undefined;
        if (!g) fail("requestError", "REQUIRED_FIELD_MISSING", "ad_group");
        if (!c.keyword?.text) fail("requestError", "REQUIRED_FIELD_MISSING", "keyword.text");
        const k: GadsKeyword = { id: newId(), adGroupId: adGroupId ?? "", campaignId: g?.campaignId ?? "", text: String(c.keyword?.text ?? ""), matchType: String(c.keyword?.matchType ?? ""), status: c.status ?? "ENABLED" };
        staged.keywords.push(k);
        results.push({ adGroupCriterionResult: { resourceName: `customers/${customerId}/adGroupCriteria/${k.adGroupId}~${k.id}` } });
      } else if (op.adGroupAdOperation?.create) {
        const c = op.adGroupAdOperation.create;
        const adGroupId = resolve(c.adGroup, "adGroups");
        const g = adGroupId ? staged.adGroups.get(adGroupId) ?? adGroups.get(adGroupId) : undefined;
        if (!g) fail("requestError", "REQUIRED_FIELD_MISSING", "ad_group");
        const rsa = c.ad?.responsiveSearchAd ?? {};
        const h = (rsa.headlines ?? []).map((x: any) => String(x?.text ?? ""));
        const d = (rsa.descriptions ?? []).map((x: any) => String(x?.text ?? ""));
        if (h.length < 3) fail("collectionSizeError", "EMULATOR_TOO_FEW", "headlines");
        if (h.length > 15) fail("collectionSizeError", "EMULATOR_TOO_MANY", "headlines");
        if (d.length < 2) fail("collectionSizeError", "EMULATOR_TOO_FEW", "descriptions");
        if (d.length > 4) fail("collectionSizeError", "EMULATOR_TOO_MANY", "descriptions");
        if (h.some((x: string) => [...x].length > 30) || d.some((x: string) => [...x].length > 90)) fail("stringLengthError", "TOO_LONG");
        if (!c.ad?.finalUrls?.length) fail("requestError", "REQUIRED_FIELD_MISSING", "final_urls");
        const a: GadsAd = { id: newId(), adGroupId: adGroupId ?? "", campaignId: g?.campaignId ?? "", status: c.status ?? "ENABLED", finalUrls: c.ad?.finalUrls ?? [], headlines: h, descriptions: d, path1: rsa.path1 ?? null, path2: rsa.path2 ?? null, approvalStatus: "UNKNOWN", reviewStatus: "REVIEW_IN_PROGRESS" };
        staged.ads.set(a.id, a);
        results.push({ adGroupAdResult: { resourceName: `customers/${customerId}/adGroupAds/${a.adGroupId}~${a.id}` } });
      } else {
        fail("requestError", "EMULATOR_UNSUPPORTED_OPERATION", Object.keys(op ?? {}).join(","));
      }
    }
    if (errors.length) return { errors };
    return {
      results,
      commit: () => {
        for (const [id, b] of staged.budgets) budgets.set(id, b);
        for (const [id, c] of staged.campaigns) {
          campaigns.set(id, c);
          tamper?.(c, budgets.get(c.budgetId)!);
        }
        criteria.push(...staged.criteria);
        for (const [id, g] of staged.adGroups) adGroups.set(id, g);
        keywords.push(...staged.keywords);
        for (const [id, a] of staged.ads) ads.set(id, a);
      },
    };
  }

  function applyUpdates(customerId: string, kind: "campaigns" | "campaignBudgets", ops: any[], validateOnly: boolean): EmulatedResponse {
    const errors: Err[] = [];
    const changes: Array<() => void> = [];
    const results: any[] = [];
    for (const [i, op] of ops.entries()) {
      const u = op?.update;
      const mask = String(op?.updateMask ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      const id = new RegExp(`^customers/${customerId}/${kind}/(\\d+)$`).exec(String(u?.resourceName ?? ""))?.[1];
      if (!u || !id || !mask.length) {
        errors.push({ kind: "requestError", value: "REQUIRED_FIELD_MISSING", message: `operation ${i}: update, resource_name and update_mask` });
        continue;
      }
      if (kind === "campaigns") {
        const c = campaigns.get(id);
        if (!c || c.customerId !== customerId) {
          errors.push({ kind: "mutateError", value: "RESOURCE_NOT_FOUND", message: `operation ${i}: campaign ${id}` });
          continue;
        }
        for (const f of mask) {
          if (f !== "status") errors.push({ kind: "requestError", value: "EMULATOR_UNSUPPORTED_FIELD", message: f });
          else if (!["ENABLED", "PAUSED", "REMOVED"].includes(String(u.status))) errors.push({ kind: "requestError", value: "EMULATOR_INVALID_ENUM", message: String(u.status) });
        }
        changes.push(() => void (c.status = String(u.status)));
      } else {
        const b = budgets.get(id);
        if (!b || b.customerId !== customerId) {
          errors.push({ kind: "mutateError", value: "RESOURCE_NOT_FOUND", message: `operation ${i}: budget ${id}` });
          continue;
        }
        for (const f of mask) {
          if (f === "period") errors.push({ kind: "fieldError", value: "EMULATOR_IMMUTABLE_FIELD", message: "period cannot change" });
          else if (f === "total_amount_micros" && b.period !== "CUSTOM_PERIOD") errors.push({ kind: "campaignBudgetError", value: "EMULATOR_AMOUNT_AND_TOTAL_SET", message: "total_amount_micros needs CUSTOM_PERIOD" });
          else if (f === "amount_micros" && b.period === "CUSTOM_PERIOD") errors.push({ kind: "campaignBudgetError", value: "EMULATOR_AMOUNT_AND_TOTAL_SET", message: "amount_micros cannot be set on a total budget" });
          else if (f !== "total_amount_micros" && f !== "amount_micros") errors.push({ kind: "requestError", value: "EMULATOR_UNSUPPORTED_FIELD", message: f });
        }
        const v = String(u.totalAmountMicros ?? u.amountMicros ?? "");
        if (!/^\d+$/.test(v) || !(Number(v) > 0) || Number(v) % 10_000 !== 0) errors.push({ kind: "campaignBudgetError", value: "NON_MULTIPLE_OF_MINIMUM_CURRENCY_UNIT" });
        changes.push(() => {
          if (mask.includes("total_amount_micros")) b.totalAmountMicros = v;
          if (mask.includes("amount_micros")) b.amountMicros = v;
        });
      }
      results.push({ resourceName: u.resourceName });
    }
    if (errors.length) return googleAdsFailure(400, errors, nextRequestId());
    if (validateOnly) return json(200, {}, { "request-id": nextRequestId() });
    for (const c of changes) c();
    return json(200, { results }, { "request-id": nextRequestId() });
  }

  const nextRequestId = () => `emu-${++requestSeq}`;
  let tamper: GoogleAdsEmulator["tamper"] = null;

  const handle = (req: EmulatedRequest): EmulatedResponse => {
    const path = req.url.pathname.replace(/^\/v\d+/, "");
    const login = req.headers.get("login-customer-id");
    seen.push({ path, loginCustomerId: login, developerToken: req.headers.has("developer-token") });
    if (throttled.left > 0) {
      throttled.left--;
      return googleAdsFailure(429, [{ kind: "quotaError", value: "RESOURCE_EXHAUSTED", message: "Too many requests. Retry in the time given.", retryDelaySeconds: throttled.delay }], nextRequestId());
    }
    const token = bearer(req);
    if (!token || !access.has(token)) return googleAdsFailure(401, [{ kind: "authenticationError", value: "OAUTH_TOKEN_INVALID", message: "The OAuth token in the header is not valid." }], nextRequestId());
    const m = /^\/customers\/(\d+)\/(googleAds:mutate|googleAds:search|campaigns:mutate|campaignBudgets:mutate)$/.exec(path);
    if (!m || req.method !== "POST") return googleAdsFailure(404, [{ kind: "requestError", value: "EMULATOR_UNKNOWN_METHOD", message: `${req.method} ${path}` }], nextRequestId());
    const customerId = m[1]!;
    if (!customers.has(customerId)) return googleAdsFailure(400, [{ kind: "authenticationError", value: "CUSTOMER_NOT_FOUND", message: "No customer found for the provided customer id." }], nextRequestId());
    const mine = access.get(token)!;
    const viaManager = !!login && mine.has(login) && !!managers.get(login)?.has(customerId);
    if (!mine.has(customerId) && !viaManager) return googleAdsFailure(403, [{ kind: "authorizationError", value: "USER_PERMISSION_DENIED", message: "User doesn't have permission to access customer." }], nextRequestId());
    const body = req.body && typeof req.body === "object" ? req.body : {};

    if (m[2] === "googleAds:search") {
      const q = parseGaql(String(body.query ?? ""));
      if (typeof q === "string") return googleAdsFailure(400, [{ kind: "queryError", value: "EMULATOR_UNSUPPORTED_QUERY", message: q }], nextRequestId());
      const all = rowsFor(customerId, q);
      if (!all) return googleAdsFailure(400, [{ kind: "queryError", value: "EMULATOR_UNSUPPORTED_RESOURCE", message: q.from }], nextRequestId());
      let rows = all.filter((r) => q.where.every((c) => matches(r, c)));
      if (q.limit !== null) rows = rows.slice(0, q.limit);
      const start = body.pageToken ? Number(Buffer.from(String(body.pageToken), "base64url").toString()) : 0;
      if (!Number.isInteger(start) || start < 0) return googleAdsFailure(400, [{ kind: "requestError", value: "INVALID_PAGE_TOKEN" }], nextRequestId());
      const page = rows.slice(start, start + api.pageSize).map((r) => project(r, q.select));
      const next = start + api.pageSize < rows.length ? Buffer.from(String(start + api.pageSize)).toString("base64url") : undefined;
      return json(200, { results: page, ...(next ? { nextPageToken: next } : {}), fieldMask: q.select.map((s) => pathOf(s).join(".")).join(",") }, { "request-id": nextRequestId() });
    }
    if (m[2] === "googleAds:mutate") {
      const ops = Array.isArray(body.mutateOperations) ? body.mutateOperations : [];
      if (!ops.length) return googleAdsFailure(400, [{ kind: "requestError", value: "REQUIRED_FIELD_MISSING", message: "mutate_operations" }], nextRequestId());
      if (body.partialFailure === true) return googleAdsFailure(400, [{ kind: "requestError", value: "EMULATOR_PARTIAL_FAILURE_UNSUPPORTED" }], nextRequestId());
      const r = applyMutate(customerId, ops);
      if ("errors" in r) return googleAdsFailure(400, r.errors, nextRequestId());
      if (body.validateOnly === true) return json(200, {}, { "request-id": nextRequestId() });
      r.commit();
      return json(200, { mutateOperationResponses: r.results }, { "request-id": nextRequestId() });
    }
    const ops = Array.isArray(body.operations) ? body.operations : [];
    return applyUpdates(customerId, m[2] === "campaigns:mutate" ? "campaigns" : "campaignBudgets", ops, body.validateOnly === true);
  };

  const api: GoogleAdsEmulator = {
    host, handle, customers, budgets, campaigns, criteria, adGroups, keywords, ads, daily, seen,
    addCustomer: (id, c) => void customers.set(id, c),
    grant: (token, customerId) => void access.set(token, new Set([...(access.get(token) ?? []), customerId])),
    addManager: (managerId, clientIds) => void managers.set(managerId, new Set(clientIds)),
    addGeo: (countryCode, id, targetType = "Country") => void geos.push({ id, countryCode, targetType, status: "ENABLED" }),
    addLanguage: (code, id) => void langs.push({ id, code }),
    addMetrics: (campaignId, date, m) => void daily.push({ campaignId, date, ...m }),
    seedCampaign: (s) => {
      const b: GadsBudget = { id: newId(), customerId: s.customerId, name: `${s.name} budget`, period: "DAILY", amountMicros: "10000000", totalAmountMicros: null, explicitlyShared: false, deliveryMethod: "STANDARD", status: "ENABLED", ...s.budget };
      budgets.set(b.id, b);
      const c: GadsCampaign = { id: newId(), customerId: s.customerId, name: s.name, status: s.status ?? "ENABLED", advertisingChannelType: "SEARCH", budgetId: b.id, startDateTime: null, endDateTime: null, networkSettings: { targetGoogleSearch: true, targetSearchNetwork: false, targetContentNetwork: false, targetPartnerSearchNetwork: false }, biddingStrategy: s.biddingStrategy ?? null, biddingStrategyType: s.biddingStrategyType ?? (s.biddingStrategy ? "TARGET_SPEND" : "MANUAL_CPC"), bidding: s.biddingStrategy ? {} : { manualCpc: {} }, containsEuPoliticalAdvertising: "DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING", geoTargetTypeSetting: { positiveGeoTargetType: "PRESENCE", negativeGeoTargetType: "PRESENCE" } };
      campaigns.set(c.id, c);
      return c;
    },
    setAdReview: (campaignId, approvalStatus, reviewStatus = "REVIEWED") => {
      for (const a of ads.values()) if (a.campaignId === campaignId) Object.assign(a, { approvalStatus, reviewStatus });
    },
    get tamper() {
      return tamper;
    },
    set tamper(f) {
      tamper = f;
    },
    throttle: (times, retryDelaySeconds) => void (throttled = { left: times, delay: retryDelaySeconds }),
    pageSize: 10_000,
  };
  return api;
}
