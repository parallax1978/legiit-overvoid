import { describe, expect, it } from "vitest";
import { statedDeadline } from "./stated-deadline";

// A Friday afternoon in UTC: in UTC-12 it is Friday 03:00, in UTC+9 it is Saturday 00:00, in UTC+14 Saturday 05:00.
const at = new Date("2027-02-12T15:00:00Z");

describe("stated deadlines", () => {
  it("reads 'today' as the end of the writer's day in the zone where it ends last, never earlier", () => {
    // In UTC+9 the writer's day has just begun (Saturday 00:00) and ends 24 hours later.
    expect(statedDeadline("today", at)!.toISOString()).toBe("2027-02-13T15:00:00.000Z");
    expect(statedDeadline("ASAP", at)!.toISOString()).toBe("2027-02-13T15:00:00.000Z");
    expect(statedDeadline("tonight", at)!.toISOString()).toBe("2027-02-13T15:00:00.000Z");
    // Never before the post itself plus the rest of a day anywhere: at least the latest UTC-12 reading.
    expect(statedDeadline("today", at)!.getTime()).toBeGreaterThanOrEqual(Date.parse("2027-02-13T12:00:00Z"));
  });

  it("reads 'tomorrow', the week and a weekday the same way", () => {
    expect(statedDeadline("tomorrow", at)!.toISOString()).toBe("2027-02-14T15:00:00.000Z");
    // Friday in UTC-12: the week ends Sunday the 14th, which ends there at 12:00 UTC on the 15th.
    expect(statedDeadline("this week", at)!.toISOString()).toBe("2027-02-15T12:00:00.000Z");
    expect(statedDeadline("by Monday", at)!.toISOString()).toBe("2027-02-16T12:00:00.000Z");
    // "By Friday" written where it is already Saturday means the next Friday: the latest reading.
    expect(statedDeadline("by Friday", at)!.toISOString()).toBe("2027-02-19T15:00:00.000Z");
  });

  it("infers nothing from words that state no time", () => {
    expect(statedDeadline("soon", at)).toBeNull();
    expect(statedDeadline("next quarter", at)).toBeNull();
    expect(statedDeadline("by someday", at)).toBeNull();
  });
});
