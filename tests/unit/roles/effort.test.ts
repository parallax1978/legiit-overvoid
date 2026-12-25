/**
 * How much reasoning a task is asked for (D-071): decided in code from the task, only for the roles where quality comes
 * before cost, and never the SDK's unbounded level.
 */
import { describe, expect, it } from "vitest";
import { BROAD_EVIDENCE, effortFor } from "../../../src/roles/effort";
import { ROLE_SPECS, type RoleSpec } from "../../../src/roles/specs";

const evidence = (n: number) => Array.from({ length: n }, (_, i) => ({ quote: `q${i}` }));

describe("reasoning effort (D-071)", () => {
  it("sends no level for reading, sorting, checking and formatting", () => {
    for (const id of ["extractor", "seller_rule_classifier", "reply_classifier", "reviewer", "analyst", "designer", "localiser"] as const) {
      expect((ROLE_SPECS[id] as RoleSpec).prefer, id).not.toBe("quality");
      expect(effortFor(ROLE_SPECS[id], { evidence: evidence(40), previous: null }, "demanding"), id).toBeUndefined();
    }
  });

  it("asks one piece of work for medium whatever its tier", () => {
    for (const id of ["strategist", "responder", "editor"] as const) {
      expect(effortFor(ROLE_SPECS[id], {}, "routine"), id).toBe("medium");
      expect(effortFor(ROLE_SPECS[id], { evidence: evidence(40) }, "demanding"), id).toBe("medium");
    }
    expect(effortFor(ROLE_SPECS.copywriter, { brief: { form: "post" } }, "routine")).toBe("medium");
    expect(effortFor(ROLE_SPECS.copywriter, { brief: { form: "article", creative: { sell: "direct" } } }, "demanding")).toBe("medium");
    expect(effortFor(ROLE_SPECS.copywriter, { brief: { form: "sales_letter", creative: { sell: "soft" } } }, "demanding")).toBe("medium");
    expect(effortFor(ROLE_SPECS.copywriter, { brief: { form: "sales_letter", creative: null } }, "demanding")).toBe("medium");
  });

  it("asks for high where other work follows from the answer or the copy has to close a direct offer", () => {
    for (const form of ["landing_page", "sales_letter", "comparison_page", "email_sequence"]) {
      expect(effortFor(ROLE_SPECS.copywriter, { brief: { form, creative: { sell: "direct" } } }, "routine"), form).toBe("high");
    }
    expect(effortFor(ROLE_SPECS.cmo, { previous: null, evidence: evidence(BROAD_EVIDENCE - 1) }, "demanding")).toBe("high");
    expect(effortFor(ROLE_SPECS.planner, { evidence: evidence(3) }, "routine")).toBe("high");
  });

  it("keeps the level above for a strategy or a campaign with a broad evidence base, and never uses the unbounded one", () => {
    expect(effortFor(ROLE_SPECS.cmo, { previous: { version: 3 }, evidence: evidence(BROAD_EVIDENCE) }, "routine")).toBe("xhigh");
    expect(effortFor(ROLE_SPECS.planner, { evidence: evidence(BROAD_EVIDENCE + 20) }, "demanding")).toBe("xhigh");
    const all = new Set<string | undefined>();
    for (const spec of Object.values(ROLE_SPECS)) {
      for (const n of [0, BROAD_EVIDENCE, 500]) {
        for (const form of ["post", "sales_letter"]) all.add(effortFor(spec, { evidence: evidence(n), previous: null, brief: { form, creative: { sell: "direct" } } }, "demanding"));
      }
    }
    expect([...all].map(String).sort()).toEqual(["high", "medium", "undefined", "xhigh"]);
  });
});
