/**
 * Lasting lessons (D-047): marketing knowledge accumulates for the system's whole life. Time triggers re-evaluation;
 * only evidence changes a conclusion.
 *
 * The first block runs the learning pass on verified results seeded as fixture rows (as scenario 7 does), so each case
 * controls exactly what the evidence shows:
 * - an established lesson stays in force after the date it used to expire, and a pass with no result in its scope
 *   records "no recent evidence", never failure;
 * - new evidence below the recorded minimum sample leaves it unchanged, recorded as insufficient;
 * - a later comparison at the sample that finds no significant difference, but measures one consistent with what it
 *   was learned from, leaves it in force, recorded as inconclusive (D-050);
 * - later results whose difference is significantly smaller than the one it was learned from contradict it: it is
 *   withdrawn on those grounds (D-050);
 * - a correction to the results it was learned from, read again, invalidates it: withdrawn on those grounds (D-050);
 * - contradictory evidence that meets the sample reverses it, the arm it had set aside is recognized as the better
 *   one, and the whole history stays readable after the reversal (lesson rows, events, dashboard);
 * - a poor audience fit lasts until the account's results change it, then is cleared on them;
 * - a lesson is never removed or ended by time, and its history cannot be rewritten.
 *
 * The second block runs the production pipeline (selection, production with the role harness and the model double,
 * dispatch to the channel double):
 * - a lesson whose old expiry date has passed still sets the arm of new work and is shown to the strategist;
 * - after the selected model changes, the new model is given the same lessons and the work still applies them;
 * - an established lesson leaves the recorded exploration share of new work to the arm it set aside, interleaved by
 *   count, so the alternatives keep producing the evidence that can change it;
 * - only explorations with a usable result on the lesson's metric, or still able to produce one, count toward the
 *   sample a re-evaluation needs (D-050).
 */
import { afterEach, describe, expect, it } from "vitest";
import { asInstaller, fixtureAccount, harness, TEST_HOST, type Harness } from "../support/harness";
import { bootstrap } from "../../src/db/bootstrap";
import { coreHandlers } from "../../src/engine/handlers";
import { writeChoiceVersion } from "../../src/engine/choices";
import type { ChoiceKey } from "../../src/core/operating-choices";
import { chooseVariant } from "../../src/engine/pipeline/variants";
import { planOn } from "../../src/families/kit";
import * as read from "../../src/web/dashboard/read";
import { RESPONDERS } from "../../packages/emulators/src/model-double";
import { capabilities, issueCertificates } from "../../src/roles/harness";
import { familyWorld, sentWith, type FamilyWorld } from "../families/kit";
import type { FamilyContext, OpportunityRow } from "../../src/families/types";

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const SEO = "https://legiit.com/categories/seo";

let h: Harness | null = null;
afterEach(async () => {
  await h?.close();
  h = null;
});

// ---------------------------------------------------------------------------------------------------------------
// Learning pass on fixture results
// ---------------------------------------------------------------------------------------------------------------

async function choice(key: ChoiceKey, scope: string, value: unknown) {
  await asInstaller(h!, (c) =>
    writeChoiceVersion(c, {
      key, scope, value, unit: "test", status: "labelled_assumption", basis: { providerRequirements: [], research: [], firstParty: [] },
      method: "test fixture", changeTrigger: "test fixture", rationale: "small values so a test reaches a decision", uncertainty: "fixture", applicability: scope,
      trial: null, evidenceClass: "simulated", createdBy: "test", now: h!.clock.now(),
    }),
  );
}

async function start() {
  h = await harness({ adapters: [], handlers: coreHandlers, model: null, certify: false });
  await fixtureAccount(h.t.su, "fb-legiit", "legiit", "facebook", "double", ["facebook.page.posts.create"]);
  await choice("learning.min_sample", "account:fb-legiit", 5);
  // A validated change applies to all new work here, so the cases read the lesson's effect directly.
  await choice("learning.rollout_share", "account:fb-legiit", 1);
  await choice("measurement.evaluate_after_hours", "account:fb-legiit", 12);
  // Each case runs the learning pass itself, so the recurring schedules are moved out of the test's time span.
  await h.su(`update ov.schedules set next_due_at = $1`, [new Date(h.clock.now().getTime() + 3650 * DAY)]);
}

/** Monday 00:00 UTC of the week `k` weeks before the current one, plus `hours`. */
function inWeek(k: number, hours: number): Date {
  const now = h!.clock.now();
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) - 7 * k);
  return new Date(d.getTime() + hours * HOUR);
}

