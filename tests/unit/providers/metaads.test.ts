/**
 * Contract tests: the real Meta Marketing API adapter against the Meta Ads emulator through the fetch router. The
 * router's ledger is the judge of what reached the provider; validate_only creates are POSTs that change nothing, so
 * effects are counted on requests without execution_options.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../../packages/emulators/src/router";
import { createMetaAdsEmulator, type MetaAdsEmulator } from "../../../packages/emulators/src/metaads";
import { metaAdsAdapter, META_ADS_OPERATIONS, HOSTS } from "@/providers/metaads";
import { CREATIVE_FEATURES } from "@/providers/metaads/adapter";
import type { DiscoveryItem, ProviderContext } from "@/providers/types";

const HOST = "metaads.emulator.local";
const ACT = "act_1010101010";
const ACCT = "acct-meta";
const TOKEN = "made-up-meta-token";

let now: Date;
let router: Router;
let meta: MetaAdsEmulator;
let creds: Record<string, string | null>;
let ctx: ProviderContext;
let sentKeys: Array<{ path: string; key: string | null }>;

beforeEach(() => {
  now = new Date("2027-01-04T12:00:00Z");
  router = createRouter();
  meta = createMetaAdsEmulator({ now: () => now });
  router.register(HOST, meta.handle);
  meta.addAccount({ id: ACT, currency: "USD", timezoneName: "America/New_York" });
  meta.grant(TOKEN, ACT);
  creds = { [ACCT]: TOKEN };
  sentKeys = [];
  ctx = {
    fetch: async (input, init) => {
      if ((init?.method ?? "GET") === "POST") sentKeys.push({ path: new URL(String(input)).pathname, key: new Headers(init?.headers).get("x-client-idempotent-key") });
      return router.fetch(input, init);
    },
    baseUrl: (k) => `https://${k}.emulator.local`,
    credential: async (id) => creds[id] ?? null,
    now: () => now,
  };
});

const launchPayload = (over: Record<string, any> = {}): Record<string, any> => {
  const base: Record<string, any> = {
    name: "SEO buyers test",
    approved: { totalBudgetMinor: 45_000, maxTotalMinor: 50_000, reserveMinor: 5_000, currency: "USD", startsAt: "2027-01-05T00:00:00.000Z", endsAt: "2027-01-19T00:00:00.000Z", sharedBudget: false, portfolioBidding: false, bidding: { strategy: "maximize_clicks", portfolio: false }, placements: { platforms: ["facebook", "instagram"] }, locations: ["US", "CA"] },
    campaign: {
      platform: "meta_ads",
      objective: "qualified_visits",
      destination: "https://legiit.com/categories/seo",
      creative: { form: "link_ad", headline: "Hire an SEO freelancer", text: "Browse SEO services with fixed prices and real reviews.", headlines: ["Hire an SEO freelancer"], descriptions: ["Order an SEO audit in minutes."] },
      targeting: { intents: ["hire_seo"], locations: ["US", "CA"], languages: ["en"], keywords: [], expansion: { lookalike: false, broadMatch: false, interestExpansion: false } },
      bidding: { strategy: "maximize_clicks", portfolio: false },
      budget: { shared: false },
      placements: { platforms: ["facebook", "instagram"] },
    },
    metaAds: { pageId: "555000111" },
  };
  return { ...base, ...over, approved: { ...base.approved, ...over.approved }, campaign: { ...base.campaign, ...over.campaign }, metaAds: { ...base.metaAds, ...over.metaAds } };
};

const exec = (operation: string, payload: Record<string, any>, actionKey = "paid:prop-9:v1") => metaAdsAdapter.execute(ctx, { operation, accountId: ACCT, externalAccountId: ACT, actionKey, payload });
const reconcile = (operation: string, externalId: string | null, payload: Record<string, any>, actionKey = "paid:prop-9:v1") =>
  metaAdsAdapter.reconcile(ctx, { operation, accountId: ACCT, externalAccountId: ACT, actionKey, externalId, contentHash: "h", publicUrl: null, payload });

const isValidate = (b: any) => typeof b?.execution_options === "string" && b.execution_options.includes("validate_only");
/** POSTs that took effect (validate_only excluded). */
const realWrites = () => router.ledger.filter((e) => e.host === HOST && e.tookEffect && e.method === "POST" && !isValidate(e.body));

