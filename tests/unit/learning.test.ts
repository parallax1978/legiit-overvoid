/**
 * Learning arithmetic (plan section 10; scenario 7): which metric decides, comparisons within weeks, the novelty check
 * and frequency steps that need a sample before a signal counts.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CHOICE_KEYS, LEARNABLE_CHOICE_KEYS } from "../../src/core/operating-choices";
import { compareArms, concludeTrial, frequencyStep, holdsRecently, NOT_A_RESULT, rankMetrics, weekOf, withinWeeks, type Observation } from "../../src/core/learning";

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
