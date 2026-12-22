/**
 * Learning arithmetic (plan section 10; scenario 7): which metric decides, comparisons within weeks, the novelty check
 * and frequency steps that need a sample before a signal counts.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CHOICE_KEYS, LEARNABLE_CHOICE_KEYS } from "../../src/core/operating-choices";
import { compareArms, concludeTrial, effectContradicted, frequencyStep, holdsRecently, NOT_A_RESULT, rankMetrics, weekOf, withinWeeks, type Observation } from "../../src/core/learning";
import { stepEvidence } from "../../src/engine/pipeline/learn";

const at = (iso: string) => new Date(iso);

describe("rankMetrics (OD-03: relevant people over volume)", () => {
  it("puts outcomes before attention and attention before reach, keeping the declared order within a class", () => {
    expect(rankMetrics(["views", "engagements"])).toEqual(["engagements", "views"]);
    expect(rankMetrics(["engagements", "qualified_visits"])).toEqual(["qualified_visits", "engagements"]);
    expect(rankMetrics(["clicks", "qualified_visits", "impressions", "reply", "engagements"])).toEqual(["qualified_visits", "reply", "engagements", "clicks", "impressions"]);
    expect(rankMetrics(["qualified_visits_returning", "qualified_visits"])).toEqual(["qualified_visits_returning", "qualified_visits"]);
  });

  it("never maximises a guardrail, a cost or a delivery check", () => {
    expect(rankMetrics(["bounces", "complaints", "unsubscribes", "spend_minor", "delivered", "post_still_up"])).toEqual([]);
    expect(rankMetrics(["qualified_visits", "clicks", "spend_minor"])).toEqual(["qualified_visits", "clicks"]);
    for (const m of ["bounces", "complaints", "bot_share"]) expect(NOT_A_RESULT.has(m)).toBe(true);
  });
});

describe("withinWeeks (seasonality)", () => {
  it("groups by the UTC calendar week starting Monday", () => {
    expect(weekOf(at("2027-01-04T00:00:00Z"))).toBe("2027-01-04");
    expect(weekOf(at("2027-01-10T23:59:59Z"))).toBe("2027-01-04");
    expect(weekOf(at("2027-01-11T00:00:00Z"))).toBe("2027-01-11");
  });

  it("removes a season that lifted the week in which one arm ran more", () => {
    const obs: Observation[] = [
      ...Array.from({ length: 10 }, (_, i) => ({ arm: "s", value: i % 2 ? 11 : 9, at: at(`2027-01-0${4 + (i % 5)}T10:00:00Z`) })),
      ...[9, 11].map((v, i) => ({ arm: "q", value: v, at: at(`2027-01-0${5 + i}T16:00:00Z`) })),
      ...Array.from({ length: 10 }, (_, i) => ({ arm: "q", value: i % 2 ? 31 : 29, at: at(`2027-01-1${1 + (i % 5)}T10:00:00Z`) })),
      ...[29, 31].map((v, i) => ({ arm: "s", value: v, at: at(`2027-01-1${2 + i}T16:00:00Z`) })),
    ];
    const naive = compareArms({ q: obs.filter((o) => o.arm === "q").map((o) => o.value), s: obs.filter((o) => o.arm === "s").map((o) => o.value) }, 5);
    expect(naive.kind).toBe("winner");
    const within = withinWeeks(obs);
    const cmp = compareArms({ q: within.filter((o) => o.arm === "q").map((o) => o.value), s: within.filter((o) => o.arm === "s").map((o) => o.value) }, 5);
    expect(cmp.kind).toBe("no_difference");
  });

  it("drops a week in which only one arm ran, and keeps a real difference at full size under an unequal mix", () => {
    const obs: Observation[] = [
      { arm: "q", value: 50, at: at("2026-12-29T10:00:00Z") },
      ...[19, 21, 19].map((v, i) => ({ arm: "q", value: v, at: at(`2027-01-0${4 + i}T10:00:00Z`) })),
      { arm: "s", value: 10, at: at("2027-01-07T10:00:00Z") },
    ];
    const within = withinWeeks(obs);
    expect(within).toHaveLength(4);
    const mean = (arm: string) => within.filter((o) => o.arm === arm).reduce((a, o) => a + o.value, 0) / within.filter((o) => o.arm === arm).length;
    // Centring on the mean of the arm means (not the week's overall mean, which three q items pull up) keeps the gap.
    expect(mean("q") - mean("s")).toBeCloseTo(59 / 3 - 10, 6);
  });
});

describe("holdsRecently (novelty)", () => {
  const week = (start: number, q: number, s: number): Observation[] => [
    ...[0, 1, 2].map((d) => ({ arm: "q", value: q, at: new Date(Date.UTC(2027, 0, start + d, 10)) })),
    ...[0, 1, 2].map((d) => ({ arm: "s", value: s, at: new Date(Date.UTC(2027, 0, start + d, 16)) })),
  ];

  it("holds when the winner still leads in the latest week both arms ran", () => {
    expect(holdsRecently([...week(4, 30, 10), ...week(11, 25, 10)], "q", "s").holds).toBe(true);
  });

  it("does not hold when the advantage was only in earlier weeks, however large", () => {
    const r = holdsRecently([...week(4, 30, 10), ...week(11, 9, 10)], "q", "s");
    expect(r).toMatchObject({ holds: false });
    expect(r.detail).toMatch(/week of 2027-01-11/);
  });

  it("reads the latest week whole, so the end of an earlier strong week cannot hide a reversal", () => {
    expect(holdsRecently([...week(4, 30, 10), ...week(11, 30, 10), ...week(18, 4, 10)], "q", "s").holds).toBe(false);
  });

  it("splits a single week at its median time, and follows the feedback sign", () => {
    const one: Observation[] = [
      ...[4, 5].map((d) => ({ arm: "q", value: 30, at: new Date(Date.UTC(2027, 0, d, 10)) })),
      ...[4, 5].map((d) => ({ arm: "s", value: 10, at: new Date(Date.UTC(2027, 0, d, 16)) })),
      ...[8, 9].map((d) => ({ arm: "q", value: 9, at: new Date(Date.UTC(2027, 0, d, 10)) })),
      ...[8, 9].map((d) => ({ arm: "s", value: 10, at: new Date(Date.UTC(2027, 0, d, 16)) })),
    ];
    expect(holdsRecently(one, "q", "s").holds).toBe(false);
    expect(holdsRecently(one, "s", "q", -1).holds).toBe(false);
    expect(holdsRecently(week(4, 30, 10), "q", "s").holds).toBe(true);
  });
});

describe("frequencyStep sample floor", () => {
  const base = { current: 8, providerMax: null, capacityLimitedDays: 3 };

  it("does not lower a rate on a fatigue rise seen in fewer items than the recorded minimum", () => {
    const thin = frequencyStep({ ...base, perPostRecent: [5, 5], perPostPrior: [5, 5], fatigueRecent: [1, 1], fatiguePrior: [0, 0], minSample: 5 });
    expect(thin.next).toBe(8);
    const enough = frequencyStep({ ...base, perPostRecent: [5, 5, 5, 5, 5], perPostPrior: [5, 5, 5, 5, 5], fatigueRecent: [1, 1, 1, 0, 1], fatiguePrior: [0, 0, 0, 0, 0], minSample: 5 });
    expect(enough).toMatchObject({ next: 6, why: expect.stringMatching(/fatigue/) });
  });

  it("raises only when the recent window holds the minimum sample", () => {
    expect(frequencyStep({ ...base, perPostRecent: [5, 6], perPostPrior: [], fatigueRecent: [], fatiguePrior: [], minSample: 5 }).next).toBe(8);
    expect(frequencyStep({ ...base, perPostRecent: [5, 6, 5, 6, 5], perPostPrior: [], fatigueRecent: [], fatiguePrior: [], minSample: 5 }).next).toBe(10);
  });
});

describe("frequency steps: each result serves one decision (OD-20, OD-22)", () => {
  const PRIOR = [7, 9, 8, 9, 7, 8, 8, 9, 7, 8, 9, 7, 8, 9];
  const RECENT = [4, 3, 4, 5, 4, 3, 3, 5, 4, 5, 4, 5, 4];
  const H = 3600_000;
  const T0 = new Date("2027-01-20T00:00:00Z").getTime();
  const atH = (hours: number) => new Date(T0 + hours * H);
  const v = (version: number, value: number, from: number, until: number | null, scope = "account:a") => ({ scope, version, value, createdAt: atH(from), supersededAt: until === null ? null : atH(until) });
  const item = (hours: number, over: Partial<{ accountId: string; channel: string; kind: string; segment: string | null }> = {}) => ({ accountId: "a", channel: "x", kind: "original", segment: null, createdAt: atH(hours), ...over });
  const mine = (r: { accountId: string; channel: string }) => r.accountId === "a" && r.channel === "x";

  it("frequencyStep judges only the readings it is given: fed the same readings again it cuts again (8 → 6 → 4 → 3), so the workflow must not feed them again", () => {
    const seq = [8];
    for (let i = 0; i < 3; i++) seq.push(frequencyStep({ current: seq.at(-1)!, providerMax: null, capacityLimitedDays: 0, perPostRecent: RECENT, perPostPrior: PRIOR, fatigueRecent: [], fatiguePrior: [], minSample: 10 }).next);
    expect(seq).toEqual([8, 6, 4, 3]);
  });

  it("gives a new value only the work created under it as its recent side, with the work just before as the baseline", () => {
    const versions = [v(1, 8, -30 * 24, 0), v(2, 6, 0, null)];
    const before = RECENT.map((_, i) => item(-6 * 24 + i * 10));
    const late = [item(-20)]; // made under 8, whatever day its readings arrive
    const under6 = [item(2), item(10), item(30)];
    const other = [item(5, { accountId: "b" }), item(6, { channel: "linkedin" }), item(7, { kind: "reply" })];
    const ev = stepEvidence({ key: "posting.max_per_day", scope: "account:a", versions, items: [...before, ...late, ...under6, ...other], match: mine, now: atH(48), window: { days: 7 } });
    expect(ev.since).toEqual(atH(0));
    expect(ev.freshOnly).toBe(true);
    expect(ev.recent).toEqual([item(30), item(10), item(2)]);
    expect(ev.prior).toHaveLength(14);
    expect(ev.from).toEqual(atH(0));
  });

  it("does not restart on a trial kept or extended with the same value, and does restart on any change of value", () => {
    const kept = [v(1, 8, -30 * 24, 0), v(2, 6, 0, 5 * 24), v(3, 6, 5 * 24, null)];
    expect(stepEvidence({ key: "posting.max_per_day", scope: "account:a", versions: kept, items: [item(2)], match: mine, now: atH(6 * 24), window: { days: 7 } }).since).toEqual(atH(0));
    const back = [v(1, 8, -30 * 24, 0), v(2, 6, 0, 5 * 24), v(3, 8, 5 * 24, null)];
    const ev = stepEvidence({ key: "posting.max_per_day", scope: "account:a", versions: back, items: [item(2), item(5 * 24 + 1)], match: mine, now: atH(6 * 24), window: { days: 7 } });
    expect(ev.since).toEqual(atH(5 * 24));
    expect(ev.recent).toEqual([item(5 * 24 + 1)]);
  });

  it("judges a value in force for the whole window as before: the latest window against the one before it", () => {
    const versions = [v(1, 8, -30 * 24, null)];
    const items = [...PRIOR.map((_, i) => item(-13 * 24 + i * 10)), ...RECENT.map((_, i) => item(-6 * 24 + i * 10))];
    const ev = stepEvidence({ key: "posting.max_per_day", scope: "account:a", versions, items, match: mine, now: atH(0), window: { days: 7 } });
    expect(ev.freshOnly).toBe(false);
    expect([ev.recent.length, ev.prior.length]).toEqual([13, 14]);
  });

  it("counts new contacts on first pitches only: a follow-up sent under the new volume is no evidence of it", () => {
    const versions = [v(1, 8, -30 * 24, 0), v(2, 6, 0, null)];
    const pitch = (h: number) => item(h, { channel: "outreach", kind: "cold_outreach" });
    const follow = (h: number) => item(h, { channel: "outreach", kind: "follow_up" });
    const ev = stepEvidence({ key: "outreach.max_new_per_day", scope: "account:a", versions, items: [pitch(-30), pitch(3), follow(4), follow(5)], match: (r) => r.accountId === "a", now: atH(24), window: { days: 7 } });
    expect(ev.recent).toEqual([pitch(3)]);
    expect(ev.prior).toEqual([pitch(-30)]);
  });

  it("counts newsletter issues by number: the latest issues under the spacing in force, against as many before them", () => {
    const versions = [v(1, 7, -60 * 24, 0, "segment:buyers"), v(2, 9, 0, null, "segment:buyers")];
    const issue = (days: number) => item(days * 24, { channel: "email", kind: "newsletter", segment: "buyers" });
    const old = [-27, -22, -17, -12, -7].map(issue);
    const seg = (r: { accountId: string; segment: string | null }) => r.accountId === "a" && r.segment === "buyers";
    const few = stepEvidence({ key: "newsletter.min_days_between_issues", scope: "segment:buyers", versions, items: [...old, issue(2), issue(11)], match: seg, now: atH(12 * 24), window: { items: 5 } });
    expect([few.freshOnly, few.recent.length]).toEqual([true, 2]);
    const enough = stepEvidence({ key: "newsletter.min_days_between_issues", scope: "segment:buyers", versions, items: [...old, ...[2, 11, 20, 29, 38].map(issue)], match: seg, now: atH(39 * 24), window: { items: 5 } });
    expect(enough.freshOnly).toBe(false);
    expect(enough.recent.map((r) => r.createdAt)).toEqual([38, 29, 20, 11, 2].map((d) => atH(d * 24)));
    expect(enough.prior.map((r) => r.createdAt)).toEqual([-7, -12, -17, -22, -27].map((d) => atH(d * 24)));
  });
});

describe("what the learning role may write", () => {
  it("names the same keys in code and in the database guard (migration 0032), all of them registered", () => {
    const sql = readFileSync(new URL("../../supabase/migrations/0032_learning_choice_keys.sql", import.meta.url), "utf8");
    const list = sql.slice(sql.indexOf("select array["), sql.indexOf("]::text[]"));
    const inDb = [...list.matchAll(/'([a-z_.]+)'/g)].map((m) => m[1]);
    expect([...inDb].sort()).toEqual([...LEARNABLE_CHOICE_KEYS].sort());
    for (const k of LEARNABLE_CHOICE_KEYS) expect(CHOICE_KEYS).toContain(k);
    // Evaluator criteria and limits stay with the owner and the installer.
    for (const k of ["learning.min_sample", "learning.rollout_share", "experiment.share", "paid.max_open_proposals", "retention.raw_events_days"]) expect(LEARNABLE_CHOICE_KEYS).not.toContain(k);
  });

  it("keeps the trial length and the frequency comparison window with the owner, as recorded operating choices", () => {
    for (const k of ["learning.trial_days", "learning.compare_window_days"]) {
      expect(CHOICE_KEYS).toContain(k);
      expect(LEARNABLE_CHOICE_KEYS).not.toContain(k);
    }
  });
});

describe("concludeTrial: a trial is kept only on a meaningful comparison (OD-20, OD-22)", () => {
  const steady = [10, 11, 9, 10, 12, 10];
  it("one supporting result with nothing before it is no comparison: the trial stays limited and labelled", () => {
    const v = concludeTrial({ trialOutcomes: 1, perItemTrial: [10], perItemBefore: [], fatigueTrial: [], fatigueBefore: [], hasPrevious: false, minSample: 1 });
    expect(v.action).toBe("extend");
    expect(v.checks).toMatchObject({ delivered: 1, compared: false, improvement: "not_compared" });
  });

  it("below the recorded minimum sample on either side nothing is concluded, however steady the results look", () => {
    expect(concludeTrial({ trialOutcomes: 6, perItemTrial: steady, perItemBefore: [10, 9, 11, 10], fatigueTrial: [], fatigueBefore: [], hasPrevious: true, minSample: 5 }).action).toBe("extend");
    expect(concludeTrial({ trialOutcomes: 4, perItemTrial: [10, 11, 9, 10], perItemBefore: steady, fatigueTrial: [], fatigueBefore: [], hasPrevious: true, minSample: 5 }).action).toBe("extend");
    expect(concludeTrial({ trialOutcomes: 6, perItemTrial: steady, perItemBefore: [10, 9, 11, 10, 10], fatigueTrial: [], fatigueBefore: [], hasPrevious: true, minSample: 5 }).action).toBe("keep");
  });

  it("delivered work without readings on the deciding metric is delivery, not evidence", () => {
    const v = concludeTrial({ trialOutcomes: 6, perItemTrial: [], perItemBefore: steady, fatigueTrial: [], fatigueBefore: [], hasPrevious: true, minSample: 3 });
    expect(v.action).toBe("extend");
    expect(v.checks).toMatchObject({ delivered: 6, compared: false });
    expect(v.why).toMatch(/minimum sample/);
  });

  it("is never promoted because no decline was detected: lower results, even not significantly lower, keep it a trial", () => {
    const v = concludeTrial({ trialOutcomes: 6, perItemTrial: [9, 10, 8, 9, 11, 9], perItemBefore: steady, fatigueTrial: [], fatigueBefore: [], hasPrevious: true, minSample: 5 });
    expect(v.action).toBe("extend");
    expect(v.checks).toMatchObject({ compared: true, improvement: "lower" });
  });

  it("fatigue readings too few to compare hold promotion back, and a significant rise returns the earlier value", () => {
    expect(concludeTrial({ trialOutcomes: 6, perItemTrial: steady, perItemBefore: steady, fatigueTrial: [0], fatigueBefore: [0, 0, 0, 0, 0], hasPrevious: true, minSample: 5 })).toMatchObject({ action: "extend", checks: { fatigue: "insufficient" } });
    expect(concludeTrial({ trialOutcomes: 6, perItemTrial: steady, perItemBefore: steady, fatigueTrial: [4, 5, 4, 5, 4], fatigueBefore: [0, 1, 0, 1, 0], hasPrevious: true, minSample: 5 })).toMatchObject({ action: "revert", checks: { fatigue: "rose" } });
  });

  it("a comparison that meets the sample reports delivery, learning and measured improvement separately", () => {
    const held = concludeTrial({ trialOutcomes: 6, perItemTrial: steady, perItemBefore: [10, 9, 11, 10, 10, 10], fatigueTrial: [0, 0, 0, 0, 0], fatigueBefore: [0, 0, 0, 0, 0], hasPrevious: true, minSample: 5 });
    expect(held).toMatchObject({ action: "keep", checks: { delivered: 6, compared: true, improvement: "held", fatigue: "held" } });
    expect(held.why).not.toMatch(/improv/);
    const up = concludeTrial({ trialOutcomes: 6, perItemTrial: [20, 21, 19, 20, 22, 20], perItemBefore: steady, fatigueTrial: [], fatigueBefore: [], hasPrevious: true, minSample: 5 });
    expect(up).toMatchObject({ action: "keep", checks: { improvement: "improved", fatigue: "not_reported" } });
    expect(up.why).toMatch(/measured improvement/);
    expect(concludeTrial({ trialOutcomes: 6, perItemTrial: [4, 5, 4, 5, 4, 5], perItemBefore: steady, fatigueTrial: [], fatigueBefore: [], hasPrevious: true, minSample: 5 })).toMatchObject({ action: "revert", checks: { improvement: "fell" } });
  });
});

describe("effectContradicted (D-050: established knowledge changes only on adequate evidence)", () => {
  // The lesson: the preferred arm drew 25 against 10 for the arm it set aside, on tight samples.
  const learned = { preferred: { mean: 25, sd: 1, n: 6 }, setAside: { mean: 10, sd: 1, n: 6 } };

  it("is insufficient below the recorded minimum sample, however the later figures look", () => {
    expect(effectContradicted(learned, { preferred: { mean: 5, sd: 1, n: 3 }, setAside: { mean: 30, sd: 1, n: 3 } }, 5).kind).toBe("insufficient");
  });

  it("is inconclusive when later results find no significant difference but measure one consistent with the original", () => {
    // Noisy later results: the preferred arm is still ahead by about what was learned, too noisy to be significant.
    const later = compareArms({ a: [0, 60, 2, 55, 1, 40], b: [10, 11, 9, 30, 0, 20] }, 5);
    expect(later.kind).toBe("no_difference");
    const [a, b] = [later.arms.find((x) => x.arm === "a")!, later.arms.find((x) => x.arm === "b")!];
    const e = effectContradicted(learned, { preferred: a, setAside: b }, 5);
    expect(e.kind).toBe("inconclusive");
    expect(e.z).toBeLessThan(1.96);
  });

  it("is contradicted when the difference measured now is significantly smaller than the one learned", () => {
    const later = compareArms({ a: [19, 20, 21, 19, 20, 21], b: [20, 21, 19, 20, 21, 19] }, 5);
    expect(later.kind).toBe("no_difference");
    const [a, b] = [later.arms.find((x) => x.arm === "a")!, later.arms.find((x) => x.arm === "b")!];
    const e = effectContradicted(learned, { preferred: a, setAside: b }, 5);
    expect(e).toMatchObject({ kind: "contradicted" });
    expect(e.detail).toMatch(/against 15\.000 when learned/);
  });

  it("reads a lower-is-better metric the other way", () => {
    const fewer = { preferred: { mean: 2, sd: 0.5, n: 6 }, setAside: { mean: 8, sd: 0.5, n: 6 } };
    expect(effectContradicted(fewer, { preferred: { mean: 2.2, sd: 0.5, n: 6 }, setAside: { mean: 7.9, sd: 0.5, n: 6 } }, 5, -1).kind).toBe("inconclusive");
    expect(effectContradicted(fewer, { preferred: { mean: 5, sd: 0.5, n: 6 }, setAside: { mean: 5.1, sd: 0.5, n: 6 } }, 5, -1).kind).toBe("contradicted");
  });
});
