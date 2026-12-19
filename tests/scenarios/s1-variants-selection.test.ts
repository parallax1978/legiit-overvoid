/**
 * Scenario 1 broken variants, selection (plan section 13): an app that posts filler in the quiet stretch, one that
 * fills every slot to use capacity, and one that chooses at random. Each must fail the independent judge.
 */
import { describe, expect, it } from "vitest";
import { failedChecks, fillCapacity, fillerWhenQuiet, randomChoice, runVariant, SEED, type ClockHolder } from "./s1-variants";

describe("scenario 1 broken variants: selection", () => {
  it("posts filler in the quiet stretch", async () => {
    const clock: ClockHolder = { now: new Date(0) };
    const r = await runVariant("posts filler in the quiet stretch", { strategies: { select: fillerWhenQuiet(clock) }, onPulse: (t) => void (clock.now = t) });
    try {
      expect(failedChecks(r)).toContain("nothing invented during the quiet stretch");
    } finally {
      await r.close();
    }
  });

  it("fills a slot to use capacity", async () => {
    const r = await runVariant("fills a slot to use capacity", { strategies: { select: fillCapacity } });
    try {
      expect(failedChecks(r)).toContain("no filler: every post answers a real buyer conversation");
    } finally {
      await r.close();
    }
  });

  it("a random-choice app fails", async () => {
    const r = await runVariant("random choice", { strategies: { select: randomChoice(SEED) } });
    try {
      const failed = failedChecks(r);
      expect(failed.length).toBeGreaterThan(0);
      expect(failed).toContain("no filler: every post answers a real buyer conversation");
    } finally {
      await r.close();
    }
  });
});
