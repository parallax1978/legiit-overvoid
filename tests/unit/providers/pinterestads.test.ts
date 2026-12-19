/**
 * Contract tests: the real Pinterest ads reporting adapter against the Pinterest emulator through the fetch router.
 * The router's ledger is the judge of what reached the provider.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../../packages/emulators/src/router";
import { createPinterestadsEmulator, type PinterestadsEmulator } from "../../../packages/emulators/src/pinterestads";
import { pinterestadsAdapter, PINTERESTADS_OPERATIONS, HOSTS } from "@/providers/pinterestads";
import { microsToMinor } from "@/providers/pinterestads/adapter";
import type { DiscoveryItem, ProviderContext } from "@/providers/types";

const HOST = "pinterestads.emulator.local";
const OP = "pinterestads.reporting.read";
const ACC = "549700000001";
const sec = (iso: string) => Date.parse(iso) / 1000;

let now: Date;
let router: Router;
let emu: PinterestadsEmulator;
let creds: Record<string, string | null>;
let ctx: ProviderContext;

beforeEach(() => {
  now = new Date("2026-12-19T18:00:00Z");
  router = createRouter();
  emu = createPinterestadsEmulator({ now: () => now });
  router.register(HOST, emu.handle);
  emu.addAccount({ id: ACC, name: "Test account", currency: "GBP", timeZone: "Europe/London" });
  emu.authorize("pin-token-test", ACC);
  creds = { "acct-pin": "pin-token-test" };
  ctx = { fetch: router.fetch, baseUrl: (k) => `https://${k}.emulator.local`, credential: async (id) => creds[id] ?? null, now: () => now };
});

const read = (params: Record<string, unknown> = { since: "2026-12-17" }, cursor: Record<string, unknown> = {}) => pinterestadsAdapter.read!(ctx, { operation: OP, accountId: "acct-pin", externalAccountId: ACC, cursor, params });
const seed = (campaignId: string, date: string, spendMicros: number, impressions = 100, outboundClicks = 5, conversions = 1, engagements = 9) => emu.seed({ accountId: ACC, campaignId, date, spendMicros, impressions, outboundClicks, conversions, engagements });
const metrics = (ids: string[]) => pinterestadsAdapter.metrics!(ctx, { operation: OP, accountId: "acct-pin", externalAccountId: ACC, externalIds: ids });

describe("Pinterest reporting adapter: declarations", () => {
  it("declares one fully tagged metrics read and no write operation", () => {
    expect(PINTERESTADS_OPERATIONS).toHaveLength(1);
    const op = PINTERESTADS_OPERATIONS[0]!;
    expect(op.id).toBe(OP);
    expect(op.channel).toBe("pinterest_ads");
    expect(op.spendEffect).toBe("none");
    expect(op.actionKinds).toEqual([]);
    expect(op.verification).toBe("none");
    expect(op.isRead).toBe(true);
    expect(op.readKind).toBe("metrics");
    expect(op.restriction.sources.length).toBeGreaterThan(0);
    expect(op.restriction.sources.every((s) => s.readAt === "2026-12-19" && s.url.startsWith("https://"))).toBe(true);
    expect(op.restriction.alternative).toMatch(/bulk editor/);
    expect(op.endpoint).toEqual({ method: "GET", url: "https://api.pinterest.com/v5/ad_accounts/{ad_account_id}/analytics", docs: "https://developers.pinterest.com/docs/api/v5/ad_account-analytics" });
    expect(op.limits?.source.url).toBe("https://developers.pinterest.com/docs/reference/rate-limits/");
    expect(HOSTS).toEqual({ pinterestads: "https://api.pinterest.com" });
  });

  it("is reporting only: execute refuses and reconcile finds nothing, with no calls", async () => {
    const r = await pinterestadsAdapter.execute(ctx, { operation: OP, accountId: "acct-pin", externalAccountId: ACC, actionKey: "k", payload: { lifetime_spend_cap: 1 } });
    expect(r).toEqual({ outcome: "failed", failure: { class: "policy_denial", message: "reporting only" } });
    const c = await pinterestadsAdapter.reconcile(ctx, { operation: OP, accountId: "acct-pin", externalAccountId: ACC, actionKey: "k", externalId: null, contentHash: "h", publicUrl: null, payload: {} });
    expect(c.state).toBe("not_found");
    expect(router.ledger).toHaveLength(0);
  });
});

describe("Pinterest reporting adapter: money", () => {
  it("converts currency micro-units to minor units by the currency's exponent", () => {
    expect(microsToMinor(224_113_022, 2)).toBe(22411);
    expect(microsToMinor(5_000, 2)).toBe(1);
    expect(microsToMinor(1_500_000_000, 0)).toBe(1500);
    expect(microsToMinor(undefined, 2)).toBeNull();
    expect(microsToMinor(1, null)).toBeNull();
  });
});

describe("Pinterest reporting adapter: read", () => {
  it("returns daily rows in UTC with spend in minor units and every mapped metric", async () => {
    seed("101", "2026-12-17", 10_500_000, 1000, 20, 2, 40);
    seed("102", "2026-12-17", 4_250_000, 500, 10, 1, 15);
    seed("101", "2026-12-18", 1_010_000, 50, 1, 0, 3);
    const res = await read();
    const items = res.items as DiscoveryItem[];
    expect(items.map((i) => i.meta?.date)).toEqual(["2026-12-17", "2026-12-18"]);
    expect(items[0]!.metrics).toEqual({ spend_minor: 1475, impressions: 1500, clicks: 30, conversions: 3, engagements: 55 });
    expect(items[0]!.meta).toMatchObject({ currency: "GBP", timeZone: "UTC" });
    expect(res.cursor).toEqual({ since: "2026-12-19" });
    const call = router.ledger.find((e) => e.path.endsWith("/analytics"))!;
    expect(call.method).toBe("GET");
    expect(call.query).toEqual({ start_date: "2026-12-17", end_date: "2026-12-19", columns: "SPEND_IN_MICRO_DOLLAR,IMPRESSION_1,OUTBOUND_CLICK_1,TOTAL_CONVERSIONS,TOTAL_ENGAGEMENT", granularity: "DAY", reporting_timezone: "PINTEREST_TIME_ZONE" });
  });

  it("moves a start older than 90 days to the earliest allowed date", async () => {
    seed("101", "2026-09-20", 1_000_000);
    const res = await read({ since: "2026-01-01" });
    const call = router.ledger.find((e) => e.path.endsWith("/analytics"))!;
    expect(call.query.start_date).toBe("2026-09-20");
    expect((res.items as DiscoveryItem[])[0]!.meta).toMatchObject({ truncatedFrom: "2026-01-01" });
  });

  it("needs a start date and a credential before any call", async () => {
    await expect(read({})).rejects.toMatchObject({ failure: { class: "setup_required" } });
    creds = {};
    await expect(read()).rejects.toMatchObject({ failure: { class: "missing_credential" } });
    expect(router.ledger).toHaveLength(0);
  });

  it("maps 401 to auth_expired, 403 to setup_required and 404 to not_found", async () => {
    creds = { "acct-pin": "unknown-token" };
    await expect(read()).rejects.toMatchObject({ failure: { class: "auth_expired", status: 401 } });
    emu.addAccount({ id: "549700000002", name: "Other", currency: "USD", timeZone: null });
    creds = { "acct-pin": "pin-token-test" };
    await expect(pinterestadsAdapter.read!(ctx, { operation: OP, accountId: "acct-pin", externalAccountId: "549700000002", cursor: {}, params: { since: "2026-12-17" } })).rejects.toMatchObject({ failure: { class: "setup_required", status: 403 } });
    await expect(pinterestadsAdapter.read!(ctx, { operation: OP, accountId: "acct-pin", externalAccountId: "549700000009", cursor: {}, params: { since: "2026-12-17" } })).rejects.toMatchObject({ failure: { class: "not_found" } });
  });

  it("maps 429 to rate_limited with x-ratelimit-reset seconds", async () => {
    emu.analyticsPerMinute = 1;
    await read();
    await expect(read()).rejects.toMatchObject({ failure: { class: "rate_limited", status: 429, retryAfterSeconds: 60 } });
  });
});

describe("Pinterest reporting adapter: metrics", () => {
  it("returns totals for campaigns created inside the 90-day window and null otherwise", async () => {
    emu.addCampaign({ id: "101", accountId: ACC, name: "New", status: "ACTIVE", createdTime: sec("2026-11-01T00:00:00Z") });
    emu.addCampaign({ id: "102", accountId: ACC, name: "Archived", status: "ARCHIVED", createdTime: sec("2026-10-01T00:00:00Z") });
    emu.addCampaign({ id: "103", accountId: ACC, name: "Old", status: "PAUSED", createdTime: sec("2025-01-01T00:00:00Z") });
    seed("101", "2026-11-02", 100_000_000, 1000, 10, 1, 20);
    seed("101", "2026-12-18", 500_000, 10, 1, 0, 1);
    seed("102", "2026-12-18", 2_000_000, 20, 2, 0, 2);
    seed("103", "2026-12-18", 3_000_000, 30, 3, 0, 3);
    const { items } = await metrics(["101", "102", "103", "999"]);
    const v = (id: string, m: string) => items.find((i) => i.externalId === id && i.metric === m)?.value;
    expect(v("101", "spend_minor")).toBe(10050);
    expect(v("101", "impressions")).toBe(1010);
    expect(v("101", "engagements")).toBe(21);
    expect(v("102", "spend_minor")).toBe(200);
    expect(v("103", "spend_minor")).toBeNull();
    expect(v("103", "clicks")).toBeNull();
    expect(v("999", "spend_minor")).toBeNull();
    const list = router.ledger.find((e) => e.path.endsWith("/campaigns"))!;
    expect(list.method).toBe("GET");
    const analytics = router.ledger.find((e) => e.path.endsWith("/campaigns/analytics"))!;
    expect(analytics.query).toMatchObject({ start_date: "2026-09-20", end_date: "2026-12-19", granularity: "TOTAL" });
  });

  it("fails with missing_credential before any call", async () => {
    creds = {};
    await expect(metrics(["101"])).rejects.toMatchObject({ failure: { class: "missing_credential" } });
    expect(router.ledger).toHaveLength(0);
  });
});

describe("Pinterest reporting adapter: probe", () => {
  it("makes only GET reads", async () => {
    const p = await pinterestadsAdapter.probe!(ctx, { operation: OP, accountId: "acct-pin", externalAccountId: ACC });
    expect(p.ok).toBe(true);
    expect(router.ledger.length).toBeGreaterThan(0);
    expect(router.ledger.every((e) => e.method === "GET")).toBe(true);
    creds = {};
    expect(await pinterestadsAdapter.probe!(ctx, { operation: OP, accountId: "acct-pin", externalAccountId: ACC })).toEqual({ ok: false, detail: "missing_credential" });
  });
});
