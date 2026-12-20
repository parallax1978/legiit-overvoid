/**
 * One real visit counts once in reporting, costs and learning, whichever analytics sources report it, and missing
 * coverage reads unknown, never zero (brief section 7; OD-03, OD-05, OD-06, OD-08, OD-22).
 *
 * The sources are real: GA4 through its adapter and the GA4 emulator (the provider boundary), and the first-party tag
 * through a fake browser running the release tag, the public events route and the tag_visits job. The same visit seen
 * by both carries unrelated ids (a GA4 session id built from its aggregate row, the tag's landing event id); nothing
 * here or in the code links them. Cases:
 * - overlap: one visit reported by the tag and GA4 counts once in the report, the paid cost and learning, while each
 *   source's own total stays available for diagnosis; replaying both readings changes nothing;
 * - two genuinely different visits count as two, and a site (or day) only GA4 covers keeps GA4's count;
 * - a healthy source for legiit.com does not turn missing data on legiitleads.com into zero visits;
 * - a post that delivered no link (its work order kept the planned destination) is compared with linked posts on a
 *   metric both could earn, not on visits it could never bring.
 * The produce path for the link-free variant, with its awareness, is in the last case (family world).
 */
import { afterEach, describe, expect, it } from "vitest";
import { harness, fixtureAccount, asInstaller, type Harness } from "../support/harness";
import { FakeBrowser } from "../support/fake-browser";
import { coreHandlers } from "../../src/engine/handlers";
import { provideMeasurementPort, readMeasurementConfig } from "../../src/measurement/port";
import { POST } from "../../src/app/api/events/route";
import { createRouter } from "../../packages/emulators/src/router";
import { createGa4Emulator, type Ga4Emulator } from "../../packages/emulators/src/ga4";
import { ga4Adapter } from "@/providers/ga4";
import { trackedUrl } from "../../src/engine/pipeline/produce";
import { periodSummary, summaryText } from "../../src/engine/pipeline/reports";
import { loadResults } from "../../src/engine/pipeline/learn";
import { writeChoiceVersion } from "../../src/engine/choices";
import type { ChoiceKey } from "../../src/core/operating-choices";
import { familyWorld } from "../families/kit";
import type { DiscoveryItem } from "../../src/providers/types";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const BASE = "https://overvoid.example";
const ENDPOINT = `${BASE}/api/events`;
const SEO = "https://legiit.com/categories/seo";
const LEADS = "https://legiitleads.com/plans";
const PROPERTY = "123456";
const GRANTED = [["consent", "default", { analytics_storage: "granted" }]];

let h: Harness | null = null;
afterEach(async () => {
  provideMeasurementPort(null);
  await h?.close();
  h = null;
});

/** GA4 (adapter + emulator) and the tag (events route), on a fresh database; recurring schedules moved out of the way. */
async function world(start?: string): Promise<Ga4Emulator> {
  const router = createRouter();
  const ga4 = createGa4Emulator({ now: () => h!.clock.now() });
  router.register(ga4.host, ga4.handle);
  h = await harness({ adapters: [ga4Adapter], handlers: coreHandlers, model: null, fetch: router.fetch, credential: async () => "ga-token", ...(start ? { start } : {}) });
  ga4.grant("ga-token", PROPERTY);
  await fixtureAccount(h.t.su, "ga-legiit", "legiit", "analytics", "ga4", ["ga4.sessions.read"]);
  await h.su(`update ov.accounts set external_id = $1 where id = 'ga-legiit'`, [PROPERTY]);
  await fixtureAccount(h.t.su, "x-legiit", "legiit", "x", "double", ["x.posts.create"]);
  const config = readMeasurementConfig({ OV_EVENT_ORIGINS: "https://legiit.com,https://legiitleads.com", OV_PUBLIC_URL: BASE });
  provideMeasurementPort(async () => ({ db: h!.deps.db, now: () => h!.clock.now(), config }));
  await h.su(`update ov.schedules set next_due_at = $1`, [new Date(h.clock.now().getTime() + 3650 * DAY)]);
  return ga4;
}

