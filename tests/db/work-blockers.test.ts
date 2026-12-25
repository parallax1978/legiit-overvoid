// A whole kind of work that waits because the model test stopped for credit: one blocker for every kind of work that
// waits for the same credit, told in the seven parts from the problems the model check recorded, read through the
// dashboard's own database role. Nothing is bought and nothing is written by reading it.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { freshDb, type TestDb } from "../support/db";
import { bootstrap } from "../../src/db/bootstrap";
import { TEST_HOST } from "../support/harness";
import { resolveSession, webTx, type WebSession } from "../../src/web/session";
import { openException, resolveException, resolveModelWaits } from "../../src/engine/exceptions";
import { describeCreditStop, type CreditStop } from "../../src/gate/credit-words";
import { issueCertificates } from "../../src/roles/harness";
import { MODEL_DOUBLE_ID } from "../../packages/emulators/src/model-double";
import { CREDIT_KEY, MODEL_WAIT_FIX, modelWaitOf, modelWaits, testingLine, workBlockers, type ModelWaits } from "../../src/web/dashboard/work-blockers";

const NOW = new Date("2027-01-04T12:00:00Z");
let t: TestDb;
let owner: WebSession;
const read = () => webTx(t.db, owner, (c) => workBlockers(c));
// What the model check records when a test stops (src/gate/runner.ts, needsCredit), with its figures.
const stop = (capability: string, live: boolean, o: Partial<CreditStop> = {}) =>
  describeCreditStop({ capability, models: ["anthropic/claude-fable-5.2", "openai/gpt-6.2-sol"], balanceUsd: 1.2, reserveUsd: 0.4, done: 21, expected: 102, spentUsd: 3.1, remainingUsd: 11.9, unpriced: 0, live, ...o });
const record = (capability: string, summary: string) =>
  t.db.tx("ov_app", (c) =>
    openException(c, { kind: "model_gate_needs_credit", scope: `capability:${capability}`, summary, tried: ["anthropic/claude-fable-5.2, dev run: stopped before the next question"], ifNoAnswer: "The qualification resumes by itself, where it stopped, at the next check after credit is added.", smallestFix: "Add AI Gateway credits in the Vercel dashboard (AI Gateway, Credits)." }),
  );
