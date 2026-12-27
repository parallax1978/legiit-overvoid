/**
 * Contract tests: the real Search Console adapter against the Search Console emulator through the fetch router. The
 * router's ledger is the judge of what reached the provider.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../../packages/emulators/src/router";
import { createGscEmulator, type GscEmulator } from "../../../packages/emulators/src/gsc";
import { gscAdapter, GSC_OPERATIONS, HOSTS } from "@/providers/gsc";
import type { DiscoveryItem, ProviderContext } from "@/providers/types";

const HOST = "gsc.emulator.local";
const SITE = "sc-domain:example.com";
const OP = "gsc.searchanalytics.query";

let now: Date;
let router: Router;
let gsc: GscEmulator;
let creds: Record<string, string | null>;
let ctx: ProviderContext;

beforeEach(() => {
  now = new Date("2027-01-04T12:00:00Z"); // 04:00 on 2027-01-04 in Pacific Time
  router = createRouter();
  gsc = createGscEmulator({ now: () => now });
  router.register(HOST, gsc.handle);
  gsc.grant("gsc-token", SITE);
  creds = { "acct-gsc": "gsc-token" };
  ctx = { fetch: router.fetch, baseUrl: (k) => `https://${k}.emulator.local`, credential: async (id) => creds[id] ?? null, now: () => now };
});

const read = (params: Record<string, unknown> = { periodDays: 7 }, cursor: Record<string, unknown> = {}) => gscAdapter.read!(ctx, { operation: OP, accountId: "acct-gsc", externalAccountId: SITE, cursor, params });
const day = (d: string, page: string, query: string, country: string, clicks: number, impressions: number, position: number) => gsc.seed({ site: SITE, date: d, page, query, country, clicks, impressions, position });

describe("Search Console adapter: operation declarations", () => {
  it("tags the read with spend effect, action kinds, restriction sources and documented endpoint", () => {
    expect(GSC_OPERATIONS).toHaveLength(1);
    for (const op of GSC_OPERATIONS) {
      expect(op.spendEffect).toBe("none");
      expect(op.actionKinds).toEqual([]);
      expect(op.isRead).toBe(true);
      expect(op.readKind).toBe("discovery");
      expect(op.channel).toBe("analytics");
      expect(op.verification).toBe("none");
      expect(op.restriction.sources.length).toBeGreaterThan(0);
      expect(op.restriction.sources.every((s) => s.readAt === "2026-12-19")).toBe(true);
      expect(op.endpoint.docs).toMatch(/^https:\/\/developers\.google\.com\/webmaster-tools\//);
      expect(op.endpoint.url).toBe("https://www.googleapis.com/webmasters/v3/sites/{siteUrl}/searchAnalytics/query");
      expect(op.limits?.source.url).toMatch(/^https:\/\/developers\.google\.com\//);
    }
    expect(HOSTS).toEqual({ gsc: "https://www.googleapis.com" });
  });

  it("is read-only: execute is refused and reconcile knows nothing, with no calls", async () => {
    const r = await gscAdapter.execute(ctx, { operation: OP, accountId: "acct-gsc", externalAccountId: SITE, actionKey: "k", payload: {} });
    expect(r).toEqual({ outcome: "failed", failure: { class: "policy_denial", message: "read-only" } });
    const c = await gscAdapter.reconcile(ctx, { operation: OP, accountId: "acct-gsc", externalAccountId: SITE, actionKey: "k", externalId: null, contentHash: "h", publicUrl: null, payload: {} });
    expect(c).toEqual({ state: "unknown", evidence: {} });
    expect(router.ledger).toHaveLength(0);
  });
});

describe("Search Console adapter: search analytics read", () => {
  beforeEach(() => {
    gsc.finalThrough = "2027-01-01";
    // Recent period (2026-12-26 .. 2027-01-01)
    day("2026-12-28", "https://example.com/seo-audit", "seo audit cost", "usa", 6, 120, 3);
    day("2027-01-01", "https://example.com/seo-audit", "seo audit cost", "usa", 4, 80, 3);
    day("2026-12-30", "https://example.com/logo", "logo design", "gbr", 5, 50, 3.2);
    day("2026-12-30", "https://example.com/blog/x", "hire writer", "can", 1, 400, 9);
    // Previous period (2026-12-19 .. 2026-12-25)
    day("2026-12-20", "https://example.com/seo-audit", "seo audit cost", "usa", 40, 300, 2);
    // Not final yet: excluded by dataState "final"
    day("2027-01-02", "https://example.com/seo-audit", "seo audit cost", "usa", 99, 999, 1);
  });

  it("refuses to run without a recorded period, before any call", async () => {
    await expect(read({})).rejects.toMatchObject({ failure: { class: "setup_required", message: "no recorded period" } });
    await expect(read({ periodDays: 0 })).rejects.toMatchObject({ failure: { class: "setup_required" } });
    expect(router.ledger).toHaveLength(0);
  });

  it("finds the latest final day, reads the recent and previous periods and maps one item per page, query and country", async () => {
    const r = await read();
    // 1 availability query + (1 page + 1 empty page) for each period
    expect(router.ledger.map((e) => e.method)).toEqual(["POST", "POST", "POST", "POST", "POST"]);
    expect(router.ledger.every((e) => e.path === "/webmasters/v3/sites/sc-domain%3Aexample.com/searchAnalytics/query")).toBe(true);
    const [avail, rec0, rec1, prev0, prev1] = router.ledger.map((e) => e.body);
    expect(avail).toEqual({ startDate: "2026-12-25", endDate: "2027-01-04", dimensions: ["date"], type: "web", dataState: "final", rowLimit: 25000, startRow: 0 });
    expect(rec0).toEqual({ startDate: "2026-12-26", endDate: "2027-01-01", dimensions: ["page", "query", "country"], type: "web", dataState: "final", aggregationType: "auto", rowLimit: 25000, startRow: 0 });
    expect(rec1.startRow).toBe(25000);
    expect(prev0).toMatchObject({ startDate: "2026-12-19", endDate: "2026-12-25", startRow: 0 });
    expect(prev1.startRow).toBe(25000);

    expect(r.cursor).toEqual({ lastEndDate: "2027-01-01" });
    expect(r.usage.reads).toBe(5);
    const items = r.items as DiscoveryItem[];
    expect(items).toHaveLength(3);
    const audit = items.find((i) => i.text === "seo audit cost")!;
    expect(audit.kind).toBe("query");
    expect(audit.url).toBe("https://example.com/seo-audit");
    expect(audit.externalId).toMatch(/^gsc:2027-01-01:[0-9a-f]{40}$/);
    expect(audit.metrics).toEqual({ clicks: 10, impressions: 200, ctr: 0.05, position: 3, prevClicks: 40 });
    expect(audit.meta).toMatchObject({ query: "seo audit cost", country: "usa", page: "https://example.com/seo-audit", period: { start: "2026-12-26", end: "2027-01-01" }, previousPeriod: { start: "2026-12-19", end: "2026-12-25" } });
    // Property's own CTR at rounded position 3 across the batch: (10 + 5) / (200 + 50)
    expect(audit.meta!.expectedCtr).toBeCloseTo(0.06, 10);
    const logo = items.find((i) => i.text === "logo design")!;
    expect(logo.metrics!.prevClicks).toBe(0); // not among the previous period's rows
    expect(logo.meta!.expectedCtr).toBeCloseTo(0.06, 10);
    expect(logo.meta!.country).toBe("gbr");
    const writer = items.find((i) => i.text === "hire writer")!;
    expect(writer.meta!.expectedCtr).toBeCloseTo(1 / 400, 10);
    // Rows come sorted by clicks, descending
    expect(items.map((i) => i.text)).toEqual(["seo audit cost", "logo design", "hire writer"]);
  });

  it("keeps the searches Legiit is shown for past the first page, once each, and reads once more to get them (D-109)", async () => {
    day("2026-12-30", "https://example.com/a", "buy guest posts", "usa", 0, 300, 24);
    day("2026-12-30", "https://example.com/b", "buy guest posts", "gbr", 1, 100, 14);
    day("2026-12-30", "https://example.com/a", "guestposts", "usa", 0, 900, 30); // one word: a name, not a request
    const before = await read();
    expect((before.items as DiscoveryItem[]).some((i) => i.kind === "search_demand")).toBe(false);
    const r = await read({ periodDays: 7, searchDemand: true, maxItems: 1 }, before.cursor);
    const demand = (r.items as DiscoveryItem[]).filter((i) => i.kind === "search_demand");
    const guest = demand.filter((i) => i.text === "buy guest posts");
    expect(guest).toHaveLength(1);
    expect(guest[0]!.metrics).toEqual({ clicks: 1, impressions: 400, position: 14 });
    expect(guest[0]!.url).toBe("https://example.com/b");
    expect(demand.some((i) => i.text === "guestposts" || i.text === "seo audit cost")).toBe(false);
    router.ledger.length = 0;
    expect((await read({ periodDays: 7, searchDemand: true }, r.cursor)).items).toHaveLength(0);
    expect(router.ledger).toHaveLength(1);
  });

  it("does not query the same period again; a newly final day starts a new reading", async () => {
    const first = await read();
    router.ledger.length = 0;
    const again = await read({ periodDays: 7 }, first.cursor);
    expect(again.items).toHaveLength(0);
    expect(router.ledger).toHaveLength(1); // the availability check only
    expect(again.cursor).toEqual(first.cursor);

    gsc.finalThrough = "2027-01-02";
    const next = await read({ periodDays: 7 }, first.cursor);
    expect(next.cursor).toEqual({ lastEndDate: "2027-01-02" });
    const audit = (next.items as DiscoveryItem[]).find((i) => i.text === "seo audit cost")!;
    expect(audit.metrics!.clicks).toBe(109);
    expect(audit.externalId.startsWith("gsc:2027-01-02:")).toBe(true);
  });

  it("returns nothing when no final data exists in the lookback", async () => {
    gsc.rows.length = 0;
    const r = await read();
    expect(r.items).toHaveLength(0);
    expect(r.cursor).toEqual({});
    expect(router.ledger).toHaveLength(1);
  });

  it("pages with startRow in batches of 25,000 until an empty page", async () => {
    gsc.rows.length = 0;
    for (let i = 0; i < 25_001; i++) day("2027-01-01", `https://example.com/p/${i}`, `q ${i}`, "usa", 1, 2, 4);
    const r = await read();
    expect(r.items).toHaveLength(25_001);
    const starts = router.ledger.slice(1).map((e) => [e.body.startDate, e.body.startRow]);
    expect(starts).toEqual([["2026-12-26", 0], ["2026-12-26", 25000], ["2026-12-26", 50000], ["2026-12-19", 0]]);
    expect(new Set((r.items as DiscoveryItem[]).map((i) => i.externalId)).size).toBe(25_001);
  }, 30_000);

  it("honours maxItems after computing the batch's expected CTR", async () => {
    const r = await read({ periodDays: 7, maxItems: 1 });
    expect(r.items).toHaveLength(1);
    expect((r.items[0] as DiscoveryItem).meta!.expectedCtr).toBeCloseTo(0.06, 10);
  });
});

describe("Search Console adapter: failures", () => {
  it("a missing credential fails with no call", async () => {
    creds["acct-gsc"] = null;
    await expect(read()).rejects.toMatchObject({ failure: { class: "missing_credential" } });
    expect(router.ledger).toHaveLength(0);
  });

  it("401 is auth_expired; a property the user cannot see is setup_required", async () => {
    creds["acct-gsc"] = "revoked";
    await expect(read()).rejects.toMatchObject({ failure: { class: "auth_expired" } });
    creds["acct-gsc"] = "gsc-token";
    await expect(gscAdapter.read!(ctx, { operation: OP, accountId: "acct-gsc", externalAccountId: "sc-domain:other.com", cursor: {}, params: { periodDays: 7 } })).rejects.toMatchObject({ failure: { class: "setup_required" } });
  });

  it("429 with Retry-After is rate_limited with the provider's reset; the quota error waits the documented 15 minutes", async () => {
    router.inject({ host: HOST, kind: "status", status: 429, headers: { "retry-after": "30" }, body: { error: { code: 429, message: "Too many requests", errors: [{ domain: "global", reason: "rateLimitExceeded", message: "Too many requests" }] } } });
    await expect(read()).rejects.toMatchObject({ failure: { class: "rate_limited", retryAfterSeconds: 30 } });
    gsc.perSiteQpm = 0;
    await expect(read()).rejects.toMatchObject({ failure: { class: "rate_limited", retryAfterSeconds: 900 } });
  });

  it("a 5xx is transient", async () => {
    router.inject({ host: HOST, kind: "status", status: 503, body: { error: { code: 503, message: "Backend Error", errors: [{ domain: "global", reason: "backendError", message: "Backend Error" }] } } });
    await expect(read()).rejects.toMatchObject({ failure: { class: "transient" } });
  });
});

describe("Search Console adapter: probe", () => {
  it("is read-only (sites.get) and refuses an unverified user", async () => {
    const r = await gscAdapter.probe!(ctx, { operation: OP, accountId: "acct-gsc", externalAccountId: SITE });
    expect(r.ok).toBe(true);
    expect(router.ledger.every((e) => e.method === "GET")).toBe(true);
    expect(router.ledger[0]!.path).toBe("/webmasters/v3/sites/sc-domain%3Aexample.com");
    gsc.grant("gsc-token", "https://www.example.com/", "siteUnverifiedUser");
    const u = await gscAdapter.probe!(ctx, { operation: OP, accountId: "acct-gsc", externalAccountId: "https://www.example.com/" });
    expect(u.ok).toBe(false);
    expect(router.ledger[1]!.path).toBe("/webmasters/v3/sites/https%3A%2F%2Fwww.example.com%2F");
  });
});
