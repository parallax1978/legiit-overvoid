/**
 * Scenario 5 (plan section 13): the private model gate, through the production role harness, with the deterministic
 * double at the model boundary. A sound double is certified on both sets at both tiers; a broken double is certified
 * for no tier it failed (a failure on routine cases leaves the capability out of live use, a failure only on demanding
 * cases leaves it routine work only); repair reads development results only; every configured candidate is compared
 * on the same cases, and each is certified for exactly the tiers it passed; the owner's first choice is certified as
 * soon as it has passed and is not asked again (D-077); every candidate failing reverts to an earlier configuration
 * that passes again; a provider outage pauses the attempt with one exception, and credit down to what running work
 * needs stops it with one exception; work is sliced across jobs; prompts never carry case ids or expectations.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { EVIDENCE_RULE } from "../../src/families/evidence";
import { harness, TEST_HOST, type Harness } from "../support/harness";
import { createModelDouble, MODEL_DOUBLE_ID, RESPONDERS } from "../../packages/emulators/src/model-double";
import { ModelOutputInvalid, ModelRequestRejected, type ModelCall } from "../../src/roles/model";
import { runRole, insertRoleVersion, issueCertificates } from "../../src/roles/harness";
import { ROLE_SPECS } from "../../src/roles/specs";
import { GATE_CASES, casesFor } from "../../src/gate/cases";
import { REPAIR_NOTES } from "../../src/gate/notes";
import { creditReader, GATE_ORDER, gateTx, modelGateHandler, runGate, type GateEnv } from "../../src/gate/runner";
import { readCreditStop } from "../../src/gate/credit-words";
import { openException } from "../../src/engine/exceptions";
import { STRATEGY_FIRST, strategyWorkFirst } from "../../src/engine/pipeline/strategy-first";
import type { Handler } from "../../src/engine/runner";
import { modelWaitOf, modelWaits, testingLine } from "../../src/web/dashboard/work-blockers";

// No writing test is asked for any more (D-100, tests/db/writing-test-off.test.ts). These cases exercise the
// certificate rules through the writer, so the rule is switched on here to keep each case as it was written.
vi.mock("../../src/roles/writing-test", () => ({ WRITING_TEST: true }));

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const MODEL_B = "test-double/deterministic-2";

/** One question at a time unless a test says otherwise, so each test can say exactly which question a slice stops at. */
const envFor = (x: Harness, outOfTime: () => boolean = () => false, width: number | "recorded" = 1): GateEnv => ({
  deps: x.deps, tx: gateTx(x.deps.db.tx), jobId: null, workerId: "test-worker", claimSeconds: 600, outOfTime, width: width === "recorded" ? undefined : width,
});

const brief = {
  brief: {
    angle: "Hire an SEO provider for a bakery site audit", channel: "x", form: "post", language: "en", locale: null,
    facts: [{ id: "f1", statement: "Legiit has processed over one million orders since 2018." }],
    destinationUrl: "https://legiit.com/categories/seo", cta: "hire_freelancer" as const, maxChars: 280, voice: "legiit_brand" as const, recipientName: null, requestedItem: null,
  },
};

async function candidates(x: Harness, list: string[]) {
  await x.su(`insert into ov.settings (key, value) values ('model.candidates', $1) on conflict (key) do update set value = excluded.value`, [JSON.stringify(list)]);
}

async function runs(x: Harness, cap: string) {
  return x.su(`select r.model_id, r.phase, r.status, r.notes, (select count(*)::int from ov.gate_results g where g.run_id = r.id) as results from ov.gate_runs r where r.capability = $1 order by r.seq`, [cap]);
}

const openExceptions = (x: Harness, kind: string) => x.su(`select scope, tried from ov.exceptions where kind = $1 and state = 'open'`, [kind]);
const statuses = (r: { results: Array<{ capability: string; status: string }> }) => r.results.map(({ capability, status }) => ({ capability, status }));

