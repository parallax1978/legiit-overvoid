/**
 * Which model does what, as the AI screen and Spending report it (src/web/dashboard/ai.ts): the preferred model beside
 * the one that actually did the work, a fallback with its recorded reason, charges with the calls that reported none,
 * and the private qualification tests apart from live work. Every figure is read back as a signed-in viewer from rows
 * written the way the role harness writes them. No model is called.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { freshDb, type TestDb } from "../support/db";
import { TEST_HOST } from "../support/harness";
import { bootstrap } from "../../src/db/bootstrap";
import { issueCertificates } from "../../src/roles/harness";
import { modelReport, modelSpend } from "../../src/web/dashboard/ai";
import { fallbackWords, modelName } from "../../src/web/dashboard/model-lines";

const FIRST = "test-maker/first-choice-1";
const SECOND = "test-maker/second-choice-1";
const CHEAP = "test-maker/cheap-1";
const CHAT = "test-maker/chat-1";
const NOW = new Date("2027-01-04T12:00:00Z");
const ago = (days: number, minutes = 0) => new Date(NOW.getTime() - days * 86_400_000 - minutes * 60_000);

let t: TestDb;
let viewer: string;
beforeAll(async () => {
  t = await freshDb();
  const c = await t.su.connect();
  try {
    await bootstrap(c, { env: "test", projectRef: t.name, host: TEST_HOST, now: NOW });
  } finally {
    c.release();
  }
  viewer = (await t.su.query(`insert into ov.users (email, display_name, is_owner) values ('viewer@example.test', 'viewer', false) returning id`)).rows[0].id;
  await t.su.query(`insert into ov.user_roles (user_id, role) values ($1, 'viewer')`, [viewer]);
  // The owner's order: the first choice for strategy and writing, one model for everything else.
  await t.su.query(`insert into ov.settings (key, value) values ('model.candidates', $1) on conflict (key) do update set value = excluded.value`, [JSON.stringify({ default: [CHEAP], strategy: [FIRST, SECOND], write: [FIRST, SECOND] })]);
  // Certificates are the gate's to write. Strategy: both qualified, the second for routine work only. Writing: only
  // the second has passed, so the first choice still waits for its private test. Reading: the one model.
  const certify = (capability: string, modelId: string, tiers?: Array<"routine" | "demanding">) => t.db.tx("ov_gate", (g) => issueCertificates(g, { capability, modelId, report: { fixture: "model reporting test" }, at: ago(40), ...(tiers ? { tiers } : {}) }));
  await certify("strategy", FIRST);
  await certify("strategy", SECOND, ["routine"]);
  await certify("write", SECOND);
  await certify("extract", CHEAP);
});
afterAll(async () => t?.drop());

let n = 0;
/** One recorded run, as the harness records it. */
async function run(o: { role: string; capability: string; model: string; at: Date; purpose?: "live" | "gate" | "simulation"; status?: string; usd?: number | null; selection?: Record<string, unknown>; served?: string }) {
  await t.su.query(
    `insert into ov.role_runs (role_id, role_version, capability, purpose, cert_hash, certified, model_id, served_model_id, prompt_hash, output_hash, status, defects, input_tokens, output_tokens, duration_ms, evidence_class, created_at, tier, identity, selection, task_key, cost_usd)
     values ($1, 1, $2, $3, 'h', true, $4, $5, $6, 'o', $7, '[]', 1000, 500, 900, 'live', $8, 'routine', 'verified', $9, $10, $11)`,
    [o.role, o.capability, o.purpose ?? "live", o.model, o.served ?? o.model, `p${++n}`, o.status ?? "ok", o.at, o.selection ?? null, `task-${n}`, o.usd === undefined ? null : o.usd],
  );
}
const asViewer = <T>(fn: (c: pg.PoolClient) => Promise<T>) => t.db.tx("ov_web", fn, { "ov.actor_user_id": viewer, "ov.actor_via": "dashboard" });

