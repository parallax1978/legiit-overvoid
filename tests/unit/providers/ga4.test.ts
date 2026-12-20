/**
 * Contract tests: the real GA4 Data API adapter against the GA4 emulator through the fetch router. The router's
 * ledger is the judge of what reached the provider.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../../packages/emulators/src/router";
import { createGa4Emulator, type Ga4Emulator } from "../../../packages/emulators/src/ga4";
import { ga4Adapter, GA4_OPERATIONS, HOSTS } from "@/providers/ga4";
import { classifyVisit } from "@/engine/pipeline/visits";
import type { DiscoveryItem, ProviderContext } from "@/providers/types";

const HOST = "ga4.emulator.local";
const PROPERTY = "123456";
const OP = "ga4.sessions.read";

let now: Date;
let router: Router;
let ga4: Ga4Emulator;
let creds: Record<string, string | null>;
let ctx: ProviderContext;

beforeEach(() => {
  now = new Date("2027-01-04T12:00:00Z"); // 07:00 on 2027-01-04 in the property's time zone (America/New_York)
  router = createRouter();
  ga4 = createGa4Emulator({ now: () => now });
  router.register(HOST, ga4.handle);
  ga4.grant("ga-token", PROPERTY);
  creds = { "acct-ga4": "ga-token" };
  ctx = { fetch: router.fetch, baseUrl: (k) => `https://${k}.emulator.local`, credential: async (id) => creds[id] ?? null, now: () => now };
});

const read = (cursor: Record<string, unknown> = {}, params: Record<string, unknown> = {}) => ga4Adapter.read!(ctx, { operation: OP, accountId: "acct-ga4", externalAccountId: PROPERTY, cursor, params });
const seed = (date: string, hostName: string, landingPagePlusQueryString: string, newVsReturning: string, sessions: number, engagedSessions: number) => ga4.seed({ property: PROPERTY, date, hostName, landingPagePlusQueryString, newVsReturning, sessions, engagedSessions });

describe("GA4 adapter: operation declarations", () => {
  it("tags the read with spend effect, action kinds, restriction sources and documented endpoint", () => {
    expect(GA4_OPERATIONS).toHaveLength(1);
    for (const op of GA4_OPERATIONS) {
      expect(op.spendEffect).toBe("none");
      expect(op.actionKinds).toEqual([]);
      expect(op.isRead).toBe(true);
      expect(op.readKind).toBe("visits");
      expect(op.channel).toBe("analytics");
      expect(op.verification).toBe("none");
      expect(op.restriction.sources.length).toBeGreaterThan(0);
      expect(op.endpoint.docs).toMatch(/^https:\/\/developers\.google\.com\/analytics\//);
      expect(op.endpoint.url).toBe("https://analyticsdata.googleapis.com/v1beta/properties/{propertyId}:runReport");
      expect(op.metricsDelayHours?.source.url).toMatch(/^https:\/\/support\.google\.com\/analytics\//);
    }
    expect(HOSTS).toEqual({ ga4: "https://analyticsdata.googleapis.com" });
  });

  it("is read-only: execute is refused and reconcile knows nothing, with no calls", async () => {
    const r = await ga4Adapter.execute(ctx, { operation: OP, accountId: "acct-ga4", externalAccountId: PROPERTY, actionKey: "k", payload: {} });
    expect(r).toEqual({ outcome: "failed", failure: { class: "policy_denial", message: "read-only" } });
    expect(await ga4Adapter.reconcile(ctx, { operation: OP, accountId: "acct-ga4", externalAccountId: PROPERTY, actionKey: "k", externalId: null, contentHash: "h", publicUrl: null, payload: {} })).toEqual({ state: "unknown", evidence: {} });
    expect(router.ledger).toHaveLength(0);
  });
});

describe("GA4 adapter: sessions read", () => {
  beforeEach(() => {
    seed("2027-01-02", "legiit.com", "/categories/seo?ov_c=wo-1", "new", 3, 2);
    seed("2027-01-02", "legiit.com", "/", "returning", 1, 0);
    seed("2027-01-03", "legiitleads.com", "/pricing", "(not set)", 2, 1);
    seed("2027-01-03", "(not set)", "(not set)", "new", 1, 1);
    seed("2026-12-20", "legiit.com", "/old", "new", 5, 5); // before the first reading's window
  });

  it("requests the documented dimensions and metrics over the late-data window and expands rows into sessions", async () => {
    const r = await read();
    expect(router.ledger).toHaveLength(1);
    const req = router.ledger[0]!;
    expect(req.method).toBe("POST");
    expect(req.path).toBe(`/v1beta/properties/${PROPERTY}:runReport`);
    expect(req.body).toEqual({
      dateRanges: [{ startDate: "7daysAgo", endDate: "today" }],
      dimensions: [{ name: "date" }, { name: "hostName" }, { name: "landingPagePlusQueryString" }, { name: "newVsReturning" }],
      metrics: [{ name: "sessions" }, { name: "engagedSessions" }],
      limit: "250000",
      offset: "0",
      keepEmptyRows: false,
    });

    const items = r.items as DiscoveryItem[];
    expect(items).toHaveLength(7);
    for (const item of items) {
      expect(item.kind).toBe("session");
      expect(item.externalId).toBe(item.meta!.eventId);
      expect(item.externalId).toMatch(new RegExp(`^ga4:${PROPERTY}:\\d{4}-\\d{2}-\\d{2}:[0-9a-f]{64}:\\d+$`));
      expect(item.meta).toMatchObject({ consent: "unknown", source: "ga4" });
    }
    const seo = items.filter((i) => i.url === "https://legiit.com/categories/seo?ov_c=wo-1");
    expect(seo).toHaveLength(3);
    expect(seo.map((i) => i.meta!.engagedBySource)).toEqual([true, true, false]);
    expect(seo.map((i) => i.externalId.split(":").at(-1))).toEqual(["0", "1", "2"]);
    expect(seo[0]!.observedAt).toBe("2027-01-02T00:00:00.000Z");
    expect(seo[0]!.meta).toMatchObject({ landingUrl: "https://legiit.com/categories/seo?ov_c=wo-1", analyticsFlag: "new" });

    const home = items.find((i) => i.url === "https://legiit.com/")!;
    expect(home.meta).toMatchObject({ analyticsFlag: "returning", engagedBySource: false });
    const leads = items.filter((i) => i.url === "https://legiitleads.com/pricing");
    expect(leads).toHaveLength(2);
    expect(leads.every((i) => !("analyticsFlag" in i.meta!))).toBe(true); // "(not set)" is omitted
    const unknownLanding = items.find((i) => i.url === "")!;
    expect("landingUrl" in unknownLanding.meta!).toBe(false);

    // Days older than the 7-day late-data window are complete: today (2027-01-04) - 8 days.
    expect(r.cursor).toEqual({ lastCompleteDate: "2026-12-27" });
    expect(r.usage.reads).toBe(1);
    // What the read covered completely: "7daysAgo" through today, as reporting days in the property's time zone.
    expect(r.covered).toEqual({ days: ["2026-12-28", "2027-01-04"], calendar: "America/New_York" });
  });

  it("re-reading a day adds only the sessions that arrived since (deterministic ids)", async () => {
    const first = await read();
    const before = new Set((first.items as DiscoveryItem[]).map((i) => i.externalId));
    ga4.rows[0]!.sessions = 5; // late sessions for the same landing page, date and visitor type
    ga4.rows[0]!.engagedSessions = 3;
    const second = await read(first.cursor);
    expect(router.ledger[1]!.body.dateRanges).toEqual([{ startDate: "2026-12-28", endDate: "today" }]);
    const added = (second.items as DiscoveryItem[]).filter((i) => !before.has(i.externalId));
    expect(added.map((i) => i.externalId.split(":").at(-1))).toEqual(["3", "4"]);
    expect(added.map((i) => i.meta!.engagedBySource)).toEqual([false, false]);
    expect(second.items).toHaveLength(9);
  });

  it("never moves the complete-date cursor backwards, and a backfill start date is honoured", async () => {
    const r = await read({ lastCompleteDate: "2027-01-01" });
    expect(router.ledger[0]!.body.dateRanges[0].startDate).toBe("2027-01-02");
    expect(r.cursor).toEqual({ lastCompleteDate: "2027-01-01" });
    expect(r.covered).toEqual({ days: ["2027-01-02", "2027-01-04"], calendar: "America/New_York" });
    const b = await read({}, { startDate: "2026-12-15" });
    expect(router.ledger[1]!.body.dateRanges[0].startDate).toBe("2026-12-15");
    expect((b.items as DiscoveryItem[]).filter((i) => i.url === "https://legiit.com/old")).toHaveLength(5);
  });

  it("pages with offset when the API returns fewer rows than asked for", async () => {
    ga4.maxRowsPerResponse = 2;
    const r = await read();
    expect(router.ledger.map((e) => e.body.offset)).toEqual(["0", "2"]);
    expect(r.items).toHaveLength(7);
    expect(r.usage.reads).toBe(2);
  });

  it("items classify in the visit ledger: engaged by GA4's definition, destination group and campaign", () => {
    return read().then((r) => {
      const def = { engagedSecondsOver: 10, minPageViews: 2, keyEventCounts: true, requireIntendedGroup: true };
      const items = r.items as DiscoveryItem[];
      const engaged = classifyVisit(items.find((i) => i.url.includes("ov_c=wo-1") && i.meta!.engagedBySource === true)!, def, "legiit_com");
      expect(engaged).toMatchObject({ measurable: true, qualified: true, destinationGroup: "legiit_com", campaignId: "wo-1", visitorStatus: "unknown" });
      const notEngaged = classifyVisit(items.find((i) => i.url.includes("ov_c=wo-1") && i.meta!.engagedBySource === false)!, def, "legiit_com");
      expect(notEngaged).toMatchObject({ measurable: true, qualified: false });
      const leads = classifyVisit(items.find((i) => i.url === "https://legiitleads.com/pricing")!, def, null);
      expect(leads.destinationGroup).toBe("legiit_leads");
      const noLanding = classifyVisit(items.find((i) => i.url === "")!, def, null);
      expect(noLanding.measurable).toBe(false);
    });
  });

  it("a session GA4 reports on a host without a landing page keeps its site, so another source's report of the same visit there is recognised", async () => {
    seed("2027-01-03", "legiit.com", "(not set)", "new", 1, 1);
    const items = (await read()).items as DiscoveryItem[];
    const hostOnly = items.filter((i) => i.url === "" && i.meta!.site === "legiit.com");
    expect(hostOnly).toHaveLength(1);
    expect("landingUrl" in hostOnly[0]!.meta!).toBe(false);
    const def = { engagedSecondsOver: 10, minPageViews: 2, keyEventCounts: true, requireIntendedGroup: true };
    expect(classifyVisit(hostOnly[0]!, def, null)).toMatchObject({ site: "legiit.com", destinationGroup: "legiit_com", measurable: false, qualified: false, landingUrl: null });
    // Neither host nor landing page: no site, never guessed.
    const none = items.filter((i) => i.url === "" && !("site" in i.meta!));
    expect(none).toHaveLength(1);
    expect(classifyVisit(none[0]!, def, null)).toMatchObject({ site: null, destinationGroup: "other" });
  });
});

describe("GA4 adapter: failures", () => {
  it("a missing credential fails with no call", async () => {
    creds["acct-ga4"] = null;
    await expect(read()).rejects.toMatchObject({ failure: { class: "missing_credential" } });
    expect(router.ledger).toHaveLength(0);
  });

  it("maps 401, 403, 429 and 5xx to their failure classes", async () => {
    creds["acct-ga4"] = "revoked";
    await expect(read()).rejects.toMatchObject({ failure: { class: "auth_expired" } });
    creds["acct-ga4"] = "ga-token";
    await expect(ga4Adapter.read!(ctx, { operation: OP, accountId: "acct-ga4", externalAccountId: "999", cursor: {}, params: {} })).rejects.toMatchObject({ failure: { class: "setup_required" } });
    ga4.exhausted = true;
    await expect(read()).rejects.toMatchObject({ failure: { class: "rate_limited" } });
    ga4.exhausted = false;
    router.inject({ host: HOST, kind: "status", status: 429, headers: { "retry-after": "120" }, body: { error: { code: 429, message: "quota", status: "RESOURCE_EXHAUSTED" } } });
    await expect(read()).rejects.toMatchObject({ failure: { class: "rate_limited", retryAfterSeconds: 120 } });
    router.inject({ host: HOST, kind: "status", status: 503, body: { error: { code: 503, message: "unavailable", status: "UNAVAILABLE" } } });
    await expect(read()).rejects.toMatchObject({ failure: { class: "transient" } });
  });

  it("a malformed request is a content defect from the provider", async () => {
    await expect(read({}, { startDate: "2027-02-01" })).rejects.toMatchObject({ failure: { class: "content_defect" } });
  });
});

describe("GA4 adapter: probe", () => {
  it("is read-only (getMetadata) and checks the dimensions and metrics the read uses", async () => {
    const r = await ga4Adapter.probe!(ctx, { operation: OP, accountId: "acct-ga4", externalAccountId: PROPERTY });
    expect(r.ok).toBe(true);
    expect(router.ledger.map((e) => [e.method, e.path])).toEqual([["GET", `/v1beta/properties/${PROPERTY}/metadata`]]);
    creds["acct-ga4"] = "revoked";
    const bad = await ga4Adapter.probe!(ctx, { operation: OP, accountId: "acct-ga4", externalAccountId: PROPERTY });
    expect(bad.ok).toBe(false);
    expect(bad.detail).toMatch(/^auth_expired/);
  });
});
