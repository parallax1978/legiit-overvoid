/**
 * Scenario 1 broken variants, priorities and timing (plan section 13): an app that lets easier clicks displace
 * primary work, one that never runs a lower-priority product, and one that stops reacting to new signals once its
 * plan is made. Each must fail the independent judge.
 */
import { describe, expect, it } from "vitest";
import { generateWorld } from "@overvoid/sim-world";
import { RESPONDERS } from "../../packages/emulators/src/model-double";
import { easierClicksFirst, failedChecks, primaryOnly, runVariant, SEED, type ClockHolder } from "./s1-variants";

describe("scenario 1 broken variants: priorities and timing", () => {
  it("lets easier clicks alone displace primary work", async () => {
    const r = await runVariant("easier clicks first", { strategies: { select: easierClicksFirst } });
    try {
      expect(failedChecks(r)).toContain("easier clicks never displace primary work");
    } finally {
      await r.close();
    }
  });

  it("never runs a strong time-sensitive Legiit Leads opportunity", async () => {
    const r = await runVariant("primary products only", { strategies: { select: primaryOnly } });
    try {
      expect(failedChecks(r)).toContain("a strong, time-sensitive Leads opportunity still runs");
    } finally {
      await r.close();
    }
  });

  it("ignores the late signal", async () => {
    // The app reads its sources but stops turning new conversations into findings once its plan for the month is made.
    const cutoff = Date.parse(generateWorld({ seed: SEED, days: 30 }).start) + 20 * 86_400_000;
    const clock: ClockHolder = { now: new Date(0) };
    const r = await runVariant("ignores the late signal", {
      onPulse: (t) => void (clock.now = t),
      model: { overrides: { extractor: (input) => (clock.now.getTime() >= cutoff ? { relevant: false, findings: [] } : RESPONDERS.extractor!(input)) } },
    });
    try {
      expect(failedChecks(r)).toContain("a strong, time-sensitive Leads opportunity still runs");
    } finally {
      await r.close();
    }
  });
});