describe("which model does what", () => {
  beforeAll(async () => {
    const quality = { basis: "quality", preferred: FIRST, reason: "the preferred model for this work (quality before cost)", attempt: 1 };
    // Strategy, live: the first choice wrote two strategies this week (one charge reported, one not) and one last month.
    await run({ role: "cmo", capability: "strategy", model: FIRST, at: ago(1), usd: 0.42, selection: quality });
    await run({ role: "cmo", capability: "strategy", model: FIRST, at: ago(2), usd: null, selection: quality });
    await run({ role: "planner", capability: "strategy", model: FIRST, at: ago(20), usd: 0.3, selection: quality });
    // Then it stopped answering: the attempt on it failed, and the second choice took the task.
    await run({ role: "planner", capability: "strategy", model: FIRST, at: ago(0, 30), status: "unavailable", usd: null, selection: quality });
    await run({ role: "planner", capability: "strategy", model: SECOND, at: ago(0, 29), usd: 0.05, selection: { ...quality, attempt: 2, fallbackFor: FIRST, fallbackWhy: "already tried for this task", failoverFrom: FIRST } });
    // Strategy, private tests: qualification runs, never part of live work.
    await run({ role: "cmo", capability: "strategy", model: FIRST, at: ago(3), purpose: "gate", usd: 1.5, selection: { reason: "private gate configuration under test", attempt: 1 } });
    await run({ role: "cmo", capability: "strategy", model: SECOND, at: ago(25), purpose: "gate", usd: null, selection: { reason: "private gate configuration under test", attempt: 1 } });
    // Writing: the first choice has no certificate for it, so every piece is written by the second, and says so.
    for (const d of [1, 3, 5]) await run({ role: "copywriter", capability: "write", model: SECOND, at: ago(d), usd: 0.02, selection: { basis: "quality", preferred: FIRST, fallbackFor: FIRST, fallbackWhy: "no valid certificate for this role's current instructions", attempt: 1 } });
    // Reading: cost-ranked work, no first choice. A simulated run is not work and is not counted anywhere.
    await run({ role: "extractor", capability: "extract", model: CHEAP, at: ago(1), usd: 0.001, selection: { basis: "cost", attempt: 1 }, served: "cheap-1-20270101" });
    await run({ role: "extractor", capability: "extract", model: CHEAP, at: ago(1), purpose: "simulation", usd: 9, selection: { basis: "cost", attempt: 1 } });
    // The chat: two answers this week, one with no reported charge; a web search a model carried.
    await t.su.query(`insert into ov.provider_charges (at, provider, kind, purpose, model_id, reference, cost_usd, ok) values ($1, 'ai_gateway', 'chat', 'live', $3, 'c1', 0.07, true), ($2, 'ai_gateway', 'chat', 'live', $3, 'c2', null, true), ($2, 'ai_gateway', 'search', 'live', $4, 's1', 0.01, true)`, [ago(1), ago(2), CHAT, CHEAP]);
  });

  it("shows the preferred model beside the one that actually did the work, and who is qualified", async () => {
    const r = await asViewer((c) => modelReport(c, NOW, CHAT));
    const row = (id: string) => r.rows.find((x) => x.id === id)!;
    expect(r.rows.map((x) => x.id)).toEqual(["extract", "classify", "strategy", "write", "review", "editorial", "analyse", "chat"]);

    // Strategy is quality-first: the owner's first configured model is preferred, and it did most of this week's work.
    const s = row("strategy");
    expect(s.preferred).toEqual([{ basis: "quality", modelId: FIRST, work: ["creative briefs", "the strategy", "campaign plans"] }]);
    expect(s.configured).toEqual([
      { modelId: FIRST, state: "qualified", covers: ["creative briefs", "the strategy", "campaign plans"], missing: [] },
      { modelId: SECOND, state: "routine", covers: ["creative briefs", "the strategy", "campaign plans"], missing: [] },
    ]);
    expect(s.uncovered).toEqual([]);
    expect(s.week.answers).toBe(3);
    expect(s.week.failed).toBe(1);
    expect(s.week.byModel).toEqual([
      { modelId: FIRST, answers: 2, share: 2 / 3, work: ["the strategy"] },
      { modelId: SECOND, answers: 1, share: 1 / 3, work: ["campaign plans"] },
    ]);
    // The latest usable answer came from the stand-in, with the reason it was not the first choice.
    expect(s.last).toMatchObject({ modelId: SECOND, servedAs: null, why: [`${modelName(FIRST)} did not answer`] });

    // Writing holds both kinds of work: copy and replies go to the first choice, the rest to the cheapest qualified model.
    const w = row("write");
    expect(w.preferred).toEqual([
      { basis: "quality", modelId: FIRST, work: ["copy", "reply drafts"] },
      { basis: "cost", modelId: null, work: ["text for images", "local spelling"] },
    ]);
    expect(w.configured.map((m) => [m.modelId, m.state])).toEqual([[FIRST, "waiting"], [SECOND, "qualified"]]);
    expect(w.week.byModel).toEqual([{ modelId: SECOND, answers: 3, share: 1, work: ["copy"] }]);

    // Reading is cost-ranked: nothing is preferred, and the name the provider answered with is kept.
    const e = row("extract");
    expect(e.preferred).toEqual([{ basis: "cost", modelId: null, work: ["reading"] }]);
    expect(e.last).toMatchObject({ modelId: CHEAP, servedAs: "cheap-1-20270101", why: [] });
    expect(e.week.answers).toBe(1); // the simulated run is not counted

    // Work nobody is qualified for says which part waits.
    expect(row("review").configured).toEqual([{ modelId: CHEAP, state: "waiting", covers: [], missing: ["the final review"] }]);
    expect(row("review").uncovered).toEqual(["the final review"]);

    // The chat's model is the one named for it; its answers come from the charges recorded call by call.
    const chat = row("chat");
    expect(chat.preferred).toEqual([{ basis: "chat", modelId: CHAT, work: [] }]);
    expect(chat.last).toMatchObject({ modelId: CHAT });
    expect(chat.week).toEqual({ answers: 2, failed: 0, byModel: [{ modelId: CHAT, answers: 2, share: 1, work: [] }] });
    expect((await asViewer((c) => modelReport(c, NOW, ""))).rows.at(-1)!.preferred).toEqual([{ basis: "chat", modelId: null, work: [] }]);
  });

  it("reports each fallback with how often, when last, and why in plain words", async () => {
    const r = await asViewer((c) => modelReport(c, NOW, CHAT));
    const s = r.rows.find((x) => x.id === "strategy")!;
    expect(s.fallbacks).toEqual({ n: 1, lastAt: ago(0, 29).toISOString(), lines: [{ modelId: SECOND, why: [`${modelName(FIRST)} did not answer`], n: 1, lastAt: ago(0, 29).toISOString() }] });
    const w = r.rows.find((x) => x.id === "write")!;
    expect(w.fallbacks).toEqual({ n: 3, lastAt: ago(1).toISOString(), lines: [{ modelId: SECOND, why: [`${modelName(FIRST)} has not passed its private test for this work`], n: 3, lastAt: ago(1).toISOString() }] });
    expect(r.rows.find((x) => x.id === "extract")!.fallbacks).toEqual({ n: 0, lastAt: null, lines: [] });
    // The failed attempt is listed as a failure, apart from the fallback it caused.
    expect(r.failures).toEqual([{ modelId: FIRST, what: "Model unavailable", n: 1, at: ago(0, 30).toISOString() }]);
  });

  it("counts calls with no reported charge instead of reading them as free, and keeps the private tests apart", async () => {
    const r = await asViewer((c) => modelReport(c, NOW, CHAT));
    const s = r.rows.find((x) => x.id === "strategy")!;
    // Live: the first choice made three calls this week, one charge reported; four in 30 days, two reported.
    expect(s.cost).toEqual([
      { modelId: FIRST, week: { calls: 3, reported: 1, unreported: 2, usd: 0.42 }, month: { calls: 4, reported: 2, unreported: 2, usd: 0.72 } },
      { modelId: SECOND, week: { calls: 1, reported: 1, unreported: 0, usd: 0.05 }, month: { calls: 1, reported: 1, unreported: 0, usd: 0.05 } },
    ]);
    // Qualification: its own lines. A test whose charge was not reported has an unknown cost, not a zero one.
    expect(s.tests).toEqual([
      { modelId: FIRST, week: { calls: 1, reported: 1, unreported: 0, usd: 1.5 }, month: { calls: 1, reported: 1, unreported: 0, usd: 1.5 } },
      { modelId: SECOND, week: { calls: 0, reported: 0, unreported: 0, usd: null }, month: { calls: 1, reported: 0, unreported: 1, usd: null } },
    ]);
    const chat = r.rows.find((x) => x.id === "chat")!;
    expect(chat.cost).toEqual([{ modelId: CHAT, week: { calls: 2, reported: 1, unreported: 1, usd: 0.07 }, month: { calls: 2, reported: 1, unreported: 1, usd: 0.07 } }]);
  });

  it("gives Spending the same charges by model: live use on its own lines, the private tests on theirs", async () => {
    const d = await asViewer((c) => modelSpend(c, NOW));
    const line = (m: string, use: string) => d.lines.find((l) => l.modelId === m && l.use === use);
    expect(line(FIRST, "work")!.month).toEqual({ calls: 4, reported: 2, unreported: 2, usd: 0.72 });
    expect(line(FIRST, "tests")!.month).toEqual({ calls: 1, reported: 1, unreported: 0, usd: 1.5 });
    expect(line(SECOND, "work")!.month).toEqual({ calls: 4, reported: 4, unreported: 0, usd: expect.closeTo(0.11, 6) });
    expect(line(SECOND, "tests")!.month).toEqual({ calls: 1, reported: 0, unreported: 1, usd: null });
    expect(line(CHAT, "chat")!.week).toEqual({ calls: 2, reported: 1, unreported: 1, usd: 0.07 });
    expect(line(CHEAP, "search")!.month).toEqual({ calls: 1, reported: 1, unreported: 0, usd: 0.01 });
    expect(line(CHEAP, "work")!.month).toEqual({ calls: 1, reported: 1, unreported: 0, usd: 0.001 }); // not the simulated run
    // A model's lines stay together, and the model that cost most in live use comes first.
    expect(d.lines.map((l) => `${l.modelId.split("/")[1]}:${l.use}`)).toEqual(["first-choice-1:work", "first-choice-1:tests", "second-choice-1:work", "second-choice-1:tests", "chat-1:chat", "cheap-1:work", "cheap-1:search"]);
    // Totals keep the two apart, and say how many calls reported nothing.
    expect(d.live.month).toEqual({ calls: 12, reported: 9, unreported: 3, usd: expect.closeTo(0.72 + 0.11 + 0.07 + 0.01 + 0.001, 6) });
    expect(d.tests.month).toEqual({ calls: 2, reported: 1, unreported: 1, usd: 1.5 });
  });

  // Last in this block: it adds calls the counts above do not expect.
  it("gives the latest answer as the last call a model answered, not a call the provider refused", async () => {
    expect((await asViewer((c) => modelReport(c, NOW, CHAT))).lastAnswer).toBe(ago(0, 29).toISOString());
    await run({ role: "planner", capability: "strategy", model: FIRST, at: ago(0, 5), status: "unavailable", usd: null });
    await run({ role: "cmo", capability: "strategy", model: FIRST, at: ago(0, 4), status: "timeout", usd: null });
    expect((await asViewer((c) => modelReport(c, NOW, CHAT))).lastAnswer).toBe(ago(0, 29).toISOString());
  });
});