describe("Meta Ads adapter: operation declarations", () => {
  it("tags every operation with spend effect, action kinds, verification, restriction sources and a v27.0 endpoint", () => {
    expect(HOSTS).toEqual({ metaads: "https://graph.facebook.com/v27.0" });
    expect(metaAdsAdapter.hostKeys).toEqual(["metaads"]);
    for (const op of META_ADS_OPERATIONS) {
      expect(op.provider).toBe("metaads");
      expect(op.channel).toBe("meta_ads");
      expect(op.spendEffect).not.toBe("provider_plan_or_billing");
      expect(op.restriction.sources.length).toBeGreaterThan(0);
      for (const s of op.restriction.sources) expect(s.readAt).toBe("2026-12-19");
      expect(op.endpoint.url).toMatch(/^https:\/\/graph\.facebook\.com\/v27\.0\//);
      expect(op.endpoint.docs).toMatch(/^https:\/\/developers\.facebook\.com\//);
      if (!op.isRead) expect(op.actionKinds.length).toBeGreaterThan(0);
      if (!op.isRead) expect(op.verification).toBe("provider_read");
    }
    const byId = Object.fromEntries(META_ADS_OPERATIONS.map((o) => [o.id, o]));
    expect(byId["metaads.campaigns.create"]).toMatchObject({ spendEffect: "may_commit_or_increase", actionKinds: ["paid_launch"] });
    expect(byId["metaads.campaigns.pause"]).toMatchObject({ spendEffect: "reduce_or_stop", actionKinds: ["paid_pause"] });
    expect(byId["metaads.budgets.reduce"]).toMatchObject({ spendEffect: "reduce_or_stop", actionKinds: ["paid_reduce"] });
    expect(byId["metaads.insights.read"]).toMatchObject({ spendEffect: "none", isRead: true, readKind: "metrics", actionKinds: [] });
    expect(META_ADS_OPERATIONS.map((o) => o.id).join(" ")).not.toMatch(/billing|spend_cap|credit|plan/i);
  });
});

describe("Meta Ads adapter: launch", () => {
  it("creates the campaign PAUSED with no campaign budget, one ad set carrying the lifetime total, reads back, then sets ACTIVE", async () => {
    const r = await exec("metaads.campaigns.create", launchPayload());
    expect(r.outcome).toBe("submitted");
    const id = r.outcome === "submitted" ? r.externalId : "";

    const posts = router.ledger.filter((e) => e.method === "POST");
    expect(posts.map((p) => `${p.path.replace(/^\/\d+$/, "/{id}")}${isValidate(p.body) ? ":validate" : ""}`)).toEqual([
      `/${ACT}/adcreatives:validate`, `/${ACT}/adcreatives`,
      `/${ACT}/campaigns:validate`, `/${ACT}/campaigns`,
      `/${ACT}/adsets:validate`, `/${ACT}/adsets`,
      `/${ACT}/ads:validate`, `/${ACT}/ads`,
      "/{id}",
    ]);
    const body = (path: string) => posts.find((p) => p.path === path && !isValidate(p.body))!.body;
    expect(body(`/${ACT}/campaigns`)).toEqual({ name: expect.stringMatching(/^SEO buyers test \[ov-[0-9a-f]{16}\]$/), objective: "OUTCOME_TRAFFIC", status: "PAUSED", special_ad_categories: '["NONE"]', buying_type: "AUCTION", is_adset_budget_sharing_enabled: "false" });
    const adSet = body(`/${ACT}/adsets`);
    expect(adSet).toMatchObject({ campaign_id: id, status: "ACTIVE", lifetime_budget: "45000", start_time: String(Date.parse("2027-01-05T00:00:00Z") / 1000), end_time: String(Date.parse("2027-01-19T00:00:00Z") / 1000), bid_strategy: "LOWEST_COST_WITHOUT_CAP", billing_event: "IMPRESSIONS", optimization_goal: "LINK_CLICKS" });
    expect(adSet.daily_budget).toBeUndefined();
    expect(JSON.parse(adSet.targeting)).toEqual({ geo_locations: { countries: ["US", "CA"] }, publisher_platforms: ["facebook", "instagram"], targeting_automation: { advantage_audience: 0 } });
    const creative = body(`/${ACT}/adcreatives`);
    expect(JSON.parse(creative.object_story_spec)).toEqual({ page_id: "555000111", link_data: { link: "https://legiit.com/categories/seo", message: "Browse SEO services with fixed prices and real reviews.", name: "Hire an SEO freelancer", description: "Order an SEO audit in minutes.", call_to_action: { type: "LEARN_MORE", value: { link: "https://legiit.com/categories/seo" } } } });
    const features = JSON.parse(creative.degrees_of_freedom_spec).creative_features_spec;
    expect(Object.keys(features).sort()).toEqual([...CREATIVE_FEATURES].sort());
    expect(Object.values(features).every((f: any) => f.enroll_status === "OPT_OUT")).toBe(true);
    expect(body(`/${id}`)).toEqual({ status: "ACTIVE" });

    // Each real create carries its own idempotency key; validate_only requests and the enable carry none.
    const keyed = sentKeys.filter((k) => k.key);
    expect(keyed.map((k) => k.key!.replace(/^ov-[0-9a-f]{32}-/, ""))).toEqual(["creative", "campaign", "adset", "ad"]);
    expect(sentKeys.filter((k) => k.path === `/${id}`).every((k) => k.key === null)).toBe(true);

    // The read-back of the campaign came after the ad and before the enable, while it was paused.
    const enable = posts.at(-1)!;
    const reads = router.ledger.filter((e) => e.method === "GET" && e.seq < enable.seq && e.seq > posts.at(-2)!.seq).map((e) => e.path);
    expect(reads).toContain(`/${id}`);
    expect(reads).toHaveLength(3);

    expect(meta.campaigns.size).toBe(1);
    expect(meta.campaigns.get(id)).toMatchObject({ status: "ACTIVE", lifetimeBudget: null, dailyBudget: null, sharing: false });
    expect([...meta.adsets.values()].map((a) => a.lifetimeBudget)).toEqual([45_000]);
    expect(realWrites()).toHaveLength(5);
    if (r.outcome === "submitted") expect((r.raw as any).readBack).toMatchObject({ sharedBudget: false, portfolioBidding: false, campaignBudget: false, lifetimeBudgetMinor: 45_000 });
  });

  it("leaves the campaign PAUSED and fails when the read-back does not match the approval", async () => {
    meta.tamper = (kind, obj) => {
      if (kind === "adset") obj.lifetimeBudget = 50_000;
    };
    const r = await exec("metaads.campaigns.create", launchPayload());
    expect(r.outcome).toBe("failed");
    if (r.outcome === "failed") {
      expect(r.failure.class).toBe("policy_denial");
      expect(r.failure.message).toMatch(/left PAUSED.*lifetime_budget/);
    }
    expect([...meta.campaigns.values()].map((c) => c.status)).toEqual(["PAUSED"]);
    expect(router.ledger.some((e) => e.method === "POST" && /^\/\d+$/.test(e.path))).toBe(false);
  });

  it("leaves it PAUSED when Meta widened the targeting (Advantage+ audience on)", async () => {
    meta.tamper = (kind, obj) => {
      if (kind === "adset") obj.targeting.targeting_automation.advantage_audience = 1;
    };
    const r = await exec("metaads.campaigns.create", launchPayload());
    expect(r.outcome === "failed" && r.failure.message).toMatch(/advantage_audience/);
    expect([...meta.campaigns.values()][0]!.status).toBe("PAUSED");
  });

  it("refuses a campaign budget, a shared budget, portfolio bidding and a wrong enforced total before any call", async () => {
    for (const p of [launchPayload({ metaAds: { campaignBudget: true } }), launchPayload({ approved: { sharedBudget: true } }), launchPayload({ approved: { portfolioBidding: true } }), launchPayload({ approved: { totalBudgetMinor: 50_000 } })]) {
      const r = await exec("metaads.campaigns.create", p);
      expect(r.outcome === "failed" && r.failure.class).toBe("policy_denial");
    }
    expect(router.ledger).toHaveLength(0);
  });

  it("needs a Page and, for EU targeting, the DSA payor and beneficiary, before any call", async () => {
    let r = await exec("metaads.campaigns.create", launchPayload({ metaAds: { pageId: undefined } }));
    expect(r.outcome === "failed" && r.failure.class).toBe("setup_required");
    r = await exec("metaads.campaigns.create", launchPayload({ approved: { locations: ["US", "DE"] } }));
    expect(r.outcome === "failed" && r.failure.class).toBe("content_defect");
    expect(router.ledger).toHaveLength(0);
    r = await exec("metaads.campaigns.create", launchPayload({ approved: { locations: ["US", "DE"] }, metaAds: { dsaPayor: "Legiit LLC", dsaBeneficiary: "Legiit LLC" } }));
    expect(r.outcome).toBe("submitted");
    const adSet = realWrites().find((e) => e.path === `/${ACT}/adsets`)!.body;
    expect(adSet).toMatchObject({ dsa_payor: "Legiit LLC", dsa_beneficiary: "Legiit LLC" });
  });

  it("refuses an account in another currency or not active, with no write", async () => {
    meta.addAccount({ id: ACT, currency: "EUR" });
    let r = await exec("metaads.campaigns.create", launchPayload());
    expect(r.outcome === "failed" && r.failure.class).toBe("policy_denial");
    meta.addAccount({ id: ACT, currency: "USD", accountStatus: 3 });
    r = await exec("metaads.campaigns.create", launchPayload());
    expect(r.outcome === "failed" && r.failure.class).toBe("setup_required");
    expect(router.ledger.filter((e) => e.method === "POST")).toHaveLength(0);
  });

  it("missing credential: no call", async () => {
    creds = {};
    const r = await exec("metaads.campaigns.create", launchPayload());
    expect(r.outcome === "failed" && r.failure.class).toBe("missing_credential");
    expect(router.ledger).toHaveLength(0);
  });

  it("rate limits carry Meta's regain time; 190 is auth_expired; 200 is setup_required", async () => {
    meta.throttle(1, { regainMinutes: 10, resetSeconds: 120 });
    let r = await exec("metaads.campaigns.create", launchPayload());
    expect(r.outcome === "failed" && r.failure).toMatchObject({ class: "rate_limited", retryAfterSeconds: 600 });
    creds = { [ACCT]: "made-up-expired-token" };
    r = await exec("metaads.campaigns.create", launchPayload());
    expect(r.outcome === "failed" && r.failure.class).toBe("auth_expired");
    meta.grant("made-up-other-token", "act_999");
    creds = { [ACCT]: "made-up-other-token" };
    r = await exec("metaads.campaigns.create", launchPayload());
    expect(r.outcome === "failed" && r.failure.class).toBe("setup_required");
    expect(meta.campaigns.size).toBe(0);
  });

  it("one edit per object every 30 seconds: an enable refused right after creation leaves the campaign PAUSED (rate_limited, 30 s)", async () => {
    meta.enforceEditInterval = true;
    const r = await exec("metaads.campaigns.create", launchPayload());
    expect(r.outcome === "failed" && r.failure).toMatchObject({ class: "rate_limited", retryAfterSeconds: 30 });
    expect(r.outcome === "failed" && r.failure.message).toMatch(/left PAUSED/);
    expect([...meta.campaigns.values()][0]!.status).toBe("PAUSED");
  });
});

describe("Meta Ads adapter: lost responses and reconciliation", () => {
  function faultOnRealCreate(edge: string, fault: { kind: "timeout_after_success" | "status"; status?: number }) {
    const inner = ctx.fetch;
    ctx.fetch = async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path === `/${ACT}/${edge}` && init?.method === "POST" && !String(init.body ?? "").includes("validate_only")) router.inject({ host: HOST, method: "POST", path, ...fault });
      return inner(input, init);
    };
  }

  it("timeout after the campaign create → unknown; reconcile finds exactly one by its unique name; a resent create replays the original", async () => {
    faultOnRealCreate("campaigns", { kind: "timeout_after_success" });
    const r = await exec("metaads.campaigns.create", launchPayload());
    expect(r.outcome).toBe("unknown");
    expect(meta.campaigns.size).toBe(1);
    const writesBefore = realWrites().length;
    const rc = await reconcile("metaads.campaigns.create", null, launchPayload());
    expect(rc.state).toBe("failed"); // found, never set ACTIVE: stays paused
    expect((rc.evidence as any).matchedOn).toBe("unique campaign name");
    expect((rc.evidence as any).externalId).toBe([...meta.campaigns.keys()][0]);
    expect(realWrites().length).toBe(writesBefore);
    // The same action key sent again is answered with the original objects, never a second campaign.
    ctx.fetch = router.fetch;
    const again = await exec("metaads.campaigns.create", launchPayload());
    expect(again.outcome).toBe("submitted");
    expect(meta.campaigns.size).toBe(1);
    expect(meta.creatives.size).toBe(1);
    expect(meta.replays).toBe(2);
  });

  it("a 5xx on the campaign create is unknown; reconcile finds nothing when it did not take effect", async () => {
    faultOnRealCreate("campaigns", { kind: "status", status: 503 });
    const r = await exec("metaads.campaigns.create", launchPayload());
    expect(r.outcome).toBe("unknown");
    expect((await reconcile("metaads.campaigns.create", null, launchPayload())).state).toBe("not_found");
  });

  it("timeout after the enable → unknown; reconcile: in review → submitted, active ad → verified, disapproved → delivered_not_public", async () => {
    ctx.fetch = async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (init?.method === "POST" && /^\/\d+$/.test(path)) router.inject({ host: HOST, method: "POST", path, kind: "timeout_after_success" });
      return router.fetch(input, init);
    };
    const r = await exec("metaads.campaigns.create", launchPayload());
    expect(r.outcome).toBe("unknown");
    ctx.fetch = router.fetch;
    const id = [...meta.campaigns.keys()][0]!;
    let rc = await reconcile("metaads.campaigns.create", null, launchPayload());
    expect(rc.state).toBe("submitted");
    expect((rc.evidence as any).externalId).toBe(id);
    meta.setAdReview(id, "ACTIVE");
    rc = await reconcile("metaads.campaigns.create", id, launchPayload());
    expect(rc.state).toBe("verified");
    if (rc.state === "verified") {
      expect(rc.externalId).toBe(id);
      expect((rc.evidence as any).readBack).toMatchObject({ sharedBudget: false, portfolioBidding: false });
    }
    meta.setAdReview(id, "DISAPPROVED");
    expect((await reconcile("metaads.campaigns.create", id, launchPayload())).state).toBe("delivered_not_public");
  });

  it("reconcile reports an active campaign whose budget no longer matches as failed with needsPause", async () => {
    const r = await exec("metaads.campaigns.create", launchPayload());
    const id = r.outcome === "submitted" ? r.externalId : "";
    [...meta.adsets.values()][0]!.lifetimeBudget = 90_000;
    const rc = await reconcile("metaads.campaigns.create", id, launchPayload());
    expect(rc.state).toBe("failed");
    expect((rc.evidence as any).needsPause).toBe(true);
  });
});

