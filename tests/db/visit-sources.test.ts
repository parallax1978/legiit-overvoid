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
 *
 * Coverage comes from evidence of each interval, never from a source's first and last visit (second block): a
 * confirmed tag outage on the middle of three days falls back to GA4's complete coverage of that day; a healthy tag
 * day with no visit stays authoritative; an interval no source is shown to cover reads unknown and is left out of the
 * decisions that need it; a partial outage is never counted twice; late data and late confirmations reopen the
 * decision, and replaying everything changes nothing; one site's outage never touches another site. A paid
 * campaign's waste decision never reads an unmeasured day as zero visits: it waits with the reason while spend against
 * the cap still stops the campaign, and once a working source covers the day its visits count and the decision runs.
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
import type { DiscoveryItem, OperationSpec, ProviderAdapter } from "../../src/providers/types";
import { recordVisitOutage, siteCoverage } from "../../src/measurement/visit-sources";
import { resolveSession, webTx, Forbidden } from "../../src/web/session";
import * as webWrite from "../../src/web/dashboard/write";
import * as webRead from "../../src/web/dashboard/read";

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
async function world(start?: string, adapters: ProviderAdapter[] = []): Promise<Ga4Emulator> {
  const router = createRouter();
  const ga4 = createGa4Emulator({ now: () => h!.clock.now() });
  router.register(ga4.host, ga4.handle);
  h = await harness({ adapters: [ga4Adapter, ...adapters], handlers: coreHandlers, model: null, fetch: router.fetch, credential: async () => "ga-token", ...(start ? { start } : {}) });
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
async function job(cls: "visits_collect" | "tag_visits" | "learn" | "paid_monitor"): Promise<any> {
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

/**
 * A paid campaign Overvoid launched from `launch` under an approved proposal version, with the spend the platform
 * reported (and, where given, the ads account and the platform-enforced cap).
 */
async function managedCampaign(launch: string, spendMinor: number, o: { account?: string; capMinor?: number } = {}): Promise<string> {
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
      `insert into ov.managed_campaigns (platform, external_campaign_id, origin, shared_budget, portfolio_bidding, approved_version_id, proposal_id, state, spend_minor, spend_reported_at, launch_action_id, currency, created_at, account_id, enforced_cap_minor)
       values ('google_ads', $1, 'created', false, false, $2, $3, 'active', $4, $5, $6, 'USD', $5, $7, $8) returning id`,
      [`cmp-${launch.slice(0, 8)}`, version, proposal, spendMinor, now, launch, o.account ?? null, o.capMinor ?? null],
    )).rows[0].id;
  } finally {
    await c.query(`set session_replication_role = origin`);
    c.release();
  }
}

