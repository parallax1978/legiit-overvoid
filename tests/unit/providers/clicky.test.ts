/**
 * Contract tests: the real Clicky adapter against the Clicky emulator through the fetch router. The router's ledger
 * is the judge of what reached the provider.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../../packages/emulators/src/router";
import { createClickyEmulator, type ClickyEmulator } from "../../../packages/emulators/src/clicky";
import { clickyAdapter, CLICKY_OPERATIONS, HOSTS } from "@/providers/clicky";
import { classifyVisit } from "@/engine/pipeline/visits";
import type { DiscoveryItem, ProviderContext } from "@/providers/types";

const HOST = "clicky.emulator.local";
const SITE_ID = "100200";
const OP = "clicky.visitors.read";
const sec = (iso: string) => Math.floor(Date.parse(iso) / 1000);

let now: Date;
let router: Router;
let clicky: ClickyEmulator;
let creds: Record<string, string | null>;
let ctx: ProviderContext;

beforeEach(() => {
  now = new Date("2027-01-04T12:00:00Z");
  router = createRouter();
  clicky = createClickyEmulator({ now: () => now });
  router.register(HOST, clicky.handle);
  clicky.addSite(SITE_ID, "made-up-sitekey");
  creds = { "acct-clicky": "made-up-sitekey" };
  ctx = { fetch: router.fetch, baseUrl: (k) => `https://${k}.emulator.local`, credential: async (id) => creds[id] ?? null, now: () => now };
  clicky.seed({ siteId: SITE_ID, sessionId: "s1", time: sec("2027-01-04T10:00:00Z"), landingPage: "https://legiit.com/categories/seo?ov_c=wo-9", timeTotal: 45, actions: 3 });
  clicky.seed({ siteId: SITE_ID, sessionId: "s2", time: sec("2027-01-04T11:00:00Z"), landingPage: "https://legiitleads.com/", timeTotal: 5, actions: 1 });
  clicky.seed({ siteId: SITE_ID, sessionId: "s0", time: sec("2027-01-03T23:00:00Z"), landingPage: "/relative-only", timeTotal: 20, actions: 2 });
});

const read = (cursor: Record<string, unknown> = {}) => clickyAdapter.read!(ctx, { operation: OP, accountId: "acct-clicky", externalAccountId: SITE_ID, cursor, params: {} });

describe("Clicky adapter: operation declarations", () => {
  it("tags the read with spend effect, action kinds, restriction sources and documented endpoint", () => {
    expect(CLICKY_OPERATIONS).toHaveLength(1);
    for (const op of CLICKY_OPERATIONS) {
      expect(op.spendEffect).toBe("none");
      expect(op.actionKinds).toEqual([]);
      expect(op.isRead).toBe(true);
      expect(op.readKind).toBe("visits");
      expect(op.channel).toBe("analytics");
      expect(op.verification).toBe("none");
      expect(op.restriction.sources).toEqual([{ url: "https://clicky.com/help/api", readAt: "2026-12-19" }]);
      expect(op.endpoint).toEqual({ method: "POST", url: "https://api.clicky.com/api/stats/4", docs: "https://clicky.com/help/api" });
    }
    expect(HOSTS).toEqual({ clicky: "https://api.clicky.com" });
  });

  it("is read-only: execute is refused and reconcile knows nothing, with no calls", async () => {
    const r = await clickyAdapter.execute(ctx, { operation: OP, accountId: "acct-clicky", externalAccountId: SITE_ID, actionKey: "k", payload: {} });
    expect(r).toEqual({ outcome: "failed", failure: { class: "policy_denial", message: "read-only" } });
    expect(await clickyAdapter.reconcile(ctx, { operation: OP, accountId: "acct-clicky", externalAccountId: SITE_ID, actionKey: "k", externalId: null, contentHash: "h", publicUrl: null, payload: {} })).toEqual({ state: "unknown", evidence: {} });
    expect(router.ledger).toHaveLength(0);
  });
});

describe("Clicky adapter: visitors read", () => {
  it("asks only for the fields the ledger uses and maps one item per session", async () => {
    const r = await read();
    expect(router.ledger).toHaveLength(2); // one page, then an empty page
    const req = router.ledger[0]!;
    expect([req.method, req.path]).toEqual(["POST", "/api/stats/4"]);
    expect(req.body).toEqual({ site_id: SITE_ID, sitekey: "made-up-sitekey", type: "visitors-list", output: "json", "visitor-details": "time,session_id,landing_page,time_total,actions", date: "today", limit: "1000", page: "1" });
    expect(req.query).toEqual({}); // the sitekey never goes in the URL
    const items = r.items as DiscoveryItem[];
    expect(items.map((i) => i.externalId)).toEqual([`clicky:${SITE_ID}:s2`, `clicky:${SITE_ID}:s1`]);
    const s1 = items[1]!;
    expect(s1).toMatchObject({ kind: "session", url: "https://legiit.com/categories/seo?ov_c=wo-9", observedAt: "2027-01-04T10:00:00.000Z" });
    expect(s1.meta).toEqual({ eventId: `clicky:${SITE_ID}:s1`, landingUrl: "https://legiit.com/categories/seo?ov_c=wo-9", engagementSeconds: 45, pageViews: 3, consent: "unknown", source: "clicky" });
    expect("analyticsFlag" in s1.meta!).toBe(false);
    expect(r.cursor).toEqual({ lastTime: sec("2027-01-04T11:00:00Z") });
    // "today" in a site time zone Clicky does not report proves no interval.
    expect(r.covered).toBeUndefined();
  });

  it("from the cursor reads every day since the last session and stops at sessions already read", async () => {
    const first = await read();
    clicky.seed({ siteId: SITE_ID, sessionId: "s3", time: sec("2027-01-04T11:30:00Z"), landingPage: "https://legiit.com/", timeTotal: 12, actions: 1 });
    router.ledger.length = 0;
    const next = await read(first.cursor);
    expect(router.ledger).toHaveLength(1);
    expect(router.ledger[0]!.body.date).toBe("last-2-days");
    // s2 sits exactly on the cursor time and comes back again; the visit ledger dedupes on eventId.
    expect((next.items as DiscoveryItem[]).map((i) => i.externalId)).toEqual([`clicky:${SITE_ID}:s3`, `clicky:${SITE_ID}:s2`]);
    expect(next.cursor).toEqual({ lastTime: sec("2027-01-04T11:30:00Z") });
    // Every session since the last one already read was listed: that interval, up to the read, is covered.
    expect(next.covered).toEqual({ from: "2027-01-04T11:00:00.000Z", to: "2027-01-04T12:00:00.000Z" });
  });

  it("caps the relative range at the documented 31 days", async () => {
    const r = await read({ lastTime: sec("2026-10-01T00:00:00Z") });
    expect(router.ledger[0]!.body.date).toBe("last-31-days");
    // Coverage reaches no further back than the range surely does (30 whole days before now in any zone).
    expect(r.covered).toEqual({ from: "2026-12-05T12:00:00.000Z", to: "2027-01-04T12:00:00.000Z" });
  });

  it("a landing page that is not an absolute URL stays unknown", async () => {
    const r = await read({ lastTime: sec("2027-01-03T00:00:00Z") });
    const s0 = (r.items as DiscoveryItem[]).find((i) => i.externalId.endsWith(":s0"))!;
    expect(s0.url).toBe("");
    expect("landingUrl" in s0.meta!).toBe(false);
  });

  it("pages in batches of 1,000 until an empty page", async () => {
    for (let i = 0; i < 1_500; i++) clicky.seed({ siteId: SITE_ID, sessionId: `p${i}`, time: sec("2027-01-04T00:00:00Z") + i, landingPage: "https://legiit.com/", timeTotal: 1, actions: 1 });
    const r = await read();
    expect(router.ledger.map((e) => e.body.page)).toEqual(["1", "2", "3"]);
    expect(r.items).toHaveLength(1_502);
  });

  it("items classify in the visit ledger from engagement seconds and actions", async () => {
    const r = await read();
    const def = { engagedSecondsOver: 10, minPageViews: 2, keyEventCounts: true, requireIntendedGroup: true };
    const [s2, s1] = r.items as DiscoveryItem[];
    expect(classifyVisit(s1!, def, "legiit_com")).toMatchObject({ measurable: true, qualified: true, destinationGroup: "legiit_com", campaignId: "wo-9", visitorStatus: "unknown", eventId: `clicky:${SITE_ID}:s1` });
    expect(classifyVisit(s2!, def, null)).toMatchObject({ measurable: true, qualified: false, destinationGroup: "legiit_leads" });
  });
});

describe("Clicky adapter: failures", () => {
  it("a missing sitekey fails with no call", async () => {
    creds["acct-clicky"] = null;
    await expect(read()).rejects.toMatchObject({ failure: { class: "missing_credential" } });
    expect(router.ledger).toHaveLength(0);
  });

  it("a refused sitekey is auth_expired; HTTP 429 and 5xx keep their classes", async () => {
    creds["acct-clicky"] = "wrong-sitekey";
    await expect(read()).rejects.toMatchObject({ failure: { class: "auth_expired" } });
    creds["acct-clicky"] = "made-up-sitekey";
    router.inject({ host: HOST, kind: "status", status: 429, headers: { "retry-after": "60" } });
    await expect(read()).rejects.toMatchObject({ failure: { class: "rate_limited", retryAfterSeconds: 60 } });
    router.inject({ host: HOST, kind: "status", status: 502 });
    await expect(read()).rejects.toMatchObject({ failure: { class: "transient" } });
  });

  it("never puts the sitekey in a failure message", async () => {
    creds["acct-clicky"] = "wrong-sitekey-abcdef";
    const err = await read().catch((e) => e);
    expect(JSON.stringify(err.failure)).not.toContain("wrong-sitekey-abcdef");
  });
});

describe("Clicky adapter: probe", () => {
  it("is a one-row read", async () => {
    const r = await clickyAdapter.probe!(ctx, { operation: OP, accountId: "acct-clicky", externalAccountId: SITE_ID });
    expect(r.ok).toBe(true);
    expect(router.ledger).toHaveLength(1);
    expect(router.ledger[0]!.body).toMatchObject({ type: "visitors-list", limit: "1", date: "today" });
    creds["acct-clicky"] = "wrong-sitekey";
    const bad = await clickyAdapter.probe!(ctx, { operation: OP, accountId: "acct-clicky", externalAccountId: SITE_ID });
    expect(bad.ok).toBe(false);
    expect(bad.detail).toMatch(/^auth_expired/);
  });
});
