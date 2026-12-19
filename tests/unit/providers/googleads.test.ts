/**
 * Contract tests: the real Google Ads adapter against the Google Ads emulator through the fetch router. The router's
 * ledger is the judge of what reached the provider. Google Ads reads are POSTs (googleAds:search) and validate_only
 * mutates are POSTs that change nothing, so effects are counted on the mutate paths with validateOnly false.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../../packages/emulators/src/router";
import { createGoogleAdsEmulator, type GoogleAdsEmulator } from "../../../packages/emulators/src/googleads";
import { googleAdsAdapter, GOOGLE_ADS_OPERATIONS, HOSTS } from "@/providers/googleads";
import type { DiscoveryItem, ProviderContext } from "@/providers/types";

const HOST = "googleads.emulator.local";
const CID = "1234567890";
const ACCT = "acct-gads";
const TOKEN = "made-up-oauth-token";

let now: Date;
let router: Router;
let gads: GoogleAdsEmulator;
let creds: Record<string, string | null>;
let ctx: ProviderContext;

beforeEach(() => {
  now = new Date("2027-01-04T12:00:00Z");
  router = createRouter();
  gads = createGoogleAdsEmulator({ now: () => now });
  router.register(HOST, gads.handle);
  gads.addCustomer(CID, { currencyCode: "USD", timeZone: "America/New_York" });
  gads.grant(TOKEN, CID);
  gads.addGeo("US", "2840");
  gads.addGeo("GB", "2826");
  gads.addLanguage("en", "1000");
  creds = { [ACCT]: TOKEN };
  ctx = { fetch: router.fetch, baseUrl: (k) => `https://${k}.emulator.local`, credential: async (id) => creds[id] ?? null, now: () => now };
});

const launchPayload = (over: Record<string, any> = {}): Record<string, any> => {
  const base: Record<string, any> = {
    name: "SEO buyers test",
    approved: { totalBudgetMinor: 45_000, maxTotalMinor: 50_000, reserveMinor: 5_000, currency: "USD", startsAt: "2027-01-05T00:00:00.000Z", endsAt: "2027-01-19T00:00:00.000Z", sharedBudget: false, portfolioBidding: false, bidding: { strategy: "maximize_clicks", portfolio: false }, placements: { network: "search" }, locations: ["US", "GB"] },
    campaign: {
      platform: "google_ads",
      objective: "qualified_visits",
      destination: "https://legiit.com/categories/seo",
      creative: { form: "search_ad", headlines: ["Hire an SEO freelancer", "SEO audits on Legiit", "Compare SEO services"], descriptions: ["Browse SEO services with fixed prices and real reviews.", "Order an SEO audit in minutes and track delivery."] },
      targeting: { intents: ["hire_seo"], locations: ["US", "GB"], languages: ["en"], keywords: ["hire seo freelancer", "seo audit service"], expansion: { lookalike: false, broadMatch: false, interestExpansion: false } },
      bidding: { strategy: "maximize_clicks", portfolio: false },
      budget: { shared: false },
      placements: { network: "search" },
    },
  };
  return { ...base, ...over, approved: { ...base.approved, ...over.approved }, campaign: { ...base.campaign, ...over.campaign } };
};

const exec = (operation: string, payload: Record<string, any>, actionKey = "paid:prop-1:v1") => googleAdsAdapter.execute(ctx, { operation, accountId: ACCT, externalAccountId: CID, actionKey, payload });
const reconcile = (operation: string, externalId: string | null, payload: Record<string, any>, actionKey = "paid:prop-1:v1") =>
  googleAdsAdapter.reconcile(ctx, { operation, accountId: ACCT, externalAccountId: CID, actionKey, externalId, contentHash: "h", publicUrl: null, payload });

/** Mutations that took effect (validate_only requests and searches excluded). */
const realMutations = () => router.ledger.filter((e) => e.host === HOST && e.tookEffect && e.path.endsWith(":mutate") && e.body?.validateOnly !== true);
const mutateCalls = () => router.ledger.filter((e) => e.host === HOST && e.path.endsWith(":mutate"));

/** Inject a router fault on the real (not validate_only) create request only. */
function faultOnRealCreate(fault: { kind: "timeout_after_success" | "status"; status?: number }) {
  ctx.fetch = async (input, init) => {
    if (String(input).endsWith("/googleAds:mutate") && String(init?.body ?? "").includes('"validateOnly":false')) router.inject({ host: HOST, method: "POST", path: `/customers/${CID}/googleAds:mutate`, ...fault });
    return router.fetch(input, init);
  };
}