/** An ads platform double at the provider boundary: it reports each campaign's spend and clicks and records any write. */
function adsDouble() {
  const writes: Array<{ op: string; payload: any }> = [];
  const metrics = new Map<string, Record<string, number>>();
  const R = { summary: "test double", automated: "allowed" as const, conditions: [], sources: [] };
  const operations: OperationSpec[] = [
    { id: "googleads.campaigns.pause", provider: "simads", channel: "google_ads", title: "pause", spendEffect: "reduce_or_stop", actionKinds: ["paid_pause"], verification: "provider_read", isRead: false, restriction: R, endpoint: { method: "POST", url: "https://simads/pause", docs: "test double" } },
    { id: "googleads.reporting.read", provider: "simads", channel: "google_ads", title: "report", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "metrics", restriction: R, endpoint: { method: "GET", url: "https://simads/report", docs: "test double" } },
  ];
  const adapter: ProviderAdapter = {
    id: "simads", hostKeys: ["simads"], operations,
    async execute(_ctx, input) {
      writes.push({ op: input.operation, payload: input.payload });
      return { outcome: "submitted", externalId: String(input.payload.campaignId) };
    },
    async reconcile() {
      return { state: "not_found", evidence: {} };
    },
    async metrics(_ctx, input) {
      return { items: input.externalIds.flatMap((id) => Object.entries(metrics.get(id) ?? {}).map(([metric, value]) => ({ externalId: id, metric, value, observedAt: h!.clock.now().toISOString() }))) };
    },
    async probe() {
      return { ok: true, detail: "ok" };
    },
  };
  return { adapter, writes, metrics };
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

describe("visit sources: coverage comes from evidence of each interval, never from the first and last visit", () => {
  const D1 = "2027-01-04";
  const D2 = "2027-01-05";
  const D3 = "2027-01-06";
  const D4 = "2027-01-07";
  const setClock = (iso: string) => {
    h!.clock.t = Date.parse(iso);
  };
  const counted = async (site = "legiit.com") => (await h!.su(`select count(*)::int n from ov.visits where site = $1 and counted`, [site]))[0].n as number;
  const perSource = (site = "legiit.com") => h!.su(`select e.source, count(*)::int visits, count(*) filter (where v.counted)::int counted from ov.visits v join ov.events_raw e on e.event_id = v.event_id where v.site = $1 group by 1 order by 1`, [site]);
  const outage = (o: { source: string; site: string | null; from: string; to: string; reason: string }) =>
    h!.deps.db.tx("ov_reconciler", (c) => recordVisitOutage(c, { source: o.source, site: o.site, from: new Date(o.from), to: new Date(o.to), reason: o.reason, confirmedBy: "staff:operations", evidenceClass: "simulated" }, h!.clock.now(), "other"));
  const coverage = (site: string, since: Date, until?: Date) => h!.deps.db.tx("ov_app", async (c) => (await siteCoverage(c, [site], since, until)).get(site));
  /** Someone already on the site opens another of its pages: a tag event from the site, not a new visit. */
  const browsing = (url: string, from: string) => {
    const b = new FakeBrowser(ENDPOINT);
    b.open(url, { referrer: from, dataLayer: GRANTED }).leaveAfter(5);
    return b;
  };
  /** Tag visits at the given instants through a link; each delivered as it happens and turned into visits. */
  async function tagVisits(link: string, ...times: string[]): Promise<FakeBrowser[]> {
    const out: FakeBrowser[] = [];
    for (const t of times) {
      setClock(t);
      const b = visitor(link);
      await deliver(b);
      await job("tag_visits");
      out.push(b);
    }
    return out;
  }
  const paidPost = (at: Date) => post({ destination: "https://legiit.com/categories/seo/local", kind: "paid_launch", channel: "google_ads", operation: "googleads.campaigns.create", at });

  it.each(["UTC", "America/New_York"])(
    "the owner's case (GA4 reporting days in %s): complete GA4 coverage, one visit on each outer day, 100 on the middle day and a confirmed tag outage that day count 102, in the report, the paid cost and learning; replays change nothing",
    async (zone) => {
      const ga4 = await world(`${D1}T12:00:00Z`);
      ga4.timeZone = zone;
      const organic = await post({ destination: SEO, at: new Date(`${D1}T06:00:00Z`) });
      const paid = await paidPost(new Date(`${D1}T06:00:00Z`));
      const camp = await managedCampaign(paid.action, 2000);

      // The tag reports the one visit of day 1 and of day 3. On day 2 the events route was down all day: the tag sent
      // nothing, and staff confirmed the outage the next morning.
      const browsers = await tagVisits(organic.link!, `${D1}T15:00:00Z`);
      setClock(`${D3}T09:00:00Z`);
      expect((await outage({ source: "tag", site: "legiit.com", from: `${D2}T00:00:00Z`, to: `${D3}T00:00:00Z`, reason: "events route unavailable all day" })).recorded).toBe(true);
      browsers.push(...(await tagVisits(organic.link!, `${D3}T15:00:00Z`)));
      // GA4 covers every day of the property completely and reports the same two people and the 100 sessions of day 2
      // (96 through the organic post's link, 4 through the paid campaign's), each on its reporting day.
      ga4Row(ga4, D1, organic.link!, 1);
      ga4Row(ga4, D2, organic.link!, 96);
      ga4Row(ga4, D2, paid.link!, 4);
      ga4Row(ga4, D3, organic.link!, 1);
      setClock(`${D4}T12:00:00Z`);
      await job("visits_collect");

      const check = async () => {
        expect(await counted()).toBe(102);
        // Each source's own totals stay for diagnosis. Where the calendars differ, GA4's whole New York day 1 (which
        // contains the first hours of the outage) counts instead of the tag, and the tag's visit inside it is set aside.
        expect(await perSource()).toEqual(
          zone === "UTC"
            ? [{ source: "ga4.sessions.read", visits: 102, counted: 100 }, { source: "tag", visits: 2, counted: 2 }]
            : [{ source: "ga4.sessions.read", visits: 102, counted: 101 }, { source: "tag", visits: 2, counted: 1 }],
        );
        expect(await coverage("legiit.com", new Date(`${D1}T06:00:00Z`))).toBeNull();
        const b = await summary(new Date(Date.parse(`${D1}T00:00:00Z`) - HOUR));
        const v = b.visits as any;
        expect(v.byDestination.legiit_com).toEqual(zone === "UTC" ? { new: 2, returning: 0, unknown: 100, qualified: 102, filtered: 0 } : { new: 1, returning: 0, unknown: 101, qualified: 102, filtered: 0 });
        expect(v.funnel.byDestination.legiit_com.qualifiedVisitRate).toEqual({ kind: "value", value: 1 });
        // The paid campaign's cost per qualified visit: $20 over its 4 sessions of day 2.
        const cost = b.paid.campaigns.find((x) => x.managedCampaignId === camp)!;
        expect(cost.sessions.qualified).toBe(4);
        expect(cost.costPerQualifiedVisit).toEqual({ kind: "value", value: 5 });
        // Learning reads the organic post's 98 visits (1 + 96 + 1).
        const r = (await results()).find((x) => x.actionId === organic.action)!;
        expect(r.metrics).toMatchObject({ qualified_visits: 98, visits: 98 });
      };
      await check();

      // Replaying everything (the browsers' beacons, GA4's trailing days, the outage confirmation) changes nothing.
      await deliver(...browsers);
      await job("tag_visits");
      await job("visits_collect");
      expect((await outage({ source: "tag", site: "legiit.com", from: `${D2}T00:00:00Z`, to: `${D3}T00:00:00Z`, reason: "events route unavailable all day" })).recorded).toBe(false);
      expect(await h!.su(`select count(*)::int n from ov.visits`)).toEqual([{ n: 104 }]);
      await check();
    },
  );

  it("a healthy tag day with no visit is a real zero: the tag's evidence makes it authoritative and GA4's sessions that day are kept but not counted", async () => {
    const ga4 = await world(`${D1}T12:00:00Z`);
    const organic = await post({ destination: SEO, at: new Date(`${D1}T06:00:00Z`) });
    await tagVisits(organic.link!, `${D1}T15:00:00Z`);
    // Day 2: no one new arrives, but a visitor already on the site browses on: the tag is installed and sending.
    setClock(`${D2}T12:00:00Z`);
    await deliver(browsing("https://legiit.com/categories/seo/local", "https://legiit.com/categories/seo"));
    await job("tag_visits");
    await tagVisits(organic.link!, `${D3}T15:00:00Z`);
    const late = await post({ destination: SEO, at: new Date(`${D2}T01:00:00Z`) });
    // GA4 reports the same data as in the outage case.
    ga4Row(ga4, D1, organic.link!, 1);
    ga4Row(ga4, D2, organic.link!, 100);
    ga4Row(ga4, D3, organic.link!, 1);
    setClock(`${D4}T12:00:00Z`);
    await job("visits_collect");

    expect(await counted()).toBe(2);
    expect(await perSource()).toEqual([{ source: "ga4.sessions.read", visits: 102, counted: 0 }, { source: "tag", visits: 2, counted: 2 }]);
    // Measured, not unknown: a post on day 2 that brought nobody reads zero.
    expect(await coverage("legiit.com", new Date(`${D2}T01:00:00Z`))).toBeNull();
    const rs = await results();
    expect(rs.find((x) => x.actionId === late.action)!.metrics.qualified_visits).toBe(0);
    expect(rs.find((x) => x.actionId === organic.action)!.metrics.qualified_visits).toBe(2);
    expect(((await summary(new Date(Date.parse(`${D1}T00:00:00Z`) - HOUR))).visits as any).byDestination.legiit_com).toEqual({ new: 2, returning: 0, unknown: 0, qualified: 2, filtered: 0 });
  });

  it("an interval no source is shown to cover reads unknown, is left out of learning, the paid cost and the report, and is never read as zero; later work on covered time still reads", async () => {
    await world(`${D1}T12:00:00Z`);
    const organic = await post({ destination: SEO, at: new Date(`${D1}T06:00:00Z`) });
    const paid = await paidPost(new Date(`${D1}T06:00:00Z`));
    const camp = await managedCampaign(paid.action, 2000);
    // The tag reports day 1 and day 3. Nothing at all reaches it on day 2 and no outage was confirmed; GA4 is
    // connected but has not been read. Nothing shows whether day 2 had no visitors or no measurement.
    await tagVisits(organic.link!, `${D1}T15:00:00Z`, `${D3}T15:00:00Z`);
    const after = await post({ destination: SEO, at: new Date(`${D3}T16:00:00Z`) });
    setClock(`${D4}T12:00:00Z`);

    // The visits that were reported still count once.
    expect(await counted()).toBe(2);
    const gap = /^visits on legiit\.com are not measured from 2027-01-05T00:00:00\.000Z to 2027-01-06T00:00:00\.000Z \(no analytics source has evidence of coverage\)$/;
    expect(await coverage("legiit.com", new Date(`${D1}T06:00:00Z`))).toEqual(expect.stringMatching(gap));
    const rs = await results();
    expect(rs.find((x) => x.actionId === organic.action)!.metrics.qualified_visits).toBeUndefined();
    expect(rs.find((x) => x.actionId === organic.action)!.metrics.visits).toBeUndefined();
    // Work delivered after the gap, on covered time, is measured: its zero is real.
    expect(rs.find((x) => x.actionId === after.action)!.metrics.qualified_visits).toBe(0);
    const b = await summary(new Date(`${D1}T00:00:00Z`));
    expect((b.visits as any).byDestination.legiit_com).toEqual({ unmeasured: expect.stringMatching(gap) });
    expect((b.visits as any).funnel.byDestination.legiit_com.qualifiedVisitRate).toEqual({ kind: "unknown", reason: expect.stringMatching(gap) });
    const cost = b.paid.campaigns.find((x) => x.managedCampaignId === camp)!;
    expect(cost.costPerQualifiedVisit).toEqual({ kind: "unknown", reason: expect.stringMatching(/^visits not measured on legiit\.com \(visits on legiit\.com are not measured from 2027-01-05/) });
    // A report of the days after the gap is measured.
    expect((((await summary(new Date(`${D3}T00:00:00Z`))).visits as any).byDestination.legiit_com)).toEqual({ new: 1, returning: 0, unknown: 0, qualified: 1, filtered: 0 });
  });

  it("a partial outage: without a working source only its hours read unknown; once GA4 covers the day, GA4's complete count replaces the tag's for that day and nothing is counted twice", async () => {
    const ga4 = await world(`${D1}T12:00:00Z`);
    ga4.timeZone = "UTC";
    const organic = await post({ destination: SEO, at: new Date(`${D1}T06:00:00Z`) });
    // The tag sees people at 08:00 and 18:00 on day 2, but its events were lost from 10:00 to 16:00 (confirmed).
    await tagVisits(organic.link!, `${D1}T15:00:00Z`, `${D2}T08:00:00Z`, `${D2}T18:00:00Z`);
    await outage({ source: "tag", site: "legiit.com", from: `${D2}T10:00:00Z`, to: `${D2}T16:00:00Z`, reason: "tag script failed to load after a deploy" });
    const evening = await post({ destination: SEO, at: new Date(`${D2}T17:00:00Z`) });
    await tagVisits(organic.link!, `${D3}T15:00:00Z`);
    setClock(`${D4}T12:00:00Z`);

    // No other source yet: every tag visit counts, and exactly the outage's hours read unknown.
    expect(await counted()).toBe(4);
    expect(await coverage("legiit.com", new Date(`${D1}T06:00:00Z`))).toBe("visits on legiit.com are not measured from 2027-01-05T10:00:00.000Z to 2027-01-05T16:00:00.000Z (tag outage: tag script failed to load after a deploy)");
    let rs = await results();
    expect(rs.find((x) => x.actionId === organic.action)!.metrics.qualified_visits).toBeUndefined();
    expect(rs.find((x) => x.actionId === evening.action)!.metrics.qualified_visits).toBe(0);

    // GA4 reports the day completely: the two the tag saw, and three more during the outage.
    ga4Row(ga4, D1, organic.link!, 1);
    ga4Row(ga4, D2, organic.link!, 5);
    ga4Row(ga4, D3, organic.link!, 1);
    await job("visits_collect");
    expect(await counted()).toBe(7);
    expect(await perSource()).toEqual([{ source: "ga4.sessions.read", visits: 7, counted: 5 }, { source: "tag", visits: 4, counted: 2 }]);
    expect(await coverage("legiit.com", new Date(`${D1}T06:00:00Z`))).toBeNull();
    rs = await results();
    expect(rs.find((x) => x.actionId === organic.action)!.metrics.qualified_visits).toBe(7);
  });

  it("staff confirm a partial outage on the dashboard: only its hours read unknown until a working source covers the day; a viewer cannot record one", async () => {
    await world(`${D1}T12:00:00Z`);
    const organic = await post({ destination: SEO, at: new Date(`${D1}T06:00:00Z`) });
    // The tag reports people on day 2 at 08:00 and 18:00, so day 2 has tag evidence; nothing shows it failed in between.
    await tagVisits(organic.link!, `${D1}T15:00:00Z`, `${D2}T08:00:00Z`, `${D2}T18:00:00Z`, `${D3}T15:00:00Z`);
    setClock(`${D4}T12:00:00Z`);
    expect(await coverage("legiit.com", new Date(`${D1}T06:00:00Z`))).toBeNull();

    const person = async (role: string) => {
      const email = `${role}@example.test`;
      const id = (await h!.su(`insert into ov.users (email, display_name) values ($1, $2) on conflict (email) do update set display_name = excluded.display_name returning id`, [email, role]))[0].id;
      await h!.su(`insert into ov.user_roles (user_id, role) values ($1, $2) on conflict do nothing`, [id, role]);
      return (await resolveSession(h!.t.db, { authUserId: role, email, aal: "aal1" }))!;
    };
    const form = { source: "tag", site: "https://www.legiit.com/", from: `${D2}T10:00`, to: `${D2}T16:00`, reason: "tag script failed to load after a deploy" };
    await expect(webWrite.recordVisitSourceOutage(h!.t.db, await person("viewer"), form, h!.clock.now())).rejects.toBeInstanceOf(Forbidden);
    const operator = await person("operator");
    await expect(webWrite.recordVisitSourceOutage(h!.t.db, operator, { ...form, to: `${D4}T13:00` }, h!.clock.now())).rejects.toThrow(/only up to now/);
    await expect(webWrite.recordVisitSourceOutage(h!.t.db, operator, { ...form, source: "made-up" }, h!.clock.now())).rejects.toThrow(/unknown visits source/);
    expect(await webWrite.recordVisitSourceOutage(h!.t.db, operator, form, h!.clock.now())).toEqual({ queued: true, site: "legiit.com", from: `${D2}T10:00:00.000Z`, to: `${D2}T16:00:00.000Z` });
    // The same confirmation again queues nothing.
    expect((await webWrite.recordVisitSourceOutage(h!.t.db, operator, form, h!.clock.now())).queued).toBe(false);
    await h!.tick();
    expect(await h!.su(`select state from ov.jobs where class = 'visit_outage'`)).toEqual([{ state: "succeeded" }]);

    // Exactly the confirmed hours read unknown; the tag's visits still count once; the dashboard lists the outage.
    expect(await counted()).toBe(4);
    expect(await coverage("legiit.com", new Date(`${D1}T06:00:00Z`))).toBe("visits on legiit.com are not measured from 2027-01-05T10:00:00.000Z to 2027-01-05T16:00:00.000Z (tag outage: tag script failed to load after a deploy)");
    const listed = await webTx(h!.t.db, operator, (c) => webRead.visitOutages(c));
    expect(listed.sources).toContain("tag");
    expect(listed.recent).toEqual([{ source: "tag", site: "legiit.com", from: `${D2}T10:00:00.000Z`, to: `${D2}T16:00:00.000Z`, reason: "tag script failed to load after a deploy", at: expect.any(String) }]);
    expect(await h!.su(`select action, subject from ov.audit_log where action = 'visit_outage.confirm'`)).toEqual([{ action: "visit_outage.confirm", subject: "tag:legiit.com" }]);
  });

  it("late data and a late outage confirmation reopen the decision; reprocessing everything twice changes nothing", async () => {
    const ga4 = await world(`${D1}T12:00:00Z`);
    const organic = await post({ destination: SEO, at: new Date(`${D1}T06:00:00Z`) });
    const browsers = await tagVisits(organic.link!, `${D1}T15:00:00Z`);
    // Day 2 starts normally (a page view at 09:00), then the tag stops sending for the rest of the day.
    setClock(`${D2}T09:00:00Z`);
    const early = browsing("https://legiit.com/categories/seo/local", "https://legiit.com/categories/seo");
    await deliver(early);
    await job("tag_visits");
    browsers.push(early, ...(await tagVisits(organic.link!, `${D3}T15:00:00Z`)));
    ga4Row(ga4, D1, organic.link!, 1);
    ga4Row(ga4, D2, organic.link!, 60);
    ga4Row(ga4, D3, organic.link!, 1);
    setClock(`${D4}T12:00:00Z`);
    await job("visits_collect");
    // Nothing yet shows the tag failed on day 2: its evidence covers the day, so it stays authoritative.
    expect(await counted()).toBe(2);

    // Staff confirm the outage afterwards: the decision reopens and GA4 counts the day.
    setClock(`${D4}T13:00:00Z`);
    expect(await outage({ source: "tag", site: "legiit.com", from: `${D2}T10:00:00Z`, to: `${D3}T00:00:00Z`, reason: "tag stopped sending after a template change" })).toMatchObject({ recorded: true, sites: 1 });
    expect(await counted()).toBe(62);

    // GA4's late data: 40 more sessions of day 2 arrive a day later and are added once.
    ga4Row(ga4, D2, organic.link!, 40);
    setClock(`${D4}T18:00:00Z`);
    await job("visits_collect");
    expect(await counted()).toBe(102);
    const rows = await h!.su(`select count(*)::int n from ov.visits`);
    const before = { summary: (await summary(new Date(Date.parse(`${D1}T00:00:00Z`) - HOUR))).visits, learning: (await results()).find((x) => x.actionId === organic.action)!.metrics };
    expect(before.learning.qualified_visits).toBe(102);

    // Reprocess everything twice: beacons again, GA4 re-read, the confirmation again, and a full re-decision.
    for (let i = 0; i < 2; i++) {
      await deliver(...browsers);
      await job("tag_visits");
      await job("visits_collect");
      await outage({ source: "tag", site: "legiit.com", from: `${D2}T10:00:00Z`, to: `${D3}T00:00:00Z`, reason: "tag stopped sending after a template change" });
      await h!.su(`update ov.visit_sites set rule = null`);
      await job("visits_collect");
    }
    expect(await counted()).toBe(102);
    expect(await h!.su(`select count(*)::int n from ov.visits`)).toEqual(rows);
    expect((await summary(new Date(Date.parse(`${D1}T00:00:00Z`) - HOUR))).visits).toEqual(before.summary);
    expect((await results()).find((x) => x.actionId === organic.action)!.metrics).toEqual(before.learning);
  });

  it("two sites: an outage of the tag everywhere falls back on legiit.com and leaves legiitleads.com (which the tag never measured) as it was", async () => {
    const ga4 = await world(`${D1}T12:00:00Z`);
    ga4.timeZone = "UTC";
    const seo = await post({ destination: SEO, at: new Date(`${D1}T06:00:00Z`) });
    const leads = await post({ destination: LEADS, at: new Date(`${D1}T06:00:00Z`) });
    await tagVisits(seo.link!, `${D1}T15:00:00Z`);
    setClock(`${D3}T09:00:00Z`);
    await outage({ source: "tag", site: null, from: `${D2}T00:00:00Z`, to: `${D3}T00:00:00Z`, reason: "events route unavailable all day" });
    await tagVisits(seo.link!, `${D3}T15:00:00Z`);
    for (const [day, n] of [[D1, 1], [D2, 100], [D3, 1]] as const) ga4Row(ga4, day, seo.link!, n);
    for (const [day, n] of [[D1, 2], [D2, 3], [D3, 4]] as const) ga4Row(ga4, day, leads.link!, n);
    setClock(`${D4}T12:00:00Z`);
    await job("visits_collect");

    expect(await counted("legiit.com")).toBe(102);
    expect(await counted("legiitleads.com")).toBe(9);
    expect(await perSource("legiitleads.com")).toEqual([{ source: "ga4.sessions.read", visits: 9, counted: 9 }]);
    expect(await coverage("legiit.com", new Date(`${D1}T06:00:00Z`))).toBeNull();
    expect(await coverage("legiitleads.com", new Date(`${D1}T06:00:00Z`))).toBeNull();
    const [leadsSite] = await h!.su(`select spans from ov.visit_sites where site = 'legiitleads.com'`);
    expect(leadsSite.spans.map((x: any) => x.source)).toEqual(["ga4.sessions.read"]);
    const rs = await results();
    expect(rs.find((x) => x.actionId === seo.action)!.metrics.qualified_visits).toBe(102);
    expect(rs.find((x) => x.actionId === leads.action)!.metrics.qualified_visits).toBe(9);
    const v = (await summary(new Date(Date.parse(`${D1}T00:00:00Z`) - HOUR))).visits as any;
    expect(v.byDestination.legiit_com.qualified).toBe(102);
    expect(v.byDestination.legiit_leads).toEqual({ new: 0, returning: 0, unknown: 9, qualified: 9, filtered: 0 });
  });

  describe("a paid campaign's waste decision", () => {
    const LOCAL = "https://legiit.com/categories/seo/local";
    /** The ads account, its learning sample, a launch through a tracked link and the managed campaign it became. */
    async function campaign(ga4Zone?: string) {
      const ads = adsDouble();
      const ga4 = await world(`${D1}T12:00:00Z`, [ads.adapter]);
      if (ga4Zone) ga4.timeZone = ga4Zone;
      await fixtureAccount(h!.t.su, "gads", "legiit", "google_ads", "simads", ["googleads.campaigns.pause", "googleads.reporting.read"]);
      await asInstaller(h!, (c) =>
        writeChoiceVersion(c, {
          key: "learning.min_sample" as ChoiceKey, scope: "account:gads", value: 20, unit: "test", status: "labelled_assumption", basis: { providerRequirements: [], research: [], firstParty: [] },
          method: "test fixture", changeTrigger: "test fixture", rationale: "small values so a test reaches a decision", uncertainty: "fixture", applicability: "account:gads",
          trial: null, evidenceClass: "simulated", createdBy: "test", now: h!.clock.now(),
        }),
      );
      const launch = await post({ destination: LOCAL, kind: "paid_launch", channel: "google_ads", operation: "googleads.campaigns.create", account: "gads", at: new Date(`${D1}T06:00:00Z`) });
      const id = await managedCampaign(launch.action, 0, { account: "gads", capMinor: 5000 });
      return { ads, ga4, launch, id, external: `cmp-${launch.action.slice(0, 8)}` };
    }
    /** `n` people arrive through the campaign's link at `at` and leave after two seconds (no qualified visit). */
    async function bounces(link: string, at: string, n: number) {
      setClock(at);
      for (let i = 0; i < n; i++) {
        const b = new FakeBrowser(ENDPOINT);
        b.open(link, { referrer: "https://www.google.com/", dataLayer: GRANTED }).leaveAfter(2);
        await deliver(b);
      }
      await job("tag_visits");
    }
    const campaignVisits = (action: string) =>
      h!.su(`select e.source, count(*) filter (where v.counted)::int counted, count(*) filter (where v.counted and v.qualified)::int qualified from ov.visits v join ov.events_raw e on e.event_id = v.event_id where v.action_id = $1 group by 1 order by 1`, [action]);
    const managed = async (id: string) => (await h!.su(`select state, state_reason, stop_action_id, spend_minor, last_check from ov.managed_campaigns where id = $1`, [id]))[0];
    const stops = () => h!.su(`select kind, payload->>'reason' as reason from ov.actions where kind in ('paid_pause', 'paid_reduce') order by created_at`);

    it("an unmeasured day never reads as zero visits: with the tag out and no other source that day, the visit-based decision waits with the reason, and spend against the cap still stops the campaign", async () => {
      const { ads, launch, id, external } = await campaign();
      // Ten people bounce on day 1 and ten on day 3. On day 2 the events route was down all day (confirmed); no other
      // source covers legiit.com, so whoever the campaign brought that day is unknown.
      await bounces(launch.link!, `${D1}T15:00:00Z`, 10);
      setClock(`${D3}T09:00:00Z`);
      await outage({ source: "tag", site: "legiit.com", from: `${D2}T00:00:00Z`, to: `${D3}T00:00:00Z`, reason: "events route unavailable all day" });
      await bounces(launch.link!, `${D3}T15:00:00Z`, 10);
      setClock(`${D4}T12:00:00Z`);
      // The platform reports 40 clicks, the learning sample: read as zero, day 2 would make this "no qualified visit".
      ads.metrics.set(external, { spend_minor: 2000, clicks: 40 });
      const r = await job("paid_monitor");

      expect(await campaignVisits(launch.action)).toEqual([{ source: "tag", counted: 20, qualified: 0 }]);
      const why = "visits not measured on legiit.com (visits on legiit.com are not measured from 2027-01-05T00:00:00.000Z to 2027-01-06T00:00:00.000Z (tag outage: events route unavailable all day))";
      const m = await managed(id);
      expect(m.last_check.waste).toEqual({ waste: false, waits: "visit coverage", detail: `${why}: the waste decision waits until the campaign's run is measured` });
      expect(r.waits).toContain(`${external}: visit coverage`);
      expect(m).toMatchObject({ state: "active", stop_action_id: null });
      expect(Number(m.spend_minor)).toBe(2000);
      // The cost per qualified visit reads unknown for the same reason, never as spend with no qualified visit.
      const cost = (await summary(new Date(`${D1}T00:00:00Z`))).paid.campaigns.find((x) => x.managedCampaignId === id)!;
      expect(cost.costPerQualifiedVisit).toEqual({ kind: "unknown", reason: why });
      // Run again (a retry, the next cycle): still no reduce or pause from the unknown day, and nothing sent.
      await job("paid_monitor");
      await h!.tick();
      expect(await stops()).toEqual([]);
      expect(ads.writes).toEqual([]);

      // Spend against the platform-enforced cap uses no visits and keeps running: spend past the cap stops it.
      h!.clock.advance(3600);
      ads.metrics.set(external, { spend_minor: 6000, clicks: 44 });
      await job("paid_monitor");
      expect(await stops()).toEqual([{ kind: "paid_pause", reason: "spend 6000 above the platform-enforced cap 5000 (approved maximum unknown)" }]);
      expect((await managed(id)).state_reason).toBe("pausing: spend 6000 above the platform-enforced cap 5000 (approved maximum unknown)");
    });

    it.each([
      { engaged: 8, outcome: "decided: not waste" },
      { engaged: 0, outcome: "decided: waste, paused" },
    ])("once a working source covers the outage day its visits count normally and the decision runs ($outcome)", async ({ engaged }) => {
      const { ads, ga4, launch, id, external } = await campaign("UTC");
      await bounces(launch.link!, `${D1}T15:00:00Z`, 10);
      setClock(`${D3}T09:00:00Z`);
      await outage({ source: "tag", site: "legiit.com", from: `${D2}T00:00:00Z`, to: `${D3}T00:00:00Z`, reason: "events route unavailable all day" });
      await bounces(launch.link!, `${D3}T15:00:00Z`, 10);
      // GA4 covers every day completely: the same twenty bounces on days 1 and 3, and on day 2 eight sessions through
      // the campaign's link (`engaged` of them engaged).
      ga4Row(ga4, D1, launch.link!, 10, 0);
      ga4Row(ga4, D2, launch.link!, 8, engaged);
      ga4Row(ga4, D3, launch.link!, 10, 0);
      setClock(`${D4}T12:00:00Z`);
      await job("visits_collect");
      ads.metrics.set(external, { spend_minor: 2000, clicks: 40 });
      await job("paid_monitor");

      // The tag's days count, and GA4's day 2 counts in place of the tag's outage: each visit once.
      expect(await campaignVisits(launch.action)).toEqual([
        { source: "ga4.sessions.read", counted: 8, qualified: engaged },
        { source: "tag", counted: 20, qualified: 0 },
      ]);
      const m = await managed(id);
      if (engaged) {
        expect(m.last_check.waste).toEqual({ waste: false, detail: "8 qualified visits from 40 clicks; no organic baseline with enough clicks to compare" });
        expect(m).toMatchObject({ state: "active", stop_action_id: null });
        expect(await stops()).toEqual([]);
      } else {
        expect(m.last_check.waste).toMatchObject({ waste: true, detail: expect.stringMatching(/^40 clicks and no qualified visit/) });
        expect(m.state_reason).toMatch(/^pausing: waste: 40 clicks and no qualified visit/);
        expect(await stops()).toEqual([{ kind: "paid_pause", reason: expect.stringMatching(/^waste: 40 clicks and no qualified visit/) }]);
      }
    });
  });
});