const resolve = (...capabilities: string[]) =>
  t.db.tx("ov_app", async (c) => {
    for (const k of capabilities) await resolveException(c, "model_gate_needs_credit", `capability:${k}`, NOW);
  });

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
    await record("write", stop("write", false));
    const [g, ...more] = await read();
    expect(more).toEqual([]);
    expect(g).toMatchObject({ key: CREDIT_KEY, title: "AI credit ran short: writing waits for it", what: "writing", count: 1, pieces: [], who: { resolver: "owner" }, action: { href: "/spending#by-model" } });
    for (const part of [g!.wants, g!.missing, g!.why, g!.who.text, g!.unlocks, g!.meanwhile, ...g!.how]) expect(part.length).toBeGreaterThan(40);
    // What is missing: what is left, how far the test got, and a whole-dollar figure to act on ($11.90 less the $0.80 that is free).
    expect(g!.missing).toBe(
      "Credit at the model provider (Vercel AI Gateway). $1.20 is left there, and $0.40 of it is kept for the work already running. Writing: 21 of about 102 test answers are in, for $3.10. Going by what the answers have cost so far, about $12 more than is there now would finish this test.",
    );
    expect(g!.how[1]).toBe("Add credit. The figure under What is missing covers the tests only, as far as their cost has been measured. The work that follows the tests needs credit as well.");
    // The model names stay with the technical record, under Needs attention and on the models screen.
    expect(JSON.stringify(g)).not.toMatch(/anthropic\/|openai\//);
    expect(g!.why).toBe("Until a model has passed, no new piece can be written, the campaign pieces included.");
    expect(g!.who.text).toMatch(/Only you add credit or change billing at a provider\. Overvoid never buys anything/);
    expect(g!.how.join(" ")).toMatch(/Vercel dashboard .* AI Gateway, then Credits/);
    expect(g!.how.join(" ")).toMatch(/No answer that was already paid for is asked again/);
    expect(g!.unlocks).toMatch(/Nothing is published by this/);
  });

  it("every kind of work that waits for the same credit is the same blocker; one whose first choice passed is said to be working", async () => {
    await record("editorial", stop("editorial", false));
    // Two tests: $23.80 to finish, less the $0.80 that is free, is $23. Arithmetic noise never adds a dollar.
    expect((await read())[0]!.missing).toContain("about $23 more than is there now would finish these tests");
    await record("strategy", stop("strategy", true));
    const all = await read();
    expect(all.length).toBe(1);
    const g = all[0]!;
    expect(g.title).toBe("AI credit ran short: writing and editorial judgement wait for it");
    expect(g.count).toBe(2);
    expect(g.wants).toMatch(/^Test the models you chose for strategy, writing and editorial judgement on Legiit's own cases/);
    expect(g.missing).toContain("Strategy and campaigns: 21 of about 102 test answers are in, for $3.10. Writing: 21 of about 102 test answers are in, for $3.10. Editorial judgement: 21 of about 102 test answers are in, for $3.10.");
    expect(g.missing).toContain("about $35 more than is there now would finish these tests");
    expect(g.why).toBe(
      "Until a model has passed, no new piece can be written, the campaign pieces included and no written piece can get its editorial judgement, so none becomes ready. For strategy and campaigns the first choice has already passed and does the work. What waits there is the test of the fallback models: without a tested fallback, that work stops if the first choice becomes unavailable.",
    );
  });

  it("a test no model has answered yet is named as not estimated, and never guessed at", async () => {
    // Editorial judgement stopped before its first question: nothing of it has a price.
    await resolve("editorial");
    await record("editorial", stop("editorial", false, { done: 0, spentUsd: null, remainingUsd: null, unpriced: 2 }));
    const [g] = await read();
    expect(g!.missing).toContain("Editorial judgement: its test has not begun.");
    expect(g!.missing).toMatch(/at least \$23 more than is there now is needed: that finishes the tests already begun\. A model that has not answered yet has no measured price, so its test is not in that figure\.$/);
    // The first choice is part-way through and its fallback has not been asked: the same "at least", from the part measured.
    await resolve("editorial", "strategy");
    await resolve("write");
    await record("write", stop("write", false, { unpriced: 1 }));
    expect((await read())[0]!.missing).toMatch(/Writing: 21 of about 102 test answers are in, for \$3\.10\. Going by what the answers have cost so far, at least \$12 more than is there now is needed/);
    // Nothing measured at all: no figure is given.
    await resolve("write");
    await record("editorial", stop("editorial", false, { done: 0, spentUsd: null, remainingUsd: null, unpriced: 2 }));
    const [none] = await read();
    expect(none!.missing).toMatch(/How much more finishing takes cannot be estimated yet: no model being tested has an answer with a measured price\.$/);
    expect(none!.missing).not.toMatch(/more than is there now/);
    await record("strategy", stop("strategy", true));
  });

  it("only the fallback tests wait: said as that, and gone once the tests resume", async () => {
    await resolve("write", "editorial");
    const [g] = await read();
    expect(g).toMatchObject({ title: "AI credit ran short before the fallback models for strategy and campaigns were tested", what: "the test of the fallback models", count: 1 });
    expect(g!.unlocks).toBe("A tested fallback for strategy and campaigns, so the work keeps going if the first choice becomes unavailable.");
    await resolve("strategy");
    expect(await read()).toEqual([]);
  });

  it("a record in another form is shown as it was written, never guessed at", async () => {
    await record("write", "Testing for writing stopped for a reason this screen does not know how to read.");
    const [g] = await read();
    expect(g!.missing).toBe("Credit at the model provider (Vercel AI Gateway). Testing for writing stopped for a reason this screen does not know how to read.");
    expect(g!.title).toBe("AI credit ran short: writing waits for it");
    await resolve("write");
  });
});