let serial = 0;
async function job(cls: "visits_collect" | "tag_visits" | "learn"): Promise<any> {
  const key = `${cls}:visit-sources:${++serial}`;
  await h!.su(`insert into ov.jobs (key, class, payload, due_at, fairness_key) values ($1, $2, '{}', $3, $2)`, [key, cls, h!.clock.now()]);
  await h!.tick();
  const [j] = await h!.su(`select state, result, last_error from ov.jobs where key = $1`, [key]);
  expect(j.state, j.last_error ?? "").toBe("succeeded");
  return j.result;
}

/** A visitor who arrives on `url` with analytics consent and reads for 30 seconds (an engaged, new visitor). */
function visitor(url: string): FakeBrowser {
  const b = new FakeBrowser(ENDPOINT);
  b.open(url, { referrer: "https://x.com/", dataLayer: GRANTED }).leaveAfter(30);
  return b;
}

/** Everything the browsers sent, delivered as the browser would (its page's origin, a normal user agent). */
async function deliver(...browsers: FakeBrowser[]) {
  for (const b of browsers)
    for (const beacon of b.beacons) {
      const r = await POST(new Request(ENDPOINT, { method: "POST", body: JSON.stringify(beacon.body), headers: { origin: new URL(beacon.body.page_url).origin, "content-type": "text/plain;charset=UTF-8", "user-agent": CHROME } }));
      expect(r.status).toBe(204);
    }
}

const pathOf = (u: string) => {
  const x = new URL(u);
  return `${x.pathname}${x.search}`;
};
/** GA4's aggregate row for sessions on one landing page and date (its property's reporting time zone). */
const ga4Row = (ga4: Ga4Emulator, date: string, url: string, sessions: number, engaged = sessions, newVsReturning = "new") =>
  ga4.seed({ property: PROPERTY, date, hostName: new URL(url).hostname, landingPagePlusQueryString: pathOf(url), newVsReturning, sessions, engagedSessions: engaged });

interface Post {
  account?: string;
  channel?: string;
  operation?: string;
  kind?: "original" | "paid_launch";
  destination: string;
  variant?: Record<string, unknown>;
  /** false: a link-free arm. The work order keeps its planned destination; the delivered content carries no link. */
  linked?: boolean;
  at: Date;
  declared?: string[];
  readings?: Record<string, number>;
}

/**
 * A verified action from earlier work, recorded as produce.ts records a delivered post: the work order keeps the
 * planned destination whatever the arm, and the action's payload holds the final content, its links and calls to
 * action, and the provider request. Fixture rows (the send-gate trigger is bypassed for this superuser session).
 */