/** One verified Facebook post from earlier work with its engagement reading (fixture rows; the send gate is bypassed). */
async function post(p: { hook?: string; products?: string[]; at: Date; engagements: number }) {
  const c = await h!.t.su.connect();
  try {
    await c.query(`set session_replication_role = replica`);
    const gate = (await c.query(`insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome, violations) values ('send', 'fixture', 'fixture', 'h', 'test', true, 'pass', '[]') returning id`)).rows[0].id;
    const wo = (await c.query(
      `insert into ov.work_orders (family, channel, account_id, kind, audience, evidence, angle, destination_url, measurement, role, next_decision_at, state, work_order_gate_id, operation, form, action_kind, variant, meta, products, objective, evidence_class)
       values ('09-organic-social', 'facebook', 'fb-legiit', 'original', '{"intents":[],"descriptors":[],"sellerOnly":false}', '{}', 'fixture', null, '{"metrics":["engagements"],"dependsOn":[]}', 'copywriter', $1, 'closed', $2, 'facebook.page.posts.create', 'post', 'original', $3, '{}', $4, 'buyer_acquisition', 'simulated') returning id`,
      [p.at, gate, p.hook ? { hook: p.hook } : {}, p.products ?? ["marketplace"]],
    )).rows[0].id;
    const a = (await c.query(
      `insert into ov.actions (action_key, work_order_id, channel, operation, account_id, kind, content_hash, state, send_gate_id, verified_at, submitted_at, external_id, payload, evidence_class, created_at)
       values (gen_random_uuid()::text, $1, 'facebook', 'facebook.page.posts.create', 'fb-legiit', 'original', 'h', 'verified', $2, $3, $3, gen_random_uuid()::text, '{}', 'simulated', $3) returning id`,
      [wo, gate, p.at],
    )).rows[0].id;
    await c.query(`insert into ov.action_metrics (action_id, metric, observed_at, age_hours, value, source, evidence_class) values ($1, 'engagements', $2, 24, $3, 'fixture', 'simulated')`, [a, new Date(p.at.getTime() + DAY), p.engagements]);
  } finally {
    await c.query(`set session_replication_role = origin`);
    c.release();
  }
}

const jitter = (i: number) => (i % 3) - 1;
let serial = 0;
async function learn(): Promise<any> {
  const key = `learn:test:${h!.clock.now().toISOString()}:${++serial}`;
  await h!.su(`insert into ov.jobs (key, class, payload, due_at, fairness_key) values ($1, 'learn', '{}', $2, 'learn')`, [key, h!.clock.now()]);
  await h!.tick();
  const [job] = await h!.su(`select state, result, last_error from ov.jobs where key = $1`, [key]);
  expect(job.state, job.last_error ?? "").toBe("succeeded");
  return job.result;
}
const lessons = (dimension = "hook") => h!.su(`select id, status, prefer, statement, evidence, review, supersedes, created_at from ov.lessons where scope = 'account:fb-legiit' and dimension = $1 order by created_at, id`, [dimension]);
const history = (id: string) => h!.su(`select kind, status_before, status_after, detail from ov.lesson_events where lesson_id = $1 order by seq`, [id]);
/** The lessons production gives new work on this account: the query produce.ts runs. */
const inForce = () => h!.su(`select id, statement, dimension, prefer, baseline from ov.lessons where status = 'active' and evidence_class = 'simulated' and scope = any($1) order by created_at desc`, [["account:fb-legiit"]]);
const advanceDays = (d: number) => h!.clock.advance(d * 24 * 3600);

/** Six of each hook in the latest full week: `win` well ahead of `lose`. */
async function week(win: string, lose: string, k = 1) {
  for (let i = 0; i < 6; i++) {
    await post({ hook: win, at: inWeek(k, 10 + i * 12), engagements: 25 + jitter(i) });
    await post({ hook: lose, at: inWeek(k, 16 + i * 12), engagements: 10 + jitter(i) });
  }
}

