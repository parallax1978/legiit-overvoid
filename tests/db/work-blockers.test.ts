// A whole kind of work that waits because the model test stopped for credit: one blocker for every kind of work that
// waits for the same credit, told in the seven parts from the problems the model check recorded, read through the
// dashboard's own database role. Nothing is bought and nothing is written by reading it.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { freshDb, type TestDb } from "../support/db";
import { bootstrap } from "../../src/db/bootstrap";
import { TEST_HOST } from "../support/harness";
import { resolveSession, webTx, type WebSession } from "../../src/web/session";
import { openException, resolveException } from "../../src/engine/exceptions";
import { CREDIT_STOP_LIVE, creditStopHeld } from "../../src/gate/credit-words";
import { CREDIT_KEY, workBlockers } from "../../src/web/dashboard/work-blockers";

const NOW = new Date("2027-01-04T12:00:00Z");
let t: TestDb;
let owner: WebSession;
const read = () => webTx(t.db, owner, (c) => workBlockers(c));
// The sentence the model check records (src/gate/runner.ts, needsCredit), with its figures.
const stop = (work: string, tail: string) =>
  `Testing anthropic/claude-fable-5.2, openai/gpt-6.2-sol for ${work} is waiting for AI credit. $1.20 is left with the model provider, and $0.40 of it is kept for the work already running. So far 21 of about 102 answers are in, for $3.10. Finishing it is estimated at about $11.90 more, from what its answers have cost so far. ${tail}`;
const record = (capability: string, summary: string) =>
  t.db.tx("ov_app", (c) =>
    openException(c, { kind: "model_gate_needs_credit", scope: `capability:${capability}`, summary, tried: ["anthropic/claude-fable-5.2, dev run: stopped before the next question"], ifNoAnswer: "The qualification resumes by itself, where it stopped, at the next check after credit is added.", smallestFix: "Add AI Gateway credits in the Vercel dashboard (AI Gateway, Credits)." }),
  );

beforeAll(async () => {
  t = await freshDb();
  const c = await t.su.connect();
  try {
    await bootstrap(c, { env: "test", projectRef: t.name, host: TEST_HOST, now: NOW });
  } finally {
    c.release();
  }
  await t.su.query(`insert into ov.users (email, display_name, is_owner) values ('owner@example.test', 'Owner', true)`);
  await t.su.query(`insert into ov.user_roles (user_id, role) select id, 'owner' from ov.users where email = 'owner@example.test'`);
  owner = (await resolveSession(t.db, { authUserId: "owner", email: "owner@example.test", aal: "aal1" }))!;
});
afterAll(async () => t?.drop());

describe("a model test that stopped for credit", () => {
  it("is nothing while no test waits for credit", async () => {
    expect(await read()).toEqual([]);
  });

  it("one kind of work with no tested model: one blocker that needs the owner, in seven parts, with the recorded figures", async () => {
    await record("write", stop("writing", creditStopHeld("writing")));
    const [g, ...more] = await read();
    expect(more).toEqual([]);
    expect(g).toMatchObject({ key: CREDIT_KEY, title: "AI credit ran short: writing waits for it", what: "writing", count: 1, pieces: [], who: { resolver: "owner" }, action: { href: "/spending#by-model" } });
    for (const part of [g!.wants, g!.missing, g!.why, g!.who.text, g!.unlocks, g!.meanwhile, ...g!.how]) expect(part.length).toBeGreaterThan(40);
    expect(g!.missing).toContain("$1.20 is left with the model provider, and $0.40 of it is kept for the work already running.");
    expect(g!.missing).toContain("Finishing it is estimated at about $11.90 more");
    expect(g!.why).toBe("Until a model has passed, no new piece can be written, the campaign pieces included.");
    expect(g!.who.text).toMatch(/Only you add credit or change billing at a provider\. Overvoid never buys anything/);
    expect(g!.how.join(" ")).toMatch(/Vercel dashboard .* AI Gateway, then Credits/);
    expect(g!.how.join(" ")).toMatch(/No answer that was already paid for is asked again/);
    expect(g!.unlocks).toMatch(/Nothing is published by this/);
  });

  it("every kind of work that waits for the same credit is the same blocker; one whose first choice passed is said to be working", async () => {
    await record("editorial", stop("editorial judgement", creditStopHeld("editorial judgement")));
    await record("strategy", stop("strategy and campaigns", CREDIT_STOP_LIVE));
    const all = await read();
    expect(all.length).toBe(1);
    const g = all[0]!;
    expect(g.title).toBe("AI credit ran short: writing and editorial judgement wait for it");
    expect(g.count).toBe(2);
    expect(g.wants).toMatch(/^Test the models you chose for strategy and campaigns, writing and editorial judgement on Legiit's own cases/);
    expect(g.why).toBe(
      "Until a model has passed, no new piece can be written, the campaign pieces included and no written piece can get its editorial judgement, so none becomes ready. For strategy and campaigns the first choice has already passed and does the work. What waits there is the test of the fallback models: without a tested fallback, that work stops if the first choice becomes unavailable.",
    );
  });

  it("only the fallback tests wait: said as that, and gone once the tests resume", async () => {
    await t.db.tx("ov_app", async (c) => {
      await resolveException(c, "model_gate_needs_credit", "capability:write", NOW);
      await resolveException(c, "model_gate_needs_credit", "capability:editorial", NOW);
    });
    const [g] = await read();
    expect(g).toMatchObject({ title: "AI credit ran short before the fallback models for strategy and campaigns were tested", what: "the test of the fallback models", count: 1 });
    expect(g!.unlocks).toBe("A tested fallback for strategy and campaigns, so the work keeps going if the first choice becomes unavailable.");
    await t.db.tx("ov_app", (c) => resolveException(c, "model_gate_needs_credit", "capability:strategy", NOW));
    expect(await read()).toEqual([]);
  });
});
