/**
 * Contract tests: the real Reddit Ads reporting adapter against the Reddit Ads emulator through the fetch router.
 * The router's ledger is the judge of what reached the provider.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../../packages/emulators/src/router";
import { createRedditadsEmulator, type RedditadsEmulator } from "../../../packages/emulators/src/redditads";
import { redditadsAdapter, REDDITADS_OPERATIONS, HOSTS } from "@/providers/redditads";
import { microsToMinor, rateLimitResetSeconds } from "@/providers/redditads/adapter";
import type { DiscoveryItem, ProviderContext } from "@/providers/types";

const HOST = "redditads.emulator.local";
const OP = "redditads.reporting.read";
const ACC = "a2_testaccount1";

let now: Date;
let router: Router;
let emu: RedditadsEmulator;
let creds: Record<string, string | null>;
let ctx: ProviderContext;

beforeEach(() => {
  now = new Date("2026-12-19T18:30:00Z"); // 10:30 in Los Angeles
  router = createRouter();
  emu = createRedditadsEmulator({ now: () => now });
  router.register(HOST, emu.handle);
  emu.addAccount({ id: ACC, name: "Test account", currency: "USD", timeZoneId: "America/Los_Angeles" });
  emu.authorize("rd-token-test", ACC);
  creds = { "acct-rd": "rd-token-test" };
  ctx = { fetch: router.fetch, baseUrl: (k) => `https://${k}.emulator.local`, credential: async (id) => creds[id] ?? null, now: () => now };
});

const read = (params: Record<string, unknown> = { since: "2026-12-17" }, cursor: Record<string, unknown> = {}) => redditadsAdapter.read!(ctx, { operation: OP, accountId: "acct-rd", externalAccountId: ACC, cursor, params });
const seed = (campaignId: string, date: string, spendMicros: number, impressions = 100, clicks = 5, conversions = 1) => emu.seed({ accountId: ACC, campaignId, date, spendMicros, impressions, clicks, conversions });
const metrics = (ids: string[]) => redditadsAdapter.metrics!(ctx, { operation: OP, accountId: "acct-rd", externalAccountId: ACC, externalIds: ids });

describe("Reddit reporting adapter: declarations", () => {
  it("declares one fully tagged metrics read and no write operation", () => {
    expect(REDDITADS_OPERATIONS).toHaveLength(1);
    const op = REDDITADS_OPERATIONS[0]!;
    expect(op.id).toBe(OP);
    expect(op.channel).toBe("reddit_ads");
    expect(op.spendEffect).toBe("none");
    expect(op.actionKinds).toEqual([]);
    expect(op.verification).toBe("none");
    expect(op.isRead).toBe(true);
    expect(op.readKind).toBe("metrics");
    expect(op.restriction.sources.length).toBeGreaterThan(0);
    expect(op.restriction.sources.every((s) => s.readAt === "2026-12-19" && s.url.startsWith("https://ads-api.reddit.com/docs/"))).toBe(true);
    expect(op.restriction.alternative).toBeTruthy();
    expect(op.endpoint).toEqual({ method: "POST", url: "https://ads-api.reddit.com/api/v3/ad_accounts/{ad_account_id}/reports", docs: "https://ads-api.reddit.com/docs/v3/api/get-a-report" });
    expect(op.limits?.source.url).toBe("https://ads-api.reddit.com/docs/v3/api/get-a-report");
    expect(HOSTS).toEqual({ redditads: "https://ads-api.reddit.com" });
  });

  it("is reporting only: execute refuses and reconcile finds nothing, with no calls", async () => {
    const r = await redditadsAdapter.execute(ctx, { operation: OP, accountId: "acct-rd", externalAccountId: ACC, actionKey: "k", payload: { spend_cap: 1 } });
    expect(r).toEqual({ outcome: "failed", failure: { class: "policy_denial", message: "reporting only" } });
    const c = await redditadsAdapter.reconcile(ctx, { operation: OP, accountId: "acct-rd", externalAccountId: ACC, actionKey: "k", externalId: null, contentHash: "h", publicUrl: null, payload: {} });
    expect(c.state).toBe("not_found");
    expect(router.ledger).toHaveLength(0);
  });
});

describe("Reddit reporting adapter: money", () => {
  it("converts microcurrency to minor units by the currency's exponent, rounding half up", () => {
    expect(microsToMinor(14_680_000, 2)).toBe(1468);
    expect(microsToMinor(5_000, 2)).toBe(1);
    expect(microsToMinor(4_999, 2)).toBe(0);
    expect(microsToMinor(1_500_000_000, 0)).toBe(1500);
    expect(microsToMinor("250000", 3)).toBe(250);
    expect(microsToMinor(null, 2)).toBeNull();
    expect(microsToMinor(1.5, 2)).toBeNull();
    expect(microsToMinor(1_000_000, null)).toBeNull();
  });
});

describe("Reddit reporting adapter: read", () => {
  it("returns daily account rows with spend in minor units, in the account's time zone", async () => {
    seed("c1", "2026-12-17", 10_500_000, 1000, 20, 2);
    seed("c2", "2026-12-17", 4_250_000, 500, 10, 1);
    seed("c1", "2026-12-18", 1_010_000, 50, 1, 0);
    seed("c1", "2026-12-10", 99_000_000);
    const res = await read();
    const items = res.items as DiscoveryItem[];
    expect(items.map((i) => i.meta?.date)).toEqual(["2026-12-17", "2026-12-18"]);
    expect(items[0]!.metrics).toEqual({ spend_minor: 1475, impressions: 1500, clicks: 30, conversions: 3, engagements: null });
    expect(items[0]!.externalId).toBe(`redditads:${ACC}:2026-12-17`);
    expect(items[0]!.meta).toMatchObject({ currency: "USD", timeZone: "America/Los_Angeles" });
    expect(res.cursor).toEqual({ since: "2026-12-19" });
    const report = router.ledger.find((e) => e.path.endsWith("/reports"))!;
    expect(report.method).toBe("POST");
    expect(report.query).toEqual({ "page.size": "1000" });
    expect(report.body).toEqual({ data: { breakdowns: ["DATE"], fields: ["DATE", "IMPRESSIONS", "CLICKS", "SPEND", "KEY_CONVERSION_TOTAL_COUNT"], starts_at: "2026-12-17T00:00:00Z", ends_at: "2026-12-19T10:00:00Z", time_zone_id: "America/Los_Angeles" } });
  });

  it("follows next_url until the last page", async () => {
    emu.servePageSize = 1;
    seed("c1", "2026-12-17", 1_000_000);
    seed("c1", "2026-12-18", 2_000_000);
    seed("c1", "2026-12-19", 3_000_000);
    const res = await read();
    expect((res.items as DiscoveryItem[]).map((i) => i.metrics?.spend_minor)).toEqual([100, 200, 300]);
    const reports = router.ledger.filter((e) => e.path.endsWith("/reports"));
    expect(reports.map((e) => e.query["page.token"] ?? null)).toEqual([null, "1", "2"]);
  });

  it("needs a start date and a credential before any call", async () => {
    await expect(read({})).rejects.toMatchObject({ failure: { class: "setup_required" } });
    creds = {};
    await expect(read()).rejects.toMatchObject({ failure: { class: "missing_credential" } });
    expect(router.ledger).toHaveLength(0);
  });

  it("maps 401 to auth_expired and 403 (insufficient scopes) to setup_required", async () => {
    creds = { "acct-rd": "unknown-token" };
    await expect(read()).rejects.toMatchObject({ failure: { class: "auth_expired", status: 401 } });
    emu.authorize("rd-token-noscope", ACC, ["adsconversions"]);
    emu.tokens.get("rd-token-noscope")!.scopes.delete("adsread");
    creds = { "acct-rd": "rd-token-noscope" };
    await expect(read()).rejects.toMatchObject({ failure: { class: "setup_required", status: 403 } });
  });

  it("maps the documented 429 to rate_limited with the reset from the RateLimit header", async () => {
    emu.reportQuota = 1;
    await read();
    await expect(read()).rejects.toMatchObject({ failure: { class: "rate_limited", status: 429, retryAfterSeconds: 60 } });
    router.inject({ host: HOST, kind: "status", status: 429, headers: { "retry-after": "42" } });
    await expect(read()).rejects.toMatchObject({ failure: { class: "rate_limited", retryAfterSeconds: 42 } });
    const h = new Headers({ ratelimit: '"ads-reporting";r=0;t=17,"other";r=5;t=50' });
    expect(rateLimitResetSeconds(h)).toBe(17);
  });

  it("maps 404 for an account the token cannot see to not_found", async () => {
    await expect(redditadsAdapter.read!(ctx, { operation: OP, accountId: "acct-rd", externalAccountId: "a2_other", cursor: {}, params: { since: "2026-12-17" } })).rejects.toMatchObject({ failure: { class: "not_found" } });
  });
});

describe("Reddit reporting adapter: metrics", () => {
  it("returns totals per campaign over the documented 24-month history, and null for unknown ids", async () => {
    seed("c1", "2025-06-05", 100_000_000, 1000, 10, 1);
    seed("c1", "2026-12-18", 500_000, 10, 1, 0);
    seed("c2", "2026-12-18", 2_000_000, 20, 2, 0);
    const { items } = await metrics(["c1", "c2", "c-missing"]);
    const v = (id: string, m: string) => items.find((i) => i.externalId === id && i.metric === m)?.value;
    expect(v("c1", "spend_minor")).toBe(10050);
    expect(v("c1", "impressions")).toBe(1010);
    expect(v("c1", "conversions")).toBe(1);
    expect(v("c2", "spend_minor")).toBe(200);
    expect(v("c-missing", "spend_minor")).toBeNull();
    expect(v("c-missing", "clicks")).toBeNull();
    expect(v("c1", "engagements")).toBeNull();
    const report = router.ledger.find((e) => e.path.endsWith("/reports"))!;
    expect(report.body.data.breakdowns).toEqual(["CAMPAIGN_ID"]);
    expect(report.body.data.starts_at).toBe("2024-12-19T10:00:00Z");
  });

  it("reports spend as null when the currency is unknown", async () => {
    emu.addAccount({ id: ACC, name: "Test account", currency: "???", timeZoneId: "America/Los_Angeles" });
    seed("c1", "2026-12-18", 3_000_000);
    const { items } = await metrics(["c1"]);
    expect(items.find((i) => i.metric === "spend_minor")?.value).toBeNull();
    expect(items.find((i) => i.metric === "impressions")?.value).toBe(100);
  });

  it("fails with missing_credential before any call", async () => {
    creds = {};
    await expect(metrics(["c1"])).rejects.toMatchObject({ failure: { class: "missing_credential" } });
    expect(router.ledger).toHaveLength(0);
  });
});

describe("Reddit reporting adapter: probe", () => {
  it("makes only GET reads", async () => {
    const p = await redditadsAdapter.probe!(ctx, { operation: OP, accountId: "acct-rd", externalAccountId: ACC });
    expect(p.ok).toBe(true);
    expect(router.ledger.length).toBeGreaterThan(0);
    expect(router.ledger.every((e) => e.method === "GET")).toBe(true);
    creds = {};
    expect(await redditadsAdapter.probe!(ctx, { operation: OP, accountId: "acct-rd", externalAccountId: ACC })).toEqual({ ok: false, detail: "missing_credential" });
  });
});
