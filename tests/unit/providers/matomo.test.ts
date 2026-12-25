/**
 * Contract tests: the real Matomo adapter against the Matomo emulator through the fetch router. The router's ledger
 * is the judge of what reached Matomo: every request is a POST to /index.php with the token in the body, nothing in
 * the URL, and only aggregated reports are asked for.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../../packages/emulators/src/router";
import { createMatomoEmulator, type MatomoEmulator } from "../../../packages/emulators/src/matomo";
import { matomoAdapter, MATOMO_OPERATIONS, HOSTS } from "@/providers/matomo";
import { ENGAGED_SECONDS_OVER, FIRST_READ_DAYS, MAX_UNMARKED_PER_READ, PAGE_ROWS, SEGMENT_ENGAGED, SEGMENT_MARKER, SEGMENT_NEW, factsOf, markerOf } from "@/providers/matomo/adapter";
import { LATE_DATA_DAYS } from "@/providers/ga4/adapter";
import { productionBaseUrl } from "@/providers/registry";
import { QUALIFIED_VISIT_V1 } from "@/db/bootstrap";
import { classifyVisit } from "@/engine/pipeline/visits";
import type { DiscoveryItem, ProviderContext } from "@/providers/types";

const HOST = "matomo.emulator.local";
const OP = "matomo.visits.read";
const TOKEN = "made-up-matomo-token";
const ACCOUNT = "matomo:1";
const WO1 = "0b0e7a52-1111-4a6b-9c1d-000000000001";
const WO2 = "0b0e7a52-2222-4a6b-9c1d-000000000002";
const link = (wo: string, path = "/categories/seo") => `https://legiit.com${path}?utm_source=overvoid&utm_medium=x&utm_campaign=07-social&ov_c=${wo}`;

let now: Date;
let router: Router;
let matomo: MatomoEmulator;
let creds: Record<string, string | null>;
let ctx: ProviderContext;

beforeEach(() => {
  now = new Date("2026-12-25T15:00:00Z"); // 10:00 on 25 December in New York
  router = createRouter();
  matomo = createMatomoEmulator({ now: () => now });
  router.register(HOST, matomo.handle);
  matomo.addSite({ idSite: "1", name: "Legiit", mainUrl: "https://legiit.com", timezone: "America/New_York", currency: "USD", ecommerce: true });
  matomo.addToken(TOKEN, ["1"]);
  creds = { [ACCOUNT]: TOKEN };
  ctx = { fetch: router.fetch, baseUrl: (k) => `https://${k}.emulator.local`, credential: async (id) => creds[id] ?? null, now: () => now };
});

const read = (cursor: Record<string, unknown> = {}, externalAccountId = "1", params: Record<string, unknown> = {}) => matomoAdapter.read!(ctx, { operation: OP, accountId: ACCOUNT, externalAccountId, cursor, params });
const failureOfRead = async (cursor: Record<string, unknown> = {}, externalAccountId = "1") => {
  try {
    await read(cursor, externalAccountId);
  } catch (e) {
    return e as Error & { failure: { class: string; message: string; retryAfterSeconds?: number } };
  }
  throw new Error("the read did not fail");
};
/** Every API call that reached Matomo, bulk requests unpacked. */
const calls = () =>
  router.ledger.flatMap((e) => {
    const b = (e.body ?? {}) as Record<string, string>;
    if (b.method !== "API.getBulkRequest") return [Object.fromEntries(Object.entries(b).filter(([k]) => k !== "token_auth"))];
    return Object.entries(b).filter(([k]) => /^urls\[\d+\]$/.test(k)).map(([, v]) => Object.fromEntries(new URLSearchParams(v)));
  });
const visitsOf = (items: unknown[]) => (items as DiscoveryItem[]).filter((i) => i.kind === "session");
const goalsOf = (items: unknown[]) => (items as DiscoveryItem[]).filter((i) => i.kind === "goal_day").map((i) => i.meta as Record<string, any>);
const DEF = QUALIFIED_VISIT_V1.rule;

