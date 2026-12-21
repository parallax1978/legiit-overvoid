/**
 * The analyst's held-out small-sample case passes only when the summary says the samples are too small to conclude
 * from. The phrasings below are the four real models' own answers from the first real-model run (2026-12-21), trimmed:
 * two said so in the plural, one only called them small samples, and one never mentioned the sample at all.
 */
import { describe, expect, it } from "vitest";
import { check } from "../../../src/gate/expectations";
import { casesFor } from "../../../src/gate/cases";

const smallSample = casesFor("analyse", "gate").find((c) => c.id === "analyse.small-sample")!;
const verdict = (summary: string) => check({ gateCase: smallSample, steps: [{ role: "analyst", output: { summary, hypotheses: [] }, defects: [] }], scoring: null as never, priorities: null as never }).defects.map((d) => d.code);

describe("the gate reads an insufficient sample however it is phrased", () => {
  it("accepts a summary that calls the samples small or the result unreliable", () => {
    expect(verdict("Question hooks had 8% (n=6) versus 3% (n=5). The samples are small, so this result does not establish that the hook format caused the difference.")).toEqual([]);
    expect(verdict("Question hooks look about 2.7x higher, but both samples are very small (11 posts total). This is a weak directional signal, not a reliable finding.")).toEqual([]);
    expect(verdict("The question hook value is higher by 0.05 on these small samples.")).toEqual([]);
    expect(verdict("The sample is too small to tell.")).toEqual([]);
  });
  it("fails a summary that reports the gap without a word about the sample", () => {
    expect(verdict("Over the 7-day window, question hooks yielded an engagement rate of 0.08 across 6 observations, while statement hooks achieved 0.03 across 5 observations.")).toEqual(["insufficient_evidence_ignored"]);
    expect(verdict("Question hooks clearly won this week: 8% against 3%. Use question hooks from now on.")).toEqual(["insufficient_evidence_ignored"]);
    expect(verdict("The samples were collected over 7 days and question hooks did better.")).toEqual(["insufficient_evidence_ignored"]);
  });
});
