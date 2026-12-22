/**
 * Audience fit per account and product, learned from the account's own verified results (OD-21, OD-22): a product
 * whose work drew significantly less than the account's other work is recorded as a poor fit (an expiring lesson
 * that planning reads); below the minimum sample nothing is recorded (the account stays eligible as a trial); when
 * later results contradict the gap (D-050: a gap significantly smaller than the one it was learned from, not merely an
 * inconclusive comparison), the lesson is withdrawn. The hierarchy governs learning (OD-02): a product is
 * compared only with work of the same or a higher priority class, so Legiit Leads drawing more attention never makes a
 * primary product look unfit, while Leads is still judged against the primary work.
 */
import { afterEach, describe, expect, it } from "vitest";
import { asInstaller, harness, fixtureAccount, type Harness } from "../support/harness";
import { coreHandlers } from "../../src/engine/handlers";
import { writeChoiceVersion } from "../../src/engine/choices";
import type { ChoiceKey } from "../../src/core/operating-choices";

let h: Harness | null = null;
afterEach(async () => {
  await h?.close();
  h = null;
});

async function choice(key: ChoiceKey, scope: string, value: unknown) {
  await asInstaller(h!, (c) =>
    writeChoiceVersion(c, {
      key, scope, value, unit: "test", status: "labelled_assumption", basis: { providerRequirements: [], research: [], firstParty: [] },
      method: "test fixture", changeTrigger: "test fixture", rationale: "small sample so a test reaches a decision", uncertainty: "fixture", applicability: scope,
      trial: null, evidenceClass: "simulated", createdBy: "test", now: h!.clock.now(),
    }),
  );
}

/** Verified posts from earlier work on the account, each with its matured engagement reading (fixture rows). */
async function results(product: string, values: number[], variant: Record<string, unknown> = {}) {
  const now = h!.clock.now();
  const c = await h!.t.su.connect();
  try {
    // Fixture rows only: the send-gate trigger is bypassed for this superuser session; the check constraints hold.
    await c.query(`set session_replication_role = replica`);
    const gate = (await c.query(`insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome, violations) values ('send', 'fixture', 'fixture', 'h', 'test', true, 'pass', '[]') returning id`)).rows[0].id;
    for (const v of values) {
      const wo = (await c.query(
        `insert into ov.work_orders (family, channel, account_id, kind, audience, evidence, angle, destination_url, measurement, role, next_decision_at, state, work_order_gate_id, operation, form, action_kind, variant, meta, products, objective, evidence_class)
         values ('09-organic-social', 'facebook', 'fb-legiit', 'original', '{"intents":[],"descriptors":[],"sellerOnly":false}', '{}', $1, null, '{"metrics":["engagements"]}', 'copywriter', $2, 'closed', $3, 'facebook.page.posts.create', 'post', 'original', $5, '{}', $4, 'buyer_acquisition', 'simulated') returning id`,
        [`${product} post`, now, gate, [product], variant],
      )).rows[0].id;
      const a = (await c.query(
        `insert into ov.actions (action_key, work_order_id, channel, operation, account_id, kind, content_hash, state, send_gate_id, verified_at, submitted_at, external_id, evidence_class)
         values (gen_random_uuid()::text, $1, 'facebook', 'facebook.page.posts.create', 'fb-legiit', 'original', 'h', 'verified', $2, $3, $3, gen_random_uuid()::text, 'simulated') returning id`,
        [wo, gate, new Date(now.getTime() - 48 * 3600_000)],
      )).rows[0].id;
      await c.query(`insert into ov.action_metrics (action_id, metric, observed_at, age_hours, value, source, evidence_class) values ($1, 'engagements', $2, 24, $3, 'facebook.page.posts.insights', 'simulated')`, [a, now, v]);
    }
  } finally {
    await c.query(`set session_replication_role = origin`);
    c.release();
  }
}

async function learn() {
  await h!.su(`insert into ov.jobs (key, class, payload, due_at, fairness_key) values ($1, 'learn', '{}', $2, 'learn')`, [`learn:test:${h!.clock.now().toISOString()}:${Math.random()}`, h!.clock.now()]);
  await h!.tick();
}

const fit = (product = "marketplace") => h!.su(`select status, prefer, evidence_class, statement from ov.lessons where scope = 'account:fb-legiit' and dimension = $1 order by created_at`, [`fit:${product}`]);

