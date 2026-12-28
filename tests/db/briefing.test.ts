// The Overview's briefing: every line comes from current records, a figure without a source is "not measured" and
// never zero, the reader's previous visit is the point the first section counts from, and each of the 22 marketing
// activities has one of five states with one line of why.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { freshDb, type TestDb } from "../support/db";
import { bootstrap } from "../../src/db/bootstrap";
import { TEST_HOST } from "../support/harness";
import { resolveSession, webTx, type WebSession } from "../../src/web/session";
import { integrationFacts, integrationViews } from "../../src/web/dashboard/integrations";
import { blockers } from "../../src/web/dashboard/blockers";
import { ACTIVITY_STATES, activityState, briefing, noteVisit, sentences, VISIT_GAP_MINUTES, type ActivityFacts } from "../../src/web/dashboard/briefing";
import { status } from "../../src/web/dashboard/read";
import { teamTasks } from "../../src/web/dashboard/team";
import { syncTeamTasks } from "../../src/engine/pipeline/team-tasks";
import { openException } from "../../src/engine/exceptions";
import { PROVIDER_REFUSED_WHY } from "../../src/gate/credit-words";
import { FAMILIES } from "../../src/families/all";
import { seedAccount, seedBlogImprovement, seedCampaign, seedOpportunity, seedTicket } from "../support/briefing-seed";

const NOW = new Date("2027-01-04T12:00:00Z");
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
let t: TestDb;
let owner: WebSession;
let viewer: WebSession;

const read = (now = NOW, previousVisit: string | null = null, s: WebSession = owner) =>
  webTx(t.db, s, async (c) => {
    const views = integrationViews(await integrationFacts(c, {}, []));
    const st = await status(c, now);
    return briefing(c, now, { views, period: "24h", previousVisit, blockers: await blockers(c, now, views), tasks: await teamTasks(c), orgPaused: st.orgPaused, pulsed: !!st.pulse.last, pauses: st.pauses });
  });
const line = (lines: Array<{ key: string; text: string }>, key: string) => lines.find((l) => l.key === key)?.text ?? null;

beforeAll(async () => {
  t = await freshDb();
  const c = await t.su.connect();
  try {
    await bootstrap(c, { env: "test", projectRef: t.name, host: TEST_HOST, now: NOW });
  } finally {
    c.release();
  }
  // As production stands: connected for reading only; nothing may publish or send.
  await seedAccount(t.su, { id: "x-legiit", channel: "x", provider: "x", signIn: "x", name: "@legiit", operations: ["x.search.recent"] });
  const id = (await t.su.query(`insert into ov.users (email, display_name, is_owner) values ('viewer@example.test', 'Vic Viewer', false) returning id`)).rows[0].id;
  await t.su.query(`insert into ov.user_roles (user_id, role) values ($1, 'viewer')`, [id]);
  owner = (await resolveSession(t.db, { authUserId: "owner", email: "owner@example.test", aal: "aal1" }))!;
  viewer = (await resolveSession(t.db, { authUserId: "viewer", email: "viewer@example.test", aal: "aal1" }))!;
});
afterAll(async () => t?.drop());

describe("the reader's previous visit", () => {
  const visit = (s: WebSession, when: Date) => webTx(t.db, s, (c) => noteVisit(c, when));

  it("is unknown on a first visit, stays put while the same visit continues, and moves when a new visit begins", async () => {
    const audits = async () => (await t.su.query(`select count(*)::int as n from ov.audit_log`)).rows[0].n;
    const before = await audits();
    expect(await visit(owner, at(0))).toBeNull();
    // Reloading or changing the period a little later is the same visit.
    expect(await visit(owner, at(10))).toBeNull();
    // After the gap a new visit begins: the briefing counts from when the earlier one was last seen.
    expect(await visit(owner, at(10 + VISIT_GAP_MINUTES + 1))).toBe(at(10).toISOString());
    expect(await visit(owner, at(10 + VISIT_GAP_MINUTES + 5))).toBe(at(10).toISOString());
    expect(await visit(owner, at(24 * 60))).toBe(at(10 + VISIT_GAP_MINUTES + 5).toISOString());
    // Looking is not a change anyone has to account for: nothing is added to the audit log.
    expect(await audits()).toBe(before);
  });

  it("is each person's own, and a viewer has one too", async () => {
    expect(await visit(viewer, at(0))).toBeNull();
    expect(await visit(viewer, at(120))).toBe(at(0).toISOString());
    const rows = (await t.su.query(`select email, overview_seen_before from ov.users where email in ('owner@example.test', 'viewer@example.test') order by email`)).rows;
    expect(new Date(rows[1].overview_seen_before).toISOString()).toBe(at(0).toISOString());
    expect(new Date(rows[0].overview_seen_before).toISOString()).not.toBe(at(0).toISOString());
  });

  it("cannot be noted without a signed-in person", async () => {
    const got = await t.db.tx("ov_web", (c) => noteVisit(c, at(0)), {});
    expect(got).toBeNull();
  });
});

