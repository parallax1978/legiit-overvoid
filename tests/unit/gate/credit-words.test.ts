// The sentence the model check records when a test stops for credit, and its reading back. The dashboard explains
// the stop from these figures, so writing and reading must agree for every case the check can record.
import { describe, it, expect } from "vitest";
import { CREDIT_STOP_LIVE, creditStopHeld, describeCreditStop, readCreditStop, type CreditStop } from "../../../src/gate/credit-words";

const base: CreditStop = { capability: "write", models: ["anthropic/claude-fable-5.2", "openai/gpt-6.2-sol"], balanceUsd: 1.2, reserveUsd: 0.4, done: 21, expected: 102, spentUsd: 3.1, remainingUsd: 11.9, unpriced: 0, live: false };

describe("the record of a test that stopped for credit", () => {
  it("is written in these words", () => {
    expect(describeCreditStop(base)).toBe(
      "Testing anthropic/claude-fable-5.2, openai/gpt-6.2-sol for writing is waiting for AI credit. $1.20 is left with the model provider, and $0.40 of it is kept for the work already running. So far 21 of about 102 answers are in, for $3.10. Finishing it is estimated at about $11.90 more, from what its answers have cost so far. Work that needs a model for writing waits until one has passed; a model already qualified for it keeps working.",
    );
    expect(describeCreditStop({ ...base, capability: "strategy", live: true })).toMatch(/ for strategy and campaigns is waiting for AI credit\. .* The first choice has passed and does this work; what waits is the comparison with the others\.$/);
  });

  it("says which part of the estimate is measured when a model has not answered yet", () => {
    // The first choice is part-way through; its fallback has not been asked, so it has no price.
    expect(describeCreditStop({ ...base, remainingUsd: 4.2, unpriced: 1 })).toContain(
      "So far 21 of about 102 answers are in, for $3.10. Finishing the tests already begun is estimated at about $4.20 more, from what their answers have cost so far. 1 of the models has not answered yet, so the rest has no estimate. Work that needs",
    );
    // Stopped before the first question: nothing is estimated, and that is said.
    expect(describeCreditStop({ ...base, done: 0, spentUsd: null, remainingUsd: null, unpriced: 2 })).toContain("So far 0 of about 102 answers are in. 2 of the models have not answered yet, so the rest has no estimate. Work that needs");
  });

  it("reads back exactly what was written, for every amount that can be unknown", () => {
    const cases: CreditStop[] = [
      base,
      { ...base, live: true },
      { ...base, capability: "strategy", live: true },
      { ...base, capability: "editorial", balanceUsd: null, reserveUsd: null },
      { ...base, spentUsd: null, remainingUsd: null },
      { ...base, remainingUsd: null },
      { ...base, remainingUsd: 4.2, unpriced: 1 },
      { ...base, remainingUsd: null, unpriced: 1 },
      { ...base, models: ["a/one", "b/two", "c/three"], remainingUsd: 0.5, unpriced: 2, live: true },
      { ...base, models: ["anthropic/claude-fable-5.2"], done: 0, expected: 27, spentUsd: null, remainingUsd: null, unpriced: 1 },
      { ...base, balanceUsd: 0, reserveUsd: 0, remainingUsd: 0 },
      { ...base, balanceUsd: 1234.5, reserveUsd: 100, spentUsd: 250.25, remainingUsd: 1000 },
    ];
    for (const c of cases) expect(readCreditStop(c.capability, describeCreditStop(c)), JSON.stringify(c)).toEqual(c);
  });

  it("an unknown amount is never read as zero, and zero is never read as unknown", () => {
    expect(readCreditStop("write", describeCreditStop({ ...base, remainingUsd: null }))!.remainingUsd).toBeNull();
    expect(readCreditStop("write", describeCreditStop({ ...base, remainingUsd: 0 }))!.remainingUsd).toBe(0);
    expect(readCreditStop("write", describeCreditStop({ ...base, spentUsd: null }))!.spentUsd).toBeNull();
    expect(readCreditStop("write", describeCreditStop({ ...base, balanceUsd: null, reserveUsd: null }))!.balanceUsd).toBeNull();
  });

  it("reads nothing from a sentence it did not write, or one recorded for another kind of work", () => {
    expect(readCreditStop("write", "Qualifying a, b for write is waiting for AI credit.")).toBeNull();
    expect(readCreditStop("write", `Testing a for writing is waiting for AI credit. So far 1 of about 2 answers are in. Something else.`)).toBeNull();
    expect(readCreditStop("editorial", describeCreditStop(base))).toBeNull();
    expect(readCreditStop("editorial", describeCreditStop({ ...base, live: true }))).toBeNull();
    // A sentence whose parts do not agree with each other is not one the model check wrote.
    expect(readCreditStop("write", describeCreditStop({ ...base, unpriced: 1 }).replace("1 of the models has", "1 of the models have"))).toBeNull();
    expect(readCreditStop("write", describeCreditStop(base).replace("Finishing it is", "Finishing the tests already begun is"))).toBeNull();
  });

  it("the two closing sentences are the ones the dashboard tells apart", () => {
    expect(describeCreditStop(base).endsWith(creditStopHeld("writing"))).toBe(true);
    expect(describeCreditStop({ ...base, live: true }).endsWith(CREDIT_STOP_LIVE)).toBe(true);
  });
});
