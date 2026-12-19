/**
 * Contract tests: the real TikTok reporting adapter against the TikTok emulator through the fetch router. The
 * router's ledger is the judge of what reached the provider.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../../packages/emulators/src/router";
import { createTiktokadsEmulator, type TiktokadsEmulator } from "../../../packages/emulators/src/tiktokads";
import { tiktokadsAdapter, TIKTOKADS_OPERATIONS, HOSTS } from "@/providers/tiktokads";
import { codeFailure, decimalToMinor, currencyExponent } from "@/providers/tiktokads/adapter";
import type { DiscoveryItem, ProviderContext } from "@/providers/types";

const HOST = "tiktokads.emulator.local";
const OP = "tiktokads.reporting.read";
const ADV = "7000000000000000001";

let now: Date;
let router: Router;
let emu: TiktokadsEmulator;
let creds: Record<string, string | null>;
let ctx: ProviderContext;

beforeEach(() => {
  now = new Date("2026-12-19T18:00:00Z");
  router = createRouter();
  emu = createTiktokadsEmulator({ now: () => now });
  router.register(HOST, emu.handle);
  emu.addAdvertiser({ advertiserId: ADV, name: "Test advertiser", currency: "USD", timezone: "America/New_York" });
  emu.authorize("tt-token-test", ADV);
  creds = { "acct-tt": "tt-token-test" };
  ctx = { fetch: router.fetch, baseUrl: (k) => `https://${k}.emulator.local`, credential: async (id) => creds[id] ?? null, now: () => now };
});

const read = (params: Record<string, unknown> = { since: "2026-12-17" }, cursor: Record<string, unknown> = {}) => tiktokadsAdapter.read!(ctx, { operation: OP, accountId: "acct-tt", externalAccountId: ADV, cursor, params });
const seed = (campaignId: string, date: string, spend: number, impressions = 100, clicks = 5, conversion = 1) => emu.seed({ advertiserId: ADV, campaignId, date, spend, impressions, clicks, conversion });

describe("TikTok reporting adapter: declarations", () => {
  it("declares one fully tagged metrics read and no write operation", () => {
    expect(TIKTOKADS_OPERATIONS).toHaveLength(1);
    const op = TIKTOKADS_OPERATIONS[0]!;
    expect(op.id).toBe(OP);
    expect(op.channel).toBe("tiktok_ads");
    expect(op.spendEffect).toBe("none");
    expect(op.actionKinds).toEqual([]);
    expect(op.verification).toBe("none");
    expect(op.isRead).toBe(true);
    expect(op.readKind).toBe("metrics");
    expect(op.restriction.sources.length).toBeGreaterThan(0);
    expect(op.restriction.sources.every((s) => s.readAt === "2026-12-19" && s.url.startsWith("https://"))).toBe(true);
    expect(op.restriction.alternative).toBeTruthy();
    expect(op.endpoint).toEqual({ method: "GET", url: "https://business-api.tiktok.com/open_api/v1.3/report/integrated/get/", docs: "https://business-api.tiktok.com/portal/docs?id=1740302848100353" });
    expect(op.limits?.source.url).toMatch(/^https:\/\/business-api\.tiktok\.com\//);
    expect(HOSTS).toEqual({ tiktokads: "https://business-api.tiktok.com" });
  });

  it("is reporting only: execute refuses and reconcile finds nothing, with no calls", async () => {
    const r = await tiktokadsAdapter.execute(ctx, { operation: OP, accountId: "acct-tt", externalAccountId: ADV, actionKey: "k", payload: { budget: 100 } });
    expect(r).toEqual({ outcome: "failed", failure: { class: "policy_denial", message: "reporting only" } });
    const c = await tiktokadsAdapter.reconcile(ctx, { operation: OP, accountId: "acct-tt", externalAccountId: ADV, actionKey: "k", externalId: null, contentHash: "h", publicUrl: null, payload: {} });
    expect(c.state).toBe("not_found");
    expect(router.ledger).toHaveLength(0);
  });
});

describe("TikTok reporting adapter: money", () => {
  it("converts currency-unit strings to minor units by the currency's exponent, rounding half up", () => {
    expect(currencyExponent("USD")).toBe(2);
    expect(currencyExponent("JPY")).toBe(0);
    expect(currencyExponent("nope")).toBeNull();
    expect(decimalToMinor("14.68", 2)).toBe(1468);
    expect(decimalToMinor("19.91833", 2)).toBe(1992);
    expect(decimalToMinor("0.005", 2)).toBe(1);
    expect(decimalToMinor("1500.4", 0)).toBe(1500);
    expect(decimalToMinor("-", 2)).toBeNull();
    expect(decimalToMinor("1.00", null)).toBeNull();
  });
});

describe("TikTok reporting adapter: read", () => {
  it("returns daily advertiser rows with spend in minor units, in the advertiser's time zone", async () => {
    seed("c1", "2026-12-17", 10.5, 1000, 20, 2);
    seed("c2", "2026-12-17", 4.25, 500, 10, 1);
    seed("c1", "2026-12-18", 1.01, 50, 1, 0);
    const res = await read();
    const items = res.items as DiscoveryItem[];
    expect(items.map((i) => i.meta?.date)).toEqual(["2026-12-17", "2026-12-18"]);
    expect(items[0]!.metrics).toEqual({ spend_minor: 1475, impressions: 1500, clicks: 30, conversions: 3, engagements: null });
    expect(items[0]!.externalId).toBe(`tiktokads:${ADV}:2026-12-17`);
    expect(res.cursor).toEqual({ since: "2026-12-19" });
    const report = router.ledger.find((e) => e.path.endsWith("/report/integrated/get/"))!;
    expect(report.method).toBe("GET");
    expect(report.query).toMatchObject({ advertiser_id: ADV, report_type: "BASIC", data_level: "AUCTION_ADVERTISER", service_type: "AUCTION", start_date: "2026-12-17", end_date: "2026-12-19", page_size: "1000" });
    expect(JSON.parse(report.query.dimensions!)).toEqual(["advertiser_id", "stat_time_day"]);
  });

  it("splits a long range into windows of at most 30 days", async () => {
    seed("c1", "2026-10-01", 1);
    seed("c1", "2026-12-01", 2);
    const res = await read({ since: "2026-10-01" });
    const reports = router.ledger.filter((e) => e.path.endsWith("/report/integrated/get/"));
    expect(reports.map((e) => [e.query.start_date, e.query.end_date])).toEqual([
      ["2026-10-01", "2026-10-30"],
      ["2026-10-31", "2026-11-29"],
      ["2026-11-30", "2026-12-19"],
    ]);
    expect((res.items as DiscoveryItem[]).map((i) => i.metrics?.spend_minor)).toEqual([100, 200]);
  });

  it("needs a start date and a credential before any call", async () => {
    await expect(read({})).rejects.toMatchObject({ failure: { class: "setup_required" } });
    creds = {};
    await expect(read()).rejects.toMatchObject({ failure: { class: "missing_credential" } });
    expect(router.ledger).toHaveLength(0);
  });

  it("maps the documented return codes: 40105 to auth_expired, 40100 to rate_limited with the 5-minute wait", async () => {
    creds = { "acct-tt": "unknown-token" };
    await expect(read()).rejects.toMatchObject({ failure: { class: "auth_expired" } });
    creds = { "acct-tt": "tt-token-test" };
    emu.qpm = 1;
    await read().catch(() => undefined);
    await expect(read()).rejects.toMatchObject({ failure: { class: "rate_limited", retryAfterSeconds: 300 } });
  });

  it("maps HTTP-level failures: 401 to auth_expired, 429 with Retry-After to rate_limited", async () => {
    router.inject({ host: HOST, kind: "status", status: 401, body: { message: "unauthorized" } });
    await expect(read()).rejects.toMatchObject({ failure: { class: "auth_expired" } });
    router.inject({ host: HOST, kind: "status", status: 429, headers: { "retry-after": "42" } });
    await expect(read()).rejects.toMatchObject({ failure: { class: "rate_limited", retryAfterSeconds: 42 } });
  });

  it("classifies permission, parameter, not-found and system codes", () => {
    expect(codeFailure(40001, "x").class).toBe("setup_required");
    expect(codeFailure(40002, "x").class).toBe("content_defect");
    expect(codeFailure(40300, "x").class).toBe("not_found");
    expect(codeFailure(51003, "x").class).toBe("transient");
    expect(codeFailure(41000, "x").class).toBe("hard_refusal");
  });
});

describe("TikTok reporting adapter: metrics", () => {
  it("returns lifetime totals per campaign including deleted campaigns, and null for unknown ids", async () => {
    seed("c1", "2026-01-05", 100, 1000, 10, 1);
    seed("c1", "2026-12-18", 0.5, 10, 1, 0);
    seed("c2", "2026-12-18", 2, 20, 2, 0);
    emu.deletedCampaigns.add("c2");
    const { items } = await tiktokadsAdapter.metrics!(ctx, { operation: OP, accountId: "acct-tt", externalAccountId: ADV, externalIds: ["c1", "c2", "c-missing"] });
    const v = (id: string, m: string) => items.find((i) => i.externalId === id && i.metric === m)?.value;
    expect(v("c1", "spend_minor")).toBe(10050);
    expect(v("c1", "impressions")).toBe(1010);
    expect(v("c2", "spend_minor")).toBe(200);
    expect(v("c-missing", "spend_minor")).toBeNull();
    expect(v("c-missing", "clicks")).toBeNull();
    expect(v("c1", "engagements")).toBeNull();
    const report = router.ledger.find((e) => e.path.endsWith("/report/integrated/get/"))!;
    expect(report.query).toMatchObject({ data_level: "AUCTION_CAMPAIGN", query_lifetime: "true" });
    expect(report.query.start_date).toBeUndefined();
  });

  it("reports spend as null when the currency is unknown", async () => {
    emu.addAdvertiser({ advertiserId: ADV, name: "Test advertiser", currency: "???", timezone: "UTC" });
    seed("c1", "2026-12-18", 3);
    const { items } = await tiktokadsAdapter.metrics!(ctx, { operation: OP, accountId: "acct-tt", externalAccountId: ADV, externalIds: ["c1"] });
    expect(items.find((i) => i.metric === "spend_minor")?.value).toBeNull();
    expect(items.find((i) => i.metric === "impressions")?.value).toBe(100);
  });
});

describe("TikTok reporting adapter: probe", () => {
  it("makes only GET reads", async () => {
    const p = await tiktokadsAdapter.probe!(ctx, { operation: OP, accountId: "acct-tt", externalAccountId: ADV });
    expect(p.ok).toBe(true);
    expect(router.ledger.length).toBeGreaterThan(0);
    expect(router.ledger.every((e) => e.method === "GET")).toBe(true);
    creds = {};
    expect(await tiktokadsAdapter.probe!(ctx, { operation: OP, accountId: "acct-tt", externalAccountId: ADV })).toEqual({ ok: false, detail: "missing_credential" });
  });
});