describe("with nothing on record", () => {
  it("says so in every section, and measures nothing it has no source for", async () => {
    const b = await read();
    expect(b.since.previousVisit).toBeNull();
    expect(b.since.from).toBe(new Date(NOW.getTime() - 24 * 3_600_000).toISOString());
    expect(line(b.accomplished, "found")).toBe("Nothing: no source was read in this time.");
    expect(line(b.accomplished, "prepared")).toBe("Nothing new.");
    expect(line(b.accomplished, "sent")).toBe("Nothing. No account may publish or send yet.");
    expect(line(b.accomplished, "learned")).toBe("Nothing new. Overvoid learns only from verified real results, and nothing has gone out yet.");
    expect(b.strategy).toBeNull();
    expect(b.recommendations).toEqual([]);
    expect(b.blocked).toEqual({ top: [], groups: 0, pieces: 0 });
    // No analytics source is connected: both visit figures are unknown, each with its reason, and never zero.
    expect(b.results.site).toEqual({ value: null, qualified: null, why: "Tracking off" });
    expect(b.results.own).toEqual({ value: null, qualified: null, why: "Tracking off" });
    expect(b.results.credited).toBeNull();
    expect(b.results.delivered).toBe(0);
  });

  it("lists all 22 activities, each with one of the five states and a reason", async () => {
    const b = await read();
    expect(b.activities.map((a) => a.id)).toEqual(FAMILIES.map((f) => f.id));
    expect(b.activities).toHaveLength(22);
    const states = new Set(ACTIVITY_STATES.map((s) => s.id));
    for (const a of b.activities) {
      expect(states.has(a.state), a.id).toBe(true);
      expect(a.why.length, a.id).toBeGreaterThan(10);
      expect(a.why, a.id).not.toMatch(/undefined|null|NaN/);
      expect(a.href.startsWith("/"), a.id).toBe(true);
    }
    // Nothing has been sent, so no activity can be called operating.
    expect(b.activities.filter((a) => a.state === "operating")).toEqual([]);
  });

  it("while no strategy exists, says what its latest run waits for or found, from that run's own record", async () => {
    let n = 0;
    const job = (o: { state: "queued" | "running" | "deferred" | "succeeded"; wake?: string; reason?: string; result?: Record<string, unknown>; minutesAgo?: number }) =>
      t.su.query(
        `insert into ov.jobs (key, class, payload, state, due_at, wake_condition, defer_reason, lease_until, result, updated_at, fairness_key, evidence_class)
         values ($1, 'strategy', '{}', $2, $3, $4, $5, $6, $7, $8, 'strategy', 'simulated')`,
        [`strategy:test:${++n}`, o.state, at(20), o.wake ?? null, o.wake ? (o.reason ?? "test") : null, o.state === "running" ? at(10) : null, o.result ? JSON.stringify(o.result) : null, at(-(o.minutesAgo ?? 0))],
      );
    const clear = () => t.su.query(`delete from ov.jobs where class = 'strategy'`);
    const wait = async () => (await read()).strategyWait;
    // No run on record: nothing is claimed, and the card says only when the first one is written.
    expect(await wait()).toBeNull();

    // A run that found nothing to build on says so in its own words.
    await job({ state: "succeeded", result: { skipped: "no statement from a prospective buyer is on record yet, so there is nothing to build a strategy on" }, minutesAgo: 30 });
    expect(await wait()).toBe("The latest strategy run wrote none: no statement from a prospective buyer is on record yet, so there is nothing to build a strategy on.");
    // A run still under way is told before one that has finished, however recent that one is.
    await job({ state: "deferred", wake: "evidence", minutesAgo: 40 });
    const reading = "Overvoid is first reading its earlier findings again under the current evidence rule, and will withdraw the ones that do not hold. The first strategy is written from what stands, as soon as that reading is complete.";
    expect(await wait()).toBe(reading);
    // So is it while the next scheduled run is queued behind it: that one ends at once, because this one waits.
    await job({ state: "queued" });
    expect(await wait()).toBe(reading);
    await clear();
    // Research already found is being read first: said in the owner's words, with how it ends.
    await job({ state: "deferred", wake: "research", reason: "3 pages the research found are still being read" });
    expect(await wait()).toBe("Overvoid is first reading the pages its research has found, so the first strategy is built on what buyers are saying now. It is written when they have been read, within a few hours at most.");
    await clear();
    await job({ state: "running" });
    expect(await wait()).toBe("The first strategy is being written now.");
    await clear();
    await job({ state: "succeeded", result: { stored: false, reason: "The answer named a product Overvoid does not market." } });
    expect(await wait()).toBe("The latest strategy run stored none. The answer named a product Overvoid does not market.");
    await clear();
    // A run that is only queued says nothing of its own: the card gives the time it is due.
    await job({ state: "queued" });
    expect(await wait()).toBeNull();
    await clear();

    // Waiting for its model: told by why the model is not there yet, as the rest of the briefing tells it.
    await job({ state: "deferred", wake: "capability" });
    await t.su.query(`insert into ov.heartbeats (name, at, detail) values ('tick', $1, '{}') on conflict (name) do update set at = excluded.at`, [at(-2)]);
    try {
      // Nothing is known about why (no model is chosen in this install): only that it waits and starts by itself.
      expect(await wait()).toBe("The first strategy waits for a tested model for this work, and is written once there is one.");
      await t.su.query(`insert into ov.settings (key, value) values ('model.candidates', $1)`, [JSON.stringify(["test-double/deterministic"])]);
      expect(await wait()).toBe("The model you chose for strategy is being tested on Legiit's own cases. The first strategy is written as soon as it has passed.");
      await t.su.query(`insert into ov.exceptions (kind, scope, summary, if_no_answer) values ('model_gate_needs_credit', 'capability:strategy', 'The test stopped for credit.', 'It waits.')`);
      expect(await wait()).toBe("The first strategy waits for AI credit: see “Blocked, and why”.");
      // The provider itself did not answer: a wait of its own, which no model test ends.
      await clear();
      await job({ state: "deferred", wake: "provider" });
      const silent = "The model provider did not answer when the first strategy was asked for. Overvoid asks again by itself.";
      expect(await wait()).toBe(silent);
      // A rate limit or a fault of the model's own also ends when another model passes, so the job records that wake.
      // It is still told as the provider not answering, from the reason the job recorded, not as a missing model.
      await clear();
      await job({ state: "deferred", wake: "capability", reason: "the model provider did not answer. Its rate limit was reached. Overvoid tries again by itself" });
      expect(await wait()).toBe(silent);
    } finally {
      await t.su.query(`delete from ov.exceptions where kind = 'model_gate_needs_credit'`);
      await t.su.query(`delete from ov.settings where key = 'model.candidates'`);
      await t.su.query(`delete from ov.heartbeats where name = 'tick'`);
      await clear();
    }
    expect(await wait()).toBeNull();
  });
});

