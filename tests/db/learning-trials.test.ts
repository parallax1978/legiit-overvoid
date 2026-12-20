/**
 * Trials of learnable operating choices are concluded on the evidence that actually used the setting under test
 * (OD-20 to OD-23): the account and segment the trial is for, the kind of work that reads the value, the time the value
 * was in force with the trial's own value, and the recorded minimum sample on each side of the comparison. Work of
 * another account (even one with the same segment name), of another segment, of an unrelated kind, created under an
 * earlier value, or without a reading on the deciding metric is not evidence. Insufficient evidence keeps the trial
 * limited and labelled; it is never promoted because no decline was detected. A valid comparison is concluded, and the
 * same rules hold for outreach and for the learning steps that move newsletter spacing.
 */
import { afterEach, describe, expect, it } from "vitest";
import { asInstaller, harness, fixtureAccount, type Harness } from "../support/harness";
import { coreHandlers } from "../../src/engine/handlers";
import { writeChoiceVersion } from "../../src/engine/choices";
import type { ChoiceKey } from "../../src/core/operating-choices";
import { familyWorld } from "../families/kit";
import { loadResults } from "../../src/engine/pipeline/learn";

const HOUR = 3600_000;
const DAY = 24 * HOUR;

let h: Harness | null = null;
afterEach(async () => {
  await h?.close();
  h = null;
});

const ACCOUNTS: Array<[id: string, channel: string, provider: string, ops: string[]]> = [
  ["list-legiit", "email", "getresponse", ["getresponse.newsletters.send"]],
  ["list-other", "email", "getresponse", ["getresponse.newsletters.send"]],
  ["x-legiit", "x", "x", ["x.posts.create"]],
  ["mail-legiit", "outreach", "gmail", ["gmail.messages.send"]],
];

async function start() {
  h = await harness({ adapters: [], handlers: coreHandlers, model: null, certify: false });
  for (const [id, channel, provider, ops] of ACCOUNTS) {
    await fixtureAccount(h.t.su, id, "legiit", channel, provider, ops);
    await choice("learning.min_sample", `account:${id}`, 3);
    await choice("measurement.evaluate_after_hours", `account:${id}`, 12);
  }
  // Each case runs the learning pass itself, so the recurring schedules are moved out of the test's time span.
  await h.su(`update ov.schedules set next_due_at = $1`, [new Date(h.clock.now().getTime() + 3650 * DAY)]);
}

const ago = (days: number) => new Date(h!.clock.now().getTime() - days * DAY);

/** Evaluator criteria and fixture values, recorded the way the owner or the installer records them. */
async function choice(key: ChoiceKey, scope: string, value: unknown, at?: Date) {
  await asInstaller(h!, (c) =>
    writeChoiceVersion(c, {
      key, scope, value, unit: "test", status: "labelled_assumption", basis: { providerRequirements: [], research: [], firstParty: [] },
      method: "test fixture", changeTrigger: "test fixture", rationale: "fixture value", uncertainty: "fixture", applicability: scope,
      trial: null, evidenceClass: "simulated", createdBy: "test", now: at ?? h!.clock.now(),
    }),
  );
}

const CAP = { url: "https://apireference.getresponse.com/", title: "provider limits", readAt: "2026-12-19", applicability: "the provider's own limit, which only caps this value; the starting value is an assumption" };

/**
 * A running trial as calibration or learning records it: started `startedDaysAgo` ago, due to be concluded now (it
 * lapses within the next learning cycles), for the account named on it. With `previous`, the value in force before it.
 */
async function trial(key: ChoiceKey, scope: string, value: unknown, o: { startedDaysAgo: number; accountId?: string; previous?: { value: unknown; daysAgo: number }; expiresInDays?: number }) {
  if (o.previous) await choice(key, scope, o.previous.value, ago(o.previous.daysAgo));
  const started = ago(o.startedDaysAgo);
  const expiresAt = new Date(h!.clock.now().getTime() + (o.expiresInDays ?? 1) * DAY);
  await asInstaller(h!, (c) =>
    writeChoiceVersion(c, {
      key, scope, value, unit: "test", status: "trial", basis: { providerRequirements: [CAP], research: [], firstParty: [] },
      method: "limited first trial", changeTrigger: "results per item and fatigue signals", rationale: "Labelled assumption: no history.", uncertainty: "high: no first-party data", applicability: scope,
      trial: { startedAt: started.toISOString(), expiresAt: expiresAt.toISOString(), bound: `${key} = ${JSON.stringify(value)} unless results say otherwise`, ...(o.accountId ? { accountId: o.accountId } : {}) },
      evidenceClass: "simulated", createdBy: "calibration", now: started,
    }),
  );
}

