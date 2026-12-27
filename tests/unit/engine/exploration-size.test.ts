/**
 * How much new work tests the arms an established lesson set aside (D-047, D-048). A lesson in full force is applied
 * to all new work but the recorded exploration share, and exploration stops once the arms it set aside hold what one
 * re-evaluation needs (learning.min_sample) inside the results window, resuming as those results age out of it. Only
 * explorations with a usable result on the lesson's metric, or still able to produce one, count toward that sample
 * (D-050). A poor audience fit is explored the same way. With no sample recorded, the share alone bounds exploration.
 */
import { describe, expect, it } from "vitest";
import { chooseVariant } from "../../../src/engine/pipeline/variants";
import { planOn } from "../../../src/families/kit";
import type { FamilyContext, OpportunityRow } from "../../../src/families/types";

describe("a post's link before any result (D-110)", () => {
  it("goes without one only for the exploration share, and as before when no share is recorded", () => {
    let i = 0;
    const even = () => ((i++ * 0.6180339887) % 1);
    const linked = (share: number) => Array.from({ length: 2000 }, () => chooseVariant("x", "post", [], even, share, new Map(), 4).variant.link).filter(Boolean).length / 2000;
    expect(linked(0.2)).toBeGreaterThan(0.75);
    expect(linked(0.2)).toBeLessThan(0.85);
    expect(linked(0)).toBeGreaterThan(0.4);
    expect(linked(0)).toBeLessThan(0.6);
  });
});

const lesson = { id: "L1", dimension: "hook", prefer: { arm: "question" }, baseline: { rolloutShare: 1 } };

/**
 * Runs n items of new work, counting as the window would: every application and exploration stays inside it.
 * `usable(k)` says whether the k-th exploration produced (or can still produce) a usable result on the lesson's metric;
 * by default every one does (work in progress counts, D-050).
 */
function run(n: number, share: number, sample: number | null, start = { applied: 0, explored: 0 }, usable: (k: number) => boolean = () => true) {
  const counts = { ...start, counted: start.explored };
  const arms: string[] = [];
  for (let i = 0; i < n; i++) {
    const c = chooseVariant("x", "post", [lesson], () => 0.5, share, new Map([["L1", { ...counts }]]), sample);
    arms.push(String(c.variant.hook));
    if (c.applied.length) counts.applied++;
    if (c.explored.length) {
      counts.explored++;
      if (usable(counts.explored)) counts.counted++;
    }
  }
  return { arms, counts };
}