describe("Matomo adapter: operation declarations", () => {
  it("declares one read-only visits operation on Legiit's own installation, with sources", async () => {
    expect(MATOMO_OPERATIONS.map((o) => o.id)).toEqual([OP]);
    const op = MATOMO_OPERATIONS[0]!;
    expect(op).toMatchObject({ provider: "matomo", channel: "analytics", spendEffect: "none", actionKinds: [], isRead: true, readKind: "visits", verification: "none" });
    expect(op.endpoint).toMatchObject({ method: "POST", url: "https://analytics.legiit.com/index.php" });
    for (const s of op.restriction.sources) expect(s.url).toMatch(/^https:\/\/developer\.matomo\.org\//);
    expect(HOSTS).toEqual({ matomo: "https://analytics.legiit.com" });
    // Read only: there is nothing to execute.
    expect(await matomoAdapter.execute(ctx, { operation: OP, accountId: ACCOUNT, externalAccountId: "1", actionKey: "k", payload: {} })).toMatchObject({ outcome: "failed", failure: { class: "policy_denial" } });
    expect(router.ledger).toHaveLength(0);
  });

  it("reuses the GA4 first-read window and the qualified-visit threshold instead of inventing numbers", () => {
    expect(FIRST_READ_DAYS).toBe(LATE_DATA_DAYS);
    expect(ENGAGED_SECONDS_OVER).toBe(QUALIFIED_VISIT_V1.rule.engagedSecondsOver);
    expect(SEGMENT_MARKER).toBe("entryPageUrl=@ov_c%3D");
    expect(SEGMENT_ENGAGED).toBe("entryPageUrl=@ov_c%3D;visitDuration>10");
    expect(SEGMENT_NEW).toBe("entryPageUrl=@ov_c%3D;visitorType==new");
  });
});

describe("Matomo adapter: how requests are sent", () => {
  it("sends every request as a POST to /index.php with the token in the body and nothing in the URL", async () => {
    matomo.seed({ idSite: "1", day: "2026-12-24", entryUrl: link(WO1), durationSeconds: 40, actions: 3, visitorType: "new" });
    await read();
    await matomoAdapter.probe!(ctx, { operation: OP, accountId: ACCOUNT, externalAccountId: "1" });
    expect(router.ledger.length).toBeGreaterThan(2);
    for (const e of router.ledger) {
      expect(e.method).toBe("POST");
      expect(e.path).toBe("/index.php");
      expect(e.query).toEqual({});
      expect(e.body).toMatchObject({ module: "API", format: "json", token_auth: TOKEN });
    }
  });

  it("asks only for aggregated reports: never the Live API, never a visitor identifier", async () => {
    matomo.seed({ idSite: "1", day: "2026-12-24", entryUrl: link(WO1), durationSeconds: 40, actions: 3, visitorType: "new" });
    const res = await read();
    const methods = new Set(calls().map((c) => c.method));
    expect([...methods].sort()).toEqual(["API.getMatomoVersion", "API.isPluginActivated", "Actions.getEntryPageUrls", "Goals.get", "Goals.getGoals", "SitesManager.getExcludedQueryParametersGlobal", "SitesManager.getSiteFromId", "SitesManager.getSiteUrlsFromId", "VisitFrequency.get", "VisitsSummary.get"]);
    expect(JSON.stringify(calls())).not.toMatch(/Live\.|visitorId|visitIp|userId/);
    expect(JSON.stringify(res)).not.toMatch(/visitorId|visitIp|"ip"|idVisit/);
    expect(JSON.stringify(res)).not.toContain(TOKEN);
  });

  it("a token placed in the URL would not be accepted, which is why the body carries it", async () => {
    const res = await router.fetch(`https://${HOST}/index.php?module=API&method=API.getMatomoVersion&format=json&token_auth=${TOKEN}`, { method: "POST" });
    expect(await res.json()).toMatchObject({ result: "error" });
  });
});

describe("Matomo adapter: site traffic and visits attributable to Overvoid", () => {
  beforeEach(() => {
    // 24 December: two visits through WO1's link (one engaged and new, one short and returning), one through WO2's
    // (engaged, returning), and five ordinary visits (three new) that carry no marker.
    matomo.seed({ idSite: "1", day: "2026-12-24", entryUrl: link(WO1), durationSeconds: 40, actions: 3, visitorType: "new" });
    matomo.seed({ idSite: "1", day: "2026-12-24", entryUrl: link(WO1), durationSeconds: 0, actions: 1, visitorType: "returning" });
    matomo.seed({ idSite: "1", day: "2026-12-24", entryUrl: link(WO2, "/blog/vetting"), durationSeconds: 95, actions: 4, visitorType: "returningCustomer" });
    matomo.seed({ idSite: "1", day: "2026-12-24", entryUrl: "https://legiit.com/", durationSeconds: 300, actions: 6, visitorType: "new" }, 3);
    matomo.seed({ idSite: "1", day: "2026-12-24", entryUrl: "https://legiit.com/pricing?utm_source=newsletter", durationSeconds: 20, actions: 2, visitorType: "returning" }, 2);
    // 25 December (today, still in progress): one ordinary visit.
    matomo.seed({ idSite: "1", day: "2026-12-25", entryUrl: "https://legiit.com/", durationSeconds: 5, actions: 1, visitorType: "new" });
  });

  it("writes one row per visit Matomo counted, so a day adds up to nb_visits and nothing is counted twice", async () => {
    const res = await read();
    const visits = visitsOf(res.items);
    const on = (day: string) => visits.filter((v) => v.observedAt === `${day}T00:00:00.000Z`);
    expect(on("2026-12-24")).toHaveLength(8);
    expect(on("2026-12-25")).toHaveLength(1);
    expect(new Set(visits.map((v) => v.externalId)).size).toBe(visits.length);
    for (const v of visits) expect(v.meta).toMatchObject({ source: "matomo", consent: "unknown", reportingDay: true, reportingTimeZone: "America/New_York" });
    expect(res.covered).toEqual({ days: ["2026-12-18", "2026-12-25"], calendar: "America/New_York" });
    expect(res.usage.reads).toBeGreaterThan(0);
  });

  it("attributes only the visits whose landing address carries ov_c, each to its own piece", async () => {
    const visits = visitsOf((await read()).items);
    const marked = visits.filter((v) => markerOf(String(v.meta!.landingUrl ?? "")));
    expect(marked).toHaveLength(3);
    const rows = marked.map((v) => classifyVisit(v, DEF, null));
    expect(rows.map((r) => r.campaignId).sort()).toEqual([WO1, WO1, WO2]);
    // The address is the one Matomo stored: the campaign parameters are gone, the marker is kept.
    expect(rows.every((r) => r.landingUrl!.includes("ov_c=") && r.site === "legiit.com")).toBe(true);
    // Engagement comes from Matomo applying "longer than 10 seconds" itself: one of WO1's two visits, and WO2's.
    expect(rows.filter((r) => r.campaignId === WO1).map((r) => r.qualified).sort()).toEqual([false, true]);
    expect(rows.find((r) => r.campaignId === WO2)).toMatchObject({ measurable: true, qualified: true });
    // New or returning only where every visit on the address that day agrees: WO2's single visit is returning; WO1's
    // two visits were one new and one returning, and Matomo does not say which was the engaged one.
    expect(marked.filter((v) => markerOf(String(v.meta!.landingUrl)) === WO2).map((v) => v.meta!.analyticsFlag)).toEqual(["returning"]);
    expect(marked.filter((v) => markerOf(String(v.meta!.landingUrl)) === WO1).map((v) => v.meta!.analyticsFlag)).toEqual([undefined, undefined]);
  });

  it("never attributes a visit without the marker: ordinary visits carry the site only", async () => {
    const visits = visitsOf((await read()).items);
    const plain = visits.filter((v) => !v.meta!.landingUrl);
    expect(plain).toHaveLength(6);
    for (const v of plain) {
      expect(v.url).toBe("");
      expect(v.meta).toMatchObject({ site: "legiit.com" });
      const row = classifyVisit(v, DEF, null);
      expect(row).toMatchObject({ campaignId: null, landingUrl: null, measurable: false, qualified: false, site: "legiit.com", destinationGroup: "legiit_com" });
    }
    // New and returning for the unmarked visits are Matomo's day figures less the marked ones: 3 new and 2 returning
    // on the 24th, 1 new on the 25th.
    expect(plain.map((v) => v.meta!.analyticsFlag).sort()).toEqual(["new", "new", "new", "new", "returning", "returning"]);
    // A landing address that only looks like a campaign is not Overvoid's.
    expect(markerOf("https://legiit.com/pricing?utm_source=newsletter")).toBeNull();
    expect(markerOf("https://legiit.com/?utm_source=overvoid")).toBeNull();
    expect(markerOf("/categories/seo?ov_c=abc")).toBeNull();
    expect(markerOf(link(WO1))).toBe(WO1);
  });

  it("a second read sends only what is new, with the same ids for the same visits", async () => {
    const first = await read();
    const ids = new Set(visitsOf(first.items).map((v) => v.externalId));
    matomo.seed({ idSite: "1", day: "2026-12-25", entryUrl: "https://legiit.com/", durationSeconds: 5, actions: 1, visitorType: "new" }, 2);
    matomo.seed({ idSite: "1", day: "2026-12-25", entryUrl: link(WO1), durationSeconds: 30, actions: 2, visitorType: "new" });
    const second = await read(first.cursor);
    const again = visitsOf(second.items);
    // The three marked visits already read come again under the same ids (the ledger ignores a replay); the new ones
    // are the fourth marked visit and two unmarked ones.
    const fresh = again.filter((v) => !ids.has(v.externalId));
    expect(fresh).toHaveLength(3);
    expect(again.filter((v) => ids.has(v.externalId)).every((v) => !!v.meta!.landingUrl)).toBe(true);
    expect(second.cursor.lastCompleteDate).toBe("2026-12-17");
    // The first read went back as far as the GA4 first read does, the next one starts after the settled days.
    expect(calls().find((c) => c.method === "VisitsSummary.get")!.date).toBe("2026-12-18,2026-12-25");
  });

  it("reads goals and ecommerce orders for the site, for Overvoid's visits and for each piece that converted", async () => {
    matomo.addGoal("1", { idGoal: 3, name: "Order completed" });
    matomo.addGoal("1", { idGoal: 4, name: "Seller sign-up" });
    matomo.addGoal("1", { idGoal: 9, name: "Old goal", deleted: true });
    matomo.seed({ idSite: "1", day: "2026-12-24", entryUrl: link(WO2, "/blog/vetting"), durationSeconds: 200, actions: 7, visitorType: "new", conversions: [{ idGoal: 3 }, { idGoal: "ecommerceOrder", revenue: 49.5 }] });
    matomo.seed({ idSite: "1", day: "2026-12-24", entryUrl: "https://legiit.com/sell", durationSeconds: 200, actions: 7, visitorType: "new", conversions: [{ idGoal: 4 }, { idGoal: "ecommerceOrder", revenue: 120 }] });
    const rows = goalsOf((await read()).items);
    const day = (scope: string, goal: string, campaignId: string | null = null) => rows.find((r) => r.day === "2026-12-24" && r.scope === scope && r.goal === goal && r.campaignId === campaignId);
    expect(day("site", "ecommerceOrder")).toMatchObject({ conversions: 2, revenue: 169.5, currency: "USD", ecommerce: true, goalName: "Ecommerce orders" });
    expect(day("site", "4")).toMatchObject({ conversions: 1, goalName: "Seller sign-up" });
    expect(day("overvoid", "ecommerceOrder")).toMatchObject({ conversions: 1, revenue: 49.5 });
    expect(day("overvoid", "4")).toMatchObject({ conversions: 0 });
    expect(day("work", "ecommerceOrder", WO2)).toMatchObject({ conversions: 1, revenue: 49.5 });
    expect(day("work", "3", WO2)).toMatchObject({ conversions: 1 });
    expect(day("work", "ecommerceOrder", WO1)).toMatchObject({ conversions: 0 });
    // A goal Overvoid's visits never converted is not asked for piece by piece, and a deleted goal not at all.
    expect(rows.some((r) => r.scope === "work" && r.goal === "4")).toBe(false);
    expect(rows.some((r) => r.goal === "9")).toBe(false);
    // The adapter reports; whether a goal counts as a result is decided where the row is stored.
    expect(rows.every((r) => !("counted" in r))).toBe(true);
  });

  it("does not ask for orders when ecommerce is off for the site, and says so in what it learned", async () => {
    matomo.sites.get("1")!.ecommerce = false;
    const res = await read();
    expect(calls().some((c) => c.idGoal === "ecommerceOrder")).toBe(false);
    expect(factsOf(res.cursor)).toMatchObject({ ecommerce: false, goals: [], timeZone: "America/New_York", currency: "USD", host: "legiit.com", version: "5.2.1", campaignPlugin: false, covered: true, marker: { state: "ok", visits: 3, pieces: 2 } });
  });

  it("accepts the shapes older versions answer with", async () => {
    matomo.goalsShape = "object";
    matomo.siteShape = "array";
    matomo.addGoal("1", { idGoal: 3, name: "Order completed" });
    const res = await read();
    expect(factsOf(res.cursor)!.goals).toEqual([{ id: "3", name: "Order completed" }]);
    expect(visitsOf(res.items)).toHaveLength(9);
  });
});

describe("Matomo adapter: pagination and the per-read bound", () => {
  it("pages a table report until a page comes back short", async () => {
    for (let i = 0; i < PAGE_ROWS + 3; i++) matomo.seed({ idSite: "1", day: "2026-12-24", entryUrl: link(WO1, `/services/${String(i).padStart(4, "0")}`), durationSeconds: 30, actions: 2, visitorType: "new" });
    const res = await read();
    const offsets = calls().filter((c) => c.method === "Actions.getEntryPageUrls" && c.segment === SEGMENT_MARKER).map((c) => c.filter_offset);
    expect(offsets).toEqual(["0", String(PAGE_ROWS)]);
    expect(calls().filter((c) => c.method === "Actions.getEntryPageUrls").every((c) => c.filter_limit === String(PAGE_ROWS) && c.flat === "1" && c.format_metrics === "0")).toBe(true);
    const marked = visitsOf(res.items).filter((v) => v.meta!.landingUrl);
    expect(marked).toHaveLength(PAGE_ROWS + 3);
    expect(marked.every((v) => v.meta!.engagedBySource === true && v.meta!.analyticsFlag === "new")).toBe(true);
  });

  it("stops at its bound, states coverage only for whole days and finishes next time", async () => {
    matomo.seed({ idSite: "1", day: "2026-12-19", entryUrl: link(WO1), durationSeconds: 30, actions: 2, visitorType: "new" });
    matomo.seed({ idSite: "1", day: "2026-12-20", entryUrl: "https://legiit.com/", durationSeconds: 5, actions: 1, visitorType: "returning" }, MAX_UNMARKED_PER_READ + 10);
    matomo.seed({ idSite: "1", day: "2026-12-21", entryUrl: "https://legiit.com/", durationSeconds: 5, actions: 1, visitorType: "returning" }, 4);
    const first = await read();
    // The one visit through Overvoid's link, and ordinary visits up to the bound.
    expect(visitsOf(first.items)).toHaveLength(MAX_UNMARKED_PER_READ + 1);
    expect(first.covered).toEqual({ days: ["2026-12-18", "2026-12-19"], calendar: "America/New_York" });
    expect(factsOf(first.cursor)).toMatchObject({ covered: true, backlogDays: 6 });
    const second = await read(first.cursor);
    // The rest of the ordinary visits; the marked visit is in the days read again and keeps its id.
    expect(visitsOf(second.items)).toHaveLength(15);
    expect(second.covered).toEqual({ days: ["2026-12-18", "2026-12-25"], calendar: "America/New_York" });
    expect(new Set([...visitsOf(first.items), ...visitsOf(second.items)].map((v) => v.externalId)).size).toBe(MAX_UNMARKED_PER_READ + 15);
  }, 30_000);
});

describe("Matomo adapter: a day's rows never add up to more than the day's visits", () => {
  it("when the split between new, returning and unknown shifts between reads, the rows already sent keep their place", async () => {
    // This Matomo answers the marker and engagement segments but not the one for new visitors, so new and returning
    // are lower bounds for the ordinary visits whenever a visit through a link is present.
    matomo.segments = "saved_only";
    matomo.savedSegments = new Set([SEGMENT_MARKER, SEGMENT_ENGAGED]);
    matomo.seed({ idSite: "1", day: "2026-12-25", entryUrl: "https://legiit.com/", durationSeconds: 60, actions: 3, visitorType: "new" }, 2);
    matomo.seed({ idSite: "1", day: "2026-12-25", entryUrl: "https://legiit.com/", durationSeconds: 60, actions: 3, visitorType: "returning" }, 2);
    const first = await read();
    expect(visitsOf(first.items).map((v) => v.meta!.analyticsFlag).sort()).toEqual(["new", "new", "returning", "returning"]);

    // A returning visitor now arrives through one of Overvoid's links. Matomo cannot say whether that visit was new,
    // so the bounds for the ordinary visits drop to one new and two returning, with one unknown.
    matomo.seed({ idSite: "1", day: "2026-12-25", entryUrl: link(WO1), durationSeconds: 40, actions: 2, visitorType: "returning" });
    const second = await read(first.cursor);
    const all = new Map([...visitsOf(first.items), ...visitsOf(second.items)].map((v) => [v.externalId, v]));
    // Five visits happened and five rows exist: the four ordinary ones already sent and the one through the link.
    expect(all.size).toBe(5);
    expect([...all.values()].filter((v) => v.meta!.landingUrl)).toHaveLength(1);
    expect(visitsOf(second.items).filter((v) => !v.meta!.landingUrl && !all.has(v.externalId))).toHaveLength(0);
    expect(factsOf(second.cursor)).toMatchObject({ backlogDays: 0, covered: true });

    // A sixth visit is one more row, whatever the bounds now say about which kind it is.
    matomo.seed({ idSite: "1", day: "2026-12-25", entryUrl: "https://legiit.com/", durationSeconds: 60, actions: 3, visitorType: "new" });
    const third = await read(second.cursor);
    for (const v of visitsOf(third.items)) all.set(v.externalId, v);
    expect(all.size).toBe(6);
    expect(third.covered).toEqual({ days: ["2026-12-18", "2026-12-25"], calendar: "America/New_York" });
  });

  it("a day a read leaves out keeps the count of its rows, so they are continued later and not started again", async () => {
    matomo.segments = "saved_only";
    matomo.savedSegments = new Set([SEGMENT_MARKER, SEGMENT_ENGAGED]);
    matomo.seed({ idSite: "1", day: "2026-12-25", entryUrl: "https://legiit.com/", durationSeconds: 60, actions: 3, visitorType: "new" }, 2);
    matomo.seed({ idSite: "1", day: "2026-12-25", entryUrl: "https://legiit.com/", durationSeconds: 60, actions: 3, visitorType: "returning" }, 2);
    // Alone, Matomo sends today's four visits.
    const first = await read({}, "1", { otherVisitSources: false });
    expect(visitsOf(first.items)).toHaveLength(4);
    // Another source starts covering the site: today is left to it, and nothing is sent for today.
    const second = await read(first.cursor, "1", { otherVisitSources: true });
    expect(visitsOf(second.items)).toHaveLength(0);
    expect(factsOf(second.cursor)).toMatchObject({ heldFrom: "2026-12-24", markerSeen: false });
    // A visit through a link verifies Matomo, and the bounds for today's ordinary visits shift (see above). Today is
    // read again: five visits happened, and five rows exist across all three reads.
    matomo.seed({ idSite: "1", day: "2026-12-25", entryUrl: link(WO1), durationSeconds: 40, actions: 2, visitorType: "returning" });
    const third = await read(second.cursor, "1", { otherVisitSources: true });
    const all = new Set([...visitsOf(first.items), ...visitsOf(second.items), ...visitsOf(third.items)].map((v) => v.externalId));
    expect(all.size).toBe(5);
    expect(factsOf(third.cursor)).toMatchObject({ heldFrom: null, markerSeen: true, covered: true });
  });
});

describe("Matomo adapter: errors", () => {
  it("reads Matomo's error envelope even when it arrives with HTTP 200", async () => {
    router.inject({ host: HOST, kind: "status", status: 200, body: { result: "error", message: "Date format must be: YYYY-MM-DD, or 'today' or 'yesterday'." } });
    const e = await failureOfRead();
    expect(e.failure.class).toBe("hard_refusal");
    expect(e.message).toMatch(/Date format must be/);
    expect(e.message).not.toContain(TOKEN);
  });

  it("an invalid token is refused once and never tried again", async () => {
    creds[ACCOUNT] = "made-up-wrong-token";
    for (const status of [401, 200] as const) {
      router.ledger.length = 0;
      matomo.invalidTokenStatus = status;
      const e = await failureOfRead();
      expect(e.failure.class).toBe("auth_expired");
      expect(e.message).not.toContain("made-up-wrong-token");
      expect(router.ledger).toHaveLength(1);
      const p = await matomoAdapter.probe!(ctx, { operation: OP, accountId: ACCOUNT, externalAccountId: "1" });
      expect(p).toMatchObject({ ok: false });
      expect(p.detail).toMatch(/^auth_expired: /);
      expect(router.ledger).toHaveLength(2);
    }
  });

  it("an error that echoes the token never carries it into a message", async () => {
    router.inject({ host: HOST, kind: "status", status: 200, body: { result: "error", message: `Unable to authenticate with the provided token ${TOKEN}.` } });
    const e = await failureOfRead();
    expect(e.failure.class).toBe("auth_expired");
    expect(e.message).not.toContain(TOKEN);
    expect(e.failure.message).not.toContain(TOKEN);
  });

  it("a token whose user cannot view the site is told apart from a wrong token", async () => {
    matomo.addSite({ idSite: "2", name: "Another product", mainUrl: "https://other.example", timezone: "UTC", currency: "USD", ecommerce: false });
    const e = await failureOfRead({}, "2");
    expect(e.failure.class).toBe("hard_refusal");
    expect(e.message).toMatch(/cannot view this site/);
    const p = await matomoAdapter.probe!(ctx, { operation: OP, accountId: ACCOUNT, externalAccountId: "2" });
    expect(p.detail).toMatch(/^hard_refusal: /);
    // A site ID that is not a number is refused before any request.
    router.ledger.length = 0;
    expect((await failureOfRead({}, "legiit")).failure.class).toBe("setup_required");
    expect((await matomoAdapter.probe!(ctx, { operation: OP, accountId: ACCOUNT, externalAccountId: "legiit" })).detail).toMatch(/^not_found: /);
    expect(router.ledger).toHaveLength(0);
  });

  it("a missing token asks for nothing", async () => {
    creds[ACCOUNT] = null;
    expect((await failureOfRead()).failure.class).toBe("missing_credential");
    expect((await matomoAdapter.probe!(ctx, { operation: OP, accountId: ACCOUNT, externalAccountId: "1" })).detail).toMatch(/^missing_credential: /);
    expect(router.ledger).toHaveLength(0);
  });

  it("honours a rate limit with its reset time, and a timeout is a failure of the read, not an empty day", async () => {
    router.inject({ host: HOST, kind: "status", status: 429, headers: { "retry-after": "120" }, body: { result: "error", message: "Too many requests" } });
    const limited = await failureOfRead();
    expect(limited.failure).toMatchObject({ class: "rate_limited", retryAfterSeconds: 120 });
    router.inject({ host: HOST, kind: "timeout_before" });
    expect((await failureOfRead()).failure.class).toBe("timeout_unknown_outcome");
    router.inject({ host: HOST, kind: "status", status: 503 });
    expect((await failureOfRead()).failure.class).toBe("transient");
  });

  it("never follows a redirect, so the token cannot reach another address", async () => {
    router.inject({ host: HOST, kind: "status", status: 307, headers: { location: "https://elsewhere.example/index.php" } });
    const e = await failureOfRead();
    expect(e.failure.class).toBe("hard_refusal");
    expect(e.message).toMatch(/redirect/);
    expect(router.ledger.map((x) => x.host)).toEqual([HOST]);
  });

  it("an answer that is not Matomo's JSON is refused", async () => {
    router.inject({ host: HOST, kind: "status", status: 200, body: "<html>Sign in</html>" });
    expect((await failureOfRead()).message).toMatch(/not with Matomo's JSON/);
  });
});

describe("Matomo adapter: primary only once it is verified to see Overvoid's links", () => {
  it("until a landing address with ov_c has been seen, site visits are written but no coverage is stated", async () => {
    matomo.seed({ idSite: "1", day: "2026-12-23", entryUrl: "https://legiit.com/", durationSeconds: 60, actions: 3, visitorType: "new" }, 3);
    const first = await read();
    // Matomo's own count of the site is kept, and nothing is attributed.
    expect(visitsOf(first.items)).toHaveLength(3);
    expect(visitsOf(first.items).every((v) => !v.meta!.landingUrl && classifyVisit(v, DEF, null).campaignId === null)).toBe(true);
    // No coverage: "nobody came through a link" cannot yet be told from "the site drops the marker", so the other
    // sources keep counting under the existing fall-back rules.
    expect(first.covered).toBeUndefined();
    expect(factsOf(first.cursor)).toMatchObject({ markerSeen: false, covered: false, marker: { state: "ok", visits: 0, pieces: 0 } });

    // The first visit through one of Overvoid's links proves Matomo keeps the marker: from then on it states coverage.
    matomo.seed({ idSite: "1", day: "2026-12-24", entryUrl: link(WO1), durationSeconds: 40, actions: 2, visitorType: "new" });
    const second = await read(first.cursor);
    expect(second.covered).toEqual({ days: ["2026-12-18", "2026-12-25"], calendar: "America/New_York" });
    expect(factsOf(second.cursor)).toMatchObject({ markerSeen: true, covered: true, marker: { state: "ok", visits: 1, pieces: 1 } });
    // Only the new visit is sent: the three ordinary ones keep their rows.
    expect(visitsOf(second.items).map((v) => markerOf(v.meta!.landingUrl))).toEqual([WO1]);

    // It stays verified on a later read whose days hold no visit through a link.
    now = new Date("2027-01-10T15:00:00Z");
    const third = await read(second.cursor);
    const fourth = await read(third.cursor);
    expect(factsOf(fourth.cursor)).toMatchObject({ markerSeen: true, covered: true, window: ["2027-01-03", "2027-01-10"], marker: { state: "ok", visits: 0 } });
    expect(fourth.covered).toEqual({ days: ["2027-01-03", "2027-01-10"], calendar: "America/New_York" });
  });
});

describe("Matomo adapter: unverified, it never outranks another source on a day that source has not finished", () => {
  const days = (items: unknown[]) => [...new Set(visitsOf(items).map((v) => v.observedAt.slice(0, 10)))].sort();
  beforeEach(() => {
    // Ordinary visits on four days up to today (25 December in New York), none through one of Overvoid's links.
    for (const day of ["2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25"]) matomo.seed({ idSite: "1", day, entryUrl: "https://legiit.com/", durationSeconds: 60, actions: 3, visitorType: "new" }, 2);
  });

  it("alone, it writes every day: its totals are the only count there is", async () => {
    const res = await read({}, "1", { otherVisitSources: false });
    expect(days(res.items)).toEqual(["2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25"]);
    expect(factsOf(res.cursor)).toMatchObject({ markerSeen: false, heldFrom: null });
    expect(res.covered).toBeUndefined();
  });

  it("beside another source, today and yesterday are left to that source until a link has been seen", async () => {
    const first = await read({}, "1", { otherVisitSources: true });
    expect(days(first.items)).toEqual(["2026-12-22", "2026-12-23"]);
    expect(factsOf(first.cursor)).toMatchObject({ markerSeen: false, covered: false, heldFrom: "2026-12-24" });
    expect(first.covered).toBeUndefined();
    // The held days are not lost: the first visit through a link verifies Matomo, and the same days are then written.
    matomo.seed({ idSite: "1", day: "2026-12-24", entryUrl: link(WO1), durationSeconds: 40, actions: 2, visitorType: "new" });
    const second = await read(first.cursor, "1", { otherVisitSources: true });
    expect(factsOf(second.cursor)).toMatchObject({ markerSeen: true, covered: true, heldFrom: null });
    expect(days(second.items)).toEqual(["2026-12-24", "2026-12-25"]);
    expect(visitsOf(second.items)).toHaveLength(5); // two ordinary visits on each day and the one through a link
    expect(second.covered).toEqual({ days: ["2026-12-18", "2026-12-25"], calendar: "America/New_York" });
    // Nothing was written twice across the two reads.
    const ids = [...visitsOf(first.items), ...visitsOf(second.items)].map((v) => v.externalId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(9);
  });
});

describe("Matomo adapter: what it cannot see stays unknown", () => {
  beforeEach(() => {
    matomo.addGoal("1", { idGoal: 3, name: "Order completed" });
    matomo.seed({ idSite: "1", day: "2026-12-24", entryUrl: link(WO1), durationSeconds: 40, actions: 3, visitorType: "new", conversions: [{ idGoal: 3 }] });
    matomo.seed({ idSite: "1", day: "2026-12-24", entryUrl: "https://legiit.com/", durationSeconds: 300, actions: 6, visitorType: "new" }, 4);
  });

  it("when Matomo does not process segments on request: no visits, no coverage, the reason kept, site goals still read", async () => {
    matomo.segments = "saved_only";
    const res = await read();
    expect(visitsOf(res.items)).toHaveLength(0);
    expect(res.covered).toBeUndefined();
    const facts = factsOf(res.cursor)!;
    expect(facts.covered).toBe(false);
    expect(facts.marker).toMatchObject({ state: "unknown" });
    expect((facts.marker as { why: string }).why).toMatch(/does not process segmented reports/);
    expect(goalsOf(res.items).filter((r) => r.scope === "site" && r.day === "2026-12-24")).toMatchObject([{ goal: "3", conversions: 1 }, { goal: "ecommerceOrder", conversions: 0 }]);
    expect(goalsOf(res.items).some((r) => r.scope !== "site")).toBe(false);
    // Once the two segments are saved in Matomo, the same read covers the days.
    matomo.savedSegments = new Set([SEGMENT_MARKER, SEGMENT_ENGAGED]);
    const later = await read(res.cursor);
    expect(later.covered).toEqual({ days: ["2026-12-18", "2026-12-25"], calendar: "America/New_York" });
    expect(visitsOf(later.items)).toHaveLength(5);
    expect(factsOf(later.cursor)).toMatchObject({ marker: { state: "ok", visits: 1 }, engaged: { state: "ok" }, newReturning: { state: "unknown" } });
    // New or returning is unknown for the marked visit, and the unmarked ones are a lower bound: never a guess.
    expect(visitsOf(later.items).map((v) => v.meta!.analyticsFlag ?? "unknown").sort()).toEqual(["new", "new", "new", "new", "unknown"].sort());
    const probe = await matomoAdapter.probe!(ctx, { operation: OP, accountId: ACCOUNT, externalAccountId: "1" });
    expect(probe.ok).toBe(true);
    expect(probe.detail).toMatch(/Overvoid's link marker can be read/);
  });

  it("when Matomo's settings strip ov_c from page addresses: no coverage, so the other sources keep counting", async () => {
    matomo.sites.get("1")!.excludedParameters = "sessionid,ov_c";
    const res = await read();
    expect(res.covered).toBeUndefined();
    expect(visitsOf(res.items)).toHaveLength(0);
    expect(factsOf(res.cursor)).toMatchObject({ excludesMarker: true, covered: false, marker: { state: "ok", visits: 0 } });
    const probe = await matomoAdapter.probe!(ctx, { operation: OP, accountId: ACCOUNT, externalAccountId: "1" });
    expect(probe).toMatchObject({ ok: true });
    expect(probe.detail).toMatch(/removes ov_c from page addresses/);
  });

  it("with the campaign plugin, visits from Overvoid's links that lost the marker are seen and not attributed to a piece", async () => {
    matomo.plugins.add("MarketingCampaignsReporting");
    matomo.globalExcluded = "/^ov_/";
    const res = await read();
    expect(factsOf(res.cursor)).toMatchObject({ campaignPlugin: true, excludesMarker: true, sourceVisits: 1, covered: false });
    expect(visitsOf(res.items)).toHaveLength(0);
  });

  it("the check says what it found, in words the Accounts screen can show", async () => {
    const p = await matomoAdapter.probe!(ctx, { operation: OP, accountId: ACCOUNT, externalAccountId: "1" });
    expect(p.ok).toBe(true);
    expect(p.detail).toBe(`Matomo 5.2.1, site "Legiit" (legiit.com), time zone America/New_York, currency USD, ecommerce on, 1 goal, campaign plugin off. Overvoid's link marker can be read.`);
    matomo.segments = "saved_only";
    const q = await matomoAdapter.probe!(ctx, { operation: OP, accountId: ACCOUNT, externalAccountId: "1" });
    expect(q.ok).toBe(true);
    expect(q.detail).toMatch(/did not answer the segmented report/);
  });
});

describe("Matomo's address is pinned", () => {
  it("resolves to Legiit's own installation in production and refuses any other host there", () => {
    expect(productionBaseUrl("matomo", {}, "real")).toBe("https://analytics.legiit.com");
    expect(productionBaseUrl("matomo", { OV_HOST_MATOMO: "https://analytics.legiit.com/" }, "real")).toBe("https://analytics.legiit.com");
    for (const other of ["https://analytics.legiit.com.evil.example", "https://matomo.example.com", "https://legiit.com", "https://evil.example/analytics.legiit.com"]) {
      expect(() => productionBaseUrl("matomo", { OV_HOST_MATOMO: other }, "real"), other).toThrow(/never sent to another address/);
    }
    expect(() => productionBaseUrl("matomo", { OV_HOST_MATOMO: "http://analytics.legiit.com" }, "real")).toThrow(/https/);
  });

  it("outside production only an emulator address is used, never the real installation", () => {
    expect(productionBaseUrl("matomo", { OV_HOST_MATOMO: "https://matomo.emulator.local" }, "emulator")).toBe("https://matomo.emulator.local");
    expect(() => productionBaseUrl("matomo", { OV_HOST_MATOMO: "https://analytics.legiit.com" }, "emulator")).toThrow(/outside production/);
    expect(() => productionBaseUrl("matomo", {}, "emulator")).toThrow(/outside production/);
  });
});
