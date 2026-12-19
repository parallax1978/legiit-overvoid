/**
 * Contract tests: the real LinkedIn reporting adapter against the LinkedIn emulator through the fetch router. The
 * router's ledger is the judge of what reached the provider.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../../packages/emulators/src/router";
import { createLinkedinadsEmulator, type LinkedinadsEmulator } from "../../../packages/emulators/src/linkedinads";
import { linkedinadsAdapter, LINKEDINADS_OPERATIONS, HOSTS } from "@/providers/linkedinads";
import { decimalToMinor, retentionStart } from "@/providers/linkedinads/adapter";
import type { DiscoveryItem, ProviderContext } from "@/providers/types";

const HOST = "linkedinads.emulator.local";
const OP = "linkedinads.reporting.read";
const ACC = "502840441";

let now: Date;
let router: Router;
let emu: LinkedinadsEmulator;
let creds: Record<string, string | null>;
let ctx: ProviderContext;

beforeEach(() => {
  now = new Date("2026-12-19T18:00:00Z");
  router = createRouter();
  emu = createLinkedinadsEmulator({ now: () => now });
  router.register(HOST, emu.handle);
  emu.addAccount({ id: ACC, name: "Test account", currency: "EUR" });
  emu.authorize("li-token-test", ACC);
  creds = { "acct-li": "li-token-test" };
  ctx = { fetch: router.fetch, baseUrl: (k) => `https://${k}.emulator.local`, credential: async (id) => creds[id] ?? null, now: () => now };
});

const read = (params: Record<string, unknown> = { since: "2026-12-17" }, cursor: Record<string, unknown> = {}) => linkedinadsAdapter.read!(ctx, { operation: OP, accountId: "acct-li", externalAccountId: ACC, cursor, params });
const seed = (campaignId: string, date: string, cost: string, impressions = 100, landingPageClicks = 5, conversions = 1, engagements = 9) => emu.seed({ accountId: ACC, campaignId, date, cost, impressions, landingPageClicks, conversions, engagements });
const metrics = (ids: string[]) => linkedinadsAdapter.metrics!(ctx, { operation: OP, accountId: "acct-li", externalAccountId: ACC, externalIds: ids });

describe("LinkedIn reporting adapter: declarations", () => {
  it("declares one fully tagged metrics read and no write operation", () => {
    expect(LINKEDINADS_OPERATIONS).toHaveLength(1);
    const op = LINKEDINADS_OPERATIONS[0]!;
    expect(op.id).toBe(OP);
    expect(op.channel).toBe("linkedin_ads");
    expect(op.spendEffect).toBe("none");
    expect(op.actionKinds).toEqual([]);
    expect(op.verification).toBe("none");
    expect(op.isRead).toBe(true);
    expect(op.readKind).toBe("metrics");
    expect(op.restriction.sources.length).toBeGreaterThan(0);
    expect(op.restriction.sources.every((s) => s.readAt === "2026-12-19" && s.url.startsWith("https://learn.microsoft.com/"))).toBe(true);
    expect(op.restriction.alternative).toBeTruthy();
    expect(op.endpoint.method).toBe("GET");
    expect(op.endpoint.url).toBe("https://api.linkedin.com/rest/adAnalytics?q=analytics");
    expect(op.limits?.source.url).toMatch(/rate-limits$/);
    expect(HOSTS).toEqual({ linkedinads: "https://api.linkedin.com" });
  });

  it("is reporting only: execute refuses and reconcile finds nothing, with no calls", async () => {
    const r = await linkedinadsAdapter.execute(ctx, { operation: OP, accountId: "acct-li", externalAccountId: ACC, actionKey: "k", payload: { totalBudget: 1 } });
    expect(r).toEqual({ outcome: "failed", failure: { class: "policy_denial", message: "reporting only" } });
    const c = await linkedinadsAdapter.reconcile(ctx, { operation: OP, accountId: "acct-li", externalAccountId: ACC, actionKey: "k", externalId: null, contentHash: "h", publicUrl: null, payload: {} });
    expect(c.state).toBe("not_found");
    expect(router.ledger).toHaveLength(0);
  });
});

describe("LinkedIn reporting adapter: money and dates", () => {
  it("converts BigDecimal strings to minor units, rounding half up", () => {
    expect(decimalToMinor("19.91833", 2)).toBe(1992);
    expect(decimalToMinor("0.0", 2)).toBe(0);
    expect(decimalToMinor("1500.5", 0)).toBe(1501);
    expect(decimalToMinor("abc", 2)).toBeNull();
  });

  it("starts lifetime queries at the first full month inside the ten-year retention", () => {
    expect(retentionStart(new Date("2026-12-19T00:00:00Z"))).toBe("2017-01-01");
    expect(retentionStart(new Date("2026-06-10T00:00:00Z"))).toBe("2016-07-01");
  });
});

describe("LinkedIn reporting adapter: read", () => {
  it("returns daily account rows in UTC with spend in minor units and the documented headers and syntax", async () => {
    seed("111", "2026-12-17", "10.5", 1000, 20, 2, 40);
    seed("112", "2026-12-17", "4.255", 500, 10, 1, 15);
    seed("111", "2026-12-18", "1.01", 50, 1, 0, 3);
    seed("111", "2026-12-10", "99");
    const res = await read();
    const items = res.items as DiscoveryItem[];
    expect(items.map((i) => i.meta?.date)).toEqual(["2026-12-17", "2026-12-18"]);
    expect(items[0]!.metrics).toEqual({ spend_minor: 1476, impressions: 1500, clicks: 30, conversions: 3, engagements: 55 });
    expect(items[0]!.meta).toMatchObject({ currency: "EUR", timeZone: "UTC" });
    expect(res.cursor).toEqual({ since: "2026-12-19" });
    const call = router.ledger.find((e) => e.path === "/rest/adAnalytics")!;
    expect(call.method).toBe("GET");
    expect(call.query).toEqual({
      q: "analytics",
      pivot: "ACCOUNT",
      timeGranularity: "DAILY",
      dateRange: "(start:(year:2026,month:12,day:17),end:(year:2026,month:12,day:19))",
      accounts: `List(urn:li:sponsoredAccount:${ACC})`,
      fields: "dateRange,pivotValues,impressions,landingPageClicks,costInLocalCurrency,externalWebsiteConversions,totalEngagements",
    });
  });

  it("needs a start date and a credential before any call", async () => {
    await expect(read({})).rejects.toMatchObject({ failure: { class: "setup_required" } });
    creds = {};
    await expect(read()).rejects.toMatchObject({ failure: { class: "missing_credential" } });
    expect(router.ledger).toHaveLength(0);
  });

  it("maps 401 to auth_expired, 403 to setup_required and 426 to hard_refusal", async () => {
    creds = { "acct-li": "unknown-token" };
    await expect(read()).rejects.toMatchObject({ failure: { class: "auth_expired", status: 401 } });
    creds = { "acct-li": "li-token-test" };
    emu.addAccount({ id: "502840442", name: "Other", currency: "USD" });
    await expect(linkedinadsAdapter.read!(ctx, { operation: OP, accountId: "acct-li", externalAccountId: "502840442", cursor: {}, params: { since: "2026-12-17" } })).rejects.toMatchObject({ failure: { class: "setup_required", status: 403 } });
    emu.deprecatedVersions.add("202611");
    await expect(read()).rejects.toMatchObject({ failure: { class: "hard_refusal", status: 426 } });
  });

  it("maps 429 to rate_limited: the 5-minute data window, the daily limit to UTC midnight, or Retry-After", async () => {
    emu.analyticsBudget = 0;
    await expect(read()).rejects.toMatchObject({ failure: { class: "rate_limited", status: 429, retryAfterSeconds: 300 } });
    router.inject({ host: HOST, kind: "status", status: 429, body: { message: "Resource level throttle limit for calls to this resource is reached.", status: 429 } });
    await expect(read()).rejects.toMatchObject({ failure: { class: "rate_limited", retryAfterSeconds: 6 * 3600 } });
    router.inject({ host: HOST, kind: "status", status: 429, headers: { "retry-after": "42" } });
    await expect(read()).rejects.toMatchObject({ failure: { class: "rate_limited", retryAfterSeconds: 42 } });
  });
});

describe("LinkedIn reporting adapter: metrics", () => {
  it("returns lifetime totals per campaign and null for unknown ids", async () => {
    seed("111", "2019-03-05", "100", 1000, 10, 1, 20);
    seed("111", "2026-12-18", "0.5", 10, 1, 0, 1);
    seed("112", "2026-12-18", "2", 20, 2, 0, 2);
    const { items } = await metrics(["111", "urn:li:sponsoredCampaign:112", "999"]);
    const v = (id: string, m: string) => items.find((i) => i.externalId === id && i.metric === m)?.value;
    expect(v("111", "spend_minor")).toBe(10050);
    expect(v("111", "impressions")).toBe(1010);
    expect(v("111", "engagements")).toBe(21);
    expect(v("urn:li:sponsoredCampaign:112", "spend_minor")).toBe(200);
    expect(v("999", "spend_minor")).toBeNull();
    expect(v("999", "clicks")).toBeNull();
    const call = router.ledger.find((e) => e.path === "/rest/adAnalytics")!;
    expect(call.query).toMatchObject({ pivot: "CAMPAIGN", timeGranularity: "ALL", dateRange: "(start:(year:2017,month:1,day:1))" });
  });

  it("fails with missing_credential before any call", async () => {
    creds = {};
    await expect(metrics(["111"])).rejects.toMatchObject({ failure: { class: "missing_credential" } });
    expect(router.ledger).toHaveLength(0);
  });
});

describe("LinkedIn reporting adapter: probe", () => {
  it("makes only GET reads", async () => {
    const p = await linkedinadsAdapter.probe!(ctx, { operation: OP, accountId: "acct-li", externalAccountId: ACC });
    expect(p.ok).toBe(true);
    expect(router.ledger.length).toBeGreaterThan(0);
    expect(router.ledger.every((e) => e.method === "GET")).toBe(true);
    creds = {};
    expect(await linkedinadsAdapter.probe!(ctx, { operation: OP, accountId: "acct-li", externalAccountId: ACC })).toEqual({ ok: false, detail: "missing_credential" });
  });
});
