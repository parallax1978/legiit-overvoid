/**
 * Fixture rows for learning tests: verified actions with their readings, recorded operating choices and a learning
 * pass run through the job queue, as the scheduler runs it. Only the superuser pool writes fixtures; the learning
 * pass itself runs under its own role through the engine.
 */
import { expect } from "vitest";
import type { Harness } from "./harness";
import { asInstaller } from "./harness";
import { writeChoiceVersion } from "../../src/engine/choices";
import type { ChoiceKey } from "../../src/core/operating-choices";

export const HOUR = 3600_000;
export const DAY = 24 * HOUR;

let serial = 0;

/** A value recorded the way the owner or the installer records it (the learning role may not write evaluator settings). */
export async function recordChoice(h: Harness, key: ChoiceKey, scope: string, value: unknown, at?: Date) {
  await asInstaller(h, (c) =>
    writeChoiceVersion(c, {
      key, scope, value, unit: "test", status: "labelled_assumption", basis: { providerRequirements: [], research: [], firstParty: [] },
      method: "test fixture", changeTrigger: "test fixture", rationale: "values chosen so the test reaches a decision", uncertainty: "fixture", applicability: scope,
      trial: null, evidenceClass: "simulated", createdBy: "test", now: at ?? h.clock.now(),
    }),
  );
}

export interface FixtureAction {
  account: string;
  channel: string;
  operation: string;
  family?: string;
  kind?: string;
  form?: string;
  declared: string[];
  segment?: string;
  /** When the work was created, submitted and verified. */
  at: Date;
  readings?: Record<string, number | null>;
  /** Age of the readings in hours; the default is past the evaluation age. */
  readingAge?: number;
  /** "failed" with a bounce receipt, for outreach that bounced. */
  bounced?: boolean;
}

/** One verified (or bounced) action with its readings (fixture rows; the send-gate trigger is bypassed). */
export async function fixtureAction(h: Harness, p: FixtureAction): Promise<string> {
  const c = await h.t.su.connect();
  try {
    await c.query(`set session_replication_role = replica`);
    const gate = (await c.query(`insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome, violations) values ('send', 'fixture', 'fixture', 'h', 'test', true, 'pass', '[]') returning id`)).rows[0].id;
    const kind = p.kind ?? "original";
    const wo = (await c.query(
      `insert into ov.work_orders (family, channel, account_id, kind, audience, evidence, angle, destination_url, measurement, role, next_decision_at, state, work_order_gate_id, operation, form, action_kind, variant, meta, products, objective, evidence_class)
       values ($1, $2, $3, $4, $5, '{}', 'fixture', null, $6, 'copywriter', $7, 'closed', $8, $9, $10, $4, '{}', '{}', '{marketplace}', 'buyer_acquisition', 'simulated') returning id`,
      [p.family ?? "09-organic-social", p.channel, p.account, kind, { intents: [], descriptors: [], sellerOnly: false, ...(p.segment ? { segment: p.segment } : {}) }, { metrics: p.declared, dependsOn: [] }, p.at, gate, p.operation, p.form ?? "post"],
    )).rows[0].id;
    const a = (await c.query(
      `insert into ov.actions (action_key, work_order_id, channel, operation, account_id, kind, content_hash, state, send_gate_id, verified_at, submitted_at, external_id, payload, evidence_class, created_at)
       values (gen_random_uuid()::text, $1, $2, $3, $4, $5, 'h', $6, $7, $8, $9, gen_random_uuid()::text, $10, 'simulated', $9) returning id`,
      [wo, p.channel, p.operation, p.account, kind, p.bounced ? "failed" : "verified", gate, p.bounced ? null : p.at, p.at, p.segment ? { segment: p.segment } : {}],
    )).rows[0].id;
    if (p.bounced) await c.query(`insert into ov.receipts (action_id, kind, evidence, evidence_class) values ($1, 'failed', $2, 'simulated')`, [a, { bounce: { id: `b${++serial}`, from: "mailer-daemon@example.test" } }]);
    for (const [metric, value] of Object.entries(p.readings ?? {})) await reading(h, a, p.at, metric, value, p.readingAge ?? 24);
    return a;
  } finally {
    await c.query(`set session_replication_role = origin`);
    c.release();
  }
}

/** A reading of one metric for an action, taken `ageHours` after it was sent (it may be recorded later: late data). */
export async function reading(h: Harness, actionId: string, sentAt: Date, metric: string, value: number | null, ageHours = 24) {
  await h.su(`insert into ov.action_metrics (action_id, metric, observed_at, age_hours, value, source, evidence_class) values ($1, $2, $3, $4, $5, 'fixture', 'simulated')`, [actionId, metric, new Date(sentAt.getTime() + ageHours * HOUR), ageHours, value]);
}

/** Qualifying work held back by a capacity pool on the given days before now, as selection leaves it. Its next check
 * is beyond the test's span, so no selection run in a later pulse picks it up and changes it. */
export async function heldBack(h: Harness, pool: string, daysAgo: number[]) {
  const gate = (await h.su(`insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome, violations) values ('intake', 'fixture', 'fixture', 'h', 'test', true, 'pass', '[]') returning id`))[0].id;
  for (const d of daysAgo)
    await h.su(
      `insert into ov.opportunities (family, origin, products, objective, angle, owner_role, intake_gate_id, state, qualifies, decision, next_check_at, updated_at, evidence_class)
       values ('09-organic-social', 'calendar_roll', '{marketplace}', 'buyer_acquisition', 'held back', 'strategist', $1, 'scored', true, $2, $3, $4, 'simulated')`,
      [gate, { pool, reason: "no free slot" }, new Date(h.clock.now().getTime() + 3650 * DAY), new Date(h.clock.now().getTime() - d * DAY)],
    );
}

/** One learning pass, queued as a job and run by a pulse. Returns the pass's summary. */
export async function learnOnce(h: Harness): Promise<any> {
  const key = `learn:test:${h.clock.now().toISOString()}:${++serial}`;
  await h.su(`insert into ov.jobs (key, class, payload, due_at, fairness_key) values ($1, 'learn', '{}', $2, 'learn')`, [key, h.clock.now()]);
  await h.tick();
  const [job] = await h.su(`select state, result, last_error from ov.jobs where key = $1`, [key]);
  expect(job.state, job.last_error ?? "").toBe("succeeded");
  return job.result;
}

export const currentChoice = (h: Harness, key: ChoiceKey, scope: string) =>
  h.su(`select version, value, status, rationale, basis, trial, created_by from ov.operating_choices where key = $1 and scope = $2 and superseded_at is null`, [key, scope]).then((r) => r[0]);

export const choiceHistory = (h: Harness, key: ChoiceKey, scope: string) =>
  h.su(`select version, value, status, rationale, basis, created_by, created_at from ov.operating_choices where key = $1 and scope = $2 order by version`, [key, scope]);