describe("lasting lessons: the learning pass", () => {
  it("an established lesson keeps influencing decisions after its old expiry date; no recent evidence is not evidence against it", async () => {
    await start();
    await week("question", "statement");
    await learn();
    const [lesson] = await lessons();
    expect(lesson).toMatchObject({ status: "active", prefer: { arm: "question" }, supersedes: null });
    expect((await history(lesson.id)).map((e) => e.kind)).toEqual(["learned", "confirmed"]);
    // A lesson made now carries no expiry at all.
    expect((await h!.su(`select expires_at from ov.lessons where id = $1`, [lesson.id]))[0].expires_at).toBeNull();

    // 45 days on: past the 30-day horizon at which every lesson used to expire. Its results are still in the window
    // (twice the horizon) and still show the difference, so it is confirmed, not ended.
    advanceDays(45);
    const r1 = await learn();
    expect(r1.reviewed).toMatchObject({ confirmed: 1 });
    expect((await lessons())[0]).toMatchObject({ status: "active", review: { outcome: "confirmed" } });

    // 75 days on: no verified result in the account's scope is left in the window. The lesson stands, and the pass
    // records that it found no recent evidence, which is not evidence that it stopped working.
    advanceDays(30);
    const r2 = await learn();
    expect(r2.reviewed).toMatchObject({ no_recent_evidence: 1 });
    const [after] = await lessons();
    expect(after).toMatchObject({ status: "active", review: { outcome: "no_recent_evidence" } });
    expect(after.review.detail).toMatch(/absence of evidence is not evidence/);
    expect((await history(lesson.id)).map((e) => e.kind)).toEqual(["learned", "confirmed", "no_recent_evidence"]);

    // Production still reads it, and it still decides the arm of new work (the first item after it applies it).
    const force = await inForce();
    expect(force.map((l) => l.id)).toEqual([lesson.id]);
    const chosen = chooseVariant("facebook", "post", force as any, () => 0.99, 0.2, new Map([[lesson.id, { applied: 0, explored: 0 }]]));
    expect(chosen).toMatchObject({ variant: { hook: "question" }, applied: [lesson.id], explored: [] });
  }, 180_000);

  it("new evidence below the recorded minimum sample does not erase or invalidate it", async () => {
    await start();
    await week("question", "statement");
    await learn();
    const [lesson] = await lessons();

    // Seventy days on, the old results have left the window. Three new posts of each hook point the other way, which
    // is below the recorded minimum sample of five: nothing can be concluded from them.
    advanceDays(70);
    for (let i = 0; i < 3; i++) {
      await post({ hook: "statement", at: inWeek(1, 10 + i * 12), engagements: 30 + jitter(i) });
      await post({ hook: "question", at: inWeek(1, 16 + i * 12), engagements: 8 + jitter(i) });
    }
    const r = await learn();
    expect(r.reversed).toBe(0);
    expect(r.reviewed).toMatchObject({ insufficient: 1 });
    expect(await lessons()).toMatchObject([{ id: lesson.id, status: "active", prefer: { arm: "question" }, review: { outcome: "insufficient" } }]);
    expect((await history(lesson.id)).map((e) => e.kind)).toEqual(["learned", "confirmed", "insufficient"]);
    expect((await inForce()).map((l) => l.id)).toEqual([lesson.id]);
  }, 180_000);

  it("a later comparison that is inconclusive leaves it in force: no significant difference, but consistent with what it was learned from (D-050)", async () => {
    await start();
    await week("question", "statement");
    await learn();
    const [lesson] = await lessons();
    expect(lesson.evidence.basis).toMatchObject({ metric: "engagements", minSample: 5 });

    // Seventy days on, the old results have left the window. New results meet the minimum sample; questions are still
    // ahead by about what the lesson measured, but the results are too noisy for a significant difference.
    const q = [0, 60, 2, 55, 1, 40];
    const st = [10, 11, 9, 30, 0, 20];
    advanceDays(70);
    for (let i = 0; i < 6; i++) {
      await post({ hook: "question", at: inWeek(1, 10 + i * 12), engagements: q[i]! });
      await post({ hook: "statement", at: inWeek(1, 16 + i * 12), engagements: st[i]! });
    }
    const r = await learn();
    expect(r).toMatchObject({ withdrawn: 0, contradicted: 0, invalidated: 0, reversed: 0 });
    expect(r.reviewed).toMatchObject({ inconclusive: 1 });
    const [after] = await lessons();
    expect(after).toMatchObject({ id: lesson.id, status: "active", prefer: { arm: "question" }, review: { outcome: "inconclusive" } });
    expect(after.review.detail).toMatch(/consistent with it on engagements .*the lesson stays in force/);
    expect((await history(lesson.id)).map((e) => e.kind)).toEqual(["learned", "confirmed", "inconclusive"]);
    expect((await inForce()).map((l) => l.id)).toEqual([lesson.id]);
  }, 180_000);

  it("genuinely contradicting evidence withdraws it: at the sample, the difference it rests on is significantly smaller now (D-050)", async () => {
    await start();
    await week("question", "statement");
    await learn();
    const [lesson] = await lessons();

    // Seventy days on, questions and statements draw the same, on tight samples: the 15-point advantage the lesson
    // was learned from is not there now.
    advanceDays(70);
    for (let i = 0; i < 6; i++) {
      await post({ hook: "question", at: inWeek(1, 10 + i * 12), engagements: 20 + jitter(i) });
      await post({ hook: "statement", at: inWeek(1, 16 + i * 12), engagements: 20 + jitter(i + 1) });
    }
    const r = await learn();
    expect(r).toMatchObject({ withdrawn: 1, contradicted: 1, invalidated: 0, reversed: 0 });
    expect(await lessons()).toMatchObject([{ id: lesson.id, status: "superseded", prefer: { arm: "question" } }]);
    const events = await history(lesson.id);
    expect(events.map((e) => [e.kind, e.status_before, e.status_after])).toEqual([["learned", null, "active"], ["confirmed", "active", "active"], ["contradicted", "active", "superseded"]]);
    expect(events[2]!.detail).toMatchObject({ why: expect.stringMatching(/later results contradict it on engagements: difference .* against 15\.000 when learned/), figures: { metric: "engagements", minSample: 5, z: expect.any(Number) } });
    expect(await inForce()).toEqual([]);
  }, 180_000);

  it("invalidated evidence withdraws it: the results it was learned from, corrected and read again, no longer show it (D-050)", async () => {
    await start();
    await week("question", "statement");
    await learn();
    const [lesson] = await lessons();
    expect(Object.values(lesson.evidence.basis.arms as Record<string, string[]>).flat()).toHaveLength(12);

    // The provider corrects the question posts' readings: they drew what the statement posts drew. Nothing new has
    // arrived; the lesson's own evidence no longer supports it.
    await h!.su(
      `update ov.action_metrics m set value = 10 from ov.actions a join ov.work_orders w on w.id = a.work_order_id
        where m.action_id = a.id and w.variant->>'hook' = 'question'`,
    );
    const r = await learn();
    expect(r).toMatchObject({ withdrawn: 1, invalidated: 1, contradicted: 0, reversed: 0 });
    expect(await lessons()).toMatchObject([{ id: lesson.id, status: "superseded" }]);
    const events = await history(lesson.id);
    expect(events.map((e) => e.kind)).toEqual(["learned", "confirmed", "invalidated"]);
    expect(events[2]!.detail).toMatchObject({ why: expect.stringMatching(/results it was learned from, read again, no longer show it on engagements/), figures: { results: 12, noLongerCounted: 0 } });
    expect(await inForce()).toEqual([]);
  }, 180_000);

  it("sufficient contradictory evidence reverses it: the approach it set aside is recognized as better, and the history stays readable", async () => {
    await start();
    await week("question", "statement");
    await learn();
    const [old] = await lessons();

    // Seventy days on, the account's audience has changed: statements now draw far more than questions, on samples
    // that meet the recorded minimum.
    advanceDays(70);
    await week("statement", "question");
    const r = await learn();
    expect(r.reversed).toBe(1);
    const [was, now] = await lessons();
    expect(was).toMatchObject({ id: old.id, status: "superseded", prefer: { arm: "question" } });
    expect(now).toMatchObject({ status: "active", prefer: { arm: "statement" }, supersedes: old.id, evidence: { follows: { lessonId: old.id, preferred: "question", reversal: true } } });
    expect(now.statement).toMatch(/reverses an earlier lesson on this account that had preferred "question"/);

    // The earlier conclusion, its evidence and the reason it changed are all kept.
    const oldHistory = await history(old.id);
    expect(oldHistory.map((e) => [e.kind, e.status_before, e.status_after])).toEqual([["learned", null, "active"], ["confirmed", "active", "active"], ["reversed", "active", "superseded"]]);
    expect(oldHistory[2]!.detail).toMatchObject({ why: expect.stringMatching(/"statement" now beats "question"/), figures: { metric: "engagements", minSample: 5 } });
    expect(was.evidence).toMatchObject({ arms: expect.any(Array), z: expect.any(Number) });
    expect((await history(now.id)).map((e) => e.kind)).toEqual(["learned", "confirmed"]);
    expect((await history(now.id))[0]!.detail).toMatchObject({ follows: old.id, reversal: true });

    // The dashboard shows both, the one in force first, each with its history.
    const shown = await h!.t.db.tx("ov_app", (c) => read.learning(c));
    const mine = shown.lessons.filter((l) => l.scope === "account:fb-legiit");
    expect(mine.map((l) => [l.id, l.status])).toEqual([[now.id, "active"], [old.id, "superseded"]]);
    expect(mine[0]!).toMatchObject({ follows: old.id, lastReview: { outcome: "confirmed" } });
    expect(mine[1]!.history.map((x) => x.kind)).toEqual(["learned", "confirmed", "reversed"]);

    // A third conclusion on the same question names the second, so the lineage reads back to the first.
    advanceDays(70);
    await week("question", "statement");
    await learn();
    const chain = await lessons();
    expect(chain.map((l) => [l.prefer.arm, l.status])).toEqual([["question", "superseded"], ["statement", "superseded"], ["question", "active"]]);
    expect(chain[2]!.supersedes).toBe(chain[1]!.id);
    expect(chain[1]!.supersedes).toBe(chain[0]!.id);
  }, 180_000);

  it("a poor audience fit lasts until the account's own results change it, and is cleared on them", async () => {
    await start();
    // Marketplace work on this Page drew well below its Command Center work (the same priority class).
    for (let i = 0; i < 6; i++) {
      await post({ products: ["marketplace"], at: inWeek(1, 10 + i * 12), engagements: 6 + jitter(i) });
      await post({ products: ["command_center"], at: inWeek(1, 16 + i * 12), engagements: 24 + jitter(i) });
    }
    await learn();
    const [fit] = await lessons("fit:marketplace");
    expect(fit).toMatchObject({ status: "active", prefer: { arm: false, product: "marketplace" } });

    // Long after the old expiry date and with no result in the window, it still stands.
    advanceDays(75);
    await learn();
    expect(await lessons("fit:marketplace")).toMatchObject([{ id: fit.id, status: "active", review: { outcome: "no_recent_evidence" } }]);

    // Planning keeps a bounded share of the product's work on the account while another account fits (the recorded
    // exploration share), so the results that can change the lesson keep arriving.
    const ctx: FamilyContext = {
      now: h!.clock.now(),
      granted: [
        { accountId: "fb-legiit", identity: "legiit", channel: "facebook", operation: "facebook.page.posts.create", status: "verified_live" } as any,
        { accountId: "x-legiit", identity: "legiit", channel: "x", operation: "x.posts.create", status: "verified_live" } as any,
      ],
      destinations: [{ url: SEO, product: "marketplace", group: "legiit_com", status: "healthy", destinationClass: "buyer", title: "SEO" }],
      poorFit: [{ accountId: "fb-legiit", product: "marketplace", lessonId: fit.id }],
      exploreShare: 0.2,
    };
    const opp = (i: number): OpportunityRow => ({ id: `o${i}`, family: "09-organic-social", origin: "listening", finding_ids: [], products: ["marketplace"], objective: "buyer_acquisition", audience_intents: ["buyer"], angle: `agencies hiring an SEO freelancer, case ${i}`, work_kind: "original", channel: null, account_id: null, destination_url: SEO, mention_target: null, locale: null, deadline: null, meta: {}, evidence_class: "simulated" });
    const plans = Array.from({ length: 200 }, (_, i) => planOn(ctx, opp(i), { channels: ["facebook", "x"], actionKind: "original", metrics: ["engagements"] } as any));
    const onFit = plans.filter((p) => p.some((d) => d.accountId === "fb-legiit"));
    expect(onFit.length / plans.length).toBeGreaterThan(0.1);
    expect(onFit.length / plans.length).toBeLessThan(0.3);
    for (const p of onFit) for (const d of p) expect(d.meta?.fitExplored).toEqual([{ accountId: "fb-legiit", product: "marketplace", lessonId: fit.id }]);
    for (const p of plans.filter((x) => !onFit.includes(x))) expect(p[0]!.meta?.fitSkipped).toEqual([expect.objectContaining({ accountId: "fb-legiit" })]);
    // The same opportunity always draws the same way, so a replan agrees.
    expect(planOn(ctx, opp(3), { channels: ["facebook", "x"], actionKind: "original", metrics: ["engagements"] } as any)).toEqual(plans[3]);

    // That explored work shows the product doing as well as the account's other work now: the fit is cleared.
    for (let i = 0; i < 6; i++) {
      await post({ products: ["marketplace"], at: inWeek(1, 10 + i * 12), engagements: 20 + jitter(i) });
      await post({ products: ["command_center"], at: inWeek(1, 16 + i * 12), engagements: 20 + jitter(i + 1) });
    }
    await learn();
    expect(await lessons("fit:marketplace")).toMatchObject([{ id: fit.id, status: "superseded" }]);
    expect((await history(fit.id)).map((e) => e.kind)).toEqual(["learned", "confirmed", "no_recent_evidence", "fit_cleared"]);
  }, 180_000);

  it("no role removes a lesson or ends one by time, its history cannot be rewritten, and a redeploy keeps both", async () => {
    await start();
    await week("question", "statement");
    await learn();
    const [lesson] = await lessons();
    for (const role of ["ov_learning", "ov_app"] as const) {
      await expect(h!.t.db.tx(role, (c) => c.query(`delete from ov.lessons where id = $1`, [lesson.id]))).rejects.toThrow();
    }
    await expect(h!.t.db.tx("ov_learning", (c) => c.query(`update ov.lessons set status = 'expired' where id = $1`, [lesson.id]))).rejects.toThrow(/not ended by time/);
    await expect(h!.su(`update ov.lessons set status = 'expired' where id = $1`, [lesson.id])).rejects.toThrow(/not ended by time/);
    await expect(h!.su(`update ov.lesson_events set kind = 'withdrawn' where lesson_id = $1`, [lesson.id])).rejects.toThrow(/append-only/);
    await expect(h!.su(`delete from ov.lesson_events where lesson_id = $1`, [lesson.id])).rejects.toThrow(/append-only/);
    await expect(h!.t.db.tx("ov_app", (c) => c.query(`insert into ov.lesson_events (lesson_id, kind, status_after, evidence_class) values ($1, 'withdrawn', 'superseded', 'simulated')`, [lesson.id]))).rejects.toThrow();
    expect(await lessons()).toMatchObject([{ id: lesson.id, status: "active" }]);

    // A redeploy runs the installer again on the same database: the knowledge and its history are as they were.
    const before = { lessons: await h!.su(`select * from ov.lessons order by id`), events: await h!.su(`select * from ov.lesson_events order by seq`) };
    const c = await h!.t.su.connect();
    try {
      await bootstrap(c, { env: "test", projectRef: h!.t.name, host: TEST_HOST, now: h!.clock.now() });
    } finally {
      c.release();
    }
    expect(await h!.su(`select * from ov.lessons order by id`)).toEqual(before.lessons);
    expect(await h!.su(`select * from ov.lesson_events order by seq`)).toEqual(before.events);
    await learn();
    expect(await lessons()).toMatchObject([{ id: lesson.id, status: "active" }]);
  }, 180_000);
});