describe("a fallback's reason in plain words", () => {
  it("names the model each reason is about, and never drops a reason it does not know", () => {
    const a = "maker/alpha-1";
    const b = "maker/beta-2";
    expect(fallbackWords({})).toEqual([]);
    expect(fallbackWords({ fallbackFor: a, fallbackWhy: "certified for routine work only; this task is demanding" })).toEqual(["Alpha 1 is qualified for routine work only, and this was a harder task"]);
    expect(fallbackWords({ fallbackFor: a, fallbackWhy: "already tried for this task" })).toEqual(["Alpha 1 was tried first and gave no usable answer"]);
    expect(fallbackWords({ fallbackFor: a, fallbackWhy: "already tried for this task", escalatedFrom: a })).toEqual(["Alpha 1 gave an answer that could not be used"]);
    expect(fallbackWords({ fallbackFor: a, fallbackWhy: "no valid certificate for this role's current instructions", failoverFrom: b })).toEqual(["Alpha 1 has not passed its private test for this work", "Beta 2 did not answer"]);
    expect(fallbackWords({ fallbackFor: a, fallbackWhy: "a reason added later" })).toEqual(["Alpha 1 is not qualified for this task"]);
    expect(fallbackWords({ failoverFrom: b })).toEqual(["Beta 2 did not answer"]);
  });
});