interface Item {
  account: string;
  channel: string;
  operation: string;
  kind: string;
  family: string;
  form: string;
  declared: string[];
  segment?: string;
  /** When the work was created (when the value it read was in force). */
  created: Date;
  /** When its delivery was verified; one hour after creation by default. */
  verified?: Date;
  readings: Record<string, number | null>;
}

/** One verified, matured action from earlier work, with its readings (fixture rows). */
async function item(p: Item) {
  const c = await h!.t.su.connect();
  try {
    // Fixture rows only: the send-gate trigger is bypassed for this superuser session; the check constraints hold.
    await c.query(`set session_replication_role = replica`);
    const gate = (await c.query(`insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome, violations) values ('send', 'fixture', 'fixture', 'h', 'test', true, 'pass', '[]') returning id`)).rows[0].id;
    const verified = p.verified ?? new Date(p.created.getTime() + HOUR);
    const wo = (await c.query(
      `insert into ov.work_orders (family, channel, account_id, kind, audience, evidence, angle, destination_url, measurement, role, next_decision_at, state, work_order_gate_id, operation, form, action_kind, variant, meta, products, objective, evidence_class, created_at)
       values ($1, $2, $3, $4, $5, '{}', 'fixture', null, $6, 'copywriter', $7, 'closed', $8, $9, $10, $4, '{}', '{}', '{marketplace}', 'buyer_acquisition', 'simulated', $7) returning id`,
      [p.family, p.channel, p.account, p.kind, { intents: [], descriptors: [], sellerOnly: false, ...(p.segment ? { segment: p.segment } : {}) }, { metrics: p.declared, dependsOn: [] }, p.created, gate, p.operation, p.form],
    )).rows[0].id;
    const a = (await c.query(
      `insert into ov.actions (action_key, work_order_id, channel, operation, account_id, kind, content_hash, state, send_gate_id, verified_at, submitted_at, external_id, payload, evidence_class, created_at)
       values (gen_random_uuid()::text, $1, $2, $3, $4, $5, 'h', 'verified', $6, $7, $8, gen_random_uuid()::text, $9, 'simulated', $8) returning id`,
      [wo, p.channel, p.operation, p.account, p.kind, gate, verified, p.created, p.segment ? { segment: p.segment } : {}],
    )).rows[0].id;
    for (const [metric, value] of Object.entries(p.readings)) {
      await c.query(`insert into ov.action_metrics (action_id, metric, observed_at, age_hours, value, source, evidence_class) values ($1, $2, $3, 24, $4, 'fixture', 'simulated')`, [a, metric, new Date(verified.getTime() + DAY), value]);
    }
  } finally {
    await c.query(`set session_replication_role = origin`);
    c.release();
  }
}

const issue = (account: string, segment: string, created: Date, readings: Record<string, number | null>, kind = "newsletter"): Item => ({
  account, channel: "email", operation: "getresponse.newsletters.send", kind, family: "14-email", form: "newsletter", declared: ["clicks", "qualified_visits"], segment, created, readings,
});
const message = (account: string, kind: "cold_outreach" | "follow_up", created: Date, readings: Record<string, number | null>): Item => ({
  account, channel: "outreach", operation: "gmail.messages.send", kind, family: "15-outreach", form: "email", declared: ["reply", "placement_found", "complaints"], created, readings,
});
/** A steady issue: results per issue and fatigue per delivered message stay where they were. */
const steady = (clicks: number) => ({ clicks, delivered: 1000, unsubscribes: 2, complaints: 0 });

