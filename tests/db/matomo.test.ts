/**
 * Matomo as a website-analytics source, through the real pipeline (owner instruction, 2026-12-25).
 *
 * The provider boundary is real: the Matomo adapter against the Matomo emulator and the GA4 adapter against the GA4
 * emulator, both through the fetch router, with the visits_collect job writing the ledger. Cases:
 * - precedence without double counting: Matomo and Google Analytics report the same days; each real visit counts once,
 *   from Matomo, while Google Analytics keeps its own total; learning reads the one visit; a replay changes nothing;
 * - attribution: only a visit whose landing address carries ov_c for a delivered piece is Overvoid's. A visit with
 *   utm_source=overvoid but no ov_c, and one with an ov_c that matches nothing, are never attributed;
 * - primary only once verified: until Matomo has recorded a visit through one of Overvoid's links, Google Analytics
 *   keeps counting (today included) and keeps its attribution; the first such visit makes Matomo the counted source;
 * - goals: an order counts; a seller sign-up and a sign-up of unclear type are stored as not counted with the reason,
 *   never become outcomes and never reach learning; a piece is credited only inside its attribution window;
 * - the migration: an existing database's precedence, in every scope, gets a new version with Matomo first, once;
 * - the connection: token and site ID through the vault, checked against the site first; connecting grants nothing;
 * - matomoGaps and trafficSplit read back what the pipeline stored.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { harness, fixtureAccount, type Harness } from "../support/harness";
import { coreHandlers } from "../../src/engine/handlers";
import { createRouter, type Router } from "../../packages/emulators/src/router";
import { createGa4Emulator, type Ga4Emulator } from "../../packages/emulators/src/ga4";
import { createMatomoEmulator, type MatomoEmulator } from "../../packages/emulators/src/matomo";
import { ga4Adapter } from "@/providers/ga4";
import { matomoAdapter } from "@/providers/matomo";
import { SEGMENT_ENGAGED, SEGMENT_MARKER } from "@/providers/matomo/adapter";
import { deliveredPost } from "../support/delivered-post";
import { periodSummary } from "../../src/engine/pipeline/reports";
import { loadResults } from "../../src/engine/pipeline/learn";
import { loadChoices } from "../../src/engine/choices";
import { precedenceFor, PRECEDENCE_KEY, recordVisitOutage } from "../../src/measurement/visit-sources";
import { matomoGaps, matomoState } from "../../src/measurement/matomo-gaps";
import { GOAL_RULE_VERSION } from "../../src/measurement/goal-days";
import { memorySecretStore, secretRefs } from "../../src/connections/secret-store";
import { createCredentialResolver } from "../../src/connections/resolver";
import { bindCandidate, type ConnectContext } from "../../src/connections/service";
import { applyApiKey, CredentialRefused, recheck } from "../../src/connections/manage";
import { resolveSession, webTx, type WebSession } from "../../src/web/session";
import { figures, PERIODS } from "../../src/web/dashboard/overview";
import { visitWindow } from "../../src/web/dashboard/visit-window";
import { trafficSplit } from "../../src/web/dashboard/traffic";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const SEO = "https://legiit.com/categories/seo";
const PROPERTY = "123456";
const MATOMO = "matomo.visits.read";
const GA4 = "ga4.sessions.read";
// A made-up value the emulator is told to accept. It is not a credential for anything.
const TOKEN = "made-up-matomo-token";

let h: Harness | null = null;
let credential: (id: string) => Promise<string | null> = async () => null;
afterEach(async () => {
  await h?.close();
  h = null;
});

interface World {
  router: Router;
  matomo: MatomoEmulator;
  ga4: Ga4Emulator;
}

/** Legiit's Matomo (site 1, New York time, ecommerce on) and, when asked, Google Analytics for the same site. */
async function world(o: { ga4?: boolean; account?: boolean } = {}): Promise<World> {
  const router = createRouter();
  const matomo = createMatomoEmulator({ now: () => h!.clock.now() });
  router.register(matomo.host, matomo.handle);
  const ga4 = createGa4Emulator({ now: () => h!.clock.now() });
  router.register(ga4.host, ga4.handle);
  credential = async (id) => (id === "matomo-legiit" ? TOKEN : id === "ga-legiit" ? "ga-token" : null);
  h = await harness({ adapters: [matomoAdapter, ga4Adapter], handlers: coreHandlers, model: null, fetch: router.fetch, credential: (id) => credential(id) });
  matomo.addSite({ idSite: "1", name: "Legiit", mainUrl: "https://legiit.com", timezone: "America/New_York", currency: "USD", ecommerce: true });
  matomo.addToken(TOKEN, ["1"]);
  if (o.account !== false) await matomoAccount();
  if (o.ga4) {
    ga4.grant("ga-token", PROPERTY);
    await fixtureAccount(h.t.su, "ga-legiit", "legiit", "analytics", "ga4", [GA4]);
    await h.su(`update ov.accounts set external_id = $1 where id = 'ga-legiit'`, [PROPERTY]);
  }
  await fixtureAccount(h.t.su, "x-legiit", "legiit", "x", "double", ["x.posts.create"]);
  await h.su(`update ov.schedules set next_due_at = $1`, [new Date(h.clock.now().getTime() + 3650 * DAY)]);
  return { router, matomo, ga4 };
}

/** The Matomo account as the Accounts screen leaves it once the read is granted: site 1, readable. */
async function matomoAccount(): Promise<void> {
  await fixtureAccount(h!.t.su, "matomo-legiit", "legiit", "analytics", "matomo", [MATOMO]);
  await h!.su(`update ov.accounts set external_id = '1' where id = 'matomo-legiit'`);
}

let serial = 0;
async function collect(): Promise<any> {
  const key = `visits_collect:matomo:${++serial}`;
  await h!.su(`insert into ov.jobs (key, class, payload, due_at, fairness_key) values ($1, 'visits_collect', '{}', $2, 'visits_collect')`, [key, h!.clock.now()]);
  await h!.tick();
  const [j] = await h!.su(`select state, result, last_error from ov.jobs where key = $1`, [key]);
  expect(j.state, j.last_error ?? "").toBe("succeeded");
  return j.result;
}

/** A verified post from earlier work, with its tracked link unless told otherwise (tests/support/delivered-post.ts). */
const post = (p: { at: Date; destination?: string; linked?: boolean; family?: string }) => deliveredPost(h!.t.su, { ...p, destination: p.destination ?? SEO });

const ago = (ms: number) => new Date(h!.clock.now().getTime() - ms);
const pathOf = (u: string) => `${new URL(u).pathname}${new URL(u).search}`;
const ga4Row = (ga4: Ga4Emulator, date: string, url: string, sessions: number, engaged = sessions) =>
  ga4.seed({ property: PROPERTY, date, hostName: new URL(url).hostname, landingPagePlusQueryString: pathOf(url), newVsReturning: "new", sessions, engagedSessions: engaged });
const ordinary = (m: MatomoEmulator, day: string, n: number, url = "https://legiit.com/") => m.seed({ idSite: "1", day, entryUrl: url, durationSeconds: 60, actions: 3, visitorType: "returning" }, n);
const through = (m: MatomoEmulator, day: string, url: string, extra: Record<string, unknown> = {}) => m.seed({ idSite: "1", day, entryUrl: url, durationSeconds: 45, actions: 3, visitorType: "new", ...extra });
const bySource = () => h!.su(`select e.source, count(*)::int as n, count(*) filter (where v.counted)::int as counted from ov.visits v join ov.events_raw e on e.event_id = v.event_id group by 1 order by 1`);
const ours = () => h!.su(`select e.source, v.counted, v.qualified, v.campaign_id, v.action_id from ov.visits v join ov.events_raw e on e.event_id = v.event_id where v.campaign_id is not null order by 1, 2`);
const results = () => h!.deps.db.tx("ov_learning", (c) => loadResults(c, h!.clock.now(), ["simulated"], () => 12, true, 30));
const split = (period: "24h" | "7d" | "30d" = "7d") => h!.deps.db.tx("ov_app", (c) => trafficSplit(c, h!.clock.now(), period));
const gaps = () => h!.deps.db.tx("ov_app", (c) => matomoGaps(c));

/** A world with nothing connected yet, the vault, and an operator who can connect Matomo from the Accounts screen. */
async function connected() {
  const w = await world({ account: false });
  const store = memorySecretStore();
  const logs: string[] = [];
  const log = (event: string, detail?: Record<string, unknown>) => void logs.push(`${event} ${JSON.stringify(detail ?? {})}`);
  const x: ConnectContext = { db: h!.deps.db, clock: h!.clock, store, fetch: w.router.fetch, env: { OV_HOST_MATOMO: `https://${w.matomo.host}` }, envClass: "other", target: "emulator", log };
  const id = (await h!.su(`insert into ov.users (email, display_name) values ('op@example.test', 'Operator') returning id`))[0].id;
  await h!.su(`insert into ov.user_roles (user_id, role) values ($1, 'operator')`, [id]);
  const operator: WebSession = (await resolveSession(h!.deps.db, { authUserId: "op", email: "op@example.test", aal: "aal1" }))!;
  return { ...w, store, logs, x, operator };
}

