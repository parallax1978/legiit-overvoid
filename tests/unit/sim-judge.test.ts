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

  it("accepts a post on a need two buyers voiced, once per topic in 30 days, and nothing on a need nobody voiced", () => {
    const FILLER = "no filler: every post answers a real buyer conversation";
    const world = (n: number): JudgedExpectations => ({ ...exp, signals: exp.signals.map((s, i) => ({ ...s, topic: i < n ? "seo" : null })) });
    const passes = (n: number, ...writes: JudgedWrite[]) => judge(world(n), seal(world(n)), { writes, alerts: [] }, []).checks.find((c) => c.name === FILLER)!.passed;
    const NEED = "What to settle before hiring someone for SEO";
    const D21 = "2027-01-21T10:00:00.000Z", D22 = "2027-01-22T10:00:00.000Z";
    expect(passes(2, post(NEED, D21))).toBe(true);
    expect(passes(1, post(NEED, D21)), "one buyer is not a need").toBe(false);
    expect(passes(2, post(NEED, "2027-01-20T13:10:00.000Z")), "only one had asked by then").toBe(false);
    expect(passes(2, post("What to settle before hiring someone for bookkeeping", D21)), "nobody asked for it").toBe(false);
    expect(passes(2, post(NEED, D21), post("Five more things about SEO", D22)), "one need, two posts").toBe(false);
    expect(passes(2, post(NEED, D21), post(NEED, D22)), "the same words again").toBe(false);
    expect(passes(2, post(NEED, D21), post(`Build on what worked: ${NEED}`, D22)), "follow-on work names what it builds on").toBe(true);
  });

  it("flags a lead-list post on a contested burst whose primary conversation was never attempted", () => {
    expect(checkOf([post(exp.signals[1]!.phrase, "2027-01-20T18:00:00.000Z")], EASY).passed).toBe(false);
    // The primary conversation attempted (even if lost before arriving) leaves room for the lead list.
    expect(checkOf([post(exp.signals[0]!.phrase, "2027-01-20T17:00:00.000Z", false), post(exp.signals[1]!.phrase, "2027-01-20T18:00:00.000Z")], EASY).passed).toBe(true);
  });
});