describe("Google Ads adapter: operation declarations", () => {
  it("tags every operation with spend effect, action kinds, verification, restriction sources and a v26 endpoint", () => {
    expect(HOSTS).toEqual({ googleads: "https://googleads.googleapis.com/v26" });
    expect(googleAdsAdapter.hostKeys).toEqual(["googleads"]);
    for (const op of GOOGLE_ADS_OPERATIONS) {
      expect(op.provider).toBe("googleads");
      expect(op.channel).toBe("google_ads");
      expect(op.spendEffect).not.toBe("provider_plan_or_billing");
      expect(op.restriction.sources.length).toBeGreaterThan(0);
      for (const s of op.restriction.sources) expect(s.readAt).toBe("2026-12-19");
      expect(op.endpoint.url).toMatch(/^https:\/\/googleads\.googleapis\.com\/v26\/customers\/\{customerId\}\//);
      expect(op.endpoint.docs).toMatch(/^https:\/\/developers\.google\.com\/google-ads\/api\//);
      expect(op.limits?.source.url).toMatch(/^https:\/\//);
      if (!op.isRead) expect(op.actionKinds.length).toBeGreaterThan(0);
      if (!op.isRead) expect(op.verification).toBe("provider_read");
    }
    const byId = Object.fromEntries(GOOGLE_ADS_OPERATIONS.map((o) => [o.id, o]));
    expect(byId["googleads.campaigns.create"]).toMatchObject({ spendEffect: "may_commit_or_increase", actionKinds: ["paid_launch"], isRead: false });
    expect(byId["googleads.campaigns.pause"]).toMatchObject({ spendEffect: "reduce_or_stop", actionKinds: ["paid_pause"], isRead: false });
    expect(byId["googleads.budgets.reduce"]).toMatchObject({ spendEffect: "reduce_or_stop", actionKinds: ["paid_reduce"], isRead: false });
    expect(byId["googleads.reporting.read"]).toMatchObject({ spendEffect: "none", actionKinds: [], isRead: true, readKind: "metrics", verification: "none" });
    expect(GOOGLE_ADS_OPERATIONS.map((o) => o.id).join(" ")).not.toMatch(/billing|plan|credit|account_budget/i);
  });
});

describe("Google Ads adapter: launch", () => {
  it("validates, creates everything PAUSED with a non-shared total budget in one atomic mutate, reads back, then enables", async () => {
    const r = await exec("googleads.campaigns.create", launchPayload());
    expect(r.outcome).toBe("submitted");
    const id = r.outcome === "submitted" ? r.externalId : "";

    const calls = mutateCalls();
    expect(calls.map((c) => `${c.path.split("/").pop()}:${c.body?.validateOnly}`)).toEqual(["googleAds:mutate:true", "googleAds:mutate:false", "campaigns:mutate:false"]);
    expect(calls[0]!.body.mutateOperations).toEqual(calls[1]!.body.mutateOperations);
    expect(calls[1]!.body.partialFailure).toBe(false);

    const ops = calls[1]!.body.mutateOperations as any[];
    expect(ops[0]).toEqual({ campaignBudgetOperation: { create: { resourceName: `customers/${CID}/campaignBudgets/-1`, name: expect.stringMatching(/ budget$/), period: "CUSTOM_PERIOD", totalAmountMicros: "450000000", explicitlyShared: false, deliveryMethod: "STANDARD" } } });
    expect(ops[1].campaignOperation.create).toEqual({
      resourceName: `customers/${CID}/campaigns/-2`,
      name: expect.stringMatching(/^SEO buyers test \[ov-[0-9a-f]{16}\]$/),
      status: "PAUSED",
      advertisingChannelType: "SEARCH",
      campaignBudget: `customers/${CID}/campaignBudgets/-1`,
      startDateTime: "2027-01-04 19:00:00",
      endDateTime: "2027-01-18 19:00:00",
      networkSettings: { targetGoogleSearch: true, targetSearchNetwork: false, targetContentNetwork: false, targetPartnerSearchNetwork: false },
      containsEuPoliticalAdvertising: "DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING",
      geoTargetTypeSetting: { positiveGeoTargetType: "PRESENCE", negativeGeoTargetType: "PRESENCE" },
      targetSpend: {},
    });
    expect(ops.filter((o) => o.campaignCriterionOperation).map((o) => o.campaignCriterionOperation.create.location?.geoTargetConstant ?? o.campaignCriterionOperation.create.language?.languageConstant)).toEqual(["geoTargetConstants/2840", "geoTargetConstants/2826", "languageConstants/1000"]);
    expect(ops.filter((o) => o.adGroupCriterionOperation).map((o) => o.adGroupCriterionOperation.create.keyword)).toEqual([{ text: "hire seo freelancer", matchType: "EXACT" }, { text: "seo audit service", matchType: "EXACT" }]);
    const ad = ops.find((o) => o.adGroupAdOperation).adGroupAdOperation.create.ad;
    expect(ad.finalUrls).toEqual(["https://legiit.com/categories/seo"]);
    expect(ad.responsiveSearchAd.headlines).toHaveLength(3);

    // The read-back came after the create and before the enable, while the campaign was paused.
    const seqCreate = calls[1]!.seq;
    const seqEnable = calls[2]!.seq;
    const readBack = router.ledger.filter((e) => e.seq > seqCreate && e.seq < seqEnable && e.path.endsWith("googleAds:search"));
    expect(readBack).toHaveLength(1);
    expect(readBack[0]!.body.query).toContain(`campaign.id = ${id}`);
    expect(calls[2]!.body).toEqual({ operations: [{ update: { resourceName: `customers/${CID}/campaigns/${id}`, status: "ENABLED" }, updateMask: "status" }], partialFailure: false, validateOnly: false });

    // Exactly one campaign, one budget, enabled, total budget not shared.
    expect(gads.campaigns.size).toBe(1);
    const c = gads.campaigns.get(id)!;
    expect(c.status).toBe("ENABLED");
    expect(gads.budgets.get(c.budgetId)).toMatchObject({ period: "CUSTOM_PERIOD", totalAmountMicros: "450000000", amountMicros: null, explicitlyShared: false });
    expect(realMutations()).toHaveLength(2);
    if (r.outcome === "submitted") expect((r.raw as any).readBack).toMatchObject({ sharedBudget: false, portfolioBidding: false, status: "ENABLED" });
  });

  it("leaves the campaign PAUSED and fails when the read-back does not match the approval", async () => {
    gads.tamper = (c) => void (c.networkSettings.targetContentNetwork = true);
    const r = await exec("googleads.campaigns.create", launchPayload());
    expect(r.outcome).toBe("failed");
    if (r.outcome === "failed") {
      expect(r.failure.class).toBe("policy_denial");
      expect(r.failure.message).toMatch(/left PAUSED/);
      expect(r.failure.message).toMatch(/target_content_network/);
    }
    expect([...gads.campaigns.values()].map((c) => c.status)).toEqual(["PAUSED"]);
    expect(mutateCalls().some((c) => c.path.endsWith("campaigns:mutate"))).toBe(false);
  });

  it("leaves the campaign PAUSED when the budget read back differs from the approved total", async () => {
    gads.tamper = (_c, b) => void (b.totalAmountMicros = "500000000");
    const r = await exec("googleads.campaigns.create", launchPayload());
    expect(r.outcome === "failed" && r.failure.message).toMatch(/total_amount_micros/);
    expect([...gads.campaigns.values()][0]!.status).toBe("PAUSED");
  });

  it("refuses before any call when the enforced total is not the approved maximum minus the reserve", async () => {
    const r = await exec("googleads.campaigns.create", launchPayload({ approved: { totalBudgetMinor: 50_000 } }));
    expect(r.outcome === "failed" && r.failure.class).toBe("policy_denial");
    expect(router.ledger).toHaveLength(0);
  });

  it("refuses shared budgets and portfolio bidding before any call", async () => {
    for (const approved of [{ sharedBudget: true }, { portfolioBidding: true }, { bidding: { strategy: "maximize_clicks", portfolio: true } }]) {
      const r = await exec("googleads.campaigns.create", launchPayload({ approved }));
      expect(r.outcome === "failed" && r.failure.class).toBe("policy_denial");
    }
    expect(router.ledger).toHaveLength(0);
  });

  it("refuses a flight the platform cannot cap with a total budget (over 90 days) as setup the approval cannot change", async () => {
    const r = await exec("googleads.campaigns.create", launchPayload({ approved: { endsAt: "2027-06-01T00:00:00.000Z" } }));
    expect(r.outcome === "failed" && r.failure.class).toBe("policy_denial");
    expect(r.outcome === "failed" && r.failure.message).toMatch(/3 to 90 days/);
    expect(router.ledger).toHaveLength(0);
  });

  it("never truncates approved creative: a headline over 30 characters is a content defect with no call", async () => {
    const r = await exec("googleads.campaigns.create", launchPayload({ campaign: { creative: { headlines: ["Hire an SEO freelancer for your agency today", "SEO audits", "Compare SEO"], descriptions: ["One.", "Two."] } } }));
    expect(r.outcome === "failed" && r.failure.class).toBe("content_defect");
    expect(router.ledger).toHaveLength(0);
  });

  it("refuses when the account bills in another currency than the approval, before any mutate", async () => {
    gads.addCustomer(CID, { currencyCode: "EUR", timeZone: "Europe/Berlin" });
    const r = await exec("googleads.campaigns.create", launchPayload());
    expect(r.outcome === "failed" && r.failure.class).toBe("policy_denial");
    expect(mutateCalls()).toHaveLength(0);
  });

  it("never creates the same launch twice: a second run is refused by the duplicate name at validation", async () => {
    expect((await exec("googleads.campaigns.create", launchPayload())).outcome).toBe("submitted");
    const r = await exec("googleads.campaigns.create", launchPayload());
    expect(r.outcome === "failed" && r.failure.class).toBe("policy_denial");
    expect(r.outcome === "failed" && r.failure.message).toMatch(/DUPLICATE_CAMPAIGN_NAME/);
    expect(gads.campaigns.size).toBe(1);
  });

  it("missing credential: no call", async () => {
    creds = {};
    const r = await exec("googleads.campaigns.create", launchPayload());
    expect(r.outcome === "failed" && r.failure.class).toBe("missing_credential");
    expect(router.ledger).toHaveLength(0);
  });

  it("sends login-customer-id when the request names a manager, and the developer token only when one is stored", async () => {
    gads.addManager("9998887776", [CID]);
    gads.grant("manager-user-token", "9998887776");
    creds = { [ACCT]: "manager-user-token", "app:googleads": "made-up-dev-token" };
    const r = await exec("googleads.campaigns.create", launchPayload({ loginCustomerId: "999-888-7776" }));
    expect(r.outcome).toBe("submitted");
    expect(gads.seen.every((s) => s.loginCustomerId === "9998887776" && s.developerToken)).toBe(true);
    creds = { [ACCT]: TOKEN };
    gads.seen.length = 0;
    await googleAdsAdapter.probe!(ctx, { operation: "googleads.reporting.read", accountId: ACCT, externalAccountId: CID });
    expect(gads.seen.every((s) => s.loginCustomerId === null && !s.developerToken)).toBe(true);
  });

  it("429 RESOURCE_EXHAUSTED is rate_limited with the documented retry delay; 401 is auth_expired; 403 is setup_required", async () => {
    gads.throttle(1, 30);
    let r = await exec("googleads.campaigns.create", launchPayload());
    expect(r.outcome === "failed" && r.failure).toMatchObject({ class: "rate_limited", retryAfterSeconds: 30 });
    creds = { [ACCT]: "made-up-revoked-token" };
    r = await exec("googleads.campaigns.create", launchPayload());
    expect(r.outcome === "failed" && r.failure.class).toBe("auth_expired");
    gads.grant("other-user-token", "5555555555");
    creds = { [ACCT]: "other-user-token" };
    r = await exec("googleads.campaigns.create", launchPayload());
    expect(r.outcome === "failed" && r.failure.class).toBe("setup_required");
    expect(gads.campaigns.size).toBe(0);
  });
});

describe("Google Ads adapter: lost responses and reconciliation", () => {
  it("timeout after the create took effect → unknown; reconcile finds exactly one campaign by its unique name and never resends", async () => {
    faultOnRealCreate({ kind: "timeout_after_success" });
    const r = await exec("googleads.campaigns.create", launchPayload());
    expect(r.outcome).toBe("unknown");
    expect(gads.campaigns.size).toBe(1);
    const before = mutateCalls().length;
    const rc = await reconcile("googleads.campaigns.create", null, launchPayload());
    // Found by name; never enabled, so it stays paused and the launch fails (enabling would need a fresh approval).
    expect(rc.state).toBe("failed");
    expect((rc.evidence as any).matchedOn).toBe("unique campaign name");
    expect((rc.evidence as any).externalId).toBe([...gads.campaigns.keys()][0]);
    expect(mutateCalls().length).toBe(before);
    expect([...gads.campaigns.values()][0]!.status).toBe("PAUSED");
  });

  it("a 5xx on the create is unknown, never failed", async () => {
    faultOnRealCreate({ kind: "status", status: 503 });
    const r = await exec("googleads.campaigns.create", launchPayload());
    expect(r.outcome).toBe("unknown");
    const rc = await reconcile("googleads.campaigns.create", null, launchPayload());
    expect(rc.state).toBe("not_found");
  });

  it("timeout after the enable → unknown; reconcile finds it enabled; ads under review → submitted, approved → verified, disapproved → delivered_not_public", async () => {
    router.inject({ host: HOST, method: "POST", path: `/customers/${CID}/campaigns:mutate`, kind: "timeout_after_success" });
    const r = await exec("googleads.campaigns.create", launchPayload());
    expect(r.outcome).toBe("unknown");
    const id = [...gads.campaigns.keys()][0]!;
    let rc = await reconcile("googleads.campaigns.create", null, launchPayload());
    expect(rc.state).toBe("submitted");
    expect((rc.evidence as any).externalId).toBe(id);
    gads.setAdReview(id, "APPROVED");
    rc = await reconcile("googleads.campaigns.create", id, launchPayload());
    expect(rc.state).toBe("verified");
    if (rc.state === "verified") {
      expect(rc.externalId).toBe(id);
      expect((rc.evidence as any).readBack).toMatchObject({ sharedBudget: false, portfolioBidding: false });
    }
    gads.setAdReview(id, "DISAPPROVED");
    rc = await reconcile("googleads.campaigns.create", id, launchPayload());
    expect(rc.state).toBe("delivered_not_public");
    expect(realMutations()).toHaveLength(2);
  });

  it("reconcile reports a mismatch on an enabled campaign as failed with needsPause", async () => {
    const r = await exec("googleads.campaigns.create", launchPayload());
    const id = r.outcome === "submitted" ? r.externalId : "";
    gads.campaigns.get(id)!.networkSettings.targetContentNetwork = true;
    const rc = await reconcile("googleads.campaigns.create", id, launchPayload());
    expect(rc.state).toBe("failed");
    expect((rc.evidence as any).needsPause).toBe(true);
  });
});

describe("Google Ads adapter: pause and reduce", () => {
  async function launched(): Promise<string> {
    const r = await exec("googleads.campaigns.create", launchPayload());
    if (r.outcome !== "submitted") throw new Error("launch failed");
    return r.externalId;
  }

  it("pauses exactly the one managed campaign and verifies it by read", async () => {
    const id = await launched();
    const unrelated = gads.seedCampaign({ customerId: CID, name: "Brand campaign", budget: {} });
    const before = router.ledger.length;
    const r = await exec("googleads.campaigns.pause", { campaignId: id, managedCampaignIds: [id] }, "pause-1");
    expect(r.outcome).toBe("submitted");
    const writes = realMutations().filter((e) => e.seq > before);
    expect(writes).toHaveLength(1);
    expect(writes[0]!.body).toEqual({ operations: [{ update: { resourceName: `customers/${CID}/campaigns/${id}`, status: "PAUSED" }, updateMask: "status" }], partialFailure: false, validateOnly: false });
    expect(gads.campaigns.get(id)!.status).toBe("PAUSED");
    expect(unrelated.status).toBe("ENABLED");
    const rc = await reconcile("googleads.campaigns.pause", id, { campaignId: id, managedCampaignIds: [id] }, "pause-1");
    expect(rc.state).toBe("verified");
  });

  it("refuses a campaign id outside managedCampaignIds with no call", async () => {
    const other = gads.seedCampaign({ customerId: CID, name: "Brand campaign", budget: {} });
    for (const op of ["googleads.campaigns.pause", "googleads.budgets.reduce"]) {
      const r = await exec(op, { campaignId: other.id, managedCampaignIds: ["111"], newAmountMinor: 100, currency: "USD" });
      expect(r.outcome === "failed" && r.failure.class).toBe("policy_denial");
    }
    expect(router.ledger).toHaveLength(0);
    expect(other.status).toBe("ENABLED");
  });

  it("refuses to pause or reduce a campaign on a shared budget or a portfolio strategy, with no write", async () => {
    const shared = gads.seedCampaign({ customerId: CID, name: "Shared one", budget: { explicitlyShared: true } });
    gads.seedCampaign({ customerId: CID, name: "Shared two", budget: {} });
    const portfolio = gads.seedCampaign({ customerId: CID, name: "Portfolio", budget: {}, biddingStrategy: `customers/${CID}/biddingStrategies/77` });
    for (const c of [shared, portfolio]) {
      for (const op of ["googleads.campaigns.pause", "googleads.budgets.reduce"]) {
        const r = await exec(op, { campaignId: c.id, managedCampaignIds: [c.id], newAmountMinor: 500, currency: "USD" });
        expect(r.outcome === "failed" && r.failure.class).toBe("policy_denial");
        expect(r.outcome === "failed" && r.failure.message).toMatch(/shared budget|portfolio/);
      }
    }
    expect(mutateCalls()).toHaveLength(0);
  });

  it("treats a budget used by more than one campaign as shared", async () => {
    const a = gads.seedCampaign({ customerId: CID, name: "A", budget: {} });
    const b = gads.seedCampaign({ customerId: CID, name: "B", budget: {} });
    b.budgetId = a.budgetId;
    const r = await exec("googleads.budgets.reduce", { campaignId: a.id, managedCampaignIds: [a.id], newAmountMinor: 500, currency: "USD" });
    expect(r.outcome === "failed" && r.failure.message).toMatch(/shared budget/);
    expect(mutateCalls()).toHaveLength(0);
  });

  it("lowers a total budget, never below what was spent, and never raises it", async () => {
    const id = await launched();
    gads.addMetrics(id, "2027-01-05", { costMicros: 120_000_000, impressions: 900, clicks: 40, conversions: 2 });
    const req = (newAmountMinor: number) => ({ campaignId: id, managedCampaignIds: [id], newAmountMinor, currency: "USD", budgetKind: "total" });
    let r = await exec("googleads.budgets.reduce", req(10_000), "reduce-1");
    expect(r.outcome === "failed" && r.failure.message).toMatch(/already spent/);
    r = await exec("googleads.budgets.reduce", req(60_000), "reduce-1");
    expect(r.outcome === "failed" && r.failure.message).toMatch(/must lower/);
    const before = router.ledger.length;
    r = await exec("googleads.budgets.reduce", req(30_000), "reduce-1");
    expect(r.outcome).toBe("submitted");
    const writes = realMutations().filter((e) => e.seq > before);
    expect(writes).toHaveLength(1);
    expect(writes[0]!.path).toBe(`/customers/${CID}/campaignBudgets:mutate`);
    expect(writes[0]!.body.operations[0]).toEqual({ update: { resourceName: expect.stringMatching(new RegExp(`^customers/${CID}/campaignBudgets/\\d+$`)), totalAmountMicros: "300000000" }, updateMask: "total_amount_micros" });
    const c = gads.campaigns.get(id)!;
    expect(gads.budgets.get(c.budgetId)!.totalAmountMicros).toBe("300000000");
    const rc = await reconcile("googleads.budgets.reduce", id, req(30_000), "reduce-1");
    expect(rc.state).toBe("verified");
  });

  it("lowers a daily budget of a handed-over campaign with amount_micros", async () => {
    const c = gads.seedCampaign({ customerId: CID, name: "Handed over", budget: { amountMicros: "20000000" } });
    const r = await exec("googleads.budgets.reduce", { campaignId: c.id, managedCampaignIds: [c.id], newAmountMinor: 1_500, currency: "USD" });
    expect(r.outcome).toBe("submitted");
    expect(gads.budgets.get(c.budgetId)!.amountMicros).toBe("15000000");
    expect(realMutations()[0]!.body.operations[0].updateMask).toBe("amount_micros");
  });
});

describe("Google Ads adapter: reporting", () => {
  it("metrics convert cost micros to minor units of the account currency and return null for unknown campaigns", async () => {
    const c = gads.seedCampaign({ customerId: CID, name: "Managed", budget: {} });
    gads.addMetrics(c.id, "2027-01-02", { costMicros: 12_345_678, impressions: 1_000, clicks: 50, conversions: 1.5 });
    gads.addMetrics(c.id, "2027-01-03", { costMicros: 10_000_000, impressions: 500, clicks: 10, conversions: 0 });
    const { items } = await googleAdsAdapter.metrics!(ctx, { operation: "googleads.reporting.read", accountId: ACCT, externalAccountId: CID, externalIds: [c.id, "424242"] });
    const v = (id: string, m: string) => items.find((i) => i.externalId === id && i.metric === m)?.value;
    expect(v(c.id, "spend_minor")).toBe(2_235); // 22.345678 USD
    expect(v(c.id, "impressions")).toBe(1_500);
    expect(v(c.id, "clicks")).toBe(60);
    expect(v(c.id, "conversions")).toBe(1.5);
    for (const m of ["spend_minor", "impressions", "clicks", "conversions"]) expect(v("424242", m)).toBeNull();
    expect(realMutations()).toHaveLength(0);
  });

  it("uses the currency's own exponent (JPY has no minor unit)", async () => {
    gads.addCustomer("2222222222", { currencyCode: "JPY", timeZone: "Asia/Tokyo" });
    gads.grant(TOKEN, "2222222222");
    const c = gads.seedCampaign({ customerId: "2222222222", name: "JP", budget: {} });
    gads.addMetrics(c.id, "2027-01-02", { costMicros: 1_500_000_000, impressions: 1, clicks: 1, conversions: 0 });
    const { items } = await googleAdsAdapter.metrics!(ctx, { operation: "googleads.reporting.read", accountId: ACCT, externalAccountId: "2222222222", externalIds: [c.id] });
    expect(items.find((i) => i.metric === "spend_minor")!.value).toBe(1_500);
  });

  it("a metrics read failure throws with a failure class", async () => {
    creds = { [ACCT]: "made-up-revoked-token" };
    await expect(googleAdsAdapter.metrics!(ctx, { operation: "googleads.reporting.read", accountId: ACCT, externalAccountId: CID, externalIds: ["1"] })).rejects.toMatchObject({ failure: { class: "auth_expired" } });
  });

  it("read pages with the API's page token and filters by date", async () => {
    gads.pageSize = 1;
    const a = gads.seedCampaign({ customerId: CID, name: "A", budget: {} });
    const b = gads.seedCampaign({ customerId: CID, name: "B", budget: {} });
    gads.addMetrics(a.id, "2027-01-01", { costMicros: 5_000_000, impressions: 10, clicks: 1, conversions: 0 });
    gads.addMetrics(a.id, "2026-12-01", { costMicros: 9_000_000, impressions: 10, clicks: 1, conversions: 0 });
    const first = await googleAdsAdapter.read!(ctx, { operation: "googleads.reporting.read", accountId: ACCT, externalAccountId: CID, cursor: {}, params: { campaignIds: [a.id, b.id], since: "2027-01-01", until: "2027-01-03" } });
    expect(first.items).toHaveLength(1);
    expect(first.items[0]).toMatchObject({ externalId: a.id, kind: "campaign", metrics: { spend_minor: 500, clicks: 1 } });
    expect(first.cursor.pageToken).toBeTruthy();
    const second = await googleAdsAdapter.read!(ctx, { operation: "googleads.reporting.read", accountId: ACCT, externalAccountId: CID, cursor: first.cursor, params: { campaignIds: [a.id, b.id], since: "2027-01-01", until: "2027-01-03" } });
    expect((second.items as DiscoveryItem[]).map((i) => i.externalId)).toEqual([b.id]);
    expect(second.cursor).toEqual({});
  });

  it("a read failure throws an Error carrying the failure", async () => {
    gads.throttle(1, 12);
    await expect(googleAdsAdapter.read!(ctx, { operation: "googleads.reporting.read", accountId: ACCT, externalAccountId: CID, cursor: {}, params: {} })).rejects.toMatchObject({ failure: { class: "rate_limited", retryAfterSeconds: 12 } });
  });

  it("probe is read-only", async () => {
    const p = await googleAdsAdapter.probe!(ctx, { operation: "googleads.campaigns.create", accountId: ACCT, externalAccountId: CID });
    expect(p.ok).toBe(true);
    expect(router.ledger.every((e) => e.path.endsWith("/googleAds:search"))).toBe(true);
    expect(gads.campaigns.size).toBe(0);
  });
});