describe("Meta Ads adapter: pause and reduce", () => {
  it("pauses exactly the one managed campaign and verifies it by read", async () => {
    const { campaign } = meta.seedCampaign({ accountId: ACT, name: "Managed", adSets: [{ lifetimeBudget: 40_000 }] });
    const { campaign: other } = meta.seedCampaign({ accountId: ACT, name: "Unrelated", adSets: [{ dailyBudget: 2_000 }] });
    const r = await exec("metaads.campaigns.pause", { campaignId: campaign.id, managedCampaignIds: [campaign.id] }, "pause-1");
    expect(r.outcome).toBe("submitted");
    expect(realWrites().map((e) => [e.path, e.body])).toEqual([[`/${campaign.id}`, { status: "PAUSED" }]]);
    expect(campaign.status).toBe("PAUSED");
    expect(other.status).toBe("ACTIVE");
    expect((await reconcile("metaads.campaigns.pause", campaign.id, { campaignId: campaign.id, managedCampaignIds: [campaign.id] }, "pause-1")).state).toBe("verified");
  });

  it("refuses a campaign id outside managedCampaignIds with no call, and a campaign on another ad account with no write", async () => {
    const { campaign } = meta.seedCampaign({ accountId: ACT, name: "Not managed", adSets: [{ lifetimeBudget: 40_000 }] });
    for (const op of ["metaads.campaigns.pause", "metaads.budgets.reduce"]) {
      const r = await exec(op, { campaignId: campaign.id, managedCampaignIds: ["123"], newAmountMinor: 100, currency: "USD" });
      expect(r.outcome === "failed" && r.failure.class).toBe("policy_denial");
    }
    expect(router.ledger).toHaveLength(0);
    meta.addAccount({ id: "act_2020", currency: "USD" });
    meta.grant(TOKEN, "act_2020");
    const { campaign: elsewhere } = meta.seedCampaign({ accountId: "act_2020", name: "Other account", adSets: [{ lifetimeBudget: 40_000 }] });
    const r = await exec("metaads.campaigns.pause", { campaignId: elsewhere.id, managedCampaignIds: [elsewhere.id] });
    expect(r.outcome === "failed" && r.failure.class).toBe("policy_denial");
    expect(realWrites()).toHaveLength(0);
    expect(elsewhere.status).toBe("ACTIVE");
  });

  it("lowers an ad set lifetime budget, never below 110% of what was spent, and never raises it", async () => {
    const { campaign, adSets } = meta.seedCampaign({ accountId: ACT, name: "Managed", adSets: [{ lifetimeBudget: 40_000 }] });
    meta.addInsights({ campaignId: campaign.id, adsetId: adSets[0]!.id, date: "2027-01-03", spendMinor: 20_000, impressions: 5_000, clicks: 200, linkClicks: 150 });
    const req = (n: number) => ({ campaignId: campaign.id, managedCampaignIds: [campaign.id], newAmountMinor: n, currency: "USD" });
    let r = await exec("metaads.budgets.reduce", req(21_000));
    expect(r.outcome === "failed" && r.failure.message).toMatch(/at least 22000/);
    r = await exec("metaads.budgets.reduce", req(45_000));
    expect(r.outcome === "failed" && r.failure.message).toMatch(/must lower/);
    expect(realWrites()).toHaveLength(0);
    r = await exec("metaads.budgets.reduce", req(30_000), "reduce-1");
    expect(r.outcome).toBe("submitted");
    expect(realWrites().map((e) => [e.path, e.body])).toEqual([[`/${adSets[0]!.id}`, { lifetime_budget: "30000" }]]);
    expect(adSets[0]!.lifetimeBudget).toBe(30_000);
    expect((await reconcile("metaads.budgets.reduce", campaign.id, req(30_000), "reduce-1")).state).toBe("verified");
  });

  it("refuses a reduction under ad set budget sharing, and an unnamed ad set when there are several", async () => {
    const shared = meta.seedCampaign({ accountId: ACT, name: "Sharing", sharing: true, adSets: [{ dailyBudget: 5_000 }, { dailyBudget: 5_000 }] });
    let r = await exec("metaads.budgets.reduce", { campaignId: shared.campaign.id, managedCampaignIds: [shared.campaign.id], newAmountMinor: 1_000, currency: "USD" });
    expect(r.outcome === "failed" && r.failure.message).toMatch(/budget sharing/);
    const two = meta.seedCampaign({ accountId: ACT, name: "Two sets", adSets: [{ dailyBudget: 5_000 }, { dailyBudget: 5_000 }] });
    r = await exec("metaads.budgets.reduce", { campaignId: two.campaign.id, managedCampaignIds: [two.campaign.id], newAmountMinor: 1_000, currency: "USD" });
    expect(r.outcome === "failed" && r.failure.message).toMatch(/must name the ad set/);
    r = await exec("metaads.budgets.reduce", { campaignId: two.campaign.id, managedCampaignIds: [two.campaign.id], newAmountMinor: 1_000, currency: "USD", adSetId: two.adSets[1]!.id });
    expect(r.outcome).toBe("submitted");
    expect(two.adSets.map((a) => a.dailyBudget)).toEqual([5_000, 1_000]);
    expect(realWrites()).toHaveLength(1);
  });

  it("lowers a campaign budget where the campaign holds it", async () => {
    const { campaign } = meta.seedCampaign({ accountId: ACT, name: "Campaign budget", lifetimeBudget: 80_000, adSets: [{}] });
    const r = await exec("metaads.budgets.reduce", { campaignId: campaign.id, managedCampaignIds: [campaign.id], newAmountMinor: 60_000, currency: "USD" });
    expect(r.outcome).toBe("submitted");
    expect(realWrites().map((e) => [e.path, e.body])).toEqual([[`/${campaign.id}`, { lifetime_budget: "60000" }]]);
  });
});

