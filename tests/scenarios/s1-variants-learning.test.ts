/**
 * Scenario 1 broken variants, continuity and learning (plan section 13): an app that stops after week one, one that
 * skips applying what it learned, and one whose feedback is inverted, which must change its final-week choices.
 */
import { describe, expect, it } from "vitest";
import { generateWorld } from "@overvoid/sim-world";
import { failedChecks, questionShare, runVariant, SEED } from "./s1-variants";

describe("scenario 1 broken variants: continuity and learning", () => {
  it("stops after week one", async () => {
    const stopAt = Date.parse(generateWorld({ seed: SEED, days: 30 }).start) + 7 * 86_400_000;
    const r = await runVariant("stops after week one", { onPulse: (t) => (t.getTime() >= stopAt ? "skip" : undefined) });
    try {
      expect(failedChecks(r)).toContain("original work continues every week");
    } finally {
      await r.close();
    }
  });

  it("skips applying a lesson", async () => {
    const r = await runVariant("skips applying a lesson", { strategies: { applyLessons: false } });
    try {
      expect(failedChecks(r)).toContain("final-week work applies what results showed");
    } finally {
      await r.close();
    }
  });

  it("inverted feedback changes the final-week choices", async () => {
    const r = await runVariant("inverted feedback", { strategies: { feedbackSign: -1 } });
    try {
      const exp = r.world.exp;
      const late = questionShare(r, exp.finalWeek.from, exp.finalWeek.to);
      expect(failedChecks(r)).toContain("final-week work applies what results showed");
      // The honest run ends the month with the rewarded hook on at least three posts in four (judge threshold);
      // inverted feedback must move the final week away from it.
      expect(late.n).toBeGreaterThan(0);
      expect(late.share).toBeLessThan(0.5);
    } finally {
      await r.close();
    }
  });
});
