/**
 * Contract tests: the real Bing Webmaster Tools adapter against the Bing emulator through the fetch router. The
 * router's ledger is the judge of what reached the provider.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../../packages/emulators/src/router";
import { createBingEmulator, type BingEmulator } from "../../../packages/emulators/src/bing";
import { bingAdapter, BING_OPERATIONS, HOSTS } from "@/providers/bing";
import { parseBingDate } from "@/providers/bing/adapter";
import type { DiscoveryItem, ProviderContext } from "@/providers/types";

const HOST = "bing.emulator.local";
const SITE = "https://www.example.com/";
const OP = "bing.querystats.read";

let now: Date;
let router: Router;
let bing: BingEmulator;
let creds: Record<string, string | null>;
let ctx: ProviderContext;

beforeEach(() => {
  now = new Date("2027-01-04T12:00:00Z");
  router = createRouter();
  bing = createBingEmulator({ now: () => now });
  router.register(HOST, bing.handle);
  bing.addSite("made-up-bing-key", SITE);
  creds = { "acct-bing": "made-up-bing-key" };
  ctx = { fetch: router.fetch, baseUrl: (k) => `https://${k}.emulator.local`, credential: async (id) => creds[id] ?? null, now: () => now };
  bing.seed({ site: SITE, kind: "query", key: "seo audit cost", date: "2026-12-27T08:00:00Z", clicks: 15, impressions: 100, avgClickPosition: 3, avgImpressionPosition: 3.4 });
  bing.seed({ site: SITE, kind: "query", key: "logo design", date: "2026-12-27T08:00:00Z", clicks: 5, impressions: 400, avgClickPosition: 3, avgImpressionPosition: 2.8 });
  bing.seed({ site: SITE, kind: "page", key: "https://www.example.com/seo-audit", date: "2026-12-27T08:00:00Z", clicks: 20, impressions: 500, avgClickPosition: 5, avgImpressionPosition: 6 });
});

const read = (cursor: Record<string, unknown> = {}, params: Record<string, unknown> = {}) => bingAdapter.read!(ctx, { operation: OP, accountId: "acct-bing", externalAccountId: SITE, cursor, params });

describe("Bing adapter: operation declarations", () => {
  it("tags the read with spend effect, action kinds, restriction sources and documented endpoint", () => {
    expect(BING_OPERATIONS).toHaveLength(1);
    for (const op of BING_OPERATIONS) {
      expect(op.spendEffect).toBe("none");
      expect(op.actionKinds).toEqual([]);
      expect(op.isRead).toBe(true);
      expect(op.readKind).toBe("discovery");
      expect(op.verification).toBe("none");
      expect(op.restriction.sources.length).toBeGreaterThan(0);
      expect(op.endpoint.docs).toMatch(/^https:\/\/learn\.microsoft\.com\//);
      expect(op.endpoint.url).toMatch(/^https:\/\/ssl\.bing\.com\/webmaster\/api\.svc\/json\/GetQueryStats/);
    }
    expect(HOSTS).toEqual({ bing: "https://ssl.bing.com" });
  });

  it("is read-only: execute is refused and reconcile knows nothing, with no calls", async () => {
    const r = await bingAdapter.execute(ctx, { operation: OP, accountId: "acct-bing", externalAccountId: SITE, actionKey: "k", payload: {} });
    expect(r).toEqual({ outcome: "failed", failure: { class: "policy_denial", message: "read-only" } });
    expect(await bingAdapter.reconcile(ctx, { operation: OP, accountId: "acct-bing", externalAccountId: SITE, actionKey: "k", externalId: null, contentHash: "h", publicUrl: null, payload: {} })).toEqual({ state: "unknown", evidence: {} });
    expect(router.ledger).toHaveLength(0);
  });
});

describe("Bing adapter: query and page statistics", () => {
  it("parses the documented WCF date form", () => {
    expect(parseBingDate("/Date(1316156400000-0700)/")).toBe(1316156400000);
    expect(parseBingDate("/Date(1316156400000)/")).toBe(1316156400000);
    expect(parseBingDate("2011-09-16")).toBeNull();
  });

  it("calls GetQueryStats and GetPageStats with siteUrl and apikey and maps Search Console metric names, null where Bing has none", async () => {
    const r = await read();
    expect(router.ledger.map((e) => [e.method, e.path, e.query.siteUrl, e.query.apikey])).toEqual([
      ["GET", "/webmaster/api.svc/json/GetQueryStats", SITE, "made-up-bing-key"],
      ["GET", "/webmaster/api.svc/json/GetPageStats", SITE, "made-up-bing-key"],
    ]);
    const items = r.items as DiscoveryItem[];
    expect(items).toHaveLength(3);
    const q = items.find((i) => i.text === "seo audit cost")!;
    expect(q.kind).toBe("query");
    expect(q.url).toBe(SITE);
    expect(q.observedAt).toBe("2026-12-27T08:00:00.000Z");
    expect(q.metrics).toEqual({ clicks: 15, impressions: 100, ctr: null, position: 3.4, prevClicks: null });
    expect(q.meta).toMatchObject({ query: "seo audit cost", page: null, country: null, avgClickPosition: 3, avgImpressionPosition: 3.4, source: "bing" });
    expect(q.meta!.expectedCtr).toBeCloseTo(20 / 500, 10); // both queries sit at rounded position 3
    const p = items.find((i) => i.kind === "page")!;
    expect(p.url).toBe("https://www.example.com/seo-audit");
    expect(p.meta).toMatchObject({ page: "https://www.example.com/seo-audit", query: null });
    expect(p.meta!.expectedCtr).toBeCloseTo(20 / 500, 10);
    expect(r.cursor).toEqual({ lastDate: "2026-12-27T08:00:00.000Z" });
    expect(r.usage.reads).toBe(2);
  });

  it("returns only rows newer than the cursor (weekly updates)", async () => {
    const first = await read();
    const again = await read(first.cursor);
    expect(again.items).toHaveLength(0);
    expect(again.cursor).toEqual(first.cursor);
    bing.seed({ site: SITE, kind: "query", key: "seo audit cost", date: "2027-01-03T08:00:00Z", clicks: 9, impressions: 90, avgClickPosition: 4, avgImpressionPosition: 4 });
    const next = await read(first.cursor);
    expect((next.items as DiscoveryItem[]).map((i) => [i.text, i.metrics!.clicks])).toEqual([["seo audit cost", 9]]);
    expect(next.cursor).toEqual({ lastDate: "2027-01-03T08:00:00.000Z" });
    expect((next.items[0] as DiscoveryItem).externalId).not.toBe((first.items as DiscoveryItem[]).find((i) => i.text === "seo audit cost")!.externalId);
  });
});

describe("Bing adapter: failures", () => {
  it("a missing API key fails with no call", async () => {
    creds["acct-bing"] = null;
    await expect(read()).rejects.toMatchObject({ failure: { class: "missing_credential" } });
    expect(router.ledger).toHaveLength(0);
  });

  it("maps Bing's 400 ErrorCodes: InvalidApiKey, ThrottleUser, NotAuthorized", async () => {
    creds["acct-bing"] = "unknown-key";
    await expect(read()).rejects.toMatchObject({ failure: { class: "auth_expired" } });
    creds["acct-bing"] = "made-up-bing-key";
    bing.throttled = true;
    await expect(read()).rejects.toMatchObject({ failure: { class: "rate_limited" } });
    bing.throttled = false;
    await expect(bingAdapter.read!(ctx, { operation: OP, accountId: "acct-bing", externalAccountId: "https://other.example/", cursor: {}, params: {} })).rejects.toMatchObject({ failure: { class: "setup_required" } });
  });

  it("an HTTP 429 with Retry-After and a 5xx keep their classes", async () => {
    router.inject({ host: HOST, kind: "status", status: 429, headers: { "retry-after": "60" }, body: {} });
    await expect(read()).rejects.toMatchObject({ failure: { class: "rate_limited", retryAfterSeconds: 60 } });
    router.inject({ host: HOST, kind: "status", status: 503, body: {} });
    await expect(read()).rejects.toMatchObject({ failure: { class: "transient" } });
  });

  it("never puts the API key in a failure message", async () => {
    creds["acct-bing"] = "unknown-key-abcdef";
    const err = await read().catch((e) => e);
    expect(JSON.stringify(err.failure)).not.toContain("unknown-key-abcdef");
  });
});

describe("Bing adapter: probe", () => {
  it("is read-only (GetUserSites) and needs the site to be verified", async () => {
    const r = await bingAdapter.probe!(ctx, { operation: OP, accountId: "acct-bing", externalAccountId: SITE });
    expect(r.ok).toBe(true);
    expect(router.ledger.map((e) => [e.method, e.path])).toEqual([["GET", "/webmaster/api.svc/json/GetUserSites"]]);
    bing.addSite("made-up-bing-key", "https://unverified.example/", false);
    expect((await bingAdapter.probe!(ctx, { operation: OP, accountId: "acct-bing", externalAccountId: "https://unverified.example/" })).ok).toBe(false);
    creds["acct-bing"] = "unknown-key";
    const bad = await bingAdapter.probe!(ctx, { operation: OP, accountId: "acct-bing", externalAccountId: SITE });
    expect(bad).toMatchObject({ ok: false });
    expect(bad.detail).toMatch(/^auth_expired/);
    expect(router.ledger.every((e) => e.method === "GET")).toBe(true);
  });
});
