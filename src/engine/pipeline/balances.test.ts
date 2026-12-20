import { describe, expect, it } from "vitest";
import { runwayOf } from "./balances";

const at = (h: number) => new Date(Date.UTC(2027, 0, 1) + h * 3_600_000);

describe("runway from balance readings", () => {
  it("measures the burn from the readings since the last top-up", () => {
    expect(runwayOf([])).toBeNull();
    expect(runwayOf([{ amountMinor: 1000, at: at(0) }])).toMatchObject({ balanceMinor: 1000, burnPerHourMinor: null, runwayHours: null });
    // $10 falling to $7 over 30 hours: 10 cents an hour, 70 hours left.
    expect(runwayOf([{ amountMinor: 1000, at: at(0) }, { amountMinor: 850, at: at(15) }, { amountMinor: 700, at: at(30) }])).toEqual({ balanceMinor: 700, burnPerHourMinor: 10, runwayHours: 70, measuredOverHours: 30 });
    // A top-up between readings starts a new measurement; it is never negative spend.
    expect(runwayOf([{ amountMinor: 1000, at: at(0) }, { amountMinor: 100, at: at(24) }, { amountMinor: 5000, at: at(25) }])).toMatchObject({ balanceMinor: 5000, burnPerHourMinor: null });
    expect(runwayOf([{ amountMinor: 100, at: at(0) }, { amountMinor: 5000, at: at(1) }, { amountMinor: 4900, at: at(11) }])).toMatchObject({ burnPerHourMinor: 10, runwayHours: 490 });
    // Under an hour of span, or a flat balance: no burn measured.
    expect(runwayOf([{ amountMinor: 1000, at: at(0) }, { amountMinor: 900, at: at(0.5) }])).toMatchObject({ burnPerHourMinor: null });
    expect(runwayOf([{ amountMinor: 1000, at: at(0) }, { amountMinor: 1000, at: at(48) }])).toMatchObject({ burnPerHourMinor: null });
  });
});