// ---------------------------------------------------------------------------------------------------------------
// The production pipeline
// ---------------------------------------------------------------------------------------------------------------

const NEXT_MODEL = "test-double/next-1";
const statementsSeen: Array<{ statements: string[]; at: number }> = [];
const modelsSeen: string[] = [];
afterEach(() => {
  statementsSeen.length = 0;
  modelsSeen.length = 0;
});

async function xWorld(): Promise<{ w: FamilyWorld; lessonId: string }> {
  const w = await familyWorld({
    model: {
      onCall: (c) => modelsSeen.push(`${c.roleId}:${c.modelId}`),
      overrides: {
        strategist: (input: any) => {
          statementsSeen.push({ statements: (input.lessons as Array<{ statement: string }>).map((l) => l.statement), at: modelsSeen.length });
          return RESPONDERS.strategist!(input);
        },
      },
    },
  });
  await w.account("x-legiit", "x", ["x.posts.create"]);
  await w.choice("posting.max_per_day", "account:x-legiit", 12);
  await w.destination({ url: SEO, product: "marketplace", title: "SEO services" });
  // Learned 90 days ago from this account's own results; before D-047 it would have expired 60 days ago.
  const now = w.h.clock.now().getTime();
  const [l] = await w.q(
    `insert into ov.lessons (scope, statement, evidence, status, expires_at, dimension, prefer, metric, baseline, evidence_class, rollback_trigger, created_at)
     values ('account:x-legiit', $1, '{"fixture":true}', 'active', $2, 'link', '{"arm":true}', 'qualified_visits', '{"rolloutShare":1}', 'simulated', '{"metric":"qualified_visits","belowArm":"false"}', $3) returning id`,
    ["LESSON-LINKS Posts on this account with a link brought qualified visits; link-free posts brought none.", new Date(now - 60 * DAY), new Date(now - 90 * DAY)],
  );
  return { w, lessonId: l.id };
}