async function post(p: Post): Promise<{ wo: string; action: string; link: string | null }> {
  const c = await h!.t.su.connect();
  try {
    await c.query(`set session_replication_role = replica`);
    const gate = (await c.query(`insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome, violations) values ('send', 'fixture', 'fixture', 'h', 'test', true, 'pass', '[]') returning id`)).rows[0].id;
    const channel = p.channel ?? "x";
    const kind = p.kind ?? "original";
    const family = kind === "paid_launch" ? "13-paid" : "09-organic-social";
    const variant = p.variant ?? { link: p.linked !== false };
    const wo = (await c.query(
      `insert into ov.work_orders (family, channel, account_id, kind, audience, evidence, angle, destination_url, measurement, role, next_decision_at, state, work_order_gate_id, operation, form, action_kind, variant, meta, products, objective, evidence_class)
       values ($1, $2, $3, $4, '{"intents":[],"descriptors":[],"sellerOnly":false}', '{}', 'fixture', $5, $6, 'copywriter', $7, 'closed', $8, $9, 'post', $4, $10, '{}', '{marketplace}', 'buyer_acquisition', 'simulated') returning id`,
      [family, channel, p.account ?? "x-legiit", kind, p.destination, { metrics: p.declared ?? ["engagements", "qualified_visits"], dependsOn: [] }, p.at, gate, p.operation ?? "x.posts.create", variant],
    )).rows[0].id as string;
    const link = p.linked === false ? null : trackedUrl(p.destination, { id: wo, channel, family });
    const text = `FIXTURE post ${wo.slice(0, 8)}${link ? ` ${link}` : ""}`;
    const payload = { text, title: null, links: link ? [link] : [], ctas: [{ type: link ? "learn_more" : "reply", text: link ? "learn_more" : "reply", ...(link ? { href: link } : {}) }], destinations: link ? [p.destination] : [], family, campaignId: wo, variant, request: { text, link, destination: link } };
    const action = (await c.query(
      `insert into ov.actions (action_key, work_order_id, channel, operation, account_id, kind, content_hash, state, send_gate_id, verified_at, submitted_at, external_id, payload, evidence_class, created_at)
       values (gen_random_uuid()::text, $1, $2, $3, $4, $5, 'h', 'verified', $6, $7, $7, gen_random_uuid()::text, $8, 'simulated', $7) returning id`,
      [wo, channel, p.operation ?? "x.posts.create", p.account ?? "x-legiit", kind, gate, p.at, payload],
    )).rows[0].id as string;
    for (const [metric, value] of Object.entries(p.readings ?? {})) {
      await c.query(`insert into ov.action_metrics (action_id, metric, observed_at, age_hours, value, source, evidence_class) values ($1, $2, $3, 24, $4, 'fixture', 'simulated')`, [action, metric, new Date(p.at.getTime() + DAY), value]);
    }
    return { wo, action, link };
  } finally {
    await c.query(`set session_replication_role = origin`);
    c.release();
  }
}

/** A paid campaign Overvoid launched from `launch` under an approved proposal version, with the spend the platform reported. */
async function managedCampaign(launch: string, spendMinor: number): Promise<string> {
  const now = h!.clock.now();
  const c = await h!.t.su.connect();
  try {
    await c.query(`set session_replication_role = replica`);
    const proposal = (await c.query(`insert into ov.paid_proposals (platform, state, created_at) values ('google_ads', 'launched', $1) returning id`, [now])).rows[0].id;
    const version = (await c.query(
      `insert into ov.paid_proposal_versions (proposal_id, version, spec, max_total_minor, reserve_minor, currency, starts_at, ends_at, evidence, hash, created_at)
       values ($1, 1, '{}', 5000, 0, 'USD', $2, $3, '{}', 'h', $2) returning id`,
      [proposal, new Date(now.getTime() - DAY), new Date(now.getTime() + 7 * DAY)],
    )).rows[0].id;
    return (await c.query(
      `insert into ov.managed_campaigns (platform, external_campaign_id, origin, shared_budget, portfolio_bidding, approved_version_id, proposal_id, state, spend_minor, spend_reported_at, launch_action_id, currency, created_at)
       values ('google_ads', $1, 'created', false, false, $2, $3, 'active', $4, $5, $6, 'USD', $5) returning id`,
      [`cmp-${launch.slice(0, 8)}`, version, proposal, spendMinor, now, launch],
    )).rows[0].id;
  } finally {
    await c.query(`set session_replication_role = origin`);
    c.release();
  }
}

const summary = (start: Date) => h!.deps.db.tx("ov_app", (c) => periodSummary(c, start, h!.clock.now()));
const results = (classes = ["simulated"]) => h!.deps.db.tx("ov_learning", (c) => loadResults(c, h!.clock.now(), classes, () => 12, true, 30));

