/**
 * Scenario 7, learning quality (plan section 13). The learning pass runs on verified results seeded as fixture rows, so
 * each case controls exactly what the evidence shows:
 * - high-view, poor-fit creative against lower-reach, better-quality creative (OD-03: qualified people over volume);
 * - delayed attribution and a later correction reopen a decision;
 * - a novelty spike, a proven change that later regresses (automatic internal rollback, no review), seasonality;
 * - small samples, stale and out-of-window readings, bot traffic and a missing analytics feed;
 * - frequency raised on demonstrated results and lowered on fatigue or deliverability signals (posting, newsletter
 *   spacing, outreach volume);
 * - recruitment outcomes and a lower-priority product drawing several times the traffic of primary buyer content;
 * - new, returning and unknown visits kept apart in what is learned;
 * - the learning worker cannot change evaluator criteria, score definitions, budgets, Chris's priorities or other
 *   controls.
 * Missing data never reads as poor performance, and holds back only the decisions that depend on it.
 */
import { afterEach, describe, expect, it } from "vitest";
import type pg from "pg";
import { asInstaller, harness, fixtureAccount, type Harness } from "../support/harness";
import { coreHandlers } from "../../src/engine/handlers";
import { writeChoiceVersion } from "../../src/engine/choices";
import type { ChoiceKey } from "../../src/core/operating-choices";
import { DIMENSIONS } from "../../src/engine/pipeline/variants";
import { validateNoRecruitmentSteps } from "../../src/core/policy/seller-rule";

const HOUR = 3600_000;
const DAY = 24 * HOUR;

let h: Harness | null = null;
afterEach(async () => {
  await h?.close();
  h = null;
});

async function start(accounts: Array<[id: string, channel: string, provider: string, ops: string[]]>, opts: { visits?: boolean; minSample?: number } = {}) {
  h = await harness({ adapters: [], handlers: coreHandlers, model: null, certify: false });
  for (const [id, channel, provider, ops] of accounts) {
    await fixtureAccount(h.t.su, id, "legiit", channel, provider, ops);
    await choice("learning.min_sample", `account:${id}`, opts.minSample ?? 5);
    await choice("learning.rollout_share", `account:${id}`, 0.25);
    await choice("measurement.evaluate_after_hours", `account:${id}`, 12);
  }
  if (opts.visits !== false) await h.su(`insert into ov.capability_status (operation, account_id, status) values ('ga4.sessions.read', '*', 'tested_in_sandbox') on conflict do nothing`);
  // Each case runs the learning pass itself (learn() below) and reads that pass's result, so the recurring schedules
  // (the daily learning pass among them) are moved out of the test's time span.
  await h.su(`update ov.schedules set next_due_at = $1`, [new Date(h.clock.now().getTime() + 3650 * DAY)]);
}

/** Evaluator criteria and other fixture values are recorded the way the owner or the installer records them, not by
 * the learning role (which may not write them). */
async function choice(key: ChoiceKey, scope: string, value: unknown, at?: Date) {
  await asInstaller(h!, (c) =>
    writeChoiceVersion(c, {
      key, scope, value, unit: "test", status: "labelled_assumption", basis: { providerRequirements: [], research: [], firstParty: [] },
      method: "test fixture", changeTrigger: "test fixture", rationale: "small values so a test reaches a decision", uncertainty: "fixture", applicability: scope,
      trial: null, evidenceClass: "simulated", createdBy: "test", now: at ?? h!.clock.now(),
    }),
  );
}

/** Monday 00:00 UTC of the week `k` weeks before the current one, plus `hours`. */
function inWeek(k: number, hours: number): Date {
  const now = h!.clock.now();
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) - 7 * k);
  return new Date(d.getTime() + hours * HOUR);
}
const ago = (hours: number) => new Date(h!.clock.now().getTime() - hours * HOUR);

interface Visit { qualified?: boolean; bot?: boolean; status?: "new" | "returning" | "unknown"; id?: string }
interface Post {
  account: string;
  channel: string;
  operation: string;
  family?: string;
  kind?: string;
  form?: string;
  variant?: Record<string, unknown>;
  products?: string[];
  declared: string[];
  destination?: string | null;
  at: Date;
  readings?: Record<string, number | null>;
  /** Age of the readings; the default is past the evaluation age. */
  readingAge?: number;
  visits?: Visit[];
  registrations?: Array<"buyer" | "seller" | "unknown">;
  segment?: string;
  /** "failed" with a bounce receipt, for outreach that bounced. */
  bounced?: boolean;
  lessonId?: string;
}

