/**
 * Audience fit per account and product, learned from the account's own verified results (OD-21, OD-22): a product
 * whose work drew significantly less than the account's other work is recorded as a poor fit (an expiring lesson
 * that planning reads); below the minimum sample nothing is recorded (the account stays eligible as a trial); when
 * the evidence no longer shows the gap, the lesson is withdrawn.
 */
import { afterEach, describe, expect, it } from "vitest";
import { harness, fixtureAccount, type Harness } from "../support/harness";
import { coreHandlers } from "../../src/engine/handlers";
import { writeChoiceVersion } from "../../src/engine/choices";
import type { ChoiceKey } from "../../src/core/operating-choices";

let h: Harness | null = null;
afterEach(async () => {
  await h?.close();
  h = null;
});

async function choice(key: ChoiceKey, scope: string, value: unknown) {
  await h!.deps.db.tx("ov_learning", (c) =>
    writeChoiceVersion(c, {
      key, scope, value, unit: "test", status: "labelled_assumption", basis: { providerRequirements: [], research: [], firstParty: [] },
      method: "test fixture", changeTrigger: "test fixture", rationale: "small sample so a test reaches a decision", uncertainty: "fixture", applicability: scope,
      trial: null, evidenceClass: "simulated", createdBy: "test", now: h!.clock.now(),
    }),
  );
}

/** Verified posts from earlier work on the account, each with its matured engagement reading (fixture rows). */
async function results(product: string, values: number[]) {
  const now = h!.clock.now();
  const c = await h!.t.su.connect();
  try {
    // Fixture rows only: the send-gate trigger is bypassed for this superuser session; the check constraints hold.
    await c.query(`set session_replication_role = replica`);
    const gate = (await c.query(`insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome, violations) values ('send', 'fixture', 'fixture', 'h', 'test', true, 'pass', '[]') returning id`)).rows[0].id;
    for (const v of values) {
      const wo = (await c.query(
        `insert into ov.work_orders (family, channel, account_id, kind, audience, evidence, angle, destination_url, measurement, role, next_decision_at, state, work_order_gate_id, operation, form, action_kind, variant, meta, products, objective, evidence_class)
         values ('09-organic-social', 'facebook', 'fb-legiit', 'original', '{"intents":[],"descriptors":[],"sellerOnly":false}', '{}', $1, null, '{"metrics":["engagements"]}', 'copywriter', $2, 'closed', $3, 'facebook.page.posts.create', 'post', 'original', '{}', '{}', $4, 'buyer_acquisition', 'simulated') returning id`,
        [`${product} post`, now, gate, [product]],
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

const fit = () => h!.su(`select status, prefer, evidence_class, statement from ov.lessons where scope = 'account:fb-legiit' and dimension = 'fit:marketplace' order by created_at`);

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

    // Later marketplace work does as well as the rest: the gap is gone and the lesson is withdrawn.
    await results("marketplace", [24, 26, 23, 25, 22, 27, 24, 25, 23, 26, 24, 25, 22, 26, 25, 24, 23, 26, 25, 24]);
    await learn();
    expect((await fit()).map((l) => l.status)).toEqual(["superseded"]);
  }, 120_000);
});
