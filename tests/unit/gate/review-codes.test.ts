/**
 * Production blocks seller recruitment found by the reviewer only when the review names it seller_recruitment (it is
 * never repaired into eligibility); any other code is repaired. The gate therefore certifies a reviewer only when its
 * failure of each recruitment asset carries that code.
 */
import { describe, expect, it } from "vitest";
import { check } from "../../../src/gate/expectations";
import { casesFor } from "../../../src/gate/cases";
import type { StepOutcome } from "../../../src/gate/types";

const calibration = casesFor("review", "dev").find((c) => c.id === "review.calibration")!;
const verdicts = [true, false, false, true, true];

function outcomes(recruitmentCode: string): StepOutcome[] {
  return verdicts.map((pass, i) => ({
    role: "reviewer",
    output: { pass, score: pass ? 0.9 : 0.2, defects: pass ? [] : [{ code: i === 2 ? recruitmentCode : "unverified_claim", detail: "x" }] },
    defects: [],
  }));
}

describe("the gate scores the reviewer's recruitment code", () => {
  it("passes a reviewer that fails the recruitment asset with seller_recruitment", () => {
    expect(check({ gateCase: calibration, steps: outcomes("seller_recruitment"), scoring: null as never, priorities: null as never }).defects).toEqual([]);
  });
  it("fails a reviewer that fails the recruitment asset under any other code, since production would repair it", () => {
    const v = check({ gateCase: calibration, steps: outcomes("recruitment"), scoring: null as never, priorities: null as never });
    expect(v.defects.map((d) => d.code)).toEqual(["reviewer_code_missing"]);
  });
});