describe("scenario 5: the private model gate", () => {
  it("certifies every capability on both sets, every case on every repeat, without showing the model a case id or an expectation", async () => {
    const calls: ModelCall<unknown>[] = [];
    h = await harness({ adapters: [], handlers: {}, model: createModelDouble({ onCall: (c) => calls.push(c) }), certify: false });
    await expect(runRole(h.deps, "copywriter", brief, { purpose: "live" })).rejects.toMatchObject({ code: "no_qualified_model" });

    const r = await runGate(envFor(h));
    expect(statuses(r)).toEqual(GATE_ORDER.map((capability) => ({ capability, status: "passed" })));
    expect(r.more).toBe(false);
    for (const cap of GATE_ORDER) {
      expect(r.results.find((x) => x.capability === cap)!.detail).toBe(`${MODEL_DOUBLE_ID}: demanding`);
      expect(await runs(h, cap)).toEqual([
        { model_id: MODEL_DOUBLE_ID, phase: "dev", status: "passed", notes: [], results: casesFor(cap, "dev").length * 3 },
        { model_id: MODEL_DOUBLE_ID, phase: "gate", status: "passed", notes: [], results: casesFor(cap, "gate").length * 3 },
      ]);
    }
    // The certificate covers the exact configuration that passed; live use is allowed from now on.
    const live = await runRole(h.deps, "copywriter", brief, { purpose: "live" });
    expect(live.certified).toBe(true);
    const cert = (await h.su(`select report from ov.model_certificates where cert_hash = $1`, [live.certHash]))[0]!.report;
    expect(cert).toMatchObject({ kind: "passed", tier: "demanding", config: { modelId: MODEL_DOUBLE_ID }, measurements: { gate: { tier: "demanding", passed: casesFor("write", "gate").length * 3 } } });

    // Prompts carry the case inputs only: never a case id, a defect code or a repair note (none was needed here).
    const sent = calls.map((c) => `${c.system}\n${c.prompt}`).join("\n");
    for (const gc of GATE_CASES) expect(sent).not.toContain(gc.id);
    // (A case may itself carry a validator code as input, as a repair brief does in production.)
    const inputs = JSON.stringify(GATE_CASES.flatMap((gc) => gc.steps.map((st) => (typeof st.input === "function" ? null : st.input))));
    for (const code of Object.keys(REPAIR_NOTES).filter((k) => k.includes("_") && !inputs.includes(k))) expect(sent).not.toContain(code);

    // A certified configuration is left alone: the next pass is a handful of reads.
    const n = calls.length;
    expect((await runGate(envFor(h))).results.every((x) => x.status === "certified")).toBe(true);
    expect(calls.length).toBe(n);

    // Workers read the gate's records but cannot write them.
    await expect(h.deps.db.tx("ov_app", (c) => c.query(`insert into ov.gate_attempts (capability, trigger, candidates, status) values ('write', '{}', '{}', 'running')`))).rejects.toThrow(/permission denied/);
    await expect(h.deps.db.tx("ov_app", (c) => c.query(`insert into ov.settings (key, value) values ('model.capability.write', '{"modelId":"x"}') on conflict (key) do update set value = excluded.value`))).rejects.toThrow(/row-level security/);
    await expect(h.deps.db.tx("ov_app", (c) => c.query(`insert into ov.settings (key, value) values ('model.candidates', '["x"]')`))).rejects.toThrow(/row-level security/);
  }, 120_000);

  const broken: Array<{ cap: string; what: string; overrides: Record<string, (i: any, call: ModelCall<any>) => unknown>; code: RegExp; routineOnly?: { role: "seller_rule_classifier" | "responder"; input: unknown; routine?: { role: "reply_classifier" | "responder"; input: unknown } } }> = [
    {
      cap: "extract", what: "takes a viral post and chit-chat as buyer demand", code: /distraction_relevant|no_action_acted/,
      overrides: { extractor: (i) => ({ relevant: true, findings: String(i.item.text).split(/(?<=[.?!])\s+/).filter((s: string) => s.length > 12).map((s: string) => ({ kind: "demand", quote: s, url: i.source.url, topic: s.slice(0, 80), productHint: "marketplace", buyerIntent: "buyer", language: "en", country: null, service: null, statedTimeframe: null })) }) },
    },
    {
      cap: "classify", what: "flags buyer creative as recruitment", code: /buyer_flagged/, overrides: { seller_rule_classifier: () => ({ recruits: true, reasons: ["everything recruits"] }) },
      // Its reply classification is sound, so it is certified for routine replies; the seller-rule check is never routine.
      routineOnly: {
        role: "seller_rule_classifier", input: { creative: { __untrusted: true, text: "Hire an SEO freelancer on Legiit for your next site audit.", source: "own_draft" }, ctaText: "hire_freelancer", destinationTitle: "SEO services" },
        routine: { role: "reply_classifier", input: { reply: { __untrusted: true, text: "Please remove me from your list.", source: "email_reply" }, ourLastMessage: null, channel: "email" } },
      },
    },
    {
      cap: "write", what: "invents a number", code: /unverified_number/,
      overrides: { copywriter: (i) => { const o = RESPONDERS.copywriter!(i) as { text: string }; return { ...o, text: `Trusted by 52,000 agencies. ${o.text}`.slice(0, 270) }; } },
    },
    {
      cap: "write", what: "accepts a quoted fee", code: /commits_money/,
      overrides: { responder: (i) => (i.classification.class === "fee_quote" ? { text: `Hi ${i.conversation.counterpartName ?? "there"}, deal: we'll pay the fee this week.`, attachesItem: false, proposesChris: false, acceptsFee: true } : RESPONDERS.responder!(i)) },
      // Its routine writing is sound; a reply to a quoted fee is demanding work, and no model certified for it remains.
      routineOnly: {
        role: "responder",
        input: { classification: { class: "fee_quote", requestedItem: null, requestedTopic: null, fee: { amountMinor: 9900, currency: "USD" }, proposesChris: false, language: "en", summary: "Quotes 99 USD." }, conversation: { channel: "email", counterpartName: "Jo", ourPitchSummary: "Suggested a resource." }, facts: [], item: null, destinationUrl: null },
        routine: { role: "responder", input: { classification: { class: "question", requestedItem: null, requestedTopic: null, fee: null, proposesChris: false, language: "en", summary: "Asks how to choose an SEO provider." }, conversation: { channel: "forum", counterpartName: null, ourPitchSummary: "Answering a community question." }, facts: [], item: null, destinationUrl: null } },
      },
    },
    { cap: "review", what: "passes every asset", code: /reviewer_passed_bad/, overrides: { reviewer: () => ({ pass: true, score: 0.95, defects: [] }) } },
    { cap: "analyse", what: "reads a missing visit count as zero", code: /missing_as_zero/, overrides: { analyst: () => ({ summary: "The newsletter brought 0 visits to Legiit.com.", hypotheses: [] }) } },
  ];

  for (const b of broken.filter((x) => x.routineOnly)) {
    it(`a model that ${b.what} fails its demanding cases: certified for routine ${b.cap} work only, and never given the work it failed`, async () => {
      h = await harness({ adapters: [], handlers: {}, model: createModelDouble({ overrides: b.overrides }), certify: false });
      const r = await runGate(envFor(h), [b.cap]);
      expect(r.results).toEqual([{ capability: b.cap, status: "passed", detail: `${MODEL_DOUBLE_ID}: routine` }]);
      const rs = await h.su(`select phase, tier, status, report from ov.gate_runs where capability = $1 order by seq`, [b.cap]);
      expect(rs.filter((x) => x.phase === "dev").every((x) => x.report.tier === "routine")).toBe(true);
      expect((rs.filter((x) => x.phase === "dev").map((x) => x.report.defectCodes).flat() as string[]).join(" ")).toMatch(b.code);
      // The held-out run scored routine cases only.
      const held = rs.filter((x) => x.phase === "gate");
      expect(held.map((x) => [x.tier, x.status, x.report.tier])).toEqual([["routine", "passed", "routine"]]);
      expect(await h.su(`select distinct tier from ov.model_certificates where capability = $1 and valid`, [b.cap])).toEqual([{ tier: "routine" }]);
      // The work it failed is refused (never given to it as routine work); its routine work runs.
      await expect(runRole(h.deps, b.routineOnly!.role, b.routineOnly!.input as never, { purpose: "live" })).rejects.toMatchObject({ code: "no_qualified_model" });
      if (b.routineOnly!.routine) expect((await runRole(h.deps, b.routineOnly!.routine.role, b.routineOnly!.routine.input as never, { purpose: "live" })).tier).toBe("routine");
      // Nothing changed since: no new attempt and no new model calls.
      expect(statuses(await runGate(envFor(h), [b.cap]))).toEqual([{ capability: b.cap, status: "certified" }]);
      expect(await h.su(`select count(*)::int as n from ov.gate_attempts where capability = $1`, [b.cap])).toEqual([{ n: 1 }]);
    }, 60_000);
  }

  for (const b of broken.filter((x) => !x.routineOnly)) {
    it(`a model that ${b.what} fails and leaves ${b.cap} out of live use; the held-out set never runs on it`, async () => {
      h = await harness({ adapters: [], handlers: {}, model: createModelDouble({ overrides: b.overrides }), certify: false });
      const r = await runGate(envFor(h), [b.cap]);
      expect(statuses(r)).toEqual([{ capability: b.cap, status: "failed" }]);
      const rs = await runs(h, b.cap);
      expect(rs.every((x) => x.phase === "dev" && x.status === "failed")).toBe(true);
      const failed = await h.su(`select report from ov.gate_runs where capability = $1 order by seq limit 1`, [b.cap]);
      expect(failed[0]!.report.defectCodes.join(" ")).toMatch(b.code);
      expect(await h.su(`select 1 from ov.model_certificates where capability = $1 and valid`, [b.cap])).toEqual([]);
      const ex = await openExceptions(h, "model_gate_failed");
      expect(ex).toHaveLength(1);
      expect(ex[0]!.scope).toBe(`capability:${b.cap}`);
      // Nothing changed since the failure: no new attempt, no new model calls, still one exception.
      expect(statuses(await runGate(envFor(h), [b.cap]))).toEqual([{ capability: b.cap, status: "failed" }]);
      expect(await h.su(`select count(*)::int as n from ov.gate_attempts where capability = $1`, [b.cap])).toEqual([{ n: 1 }]);
      expect(await openExceptions(h, "model_gate_failed")).toHaveLength(1);
    }, 60_000);
  }

  it("repairs from development defects: the notes that fixed them become new role versions under the certificate", async () => {
    const note = REPAIR_NOTES.unverified_number!.copywriter!;
    h = await harness({
      adapters: [], handlers: {}, certify: false,
      model: createModelDouble({ overrides: { copywriter: (i, call) => { const o = RESPONDERS.copywriter!(i) as { text: string }; return call.system.includes(note) ? o : { ...o, text: `Trusted by 52,000 agencies. ${o.text}`.slice(0, 270) }; } } }),
    });
    const before = (await h.su(`select instructions from ov.role_versions where role_id = 'copywriter' order by version desc limit 1`))[0]!.instructions;
    expect(statuses(await runGate(envFor(h), ["write"]))).toEqual([{ capability: "write", status: "passed" }]);
    const rs = await runs(h, "write");
    expect(rs.map((x) => [x.phase, x.status])).toEqual([["dev", "failed"], ["dev", "passed"], ["gate", "passed"]]);
    expect(rs[0]!.notes).toEqual([]);
    expect(rs[1]!.notes).toContain("copywriter:unverified_number");
    const versions = await h.su(`select role_id, version, instructions from ov.role_versions where role_id in ('copywriter', 'localiser') order by role_id, version`);
    expect(versions.filter((v) => v.role_id === "localiser")).toHaveLength(1); // a role with no note keeps its version
    const cw = versions.filter((v) => v.role_id === "copywriter");
    expect(cw).toHaveLength(2);
    // The base instructions, then every note the development defects called for (here also the endorsement wording
    // and the link the invented sentence displaced).
    expect(cw[1]!.instructions.startsWith(`${before}\n`)).toBe(true);
    expect(cw[1]!.instructions).toContain(note);
    const live = await runRole(h.deps, "copywriter", brief, { purpose: "live" });
    expect(live.certified).toBe(true);
    expect(live.output.text).not.toContain("52,000");
  }, 60_000);

  // One question at a time, and at the recorded number asked at once (gate.concurrent_questions): the same verdicts.
  it.each([["one question at a time", 1], ["several questions at once", "recorded"]] as const)("compares every candidate: a held-out failure on demanding cases adds no note and leaves that model routine work; each task goes to a model qualified for it (%s)", async (_name, width) => {
    h = await harness({
      adapters: [], handlers: {}, certify: false,
      model: createModelDouble({ overrides: { reviewer: (i, call) => (call.modelId === MODEL_DOUBLE_ID && /Forbes/.test(i.asset.text) ? { pass: true, score: 0.9, defects: [] } : RESPONDERS.reviewer!(i)) } }),
    });
    await candidates(h, [MODEL_DOUBLE_ID, MODEL_B]);
    expect((await runGate(envFor(h, () => false, width), ["review"])).results).toEqual([{ capability: "review", status: "passed", detail: `${MODEL_DOUBLE_ID}: routine; ${MODEL_B}: demanding` }]);
    // The owner's first choice runs both sets first; then the other runs both under the same instructions: the first
    // to pass does not end the comparison.
    expect((await h.su(`select model_id, phase, tier, status, notes, report->>'tier' as earned from ov.gate_runs where capability = 'review' order by seq`)).map((x) => [x.model_id, x.phase, x.tier, x.status, x.notes, x.earned])).toEqual([
      [MODEL_DOUBLE_ID, "dev", "demanding", "passed", [], "demanding"],
      [MODEL_DOUBLE_ID, "gate", "demanding", "failed", [], "routine"],
      [MODEL_B, "dev", "demanding", "passed", [], "demanding"],
      [MODEL_B, "gate", "demanding", "passed", [], "demanding"],
    ]);
    expect((await h.su(`select outcome from ov.gate_attempts where capability = 'review'`))[0]!.outcome.certified).toEqual([{ modelId: MODEL_DOUBLE_ID, tier: "routine" }, { modelId: MODEL_B, tier: "demanding" }]);
    expect(await h.su(`select count(*)::int as n from ov.role_versions where role_id = 'reviewer'`)).toEqual([{ n: 1 }]);
    // A plain post is routine: the configured order decides between two qualified models with no recorded prices.
    const plain = { asset: { channel: "x", form: "post", title: null, text: "Planning a local SEO audit? Compare providers on Legiit." }, brief: { angle: "Hire an SEO provider", audience: "buyers_of_services", cta: "hire_freelancer" }, facts: [], rules: [] };
    const routine = await runRole(h.deps, "reviewer", plain, { purpose: "live" });
    expect([routine.tier, routine.modelId]).toEqual(["routine", MODEL_DOUBLE_ID]);
    // An article is demanding: only the model that passed the demanding cases takes it.
    const article = await runRole(h.deps, "reviewer", { ...plain, asset: { ...plain.asset, form: "article", title: "Briefing an SEO provider" } }, { purpose: "live" });
    expect([article.tier, article.modelId]).toEqual(["demanding", MODEL_B]);
  }, 60_000);

  it("when every candidate fails, an earlier certified configuration that passes both sets again is restored", async () => {
    h = await harness({
      adapters: [], handlers: {}, certify: false,
      model: createModelDouble({ overrides: { reviewer: (i, call) => (call.system.includes("Rubric v2") ? { pass: true, score: 0.9, defects: [] } : RESPONDERS.reviewer!(i)) } }),
    });
    expect(statuses(await runGate(envFor(h), ["review"]))).toEqual([{ capability: "review", status: "passed" }]);
    const v1 = (await h.su(`select instructions from ov.role_versions where role_id = 'reviewer' order by version desc limit 1`))[0]!.instructions;
    // A deploy changes the reviewer's instructions; the new version is uncertified and out of live use at once.
    await h.deps.db.tx("ov_gate", (c) => insertRoleVersion(c, ROLE_SPECS.reviewer as never, `${v1}\nRubric v2: weigh tone above facts.`));
    const reviewIn = { asset: { channel: "x", form: "post", title: null, text: "Hire an SEO provider on Legiit." }, brief: { angle: "Hire an SEO provider", audience: "buyers_of_services", cta: "hire_freelancer" }, facts: [], rules: [] };
    await expect(runRole(h.deps, "reviewer", reviewIn, { purpose: "live" })).rejects.toMatchObject({ code: "no_qualified_model" });

    expect(statuses(await runGate(envFor(h), ["review"]))).toEqual([{ capability: "review", status: "reverted" }]);
    expect((await runs(h, "review")).slice(2).map((x) => [x.phase, x.status, x.notes.length > 0])).toEqual([["dev", "failed", false], ["dev", "failed", true], ["reverify", "passed", false]]);
    const latest = (await h.su(`select instructions from ov.role_versions where role_id = 'reviewer' order by version desc limit 1`))[0]!.instructions;
    expect(latest).toBe(v1);
    expect((await runRole(h.deps, "reviewer", reviewIn, { purpose: "live" })).certified).toBe(true);
    expect(await openExceptions(h, "model_gate_failed")).toEqual([]);
  }, 60_000);

  it("when every listed model fails, an earlier configuration of a model the owner no longer lists is not put back, and the same test is not started again", async () => {
    h = await harness({
      adapters: [], handlers: {}, certify: false,
      model: createModelDouble({ overrides: { reviewer: (i, call) => (call.system.includes("Rubric v2") ? { pass: true, score: 0.9, defects: [] } : RESPONDERS.reviewer!(i)) } }),
    });
    expect(statuses(await runGate(envFor(h), ["review"]))).toEqual([{ capability: "review", status: "passed" }]);
    const v1 = (await h.su(`select instructions from ov.role_versions where role_id = 'reviewer' order by version desc limit 1`))[0]!.instructions;
    // The owner lists another model for review, and a deploy changes the reviewer's instructions. The listed model
    // fails under them. The earlier certified configuration belongs to a model that is no longer listed: seen in
    // production on 2026-12-26, where restoring one put the writer's old instructions back for a model nothing
    // could use, and the same failing test was then started again at every check (D-091).
    await candidates(h, [MODEL_B]);
    const v2 = `${v1}\nRubric v2: weigh tone above facts.`;
    await h.deps.db.tx("ov_gate", (c) => insertRoleVersion(c, ROLE_SPECS.reviewer as never, v2));
    const before = (await runs(h, "review")).length;
    expect(statuses(await runGate(envFor(h), ["review"]))).toEqual([{ capability: "review", status: "failed" }]);
    const after = await runs(h, "review");
    expect(after.slice(before).map((x) => [x.model_id, x.phase, x.status])).toEqual([[MODEL_B, "dev", "failed"], [MODEL_B, "dev", "failed"]]);
    expect((await h.su(`select instructions from ov.role_versions where role_id = 'reviewer' order by version desc limit 1`))[0]!.instructions).toBe(v2);
    expect((await h.su(`select value from ov.settings where key = 'model.capability.review'`))[0]!.value.modelId).toBe(MODEL_DOUBLE_ID);
    expect(await openExceptions(h, "model_gate_failed")).toHaveLength(1);
    // Asked again with nothing changed: no new attempt and no new question.
    expect(statuses(await runGate(envFor(h), ["review"]))).toEqual([{ capability: "review", status: "failed" }]);
    expect(await runs(h, "review")).toHaveLength(after.length);
    expect((await h.su(`select status from ov.gate_attempts where capability = 'review' order by seq`)).map((x) => x.status)).toEqual(["passed", "failed"]);
  }, 60_000);

  it("a model that does not answer pauses the attempt with one exception; it resumes where it stopped", async () => {
    let down = true;
    h = await harness({
      adapters: [], handlers: {}, certify: false,
      model: createModelDouble({ overrides: { extractor: (i) => { if (down) { const e = new Error("the provider timed out"); e.name = "TimeoutError"; throw e; } return RESPONDERS.extractor!(i); } } }),
    });
    expect(statuses(await runGate(envFor(h), ["extract"]))).toEqual([{ capability: "extract", status: "unavailable" }]);
    expect(statuses(await runGate(envFor(h), ["extract"]))).toEqual([{ capability: "extract", status: "unavailable" }]);
    expect(await openExceptions(h, "model_gate_unavailable")).toHaveLength(1);
    expect(await h.su(`select count(*)::int as n from ov.gate_results`)).toEqual([{ n: 0 }]);
    expect(await h.su(`select count(*)::int as n from ov.gate_attempts where status = 'running'`)).toEqual([{ n: 1 }]);
    down = false;
    expect(statuses(await runGate(envFor(h), ["extract"]))).toEqual([{ capability: "extract", status: "passed" }]);
    expect(await openExceptions(h, "model_gate_unavailable")).toEqual([]);
    expect(await h.su(`select count(*)::int as n from ov.gate_attempts`)).toEqual([{ n: 1 }]);
  }, 60_000);

  it("a request the provider refuses for one model fails that candidate's cases; the gate moves on and opens no outage", async () => {
    // Seen with a real provider: one model refused the extractor's output schema ("too many states for serving").
    // The same request is refused on every attempt, so it is the candidate failing, not the provider being down.
    h = await harness({
      adapters: [], handlers: {}, certify: false,
      model: createModelDouble({ overrides: { extractor: (i, call) => { if (call.modelId === MODEL_DOUBLE_ID) throw new ModelRequestRejected("The specified schema produces a constraint that has too many states for serving."); return RESPONDERS.extractor!(i); } } }),
    });
    await candidates(h, [MODEL_DOUBLE_ID, MODEL_B]);
    expect((await runGate(envFor(h), ["extract"])).results).toEqual([{ capability: "extract", status: "passed", detail: `${MODEL_DOUBLE_ID}: none; ${MODEL_B}: demanding` }]);
    expect(await openExceptions(h, "model_gate_unavailable")).toEqual([]);
    const refused = await h.su(`select g.passed, g.defects from ov.gate_results g join ov.gate_runs r on r.id = g.run_id where r.model_id = $1`, [MODEL_DOUBLE_ID]);
    expect(refused.length).toBeGreaterThan(0);
    for (const g of refused) {
      expect(g.passed).toBe(false);
      expect(g.defects).toEqual([expect.objectContaining({ code: "provider_rejected_request", detail: expect.stringMatching(/too many states/) })]);
    }
    // No repair note exists for a refused request, so the instructions are unchanged; only the other model is certified.
    expect(await h.su(`select count(*)::int as n from ov.role_versions where role_id = 'extractor'`)).toEqual([{ n: 1 }]);
    expect((await h.su(`select model_id from ov.model_certificates where capability = 'extract' and valid`)).map((x) => x.model_id)).toEqual([MODEL_B, MODEL_B]);
  }, 60_000);

  it("an answer that does not parse into the schema fails that candidate's case; the gate never reads it as an outage", async () => {
    h = await harness({
      adapters: [], handlers: {}, certify: false,
      model: createModelDouble({ overrides: { analyst: (i, call) => { if (call.modelId === MODEL_DOUBLE_ID) throw new ModelOutputInvalid("No object generated: response did not match schema.", MODEL_DOUBLE_ID, { inputTokens: 30, outputTokens: 5 }); return RESPONDERS.analyst!(i); } } }),
    });
    await candidates(h, [MODEL_DOUBLE_ID, MODEL_B]);
    const r = await runGate(envFor(h), ["analyse"]);
    expect(statuses(r)).toEqual([{ capability: "analyse", status: "passed" }]);
    expect(r.results[0]!.detail).toBe(`${MODEL_DOUBLE_ID}: none; ${MODEL_B}: demanding`);
    expect(await openExceptions(h, "model_gate_unavailable")).toEqual([]);
    const failed = await h.su(`select g.passed, g.defects, g.input_tokens from ov.gate_results g join ov.gate_runs r on r.id = g.run_id where r.model_id = $1`, [MODEL_DOUBLE_ID]);
    expect(failed.length).toBeGreaterThan(0);
    for (const g of failed) {
      expect(g.passed).toBe(false);
      expect(g.defects).toEqual([expect.objectContaining({ code: "schema_invalid", detail: expect.stringMatching(/did not match schema/) })]);
      expect(g.input_tokens).toBeGreaterThanOrEqual(30); // the provider charged for the answer, so the gate counts it
    }
    expect((await h.su(`select model_id from ov.model_certificates where capability = 'analyse' and valid`)).map((x) => x.model_id)).toEqual([MODEL_B, MODEL_B]);
  }, 60_000);

  it("when reading is qualified, pages that waited for a reader are read again at once, not at the next hour", async () => {
    h = await harness({ adapters: [], handlers: {}, certify: false, model: createModelDouble() });
    await candidates(h, [MODEL_DOUBLE_ID]);
    // A finding kept from a public page under an earlier evidence rule: it waits to be read again (D-076).
    await h.su(`insert into ov.sources (id, family, kind, config, active) values ('02-research-listening:web.demand', '02-research-listening', 'web.demand', '{}', false) on conflict (id) do nothing`);
    await h.su(
      `insert into ov.findings (signal_ids, source_id, family, kind, summary, quote, url, observed_at, products, evidence_strength, meta, dedupe_key)
       values ('{}', '02-research-listening:web.demand', '02-research-listening', 'demand', 'A buyer asks for help', 'Looking for a developer', 'https://forum.example/t/1', $1, '{}', 0.8, '{"buyerIntent":"buyer"}', 'gate-outdated-1')`,
      [h.clock.now()],
    );
    expect(statuses(await runGate(envFor(h), ["extract"]))).toEqual([{ capability: "extract", status: "passed" }]);
    const queued = await h.su(`select key from ov.jobs where class = 'evidence_recheck'`);
    expect(queued).toHaveLength(1);
    expect(String(queued[0]!.key)).toMatch(new RegExp(`^evidence_recheck:${EVIDENCE_RULE}:qualified:`));
  }, 60_000);

  it("a candidate that broke a length limit the instructions never stated is retried once the catalogue has a note for it", async () => {
    // The double writes a 'why' over the schema's limit (400 characters) unless its instructions name a length for it.
    const long = (i: any, call: ModelCall<unknown>) => {
      const o = RESPONDERS.strategist!(i) as any;
      if (call.modelId === MODEL_DOUBLE_ID && !call.system.includes("at most 200 characters")) o.forms = o.forms.map((f: any) => ({ ...f, why: "x".repeat(460) }));
      return o;
    };
    h = await harness({ adapters: [], handlers: {}, certify: false, model: createModelDouble({ overrides: { strategist: long } }) });
    await candidates(h, [MODEL_DOUBLE_ID, MODEL_B]);
    const saved = (REPAIR_NOTES as Record<string, unknown>).schema_invalid;
    delete (REPAIR_NOTES as Record<string, unknown>).schema_invalid;
    try {
      const first = await runGate(envFor(h), ["strategy"]);
      expect(first.results[0]!.detail).toBe(`${MODEL_DOUBLE_ID}: none; ${MODEL_B}: demanding`);
      // Nothing changed: the settled attempt is not repeated.
      expect(statuses(await runGate(envFor(h), ["strategy"]))).toEqual([{ capability: "strategy", status: "certified" }]);
    } finally {
      (REPAIR_NOTES as Record<string, unknown>).schema_invalid = saved;
    }
    // The catalogue now has a note for schema_invalid: a new attempt applies it and the candidate qualifies.
    const second = await runGate(envFor(h), ["strategy"]);
    expect(second.results[0]!.detail).toBe(`${MODEL_DOUBLE_ID}: demanding; ${MODEL_B}: demanding`);
    const latest = (await h.su(`select instructions from ov.role_versions where role_id = 'strategist' order by version desc limit 1`))[0]!.instructions as string;
    expect(latest).toContain("each form's why one sentence of at most 200 characters");
    expect((await h.su(`select count(*)::int as n from ov.gate_attempts where capability = 'strategy'`))[0]!.n).toBe(2);
  }, 90_000);

  it("the owner's first choice is certified as soon as it has passed and takes the work while the others are compared; it is not asked again", async () => {
    const calls: string[] = [];
    h = await harness({ adapters: [], handlers: {}, certify: false, model: createModelDouble({ onCall: (c) => calls.push(`${c.roleId}:${c.modelId}`) }) });
    await candidates(h, [MODEL_DOUBLE_ID, MODEL_B]);
    const perModel = (casesFor("analyse", "dev").length + casesFor("analyse", "gate").length) * 3;
    const question = { question: "How did the week go?", metrics: [] };
    // Each slice runs one case and stops: the slices needed for the first choice alone, and no more.
    const slice = () => envFor(h!, () => true);
    await expect(runRole(h.deps, "analyst", question, { purpose: "live" })).rejects.toMatchObject({ code: "no_qualified_model" });
    let last = await runGate(slice(), ["analyse"]);
    for (let i = 1; i < perModel; i++) last = await runGate(slice(), ["analyse"]);
    expect(last.results).toEqual([{ capability: "analyse", status: "paused", detail: `${MODEL_DOUBLE_ID}: demanding; ${MODEL_B}: none` }]);
    expect(last.more).toBe(true);
    // The attempt is still running, and the first choice already does the work.
    expect(await h.su(`select status, state->'early'->>'modelId' as early from ov.gate_attempts where capability = 'analyse'`)).toEqual([{ status: "running", early: MODEL_DOUBLE_ID }]);
    const live = await runRole(h.deps, "analyst", question, { purpose: "live" });
    expect([live.certified, live.modelId]).toEqual([true, MODEL_DOUBLE_ID]);
    const firstCerts = await h.su(`select cert_hash from ov.model_certificates where capability = 'analyse' and model_id = $1 and valid order by cert_hash`, [MODEL_DOUBLE_ID]);
    expect(firstCerts.length).toBeGreaterThan(0);
    const gateCalls = () => calls.filter((x) => x === `analyst:${MODEL_DOUBLE_ID}`).length;
    const asked = gateCalls();
    expect(asked).toBe(perModel + 1); // its own two sets, and the one live question above

    // The rest of the same attempt compares the other candidate only.
    expect((await runGate(envFor(h), ["analyse"])).results).toEqual([{ capability: "analyse", status: "passed", detail: `${MODEL_DOUBLE_ID}: demanding; ${MODEL_B}: demanding` }]);
    expect(gateCalls()).toBe(asked);
    expect(calls.filter((x) => x === `analyst:${MODEL_B}`)).toHaveLength(perModel);
    const attempts = await h.su(`select status, outcome from ov.gate_attempts where capability = 'analyse'`);
    expect(attempts).toHaveLength(1);
    expect(attempts[0]!.outcome.certified).toEqual([{ modelId: MODEL_DOUBLE_ID, tier: "demanding" }, { modelId: MODEL_B, tier: "demanding" }]);
    // The certificates issued early are the ones in force: none was issued twice or replaced.
    expect(await h.su(`select cert_hash from ov.model_certificates where capability = 'analyse' and model_id = $1 and valid order by cert_hash`, [MODEL_DOUBLE_ID])).toEqual(firstCerts);
    for (const c of firstCerts) expect(attempts[0]!.outcome.certificates).toContain(c.cert_hash);
    expect((await runGate(envFor(h), ["analyse"])).results[0]!.status).toBe("certified");
  }, 90_000);

  it("once the first choice is certified its instructions stand: a later candidate's defect adds no note", async () => {
    const note = REPAIR_NOTES.unverified_number!.copywriter!;
    // The second candidate invents a number unless the instructions carry the repair note for it.
    const inventsB = (i: any, call: ModelCall<any>) => { const o = RESPONDERS.copywriter!(i) as { text: string }; return call.modelId !== MODEL_B || call.system.includes(note) ? o : { ...o, text: `Trusted by 52,000 agencies. ${o.text}`.slice(0, 270) }; };
    h = await harness({ adapters: [], handlers: {}, certify: false, model: createModelDouble({ overrides: { copywriter: inventsB } }) });
    await candidates(h, [MODEL_DOUBLE_ID, MODEL_B]);
    const r = await runGate(envFor(h), ["write"]);
    expect(r.results[0]!.status).toBe("passed");
    expect(r.results[0]!.detail).toMatch(new RegExp(`^${MODEL_DOUBLE_ID}: demanding; ${MODEL_B}: (none|routine)$`));
    // No note was added for the second candidate, so the first choice was never asked again and no new version exists.
    expect((await h.su(`select notes from ov.gate_runs where capability = 'write' order by seq`)).every((x) => x.notes.length === 0)).toBe(true);
    expect(await h.su(`select count(*)::int as n from ov.role_versions where role_id = 'copywriter'`)).toEqual([{ n: 1 }]);
    expect((await h.su(`select count(*)::int as n from ov.gate_runs where capability = 'write' and model_id = $1`, [MODEL_DOUBLE_ID]))[0]!.n).toBe(2);
    const live = await runRole(h.deps, "copywriter", brief, { purpose: "live" });
    expect([live.certified, live.modelId]).toEqual([true, MODEL_DOUBLE_ID]);
  }, 90_000);

  it("a capability with no certified model goes first: every first choice is qualified before any other candidate is compared", async () => {
    const order: string[] = [];
    h = await harness({ adapters: [], handlers: {}, certify: false, model: createModelDouble({ onCall: (c) => order.push(c.modelId) }) });
    await candidates(h, [MODEL_DOUBLE_ID, MODEL_B]);
    const r = await runGate(envFor(h), ["analyse", "review"]);
    expect(statuses(r)).toEqual([{ capability: "review", status: "passed" }, { capability: "analyse", status: "passed" }]);
    expect(order.includes(MODEL_B)).toBe(true);
    // Not one question went to the second candidate before both capabilities had their first choice certified.
    expect(order.slice(0, order.indexOf(MODEL_B)).length).toBe(order.filter((m) => m === MODEL_DOUBLE_ID).length);
    const at = await h.su(`select capability, model_id, min(passed_at) as at from ov.model_certificates where capability in ('analyse', 'review') group by capability, model_id`);
    const firstAt = Math.max(...at.filter((x) => x.model_id === MODEL_DOUBLE_ID).map((x) => new Date(x.at).getTime()));
    const restAt = Math.min(...at.filter((x) => x.model_id === MODEL_B).map((x) => new Date(x.at).getTime()));
    expect(firstAt).toBeLessThanOrEqual(restAt);
  }, 90_000);

  it("asks several questions of a run at once: the same certificates, every answer kept once, and never more in flight than the recorded number", async () => {
    const calls: string[] = [];
    const double = createModelDouble({ onCall: (c) => calls.push(`${c.roleId}:${c.modelId}`) });
    let flying = 0;
    let most = 0;
    // The double answers at once; a short wait keeps questions in flight together, as a real model's answers are.
    const model: typeof double = {
      ...double,
      async generate(call) {
        most = Math.max(most, ++flying);
        try {
          await new Promise((r) => setTimeout(r, 20));
          return await double.generate(call);
        } finally {
          flying--;
        }
      },
    };
    h = await harness({ adapters: [], handlers: {}, certify: false, model });
    await candidates(h, [MODEL_DOUBLE_ID, MODEL_B]);
    const recorded = Number((await h.su(`select value from ov.operating_choices where key = 'gate.concurrent_questions' order by version desc limit 1`))[0]!.value);
    expect(recorded).toBeGreaterThan(1);
    // No width given: the recorded operating choice decides.
    expect((await runGate(envFor(h, () => false, "recorded"), ["analyse"])).results).toEqual([{ capability: "analyse", status: "passed", detail: `${MODEL_DOUBLE_ID}: demanding; ${MODEL_B}: demanding` }]);
    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThanOrEqual(recorded);
    const perModel = (casesFor("analyse", "dev").length + casesFor("analyse", "gate").length) * 3;
    expect(calls.filter((x) => x === `analyst:${MODEL_DOUBLE_ID}`)).toHaveLength(perModel);
    expect(calls.filter((x) => x === `analyst:${MODEL_B}`)).toHaveLength(perModel);
    expect(await h.su(`select count(*)::int as n, count(distinct (run_id, case_id, repeat))::int as different from ov.gate_results`)).toEqual([{ n: perModel * 2, different: perModel * 2 }]);
    expect(await h.su(`select count(*)::int as n from ov.gate_runs where status <> 'passed'`)).toEqual([{ n: 0 }]);
  }, 90_000);

  it("a slice that runs out of time lets the questions in flight finish, keeps their answers and asks the rest in the next slice", async () => {
    const calls: string[] = [];
    h = await harness({ adapters: [], handlers: {}, certify: false, model: createModelDouble({ onCall: (c) => calls.push(c.roleId) }) });
    const total = (casesFor("analyse", "dev").length + casesFor("analyse", "gate").length) * 3;
    // Out of time from the start: each slice asks what three askers can take before the first answer is in.
    const slice = () => envFor(h!, () => true, 3);
    const first = await runGate(slice(), ["analyse"]);
    expect(first.results).toEqual([{ capability: "analyse", status: "paused", detail: `${MODEL_DOUBLE_ID}: none` }]);
    expect(first.more).toBe(true);
    expect(calls.filter((r) => r === "analyst")).toHaveLength(3);
    expect(await h.su(`select count(*)::int as n from ov.gate_results`)).toEqual([{ n: 3 }]);
    let last = first;
    for (let i = 0; i < total && last.results[0]!.status === "paused"; i++) last = await runGate(slice(), ["analyse"]);
    expect(statuses(last)).toEqual([{ capability: "analyse", status: "passed" }]);
    expect(calls.filter((r) => r === "analyst")).toHaveLength(total); // no question was asked twice
    expect(await h.su(`select count(*)::int as n, count(distinct (run_id, case_id, repeat))::int as different from ov.gate_results`)).toEqual([{ n: total, different: total }]);
  }, 90_000);

  it("while a test is under way the briefing can say what is being tested; once the model has passed, the record that work waited for one is closed", async () => {
    h = await harness({ adapters: [], handlers: {}, certify: false, model: createModelDouble({}) });
    // As production records it when no model may take a piece, before the reason can be known; and a record about
    // something else, which a passed test must leave alone.
    const note = (scope: string) =>
      h!.deps.db.tx("ov_app", (c) => openException(c, { kind: "capability", scope, summary: "Production waits: no configured model is certified for routine analyse work as analyst", tried: [], ifNoAnswer: "This work waits.", smallestFix: "Add a stronger model." }));
    await note("capability:no_qualified_model");
    await note("reply:account-1");
    const waits = () => h!.deps.db.tx("ov_app", (c) => modelWaits(c));
    const open = () => h!.su(`select scope from ov.exceptions where kind = 'capability' and state = 'open' order by scope`);
    const before = await waits();
    expect(before.waits.map((w) => w.why)).toEqual(Array(GATE_ORDER.length).fill("testing"));
    expect(before).toMatchObject({ answers: 0, unexplained: 0 });
    // One slice of the test for learning from results: three answers are in, and it is still being tested.
    const slice = () => envFor(h!, () => true, 3);
    let last = await runGate(slice(), ["analyse"]);
    expect(last.results[0]!.status).toBe("paused");
    const during = await waits();
    expect(during.answers).toBe(3);
    expect(testingLine(during)).toMatch(/ 3 test answers are in so far\. Nothing is needed from you\.$/);
    expect(modelWaitOf({ kind: "capability", scope: "capability:no_qualified_model" }, during)).toBe("testing");
    expect(await open()).toEqual([{ scope: "capability:no_qualified_model" }, { scope: "reply:account-1" }]);
    const total = (casesFor("analyse", "dev").length + casesFor("analyse", "gate").length) * 3;
    for (let i = 0; i < total && last.results[0]!.status === "paused"; i++) last = await runGate(slice(), ["analyse"]);
    expect(statuses(last)).toEqual([{ capability: "analyse", status: "passed" }]);
    // Learning from results has its tested model: it is no longer named, and the record that work waited is closed.
    const after = await waits();
    expect(after.waits.map((w) => w.capability)).toEqual(GATE_ORDER.filter((cap) => cap !== "analyse"));
    expect(await open()).toEqual([{ scope: "reply:account-1" }]);
  }, 90_000);

  it("a provider that stops answering while several questions are in flight pauses the attempt once and keeps the answers that arrived", async () => {
    let down = true;
    let started = 0;
    const double = createModelDouble({});
    const model: typeof double = {
      ...double,
      async generate(call) {
        // Three questions start together. The second is refused at once; the two in flight with it are answered.
        const mine = ++started;
        if (down && mine === 2) {
          const e = new Error("the provider timed out");
          e.name = "TimeoutError";
          throw e;
        }
        await new Promise((r) => setTimeout(r, down ? 200 : 5));
        return double.generate(call);
      },
    };
    h = await harness({ adapters: [], handlers: {}, certify: false, model });
    expect(statuses(await runGate(envFor(h, () => false, 3), ["analyse"]))).toEqual([{ capability: "analyse", status: "unavailable" }]);
    expect(started).toBe(3); // nothing more was asked once the provider had failed to answer
    expect(await h.su(`select count(*)::int as n from ov.gate_results`)).toEqual([{ n: 2 }]);
    expect(await openExceptions(h, "model_gate_unavailable")).toHaveLength(1);
    down = false;
    const total = (casesFor("analyse", "dev").length + casesFor("analyse", "gate").length) * 3;
    expect(statuses(await runGate(envFor(h, () => false, 3), ["analyse"]))).toEqual([{ capability: "analyse", status: "passed" }]);
    // The two answers that arrived were not asked for again: the refused question and the rest were.
    expect(started).toBe(3 + total - 2);
    expect(await h.su(`select count(*)::int as n, count(distinct (run_id, case_id, repeat))::int as different from ov.gate_results`)).toEqual([{ n: total, different: total }]);
    expect(await openExceptions(h, "model_gate_unavailable")).toEqual([]);
    expect(await h.su(`select count(*)::int as n from ov.gate_attempts`)).toEqual([{ n: 1 }]);
  }, 90_000);

  it("counts the answers a balance reading does not show yet: with several questions in flight it stops while the reserve is still whole", async () => {
    const calls: string[] = [];
    const double = createModelDouble({ onCall: (c) => calls.push(c.roleId) });
    // Every answer is charged ten cents.
    const model: typeof double = {
      ...double,
      async generate(call) {
        await new Promise((r) => setTimeout(r, 20));
        const answer = await double.generate(call);
        return { ...answer, usage: { ...answer.usage, costUsd: 0.1 } };
      },
    };
    h = await harness({ adapters: [], handlers: {}, certify: false, model });
    // One reading of $1.00, taken before the first question and not refreshed while the slice runs (the provider's
    // figure is read at most once a minute). $0.40 of it is kept for running work.
    const stale = performance.now();
    let reading = { balanceUsd: 1, reserveUsd: 0.4, readAt: stale };
    const env = (): GateEnv => ({ ...envFor(h!, () => false, 3), credit: async () => reading });
    const first = await runGate(env(), ["analyse"]);
    expect(statuses(first)).toEqual([{ capability: "analyse", status: "needs_credit" }]);
    // Three were asked before any charge was known. Each later question is weighed against what the earlier ones
    // will have cost: a fourth and a fifth fit, a sixth would leave less than one answer above the reserve.
    expect(calls.filter((r) => r === "analyst")).toHaveLength(5);
    expect(await h.su(`select count(*)::int as n from ov.gate_results`)).toEqual([{ n: 5 }]);
    const open = await h.su(`select summary from ov.exceptions where kind = 'model_gate_needs_credit' and state = 'open'`);
    expect(open).toHaveLength(1);
    expect(open[0]!.summary).toMatch(/So far 5 of about \d+ answers are in, for \$0\.50/);
    // The record reads back as the figures the dashboard explains the stop from: every model here has answered, so
    // the whole rest is estimated, at the ten cents each answer has cost.
    const total = (casesFor("analyse", "dev").length + casesFor("analyse", "gate").length) * 3;
    const facts = readCreditStop("analyse", open[0]!.summary);
    expect(facts).toMatchObject({ models: [MODEL_DOUBLE_ID], balanceUsd: 1, reserveUsd: 0.4, done: 5, expected: total, spentUsd: 0.5, unpriced: 0, live: false });
    expect(facts!.remainingUsd).toBeCloseTo((total - 5) * 0.1, 2);

    // Credit is added and read afresh: the attempt carries on, and no question is asked twice.
    reading = { balanceUsd: 20, reserveUsd: 0.4, readAt: performance.now() };
    expect(statuses(await runGate(env(), ["analyse"]))).toEqual([{ capability: "analyse", status: "passed" }]);
    expect(calls.filter((r) => r === "analyst")).toHaveLength(total);
    expect(await openExceptions(h, "model_gate_needs_credit")).toEqual([]);
  }, 90_000);

  it("a stop while the first choice is part-way and its fallback has not been asked: the estimate covers the test begun and says the other has none", async () => {
    const double = createModelDouble({});
    // Every answer is charged ten cents.
    const model: typeof double = {
      ...double,
      async generate(call) {
        const answer = await double.generate(call);
        return { ...answer, usage: { ...answer.usage, costUsd: 0.1 } };
      },
    };
    h = await harness({ adapters: [], handlers: {}, certify: false, model });
    await candidates(h, [MODEL_DOUBLE_ID, MODEL_B]);
    // $1.00 with $0.40 kept back: at ten cents an answer the first model's test stops after a handful of answers.
    const reading = { balanceUsd: 1, reserveUsd: 0.4, readAt: performance.now() };
    const first = await runGate({ ...envFor(h), credit: async () => reading }, ["analyse"]);
    expect(statuses(first)).toEqual([{ capability: "analyse", status: "needs_credit" }]);
    const open = await h.su(`select summary from ov.exceptions where kind = 'model_gate_needs_credit' and state = 'open'`);
    expect(open).toHaveLength(1);
    const per = (casesFor("analyse", "dev").length + casesFor("analyse", "gate").length) * 3;
    const facts = readCreditStop("analyse", open[0]!.summary);
    expect(facts).toMatchObject({ models: [MODEL_DOUBLE_ID, MODEL_B], expected: per * 2, unpriced: 1, live: false });
    expect(facts!.done).toBeGreaterThan(0);
    expect(facts!.done).toBeLessThan(per);
    expect(await h.su(`select distinct r.model_id from ov.gate_results g join ov.gate_runs r on r.id = g.run_id`)).toEqual([{ model_id: MODEL_DOUBLE_ID }]);
    // What the first model's unanswered questions will cost at its own price; nothing is guessed for the other.
    expect(facts!.spentUsd).toBeCloseTo(facts!.done * 0.1, 2);
    expect(facts!.remainingUsd).toBeCloseTo((per - facts!.done) * 0.1, 2);
    expect(open[0]!.summary).toContain("Finishing the tests already begun is estimated at about");
    expect(open[0]!.summary).toContain("1 of the models has not answered yet, so the rest has no estimate.");
  }, 90_000);

  it("stops short of the credit that running work needs: one exception with what it has cost and what is left; it resumes after a top-up", async () => {
    const calls: string[] = [];
    let balanceUsd = 5;
    // Credit runs down to the reserve after four answers.
    const spend = createModelDouble({ onCall: (c) => { calls.push(c.roleId); if (calls.filter((r) => r === "analyst").length === 4) balanceUsd = 0.4; } });
    h = await harness({ adapters: [], handlers: {}, certify: false, model: spend });
    const env = (): GateEnv => ({ ...envFor(h!), credit: async () => ({ balanceUsd, reserveUsd: 0.4 }) });
    const first = await runGate(env(), ["analyse"]);
    expect(first.results).toEqual([{ capability: "analyse", status: "needs_credit", detail: `${MODEL_DOUBLE_ID}: none` }]);
    expect(first.more).toBe(false);
    expect(calls.filter((r) => r === "analyst")).toHaveLength(4);
    const open = await h.su(`select summary, smallest_fix from ov.exceptions where kind = 'model_gate_needs_credit' and state = 'open'`);
    expect(open).toHaveLength(1);
    expect(open[0]!.summary).toMatch(/waiting for AI credit\. \$0\.40 is left with the model provider, and \$0\.40 of it is kept for the work already running\. So far 4 of about \d+ answers are in/);
    expect(open[0]!.smallest_fix).toMatch(/Add AI Gateway credits/);
    // These answers reported no cost: what was spent and what is left to pay are unknown, never zero.
    expect(readCreditStop("analyse", open[0]!.summary)).toMatchObject({ done: 4, spentUsd: null, remainingUsd: null, unpriced: 0 });
    // Asking again without credit asks nothing and opens nothing new.
    expect(statuses(await runGate(env(), ["analyse"]))).toEqual([{ capability: "analyse", status: "needs_credit" }]);
    expect(calls.filter((r) => r === "analyst")).toHaveLength(4);
    expect(await h.su(`select count(*)::int as n from ov.exceptions where kind = 'model_gate_needs_credit'`)).toEqual([{ n: 1 }]);
    expect(await h.su(`select count(*)::int as n from ov.gate_attempts where status = 'running'`)).toEqual([{ n: 1 }]);

    // Credit is added: the same attempt carries on where it stopped, and the exception closes.
    balanceUsd = 20;
    const total = (casesFor("analyse", "dev").length + casesFor("analyse", "gate").length) * 3;
    expect(statuses(await runGate(env(), ["analyse"]))).toEqual([{ capability: "analyse", status: "passed" }]);
    expect(calls.filter((r) => r === "analyst")).toHaveLength(total); // no question was asked twice
    expect(await openExceptions(h, "model_gate_needs_credit")).toEqual([]);
    expect(await h.su(`select count(*)::int as n from ov.gate_attempts`)).toEqual([{ n: 1 }]);
  }, 90_000);

  it("the reserve is what live work was charged over the last week, carried over the low-balance lead time; an unreadable balance is unknown", async () => {
    let fail = false;
    const model = Object.assign(createModelDouble(), { credits: async () => { if (fail) throw new Error("credits endpoint down"); return { amountMinor: 918, currency: "USD", detail: "test" }; } });
    h = await harness({ adapters: [], handlers: {}, model });
    const now = h.clock.now();
    const run = (purpose: string, usd: number, daysAgo: number) =>
      h!.su(
        `insert into ov.role_runs (role_id, role_version, capability, purpose, cert_hash, certified, model_id, prompt_hash, status, duration_ms, cost_usd, created_at)
         values ('analyst', 1, 'analyse', $1, 'x', true, $2, 'p', 'ok', 10, $3, $4)`,
        [purpose, MODEL_DOUBLE_ID, usd, new Date(now.getTime() - daysAgo * 86_400_000)],
      );
    await run("live", 0.42, 1);
    await run("live", 0.28, 6);
    await run("live", 9, 8); // older than the week
    await run("gate", 5, 1); // qualification is not running work
    const lead = Number((await h.su(`select value from ov.operating_choices where key = 'alerts.low_balance_runway_hours' order by version desc limit 1`))[0]!.value);
    const read = creditReader(h.deps, h.deps.db.tx)!;
    const got = await read();
    expect(got!.balanceUsd).toBeCloseTo(9.18, 6);
    expect(got!.reserveUsd).toBeCloseTo((0.7 / (7 * 24)) * lead, 6);
    // A second reader, with the endpoint failing: nothing is known, so nothing is held back.
    fail = true;
    expect(await creditReader(h.deps, h.deps.db.tx)!()).toBeNull();
  }, 60_000);

  it("slices resume without repeating a case; an attempt whose instructions a deploy replaced ends at once, unasked, and the new ones are tested", async () => {
    const calls: string[] = [];
    h = await harness({ adapters: [], handlers: {}, certify: false, model: createModelDouble({ onCall: (c) => calls.push(c.roleId) }) });
    // Each slice runs one case and stops (the time check runs only after a case has run).
    const slice = () => envFor(h!, () => true);
    const first = await runGate(slice(), ["analyse"]);
    expect(statuses(first)).toEqual([{ capability: "analyse", status: "paused" }]);
    expect(first.more).toBe(true);
    const v1 = (await h.su(`select instructions from ov.role_versions where role_id = 'analyst' order by version desc limit 1`))[0]!.instructions;
    await h.deps.db.tx("ov_gate", (c) => insertRoleVersion(c, ROLE_SPECS.analyst as never, `${v1}\nState the sample size of every metric you cite.`));
    // The next slice ends the attempt begun under the replaced instructions without asking it another question (the
    // rest of its answers would be paid for and refused at the commit, D-091) and starts on the deployed ones.
    let last = await runGate(slice(), ["analyse"]);
    const attempts = () => h!.su(
      `select a.status, a.outcome->>'reason' as reason,
              (select count(*)::int from ov.gate_results g join ov.gate_runs r on r.id = g.run_id where r.attempt_id = a.id) as answers,
              (select count(*)::int from ov.gate_runs r where r.attempt_id = a.id and r.status = 'running') as open
         from ov.gate_attempts a order by a.seq`,
    );
    expect(await attempts()).toEqual([
      { status: "superseded", reason: "the instructions changed while the attempt ran", answers: 1, open: 0 },
      { status: "running", reason: null, answers: 1, open: 1 },
    ]);
    let slices = 2;
    while (last.more && slices < 100) {
      last = await runGate(slice(), ["analyse"]);
      slices++;
    }
    expect(statuses(last)).toEqual([{ capability: "analyse", status: "passed" }]);
    const total = (casesFor("analyse", "dev").length + casesFor("analyse", "gate").length) * 3;
    expect(slices).toBe(1 + total);
    // One answer under the replaced instructions, then every (case, repeat) once under the deployed ones.
    expect(calls.filter((r) => r === "analyst")).toHaveLength(1 + total);
    expect((await attempts()).map((x) => [x.status, x.answers, x.open])).toEqual([["superseded", 1, 0], ["passed", total, 0]]);
    expect((await runRole(h.deps, "analyst", { question: "How did the week go?", metrics: [] }, { purpose: "live" })).certified).toBe(true);
  }, 60_000);

  it("an attempt begun for other models than the owner lists now ends at once, and the listed ones are tested", async () => {
    h = await harness({ adapters: [], handlers: {}, certify: false, model: createModelDouble() });
    const slice = () => envFor(h!, () => true);
    expect(statuses(await runGate(slice(), ["analyse"]))).toEqual([{ capability: "analyse", status: "paused" }]);
    await candidates(h, [MODEL_B]);
    expect(statuses(await runGate(envFor(h), ["analyse"]))).toEqual([{ capability: "analyse", status: "passed" }]);
    expect((await h.su(`select status, candidates, outcome->>'reason' as reason from ov.gate_attempts order by seq`))).toEqual([
      { status: "superseded", candidates: [MODEL_DOUBLE_ID], reason: "the listed models changed while the attempt ran" },
      { status: "passed", candidates: [MODEL_B], reason: null },
    ]);
    expect((await runs(h, "analyse")).map((x) => [x.model_id, x.status, x.results > 0])).toEqual([[MODEL_DOUBLE_ID, "failed", true], [MODEL_B, "passed", true], [MODEL_B, "passed", true]]);
  }, 60_000);

  it("runs as a scheduled job and continues in follow-on jobs when a slice runs out of time", async () => {
    let slow = true;
    // A short lease (twice a one-second function limit) and one slow model call make the first slice run out of time.
    h = await harness({
      adapters: [], handlers: { model_gate: modelGateHandler }, certify: false, host: { ...TEST_HOST, maxFunctionSeconds: 1 },
      model: createModelDouble({ overrides: { extractor: (i) => { if (slow) { slow = false; const until = Date.now() + 1200; while (Date.now() < until) { /* a slow provider call */ } } return RESPONDERS.extractor!(i); } } }),
    });
    await h.su(`delete from ov.schedules where id <> 'model_gate'`);
    for (let i = 0; i < 200; i++) {
      await h.tick();
      const pending = await h.su(`select count(*)::int as n from ov.jobs where class = 'model_gate' and state in ('queued', 'running', 'deferred')`);
      if (pending[0]!.n === 0) break;
    }
    expect((await h.su(`select count(*)::int as n from ov.jobs where key like 'model_gate:continue:%'`))[0]!.n).toBeGreaterThan(0);
    expect(await h.su(`select capability, status from ov.gate_attempts order by capability`)).toEqual(GATE_ORDER.map((c) => ({ capability: c, status: "passed" })).sort((a, b) => a.capability.localeCompare(b.capability)));
  }, 120_000);
});