const listening = (summary: string) => ({ kind: "question", summary, quote: summary, products: ["marketplace"], evidenceStrength: 0.8, meta: { buyerIntent: "buyer" } });
async function sendOne(w: FamilyWorld, marker: string) {
  await w.ingest("02-research-listening", [listening(`${marker} agency owners who want to hire an SEO freelancer for technical audits`)]);
  for (let i = 0; i < 24 && sentWith(w, marker).length < 1; i++) await w.run(1);
  const sent = sentWith(w, marker);
  expect(sent, marker).toHaveLength(1);
  const [wo] = await w.q(`select wo.id, wo.variant, v.inputs from ov.work_orders wo join ov.assets a on a.work_order_id = wo.id join ov.asset_versions v on v.asset_id = a.id where wo.angle like $1`, [`%${marker}%`]);
  return { payload: JSON.stringify(sent[0]!.payload), wo };
}
const appliedTo = async (w: FamilyWorld, lessonId: string, woId: string) => (await w.q(`select 1 from ov.lesson_applications where lesson_id = $1 and work_order_id = $2`, [lessonId, woId])).length === 1;

describe("lasting lessons: the production pipeline", () => {
  it("a lesson past its old expiry date still sets new work; after the selected model changes, the new model gets the same lessons and the work still applies them", async () => {
    const { w, lessonId } = await xWorld();
    await w.choice("experiment.share", "account:x-legiit", 0.2);

    const first = await sendOne(w, "LASTING-ONE");
    expect(first.payload).toContain(SEO);
    expect(first.wo.variant).toMatchObject({ link: true });
    expect(await appliedTo(w, lessonId, first.wo.id)).toBe(true);
    expect(first.wo.inputs.lessons).toContain(lessonId);
    expect(statementsSeen.flatMap((s) => s.statements).some((s) => s.startsWith("LESSON-LINKS"))).toBe(true);
    expect(modelsSeen.some((m) => m.startsWith("strategist:") && !m.endsWith(NEXT_MODEL))).toBe(true);

    // The owner's model selection moves every capability to another certified model (a new model or provider).
    await w.h.deps.db.tx("ov_gate", async (c) => {
      for (const cap of capabilities()) {
        await c.query(`insert into ov.settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value`, [`model.capability.${cap}`, { modelId: NEXT_MODEL }]);
        await issueCertificates(c, { capability: cap, modelId: NEXT_MODEL, report: { fixture: "lasting lessons: model change" }, at: w.h.clock.now() });
      }
    });
    statementsSeen.length = 0;
    const before = modelsSeen.length;

    const second = await sendOne(w, "LASTING-TWO");
    const calls = modelsSeen.slice(before);
    expect(calls.filter((m) => m.startsWith("strategist:"))).toEqual([`strategist:${NEXT_MODEL}`]);
    expect(calls.filter((m) => m.startsWith("copywriter:")).every((m) => m.endsWith(NEXT_MODEL))).toBe(true);
    // The knowledge lives in the database, not in a model: the new model is shown the same lesson and the work applies it.
    expect(statementsSeen.flatMap((s) => s.statements).some((s) => s.startsWith("LESSON-LINKS"))).toBe(true);
    expect(second.payload).toContain(SEO);
    expect(await appliedTo(w, lessonId, second.wo.id)).toBe(true);
    expect((await w.q(`select model_id from ov.role_runs where role_id = 'strategist' order by created_at desc limit 1`))[0].model_id).toBe(NEXT_MODEL);
  }, 600_000);

  it("an established lesson leaves the recorded exploration share of new work to the arm it set aside, so its evidence keeps arriving", async () => {
    const { w, lessonId } = await xWorld();
    await w.choice("experiment.share", "account:x-legiit", 0.2);
    const marks = ["EXPLORE-A", "EXPLORE-B", "EXPLORE-C", "EXPLORE-D", "EXPLORE-E"];
    const out: Array<{ link: unknown; applied: boolean; explored: boolean; inputs: any; statements: string[] }> = [];
    for (const m of marks) {
      statementsSeen.length = 0;
      const r = await sendOne(w, m);
      out.push({
        link: r.wo.variant.link,
        applied: await appliedTo(w, lessonId, r.wo.id),
        explored: (await w.q(`select 1 from ov.lesson_explorations where lesson_id = $1 and work_order_id = $2`, [lessonId, r.wo.id])).length === 1,
        inputs: r.wo.inputs,
        statements: statementsSeen.flatMap((s) => s.statements),
      });
    }
    // Four of five apply the lesson; the fifth tests the arm it set aside and is recorded as doing so.
    expect(out.map((o) => [o.link, o.applied, o.explored])).toEqual([[true, true, false], [true, true, false], [true, true, false], [true, true, false], [false, false, true]]);
    expect(out[4]!.inputs.exploredAgainst).toEqual([lessonId]);
    // The strategist is not told to use links for the item that tests going without one.
    expect(out[4]!.statements.some((s) => s.startsWith("LESSON-LINKS"))).toBe(false);
    expect(out[0]!.statements.some((s) => s.startsWith("LESSON-LINKS"))).toBe(true);
    // The lesson itself is untouched: still in force for the next work.
    expect((await w.q(`select status from ov.lessons where id = $1`, [lessonId]))[0].status).toBe("active");
  }, 600_000);

  it("explores only as far as a re-evaluation needs, and explores again once those results leave the window learning compares (D-048)", async () => {
    const { w, lessonId } = await xWorld();
    // A high share and a sample of one make each step visible in a few items; the window is the seeded horizon's two.
    await w.choice("experiment.share", "account:x-legiit", 0.5);
    await w.choice("learning.min_sample", "account:x-legiit", 1);
    const step = async (m: string) => {
      const r = await sendOne(w, m);
      return { id: r.wo.id as string, link: r.wo.variant.link, applied: await appliedTo(w, lessonId, r.wo.id), explored: (await w.q(`select 1 from ov.lesson_explorations where lesson_id = $1 and work_order_id = $2`, [lessonId, r.wo.id])).length === 1 };
    };
    const first = [await step("SIZE-A"), await step("SIZE-B"), await step("SIZE-C"), await step("SIZE-D")];
    // At the share alone the fourth would test the arm again (2 of 4); one exploration in the window is what the next
    // review needs, so the third and fourth apply the lesson.
    expect(first.map((o) => [o.link, o.applied, o.explored])).toEqual([[true, true, false], [false, false, true], [true, true, false], [true, true, false]]);

    // That exploration leaves the results window (twice learning.horizon_days): the next review would have nothing
    // fresh on the arm set aside, so new work tests it again.
    const [{ horizon }] = await w.q(`select (value #>> '{}')::numeric as horizon from ov.operating_choices where key = 'learning.horizon_days' and scope = 'global' and superseded_at is null`);
    await w.h.su(`update ov.lesson_explorations set explored_at = $2 where lesson_id = $1`, [lessonId, new Date(w.h.clock.now().getTime() - (Number(horizon) * 2 + 1) * DAY)]);
    const again = await step("SIZE-E");
    expect([again.link, again.applied, again.explored]).toEqual([false, false, true]);
    expect((await w.q(`select status from ov.lessons where id = $1`, [lessonId]))[0].status).toBe("active");
  }, 600_000);

  it("counts toward the sample only exploration with a usable result on the lesson's metric or still able to produce one (D-050)", async () => {
    const { w, lessonId } = await xWorld();
    await w.choice("experiment.share", "account:x-legiit", 0.5);
    await w.choice("learning.min_sample", "account:x-legiit", 1);
    const step = async (m: string) => {
      const r = await sendOne(w, m);
      return { id: r.wo.id as string, applied: await appliedTo(w, lessonId, r.wo.id), explored: (await w.q(`select 1 from ov.lesson_explorations where lesson_id = $1 and work_order_id = $2`, [lessonId, r.wo.id])).length === 1 };
    };
    const reading = (id: string, metrics: string[]) =>
      w.h.su(`insert into ov.learning_readings (work_order_id, metrics, read_at, evidence_class) values ($1, $2, $3, 'simulated') on conflict (work_order_id) do update set metrics = excluded.metrics`, [id, metrics, w.h.clock.now()]);
    // The exploration is delivered and not yet measured: it can still produce the sample, so the next work applies.
    const [a, b, c] = [await step("USABLE-A"), await step("USABLE-B"), await step("USABLE-C")];
    expect([a, b, c].map((o) => [o.applied, o.explored])).toEqual([[true, false], [false, true], [true, false]]);

    // Learning read it and found no value on the lesson's metric (qualified visits): it ended without usable evidence
    // and no longer counts, so new work tests the arm set aside again, within the share.
    await reading(b.id, ["engagements"]);
    const d = await step("USABLE-D");
    expect([d.applied, d.explored]).toEqual([false, true]);

    // This one produced a reading on the lesson's metric: usable evidence reaches the sample, and the lesson applies.
    await reading(d.id, ["engagements", "qualified_visits"]);
    const e = await step("USABLE-E");
    expect([e.applied, e.explored]).toEqual([true, false]);
    expect((await w.q(`select status from ov.lessons where id = $1`, [lessonId]))[0].status).toBe("active");
  }, 600_000);
});