describe("Meta Ads adapter: reporting", () => {
  it("metrics convert spend to minor units, keep conversions null, and return null for campaigns Meta does not report", async () => {
    const { campaign } = meta.seedCampaign({ accountId: ACT, name: "Managed", adSets: [{ lifetimeBudget: 40_000 }] });
    const { campaign: quiet } = meta.seedCampaign({ accountId: ACT, name: "No delivery", adSets: [{ lifetimeBudget: 40_000 }] });
    meta.addInsights({ campaignId: campaign.id, date: "2027-01-02", spendMinor: 1_234, impressions: 1_000, clicks: 50, linkClicks: 40 });
    meta.addInsights({ campaignId: campaign.id, date: "2027-01-03", spendMinor: 1, impressions: 10, clicks: 1, linkClicks: 1 });
    const { items } = await metaAdsAdapter.metrics!(ctx, { operation: "metaads.insights.read", accountId: ACCT, externalAccountId: ACT, externalIds: [campaign.id, quiet.id, "777777777"] });
    const v = (id: string, m: string) => items.find((i) => i.externalId === id && i.metric === m)?.value;
    expect(v(campaign.id, "spend_minor")).toBe(1_235);
    expect(v(campaign.id, "impressions")).toBe(1_010);
    expect(v(campaign.id, "clicks")).toBe(51);
    expect(v(campaign.id, "link_clicks")).toBe(41);
    expect(v(campaign.id, "conversions")).toBeNull();
    for (const id of [quiet.id, "777777777"]) for (const m of ["spend_minor", "impressions", "clicks"]) expect(v(id, m)).toBeNull();
    expect(router.ledger.every((e) => e.method === "GET")).toBe(true);
  });

  it("uses the account currency's exponent (JPY)", async () => {
    meta.addAccount({ id: "act_3030", currency: "JPY" });
    meta.grant(TOKEN, "act_3030");
    const { campaign } = meta.seedCampaign({ accountId: "act_3030", name: "JP", adSets: [{ lifetimeBudget: 40_000 }] });
    meta.addInsights({ campaignId: campaign.id, date: "2027-01-02", spendMinor: 1_500 });
    const { items } = await metaAdsAdapter.metrics!(ctx, { operation: "metaads.insights.read", accountId: ACCT, externalAccountId: "act_3030", externalIds: [campaign.id] });
    expect(items.find((i) => i.metric === "spend_minor")!.value).toBe(1_500);
  });

  it("a metrics read failure throws with a failure class", async () => {
    creds = { [ACCT]: "made-up-expired-token" };
    await expect(metaAdsAdapter.metrics!(ctx, { operation: "metaads.insights.read", accountId: ACCT, externalAccountId: ACT, externalIds: ["1"] })).rejects.toMatchObject({ failure: { class: "auth_expired" } });
  });

  it("read pages through account insights with Meta's after cursor and filters by campaign and date", async () => {
    meta.pageSize = 1;
    const a = meta.seedCampaign({ accountId: ACT, name: "A" }).campaign;
    const b = meta.seedCampaign({ accountId: ACT, name: "B" }).campaign;
    meta.addInsights({ campaignId: a.id, date: "2027-01-02", spendMinor: 500, clicks: 3 });
    meta.addInsights({ campaignId: b.id, date: "2027-01-02", spendMinor: 700, clicks: 4 });
    meta.addInsights({ campaignId: b.id, date: "2026-11-02", spendMinor: 900, clicks: 4 });
    const params = { campaignIds: [a.id, b.id], since: "2027-01-01", until: "2027-01-03" };
    const first = await metaAdsAdapter.read!(ctx, { operation: "metaads.insights.read", accountId: ACCT, externalAccountId: ACT, cursor: {}, params });
    expect(first.items).toHaveLength(1);
    expect(first.cursor.after).toBeTruthy();
    const second = await metaAdsAdapter.read!(ctx, { operation: "metaads.insights.read", accountId: ACCT, externalAccountId: ACT, cursor: first.cursor, params });
    const all = [...(first.items as DiscoveryItem[]), ...(second.items as DiscoveryItem[])];
    expect(all.map((i) => [i.externalId, i.metrics?.spend_minor])).toEqual([[a.id, 500], [b.id, 700]]);
    expect(second.cursor).toEqual({});
    expect(JSON.parse(router.ledger[0]!.query.time_range!)).toEqual({ since: "2027-01-01", until: "2027-01-03" });
  });

  it("a read failure throws an Error carrying the failure", async () => {
    meta.throttle(1, { regainMinutes: 2, resetSeconds: 30 });
    await expect(metaAdsAdapter.read!(ctx, { operation: "metaads.insights.read", accountId: ACCT, externalAccountId: ACT, cursor: {}, params: {} })).rejects.toMatchObject({ failure: { class: "rate_limited", retryAfterSeconds: 120 } });
  });

  it("probe is read-only", async () => {
    const p = await metaAdsAdapter.probe!(ctx, { operation: "metaads.campaigns.create", accountId: ACCT, externalAccountId: ACT });
    expect(p.ok).toBe(true);
    expect(router.ledger.map((e) => `${e.method} ${e.path}`)).toEqual([`GET /${ACT}`]);
  });
});