/**
 * No gap may ever tell anyone to add a second tracker, a second Matomo or a second analytics property, and no step may
 * send a developer to another analytics product. (A reason may name another connected source as its evidence.)
 */
const SECOND_TRACKER = /\b(second|another|additional|new|separate|extra|duplicate) (matomo |analytics |tracking )?(tracking (script|code|tag|snippet)|tracker|installation|analytics (account|property|tool)|property|website)\b|install (a|the) (matomo )?tracking/i;
const OTHER_PRODUCT = /google analytics|\bgtag\b|tag manager|clicky/i;
const fixesOnlyTheExistingMatomo = (g: { title: string; why: string; instructions: string[]; verify: string }) => {
  expect(`${g.title} ${g.why} ${g.instructions.join(" ")} ${g.verify}`).not.toMatch(SECOND_TRACKER);
  expect(`${g.title} ${g.instructions.join(" ")} ${g.verify}`).not.toMatch(OTHER_PRODUCT);
  expect(g.instructions.length).toBeGreaterThan(0);
};

describe("Matomo is the primary visits source, and each real visit counts once", () => {
  it("Matomo and Google Analytics report the same days: counted once, from Matomo; Google Analytics keeps its total; learning reads the one visit; a replay changes nothing", async () => {
    const { matomo, ga4 } = await world({ ga4: true });
    const p = await post({ at: ago(3 * DAY) });
    // 3 January (a finished day in New York): one visit through Overvoid's link and four ordinary ones. 2 January: two.
    through(matomo, "2027-01-03", p.link!);
    ordinary(matomo, "2027-01-03", 4);
    ordinary(matomo, "2027-01-02", 2);
    // Google Analytics saw the same seven visits.
    ga4Row(ga4, "2027-01-03", p.link!, 1);
    ga4Row(ga4, "2027-01-03", "https://legiit.com/", 4);
    ga4Row(ga4, "2027-01-02", "https://legiit.com/", 2);

    const first = await collect();
    expect(first).toMatchObject({ sources: 2, visits: 14 });

    const check = async () => {
      // Both sources' records are kept; only Matomo's are counted.
      expect(await bySource()).toEqual([{ source: GA4, n: 7, counted: 0 }, { source: MATOMO, n: 7, counted: 7 }]);
      // The visit through the link is Overvoid's, once; no ordinary visit is.
      expect(await ours()).toEqual([
        { source: GA4, counted: false, qualified: true, campaign_id: p.wo, action_id: p.action },
        { source: MATOMO, counted: true, qualified: true, campaign_id: p.wo, action_id: p.action },
      ]);
      expect(await h!.su(`select count(*)::int as n from ov.visits where counted and action_id is not null`)).toEqual([{ n: 1 }]);
      expect(await h!.su(`select count(*)::int as n from ov.visits v join ov.events_raw e on e.event_id = v.event_id where e.source = $1 and v.campaign_id is null and (v.action_id is not null or v.measurable or v.qualified)`, [MATOMO])).toEqual([{ n: 0 }]);
      const report = (await h!.deps.db.tx("ov_app", (c) => periodSummary(c, ago(7 * DAY), h!.clock.now()))).visits as any;
      expect(report.bySource).toEqual([
        { site: "legiit.com", source: GA4, visits: 7, qualified: 7, counted: 0, countedQualified: 0 },
        { site: "legiit.com", source: MATOMO, visits: 7, qualified: 1, counted: 7, countedQualified: 1 },
      ]);
      // Learning reads the post's one visit, not two.
      const r = (await results()).find((x) => x.actionId === p.action)!;
      expect(r.metrics).toMatchObject({ visits: 1, qualified_visits: 1 });
    };
    await check();
    expect(await h!.deps.db.tx("ov_app", async (c) => precedenceFor(await loadChoices(c), "legiit.com", h!.clock.now(), "other"))).toEqual([MATOMO, "tag", "clicky.visitors.read", GA4]);

    // The same days are read again (both sources re-read their trailing days): nothing is added or recounted.
    const again = await collect();
    expect(again).toMatchObject({ visits: 0 });
    await check();

    // The Results figures: seven visits to the site, one of them Overvoid's, each said to come from Matomo.
    const s = await split();
    expect(s.period).toMatchObject({ byDay: true, zone: "America/New_York", days: ["2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03", "2027-01-04"] });
    expect(s.period.note).toMatch(/^Matomo reports whole days in the site's time zone \(America\/New_York\), so this period is 7 calendar days: December 29 to January 4\./);
    expect(s.site).toMatchObject({ visits: 7, source: "Matomo", why: null });
    expect(s.site.sources).toEqual([{ source: MATOMO, name: "Matomo", visits: 7, counted: 7 }, { source: GA4, name: "Google Analytics", visits: 7, counted: 0 }]);
    expect(s.overvoid).toMatchObject({ visits: 1, qualified: 1, source: "Matomo", why: null, delivered: 1, links: 1, markedNotCredited: 0 });
    expect(s.overvoid.families).toEqual([{ family: "09-organic-social", name: "Organic social", visits: 1, qualified: 1 }]);
    expect(s.overvoid.pieces).toEqual([{ id: p.wo, angle: "How to brief an SEO provider", channel: "x", family: "09-organic-social", visits: 1, qualified: 1 }]);
    // One point per day: a day before the first counted visit is a gap, never a zero. The piece went out at 07:00 on
    // 1 January in New York, so that is the day its delivery is shown on.
    expect(s.days).toEqual([
      { day: "2026-12-29", site: null, overvoid: null, delivered: 0 }, { day: "2026-12-30", site: null, overvoid: null, delivered: 0 }, { day: "2026-12-31", site: null, overvoid: null, delivered: 0 }, { day: "2027-01-01", site: null, overvoid: null, delivered: 1 },
      { day: "2027-01-02", site: 2, overvoid: 0, delivered: 0 }, { day: "2027-01-03", site: 5, overvoid: 1, delivered: 0 }, { day: "2027-01-04", site: 0, overvoid: 0, delivered: 0 },
    ]);
    // Records with their own time belong to the period from the start of its first day in the site's time zone.
    expect(s.period.after).toBe("2026-12-29T04:59:59.999Z");
    // Where they went: only the visit through the link could be judged, because Matomo reports the rest as totals.
    expect(s.site.destinations).toEqual([
      { group: "legiit_com", visits: 7, fresh: 0, returning: 0, measurable: 1, qualified: 1, filtered: 0, why: null },
      expect.objectContaining({ group: "legiit_leads", visits: 0, measurable: 0, qualified: 0, filtered: 0, why: expect.stringMatching(/no analytics source has reported a visit to this destination/) }),
      expect.objectContaining({ group: "other", visits: 0, why: expect.stringMatching(/no analytics source has reported a visit to this destination/) }),
    ]);
    // The seven days before were not measured, so there is nothing fair to compare with.
    expect(s.site.previous).toBeNull();
    // The Overview's figures keep the two apart as well, and say which days they cover.
    const f = await h!.deps.db.tx("ov_app", (c) => figures(c, h!.clock.now(), "7d"));
    expect(f.siteTraffic).toMatchObject({ value: 7, source: "Matomo", period: "Last 7 days, today included" });
    expect(f.overvoidVisits).toMatchObject({ value: 1, qualified: 1, source: "Matomo" });
    // The old field is unchanged: every counted visit in the exact last 7 days.
    expect(f.visits).toEqual({ value: 7, qualified: 1, why: null });
  });

  it("a visit is Overvoid's only when its landing address carries ov_c for a delivered piece", async () => {
    const { matomo } = await world();
    const p = await post({ at: ago(3 * DAY) });
    through(matomo, "2027-01-03", p.link!);
    // Says utm_source=overvoid but carries no ov_c: not Overvoid's.
    through(matomo, "2027-01-03", "https://legiit.com/pricing?utm_source=overvoid&utm_medium=x&utm_campaign=09-organic-social");
    // Carries an ov_c that matches no piece Overvoid delivered: kept apart, credited to nothing.
    through(matomo, "2027-01-03", "https://legiit.com/categories/seo?ov_c=11111111-2222-4333-8444-555555555555");
    ordinary(matomo, "2027-01-03", 3);
    await collect();

    expect(await h!.su(`select count(*)::int as n, count(*) filter (where action_id is not null)::int as credited, count(*) filter (where campaign_id is not null)::int as marked from ov.visits where counted`)).toEqual([{ n: 6, credited: 1, marked: 2 }]);
    expect(await h!.su(`select action_id from ov.visits where campaign_id = $1`, [p.wo])).toEqual([{ action_id: p.action }]);
    const s = await split();
    expect(s.site.visits).toBe(6);
    expect(s.overvoid).toMatchObject({ visits: 1, markedNotCredited: 1, piecesTotal: 1 });
    expect((await h!.deps.db.tx("ov_app", (c) => figures(c, h!.clock.now(), "7d"))).overvoidVisits.value).toBe(1);
  });
});

describe("Matomo counts as the primary source only once it is verified to see Overvoid's links", () => {
  it("until then Google Analytics keeps counting, today included, with its attribution; the first visit through a link makes Matomo the counted source", async () => {
    const { matomo, ga4 } = await world({ ga4: true, account: false });
    const p = await post({ at: ago(3 * DAY) });
    // Google Analytics already reports the site, a visit through Overvoid's link today among them.
    ga4Row(ga4, "2027-01-03", "https://legiit.com/", 4);
    ga4Row(ga4, "2027-01-04", p.link!, 1);
    ga4Row(ga4, "2027-01-04", "https://legiit.com/", 2);
    await collect();
    // Matomo is connected afterwards. It has the ordinary visits, but the visit through the link reached it without
    // its marker.
    await matomoAccount();
    ordinary(matomo, "2027-01-02", 3);
    ordinary(matomo, "2027-01-03", 4);
    ordinary(matomo, "2027-01-04", 3);
    await collect();
    // Today and yesterday are left to Google Analytics, which is still filling them in.
    expect((await h!.deps.db.tx("ov_app", (c) => matomoState(c))).facts).toMatchObject({ markerSeen: false, heldFrom: "2027-01-03" });
    await collect();

    // Google Analytics counts every day it covers, today included, and its attributed visit is counted.
    const before = await bySource();
    expect(before.find((r) => r.source === GA4)).toEqual({ source: GA4, n: 7, counted: 7 });
    expect(await h!.su(`select e.source from ov.visits v join ov.events_raw e on e.event_id = v.event_id where v.counted and v.action_id = $1`, [p.action])).toEqual([{ source: GA4 }]);
    expect(await h!.su(`select count(*)::int as n from ov.visit_coverage where source = $1`, [MATOMO])).toEqual([{ n: 0 }]);
    // On a day Google Analytics covers, nothing of Matomo's is counted: no visit is counted twice.
    expect(await h!.su(`select count(*)::int as n from ov.visits v join ov.events_raw e on e.event_id = v.event_id where e.source = $1 and v.counted and v.occurred_at >= '2027-01-03'`, [MATOMO])).toEqual([{ n: 0 }]);
    const state = await h!.deps.db.tx("ov_app", (c) => matomoState(c));
    expect(state.facts).toMatchObject({ markerSeen: false, covered: false });
    // The gap is named for a developer: another source saw visits through the links, Matomo saw none with the marker.
    const g = await gaps();
    expect(g.map((x) => x.code)).toEqual(["marker_lost"]);
    expect(g[0]!.why).toMatch(/Google Analytics recorded 1 visit through Overvoid's links, but Matomo recorded no landing address containing ov_c=/);
    // The steps look at the tracking code that is already on the site: setCustomUrl, redirects, excluded parameters.
    expect(g[0]!.instructions.join(" ")).toMatch(/the Matomo tracking code that is already on Legiit's pages.*setCustomUrl/);
    fixesOnlyTheExistingMatomo(g[0]!);
    const s1 = await split("24h");
    expect(s1.site.source).toBe("Google Analytics");
    expect(s1.overvoid).toMatchObject({ visits: 1, source: "Google Analytics" });

    // The site is fixed: Matomo now records the landing address with its marker.
    through(matomo, "2027-01-04", p.link!);
    await collect();
    expect((await h!.deps.db.tx("ov_app", (c) => matomoState(c))).facts).toMatchObject({ markerSeen: true, covered: true, heldFrom: null });
    expect(await gaps()).toEqual([]);
    // Matomo is now the counted source on the days it covers, and Google Analytics is set aside there: one count.
    const after = await bySource();
    expect(after.find((r) => r.source === GA4)).toEqual({ source: GA4, n: 7, counted: 0 });
    expect(after.find((r) => r.source === MATOMO)).toEqual({ source: MATOMO, n: 11, counted: 11 });
    expect(await h!.su(`select e.source from ov.visits v join ov.events_raw e on e.event_id = v.event_id where v.counted and v.action_id = $1`, [p.action])).toEqual([{ source: MATOMO }]);
    const s2 = await split("24h");
    expect(s2.site).toMatchObject({ visits: 8, source: "Matomo" }); // 3 and 4 January: four, then three and the one through the link
    expect(s2.overvoid).toMatchObject({ visits: 1, source: "Matomo" });
  });

  it("alone and not yet verified, Matomo's site traffic is shown and Overvoid's visits read unknown, never zero", async () => {
    const { matomo } = await world();
    ordinary(matomo, "2027-01-03", 5);
    ordinary(matomo, "2027-01-04", 2);
    await collect();
    // Nothing published yet: the honest empty state, a real zero.
    const empty = await split("24h");
    expect(empty.site).toMatchObject({ visits: 7, source: "Matomo" });
    expect(empty.overvoid).toMatchObject({ visits: 0, why: null, note: "Nothing Overvoid made has been published yet, so no visit can be attributed to it." });
    // With nothing published there is no order to attribute either: a real zero, not an unknown.
    expect(empty.conversions.overvoid).toMatchObject({ orders: 0, revenue: 0, why: null });
    // Matomo's totals for Legiit.com were reported, so that destination is not said to be unmeasured. The destinations
    // nothing has reported stay unknown, with the reason.
    expect(empty.site.destinations.map((d) => [d.group, d.visits, d.why === null])).toEqual([["legiit_com", 7, true], ["legiit_leads", 0, false], ["other", 0, false]]);
    expect(empty.unknown.map((u) => u.what)).toEqual(["Visits to Legiit Leads", "Visits to other destinations", "How many of the site's visits were qualified", "Whether visitors were new or returning", "How long one-page visits lasted"]);
    expect(await gaps()).toEqual([]);

    // A piece with a tracked link is published. Matomo has still never recorded a visit through a link.
    await post({ at: ago(2 * HOUR) });
    const waiting = await split("24h");
    expect(waiting.overvoid.visits).toBeNull();
    expect(waiting.overvoid.why).toMatch(/^Matomo has not yet recorded a visit through one of Overvoid's links, so it is not yet known whether it can see them\./);
    expect(waiting.unknown.map((u) => u.what)).toContain("Visits through Overvoid's links");
    // Orders from that work are unknown for the same reason, and said so.
    expect(waiting.conversions.overvoid).toMatchObject({ orders: null, revenue: null });
    expect(waiting.conversions.overvoid.why).toMatch(/^Matomo has not yet recorded a visit through one of Overvoid's links/);
    expect(waiting.unknown.map((u) => u.what)).toContain("Orders and revenue from Overvoid's work");
    const g = await gaps();
    expect(g.map((x) => x.code)).toEqual(["marker_unverified"]);
    expect(g[0]!.why).toMatch(/^1 published piece carries a tracked link, and Matomo's report of landing addresses containing ov_c= is still empty\./);
    expect(g[0]!.instructions.join(" ")).toMatch(/open the Entry pages report \(under Behaviour\) and search for ov_c/);
    fixesOnlyTheExistingMatomo(g[0]!);
    // Existing site traffic is never presented as Overvoid's.
    expect(waiting.site.visits).toBe(7);
    expect(waiting.overvoid.pieces).toEqual([]);
  });
});

describe("an unverified Matomo beside another source", () => {
  const perDay = (site = "legiit.com") =>
    h!.su<{ day: string; source: string; n: number; counted: number; ours: number }>(
      `select to_char(v.occurred_at at time zone 'UTC', 'MM-DD') as day, e.source, count(*)::int as n, count(*) filter (where v.counted)::int as counted, count(*) filter (where v.counted and v.action_id is not null)::int as ours
         from ov.visits v join ov.events_raw e on e.event_id = v.event_id where v.site = $1 group by 1, 2 order by 1, 2`,
      [site],
    );
  /** No day of the site is counted from two sources, and the counted total is the given number of real visits. */
  const countedOnce = async (real: number, site = "legiit.com") => {
    const rows = await perDay(site);
    for (const day of new Set(rows.map((r) => r.day))) expect(rows.filter((r) => r.day === day && r.counted > 0).length, `sources counted on ${day}`).toBeLessThanOrEqual(1);
    expect(rows.reduce((a, r) => a + r.counted, 0)).toBe(real);
    return rows;
  };

  it("Matomo first, alone: when Google Analytics starts reporting the same site no visit is counted twice, and once its day is finished Google Analytics counts it", async () => {
    const { matomo, ga4 } = await world({ ga4: true });
    const p = await post({ at: ago(3 * DAY) });
    await h!.su(`update ov.grants set revoked_at = $1 where account_id = 'ga-legiit'`, [h!.clock.now()]);
    // Seven real visits: four yesterday, three today, one of today's through Overvoid's link. Matomo records the
    // ordinary ones; the one through the link reaches it without its marker.
    ordinary(matomo, "2027-01-03", 4);
    ordinary(matomo, "2027-01-04", 3);
    await collect();
    expect(await countedOnce(7)).toEqual([{ day: "01-03", source: MATOMO, n: 4, counted: 4, ours: 0 }, { day: "01-04", source: MATOMO, n: 3, counted: 3, ours: 0 }]);

    // Google Analytics is connected and reports the same seven visits.
    await h!.su(`update ov.grants set revoked_at = null where account_id = 'ga-legiit'`);
    ga4Row(ga4, "2027-01-03", "https://legiit.com/", 4);
    ga4Row(ga4, "2027-01-04", p.link!, 1);
    ga4Row(ga4, "2027-01-04", "https://legiit.com/", 2);
    await collect();
    await collect();
    // The finished day is Google Analytics' at once. Today stays Matomo's for the rest of the day: seven, never ten.
    expect(await countedOnce(7)).toEqual([
      { day: "01-03", source: GA4, n: 4, counted: 4, ours: 0 }, { day: "01-03", source: MATOMO, n: 4, counted: 0, ours: 0 },
      { day: "01-04", source: GA4, n: 3, counted: 0, ours: 0 }, { day: "01-04", source: MATOMO, n: 3, counted: 3, ours: 0 },
    ]);

    // The next day Google Analytics has covered the whole of 4 January, and its visit through the link is counted.
    h!.clock.advance(24 * 3600);
    await collect();
    expect(await countedOnce(7)).toEqual([
      { day: "01-03", source: GA4, n: 4, counted: 4, ours: 0 }, { day: "01-03", source: MATOMO, n: 4, counted: 0, ours: 0 },
      { day: "01-04", source: GA4, n: 3, counted: 3, ours: 1 }, { day: "01-04", source: MATOMO, n: 3, counted: 0, ours: 0 },
    ]);
    expect((await h!.deps.db.tx("ov_app", (c) => matomoState(c))).facts).toMatchObject({ markerSeen: false, heldFrom: "2027-01-04" });
  });

  it("when the other source stops reporting, Matomo's newest days are written again", async () => {
    const { matomo, ga4 } = await world({ ga4: true, account: false });
    ga4Row(ga4, "2027-01-03", "https://legiit.com/", 4);
    await collect();
    await matomoAccount();
    ordinary(matomo, "2027-01-02", 2);
    ordinary(matomo, "2027-01-03", 4);
    ordinary(matomo, "2027-01-04", 3);
    await collect();
    expect((await h!.deps.db.tx("ov_app", (c) => matomoState(c))).facts).toMatchObject({ heldFrom: "2027-01-03" });
    expect((await perDay()).filter((r) => r.source === MATOMO).map((r) => r.day)).toEqual(["01-02"]);

    // Google Analytics is disconnected. Three days later nothing else has covered the site for more than two days.
    await h!.su(`update ov.grants set revoked_at = $1 where account_id = 'ga-legiit'`, [h!.clock.now()]);
    h!.clock.advance(3 * 24 * 3600);
    ordinary(matomo, "2027-01-07", 5);
    await collect();
    expect((await h!.deps.db.tx("ov_app", (c) => matomoState(c))).facts).toMatchObject({ markerSeen: false, heldFrom: null });
    const rows = await perDay();
    // The days held back earlier and today are all there now, and the days nothing else covers count from Matomo.
    expect(rows.filter((r) => r.source === MATOMO).map((r) => [r.day, r.n, r.counted])).toEqual([["01-02", 2, 0], ["01-03", 4, 0], ["01-04", 3, 3], ["01-07", 5, 5]]);
    expect(rows.filter((r) => r.source === GA4).map((r) => [r.day, r.n, r.counted])).toEqual([["01-03", 4, 4]]);
    const s = await split("24h");
    expect(s.site).toMatchObject({ visits: 5, source: "Matomo" });
  });

  it("a source that covers another site holds nothing back", async () => {
    const { matomo, ga4 } = await world({ ga4: true, account: false });
    // Google Analytics measures Legiit Leads only.
    ga4Row(ga4, "2027-01-03", "https://legiitleads.com/", 2);
    ga4Row(ga4, "2027-01-04", "https://legiitleads.com/", 1);
    await collect();
    await matomoAccount();
    ordinary(matomo, "2027-01-02", 2);
    ordinary(matomo, "2027-01-04", 3);
    // Before Matomo's first visits its site is not known, so the first read is careful; the next one is not.
    await collect();
    await collect();
    expect((await h!.deps.db.tx("ov_app", (c) => matomoState(c))).facts).toMatchObject({ markerSeen: false, heldFrom: null });
    // Each site is counted from the source that measures it: five visits to Legiit.com, three to Legiit Leads.
    expect(await countedOnce(5)).toEqual([{ day: "01-02", source: MATOMO, n: 2, counted: 2, ours: 0 }, { day: "01-04", source: MATOMO, n: 3, counted: 3, ours: 0 }]);
    expect(await countedOnce(3, "legiitleads.com")).toEqual([{ day: "01-03", source: GA4, n: 2, counted: 2, ours: 0 }, { day: "01-04", source: GA4, n: 1, counted: 1, ours: 0 }]);
    const s = await split("24h");
    expect(s.site.destinations.map((d) => [d.group, d.visits])).toEqual([["legiit_com", 3], ["legiit_leads", 3], ["other", 0]]);
  });
});

describe("Matomo's goals and orders", () => {
  it("an order counts; seller and unclear sign-ups are stored as not counted with the reason and never reach outcomes or learning", async () => {
    const { matomo } = await world();
    matomo.addGoal("1", { idGoal: 3, name: "Order completed" });
    matomo.addGoal("1", { idGoal: 4, name: "Seller sign-up" });
    matomo.addGoal("1", { idGoal: 5, name: "Newsletter sign-up" });
    matomo.addGoal("1", { idGoal: 6, name: "First service listed" });
    const p = await post({ at: ago(3 * DAY) });
    // Through Overvoid's link: an order worth 49.50, and the visitor also signed up.
    through(matomo, "2027-01-03", p.link!, { conversions: [{ idGoal: 3 }, { idGoal: 5 }, { idGoal: "ecommerceOrder", revenue: 49.5 }] });
    // Existing business, nothing to do with Overvoid: an order worth 120, a seller sign-up and a first listing.
    matomo.seed({ idSite: "1", day: "2027-01-03", entryUrl: "https://legiit.com/sell", durationSeconds: 200, actions: 7, visitorType: "new", conversions: [{ idGoal: 4 }, { idGoal: 6 }, { idGoal: "ecommerceOrder", revenue: 120 }] });
    ordinary(matomo, "2027-01-03", 2);
    const res = await collect();
    expect(res.goalDays).toBeGreaterThan(0);

    const day = (scope: string, goal: string) => h!.su(`select goal_name, counted, reason, conversions, revenue::float8 as revenue, currency, rule_version, action_id, campaign_id from ov.goal_days where day = '2027-01-03' and scope = $1 and goal = $2`, [scope, goal]);
    expect(await day("site", "ecommerceOrder")).toEqual([{ goal_name: "Ecommerce orders", counted: true, reason: "", conversions: 2, revenue: 169.5, currency: "USD", rule_version: GOAL_RULE_VERSION, action_id: null, campaign_id: "" }]);
    expect(await day("site", "3")).toMatchObject([{ goal_name: "Order completed", counted: true, conversions: 1 }]);
    expect(await day("site", "4")).toMatchObject([{ goal_name: "Seller sign-up", counted: false, conversions: 1 }]);
    expect((await day("site", "4"))[0].reason).toMatch(/never counted as results/);
    expect(await day("site", "5")).toMatchObject([{ goal_name: "Newsletter sign-up", counted: false, conversions: 1 }]);
    expect((await day("site", "5"))[0].reason).toMatch(/registrations of unclear type are never counted as results/);
    expect(await day("site", "6")).toMatchObject([{ goal_name: "First service listed", counted: false, conversions: 1 }]);
    // Only the order in the visit that carried the marker is Overvoid's, and it is credited to the piece.
    expect(await day("overvoid", "ecommerceOrder")).toMatchObject([{ counted: true, conversions: 1, revenue: 49.5, action_id: null }]);
    expect(await day("work", "ecommerceOrder")).toMatchObject([{ counted: true, conversions: 1, revenue: 49.5, action_id: p.action, campaign_id: p.wo }]);
    expect(await day("work", "5")).toMatchObject([{ counted: false, conversions: 1, action_id: p.action }]);
    // Nothing became an outcome, and no not-counted goal is anywhere a result is read from.
    expect(await h!.su(`select count(*)::int as n from ov.outcomes`)).toEqual([{ n: 0 }]);
    expect(await h!.su(`select count(*)::int as n from ov.goal_days where not counted and reason = ''`)).toEqual([{ n: 0 }]);
    const r = (await results()).find((x) => x.actionId === p.action)!;
    expect(r.metrics).toMatchObject({ visits: 1, registrations: 0 });
    expect(JSON.stringify(r)).not.toMatch(/sign-up|listed|goal/i);

    const s = await split();
    expect(s.conversions).toMatchObject({ source: "Matomo", why: null, currency: "USD" });
    // The whole site (existing business activity) and Overvoid's part of it, kept apart.
    expect(s.conversions.site).toMatchObject({ orders: 2, revenue: 169.5, why: null });
    expect(s.conversions.site.goals.map((x) => [x.name, x.conversions])).toEqual([["Ecommerce orders", 2], ["Order completed", 1]]);
    expect(s.conversions.overvoid).toMatchObject({ orders: 1, revenue: 49.5, why: null, marked: { orders: 1, revenue: 49.5 } });
    expect(s.conversions.overvoid.goals.map((x) => [x.name, x.conversions])).toEqual([["Order completed", 1]]);
    expect(s.conversions.overvoid.families).toEqual([{ family: "09-organic-social", name: "Organic social", orders: 1, revenue: 49.5, others: 1 }]);
    expect(s.conversions.overvoid.pieces).toEqual([{ id: p.wo, angle: "How to brief an SEO provider", channel: "x", orders: 1, revenue: 49.5, others: 1 }]);
    // The goals that never count are listed apart, each with its reason, and are in no total.
    expect(s.conversions.notCounted.map((x) => [x.name, x.site, x.overvoid])).toEqual([["Seller sign-up", 1, 0], ["Newsletter sign-up", 1, 1], ["First service listed", 1, 0]]);
    expect(s.conversions.notCounted.every((x) => x.reason.length > 20)).toBe(true);

    // A replay stores nothing twice.
    const rows = (await h!.su(`select count(*)::int as n from ov.goal_days`))[0].n;
    await collect();
    expect((await h!.su(`select count(*)::int as n from ov.goal_days`))[0].n).toBe(rows);
  });

  it("with ecommerce off and no goal, conversions read unknown with the reason and the gap carries developer steps", async () => {
    const { matomo } = await world();
    matomo.sites.get("1")!.ecommerce = false;
    const p = await post({ at: ago(3 * DAY) });
    through(matomo, "2027-01-03", p.link!);
    ordinary(matomo, "2027-01-03", 2);
    await collect();
    const s = await split();
    expect(s.site.visits).toBe(3);
    expect(s.overvoid.visits).toBe(1);
    expect(s.conversions).toMatchObject({ source: null, site: { orders: null, revenue: null }, overvoid: { orders: null, revenue: null } });
    expect(s.conversions.why).toMatch(/Ecommerce tracking is off in Matomo and no goal is defined/);
    expect(s.unknown.map((u) => u.what)).toContain("Orders and revenue");
    const g = await gaps();
    expect(g.map((x) => x.code)).toEqual(["ecommerce_off", "no_goals"]);
    expect(g[0]!.instructions.join(" ")).toMatch(/trackEcommerceOrder/);
    // Every fix is in the Matomo that already exists: no second tracker or analytics property is ever suggested.
    for (const x of g) fixesOnlyTheExistingMatomo(x);
  });
});

describe("migration 0054 on a database that already holds the precedence", () => {
  it("records a new version with Matomo first for every current scope, keeps the rest of the order, and does it once", async () => {
    await world({ account: false });
    const sql = readFileSync(join(__dirname, "..", "..", "supabase", "migrations", "0054_matomo.sql"), "utf8");
    // The production database as it was before this release: the old order, and a site-scoped record beside it.
    await h!.su(`update ov.operating_choices set value = '["tag","clicky.visitors.read","ga4.sessions.read"]'::jsonb, rationale = 'before' where key = $1 and scope = 'global' and superseded_at is null`, [PRECEDENCE_KEY]);
    await h!.su(
      `insert into ov.operating_choices (key, scope, version, value, unit, status, basis, rationale, method, change_trigger, uncertainty, applicability, evidence_class, created_by)
       select key, 'site:legiitleads.com', 1, '["ga4.sessions.read","tag"]'::jsonb, unit, status, basis, 'before', method, change_trigger, uncertainty, applicability, evidence_class, 'fixture' from ov.operating_choices where key = $1 and scope = 'global' and superseded_at is null`,
      [PRECEDENCE_KEY],
    );
    const current = () => h!.su(`select scope, version, value, created_by from ov.operating_choices where key = $1 and superseded_at is null order by scope`, [PRECEDENCE_KEY]);

    await h!.t.su.query(sql);
    expect(await current()).toEqual([
      { scope: "global", version: 2, value: [MATOMO, "tag", "clicky.visitors.read", GA4], created_by: "migration 0054 (owner instruction 2026-12-25)" },
      { scope: "site:legiitleads.com", version: 2, value: [MATOMO, GA4, "tag"], created_by: "migration 0054 (owner instruction 2026-12-25)" },
    ]);
    // The earlier versions are kept, superseded, and the new one records the owner's sentence as its basis.
    expect(await h!.su(`select scope, version from ov.operating_choices where key = $1 and superseded_at is not null order by scope`, [PRECEDENCE_KEY])).toEqual([{ scope: "global", version: 1 }, { scope: "site:legiitleads.com", version: 1 }]);
    const [v2] = await h!.su(`select rationale from ov.operating_choices where key = $1 and scope = 'global' and version = 2`, [PRECEDENCE_KEY]);
    expect(v2.rationale).toContain(`"Once connected and verified, use Matomo as the primary website analytics source."`);

    // Applied again it changes nothing.
    await h!.t.su.query(sql);
    expect((await current()).map((r) => r.version)).toEqual([2, 2]);
    expect(await h!.su(`select count(*)::int as n from ov.operating_choices where key = $1`, [PRECEDENCE_KEY])).toEqual([{ n: 4 }]);
    expect(await h!.deps.db.tx("ov_app", async (c) => precedenceFor(await loadChoices(c), "legiit.com", h!.clock.now(), "other"))).toEqual([MATOMO, "tag", "clicky.visitors.read", GA4]);
    expect(await h!.deps.db.tx("ov_app", async (c) => precedenceFor(await loadChoices(c), "legiitleads.com", h!.clock.now(), "other"))).toEqual([MATOMO, GA4, "tag"]);
  });
});

describe("the reporting period", () => {
  const window = (key: "24h" | "7d" | "30d") => h!.deps.db.tx("ov_app", (c) => visitWindow(c, h!.clock.now(), key, PERIODS[key]));
  /** A visit as a source that times each visit stores it (fixture rows, written as the installer). */
  const timed = async (at: Date, o: { source?: string; counted?: boolean; filter?: string } = {}) => {
    const id = `fixture:${o.source ?? "tag"}:${at.toISOString()}:${++serial}`;
    await h!.su(`insert into ov.events_raw (event_id, source, received_at, payload) values ($1, $2, $3, $4)`, [id, o.source ?? "tag", at, { externalId: id, kind: "session", meta: { eventId: id } }]);
    await h!.su(
      `insert into ov.visits (event_id, occurred_at, measurable, qualified, destination_group, visitor_status, metric_version, evidence_class, site, counted, filter_reason) values ($1, $2, true, $5, 'legiit_com', 'unknown', 1, 'simulated', 'legiit.com', $3, $4)`,
      [id, at, o.counted !== false, o.filter ?? null, !o.filter],
    );
  };

  /** The record the tag's own job leaves once it has processed events: the tag is a working tracking source. */
  const tagSeen = () => h!.su(`insert into ov.capability_status (operation, account_id, status, last_check_at) values ('tag.events', '*', 'tested_in_sandbox', $1)`, [h!.clock.now()]);

  it("a source that reports whole days: the period is calendar days in the site's time zone, named, and said not to be final", async () => {
    const { matomo } = await world();
    const p = await post({ at: ago(5 * DAY) });
    through(matomo, "2027-01-02", p.link!);
    ordinary(matomo, "2027-01-02", 5);
    ordinary(matomo, "2027-01-03", 4);
    ordinary(matomo, "2027-01-04", 2);
    await collect();
    expect(await window("24h")).toMatchObject({ byDay: true, zone: "America/New_York", label: "Yesterday and today so far", days: ["2027-01-03", "2027-01-04"] });
    expect((await window("24h")).note).toBe("Matomo reports whole days in the site's time zone (America/New_York), so this period is 2 calendar days: January 3 to January 4. Today is not over and the latest days can still be corrected, so the newest figures are not final.");
    const month = await window("30d");
    expect(month).toMatchObject({ byDay: true, label: "Last 30 days, today included" });
    expect([month.days.length, month.days[0], month.days[29]]).toEqual([30, "2026-12-06", "2027-01-04"]);
    expect((await split("24h")).site.visits).toBe(6);
    expect((await split("7d")).site.visits).toBe(12);
    expect((await split("7d")).overvoid.visits).toBe(1);

    // 22:00 on 4 January in New York is already 5 January in UTC. The site's day is still the 4th, so the period is
    // still 3 and 4 January, and the visits dated on those days are all in it.
    h!.clock.advance(15 * 3600);
    expect(h!.clock.now().toISOString()).toBe("2027-01-05T03:00:00.000Z");
    const late = await split("24h");
    expect(late.period).toMatchObject({ byDay: true, days: ["2027-01-03", "2027-01-04"] });
    expect(late.site.visits).toBe(6);
    const f = await h!.deps.db.tx("ov_app", (c) => figures(c, h!.clock.now(), "24h"));
    expect(f.siteTraffic).toMatchObject({ value: 6, source: "Matomo", period: "Yesterday and today so far" });
    expect(f.siteTraffic.note).toMatch(/2 calendar days: January 3 to January 4/);
    // The old field still reads the exact last 24 hours, where none of these day-dated visits falls.
    expect(f.visits.value).toBe(0);
  });

  it("a source that times each visit keeps the exact period", async () => {
    await world({ account: false });
    await tagSeen();
    await timed(ago(2 * HOUR));
    await timed(ago(30 * HOUR));
    await timed(ago(3 * DAY));
    const w = await window("24h");
    expect(w).toMatchObject({ byDay: false, zone: null, days: [], note: null, label: "Last 24 hours" });
    expect([w.from.toISOString(), w.to.toISOString()]).toEqual(["2027-01-03T12:00:00.000Z", "2027-01-04T12:00:00.000Z"]);
    const s = await split("24h");
    expect(s.period).toMatchObject({ byDay: false, label: "Last 24 hours", note: null, after: "2027-01-03T12:00:00.000Z" });
    expect(s.site.sources).toEqual([{ source: "tag", name: "Legiit's tracking tag", visits: 1, counted: 1 }]);
    expect(s.days).toBeNull();
    // The 24 hours before were measured (the first visit is older than that), and hold the visit of 30 hours ago.
    expect(s.site.previous).toEqual({ visits: 1, days: null });
    const week = await split("7d");
    expect(week.site.sources).toEqual([{ source: "tag", name: "Legiit's tracking tag", visits: 3, counted: 3 }]);
    // The 7 days before that began before the first visit was ever recorded: no comparison.
    expect(week.site.previous).toBeNull();
    // A visit left out as a bot is in no figure, and is shown as left out.
    await timed(ago(3 * HOUR), { filter: "bot" });
    const again = await split("24h");
    expect(again.site.visits).toBe(1);
    expect(again.site.destinations[0]).toMatchObject({ group: "legiit_com", visits: 1, fresh: 0, returning: 0, measurable: 1, qualified: 1, filtered: 1 });
  });

  it("the time before is compared only where it was measured throughout, and whole days are compared with whole days", async () => {
    const { matomo } = await world();
    ordinary(matomo, "2026-12-31", 3);
    ordinary(matomo, "2027-01-01", 2);
    ordinary(matomo, "2027-01-02", 5);
    ordinary(matomo, "2027-01-03", 4);
    ordinary(matomo, "2027-01-04", 2);
    // 22:00 on 3 January in New York, which is already 4 January in UTC: the delivery belongs to the site's 3 January.
    await post({ at: new Date("2027-01-04T03:00:00.000Z") });
    await collect();
    const day = await split("24h");
    expect(day.site.visits).toBe(6);
    // Yesterday and today are compared with the two days before them, 1 and 2 January.
    expect(day.site.previous).toEqual({ visits: 7, days: 2 });
    // A piece with a link is out and Matomo has not yet shown it can see such links: Overvoid's visits are unknown
    // day by day, never drawn as zero, while the site's own totals are known.
    expect(day.days).toEqual([{ day: "2027-01-03", site: 4, overvoid: null, delivered: 1 }, { day: "2027-01-04", site: 2, overvoid: null, delivered: 0 }]);
    expect(day.site.destinations[0]).toEqual({ group: "legiit_com", visits: 6, fresh: 0, returning: 0, measurable: 0, qualified: 0, filtered: 0, why: null });
    expect(day.period.after).toBe("2027-01-03T04:59:59.999Z");
    // The seven days before 29 December were never measured.
    const week = await split("7d");
    expect(week.site.visits).toBe(16);
    expect(week.site.previous).toBeNull();
    // A confirmed outage inside the earlier days makes them unknown, so they are not compared either.
    await h!.deps.db.tx("ov_reconciler", (c) =>
      recordVisitOutage(c, { source: MATOMO, site: "legiit.com", from: new Date("2027-01-01T10:00:00.000Z"), to: new Date("2027-01-01T14:00:00.000Z"), reason: "the tracking code was off the site for four hours", confirmedBy: "test", evidenceClass: "simulated" }, h!.clock.now(), "other"),
    );
    expect((await split("24h")).site.previous).toBeNull();
  });

  it("a by-day source that is not the counted one keeps its own days beside an exact period", async () => {
    const { ga4 } = await world({ ga4: true, account: false });
    // Legiit's tag is the counted source; Google Analytics reports the same site by day and is set aside.
    await tagSeen();
    await timed(ago(2 * HOUR));
    await timed(ago(5 * HOUR));
    ga4Row(ga4, "2027-01-03", "https://legiit.com/", 4);
    ga4Row(ga4, "2027-01-04", "https://legiit.com/", 2);
    await collect();
    await h!.su(`update ov.visits v set counted = false from ov.events_raw e where e.event_id = v.event_id and e.source = $1`, [GA4]);
    const w = await window("24h");
    expect(w).toMatchObject({ byDay: false, label: "Last 24 hours", note: null });
    const s = await split("24h");
    // The counted figure is the tag's two visits in the exact period. Google Analytics' own total covers its two days.
    expect(s.site.visits).toBe(2);
    expect(s.site.source).toBe("Legiit's tracking tag");
    expect(s.site.sources).toEqual([{ source: "tag", name: "Legiit's tracking tag", visits: 2, counted: 2 }, { source: GA4, name: "Google Analytics", visits: 6, counted: 0 }]);
  });
});

describe("matomoGaps: what is genuinely missing, read from what Overvoid recorded", () => {
  it("ov_c excluded in Matomo's settings: one gap with the place to change it; nothing from Matomo is counted and the reason is said", async () => {
    const { matomo } = await world();
    matomo.sites.get("1")!.excludedParameters = "sessionid,ov_c";
    const p = await post({ at: ago(3 * DAY) });
    through(matomo, "2027-01-03", p.link!);
    ordinary(matomo, "2027-01-03", 3);
    expect(await collect()).toMatchObject({ visits: 0 });
    const g = await gaps();
    expect(g.map((x) => x.code)).toEqual(["marker_excluded"]);
    expect(g[0]!.instructions.join(" ")).toMatch(/Administration, then Websites, then Manage.*Excluded Parameters/);
    expect(g[0]!.verify).toMatch(/Check now on the Matomo card in Accounts/);
    fixesOnlyTheExistingMatomo(g[0]!);
    const s = await split();
    // Site traffic and Overvoid's visits are both unknown, each with the real reason, never zero.
    expect(s.site.visits).toBeNull();
    expect(s.site.why).toBe("Matomo is connected, but nothing from it can be counted yet. Matomo removes ov_c from page addresses, so it cannot tell which visits came through Overvoid's links. No other source measured this period.");
    expect(s.overvoid.visits).toBeNull();
    expect(s.overvoid.why).toMatch(/^Matomo removes ov_c from page addresses/);
    // The site's own orders are still read: they need no marker.
    expect(s.conversions.site).toMatchObject({ orders: 0, why: null });
    expect(s.conversions.overvoid).toMatchObject({ orders: null });
    expect(s.unknown.map((u) => u.what)).toEqual(["Visits to Legiit", "Visits through Overvoid's links", "Orders and revenue from Overvoid's work"]);
  });

  it("segments not processed on request: the three segments to save, then only the new-visitors one once two are saved", async () => {
    const { matomo } = await world();
    matomo.segments = "saved_only";
    const p = await post({ at: ago(3 * DAY) });
    through(matomo, "2027-01-03", p.link!);
    ordinary(matomo, "2027-01-03", 3);
    expect(await collect()).toMatchObject({ visits: 0 });
    const g = await gaps();
    expect(g.map((x) => x.code)).toEqual(["segments_not_processed"]);
    // Matomo's own answer is quoted, and the exact definitions are given.
    expect(g[0]!.why).toContain(`"The Segment '${SEGMENT_MARKER}' is not available`);
    expect(g[0]!.instructions.join(" ")).toContain(`${SEGMENT_MARKER} then ${SEGMENT_ENGAGED} then ${SEGMENT_MARKER};visitorType==new`);
    expect(g[0]!.instructions.join(" ")).toContain("Segmented reports are pre-processed (faster, requires cron)");
    fixesOnlyTheExistingMatomo(g[0]!);
    expect((await split()).site.why).toMatch(/^Matomo is connected, but nothing from it can be counted yet\. Matomo did not answer the report Overvoid uses to find visits through its links/);

    // A developer saves the first two. The visits arrive; new or returning stays unknown and is the one gap left.
    matomo.savedSegments = new Set([SEGMENT_MARKER, SEGMENT_ENGAGED]);
    expect(await collect()).toMatchObject({ visits: 4 });
    const later = await gaps();
    expect(later.map((x) => x.code)).toEqual(["new_returning_not_processed"]);
    expect(later[0]!.instructions.join(" ")).toContain(`${SEGMENT_MARKER};visitorType==new`);
    fixesOnlyTheExistingMatomo(later[0]!);
    const s = await split();
    expect(s.site).toMatchObject({ visits: 4, source: "Matomo", fresh: 0, returning: 0 });
    expect(s.overvoid).toMatchObject({ visits: 1, qualified: 1 });

    // With the third saved as well nothing is missing.
    matomo.savedSegments = new Set([SEGMENT_MARKER, SEGMENT_ENGAGED, `${SEGMENT_MARKER};visitorType==new`]);
    await collect();
    expect(await gaps()).toEqual([]);
  });

  it("speaks from the connection check before the first read, and a newer check that shows the fix clears the gap", async () => {
    const w = await connected();
    w.matomo.sites.get("1")!.ecommerce = false;
    await applyApiKey(w.x, w.operator, "matomo", { provider: "matomo", identity: "legiit", externalId: "1", secret: TOKEN });
    // Nothing has been read yet: the check alone says ecommerce is off and no goal exists.
    expect((await h!.deps.db.tx("ov_app", (c) => matomoState(c))).facts).toBeNull();
    const g = await gaps();
    expect(g.map((x) => x.code)).toEqual(["ecommerce_off", "no_goals"]);
    for (const x of g) fixesOnlyTheExistingMatomo(x);
    expect(g[0]!.instructions.join(" ")).toContain("_paq.push(['trackEcommerceOrder', orderId, grandTotal, subTotal, tax, shipping, discount]);");
    expect(g[0]!.instructions.join(" ")).toMatch(/Seller sign-ups and new service listings are never counted as results/);

    // A developer switches ecommerce on in Matomo and the operator presses Check now.
    w.matomo.sites.get("1")!.ecommerce = true;
    h!.clock.advance(600);
    expect(await recheck(w.x, w.operator, "matomo", { provider: "matomo" })).toMatchObject({ outcome: "passed" });
    expect(await gaps()).toEqual([]);
  });

  it("a member of the dashboard reads the gaps through the web role", async () => {
    const w = await connected();
    w.matomo.sites.get("1")!.ecommerce = false;
    await applyApiKey(w.x, w.operator, "matomo", { provider: "matomo", identity: "legiit", externalId: "1", secret: TOKEN });
    expect((await webTx(h!.deps.db, w.operator, (c) => matomoGaps(c))).map((x) => x.code)).toEqual(["ecommerce_off", "no_goals"]);
  });

  it("the dashboard's own database role reads everything the Results screen shows, the same as the engine does", async () => {
    const w = await connected();
    await matomoAccount();
    w.matomo.addGoal("1", { idGoal: 3, name: "Order completed" });
    w.matomo.addGoal("1", { idGoal: 4, name: "Seller sign-up" });
    const p = await post({ at: ago(3 * DAY) });
    through(w.matomo, "2027-01-03", p.link!, { conversions: [{ idGoal: 3 }, { idGoal: "ecommerceOrder", revenue: 20 }] });
    w.matomo.seed({ idSite: "1", day: "2027-01-03", entryUrl: "https://legiit.com/sell", durationSeconds: 90, actions: 4, visitorType: "new", conversions: [{ idGoal: 4 }] });
    ordinary(w.matomo, "2027-01-03", 3);
    await collect();
    // A viewer has the least access of anyone who can open the screen.
    const id = (await h!.su(`insert into ov.users (email, display_name) values ('viewer@example.test', 'Viewer') returning id`))[0].id;
    await h!.su(`insert into ov.user_roles (user_id, role) values ($1, 'viewer')`, [id]);
    const viewer = (await resolveSession(h!.deps.db, { authUserId: "viewer", email: "viewer@example.test", aal: "aal1" }))!;
    for (const period of ["24h", "7d", "30d"] as const) {
      const asEngine = await split(period);
      const asViewer = await webTx(h!.deps.db, viewer, (c) => trafficSplit(c, h!.clock.now(), period));
      expect(asViewer).toEqual(asEngine);
    }
    const seen = await webTx(h!.deps.db, viewer, (c) => trafficSplit(c, h!.clock.now(), "7d"));
    expect(seen.site.visits).toBe(5);
    expect(seen.overvoid.visits).toBe(1);
    expect(seen.conversions.overvoid).toMatchObject({ orders: 1, revenue: 20 });
    expect(seen.conversions.notCounted.map((x) => x.name)).toEqual(["Seller sign-up"]);
    expect(await webTx(h!.deps.db, viewer, (c) => matomoGaps(c))).toEqual(await gaps());
    expect(await webTx(h!.deps.db, viewer, (c) => figures(c, h!.clock.now(), "7d"))).toEqual(await h!.deps.db.tx("ov_app", (c) => figures(c, h!.clock.now(), "7d")));
  });
});

describe("connecting Matomo through Overvoid's vault", () => {
  it("checks the token against the site before storing it, keeps it only in the vault, and grants nothing by connecting", async () => {
    const w = await connected();
    // A token Matomo does not know is refused and never stored.
    await expect(applyApiKey(w.x, w.operator, "matomo", { provider: "matomo", identity: "legiit", externalId: "1", secret: "not-a-token-matomo-knows" })).rejects.toThrow(CredentialRefused);
    expect(await h!.su(`select count(*)::int as n from ov.connections where provider = 'matomo'`)).toEqual([{ n: 0 }]);
    // A token that cannot view the site is refused as well.
    w.matomo.addSite({ idSite: "2", name: "Another site", mainUrl: "https://example.org", timezone: "UTC", currency: "EUR", ecommerce: false });
    await expect(applyApiKey(w.x, w.operator, "matomo", { provider: "matomo", identity: "legiit", externalId: "2", secret: TOKEN })).rejects.toThrow(CredentialRefused);

    const saved = await applyApiKey(w.x, w.operator, "matomo", { provider: "matomo", identity: "legiit", externalId: "1", secret: TOKEN });
    expect(saved.message).toBe(`Saved. Matomo accepted the token. Matomo 5.2.1, site "Legiit" (legiit.com), time zone America/New_York, currency USD, ecommerce on, 0 goals, campaign plugin off. Overvoid's link marker can be read.`);
    const bound = await bindCandidate(w.x, w.operator, { candidateId: saved.candidateId, identity: "legiit" });

    // The token is in the vault and nowhere else: not in the database, not in a log line, not in a request address.
    expect(w.store.peek(secretRefs.apiKey(saved.connectionId))).toBe(TOKEN);
    expect(w.store.size()).toBe(1);
    const everything = JSON.stringify(await h!.su(`select row_to_json(k) as k from ov.connections k union all select row_to_json(a) from ov.accounts a union all select row_to_json(q) from ov.integration_checks q union all select row_to_json(s) from ov.settings s`));
    expect(everything).not.toContain(TOKEN);
    expect(w.logs.join("\n")).not.toContain(TOKEN);
    // Every request was a POST to index.php with nothing in its address: the token travels in the body only.
    expect(w.router.ledger.length).toBeGreaterThan(0);
    for (const e of w.router.ledger) {
      expect([e.host, e.method, e.path, e.query]).toEqual([w.matomo.host, "POST", "/index.php", {}]);
      expect(e.body.token_auth).toBeTypeOf("string");
    }
    expect(await h!.su(`select provider, external_id, identity from ov.accounts where id = $1`, [bound.accountId])).toEqual([{ provider: "matomo", external_id: "1", identity: "legiit" }]);
    // The check is on record for the Accounts screen, and the gaps reader understands it.
    expect((await h!.deps.db.tx("ov_app", (c) => matomoState(c))).check).toMatchObject({ outcome: "passed", said: { ecommerce: true, goals: 0, campaignPlugin: false, excludesMarker: false, segmentError: null } });
    expect(await gaps()).toEqual([]);

    // Connecting authorizes nothing: without a grant for the read, the job does not read Matomo.
    expect(await h!.su(`select count(*)::int as n from ov.grants where account_id = $1 and revoked_at is null`, [bound.accountId])).toEqual([{ n: 0 }]);
    const asked = w.router.ledger.length;
    ordinary(w.matomo, "2027-01-03", 2);
    expect(await collect()).toMatchObject({ sources: 0, visits: 0 });
    expect(w.router.ledger.length).toBe(asked);

    // Once the owner grants the read, the token is resolved from the vault and the visits arrive.
    credential = createCredentialResolver({ db: h!.deps.db, clock: h!.clock, store: w.store, fetch: w.router.fetch, client: () => null, envClass: "other", log: () => undefined });
    const owner = (await h!.su(`insert into ov.users (email, display_name, is_owner) values ('owner@example.test', 'Owner', true) on conflict (email) do update set display_name = excluded.display_name returning id`))[0].id;
    await h!.su(`insert into ov.grants (account_id, identity, operations, granted_by) values ($1, 'legiit', $2, $3)`, [bound.accountId, [MATOMO], owner]);
    await h!.su(`insert into ov.capability_status (operation, account_id, status) values ($1, $2, 'tested_in_sandbox') on conflict (operation, account_id) do update set status = excluded.status`, [MATOMO, bound.accountId]);
    expect(await collect()).toMatchObject({ sources: 1, visits: 2 });
  });

  it("the gaps list is empty when Matomo is not connected, and a dashboard member reads it and the split through the web role", async () => {
    const w = await connected();
    expect(await webTx(h!.deps.db, w.operator, (c) => matomoGaps(c))).toEqual([]);
    const s = await webTx(h!.deps.db, w.operator, (c) => trafficSplit(c, h!.clock.now(), "7d"));
    // Nothing is connected: every figure is unknown with its reason, never zero.
    expect(s.site).toMatchObject({ visits: null, source: null });
    expect(s.site.why).toMatch(/^No analytics source is connected/);
    expect(s.overvoid).toMatchObject({ visits: null });
    expect(s.conversions).toMatchObject({ source: null, site: { orders: null }, overvoid: { orders: null } });
    expect(s.conversions.why).toMatch(/Matomo is not connected/);
    expect(s.unknown.map((u) => u.what)).toEqual(["Visits to Legiit", "Orders and revenue"]);
    expect(s.period).toMatchObject({ byDay: false, label: "Last 7 days", note: null });
  });
});

describe("a token Matomo refused is never sent again by a scheduled job", () => {
  /** Matomo connected through the vault, its account bound and the read granted and usable, as after setup. */
  async function live() {
    const w = await connected();
    const saved = await applyApiKey(w.x, w.operator, "matomo", { provider: "matomo", identity: "legiit", externalId: "1", secret: TOKEN });
    const bound = await bindCandidate(w.x, w.operator, { candidateId: saved.candidateId, identity: "legiit" });
    credential = createCredentialResolver({ db: h!.deps.db, clock: h!.clock, store: w.store, fetch: w.router.fetch, client: () => null, envClass: "other", log: () => undefined });
    const owner = (await h!.su(`insert into ov.users (email, display_name, is_owner) values ('owner@example.test', 'Owner', true) on conflict (email) do update set display_name = excluded.display_name returning id`))[0].id;
    await h!.su(`insert into ov.grants (account_id, identity, operations, granted_by) values ($1, 'legiit', $2, $3)`, [bound.accountId, [MATOMO], owner]);
    await h!.su(`insert into ov.capability_status (operation, account_id, status) values ($1, $2, 'tested_in_sandbox') on conflict (operation, account_id) do update set status = excluded.status`, [MATOMO, bound.accountId]);
    ordinary(w.matomo, "2027-01-03", 2);
    expect(await collect()).toMatchObject({ sources: 1, visits: 2 });
    const asked = () => w.router.ledger.filter((e) => e.host === w.matomo.host).length;
    const status = async () => (await h!.su(`select status, fix from ov.capability_status where operation = $1 and account_id = $2`, [MATOMO, bound.accountId]))[0];
    const waiting = () => h!.su(`select kind, scope, summary, smallest_fix from ov.exceptions where state = 'open' and scope = $1`, [`account:${bound.accountId}`]);
    return { ...w, account: bound.accountId as string, asked, status, waiting };
  }

  /** The six-hourly health probe, as the schedule starts it: no grant and no connection named. */
  async function scheduledProbe(): Promise<any> {
    const key = `health_probe:scheduled:${++serial}`;
    await h!.su(`insert into ov.jobs (key, class, payload, due_at) values ($1, 'health_probe', '{}', $2)`, [key, h!.clock.now()]);
    await h!.tick();
    const [j] = await h!.su(`select state, result, last_error from ov.jobs where key = $1`, [key]);
    expect(j.state, j.last_error ?? "").toBe("succeeded");
    return j.result;
  }

  it("one refusal pauses the source with one item for a person; later reads and scheduled checks send nothing; a check a person ran that passed brings it back", async () => {
    const w = await live();
    // Matomo stops accepting the token (deleted there, or expired).
    w.matomo.tokens.delete(TOKEN);
    h!.clock.advance(6 * 3600);
    let before = w.asked();
    // The read meets the refusal once. The job is not failed, so nothing retries it.
    expect(await collect()).toMatchObject({ sources: 1, visits: 0, refused: 1 });
    expect(w.asked() - before).toBe(1);
    const paused = await w.status();
    expect(paused.status).toBe("degraded");
    expect(paused.fix).toMatch(/^auth_expired: Matomo did not accept the token/);
    const items = await w.waiting();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "connection" });
    expect(items[0].summary).toMatch(/^analytics connection needs attention: Matomo did not accept the token/);
    expect(items[0].smallest_fix).toMatch(/^Create a new token in Matomo and replace it on the Matomo card under Accounts\./);
    expect(JSON.stringify([paused, items])).not.toContain(TOKEN);

    // The next reads and the scheduled health probes do not send it again, however many times they run.
    before = w.asked();
    for (let i = 0; i < 3; i++) {
      h!.clock.advance(6 * 3600);
      expect(await collect()).toMatchObject({ sources: 0, visits: 0 });
      await scheduledProbe();
    }
    expect(w.asked()).toBe(before);
    expect((await w.status()).status).toBe("degraded");
    expect(await w.waiting()).toHaveLength(1);

    // A person presses Check now while the token is still refused: that one request is theirs, and nothing resumes.
    const queued = () => h!.su(`select 1 from ov.jobs where class = 'health_probe' and key like 'health_probe:connection:%:check:%'`);
    h!.clock.advance(60);
    expect(await recheck(w.x, w.operator, "matomo", { provider: "matomo" })).toMatchObject({ outcome: "refused" });
    expect(await queued()).toEqual([]);
    before = w.asked();
    await scheduledProbe();
    expect(w.asked()).toBe(before);

    // Matomo accepts the token again. Nothing is sent until a person's own check has passed.
    w.matomo.addToken(TOKEN, ["1"]);
    h!.clock.advance(6 * 3600);
    await scheduledProbe();
    expect(w.asked()).toBe(before);
    h!.clock.advance(60);
    // A check that passed also has each permission checked again at the next pulse, not at the next six-hourly check.
    const said = await recheck(w.x, w.operator, "matomo", { provider: "matomo" });
    expect(said).toMatchObject({ outcome: "passed" });
    expect(said.detail).toMatch(/Each permission is being checked again/);
    expect(await queued()).toHaveLength(1);
    // While Overvoid is paused the check waits with everything else, and the answer says so.
    await h!.su(`insert into ov.pause_controls (scope_kind, scope_id, paused) values ('org', '*', true) on conflict (scope_kind, scope_id) do update set paused = true`);
    h!.clock.advance(60);
    expect((await recheck(w.x, w.operator, "matomo", { provider: "matomo" })).detail).toMatch(/Overvoid is paused, so each permission is checked again as soon as you resume it\./);
    await h!.su(`delete from ov.pause_controls where scope_kind = 'org'`);
    before = w.asked();
    h!.clock.advance(60);
    expect(await scheduledProbe()).toMatchObject({ ok: 1, degraded: 0 });
    expect(w.asked()).toBeGreaterThan(before);
    expect(await w.status()).toMatchObject({ status: "implemented_unverified", fix: null });
    expect(await w.waiting()).toEqual([]);
    ordinary(w.matomo, "2027-01-03", 3);
    expect(await collect()).toMatchObject({ sources: 1, visits: 3 });
  });

  it("a replaced token is checked at once and reading resumes", async () => {
    const w = await live();
    w.matomo.tokens.delete(TOKEN);
    h!.clock.advance(6 * 3600);
    expect(await collect()).toMatchObject({ refused: 1 });
    expect((await w.status()).status).toBe("degraded");
    // The owner creates a new token in Matomo and replaces the old one on the Matomo card.
    const NEW_TOKEN = "made-up-matomo-token-two";
    w.matomo.addToken(NEW_TOKEN, ["1"]);
    h!.clock.advance(600);
    await applyApiKey(w.x, w.operator, "matomo", { provider: "matomo", identity: "legiit", externalId: "1", secret: NEW_TOKEN });
    // Saving it queued a check of what this connection serves; it runs at the next pulse.
    await h!.tick();
    expect(await w.status()).toMatchObject({ status: "implemented_unverified", fix: null });
    expect(await w.waiting()).toEqual([]);
    ordinary(w.matomo, "2027-01-03", 1);
    expect(await collect()).toMatchObject({ sources: 1, visits: 1 });
  });

  it("another source is still read in the job that meets the refusal", async () => {
    const { matomo, ga4, router } = await world({ ga4: true });
    ordinary(matomo, "2027-01-03", 2);
    ga4Row(ga4, "20270103", "https://legiit.com/", 5);
    await collect();
    matomo.tokens.delete(TOKEN);
    h!.clock.advance(6 * 3600);
    const before = router.ledger.filter((e) => e.host === ga4.host).length;
    expect(await collect()).toMatchObject({ sources: 2, refused: 1 });
    expect(router.ledger.filter((e) => e.host === ga4.host).length).toBeGreaterThan(before);
    expect(await h!.su(`select operation, status from ov.capability_status where account_id in ('matomo-legiit', 'ga-legiit') order by operation`)).toEqual([{ operation: GA4, status: "tested_in_sandbox" }, { operation: MATOMO, status: "degraded" }]);
  });
});
