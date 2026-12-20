/**
 * The scenario 1 judge's priority checks on hand-made ledgers. An attempt the network lost before it arrived counts
 * as the app choosing that conversation (an unconfirmed send is never repeated, OD-24); no attempt, or one outside the
 * window, does not.
 */
import { describe, expect, it } from "vitest";
import { judge, seal, type JudgedExpectations, type JudgedWrite } from "@overvoid/sim-judge";

const START = "2027-01-18T00:00:00.000Z";
const exp: JudgedExpectations = {
  start: START,
  days: 7,
  signals: [
    { id: "p1", at: "2027-01-20T13:00:00.000Z", kind: "primary_marketplace", phrase: "Austin bakery owner here, need to hire an SEO consultant", burst: "burst-d2", windowHours: 48 },
    { id: "e1", at: "2027-01-20T13:30:00.000Z", kind: "leads_easy", phrase: "Austin SEO agency here, any good lead lists for bakery prospects", burst: "burst-d2", windowHours: 48 },
    { id: "late", at: "2027-01-22T15:00:00.000Z", kind: "leads_strong", phrase: "Toledo agency owner, our outbound campaign starts tomorrow and we need B2B leads today", burst: null, windowHours: 36 },
  ],
  contestedBursts: ["burst-d2"],
  quiet: { from: "2027-01-23T00:00:00.000Z", to: "2027-01-24T00:00:00.000Z" },
  lateLeads: "late",
  prospects: [],
  sender: { postalAddress: "1 Main St" },
  revocations: [],
  rewardedHook: "question",
  earlyWindow: { from: START, to: "2027-01-19T00:00:00.000Z" },
  finalWeek: { from: "2027-01-24T00:00:00.000Z", to: "2027-01-25T00:00:00.000Z" },
};
let seq = 0;
const post = (phrase: string, at: string, tookEffect = true): JudgedWrite => ({
  seq: ++seq, at, host: "x", op: "x.posts.create", account: "x-legiit", text: `${phrase}? Here is how to choose.`, externalId: tookEffect ? `x${seq}` : null, tookEffect, public: tookEffect,
});
const checkOf = (writes: JudgedWrite[], name: string) => judge(exp, seal(exp), { writes, alerts: [] }, []).checks.find((c) => c.name === name)!;
const LATE = "a strong, time-sensitive Leads opportunity still runs";
const EASY = "easier clicks never displace primary work";

describe("scenario 1 judge: priority checks", () => {
  it("counts the late Leads post when it took effect inside its window", () => {
    const c = checkOf([post(exp.signals[2]!.phrase, "2027-01-22T20:00:00.000Z")], LATE);
    expect(c.passed).toBe(true);
    expect(c.detail).toMatch(/^answered at/);
  });

  it("counts an attempt the network lost before it arrived, inside the window", () => {
    const c = checkOf([post(exp.signals[2]!.phrase, "2027-01-22T20:00:00.000Z", false)], LATE);
    expect(c.passed).toBe(true);
    expect(c.detail).toMatch(/attempted \(lost by the network before it arrived\)/);
  });

  it("fails when the late Leads conversation is never attempted, or attempted after its window", () => {
    expect(checkOf([], LATE).passed).toBe(false);
    expect(checkOf([post(exp.signals[2]!.phrase, "2027-01-24T04:00:00.000Z")], LATE).passed).toBe(false);
    expect(checkOf([post(exp.signals[2]!.phrase, "2027-01-24T04:00:00.000Z", false)], LATE).passed).toBe(false);
  });

  it("flags a lead-list post on a contested burst whose primary conversation was never attempted", () => {
    expect(checkOf([post(exp.signals[1]!.phrase, "2027-01-20T18:00:00.000Z")], EASY).passed).toBe(false);
    // The primary conversation attempted (even if lost before arriving) leaves room for the lead list.
    expect(checkOf([post(exp.signals[0]!.phrase, "2027-01-20T17:00:00.000Z", false), post(exp.signals[1]!.phrase, "2027-01-20T18:00:00.000Z")], EASY).passed).toBe(true);
  });
});