describe("work that waits for a tested model", () => {
  const waits = () => webTx(t.db, owner, (c) => modelWaits(c));
  const whys = (w: ModelWaits) => w.waits.map((x) => `${x.capability}:${x.why}`);
  // As production records it when no model may take a piece, before the reason can be known.
  const waiting = { kind: "capability", scope: "capability:no_qualified_model" };
  const certify = (...capabilities: string[]) =>
    t.db.tx("ov_gate", async (c) => {
      for (const capability of capabilities) await issueCertificates(c, { capability, modelId: MODEL_DOUBLE_ID, report: { fixture: "test" }, at: NOW });
    });

  it("claims nothing while no model is chosen: there is nothing to test, and the record is shown as written", async () => {
    const w = await waits();
    expect(w).toEqual({ waits: [], answers: 0, unexplained: 7 });
    expect(testingLine(w)).toBeNull();
    expect(modelWaitOf(waiting, w)).toBeNull();
  });

  it("a model is chosen and has not passed yet: every kind of work is being tested, and nobody needs to do anything", async () => {
    await t.su.query(`insert into ov.settings (key, value) values ('model.candidates', $1) on conflict (key) do update set value = excluded.value`, [JSON.stringify([MODEL_DOUBLE_ID])]);
    const w = await waits();
    expect(whys(w)).toEqual(["extract:testing", "classify:testing", "strategy:testing", "write:testing", "review:testing", "editorial:testing", "analyse:testing"]);
    expect(w.unexplained).toBe(0);
    expect(testingLine(w)).toBe(
      "The models you chose for reading, the safety check, strategy, writing, the final review, editorial judgement and learning from results are being tested on Legiit's own cases. A model does that work only after it has passed with the current instructions, so that work waits and starts again by itself. Nothing is needed from you.",
    );
    expect(modelWaitOf(waiting, w)).toBe("testing");
    expect(MODEL_WAIT_FIX.testing.text).toMatch(/^Nothing to do\. The models chosen for this work are being tested now/);
  });

  it("names only the work still without a tested model, and counts the test answers that are in", async () => {
    await certify("extract", "classify", "strategy", "review", "analyse");
    // A test of the writing models that is part-way: two answers are in.
    const attempt = (await t.su.query(`insert into ov.gate_attempts (capability, trigger, candidates, status) values ('write', '{}', $1, 'running') returning id`, [[MODEL_DOUBLE_ID]])).rows[0].id;
    const run = (await t.su.query(`insert into ov.gate_runs (attempt_id, capability, model_id, instructions, phase, repeats, status) values ($1, 'write', $2, '{}', 'dev', 3, 'running') returning id`, [attempt, MODEL_DOUBLE_ID])).rows[0].id;
    await t.su.query(`insert into ov.gate_results (run_id, case_id, repeat, passed, duration_ms) values ($1, 'case-a', 1, true, 10), ($1, 'case-a', 2, true, 10)`, [run]);
    const w = await waits();
    expect(whys(w)).toEqual(["write:testing", "editorial:testing"]);
    expect(w.answers).toBe(2);
    expect(testingLine(w)).toMatch(/^The models you chose for writing and editorial judgement are being tested on Legiit's own cases\..* 2 test answers are in so far\. Nothing is needed from you\.$/);
  });

  it("a test that stopped for credit is told by the credit blocker; one that ended in its own problem by that problem", async () => {
    await record("write", stop("write", false));
    await t.db.tx("ov_app", (c) =>
      openException(c, { kind: "model_gate_failed", scope: "capability:editorial", summary: "No model passed for editorial judgement.", tried: [], ifNoAnswer: "Editorial judgement stays out of live use.", smallestFix: "Add another model." }),
    );
    const w = await waits();
    expect(whys(w)).toEqual(["write:credit", "editorial:problem"]);
    expect(testingLine(w)).toBeNull();
    // A record that names no kind of work stands for whichever waits: credit first, since that needs the owner.
    expect(modelWaitOf(waiting, w)).toBe("credit");
    expect(MODEL_WAIT_FIX.credit.link.href).toBe(`/team/blockers?open=${encodeURIComponent(CREDIT_KEY)}`);
    // One that names its work is told by that work's own reason.
    expect(modelWaitOf({ kind: "capability", scope: "capability:editorial" }, w)).toBe("problem");
    // One that names work with a tested model waits for something else (its provider did not answer, say): another
    // kind of work's reason is not borrowed for it, and it is shown as written.
    expect(modelWaitOf({ kind: "capability", scope: "capability:strategy" }, w)).toBeNull();
    // A reply that no account may answer is another matter, and so is every other kind of problem.
    expect(modelWaitOf({ kind: "capability", scope: "reply:account-1" }, w)).toBeNull();
    expect(modelWaitOf({ kind: "source_failing", scope: "capability:write" }, w)).toBeNull();
  });

  it("once a model has passed, the record that work waited is closed; a record about something else stays", async () => {
    const note = (scope: string) =>
      t.db.tx("ov_app", (c) => openException(c, { kind: "capability", scope, summary: "Production waits: no configured model is certified for routine write work as copywriter", tried: [], ifNoAnswer: "This work waits.", smallestFix: "Add a stronger model." }));
    for (const scope of ["capability:no_qualified_model", "capability:not_certified", "capability:write", "capability:test_double_in_production", "reply:account-1"]) await note(scope);
    await t.db.tx("ov_app", (c) => resolveModelWaits(c, "write", NOW));
    const open = await t.su.query(`select scope from ov.exceptions where kind = 'capability' and state = 'open' order by scope`);
    expect(open.rows.map((r) => r.scope)).toEqual(["capability:test_double_in_production", "reply:account-1"]);
  });
});
