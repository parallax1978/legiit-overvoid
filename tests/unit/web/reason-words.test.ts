// Why an opportunity has not moved, as a person reads it. The sentence selection records for work nothing can carry
// ("no granted channel or verified destination") never reaches a screen as it is: it is said in words that mean
// something, and so are the states selection holds work in on purpose.
import { describe, expect, it } from "vitest";
import { reasonFor } from "../../../src/app/_lib/words";

const RECORDED = [
  "not ready: no granted channel or verified destination",
  "no granted channel for this work",
  "not ready: waiting for a healthy destination for legiit_leads, command_center",
  "not ready: waiting for a read of the live page and its revision",
  "kept as evidence: one person's request on reddit.com, which Overvoid cannot answer there; a broadcast post about one person's thread is not made, and the strategy reads the request with the rest of the evidence",
  "written as a private draft: its campaign is a proposal until a person approves it",
  "not ready: no verified page to send readers to, or a form Overvoid does not write itself",
  "its campaign was declined",
  "its campaign was closed",
];

describe("reasonFor", () => {
  it("never shows the recorded phrase, and says what it means", () => {
    for (const r of RECORDED) {
      const said = reasonFor(r, "scored")!;
      expect(said).not.toMatch(/granted channel|verified destination|healthy destination|not ready:|revision/);
      expect(said.length).toBeGreaterThan(30);
      expect(said).toMatch(/\.$/);
    }
    expect(reasonFor(RECORDED[0]!, "scored")).toMatch(/^No account has been given permission to publish or send this kind of piece yet, or the Legiit page it would link to has not passed its check\./);
    expect(reasonFor(RECORDED[2]!, "scored")).toBe("It waits for a Legiit page for Legiit Leads, Command Center that passes Overvoid's check as a visitor sees it. Overvoid checks again by itself.");
    expect(reasonFor(RECORDED[3]!, "scored")).toMatch(/Legiit's developers have to build it: see Needs attention\.$/);
    expect(reasonFor(RECORDED[4]!, "scored")).toMatch(/^Kept as evidence\. It is one person's request on reddit\.com, where Overvoid cannot answer/);
    expect(reasonFor(RECORDED[5]!, "scored")).toBe("Written as a private draft. Its campaign is a proposal until a person approves it.");
  });

  it("keeps the other reasons as they read before", () => {
    expect(reasonFor(null, "detected")).toBe("It has just been found and is waiting to be scored.");
    expect(reasonFor(null, "scored")).toBeNull();
    expect(reasonFor("runs later: a time-sensitive opportunity went first", "scored")).toBe("It runs later, because something more urgent went first.");
    expect(reasonFor("merged: the page's reasons are kept in one proposal", "retired")).toBe("It was combined with another proposal for the same page.");
  });
});