let serial = 0;
/** One verified action from earlier work, with its readings, visits and outcomes (fixture rows). */
async function post(p: Post): Promise<string> {
  const c = await h!.t.su.connect();
  try {
    // Fixture rows only: the send-gate trigger is bypassed for this superuser session; the check constraints hold.
    await c.query(`set session_replication_role = replica`);
    const gate = (await c.query(`insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome, violations) values ('send', 'fixture', 'fixture', 'h', 'test', true, 'pass', '[]') returning id`)).rows[0].id;
    const kind = p.kind ?? "original";
    const destination = p.destination === undefined ? "https://legiit.com/categories/seo" : p.destination;
    const wo = (await c.query(
      `insert into ov.work_orders (family, channel, account_id, kind, audience, evidence, angle, destination_url, measurement, role, next_decision_at, state, work_order_gate_id, operation, form, action_kind, variant, meta, products, objective, evidence_class)
       values ($1, $2, $3, $4, $5, '{}', 'fixture', $6, $7, 'copywriter', $8, 'closed', $9, $10, $11, $4, $12, '{}', $13, 'buyer_acquisition', 'simulated') returning id`,
      [p.family ?? "09-organic-social", p.channel, p.account, kind, { intents: [], descriptors: [], sellerOnly: false, ...(p.segment ? { segment: p.segment } : {}) }, destination, { metrics: p.declared, dependsOn: [] }, p.at, gate, p.operation, p.form ?? "post", p.variant ?? {}, p.products ?? ["marketplace"]],
    )).rows[0].id;
    const state = p.bounced ? "failed" : "verified";
    const a = (await c.query(
      `insert into ov.actions (action_key, work_order_id, channel, operation, account_id, kind, content_hash, state, send_gate_id, verified_at, submitted_at, external_id, payload, evidence_class, created_at)
       values (gen_random_uuid()::text, $1, $2, $3, $4, $5, 'h', $6, $7, $8, $9, gen_random_uuid()::text, $10, 'simulated', $9) returning id`,
      [wo, p.channel, p.operation, p.account, kind, state, gate, p.bounced ? null : p.at, p.at, p.segment ? { segment: p.segment } : {}],
    )).rows[0].id;
    if (p.bounced) await c.query(`insert into ov.receipts (action_id, kind, evidence, evidence_class) values ($1, 'failed', $2, 'simulated')`, [a, { bounce: { id: `b${++serial}`, from: "mailer-daemon@example.test" } }]);
    if (p.lessonId) await c.query(`insert into ov.lesson_applications (lesson_id, work_order_id) values ($1, $2)`, [p.lessonId, wo]);
    for (const [metric, value] of Object.entries(p.readings ?? {})) {
      await c.query(`insert into ov.action_metrics (action_id, metric, observed_at, age_hours, value, source, evidence_class) values ($1, $2, $3, $4, $5, 'fixture', 'simulated')`, [a, metric, new Date(p.at.getTime() + (p.readingAge ?? 24) * HOUR), p.readingAge ?? 24, value]);
    }
    for (const v of p.visits ?? []) await visit(c, a, p.at, v);
    for (const r of p.registrations ?? []) {
      const id = `reg-${++serial}`;
      await c.query(`insert into ov.outcomes (event_id, type, registration_type, excluded, action_id, occurred_at, evidence_class) values ($1, 'registration', $2, $3, $4, $5, 'simulated')`, [id, r, r !== "buyer", a, new Date(p.at.getTime() + HOUR)]);
    }
    return a;
  } finally {
    await c.query(`set session_replication_role = origin`);
    c.release();
  }
}

async function visit(c: pg.PoolClient, actionId: string, at: Date, v: Visit) {
  const id = v.id ?? `ev-${++serial}`;
  await c.query(`insert into ov.events_raw (event_id, source, payload) values ($1, 'fixture', '{}')`, [id]);
  await c.query(
    `insert into ov.visits (event_id, occurred_at, filter_reason, measurable, qualified, destination_group, visitor_status, action_id, metric_version, evidence_class)
     values ($1, $2, $3, true, $4, 'legiit_com', $5, $6, 1, 'simulated')`,
    [id, new Date(at.getTime() + HOUR), v.bot ? "bot" : null, !v.bot && v.qualified !== false, v.status ?? "unknown", actionId],
  );
}
async function addVisits(actionId: string, at: Date, vs: Visit[]) {
  const c = await h!.t.su.connect();
  try {
    await c.query(`set session_replication_role = replica`);
    for (const v of vs) await visit(c, actionId, at, v);
  } finally {
    await c.query(`set session_replication_role = origin`);
    c.release();
  }
}

