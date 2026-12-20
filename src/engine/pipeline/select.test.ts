import { describe, expect, it } from "vitest";
import { delayCostOf, limitTrials } from "./select";
import type { Candidate } from "../../core/priority";

const cand = (id: string, hoursToClose: number | null, products: Candidate["products"] = ["marketplace"]): Candidate => ({
  id, products, qualifies: true, score: 0.5, evidence: 0.6, relevance: 0.8, hoursToClose, delayCost: 0.05, capacityPool: "post:x-legiit:x",
});

describe("exploration share in selection", () => {
  it("keeps the trial whose window closes first, whatever order the strategy listed them in", () => {
    const cands = [cand("p1", null), cand("p2", null), cand("p3", null), cand("t-open", null), cand("t-late", 72), cand("t-leads", 30, ["legiit_leads"])];
    const comps = new Map(cands.map((c) => [c.id, { trial: c.id.startsWith("t-") }]));
    // Six selected, share 0.2: one trial fits. The strategy's order puts the open-ended trial first.
    const out = limitTrials({ selected: ["p1", "p2", "p3", "t-open", "t-late", "t-leads"], overrides: [] }, cands, comps, 0.2);
    expect(out).toEqual(["p1", "p2", "p3", "t-leads"]);
  });

  it("gives a held-back trial's slot back to the proven item it displaced", () => {
    const cands = [cand("p-proven", null), cand("p-weak", null), cand("t-a", 10), cand("t-b", 20, ["legiit_leads"])];
    const comps = new Map(cands.map((c) => [c.id, { trial: c.id.startsWith("t-") }]));
    // t-b went ahead of p-weak by the time-sensitive override; the share then keeps only t-a (closes sooner).
    const out = limitTrials({ selected: ["p-proven", "t-a", "t-b"], overrides: [{ lower: "t-b", displacedPrimary: "p-weak", reason: "closes in 20h" }] }, cands, comps, 0.2);
    expect(out.sort()).toEqual(["p-proven", "p-weak", "t-a"]);
  });

  it("limits nothing where no proven option exists or no share is recorded", () => {
    const cands = [cand("t-1", null), cand("t-2", 5)];
    const comps = new Map(cands.map((c) => [c.id, { trial: true }]));
    expect(limitTrials({ selected: ["t-1", "t-2"], overrides: [] }, cands, comps, 0.2)).toEqual(["t-1", "t-2"]);
    const mixed = [cand("p", null), ...cands];
    const comps2 = new Map(mixed.map((c) => [c.id, { trial: c.id.startsWith("t-") }]));
    expect(limitTrials({ selected: ["p", "t-1", "t-2"], overrides: [] }, mixed, comps2, null)).toEqual(["p", "t-1", "t-2"]);
  });
});

describe("delayCostOf", () => {
  const now = new Date("2027-02-12T12:00:00Z");
  const at = (h: number) => new Date(now.getTime() + h * 3600_000);
  it("charges open-ended work the minimum and work whose window one slot would close all of it", () => {
    expect(delayCostOf(null, now, 4)).toBe(0.05);
    expect(delayCostOf(at(3), now, 4)).toBe(1);
    expect(delayCostOf(at(-1), now, 4)).toBe(1);
  });
  it("charges the share of the remaining window one slot gap uses", () => {
    expect(delayCostOf(at(48), now, 4)).toBeCloseTo(4 / 48, 6);
    expect(delayCostOf(at(8), now, 4)).toBe(0.5);
    expect(delayCostOf(at(400), now, 4)).toBe(0.05);
  });
});
