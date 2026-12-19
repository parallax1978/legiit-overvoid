/**
 * Contract tests: the real X Ads reporting adapter against the X Ads emulator through the fetch router. The router's
 * ledger is the judge of what reached the provider.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../../packages/emulators/src/router";
import { createXadsEmulator, type XadsEmulator } from "../../../packages/emulators/src/xads";
import { xadsAdapter, XADS_OPERATIONS, HOSTS } from "@/providers/xads";
import { currencyExponent, microsToMinor, zonedMidnight } from "@/providers/xads/adapter";
import type { DiscoveryItem, ProviderContext } from "@/providers/types";

const HOST = "xads.emulator.local";
const OP = "xads.reporting.read";
const ACC = "18ce54test1";

let now: Date;
let router: Router;
let emu: XadsEmulator;
let creds: Record<string, string | null>;
let ctx: ProviderContext;

beforeEach(() => {
  now = new Date("2026-12-19T18:00:00Z"); // 10:00 in Los Angeles
  router = createRouter();
  emu = createXadsEmulator({ now: () => now });
  router.register(HOST, emu.handle);
  emu.addAccount({ id: ACC, name: "Test account", timezone: "America/Los_Angeles" });
  emu.addFundingInstrument({ id: "fi1", accountId: ACC, currency: "USD" });
  emu.addCampaign({ id: "c1", accountId: ACC, fundingInstrumentId: "fi1", name: "One", createdAt: "2026-11-01T05:30:00Z" });
  emu.addCampaign({ id: "c2", accountId: ACC, fundingInstrumentId: "fi1", name: "Two", createdAt: "2026-12-15T00:00:00Z", deleted: true });
  emu.addCampaign({ id: "c3", accountId: ACC, fundingInstrumentId: "fi1", name: "Three", createdAt: "2026-12-01T00:00:00Z", draft: true });
  emu.authorize("x-token-test", ACC);
  creds = { "acct-x": "x-token-test" };
  ctx = { fetch: router.fetch, baseUrl: (k) => `https://${k}.emulator.local`, credential: async (id) => creds[id] ?? null, now: () => now };
});

const read = (params: Record<string, unknown> = { since: "2026-12-16" }, cursor: Record<string, unknown> = {}) => xadsAdapter.read!(ctx, { operation: OP, accountId: "acct-x", externalAccountId: ACC, cursor, params });
const hour = (campaignId: string, at: string, spendMicros: number, placement: "ALL_ON_TWITTER" | "SPOTLIGHT" | "TREND" = "ALL_ON_TWITTER", impressions = 100, urlClicks = 5, engagements = 9) => emu.seed({ campaignId, at, placement, spendMicros, impressions, urlClicks, engagements });
const metrics = (ids: string[]) => xadsAdapter.metrics!(ctx, { operation: OP, accountId: "acct-x", externalAccountId: ACC, externalIds: ids });

describe("X Ads reporting adapter: declarations", () => {
  it("declares one fully tagged metrics read and no write operation", () => {
    expect(XADS_OPERATIONS).toHaveLength(1);
    const op = XADS_OPERATIONS[0]!;
    expect(op.id).toBe(OP);
    expect(op.channel).toBe("x_ads");
    expect(op.spendEffect).toBe("none");
    expect(op.actionKinds).toEqual([]);
    expect(op.verification).toBe("none");
    expect(op.isRead).toBe(true);
    expect(op.readKind).toBe("metrics");
    expect(op.restriction.sources.every((s) => s.readAt === "2026-12-19" && s.url.startsWith("https://docs.x.com/x-ads-api/"))).toBe(true);
    expect(op.restriction.alternative).toBeTruthy();
    expect(op.endpoint).toEqual({ method: "GET", url: "https://ads-api.x.com/12/stats/accounts/:account_id", docs: "https://docs.x.com/x-ads-api/analytics.md" });
    expect(op.limits?.per15Min).toBe(250);
    expect(HOSTS).toEqual({ xads: "https://ads-api.x.com" });
  });

  it("is reporting only: execute refuses and reconcile finds nothing, with no calls", async () => {
    const r = await xadsAdapter.execute(ctx, { operation: OP, accountId: "acct-x", externalAccountId: ACC, actionKey: "k", payload: { total_budget_amount_local_micro: 1 } });
    expect(r).toEqual({ outcome: "failed", failure: { class: "policy_denial", message: "reporting only" } });
    const c = await xadsAdapter.reconcile(ctx, { operation: OP, accountId: "acct-x", externalAccountId: ACC, actionKey: "k", externalId: null, contentHash: "h", publicUrl: null, payload: {} });
    expect(c.state).toBe("not_found");
    expect(router.ledger).toHaveLength(0);
  });
});

describe("X Ads reporting adapter: money and time", () => {
  it("uses X's documented currency precision for micros", () => {
    expect(currencyExponent("USD")).toBe(2);
    expect(currencyExponent("JPY")).toBe(0);
    expect(currencyExponent("IQD")).toBe(3);
    expect(currencyExponent("LBP")).toBe(2);
    expect(microsToMinor(5_500_000, 2)).toBe(550);
    expect(microsToMinor(1_234_567, 3)).toBe(1235);
    expect(microsToMinor(null, 2)).toBeNull();
  });

  it("finds midnight in the account time zone", () => {
    expect(new Date(zonedMidnight("America/Los_Angeles", "2026-12-16")).toISOString()).toBe("2026-12-16T08:00:00.000Z");
    expect(new Date(zonedMidnight("America/Los_Angeles", "2026-07-01")).toISOString()).toBe("2026-07-01T07:00:00.000Z");
    expect(new Date(zonedMidnight("Asia/Tokyo", "2026-12-16")).toISOString()).toBe("2026-12-15T15:00:00.000Z");
  });
});

describe("X Ads reporting adapter: read", () => {
  it("sums funding instruments and placements per complete local day, re-reading the 3 settling days", async () => {
    hour("c1", "2026-12-16T10:00:00Z", 10_500_000); // 02:00 local on 12-16
    hour("c2", "2026-12-17T03:00:00Z", 4_250_000, "SPOTLIGHT", 500, 10, 15); // 19:00 local on 12-16
    hour("c1", "2026-12-18T09:00:00Z", 1_010_000); // 01:00 local on 12-18
    hour("c1", "2026-12-19T09:00:00Z", 7_000_000); // today: not complete
    const res = await read();
    const items = res.items as DiscoveryItem[];
    expect(items.map((i) => i.meta?.date)).toEqual(["2026-12-16", "2026-12-17", "2026-12-18"]);
    expect(items[0]!.metrics).toEqual({ spend_minor: 1475, impressions: 600, clicks: null, conversions: null, engagements: 24 });
    expect(items[1]!.metrics?.spend_minor).toBe(0);
    expect(items[2]!.metrics?.spend_minor).toBe(101);
    expect(items[0]!.meta).toMatchObject({ currency: "USD", timeZone: "America/Los_Angeles" });
    expect(res.cursor).toEqual({ since: "2026-12-16" });
    const stats = router.ledger.filter((e) => e.path === `/12/stats/accounts/${ACC}`);
    expect(stats.map((e) => e.query.placement)).toEqual(["ALL_ON_TWITTER", "SPOTLIGHT", "TREND"]);
    expect(stats[0]!.query).toMatchObject({ entity: "FUNDING_INSTRUMENT", entity_ids: "fi1", granularity: "DAY", metric_groups: "ENGAGEMENT,BILLING", start_time: "2026-12-16T08:00:00Z", end_time: "2026-12-19T08:00:00Z" });
  });

  it("splits ranges into requests of at most 7 days", async () => {
    await read({ since: "2026-12-01" });
    const stats = router.ledger.filter((e) => e.path === `/12/stats/accounts/${ACC}` && e.query.placement === "ALL_ON_TWITTER");
    expect(stats.map((e) => [e.query.start_time, e.query.end_time])).toEqual([
      ["2026-12-01T08:00:00Z", "2026-12-08T08:00:00Z"],
      ["2026-12-08T08:00:00Z", "2026-12-15T08:00:00Z"],
      ["2026-12-15T08:00:00Z", "2026-12-19T08:00:00Z"],
    ]);
  });

  it("needs a start date and a credential before any call", async () => {
    await expect(read({})).rejects.toMatchObject({ failure: { class: "setup_required" } });
    creds = {};
    await expect(read()).rejects.toMatchObject({ failure: { class: "missing_credential" } });
    expect(router.ledger).toHaveLength(0);
  });

  it("maps 401 UNAUTHORIZED_ACCESS to auth_expired and 403 ACCOUNT_NOT_FOUND to setup_required", async () => {
    creds = { "acct-x": "unknown-token" };
    await expect(read()).rejects.toMatchObject({ failure: { class: "auth_expired", status: 401 } });
    creds = { "acct-x": "x-token-test" };
    await expect(xadsAdapter.read!(ctx, { operation: OP, accountId: "acct-x", externalAccountId: "otheracct", cursor: {}, params: { since: "2026-12-16" } })).rejects.toMatchObject({ failure: { class: "setup_required", status: 403 } });
  });

  it("maps 429 to rate_limited, preferring the ad account level reset", async () => {
    emu.analyticsPer15Min = 1;
    await expect(read()).rejects.toMatchObject({ failure: { class: "rate_limited", status: 429, retryAfterSeconds: 900 } });
    const epoch = Math.floor(now.getTime() / 1000);
    router.inject({ host: HOST, kind: "status", status: 429, headers: { "x-rate-limit-reset": String(epoch + 600), "x-account-rate-limit-reset": String(epoch + 30) }, body: { errors: [{ code: "TOO_MANY_REQUESTS", message: "Rate limit exceeded" }] } });
    await expect(read()).rejects.toMatchObject({ failure: { class: "rate_limited", retryAfterSeconds: 30 } });
  });
});

describe("X Ads reporting adapter: metrics", () => {
  it("sums each campaign's active periods in 7-day chunks across placements; unlisted ids are null", async () => {
    hour("c1", "2026-11-02T10:00:00Z", 100_000_000, "ALL_ON_TWITTER", 1000, 10, 20);
    hour("c1", "2026-11-20T10:00:00Z", 2_000_000, "SPOTLIGHT", 10, 1, 1);
    hour("c1", "2026-12-18T09:00:00Z", 500_000, "ALL_ON_TWITTER", 10, 1, 1);
    hour("c2", "2026-12-16T10:00:00Z", 2_000_000, "TREND", 20, 2, 2);
    const { items } = await metrics(["c1", "c2", "c3", "c-missing"]);
    const v = (id: string, m: string) => items.find((i) => i.externalId === id && i.metric === m)?.value;
    expect(v("c1", "spend_minor")).toBe(10250);
    expect(v("c1", "impressions")).toBe(1020);
    expect(v("c1", "clicks")).toBe(12);
    expect(v("c1", "engagements")).toBe(22);
    expect(v("c1", "conversions")).toBeNull();
    expect(v("c2", "spend_minor")).toBe(200);
    expect(v("c3", "spend_minor")).toBe(0);
    expect(v("c-missing", "spend_minor")).toBeNull();
    expect(v("c-missing", "impressions")).toBeNull();
    const list = router.ledger.find((e) => e.path === `/12/accounts/${ACC}/campaigns`)!;
    expect(list.query).toMatchObject({ with_deleted: "true", with_draft: "true" });
    const active = router.ledger.find((e) => e.path.endsWith("/active_entities"))!;
    expect(active.query).toMatchObject({ entity: "CAMPAIGN", start_time: "2026-11-01T05:00:00Z", end_time: "2026-12-19T18:00:00Z" });
    const stats = router.ledger.filter((e) => e.path === `/12/stats/accounts/${ACC}`);
    expect(stats.every((e) => e.query.granularity === "TOTAL" && Date.parse(e.query.end_time!) - Date.parse(e.query.start_time!) <= 7 * 86_400_000)).toBe(true);
  });

  it("fails with missing_credential before any call", async () => {
    creds = {};
    await expect(metrics(["c1"])).rejects.toMatchObject({ failure: { class: "missing_credential" } });
    expect(router.ledger).toHaveLength(0);
  });
});

describe("X Ads reporting adapter: probe", () => {
  it("makes only GET reads", async () => {
    const p = await xadsAdapter.probe!(ctx, { operation: OP, accountId: "acct-x", externalAccountId: ACC });
    expect(p.ok).toBe(true);
    expect(router.ledger.length).toBeGreaterThan(0);
    expect(router.ledger.every((e) => e.method === "GET")).toBe(true);
    creds = {};
    expect(await xadsAdapter.probe!(ctx, { operation: OP, accountId: "acct-x", externalAccountId: ACC })).toEqual({ ok: false, detail: "missing_credential" });
  });
});
