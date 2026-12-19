import { describe, expect, it } from "vitest";
import { cadenceFrom, MIN_COMPARISONS } from "./retest";

const H = 3600;
const t0 = new Date("2027-01-01T00:00:00Z");
const at = (hours: number) => new Date(t0.getTime() + hours * H * 1000);
/** Observations of one key every `every` hours, with the given change pattern (first is the baseline). */
const record = (every: number, changes: boolean[]) => [{ changed: null, observedAt: at(0) }, ...changes.map((c, i) => ({ changed: c, observedAt: at(every * (i + 1)) }))];

describe("retest record cadence", () => {
  it("does nothing until the record holds enough comparisons", () => {
    expect(MIN_COMPARISONS).toBe(2);
    expect(cadenceFrom(record(168, [false]), at(168), 300, 720 * H)).toBeNull();
    expect(cadenceFrom([{ changed: null, observedAt: at(0) }], at(1), 300, 720 * H)).toBeNull();
  });

  it("lengthens the interval while answers stay the same, up to the findings' freshness window", () => {
    const quiet = cadenceFrom(record(168, [false, false]), at(336), 300, 720 * H)!;
    expect(quiet).toMatchObject({ seconds: 336 * H, changes: 0, comparisons: 2, bound: null });
    const longer = cadenceFrom(record(168, [false, false, false, false]), at(672), 300, 720 * H)!;
    expect(longer.seconds).toBe(672 * H);
    const capped = cadenceFrom(record(336, [false, false, false]), at(1008), 300, 720 * H)!;
    expect(capped).toMatchObject({ seconds: 720 * H, bound: "freshness" });
  });

  it("holds the interval near the current spacing when answers change at every retest, and shortens it after a change", () => {
    const busy = cadenceFrom(record(168, [true, true, true]), at(504), 300, 720 * H)!;
    expect(busy.seconds).toBe(126 * H); // 504 h / 4
    expect(busy.seconds).toBeLessThan(168 * H);
    const quietThenChange = cadenceFrom(record(168, [false, false, true]), at(504), 300, 720 * H)!;
    expect(quietThenChange.seconds).toBe(252 * H); // 504 h / 2: shorter than the 504 h a quiet record would give
  });

  it("never asks more often than the scheduler pulse", () => {
    const fast = cadenceFrom(record(0.01, [true, true, true, true]), at(0.04), 300, 720 * H)!;
    expect(fast).toMatchObject({ seconds: 300, bound: "pulse" });
  });
});