describe("exploration of an established lesson", () => {
  it("tests the arms it set aside at the recorded share until they hold what a re-evaluation needs, then applies it", () => {
    const { arms, counts } = run(100, 0.2, 4);
    expect(counts.explored).toBe(4);
    expect(arms.slice(0, 20).filter((a) => a === "statement")).toHaveLength(4); // the first four at the recorded share
    expect(arms.slice(20).every((a) => a === "question")).toBe(true);
  });

  it("explores again when the results in the window fall below the sample (old explorations aged out of it)", () => {
    const c = chooseVariant("x", "post", [lesson], () => 0.5, 0.2, new Map([["L1", { applied: 60, explored: 3 }]]), 4);
    expect(c.explored).toEqual(["L1"]);
  });

  it("never explores beyond the recorded share, however far below the sample it is", () => {
    const { counts } = run(50, 0.2, 30);
    expect(counts.explored).toBe(10);
  });

  it("keeps exploring until enough usable evidence exists: work that ended without a usable result does not count (D-050)", () => {
    // Every other exploration fails or is delivered without a reading on the lesson's metric: eight are needed for
    // four usable results, still at the recorded share and never beyond it.
    const { arms, counts } = run(100, 0.2, 4, undefined, (k) => k % 2 === 0);
    expect(counts).toMatchObject({ explored: 8, counted: 4 });
    expect(arms.slice(0, 40).filter((a) => a === "statement")).toHaveLength(8);
    expect(arms.slice(40).every((a) => a === "question")).toBe(true);
    // The same counts with every exploration counted, as before D-050, would have stopped at four attempts.
    expect(chooseVariant("x", "post", [lesson], () => 0.5, 0.2, new Map([["L1", { applied: 60, explored: 5, counted: 1 }]]), 4).explored).toEqual(["L1"]);
    expect(chooseVariant("x", "post", [lesson], () => 0.5, 0.2, new Map([["L1", { applied: 60, explored: 5 }]]), 4).applied).toEqual(["L1"]);
  });

  it("counts work still in progress, so explorations on their way are not overproduced", () => {
    // Four explorations made, none measured yet: they can still produce the sample, so new work applies the lesson.
    expect(chooseVariant("x", "post", [lesson], () => 0.5, 0.2, new Map([["L1", { applied: 30, explored: 4, counted: 4 }]]), 4).applied).toEqual(["L1"]);
    // Two of them have since ended without a usable result: exploration resumes, at the share.
    expect(chooseVariant("x", "post", [lesson], () => 0.5, 0.2, new Map([["L1", { applied: 30, explored: 4, counted: 2 }]]), 4).explored).toEqual(["L1"]);
  });

  it("keeps the recorded share alone where no sample is recorded", () => {
    const { counts } = run(100, 0.2, null);
    expect(counts.explored).toBe(20);
  });

  it("leaves a lesson still in its bounded rollout and work with no lesson as they were", () => {
    const rolling = { ...lesson, baseline: { rolloutShare: 0.25 } };
    expect(chooseVariant("x", "post", [rolling], () => 0.1, 0.2, new Map([["L1", { applied: 0, explored: 50 }]]), 4).applied).toEqual(["L1"]);
    expect(chooseVariant("x", "post", [rolling], () => 0.9, 0.2, new Map([["L1", { applied: 0, explored: 50 }]]), 4).explored).toEqual(["L1"]);
    expect(chooseVariant("x", "post", [], () => 0.1, 0.2, new Map(), 4)).toMatchObject({ applied: [], explored: [] });
    // The work outside the rollout picks as it did before the lesson: a lesson never makes the arm it found better rarer.
    let s = 7;
    const random = () => (s = (s * 16807) % 2147483647) / 2147483647;
    const share = (ls: Parameters<typeof chooseVariant>[2]) => Array.from({ length: 4000 }, () => chooseVariant("x", "post", ls, random, 0.2, new Map(), 4)).filter((c) => c.variant.hook === "question").length / 4000;
    const [before, during] = [share([]), share([rolling])];
    expect(before).toBeCloseTo(0.5, 1);
    expect(during).toBeGreaterThan(before + 0.08);
    expect(during).toBeCloseTo(0.625, 1);
  });
});

describe("exploration of a poor audience fit", () => {
  const ctx = (explored: number | undefined, needed: number | null | undefined): FamilyContext => ({
    now: new Date("2026-12-22T00:00:00Z"),
    granted: [
      { accountId: "fb-legiit", identity: "legiit", channel: "facebook", operation: "facebook.page.posts.create", status: "verified_live" } as any,
      { accountId: "x-legiit", identity: "legiit", channel: "x", operation: "x.posts.create", status: "verified_live" } as any,
    ],
    destinations: [{ url: "https://legiit.com/categories/seo", product: "marketplace", group: "legiit_com", status: "healthy", destinationClass: "buyer", title: "SEO" }],
    poorFit: [{ accountId: "fb-legiit", product: "marketplace", lessonId: "F1", explored, needed }],
    exploreShare: 0.2,
  });
  const opp = (i: number): OpportunityRow =>
    ({ id: `o${i}`, family: "09-organic-social", origin: "listening", finding_ids: [], products: ["marketplace"], objective: "buyer_acquisition", audience_intents: ["buyers_of_services"], angle: `agencies hiring for audits ${i}`, destination_url: "https://legiit.com/categories/seo", mention_target: null, meta: {} }) as any;
  const share = (c: FamilyContext) => {
    const plans = Array.from({ length: 200 }, (_, i) => planOn(c, opp(i), { channels: ["facebook", "x"], actionKind: "original", metrics: ["engagements"] } as any));
    return plans.filter((p) => p.some((d) => d.accountId === "fb-legiit")).length / plans.length;
  };

  it("takes the recorded share of the product's work while its results are short of a re-evaluation, and none once they reach it", () => {
    const before = share(ctx(2, 4));
    expect(before).toBeGreaterThan(0.1);
    expect(before).toBeLessThan(0.3);
    expect(share(ctx(undefined, undefined))).toBe(before);
    expect(share(ctx(4, 4))).toBe(0);
    // A skipped poor-fit account is still named on the plan with its lesson.
    const p = planOn(ctx(4, 4), opp(1), { channels: ["facebook", "x"], actionKind: "original", metrics: ["engagements"] } as any);
    expect(p[0]!.meta?.fitSkipped).toEqual([expect.objectContaining({ accountId: "fb-legiit", lessonId: "F1" })]);
  });
});