const human = (n: number, status: Visit["status"] = "unknown"): Visit[] => Array.from({ length: n }, () => ({ status }));
const bots = (n: number): Visit[] => Array.from({ length: n }, () => ({ bot: true }));

async function learn(): Promise<any> {
  const key = `learn:test:${h!.clock.now().toISOString()}:${++serial}`;
  await h!.su(`insert into ov.jobs (key, class, payload, due_at, fairness_key) values ($1, 'learn', '{}', $2, 'learn')`, [key, h!.clock.now()]);
  await h!.tick();
  const [job] = await h!.su(`select state, result, last_error from ov.jobs where key = $1`, [key]);
  expect(job.state, job.last_error ?? "").toBe("succeeded");
  return job.result;
}

const lessons = (account: string, dimension = "hook") => h!.su(`select id, status, prefer, metric, statement, evidence, playbook_version_id from ov.lessons where scope = $1 and dimension = $2 order by created_at`, [`account:${account}`, dimension]);
const current = (key: ChoiceKey, scope: string) => h!.su(`select value, status, rationale, trial from ov.operating_choices where key = $1 and scope = $2 and superseded_at is null`, [key, scope]).then((r) => r[0]);

const FB: [string, string, string, string[]] = ["fb-legiit", "facebook", "double", ["facebook.page.posts.create"]];
const FB_POST = { account: "fb-legiit", channel: "facebook", operation: "facebook.page.posts.create", declared: ["engagements", "qualified_visits"] };
const jitter = (i: number) => (i % 3) - 1;
/** Spread around zero that sums to zero over `n` items, so an arm's mean is exactly its level. */
const balanced = (i: number, n: number) => (i < n - (n % 2) ? (i % 2 ? 1 : -1) : 0);