let serial = 0;
async function learn(): Promise<any> {
  const key = `learn:test:${h!.clock.now().toISOString()}:${++serial}`;
  await h!.su(`insert into ov.jobs (key, class, payload, due_at, fairness_key) values ($1, 'learn', '{}', $2, 'learn')`, [key, h!.clock.now()]);
  await h!.tick();
  const [job] = await h!.su(`select state, result, last_error from ov.jobs where key = $1`, [key]);
  expect(job.state, job.last_error ?? "").toBe("succeeded");
  return job.result;
}

const current = (key: ChoiceKey, scope: string) =>
  h!.su(`select value, status, trial, rationale, basis, method, created_by from ov.operating_choices where key = $1 and scope = $2 and superseded_at is null`, [key, scope]).then((r) => r[0]);
/** The evidence the latest conclusion recorded. */
const lastEvidence = (row: any) => (row.basis.firstParty as Array<{ metric: string; window: string; n: number; summary: string }>).at(-1)!;

describe("trial conclusions rest on the evidence that used the setting under test", () => {
  it("a seven-day newsletter spacing trial with no newsletter stays a labelled trial, however a post elsewhere did", async () => {
    await start();
    await trial("newsletter.min_days_between_issues", "segment:buyers", 7, { startedDaysAgo: 14, accountId: "list-legiit" });
    // No issue went to the segment. One mature X post with ten engagements is unrelated work.
    await item({ account: "x-legiit", channel: "x", operation: "x.posts.create", kind: "original", family: "09-organic-social", form: "post", declared: ["engagements"], created: ago(3), readings: { engagements: 10 } });
    const before = await current("newsletter.min_days_between_issues", "segment:buyers");
    const r = await learn();
    const now = await current("newsletter.min_days_between_issues", "segment:buyers");
    expect(now).toMatchObject({ value: 7, status: "trial" });
    expect(new Date(now.trial.expiresAt).getTime()).toBeGreaterThan(new Date(before.trial.expiresAt).getTime());
    expect(now.trial.accountId).toBe("list-legiit");
    expect(r.trials).toEqual([{ key: "newsletter.min_days_between_issues", scope: "segment:buyers", action: "extend" }]);
    expect(lastEvidence(now)).toMatchObject({ n: 0 });
  }, 120_000);

  it("issues of another account to a segment with the same name are not evidence", async () => {
    await start();
    await trial("newsletter.min_days_between_issues", "segment:buyers", 7, { startedDaysAgo: 28, accountId: "list-legiit" });
    for (const d of [54, 47, 40, 33, 26, 19, 12, 5]) await item(issue("list-other", "buyers", ago(d), steady(100)));
    await learn();
    expect(await current("newsletter.min_days_between_issues", "segment:buyers")).toMatchObject({ value: 7, status: "trial" });
  }, 120_000);

  it("issues of the same account to another segment are not evidence", async () => {
    await start();
    await trial("newsletter.min_days_between_issues", "segment:buyers", 7, { startedDaysAgo: 28, accountId: "list-legiit" });
    for (const d of [54, 47, 40, 33, 26, 19, 12, 5]) await item(issue("list-legiit", "agencies", ago(d), steady(100)));
    await learn();
    expect(await current("newsletter.min_days_between_issues", "segment:buyers")).toMatchObject({ value: 7, status: "trial" });
  }, 120_000);

  it("messages of a kind the value does not govern are not evidence (outreach)", async () => {
    await start();
    // The follow-up spacing is read only by follow-ups; first pitches never used it.
    await trial("outreach.follow_up_gap_days", "account:mail-legiit", 4, { startedDaysAgo: 28, accountId: "mail-legiit" });
    for (const d of [54, 50, 46, 42, 38, 34, 26, 22, 18, 14, 10, 6]) await item(message("mail-legiit", "cold_outreach", ago(d), { reply: d % 3 === 0 ? 1 : 0, complaints: 0 }));
    await learn();
    expect(await current("outreach.follow_up_gap_days", "account:mail-legiit")).toMatchObject({ value: 4, status: "trial" });
  }, 120_000);

  it("issues without a reading on the deciding metric are delivered but not evidence, and missing values are not zeros", async () => {
    await start();
    await trial("newsletter.min_days_between_issues", "segment:buyers", 7, { startedDaysAgo: 28, accountId: "list-legiit", previous: { value: 9, daysAgo: 70 } });
    for (const d of [55, 46, 37, 30]) await item(issue("list-legiit", "buyers", ago(d), steady(100)));
    // Under the trial: delivered, but the provider reported no clicks and no fatigue signals.
    for (const d of [26, 19, 12, 5]) await item(issue("list-legiit", "buyers", ago(d), { clicks: null, delivered: 1000 }));
    await learn();
    const now = await current("newsletter.min_days_between_issues", "segment:buyers");
    expect(now).toMatchObject({ value: 7, status: "trial" });
    expect(lastEvidence(now).summary).toMatch(/minimum sample/i);
  }, 120_000);

  it("a valid comparison concludes the trial on the account's own issues under the value, and nothing else counts", async () => {
    await start();
    await trial("newsletter.min_days_between_issues", "segment:buyers", 7, { startedDaysAgo: 28, accountId: "list-legiit", previous: { value: 9, daysAgo: 70 } });
    // Before the trial, under 9 days.
    for (const [i, d] of [55, 46, 37, 30].entries()) await item(issue("list-legiit", "buyers", ago(d), steady(100 + (i % 2 ? 1 : -1))));
    // Created under 9 days just before the trial began, verified after it: the earlier value's evidence, not the trial's.
    await item({ ...issue("list-legiit", "buyers", ago(28.5), steady(99)), verified: ago(27.5) });
    // Under the trial's seven days.
    for (const [i, d] of [26, 19, 12, 5].entries()) await item(issue("list-legiit", "buyers", ago(d), steady(104 + (i % 2 ? 1 : -1))));
    // Work that did not use the setting under test, each far below: none of it may count.
    for (const d of [25, 18, 11, 4]) {
      await item(issue("list-other", "buyers", ago(d), steady(10)));
      await item(issue("list-legiit", "agencies", ago(d), steady(10)));
      await item({ account: "x-legiit", channel: "x", operation: "x.posts.create", kind: "original", family: "09-organic-social", form: "post", declared: ["clicks"], created: ago(d), readings: { clicks: 10 } });
    }
    const r = await learn();
    const now = await current("newsletter.min_days_between_issues", "segment:buyers");
    expect(now).toMatchObject({ value: 7, status: "verified", trial: null });
    expect(r.trials).toEqual([{ key: "newsletter.min_days_between_issues", scope: "segment:buyers", action: "keep" }]);
    const ev = lastEvidence(now);
    expect(ev).toMatchObject({ metric: "clicks", n: 4 });
    expect(ev.summary).toMatch(/4 reading\(s\) under the setting and 5 before it, against a minimum sample of 3/);
    // The spacing the issues actually went out at under the value is part of the record.
    expect(ev.summary).toMatch(/a median of 7\.0 days apart/);
  }, 120_000);

  it("a valid outreach comparison is concluded on first pitches from the sending account only", async () => {
    await start();
    await trial("outreach.max_new_per_day", "account:mail-legiit", 8, { startedDaysAgo: 28, accountId: "mail-legiit", previous: { value: 5, daysAgo: 70 } });
    const replies = [1, 0, 1, 1, 0, 1];
    for (const [i, d] of [55, 51, 47, 43, 39, 35].entries()) await item(message("mail-legiit", "cold_outreach", ago(d), { reply: replies[i]!, complaints: 0 }));
    for (const [i, d] of [26, 22, 18, 14, 10, 6].entries()) await item(message("mail-legiit", "cold_outreach", ago(d), { reply: replies[i]!, complaints: 0 }));
    // Follow-ups are governed by their own values: their silence says nothing about the daily volume of new contacts.
    for (const d of [25, 21, 17, 13, 9, 5]) await item(message("mail-legiit", "follow_up", ago(d), { reply: 0, complaints: 0 }));
    await learn();
    const now = await current("outreach.max_new_per_day", "account:mail-legiit");
    expect(now).toMatchObject({ value: 8, status: "verified" });
    expect(lastEvidence(now)).toMatchObject({ metric: "reply", n: 6 });
  }, 120_000);
});

