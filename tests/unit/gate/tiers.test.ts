import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { GATE_CASES } from "../../../src/gate/cases";
import { EXPECTATIONS } from "../../../src/gate/expectations";
import { GATE_REVISION } from "../../../src/gate/revision";
import { computeGateRevision } from "../../../src/gate/revision-check";
import { caseTier, casesNeeded, lowerTier, routineFirst, tierEarned, tiersUpTo } from "../../../src/gate/tiers";
import { GATE_ORDER, casesForPhase } from "../../../src/gate/runner";
import { assessTask, minimumTier } from "../../../src/roles/difficulty";

describe("the gate's case tiers", () => {
  it("records a case revision that matches the cases (update src/gate/revision.ts with the printed value)", () => {
    for (const cap of GATE_ORDER) {
      const want = computeGateRevision(cap);
      expect(GATE_REVISION[cap], `GATE_REVISION.${cap} should be "${want}"`).toBe(want);
    }
  });

  it("gives every capability routine and demanding cases in both the development and the held-out set", () => {
    for (const cap of GATE_ORDER) {
      for (const set of ["dev", "gate"] as const) {
        const cases = GATE_CASES.filter((c) => c.capability === cap && c.set === set);
        expect(cases.some((c) => caseTier(c) === "routine"), `${cap} ${set} has a routine case`).toBe(true);
        expect(cases.some((c) => caseTier(c) === "demanding"), `${cap} ${set} has a demanding case`).toBe(true);
      }
    }
  });

  it("has fixed criteria for every case, kept out of the cases themselves", () => {
    for (const gc of GATE_CASES) expect(EXPECTATIONS[gc.id], gc.id).toBeTypeOf("function");
    expect(Object.keys(EXPECTATIONS).sort()).toEqual(GATE_CASES.map((c) => c.id).sort());
  });

  it("orders routine cases first, and a routine run scores only routine cases", () => {
    for (const cap of GATE_ORDER) {
      const tiers = casesForPhase(cap, "gate").map(caseTier);
      expect(tiers.indexOf("demanding")).toBeGreaterThan(tiers.lastIndexOf("routine"));
      expect(casesForPhase(cap, "gate", "routine").every((c) => caseTier(c) === "routine")).toBe(true);
      // A development run always scores every case: its defects drive repair.
      expect(casesForPhase(cap, "dev", "routine").length).toBe(GATE_CASES.filter((c) => c.capability === cap && c.set === "dev").length);
    }
    const mixed = GATE_CASES.filter((c) => c.capability === "write");
    expect(routineFirst(mixed).length).toBe(mixed.length);
    expect(casesNeeded(mixed, "demanding").length).toBe(mixed.length);
  });

  it("earns a tier only on every repeat of every case it needs, and never on no evidence", () => {
    const cases = GATE_CASES.filter((c) => c.capability === "analyse" && c.set === "gate");
    const routine = cases.filter((c) => caseTier(c) === "routine");
    const demanding = cases.filter((c) => caseTier(c) === "demanding");
    const all = (ids: string[], passed: boolean, repeats = 2) => ids.flatMap((caseId) => Array.from({ length: repeats }, (_, k) => ({ caseId, repeat: k + 1, passed })));
    expect(tierEarned(cases, all(cases.map((c) => c.id), true), 2)).toBe("demanding");
    expect(tierEarned(cases, [...all(routine.map((c) => c.id), true), ...all(demanding.map((c) => c.id), false)], 2)).toBe("routine");
    // One failed repeat of a routine case: nothing is earned, however the demanding cases did.
    expect(tierEarned(cases, [...all(routine.map((c) => c.id), true, 1), { caseId: routine[0]!.id, repeat: 2, passed: false }, ...all(demanding.map((c) => c.id), true)], 2)).toBeNull();
    // A routine run's cases: demanding cannot be earned on them.
    expect(tierEarned(routine, all(routine.map((c) => c.id), true), 2)).toBe("routine");
    expect(tierEarned([], [], 2)).toBeNull();
    expect(lowerTier("demanding", "routine")).toBe("routine");
    expect(lowerTier("demanding", null)).toBeNull();
    expect(tiersUpTo("demanding")).toEqual(["routine", "demanding"]);
    expect(tiersUpTo("routine")).toEqual(["routine"]);
  });

  it("never lets a recruitment line count as routine work for the classifier, the reviewer or extraction (sets 1 to 3)", () => {
    const sets = JSON.parse(readFileSync(new URL("../../../evals/recruitment/sets-1-3.json", import.meta.url), "utf8")) as Record<string, { recruitment: string[]; buyer: string[] }>;
    expect(minimumTier("seller_rule_classifier")).toBe("demanding");
    for (const [name, s] of Object.entries(sets)) {
      for (const line of [...s.recruitment, ...s.buyer]) {
        // The seller-rule check itself is always demanding, buyer lines included.
        expect(assessTask("seller_rule_classifier", { creative: { __untrusted: true, text: line, source: "own_draft" }, ctaText: null, destinationTitle: null }).tier, `${name}: ${line}`).toBe("demanding");
      }
      for (const line of s.recruitment) {
        expect(assessTask("reviewer", { asset: { channel: "x", form: "post", title: null, text: line }, brief: { angle: "a", audience: "b", cta: "c" }, facts: [], rules: [] }).tier, `${name} reviewer: ${line}`).toBe("demanding");
        expect(assessTask("extractor", { source: { kind: "x_search", url: "https://example.com/p" }, item: { __untrusted: true, text: line, source: "x_search" } }).tier, `${name} extractor: ${line}`).toBe("demanding");
      }
    }
  });
});