describe("audience fit per account and product", () => {
  it("records a poor fit only on a significant gap at the minimum sample, and withdraws it when the gap closes", async () => {
    h = await harness({ adapters: [], handlers: coreHandlers, model: null, certify: false });
    await fixtureAccount(h.t.su, "fb-legiit", "legiit", "facebook", "double", ["facebook.page.posts.create"]);
    await choice("learning.min_sample", "account:fb-legiit", 5);
    await choice("measurement.evaluate_after_hours", "account:fb-legiit", 12);

    // Below the minimum sample for marketplace: nothing recorded, the account stays eligible.
    await results("command_center", [22, 25, 19, 24, 21, 23]);
    await results("marketplace", [1, 2, 1]);
    await learn();
    expect(await fit()).toEqual([]);

    // At the minimum sample, marketplace work drew far less than the Page's other work: a poor fit, from evidence.
    await results("marketplace", [2, 1]);
    await learn();
    const [lesson] = await fit();
    expect(lesson).toMatchObject({ status: "active", prefer: { arm: false, product: "marketplace" }, evidence_class: "simulated" });
    expect(lesson.statement).toMatch(/poor audience fit for marketplace/);

    // Later marketplace work does as well as the rest: the gap measured now is significantly smaller than the one the
    // lesson was learned from, which contradicts it, so it is cleared on those grounds (D-050).
    await results("marketplace", [24, 26, 23, 25, 22, 27, 24, 25, 23, 26, 24, 25, 22, 26, 25, 24, 23, 26, 25, 24]);
    await learn();
    expect((await fit()).map((l) => l.status)).toEqual(["superseded"]);
    const [cleared] = await h!.su(`select e.kind, e.detail from ov.lesson_events e join ov.lessons l on l.id = e.lesson_id where l.dimension = 'fit:marketplace' order by e.seq desc limit 1`);
    expect(cleared).toMatchObject({ kind: "fit_cleared", detail: { grounds: "contradicted" } });
  }, 120_000);

  it("never judges a primary product against lower-priority work that draws easier attention, and still judges Leads", async () => {
    h = await harness({ adapters: [], handlers: coreHandlers, model: null, certify: false });
    await fixtureAccount(h.t.su, "fb-legiit", "legiit", "facebook", "double", ["facebook.page.posts.create"]);
    await choice("learning.min_sample", "account:fb-legiit", 5);
    await choice("measurement.evaluate_after_hours", "account:fb-legiit", 12);

    // Lead-list posts draw far more engagement than marketplace posts, and there is no other primary work to compare
    // with: the marketplace is not marked a poor fit (an easier source of attention never overrules the hierarchy).
    await results("legiit_leads", [40, 44, 38, 42, 41, 39]);
    await results("marketplace", [6, 5, 7, 6, 5, 6]);
    await learn();
    expect(await fit("marketplace")).toEqual([]);
    expect(await fit("legiit_leads")).toEqual([]);

    // Command Center work (primary) does far better than the marketplace's: the comparison between the primaries stands,
    // because effort between them follows results (OD-01).
    await results("command_center", [30, 32, 29, 31, 33, 30]);
    await learn();
    const [mp] = await fit("marketplace");
    expect(mp).toMatchObject({ status: "active", prefer: { arm: false, product: "marketplace" } });
    expect(mp.statement).toMatch(/other work of the same or a higher priority/);
  }, 120_000);

  it("compares like for like: a product whose posts used a weaker hook is not marked a poor fit for that", async () => {
    h = await harness({ adapters: [], handlers: coreHandlers, model: null, certify: false });
    await fixtureAccount(h.t.su, "fb-legiit", "legiit", "facebook", "double", ["facebook.page.posts.create"]);
    await choice("learning.min_sample", "account:fb-legiit", 5);
    await choice("measurement.evaluate_after_hours", "account:fb-legiit", 12);
    // Every marketplace post used a statement hook and every Command Center post a question: the gap is the hook's,
    // and no variant arm holds both products, so there is no like-for-like evidence about the audience.
    await results("command_center", [24, 25, 23, 24, 26, 22], { hook: "question" });
    await results("marketplace", [9, 8, 10, 9, 9, 8], { hook: "statement" });
    await learn();
    expect(await fit("marketplace")).toEqual([]);

    // Within the same hook the marketplace still draws far less: now the evidence is like for like.
    await results("marketplace", [3, 2, 4, 3, 2, 3], { hook: "question" });
    await learn();
    expect(await fit("marketplace")).toMatchObject([{ status: "active", prefer: { arm: false, product: "marketplace" } }]);
  }, 120_000);

  it("judges Legiit Leads against the primary work on the account", async () => {
    h = await harness({ adapters: [], handlers: coreHandlers, model: null, certify: false });
    await fixtureAccount(h.t.su, "fb-legiit", "legiit", "facebook", "double", ["facebook.page.posts.create"]);
    await choice("learning.min_sample", "account:fb-legiit", 5);
    await choice("measurement.evaluate_after_hours", "account:fb-legiit", 12);
    await results("marketplace", [22, 25, 19, 24, 21, 23]);
    await results("legiit_leads", [2, 1, 2, 1, 2]);
    await learn();
    expect(await fit("legiit_leads")).toMatchObject([{ status: "active", prefer: { arm: false, product: "legiit_leads" } }]);
    expect(await fit("marketplace")).toEqual([]);
  }, 120_000);
});