describe("a trial that names no account, and a trial extended before", () => {
  it("is judged on the issues of the audience's owner; with several senders and no owner nothing is matched", async () => {
    await start();
    await h!.su(`insert into ov.audiences (id, name, kind, intents, account_id) values ('aud-buyers', 'Buyers', 'segment', '{buyer}', 'list-legiit')`);
    // Recorded before trials named their account: only the scope says which work reads it.
    await trial("newsletter.min_days_between_issues", "segment:aud-buyers", 7, { startedDaysAgo: 28, previous: { value: 9, daysAgo: 70 } });
    await trial("newsletter.min_days_between_issues", "segment:shared", 7, { startedDaysAgo: 28, previous: { value: 9, daysAgo: 70 } });
    for (const [i, d] of [55, 46, 37, 30].entries()) {
      await item(issue("list-legiit", "aud-buyers", ago(d), steady(100 + (i % 2 ? 1 : -1))));
      await item(issue("list-legiit", "shared", ago(d), steady(100 + (i % 2 ? 1 : -1))));
      await item(issue("list-other", "shared", ago(d), steady(100 + (i % 2 ? 1 : -1))));
    }
    for (const [i, d] of [26, 19, 12, 5].entries()) {
      await item(issue("list-legiit", "aud-buyers", ago(d), steady(101 + (i % 2 ? 1 : -1))));
      // Another account's issues to the owner's audience id would pull the trial down if they counted.
      await item(issue("list-other", "aud-buyers", ago(d), steady(10)));
      await item(issue("list-legiit", "shared", ago(d), steady(101 + (i % 2 ? 1 : -1))));
      await item(issue("list-other", "shared", ago(d), steady(101 + (i % 2 ? 1 : -1))));
    }
    await learn();
    const owned = await current("newsletter.min_days_between_issues", "segment:aud-buyers");
    expect(owned).toMatchObject({ value: 7, status: "verified" });
    expect(lastEvidence(owned)).toMatchObject({ n: 4 });
    const shared = await current("newsletter.min_days_between_issues", "segment:shared");
    expect(shared).toMatchObject({ value: 7, status: "trial" });
    expect(lastEvidence(shared).summary).toMatch(/2 accounts and the trial names none/);
  }, 120_000);

  it("an extended trial whose results fell returns to the value in force before the trial, not to itself", async () => {
    await start();
    await trial("newsletter.min_days_between_issues", "segment:buyers", 7, { startedDaysAgo: 28, accountId: "list-legiit", previous: { value: 9, daysAgo: 70 } });
    // An earlier learning pass extended it: same value, same start, a later expiry.
    const first = await current("newsletter.min_days_between_issues", "segment:buyers");
    await asInstaller(h!, (c) =>
      writeChoiceVersion(c, {
        key: "newsletter.min_days_between_issues", scope: "segment:buyers", value: 7, unit: "test", status: "trial", basis: first.basis, method: first.method, changeTrigger: "results per item and fatigue signals",
        rationale: `${first.rationale} Extended: insufficient evidence.`, uncertainty: "high: no first-party data", applicability: "segment:buyers",
        trial: { ...first.trial, expiresAt: new Date(h!.clock.now().getTime() + DAY).toISOString(), extendedAt: ago(14).toISOString() }, evidenceClass: "simulated", createdBy: "learning", now: ago(14),
      }),
    );
    for (const [i, d] of [55, 46, 37, 30].entries()) await item(issue("list-legiit", "buyers", ago(d), steady(100 + (i % 2 ? 1 : -1))));
    for (const [i, d] of [26, 19, 12, 5].entries()) await item(issue("list-legiit", "buyers", ago(d), steady(60 + (i % 2 ? 1 : -1))));
    const r = await learn();
    expect(r.trials).toEqual([{ key: "newsletter.min_days_between_issues", scope: "segment:buyers", action: "revert" }]);
    expect(await current("newsletter.min_days_between_issues", "segment:buyers")).toMatchObject({ value: 9, status: "labelled_assumption", trial: null });
  }, 120_000);
});