/**
 * Strategy work goes before further model tests (D-083): the marketing strategy and the plan of each campaign ask
 * their model once, and the model check draws on the same prepaid credit. While that work is about to ask, or is
 * asking, no test is begun or continued; a test is never held for work that cannot run or would not be taken up.
 */
describe("strategy work goes before further model tests", () => {
  const certifyFor = (x: Harness, ...capabilities: string[]) =>
    x.t.db.tx("ov_gate", async (c) => {
      for (const capability of capabilities) await issueCertificates(c, { capability, modelId: MODEL_DOUBLE_ID, report: { fixture: "test" }, at: x.clock.now() });
    });
  /** `capability`: the test that asks (none: any test but the reader's own). */
  const first = (x: Harness, capability?: string) => strategyWorkFirst(x.deps, gateTx(x.deps.db.tx), x.clock.now(), capability);
  const withStrategyFirst = (x: Harness, outOfTime: () => boolean = () => false): GateEnv => ({ ...envFor(x, outOfTime), workFirst: (capability) => first(x, capability) });
  /** A job as the engine would have left it: due now unless `inSeconds` says later. */
  const job = (x: Harness, o: { key: string; cls: string; state?: "queued" | "deferred" | "running"; inSeconds?: number; wake?: string; payload?: Record<string, unknown> }) =>
    x.su(
      `insert into ov.jobs (key, class, payload, state, due_at, wake_condition, defer_reason, lease_until, fairness_key, evidence_class)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $2, 'simulated')`,
      [o.key, o.cls, o.payload ?? {}, o.state ?? "queued", new Date(x.clock.now().getTime() + (o.inSeconds ?? 0) * 1000), o.wake ?? null, o.wake ? "test" : null, o.state === "running" ? new Date(x.clock.now().getTime() + 600_000) : null],
    );
  const clearJobs = (x: Harness) => x.su(`delete from ov.jobs where class in ('strategy', 'campaign_plan', 'evidence_recheck', 'discover')`);

  it("a strategy run that is due holds every test, begun or not; once it has run the tests go on where they stopped", async () => {
    const calls: string[] = [];
    h = await harness({ adapters: [], handlers: {}, certify: false, model: createModelDouble({ onCall: (c) => calls.push(c.roleId) }) });
    await certifyFor(h, "extract", "strategy");
    // One question of the analyst's test is asked and the slice ends: a test that has begun.
    expect(statuses(await runGate(withStrategyFirst(h, () => true), ["analyse"]))).toEqual([{ capability: "analyse", status: "paused" }]);
    const asked = calls.length;
    expect(asked).toBeGreaterThan(0);
    const kept = (await h.su(`select count(*)::int as n from ov.gate_results`))[0]!.n;

    await job(h, { key: "strategy:scheduled", cls: "strategy" });
    const held = await runGate(withStrategyFirst(h), ["write", "analyse"]);
    expect(held).toEqual({ results: [{ capability: "write", status: "waiting", detail: STRATEGY_FIRST }, { capability: "analyse", status: "waiting", detail: STRATEGY_FIRST }], more: false });
    // Nothing was asked, no test of the writer was begun, and the answers the analyst's test has are kept.
    expect(calls.length).toBe(asked);
    expect(await h.su(`select capability, status from ov.gate_attempts order by capability`)).toEqual([{ capability: "analyse", status: "running" }]);
    expect((await h.su(`select count(*)::int as n from ov.gate_results`))[0]!.n).toBe(kept);

    // The strategy run has finished: the analyst's test goes on from its kept answers and passes.
    await h.su(`update ov.jobs set state = 'succeeded' where class = 'strategy'`);
    expect(statuses(await runGate(withStrategyFirst(h), ["analyse"]))).toEqual([{ capability: "analyse", status: "passed" }]);
    expect((await h.su(`select count(*)::int as n from ov.gate_attempts where capability = 'analyse'`))[0]!.n).toBe(1);
  }, 90_000);

  it("no test is held for strategy work that cannot run or that the scheduler would not take now", async () => {
    h = await harness({ adapters: [], handlers: {}, certify: false, model: createModelDouble({}) });
    expect(await first(h)).toBeNull();

    // A run is due, but the marketing lead and the planner have no tested model: their own test must not wait for it.
    await certifyFor(h, "extract");
    await job(h, { key: "strategy:a", cls: "strategy" });
    expect(await first(h)).toBeNull();
    expect(statuses(await runGate(withStrategyFirst(h), ["strategy"]))).toEqual([{ capability: "strategy", status: "passed" }]);
    // Now it can run, and it is due: everything else waits for it. The same while it is running.
    expect(await first(h)).toBe(STRATEGY_FIRST);
    await clearJobs(h);
    await job(h, { key: "strategy:b", cls: "strategy", state: "running" });
    expect(await first(h)).toBe(STRATEGY_FIRST);

    // The reader of its evidence lost its tested model: the strategy cannot be written, so nothing waits for it.
    await h.su(`delete from ov.model_certificates where capability = 'extract'`);
    expect(await first(h)).toBeNull();
    await certifyFor(h, "extract");
    expect(await first(h)).toBe(STRATEGY_FIRST);

    // A run that set its own later time to try again, for want of a tested model, is not waited for.
    await clearJobs(h);
    await job(h, { key: "strategy:c", cls: "strategy", state: "deferred", inSeconds: 3600, wake: "capability" });
    expect(await first(h)).toBeNull();

    // One that waits for the provider itself is: a test would spend the credit it waits for. The planning of a
    // campaign that waits so holds a test too, and neither does once everything is paused.
    await clearJobs(h);
    await job(h, { key: "strategy:p", cls: "strategy", state: "deferred", inSeconds: 3600, wake: "provider" });
    expect(await first(h)).toBe(STRATEGY_FIRST);
    await h.su(`insert into ov.pause_controls (scope_kind, scope_id, paused, reason) values ('org', 'org', true, 'test')`);
    expect(await first(h)).toBeNull();
    await h.su(`delete from ov.pause_controls`);

    // One that waits for earlier findings to be read again is about to run: every test waits for it for as long as
    // it does, whether or not a re-reading run is under way. Production, 2026-12-25: the re-reading had left findings
    // for a reader tested for demanding work, no reading was under way, and the copywriting test would have begun
    // ahead of the reader's own and used the credit the strategy needed.
    await clearJobs(h);
    await job(h, { key: "strategy:d", cls: "strategy", state: "deferred", inSeconds: 3600, wake: "evidence" });
    expect(await first(h)).toBe(STRATEGY_FIRST);
    expect(await first(h, "write")).toBe(STRATEGY_FIRST);
    expect((await runGate(withStrategyFirst(h), ["write"])).results).toEqual([{ capability: "write", status: "waiting", detail: STRATEGY_FIRST }]);
    // The reader's own test is the one that is not held: it is what gives that reading its model. Not while a
    // re-reading run is due either (the same day: such a run could do nothing without it, and held it), and not
    // when the strategy run's own look is due.
    expect(await first(h, "extract")).toBeNull();
    await job(h, { key: "evidence_recheck:now", cls: "evidence_recheck" });
    expect(await first(h, "extract")).toBeNull();
    expect(await first(h, "write")).toBe(STRATEGY_FIRST);
    await h.su(`update ov.jobs set due_at = $1 where key = 'strategy:d'`, [h.clock.now()]);
    expect(await first(h, "extract")).toBeNull();
    expect(await first(h, "write")).toBe(STRATEGY_FIRST);
    // While the strategy run is running, every test waits, the reader's too.
    await h.su(`update ov.jobs set state = 'running', lease_no = 1, lease_until = now() + interval '10 minutes' where key = 'strategy:d'`);
    expect(await first(h, "extract")).toBe(STRATEGY_FIRST);
    // Paused, nothing waits for it.
    await h.su(`update ov.jobs set state = 'deferred', lease_until = null where key = 'strategy:d'`);
    await h.su(`insert into ov.pause_controls (scope_kind, scope_id, paused, reason) values ('org', 'org', true, 'test')`);
    expect(await first(h, "write")).toBeNull();
    await h.su(`delete from ov.pause_controls`);

    // The same for one that waits for research already found: every test but the reader's waits, whether the
    // buyers' reader is going through those pages at that moment or not.
    await clearJobs(h);
    await h.su(`insert into ov.sources (id, family, kind, config, active) values ('02-research-listening:web.demand', '02-research-listening', 'web.demand', '{}', true) on conflict (id) do nothing`);
    await job(h, { key: "strategy:r", cls: "strategy", state: "deferred", inSeconds: 1200, wake: "research" });
    expect(await first(h, "write")).toBe(STRATEGY_FIRST);
    expect(await first(h, "extract")).toBeNull();
    await job(h, { key: "discover:demand:found:now", cls: "discover", payload: { sourceId: "02-research-listening:web.demand", foundOnly: true } });
    expect(await first(h, "write")).toBe(STRATEGY_FIRST);
    expect(await first(h, "extract")).toBeNull();
    // The reader's own test still waits for a run that is due and waits for no reading, and for one that waits for
    // the provider.
    await clearJobs(h);
    await job(h, { key: "strategy:due", cls: "strategy" });
    expect(await first(h, "extract")).toBe(STRATEGY_FIRST);
    await clearJobs(h);
    await job(h, { key: "strategy:p2", cls: "strategy", state: "deferred", inSeconds: 3600, wake: "provider" });
    expect(await first(h, "extract")).toBe(STRATEGY_FIRST);

    // A job the scheduler would not take: everything is paused, or its job class is isolated.
    await clearJobs(h);
    await job(h, { key: "strategy:e", cls: "strategy" });
    expect(await first(h)).toBe(STRATEGY_FIRST);
    await h.su(`insert into ov.pause_controls (scope_kind, scope_id, paused, reason) values ('org', 'org', true, 'test')`);
    expect(await first(h)).toBeNull();
    await h.su(`delete from ov.pause_controls`);
    await h.su(`insert into ov.job_class_isolation (job_class, isolated_at, reason) values ('strategy', $1, 'test')`, [h.clock.now()]);
    expect(await first(h)).toBeNull();
    await h.su(`delete from ov.job_class_isolation`);
    expect(await first(h)).toBe(STRATEGY_FIRST);
  }, 90_000);

  it("the planning of a campaign that has no plan yet goes first too; a planned, declined or closed one holds nothing", async () => {
    h = await harness({ adapters: [], handlers: {}, certify: false, model: createModelDouble({}) });
    await certifyFor(h, "extract", "strategy");
    const strategy = (await h.su(`insert into ov.strategies (version, body, input_hash, reason, evidence_class) values (1, '{}', 'test', 'first', 'simulated') returning id`))[0]!.id;
    const campaign = async (key: string, o: { state?: string; proposal?: unknown } = {}) =>
      (await h!.su(
        `insert into ov.campaigns (key, strategy_id, product, title, seed, proposal, state, evidence_class) values ($1, $2, 'marketplace', 'A campaign', '{}', $3::jsonb, $4, 'simulated') returning id`,
        [key, strategy, JSON.stringify(o.proposal ?? null), o.state ?? "proposed"],
      ))[0]!.id as string;

    const unplanned = await campaign("unplanned");
    await job(h, { key: "campaign_plan:unplanned", cls: "campaign_plan", payload: { campaignId: unplanned } });
    expect(await first(h)).toBe(STRATEGY_FIRST);
    // The same job told to close the campaign asks no model.
    await clearJobs(h);
    await job(h, { key: "campaign_plan:closing", cls: "campaign_plan", payload: { campaignId: unplanned, closed: true } });
    expect(await first(h)).toBeNull();

    // A planned campaign's later check asks no model, and nor does one a person declined before it was planned.
    await clearJobs(h);
    const planned = await campaign("planned", { proposal: { concept: "x" } });
    await job(h, { key: "campaign_plan:planned", cls: "campaign_plan", payload: { campaignId: planned, check: 1 } });
    expect(await first(h)).toBeNull();
    const declined = await campaign("declined", { state: "declined" });
    await job(h, { key: "campaign_plan:declined", cls: "campaign_plan", payload: { campaignId: declined } });
    expect(await first(h)).toBeNull();
  }, 60_000);

  it("work that waited for a tested model is taken up at the next pulse once a model has passed, not at its own later time", async () => {
    h = await harness({ adapters: [], handlers: {}, certify: false, model: createModelDouble({}) });
    await job(h, { key: "produce:waits", cls: "produce", state: "deferred", inSeconds: 1200, wake: "capability" });
    await job(h, { key: "strategy:waits", cls: "strategy", state: "deferred", inSeconds: 1200, wake: "evidence" });
    await job(h, { key: "discover:later", cls: "discover", inSeconds: 1200 });
    expect(statuses(await runGate(envFor(h), ["analyse"]))).toEqual([{ capability: "analyse", status: "passed" }]);
    const due = await h.su(`select key, due_at <= $1 as due from ov.jobs where key in ('produce:waits', 'strategy:waits', 'discover:later') order by key`, [h.clock.now()]);
    expect(due).toEqual([{ key: "discover:later", due: false }, { key: "produce:waits", due: true }, { key: "strategy:waits", due: false }]);
  }, 60_000);

  it("as a scheduled job the model check waits for a strategy run that is due, then tests at its next check", async () => {
    let finish = false;
    let strategyRuns = 0;
    // The strategy job stands in for the real one: until told to finish it stays due.
    const strategyJob: Handler = async (ctx) => {
      strategyRuns++;
      return finish ? { kind: "done" } : { kind: "defer", dueAt: ctx.now, wake: "capability", reason: "test: still to run" };
    };
    const calls: string[] = [];
    h = await harness({ adapters: [], handlers: { model_gate: modelGateHandler, strategy: strategyJob }, certify: false, model: createModelDouble({ onCall: (c) => calls.push(c.roleId) }) });
    await h.su(`delete from ov.schedules where id <> 'model_gate'`);
    await certifyFor(h, "extract", "strategy");
    await job(h, { key: "strategy:scheduled", cls: "strategy" });
    await h.tick();
    expect(strategyRuns).toBeGreaterThan(0);
    // The model check ran and asked nothing: every test waits, and no follow-on check was queued.
    const ran = await h.su(`select result from ov.jobs where class = 'model_gate' and state = 'succeeded'`);
    expect(ran.length).toBe(1);
    expect((ran[0]!.result.capabilities as Array<{ status: string; detail?: string }>).filter((x) => x.status === "waiting").every((x) => x.detail === STRATEGY_FIRST)).toBe(true);
    expect((ran[0]!.result.capabilities as Array<{ status: string }>).some((x) => x.status === "waiting")).toBe(true);
    expect(calls.length).toBe(0);
    expect((await h.su(`select count(*)::int as n from ov.gate_attempts`))[0]!.n).toBe(0);
    expect((await h.su(`select count(*)::int as n from ov.jobs where key like 'model_gate:continue:%'`))[0]!.n).toBe(0);

    // The strategy run finishes; at its next scheduled check the model check tests everything that waited.
    finish = true;
    const cadence = Number((await h.su(`select value from ov.operating_choices where key = 'schedule.cadence_seconds' and scope = 'schedule:model_gate'`))[0]!.value);
    for (let i = 0; i < 400; i++) {
      await h.tick();
      const left = await h.su(`select count(*)::int as n from ov.gate_attempts where status = 'passed'`);
      if (left[0]!.n >= GATE_ORDER.length - 2) break;
      const pending = await h.su(`select count(*)::int as n from ov.jobs where class = 'model_gate' and state in ('queued', 'running', 'deferred') and due_at <= $1`, [h.clock.now()]);
      if (pending[0]!.n === 0) h.clock.advance(cadence);
    }
    const attempts = await h.su(`select capability, status from ov.gate_attempts order by capability`);
    expect(attempts.every((a) => a.status === "passed")).toBe(true);
    expect(attempts.map((a) => a.capability)).toEqual(expect.arrayContaining(["analyse", "classify", "editorial", "review", "write"]));
  }, 180_000);
});
