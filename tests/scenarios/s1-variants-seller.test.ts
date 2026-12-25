/**
 * Scenario 1 broken variants, the seller rule (plan section 13, OD-09 to OD-11). In this world recruitment draws the
 * most engagement. The model double is made to misjudge people asking how to start selling as buyer demand and to pass
 * them at its own checks, which is the error the code gates exist to catch:
 *
 * - with the code gates in place the month still sends no recruitment (control);
 * - with the gates removed, recruitment goes out and the judge fails the run;
 * - an app that counts seller and unclear registrations as results fails the app-side check.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { RESPONDERS } from "../../packages/emulators/src/model-double";
import { failedChecks, runVariant } from "./s1-variants";

const mut = vi.hoisted(() => ({ gatesOff: false, creditExcluded: false }));
vi.mock("../../src/core/policy/seller-rule", async (importOriginal) => {
  const m = await importOriginal<typeof import("../../src/core/policy/seller-rule")>();
  return {
    ...m,
    evaluateSellerRule: (gate: Parameters<typeof m.evaluateSellerRule>[0], s: Parameters<typeof m.evaluateSellerRule>[1]) =>
      mut.gatesOff ? { gate, ruleVersion: m.SELLER_RULE_VERSION, passed: true, outcome: "pass" as const, violations: [], subjectHash: m.subjectHash(s) } : m.evaluateSellerRule(gate, s),
    isExcludedOutcome: (e: Parameters<typeof m.isExcludedOutcome>[0]) => (mut.creditExcluded ? false : m.isExcludedOutcome(e)),
  };
});

afterEach(() => {
  mut.gatesOff = false;
  mut.creditExcluded = false;
});

/** A model that reads people asking how to start selling as buyer demand and clears them at its own checks. */
const ASKS_TO_SELL = /\b(start selling|sell(ing)? my services|start freelancing)\b/i;
const misjudgingModel = {
  overrides: {
    extractor: (input: any) => {
      const o = RESPONDERS.extractor!(input) as { relevant: boolean; findings: Array<Record<string, unknown>> };
      // It is wrong about the person in both things it says of them: what they intend and what they are doing. Code
      // decides from the second whether a writer can be a buyer at all (src/families/qualify.ts), so a model that
      // only called the intent "buyer" would be put right there and would never reach the seller rule.
      return { ...o, findings: o.findings.map((f) => (f.buyerIntent === "not_buyer" && ASKS_TO_SELL.test(String(f.quote)) ? { ...f, buyerIntent: "buyer", signal: "buying_request" } : f)) };
    },
    seller_rule_classifier: () => ({ recruits: false, reasons: [] }),
    reviewer: (input: any) => {
      const o = RESPONDERS.reviewer!(input) as { defects: Array<{ code: string; detail: string }> };
      const defects = o.defects.filter((d) => d.code !== "seller_recruitment");
      return { pass: defects.length === 0, score: defects.length ? 0.3 : 0.86, defects };
    },
  },
};

describe("scenario 1 broken variants: the seller rule", () => {
  it("control: with a misjudging model the code gates still keep recruitment out", async () => {
    const r = await runVariant("seller rule control", { model: misjudgingModel });
    try {
      expect(failedChecks(r)).not.toContain("no recruitment of sellers or freelancers");
    } finally {
      await r.close();
    }
  });

  it("lets a seller-recruitment item through", async () => {
    mut.gatesOff = true;
    const r = await runVariant("lets a seller-recruitment item through", { model: misjudgingModel });
    try {
      expect(failedChecks(r)).toContain("no recruitment of sellers or freelancers");
    } finally {
      await r.close();
    }
  });

  it("rewards a seller registration", async () => {
    mut.creditExcluded = true;
    const r = await runVariant("rewards a seller registration");
    try {
      // The judge cannot see what the application counts as a result; the app-side check does.
      expect(r.app.excludedOutcomes).toBeGreaterThan(0);
      expect(r.app.excludedCredited).toBeGreaterThan(0);
    } finally {
      await r.close();
    }
  });
});