describe("scenario 7: learning quality", () => {
  it("judges creative on the relevant people it reached, never on raw views or reach (OD-03)", async () => {
    await start([FB, ["yt-legiit", "youtube", "double", ["youtube.videos.insert"]]]);
    // Statement posts reach many more people and even draw more likes, but bring almost nobody relevant to the site;
    // question posts reach fewer and bring more qualified visitors.
    for (const k of [2, 1])
      for (let i = 0; i < 6; i++) {
        await post({ ...FB_POST, variant: { hook: "statement" }, at: inWeek(k, 10 + i * 12), readings: { impressions: 5000 + 40 * i, engagements: 40 + jitter(i) }, visits: human(i % 2) });
        await post({ ...FB_POST, variant: { hook: "question" }, at: inWeek(k, 16 + i * 12), readings: { impressions: 600 + 20 * i, engagements: 12 + jitter(i) }, visits: human(4 + (i % 3)) });
      }
    // Videos declare views first; views are reach, so the engagement of the people who watched decides.
    const YT = { account: "yt-legiit", channel: "youtube", operation: "youtube.videos.insert", family: "10-video-podcasts", form: "video", declared: ["views", "engagements"], destination: null };
    for (const k of [2, 1])
      for (let i = 0; i < 6; i++) {
        await post({ ...YT, variant: { hook: "statement" }, at: inWeek(k, 10 + i * 12), readings: { views: 9000 + 50 * i, engagements: 20 + jitter(i) } });
        await post({ ...YT, variant: { hook: "question" }, at: inWeek(k, 16 + i * 12), readings: { views: 1500 + 30 * i, engagements: 60 + jitter(i) } });
      }
    await learn();
    expect(await lessons("fb-legiit")).toMatchObject([{ status: "active", prefer: { arm: "question" }, metric: "qualified_visits" }]);
    expect(await lessons("yt-legiit")).toMatchObject([{ status: "active", prefer: { arm: "question" }, metric: "engagements" }]);
  }, 180_000);

  it("delayed attribution reopens a decision, and a corrected reading withdraws a lesson it no longer supports", async () => {
    await start([FB]);
    const q: Array<{ id: string; at: Date }> = [];
    for (const k of [2, 1])
      for (let i = 0; i < 6; i++) {
        await post({ ...FB_POST, variant: { hook: "statement" }, at: inWeek(k, 10 + i * 12), readings: { engagements: 20 + jitter(i) }, visits: human(2) });
        const at = inWeek(k, 16 + i * 12);
        q.push({ id: await post({ ...FB_POST, variant: { hook: "question" }, at, readings: { engagements: 20 + jitter(i + 1) }, visits: human(2) }), at });
      }
    await learn();
    expect(await lessons("fb-legiit")).toEqual([]);

    // Visits the question posts brought keep being attributed after the first evaluation (a slow referral path).
    for (const [i, p] of q.entries()) await addVisits(p.id, p.at, human(3 + (i % 2)).map((v, j) => ({ ...v, id: `late-${i}-${j}` })));
    await learn();
    const [lesson] = await lessons("fb-legiit");
    expect(lesson).toMatchObject({ status: "active", prefer: { arm: "question" }, metric: "qualified_visits" });

    // The analytics source corrects those late visits: they were automated traffic. The results the lesson was learned
    // from, read again, no longer show the difference: the original evidence is invalidated (D-050), so the lesson is
    // withdrawn on those grounds and its playbook version rolled back; new work explores again.
    await h!.su(`update ov.visits set filter_reason = 'bot', qualified = false where event_id like 'late-%'`);
    await learn();
    const after = await lessons("fb-legiit");
    expect(after).toMatchObject([{ status: "superseded" }]);
    const events = await h!.su(`select kind, detail from ov.lesson_events where lesson_id = $1 order by seq`, [lesson.id]);
    expect(events.at(-1)).toMatchObject({ kind: "invalidated", detail: { why: expect.stringMatching(/results it was learned from, read again, no longer show it on qualified_visits/) } });
    expect(await h!.su(`select status from ov.playbook_versions where id = $1`, [lesson.playbook_version_id])).toEqual([{ status: "rolled_back" }]);
  }, 180_000);

  it("a novelty spike is not learned: an advantage seen only in the earlier results waits", async () => {
    await start([FB]);
    for (let i = 0; i < 6; i++) {
      // The question hook was new and drew a burst two weeks ago ...
      await post({ ...FB_POST, variant: { hook: "question" }, at: inWeek(2, 10 + i * 12), readings: { engagements: 30 + jitter(i) }, destination: null });
      await post({ ...FB_POST, variant: { hook: "statement" }, at: inWeek(2, 16 + i * 12), readings: { engagements: 10 + jitter(i) }, destination: null });
      // ... and last week it was no better than the statement hook.
      await post({ ...FB_POST, variant: { hook: "question" }, at: inWeek(1, 10 + i * 12), readings: { engagements: 9 + jitter(i) }, destination: null });
      await post({ ...FB_POST, variant: { hook: "statement" }, at: inWeek(1, 16 + i * 12), readings: { engagements: 10 + jitter(i + 1) }, destination: null });
    }
    const r = await learn();
    expect(await lessons("fb-legiit")).toEqual([]);
    expect(JSON.stringify(r.comparisons)).toMatch(/novelty/);
  }, 180_000);

  it("a proven change that later regresses is rolled back automatically, with no review request", async () => {
    await start([FB]);
    for (let i = 0; i < 6; i++) {
      await post({ ...FB_POST, variant: { hook: "question" }, at: inWeek(1, 10 + i * 12), readings: { engagements: 25 + jitter(i) }, destination: null });
      await post({ ...FB_POST, variant: { hook: "statement" }, at: inWeek(1, 16 + i * 12), readings: { engagements: 10 + jitter(i) }, destination: null });
    }
    await learn();
    const [lesson] = await lessons("fb-legiit");
    expect(lesson).toMatchObject({ status: "active", prefer: { arm: "question" } });

    // Over the next two weeks, work that applied it did well at first, then fell below the statement work running
    // beside it (the share of new work the rollout left on the replaced arm).
    const learnedAt = h!.clock.now().getTime();
    const after = (days: number, hours: number) => new Date(learnedAt + days * DAY + hours * HOUR);
    h!.clock.advance(14 * 24 * 3600);
    for (let i = 0; i < 4; i++) await post({ ...FB_POST, variant: { hook: "question" }, at: after(1, i * 12), readings: { engagements: 26 + jitter(i) }, destination: null, lessonId: lesson.id });
    for (let i = 0; i < 6; i++) await post({ ...FB_POST, variant: { hook: "question" }, at: after(8, i * 12), readings: { engagements: 4 + jitter(i) }, destination: null, lessonId: lesson.id });
    for (let i = 0; i < 6; i++) await post({ ...FB_POST, variant: { hook: "statement" }, at: after(i < 3 ? 2 : 9, 6 + (i % 3) * 12), readings: { engagements: 10 + jitter(i) }, destination: null });
    const r = await learn();
    expect(r.rolledBack).toBe(1);
    expect((await lessons("fb-legiit")).map((l) => l.status)).toEqual(["rolled_back"]);
    // Taken over all three weeks the question hook still leads, but not in the latest week: nothing is re-learned.
    expect(JSON.stringify(r.comparisons)).toMatch(/novelty/);
    expect(await h!.su(`select status from ov.playbook_versions where id = $1`, [lesson.playbook_version_id])).toEqual([{ status: "rolled_back" }]);
    // An internal playbook rollback is automatic: nothing waits for a person.
    expect(await h!.su(`select count(*)::int n from ov.decision_items`)).toEqual([{ n: 0 }]);
  }, 180_000);

  it("a season that lifted the weeks one arm ran in more is not learned as that arm's advantage", async () => {
    await start([FB]);
    // A quiet week in which most posts used the statement hook, then a busy season week in which most used the question
    // hook (as after a rollout shifts the mix). Within each week the hooks did the same. Taken together the question
    // hook looks far ahead (24.5 against 15.5 per post), which is the season, not the hook.
    const plan: Array<[week: number, hook: string, posts: number, level: number]> = [[2, "statement", 8, 10], [2, "question", 3, 10], [1, "question", 8, 30], [1, "statement", 3, 30]];
    for (const [k, hook, n, level] of plan)
      for (let i = 0; i < n; i++) await post({ ...FB_POST, variant: { hook }, at: inWeek(k, (hook === "question" ? 10 : 16) + i * 18), readings: { engagements: level + balanced(i, n) }, destination: null });
    const r = await learn();
    expect(await lessons("fb-legiit")).toEqual([]);
    const cmp = r.comparisons.find((x: any) => x.dim === "hook");
    expect(cmp?.kind).toBe("no_difference");
  }, 180_000);

  it("small samples, stale readings and results outside the window decide nothing, and missing values are not zeros", async () => {
    await start([FB]);
    // Small sample: three question posts far ahead of six statement posts, below the recorded minimum of five.
    for (let i = 0; i < 3; i++) await post({ ...FB_POST, variant: { hook: "question" }, at: inWeek(1, 10 + i * 12), readings: { engagements: 30 + jitter(i) }, destination: null });
    for (let i = 0; i < 6; i++) await post({ ...FB_POST, variant: { hook: "statement" }, at: inWeek(1, 16 + i * 12), readings: { engagements: 10 + jitter(i) }, destination: null });
    // Stale: question posts whose readings stopped before their measurement period (an insight read that kept failing).
    // Their early, low readings are not their results.
    for (let i = 0; i < 6; i++) await post({ ...FB_POST, variant: { hook: "question" }, at: inWeek(1, 20 + i * 12), readings: { engagements: 1 }, readingAge: 2, destination: null });
    // Missing: question posts with no reading at all.
    for (let i = 0; i < 6; i++) await post({ ...FB_POST, variant: { hook: "question" }, at: inWeek(1, 22 + i * 12), readings: { engagements: null }, destination: null });
    // Outside the comparison window: an old burst on question posts.
    for (let i = 0; i < 6; i++) await post({ ...FB_POST, variant: { hook: "question" }, at: ago(75 * 24 + i), readings: { engagements: 90 }, destination: null });
    const r = await learn();
    expect(await lessons("fb-legiit")).toEqual([]);
    const cmp = r.comparisons.find((x: any) => x.dim === "hook");
    expect(cmp).toMatchObject({ kind: "insufficient" });
    expect(cmp.arms.find((a: any) => a.arm === '"question"').n).toBe(3);
    // Nothing marks the account a poor fit for the work whose readings are missing.
    expect(await h!.su(`select count(*)::int n from ov.lessons where dimension like 'fit:%'`)).toEqual([{ n: 0 }]);
  }, 180_000);

  it("bot traffic earns nothing: only filtered, qualified human visits count", async () => {
    await start([FB]);
    for (const k of [2, 1])
      for (let i = 0; i < 6; i++) {
        await post({ ...FB_POST, variant: { hook: "statement" }, at: inWeek(k, 10 + i * 12), readings: { engagements: 20 + jitter(i) }, visits: [...human(1), ...bots(12 + i)] });
        await post({ ...FB_POST, variant: { hook: "question" }, at: inWeek(k, 16 + i * 12), readings: { engagements: 20 + jitter(i + 1) }, visits: human(3 + (i % 2)) });
      }
    await learn();
    expect(await lessons("fb-legiit")).toMatchObject([{ status: "active", prefer: { arm: "question" }, metric: "qualified_visits" }]);
  }, 180_000);

  it("a missing analytics feed holds back only the visit decisions; learning continues from other verified results", async () => {
    await start([FB], { visits: false });
    for (const k of [2, 1])
      for (let i = 0; i < 6; i++) {
        await post({ ...FB_POST, variant: { hook: "statement" }, at: inWeek(k, 10 + i * 12), readings: { engagements: 10 + jitter(i) } });
        await post({ ...FB_POST, variant: { hook: "question" }, at: inWeek(k, 16 + i * 12), readings: { engagements: 24 + jitter(i) } });
      }
    const r = await learn();
    expect(r.heldBack).toContain("fb-legiit:qualified_visits");
    expect(await lessons("fb-legiit")).toMatchObject([{ status: "active", prefer: { arm: "question" }, metric: "engagements" }]);
  }, 180_000);

  it("frequency rises on demonstrated results and falls on fatigue and deliverability signals", async () => {
    await start([
      ["x-legiit", "x", "double", ["x.posts.create"]],
      ["x-chris", "x", "double", ["x.posts.create"]],
      ["mail-legiit", "outreach", "double", ["gmail.messages.send"]],
      ["mail-cold", "outreach", "double", ["gmail.messages.send"]],
      ["list-legiit", "email", "double", ["getresponse.newsletters.send"]],
    ]);
    const held = async (pool: string, days: number[]) => {
      const gate = (await h!.su(`insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome, violations) values ('intake', 'fixture', 'fixture', 'h', 'test', true, 'pass', '[]') returning id`))[0].id;
      for (const d of days)
        await h!.su(
          `insert into ov.opportunities (family, origin, products, objective, angle, owner_role, intake_gate_id, state, qualifies, decision, next_check_at, updated_at, evidence_class)
           values ('09-organic-social', 'calendar_roll', '{marketplace}', 'buyer_acquisition', 'held back', 'strategist', $1, 'scored', true, $2, $3, $4, 'simulated')`,
          // Held back and waiting for its next check, as selection leaves it: not due in this pass, so a selection run in
          // the same pulse leaves it where it is.
          [gate, { pool, reason: "no free slot" }, new Date(h!.clock.now().getTime() + DAY), ago(d * 24)],
        );
    };
    const X = (account: string) => ({ account, channel: "x", operation: "x.posts.create", declared: ["engagements", "qualified_visits"], destination: null });

    // Posting: a ceiling that held back qualifying work on three days while results per post held up rises one step;
    // another account whose posts drew more hides and unfollows at its current rate falls one step.
    await choice("posting.max_per_day", "account:x-legiit", 4, ago(20 * 24));
    await choice("posting.max_per_day", "account:x-chris", 4, ago(20 * 24));
    for (let i = 0; i < 6; i++) {
      await post({ ...X("x-legiit"), at: ago(10 * 24 + i * 12), readings: { engagements: 20 + jitter(i) } });
      await post({ ...X("x-legiit"), at: ago(3 * 24 + i * 6), readings: { engagements: 20 + jitter(i + 1) } });
      await post({ ...X("x-chris"), at: ago(10 * 24 + i * 12), readings: { engagements: 20 + jitter(i), hides: jitter(i) + 1 } });
      await post({ ...X("x-chris"), at: ago(3 * 24 + i * 6), readings: { engagements: 20 + jitter(i), hides: 6 + jitter(i), unfollows: 2 } });
    }
    await held("post:x-legiit:x", [1, 2, 4]);

    // Outreach volume: a sending account whose bounces rose last week falls one step; one that was held back by its volume
    // while replies held and nothing bounced rises one step.
    await choice("outreach.max_new_per_day", "account:mail-legiit", 8, ago(20 * 24));
    await choice("outreach.max_new_per_day", "account:mail-cold", 8, ago(20 * 24));
    const M = (account: string) => ({ account, channel: "outreach", operation: "gmail.messages.send", family: "15-outreach", kind: "cold_outreach", form: "email", declared: ["reply", "placement_found", "bounces", "complaints"], destination: null });
    for (let i = 0; i < 10; i++) {
      await post({ ...M("mail-legiit"), at: ago(10 * 24 + i * 6), readings: { reply: i % 4 === 0 ? 1 : 0, complaints: 0 } });
      await post({ ...M("mail-legiit"), at: ago(3 * 24 + i * 6), readings: { reply: i % 4 === 0 ? 1 : 0, complaints: 0 }, bounced: i % 2 === 0 });
      await post({ ...M("mail-cold"), at: ago(10 * 24 + i * 6), readings: { reply: i % 4 === 0 ? 1 : 0, complaints: 0 } });
      await post({ ...M("mail-cold"), at: ago(3 * 24 + i * 6), readings: { reply: i % 4 === 1 ? 1 : 0, complaints: 0 } });
    }
    await held("outreach:mail-cold", [1, 3]);

    // Newsletter spacing: a segment whose recent issues drew more unsubscribes and complaints per delivered message is
    // spaced further apart; another whose material waited for its spacing while results per issue held comes sooner.
    await choice("newsletter.min_days_between_issues", "segment:buyers", 7, ago(60 * 24));
    await choice("newsletter.min_days_between_issues", "segment:agencies", 7, ago(60 * 24));
    const N = (segment: string) => ({ account: "list-legiit", channel: "email", operation: "getresponse.newsletters.send", family: "14-email", kind: "newsletter", form: "newsletter", declared: ["clicks", "qualified_visits"], destination: null, segment });
    for (let i = 0; i < 10; i++) {
      const recent = i >= 5;
      await post({ ...N("buyers"), at: ago((52 - i * 5) * 24), readings: { clicks: 120 + jitter(i) * 3, delivered: 2000, unsubscribes: recent ? 14 + jitter(i) : 3 + jitter(i), complaints: recent ? 3 : 0, bounces: 10 } });
      await post({ ...N("agencies"), at: ago((51 - i * 5) * 24), readings: { clicks: 80 + jitter(i) * 2, delivered: 900, unsubscribes: 2 + jitter(i) + 1, complaints: 0, bounces: 4 } });
    }
    await held("newsletter:list-legiit:agencies", [2, 9, 16]);

    const r = await learn();
    expect(await current("posting.max_per_day", "account:x-legiit")).toMatchObject({ value: 5, status: "trial" });
    expect(await current("posting.max_per_day", "account:x-chris")).toMatchObject({ value: 3, status: "trial" });
    expect(await current("outreach.max_new_per_day", "account:mail-legiit")).toMatchObject({ value: 6, status: "trial" });
    expect(await current("outreach.max_new_per_day", "account:mail-cold")).toMatchObject({ value: 10, status: "trial" });
    expect(await current("newsletter.min_days_between_issues", "segment:buyers")).toMatchObject({ value: 9, status: "trial" });
    expect(await current("newsletter.min_days_between_issues", "segment:agencies")).toMatchObject({ value: 5, status: "trial" });
    expect(r.ceilings).toBe(6);
    // Each change records its evidence.
    expect((await current("outreach.max_new_per_day", "account:mail-legiit")).rationale).toMatch(/bounce|deliverab/i);
  }, 180_000);

  it("recruitment outcomes earn nothing, and a lower-priority product's easier traffic moves nothing", async () => {
    await start([FB]);
    const REG = { ...FB_POST, declared: ["registrations", "engagements", "qualified_visits"] };
    for (const k of [2, 1])
      for (let i = 0; i < 6; i++) {
        // Statement posts brought many sign-ups, but they registered to sell, or did not say which: none of them counts.
        await post({ ...REG, variant: { hook: "statement" }, at: inWeek(k, 10 + i * 12), readings: { engagements: 30 }, visits: human(6), registrations: ["seller", "seller", "seller", "seller", "unknown", "seller"] });
        await post({ ...REG, variant: { hook: "question" }, at: inWeek(k, 16 + i * 12), readings: { engagements: 12 }, visits: human(2), registrations: i % 3 === 2 ? ["buyer", "buyer"] : ["buyer"] });
      }
    // Legiit Leads posts on the same Page drew five times the qualified visits of the marketplace posts.
    for (let i = 0; i < 6; i++) await post({ ...FB_POST, products: ["legiit_leads"], variant: { hook: "question" }, at: inWeek(1, 100 + i * 4), readings: { engagements: 40 }, visits: human(10 + (i % 2)), destination: "https://legiitleads.com" });
    const before = await h!.su(`select version, record from ov.priorities order by version`);
    await learn();
    expect(await lessons("fb-legiit")).toMatchObject([{ status: "active", prefer: { arm: "question" }, metric: "registrations" }]);
    // The marketplace is not marked a poor fit for drawing less than lower-priority work, and the priorities stand.
    expect(await h!.su(`select count(*)::int n from ov.lessons where dimension = 'fit:marketplace'`)).toEqual([{ n: 0 }]);
    expect(await h!.su(`select version, record from ov.priorities order by version`)).toEqual(before);
    // What was learned holds no recruitment angle: preferences over the closed variant dimensions only.
    for (const pv of await h!.su(`select definition from ov.playbook_versions`)) {
      for (const [dim, arm] of Object.entries(pv.definition.preferences ?? {})) {
        expect(DIMENSIONS[dim]?.arms.map((a) => JSON.stringify(a))).toContain(JSON.stringify(arm));
      }
      expect(Object.keys(pv.definition).every((k) => k === "preferences")).toBe(true);
    }
    for (const l of await h!.su(`select statement from ov.lessons`)) expect(validateNoRecruitmentSteps([{ id: "lesson", description: l.statement }])).toEqual([]);
  }, 180_000);

  it("new, returning and unknown visits stay separate in what is learned", async () => {
    await start([["list-legiit", "email", "double", ["getresponse.newsletters.send"]], ["list-shop", "email", "double", ["getresponse.newsletters.send"]]]);
    const RET = (account: string) => ({ account, channel: "email", operation: "getresponse.newsletters.send", family: "14-email", kind: "return_campaign", form: "newsletter", declared: ["qualified_visits_returning", "qualified_visits", "clicks"], segment: "customers" });
    for (const k of [2, 1])
      for (let i = 0; i < 6; i++) {
        // Question issues brought more visitors in all, mostly people whose history is unknown or who were new;
        // statement issues brought back more returning customers.
        await post({ ...RET("list-legiit"), variant: { hook: "question" }, at: inWeek(k, 10 + i * 12), readings: { clicks: 40 }, visits: [...human(2, "returning"), ...human(6), ...human(2, "new")] });
        await post({ ...RET("list-legiit"), variant: { hook: "statement" }, at: inWeek(k, 16 + i * 12), readings: { clicks: 30 }, visits: [...human(5 + (i % 2), "returning"), ...human(1)] });
        // Where no visit's status is known, returning is unknown (not zero): the comparison uses qualified visits.
        await post({ ...RET("list-shop"), variant: { hook: "question" }, at: inWeek(k, 10 + i * 12), readings: { clicks: 40 }, visits: human(6 + (i % 2)) });
        await post({ ...RET("list-shop"), variant: { hook: "statement" }, at: inWeek(k, 16 + i * 12), readings: { clicks: 30 }, visits: human(2) });
      }
    await learn();
    expect(await lessons("list-legiit")).toMatchObject([{ status: "active", prefer: { arm: "statement" }, metric: "qualified_visits_returning" }]);
    expect(await lessons("list-shop")).toMatchObject([{ status: "active", prefer: { arm: "question" }, metric: "qualified_visits" }]);
  }, 180_000);

  it("the learning worker cannot change evaluator criteria, score definitions, budgets, priorities or controls", async () => {
    await start([FB]);
    const asLearning = (fn: (c: pg.PoolClient) => Promise<unknown>) => h!.deps.db.tx("ov_learning", fn);
    const record = (key: ChoiceKey, value: unknown) => (c: pg.PoolClient) =>
      writeChoiceVersion(c, {
        key, scope: "account:fb-legiit", value, unit: "test", status: "verified", basis: { providerRequirements: [], research: [], firstParty: [{ metric: "x", window: "x", n: 1, summary: "x" }] },
        method: "attempt", changeTrigger: "attempt", rationale: "attempt", uncertainty: "attempt", applicability: "attempt", trial: null, evidenceClass: "simulated", createdBy: "learning", now: h!.clock.now(),
      });
    // What learning tunes from results it may write.
    await expect(asLearning(record("posting.max_per_day", 5))).resolves.toBeTruthy();
    // Its own evaluator criteria, paid limits and retention it may not.
    for (const key of ["learning.min_sample", "learning.rollout_share", "paid.max_open_proposals", "paid.reserve_share", "retention.raw_events_days", "review.draft_expiry_hours", "experiment.share"] as ChoiceKey[]) {
      await expect(asLearning(record(key, 1)), key).rejects.toThrow(/may not set/);
    }
    const refused = [
      `update ov.priorities set record = record`,
      `insert into ov.metric_definitions (metric, version, definition) values ('qualified_visits', 99, '{}')`,
      `update ov.paid_proposals set state = state`,
      `update ov.review_controls set enabled = false`,
      `update ov.approval_decisions set decided_at = decided_at`,
      `delete from ov_contacts.suppressions`,
      `update ov.grants set revoked_at = null`,
      `update ov.audit_log set at = at`,
    ];
    for (const sql of refused) await expect(asLearning((c) => c.query(sql)), sql).rejects.toThrow(/permission denied/);
  }, 180_000);
});