describe("from seeded records", () => {
  beforeAll(async () => {
    for (const [slug, impressions] of [["local-seo-guide", 4200], ["etsy-seo-tools", 3100], ["hire-a-writer", 900]] as const) await seedBlogImprovement(t.su, { slug, title: slug.replace(/-/g, " "), reasons: ["no_internal_links"], impressions, clicks: 10, position: 8, now: NOW });
    for (let i = 0; i < 4; i++) await seedOpportunity(t.su, { key: `post-${i}`, family: "09-organic-social", angle: `Buyers ask how to brief an SEO freelancer (${i})`, products: ["marketplace"], score: 0.6, now: NOW });
    await seedTicket(t.su, { kind: "seo_low_ctr", url: "https://legiit.com/categories/ctr-0", family: "04-seo", detail: { quote: "CTR 0.5% vs 3.1% expected; 900 impressions" }, at: at(-60) });
    // One campaign whose plan is written and that waits for a decision, and one the strategy proposed that is still being planned.
    await seedCampaign(t.su, { key: "command-center-agencies", title: "Command Center for agencies", state: "ready", product: "command_center" });
    await seedCampaign(t.su, { key: "seo-for-shops", title: "SEO services for shop owners", state: "proposed", planned: false });
    // The seed stamps these with the database's own clock; the briefing's clock here is the test's.
    await t.su.query(`update ov.strategies set created_at = $1`, [at(-90)]);
    await t.su.query(`update ov.campaigns set created_at = $1, updated_at = $1`, [at(-80)]);
    await t.db.tx("ov_app", (c) => syncTeamTasks(c, NOW, { env: {}, evidenceClass: "simulated" }));
    // The scheduler has run: what it is working on is told from the records, not as "not started".
    await t.su.query(`insert into ov.heartbeats (name, at, detail) values ('tick', $1, '{}') on conflict (name) do update set at = excluded.at`, [at(-2)]);
  });

  it("counts what was found and prepared since the previous visit, and only since then", async () => {
    const b = await read(NOW, at(-24 * 60).toISOString());
    expect(b.since.previousVisit).toBe(at(-24 * 60).toISOString());
    expect(line(b.accomplished, "found")).toBe("7 opportunities: 3 improvements to Legiit's own pages and 4 others. It also noted 1 problem on Legiit's own pages.");
    expect(line(b.accomplished, "prepared")).toMatch(/^Version 1 of the marketing strategy, 2 campaign proposals and \d+ assignments for people\.$/);
    // A visit five minutes ago: everything above was already there.
    const recent = await read(at(5), NOW.toISOString());
    expect(line(recent.accomplished, "found")).toBe("Nothing: no source was read in this time.");
    expect(line(recent.accomplished, "prepared")).toBe("Nothing new.");
  });

  it("puts what releases the most prepared work first, then the campaign that waits for a decision, then a job for staff", async () => {
    const b = await read();
    expect(b.blocked.pieces).toBe(7);
    expect(b.blocked.top.map((x) => x.group.title)).toEqual(expect.arrayContaining(["The Legiit blog cannot be published to yet"]));
    for (const x of b.blocked.top) for (const part of [x.group.wants, x.group.missing, x.group.why, x.group.who.text, x.group.unlocks, x.group.meanwhile]) expect(part.length).toBeGreaterThan(10);
    const titles = b.recommendations.map((r) => r.title);
    expect(titles[0]).toMatch(/^(Hand the .+ assignment to Legiit's developers|Allow an account to .+)$/);
    expect(titles).toContain("Decide the campaign “Command Center for agencies”");
    expect(titles.indexOf("Decide the campaign “Command Center for agencies”")).toBeGreaterThan(0);
    expect(b.campaigns).toEqual([{ key: "command-center-agencies", title: "Command Center for agencies", text: "Its plan is written. Approving it publishes nothing by itself: every piece still needs each approval that applies.", href: "/strategy/command-center-agencies" }]);
    // A campaign that is still being planned has nothing to decide yet: it is work in hand, not a recommendation.
    expect(titles.join(" ")).not.toContain("SEO services for shop owners");
    expect(line(b.working, "planning")).toBe("1 campaign the strategy proposed. Its plan is being written.");
    // Every recommendation leads somewhere and says what it rests on; none names a network that is never recommended.
    for (const r of b.recommendations) {
      expect(r.action.href.startsWith("/"), r.title).toBe(true);
      expect(r.text.length, r.title).toBeGreaterThan(10);
      expect(`${r.title} ${r.text}`).not.toMatch(/bluesky|facebook|instagram|threads/i);
    }
    // The developer hand-over opens the assignment itself.
    const handover = b.recommendations.find((r) => r.title.includes("Legiit's developers"));
    expect(handover?.action).toEqual({ href: expect.stringMatching(/^\/attention#task-/), label: "Open the assignment" });
  });

  it("a campaign whose plan is written can be read while its pieces are written, and is told apart from one with no plan yet", async () => {
    const id = await seedCampaign(t.su, { key: "hire-a-developer", title: "Hire a developer without the agency", state: "proposed" });
    await t.su.query(`update ov.campaigns set created_at = $1, updated_at = $1 where id = $2`, [at(-70), id]);
    try {
      const b = await read();
      expect(line(b.working, "planning")).toBe("1 campaign the strategy proposed. Its plan is being written.");
      expect(line(b.working, "campaigns")).toBe("1 campaign is planned, and you can read its plan now. Its pieces are being written. It comes to you for a decision once they are written.");
      expect(b.working.find((l) => l.key === "campaigns")?.link).toEqual({ href: "/strategy", label: "Read the plan" });
      // It waits for no decision yet, so it is not among the campaigns to decide.
      expect(b.campaigns.map((k) => k.key)).toEqual(["command-center-agencies"]);
      // A strategy exists here: nothing is said about waiting for the first one.
      expect(b.strategyWait).toBeNull();
    } finally {
      await t.su.query(`delete from ov.campaigns where id = $1`, [id]);
    }
  });

  it("says that a plan and the reading wait for AI credit when the provider refuses for want of it", async () => {
    // What a campaign-plan job records when the provider refuses the account for want of credit (strategy.ts).
    const summary = `A campaign plan waits because the model provider did not answer, and it tries again by itself. ${PROVIDER_REFUSED_WHY} The provider's own words: "AI Gateway requires a positive credit balance for all requests.".`;
    const { id } = await t.db.tx("ov_app", (c) => openException(c, { kind: "capability", scope: "capability:strategy", summary, tried: [], ifNoAnswer: "It asks again by itself.", smallestFix: "Adding credit is the owner's decision." }));
    // A source that answers: what it returns is still fetched and kept, while reading it needs the model.
    await t.su.query(`insert into ov.sources (id, family, kind, config, active, next_run_at, last_outcome) values ('seed:credit-test', '02-research-listening', 'web.demand', '{}', true, $1, 'read')`, [at(60)]);
    try {
      const b = await read();
      expect(line(b.working, "planning")).toBe("1 campaign the strategy proposed. Its plan waits for AI credit: see “Blocked, and why”.");
      expect(line(b.working, "reading")).toBe("Its one source. What they return is kept, and read later: reading it waits for AI credit: see “Blocked, and why”.");
      await t.su.query(`update ov.exceptions set state = 'resolved', resolved_at = now() where id = $1`, [id]);
      const after = await read();
      expect(line(after.working, "planning")).toBe("1 campaign the strategy proposed. Its plan is being written.");
      expect(line(after.working, "reading")).toBe("Its one source.");
    } finally {
      await t.su.query(`update ov.exceptions set state = 'resolved', resolved_at = now() where id = $1 and state = 'open'`, [id]);
      await t.su.query(`delete from ov.sources where id = 'seed:credit-test'`);
    }
  });

  it("gives each activity its state from its own records", async () => {
    const b = await read();
    const of = (id: string) => b.activities.find((a) => a.id === id)!;
    expect(of("04-seo")).toMatchObject({ state: "blocked", why: expect.stringMatching(/^3 pieces cannot go ahead: the Legiit blog cannot be published to yet\./) });
    expect(of("09-organic-social").state).toBe("blocked");
    expect(of("09-organic-social").why).toMatch(/^4 pieces cannot go ahead: /);
    expect(of("09-organic-social").href).toMatch(/^\/team\/blockers\?open=/);
    // The strategy's own activity says which version is in force.
    expect(of("01-virtual-cmo")).toMatchObject({ state: "preparing", why: "It wrote version 1 of the marketing strategy from what the other activities found, and reviews it on a schedule.", href: "/strategy" });
  });

  it("calls every activity intentionally off while everything is paused, and says who paused one of them", async () => {
    await t.su.query(`insert into ov.pause_controls (scope_kind, scope_id, paused, reason) values ('family', '14-email', true, 'until the new sender is verified')`);
    const one = await read();
    expect(one.activities.find((a) => a.id === "14-email")).toMatchObject({ state: "off", why: "Paused: until the new sender is verified." });
    expect(one.activities.find((a) => a.id === "04-seo")!.state).toBe("blocked");
    await t.su.query(`insert into ov.pause_controls (scope_kind, scope_id, paused) values ('org', '*', true)`);
    const all = await read();
    expect(new Set(all.activities.map((a) => a.state))).toEqual(new Set(["off"]));
    expect(line(all.working, "paused")).toBe("Everything is paused. Nothing is worked on until you resume.");
    await t.su.query(`delete from ov.pause_controls`);
  });
});

describe("the state of one activity", () => {
  const facts = (x: Partial<ActivityFacts>): ActivityFacts => ({ family: "09-organic-social", orgPaused: false, paused: null, sources: 2, reading: 2, unread: 0, stuckWhy: null, making: 0, drafts: 0, waiting: 0, proposed: 0, going: 0, delivered: 0, blocked: 0, blockedBy: null, blockedKey: null, problems: 0, strategy: null, ...x });

  it("is operating only when its work reaches people", () => {
    expect(activityState(facts({ delivered: 3, going: 1, waiting: 2, blocked: 5, blockedBy: "No account may publish posts on X" }))).toEqual({
      state: "operating", href: "/activity",
      why: "3 pieces confirmed in the last 30 days and 1 piece scheduled or on its way. 2 more pieces wait for approval. 5 more pieces cannot go ahead: no account may publish posts on X.",
    });
  });

  it("is awaiting approval when a person's decision is all that stands between its pieces and going out", () => {
    expect(activityState(facts({ waiting: 1 }))).toEqual({ state: "awaiting_approval", href: "/attention", why: "1 piece waits for a person's approval." });
    expect(activityState(facts({ proposed: 4 }))).toEqual({ state: "awaiting_approval", href: "/strategy", why: "4 pieces belong to a campaign that waits for your decision." });
  });

  it("is blocked when its pieces cannot go ahead, or when none of its sources can be read", () => {
    expect(activityState(facts({ blocked: 34, blockedBy: "No account may publish posts on X", blockedKey: "integration:x:x.post.create" }))).toEqual({
      state: "blocked", href: "/team/blockers?open=integration%3Ax%3Ax.post.create#blocker-integration:x:x.post.create", why: "34 pieces cannot go ahead: no account may publish posts on X. It keeps reading its 2 sources.",
    });
    expect(activityState(facts({ reading: 0, stuckWhy: "no Reddit account is granted" }))).toEqual({ state: "blocked", href: "/opportunities?view=sources", why: "None of its 2 sources can be read: no Reddit account is granted." });
  });

  it("is preparing work when it reads, writes or holds drafts and nothing stands in its way", () => {
    expect(activityState(facts({ making: 2, drafts: 9 }))).toEqual({ state: "preparing", href: "/content", why: "Writing 2 pieces. 9 private drafts are finished." });
    expect(activityState(facts({ problems: 3 }))).toEqual({ state: "preparing", href: "/opportunities?view=sources", why: "Reading 2 sources. Nothing it found needs a piece right now. It has noted 3 open problems on Legiit's pages." });
    expect(activityState(facts({ sources: 0, reading: 0 })).why).toBe("Nothing to do yet. It reads no sources of its own, and no piece has been asked of it.");
  });

  it("is intentionally off only when a person paused it", () => {
    expect(activityState(facts({ orgPaused: true, delivered: 3 }))).toEqual({ state: "off", href: "/settings/controls", why: "You paused everything." });
    expect(activityState(facts({ paused: { by: "Sam Operator", reason: null }, blocked: 2 }))).toEqual({ state: "off", href: "/settings/controls", why: "Paused by Sam Operator." });
  });
});

describe("the strategy in a few sentences", () => {
  it("keeps whole sentences and never cuts one", () => {
    expect(sentences("Lead with Command Center. Agencies ask for it by name! Is there more? Yes, a fourth sentence.", 3)).toBe("Lead with Command Center. Agencies ask for it by name! Is there more?");
    expect(sentences("One sentence only.", 3)).toBe("One sentence only.");
  });
});