describe("visit sources: one real visit counts once", () => {
  it("a visit the tag and GA4 both report counts once in the report, the paid cost and learning; each source's total stays; replays change nothing", async () => {
    const ga4 = await world();
    const start = new Date(h!.clock.now().getTime() - 7 * DAY);
    const organic = await post({ destination: SEO, at: new Date(h!.clock.now().getTime() - 13 * HOUR) });
    const paid = await post({ destination: "https://legiit.com/categories/seo/local", kind: "paid_launch", channel: "google_ads", operation: "googleads.campaigns.create", at: new Date(h!.clock.now().getTime() - 13 * HOUR) });
    const camp = await managedCampaign(paid.action, 1000);

    // Two real visits, one through each tracked link. The tag sees each landing; GA4 reports each in its aggregate row.
    const browsers = [visitor(organic.link!), visitor(paid.link!)];
    await deliver(...browsers);
    await job("tag_visits");
    ga4Row(ga4, "2027-01-04", organic.link!, 1);
    ga4Row(ga4, "2027-01-04", paid.link!, 1);
    await job("visits_collect");
    // Both sources' records are kept: four rows, two per source, under unrelated ids.
    expect(await h!.su(`select e.source, count(*)::int n from ov.visits v join ov.events_raw e on e.event_id = v.event_id group by 1 order by 1`)).toEqual([{ source: "ga4.sessions.read", n: 2 }, { source: "tag", n: 2 }]);

    const check = async () => {
      const b = await summary(start);
      const v = b.visits as any;
      // The report counts each real visit once, classified from the counted source's own evidence (consented tag).
      expect(v.byDestination.legiit_com).toEqual({ new: 2, returning: 0, unknown: 0, qualified: 2, filtered: 0 });
      expect(v.funnel.overall).toMatchObject({ total: 2, eligible: 2, measurable: 2, qualified: 2 });
      // The paid campaign's cost per qualified visit: $10 over one visit, not two.
      const p = b.paid.campaigns.find((x) => x.managedCampaignId === camp)!;
      expect(p.sessions).toEqual({ total: 1, eligible: 1, measurable: 1, qualified: 1 });
      expect(p.costPerQualifiedVisit).toEqual({ kind: "value", value: 10 });
      expect(summaryText("daily", b)).toContain("legiit_com: 2 new / 0 returning / 0 unknown (2 qualified)");
      // Learning reads the organic post's one visit.
      const r = (await results()).find((x) => x.actionId === organic.action)!;
      expect(r.metrics).toMatchObject({ qualified_visits: 1, visits: 1, qualified_visits_new: 1, qualified_visits_unknown: 0 });
      // Each source's own totals stay available for diagnosis, with what was counted from each.
      expect(v.bySource).toEqual([
        { site: "legiit.com", source: "ga4.sessions.read", visits: 2, qualified: 2, counted: 0, countedQualified: 0 },
        { site: "legiit.com", source: "tag", visits: 2, qualified: 2, counted: 2, countedQualified: 2 },
      ]);
    };
    await check();

    // Replaying both readings (the browsers' beacons arrive again; GA4's late-data window is read again) changes nothing.
    await deliver(...browsers);
    await job("tag_visits");
    await job("visits_collect");
    expect(await h!.su(`select count(*)::int n from ov.visits`)).toEqual([{ n: 4 }]);
    await check();
  });

  it("two genuinely different visits count as two, and visits only GA4 covers (another site, or days before the tag) keep GA4's count", async () => {
    const ga4 = await world();
    const start = new Date(h!.clock.now().getTime() - 7 * DAY);
    const p = await post({ destination: SEO, at: new Date(h!.clock.now().getTime() - 13 * HOUR) });

    // Two different people follow the same link on the same day. Both reach the tag; GA4 reports two sessions on that row.
    await deliver(visitor(p.link!), visitor(p.link!));
    await job("tag_visits");
    ga4Row(ga4, "2027-01-04", p.link!, 2);
    // Legiit Leads has no tag: GA4 alone covers it. Two days ago, before the tag reported anything, GA4 covered legiit.com alone.
    ga4Row(ga4, "2027-01-04", LEADS, 1, 1, "returning");
    ga4Row(ga4, "2027-01-02", "https://legiit.com/", 1, 1, "returning");
    await job("visits_collect");

    const v = (await summary(start)).visits as any;
    expect(v.byDestination.legiit_com).toEqual({ new: 2, returning: 0, unknown: 1, qualified: 3, filtered: 0 });
    expect(v.byDestination.legiit_leads).toEqual({ new: 0, returning: 0, unknown: 1, qualified: 1, filtered: 0 });
    expect(v.funnel.overall.qualified).toBe(4);
    const r = (await results()).find((x) => x.actionId === p.action)!;
    expect(r.metrics.qualified_visits).toBe(2);
  });

  it("a visit GA4 dates by its property's day and the tag by UTC, on the tag's first day, counts once; earlier GA4-only days keep their count", async () => {
    // 02:00 UTC on 6 January is 21:00 on 5 January in New York, the GA4 property's reporting time zone.
    const ga4 = await world("2027-01-06T02:00:00Z");
    const start = new Date(h!.clock.now().getTime() - 7 * DAY);
    const p = await post({ destination: SEO, at: new Date(h!.clock.now().getTime() - 13 * HOUR) });
    // The tag's first visit ever: this person, now. GA4 reports the same session under its own date, 5 January, and an
    // earlier visit on 3 January that only GA4 saw (the tag was not yet installed).
    await deliver(visitor(p.link!));
    await job("tag_visits");
    ga4Row(ga4, "2027-01-05", p.link!, 1);
    ga4Row(ga4, "2027-01-03", "https://legiit.com/", 1, 1, "returning");
    await job("visits_collect");
    expect(await h!.su(`select e.source, count(*)::int n from ov.visits v join ov.events_raw e on e.event_id = v.event_id group by 1 order by 1`)).toEqual([{ source: "ga4.sessions.read", n: 2 }, { source: "tag", n: 1 }]);

    // Two real visits: the tag's (once) and GA4's earlier one. Not three.
    const v = (await summary(start)).visits as any;
    expect(v.funnel.overall.qualified).toBe(2);
    expect(v.byDestination.legiit_com).toEqual({ new: 1, returning: 0, unknown: 1, qualified: 2, filtered: 0 });
    expect(v.bySource).toEqual([
      { site: "legiit.com", source: "ga4.sessions.read", visits: 2, qualified: 2, counted: 1, countedQualified: 1 },
      { site: "legiit.com", source: "tag", visits: 1, qualified: 1, counted: 1, countedQualified: 1 },
    ]);
    const r = (await results()).find((x) => x.actionId === p.action)!;
    expect(r.metrics.qualified_visits).toBe(1);
  });

  it("a healthy source for legiit.com does not turn missing data on legiitleads.com into zero visits", async () => {
    const ga4 = await world();
    const start = new Date(h!.clock.now().getTime() - 7 * DAY);
    const at = new Date(h!.clock.now().getTime() - 13 * HOUR);
    const seo = await post({ destination: SEO, at });
    const leads = await post({ destination: LEADS, at });
    const leadsPaid = await post({ destination: "https://legiitleads.com/pricing", kind: "paid_launch", channel: "google_ads", operation: "googleads.campaigns.create", at });
    const camp = await managedCampaign(leadsPaid.action, 1000);

    // GA4 reports legiit.com (sessions that came from elsewhere); nothing reports legiitleads.com.
    ga4Row(ga4, "2027-01-04", "https://legiit.com/", 3, 1);
    await job("visits_collect");

    let rs = await results();
    // legiit.com is measured: the linked post that brought nobody reads zero.
    expect(rs.find((x) => x.actionId === seo.action)!.metrics.qualified_visits).toBe(0);
    // legiitleads.com is not measured by any source: unknown, never zero.
    expect(rs.find((x) => x.actionId === leads.action)!.metrics.qualified_visits).toBeUndefined();
    expect(rs.find((x) => x.actionId === leads.action)!.metrics.visits).toBeUndefined();

    let b = await summary(start);
    const v = b.visits as any;
    expect(v.byDestination.legiit_com).toEqual({ new: 0, returning: 0, unknown: 3, qualified: 1, filtered: 0 });
    expect(v.byDestination.legiit_leads).toEqual({ unmeasured: expect.stringMatching(/no analytics source has reported a visit/) });
    expect(v.funnel.byDestination.legiit_leads.qualifiedVisitRate).toEqual({ kind: "unknown", reason: expect.stringMatching(/no analytics source has reported a visit/) });
    expect(summaryText("daily", b)).toMatch(/legiit_leads: unknown \(no analytics source has reported a visit/);
    let cost = b.paid.campaigns.find((x) => x.managedCampaignId === camp)!;
    expect(cost.costPerQualifiedVisit).toEqual({ kind: "unknown", reason: expect.stringMatching(/^visits not measured on legiitleads\.com/) });

    // Once a source reports legiitleads.com, the same posts read as measured: zero is now a real zero.
    ga4Row(ga4, "2027-01-04", "https://legiitleads.com/", 1, 0);
    await job("visits_collect");
    rs = await results();
    expect(rs.find((x) => x.actionId === leads.action)!.metrics.qualified_visits).toBe(0);
    b = await summary(start);
    expect((b.visits as any).byDestination.legiit_leads).toEqual({ new: 0, returning: 0, unknown: 1, qualified: 0, filtered: 0 });
    cost = b.paid.campaigns.find((x) => x.managedCampaignId === camp)!;
    expect(cost.costPerQualifiedVisit).toEqual({ kind: "unknown", reason: "cost per qualified visit: zero denominator" });
  });

  it("a post that delivered no link is compared with linked posts on a metric both could earn, never on visits it could not bring", async () => {
    const ga4 = await world();
    const choice = (key: ChoiceKey, scope: string, value: unknown) =>
      asInstaller(h!, (c) =>
        writeChoiceVersion(c, {
          key, scope, value, unit: "test", status: "labelled_assumption", basis: { providerRequirements: [], research: [], firstParty: [] },
          method: "test fixture", changeTrigger: "test fixture", rationale: "small values so a test reaches a decision", uncertainty: "fixture", applicability: scope,
          trial: null, evidenceClass: "simulated", createdBy: "test", now: h!.clock.now(),
        }),
      );
    await choice("learning.min_sample", "account:x-legiit", 5);
    await choice("learning.rollout_share", "account:x-legiit", 0.25);
    await choice("measurement.evaluate_after_hours", "account:x-legiit", 12);

    // Last week (Monday 2026-12-28 on): six linked posts and six link-free ones, alternating. Every work order kept its
    // planned destination; the link-free arm delivered no link. Link-free posts drew three times the engagement;
    // the linked posts each brought three qualified visitors.
    const monday = Date.parse("2026-12-28T00:00:00Z");
    const jitter = (i: number) => (i % 3) - 1;
    const linked: Array<{ link: string; at: Date }> = [];
    for (let i = 0; i < 6; i++) {
      const at = new Date(monday + (10 + i * 12) * HOUR);
      const l = await post({ destination: SEO, linked: true, at, readings: { engagements: 10 + jitter(i) } });
      linked.push({ link: l.link!, at });
      await post({ destination: SEO, linked: false, at: new Date(monday + (16 + i * 12) * HOUR), readings: { engagements: 30 + jitter(i) } });
    }
    for (const l of linked) ga4Row(ga4, l.at.toISOString().slice(0, 10), l.link, 3);
    await job("visits_collect");
    expect(await h!.su(`select count(*)::int n from ov.visits where action_id is not null`)).toEqual([{ n: 18 }]);

    // The link-free posts have no visit result (not zero); the linked ones have theirs.
    const rs = await results();
    const free = rs.filter((r) => r.variant.link === false);
    const withLink = rs.filter((r) => r.variant.link === true);
    expect(free).toHaveLength(6);
    expect(free.every((r) => r.metrics.qualified_visits === undefined)).toBe(true);
    expect(withLink.every((r) => r.metrics.qualified_visits === 3)).toBe(true);

    await job("learn");
    const lessons = await h!.su(`select status, prefer, metric, statement from ov.lessons where scope = 'account:x-legiit' and dimension = 'link'`);
    expect(lessons).toMatchObject([{ status: "active", prefer: { arm: false }, metric: "engagements" }]);
  });
});

describe("visit sources: the link-free variant through production", () => {
  it("keeps the planned destination on the work order but delivers no link: its visits read unknown, its awareness is recorded, a linked post on a measured site reads its visits", async () => {
    const w = await familyWorld();
    await w.account("x-legiit", "x", ["x.posts.create"]);
    await w.account("threads-legiit", "threads", ["threads.posts.create"]);
    await w.account("ga-legiit", "analytics", ["ga4.sessions.read"]);
    for (const a of ["x-legiit", "threads-legiit"]) {
      await w.choice("posting.max_per_day", `account:${a}`, 8);
      await w.choice("measurement.evaluate_after_hours", `account:${a}`, 12);
    }
    await w.destination({ url: SEO, product: "marketplace" });
    // Each account's own earlier results: linked posts worked on X, link-free ones on Threads.
    await w.lesson("account:x-legiit", "link", true, "Linked posts on this account brought qualified visits; link-free ones brought none.");
    await w.lesson("account:threads-legiit", "link", false, "Link-free posts on this account drew more qualified replies than linked ones.");
    const VIDEO = "https://www.youtube.com/watch?v=linkfree01";
    await w.ingest("09-organic-social", [{ kind: "new_long_form", summary: "LINKFREE-MEASURE New video: how to hire an SEO freelancer your clients will trust", products: ["marketplace"], url: VIDEO, meta: { longFormUrl: VIDEO, destinationUrl: SEO, buyerIntent: "buyer" } }]);
    const verified = () => w.q(`select a.id, a.channel, a.payload, wo.id as wo, wo.destination_url, wo.variant from ov.actions a join ov.work_orders wo on wo.id = a.work_order_id where a.kind = 'original' and a.state = 'verified' order by a.channel`);
    for (let i = 0; i < 30 && (await verified()).length < 2; i++) await w.run(1);
    const [threads, x] = await verified();
    expect([threads?.channel, x?.channel]).toEqual(["threads", "x"]);

    // The link-free arm kept the planned destination on its work order, but the delivered post carries no link.
    expect(threads.destination_url).toBe(SEO);
    expect(threads.variant).toMatchObject({ link: false });
    expect(JSON.stringify(threads.payload)).not.toContain("ov_c=");
    expect(threads.payload.links).toEqual([]);
    const xLink = /https:\/\/legiit\.com[^"\s]+ov_c=[^"\s]+/.exec(JSON.stringify(x.payload))![0];

    // The site is measured: two engaged sessions arrive through the X post's tracked link.
    for (const k of [0, 1]) {
      const id = `ga4:linkfree:${k}`;
      w.pushInbound("ga4.sessions.read", { externalId: id, observedAt: w.h.clock.now().toISOString(), url: xLink, text: "", kind: "session", meta: { eventId: id, landingUrl: xLink, source: "ga4", engagementSeconds: 40, pageViews: 3 } } as DiscoveryItem);
    }
    await w.h.su(`insert into ov.jobs (key, class, payload, due_at) values ('visits:linkfree', 'visits_collect', '{}', $1)`, [w.h.clock.now()]);
    await w.run(14);

    const rs = await w.h.deps.db.tx("ov_learning", (c) => loadResults(c, w.h.clock.now(), ["simulated"], () => 12, true, 30));
    expect(rs.find((r) => r.actionId === x.id)!.metrics.qualified_visits).toBe(2);
    // The Threads post could bring no attributable visit: unknown, not zero.
    expect(rs.find((r) => r.actionId === threads.id)!.metrics.qualified_visits).toBeUndefined();
    // Its relevant link-free attention is kept apart from visits.
    expect(await w.q(`select kind, action_id from ov.awareness order by kind`)).toEqual([{ kind: "own_post", action_id: threads.id }]);
  });
});