describe("newsletter spacing is moved only by the evidence of the account whose segment record it is", () => {
  it("another account's issues to a segment with the same name leave the record alone", async () => {
    await start();
    // A running trial for list-legiit's buyers, not yet due.
    await trial("newsletter.min_days_between_issues", "segment:buyers", 7, { startedDaysAgo: 3, accountId: "list-legiit", expiresInDays: 20 });
    // Another account's buyers drew more unsubscribes and complaints per delivered message in its latest issues.
    for (const [i, d] of [60, 53, 46, 39, 32, 25].entries()) {
      const recent = i >= 3;
      await item(issue("list-other", "buyers", ago(d), { clicks: 100, delivered: 1000, unsubscribes: recent ? 30 + i : 2 + (i % 2), complaints: recent ? 5 : 0 }));
    }
    const r = await learn();
    expect(await current("newsletter.min_days_between_issues", "segment:buyers")).toMatchObject({ value: 7, status: "trial" });
    expect(r.ceilings).toBe(0);
  }, 120_000);
});

describe("calibration records each trial for its account, for the recorded trial length", () => {
  it("the learning horizon is a recorded operating choice: results are read over twice it, and without one nothing is judged", async () => {
    await start();
    const post = (days: number): Item => ({ account: "x-legiit", channel: "x", operation: "x.posts.create", kind: "original", family: "09-organic-social", form: "post", declared: ["engagements"], created: ago(days), readings: { engagements: 5 } });
    await item(post(25));
    await item(post(50));
    const read = (days: number) => h!.deps.db.tx("ov_learning", (c) => loadResults(c, h!.clock.now(), ["simulated"], () => 12, true, days));
    expect(await read(30)).toHaveLength(2);
    expect(await read(15)).toHaveLength(1);
    // The installed horizon (30 days) reads both; a recorded 10-day horizon reads neither.
    expect((await learn()).results).toBe(2);
    await choice("learning.horizon_days", "global", 10);
    expect((await learn()).results).toBe(0);
    // With no horizon recorded, learning judges nothing rather than fall back on a fixed window.
    await h!.su(`delete from ov.operating_choices where key = 'learning.horizon_days'`);
    expect(await learn()).toEqual({ skipped: "no learning horizon is recorded (learning.horizon_days)" });
  });
  it("a newsletter spacing trial for a list is the account's own record, judged on that account; the length is learning.trial_days", async () => {
    // The family kit closes this world after the test.
    const w = await familyWorld();
    await w.account("list-legiit", "email", ["getresponse.newsletters.send"]);
    await w.account("list-other", "email", ["getresponse.newsletters.send"]);
    await w.account("mail-legiit", "outreach", ["gmail.messages.send"]);
    // The owner records a longer trial length for the list's account; the other accounts keep the installed one.
    await w.choice("learning.trial_days", "account:list-legiit", 21);
    await w.run(2);
    const days = (t: { startedAt: string; expiresAt: string }) => (Date.parse(t.expiresAt) - Date.parse(t.startedAt)) / DAY;
    const spacingOf = (scope: string) => w.q(`select status, trial from ov.operating_choices where key = 'newsletter.min_days_between_issues' and scope = $1 and superseded_at is null`, [scope]).then((r) => r[0]);
    const spacing = await spacingOf("account:list-legiit");
    expect(spacing).toMatchObject({ status: "trial", trial: { accountId: "list-legiit", bound: expect.stringContaining("for 21 days") } });
    expect(days(spacing.trial)).toBe(21);
    const [installed] = await w.q(`select value from ov.operating_choices where key = 'learning.trial_days' and scope = 'global' and superseded_at is null`);
    // Each account's whole list has its own spacing: one account's record never governs another account's list.
    const other = await spacingOf("account:list-other");
    expect(other).toMatchObject({ status: "trial", trial: { accountId: "list-other" } });
    expect(days(other.trial)).toBe(Number(installed.value));
    expect(await spacingOf("segment:all")).toBeUndefined();
    for (const key of ["outreach.max_new_per_day", "outreach.follow_up_max", "outreach.follow_up_gap_days"]) {
      const [rec] = await w.q(`select status, trial from ov.operating_choices where key = $1 and scope = 'account:mail-legiit' and superseded_at is null`, [key]);
      expect(rec, key).toMatchObject({ status: "trial", trial: { accountId: "mail-legiit" } });
      expect(days(rec.trial)).toBe(Number(installed.value));
    }
  }, 300_000);
});
