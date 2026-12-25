/**
 * Scenario 5 (plan section 13): the private model gate, through the production role harness, with the deterministic
 * double at the model boundary. A sound double is certified on both sets at both tiers; a broken double is certified
 * for no tier it failed (a failure on routine cases leaves the capability out of live use, a failure only on demanding
 * cases leaves it routine work only); repair reads development results only; every configured candidate is compared
 * on the same cases, and each is certified for exactly the tiers it passed; every candidate failing reverts to an
 * earlier configuration that passes again; a provider outage pauses the attempt with one exception; work is sliced
 * across jobs; prompts never carry case ids or expectations.
 */
import { afterEach, describe, expect, it } from "vitest";
import { EVIDENCE_RULE } from "../../src/families/evidence";
import { harness, TEST_HOST, type Harness } from "../support/harness";
import { createModelDouble, MODEL_DOUBLE_ID, RESPONDERS } from "../../packages/emulators/src/model-double";
import { ModelOutputInvalid, ModelRequestRejected, type ModelCall } from "../../src/roles/model";
import { runRole, insertRoleVersion } from "../../src/roles/harness";
import { ROLE_SPECS } from "../../src/roles/specs";
import { GATE_CASES, casesFor } from "../../src/gate/cases";
import { REPAIR_NOTES } from "../../src/gate/notes";
import { GATE_ORDER, gateTx, modelGateHandler, runGate, type GateEnv } from "../../src/gate/runner";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const MODEL_B = "test-double/deterministic-2";

const envFor = (x: Harness, outOfTime: () => boolean = () => false): GateEnv => ({ deps: x.deps, tx: gateTx(x.deps.db.tx), jobId: null, workerId: "test-worker", claimSeconds: 600, outOfTime });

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

  it("compares every candidate: a held-out failure on demanding cases adds no note and leaves that model routine work; each task goes to a model qualified for it", async () => {
    h = await harness({
      adapters: [], handlers: {}, certify: false,
      model: createModelDouble({ overrides: { reviewer: (i, call) => (call.modelId === MODEL_DOUBLE_ID && /Forbes/.test(i.asset.text) ? { pass: true, score: 0.9, defects: [] } : RESPONDERS.reviewer!(i)) } }),
    });
    await candidates(h, [MODEL_DOUBLE_ID, MODEL_B]);
    expect((await runGate(envFor(h), ["review"])).results).toEqual([{ capability: "review", status: "passed", detail: `${MODEL_DOUBLE_ID}: routine; ${MODEL_B}: demanding` }]);
    // Both run the development set, then both run the held-out set under the same instructions: the first to pass
    // does not end the comparison.
    expect((await h.su(`select model_id, phase, tier, status, notes, report->>'tier' as earned from ov.gate_runs where capability = 'review' order by seq`)).map((x) => [x.model_id, x.phase, x.tier, x.status, x.notes, x.earned])).toEqual([
      [MODEL_DOUBLE_ID, "dev", "demanding", "passed", [], "demanding"],
      [MODEL_B, "dev", "demanding", "passed", [], "demanding"],
      [MODEL_DOUBLE_ID, "gate", "demanding", "failed", [], "routine"],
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

  it("slices resume without repeating a case; instructions changed mid-attempt supersede it and the new ones are tested", async () => {
    const calls: string[] = [];
    h = await harness({ adapters: [], handlers: {}, certify: false, model: createModelDouble({ onCall: (c) => calls.push(c.roleId) }) });
    // Each slice runs one case and stops (the time check runs only after a case has run).
    const slice = () => envFor(h!, () => true);
    const first = await runGate(slice(), ["analyse"]);
    expect(statuses(first)).toEqual([{ capability: "analyse", status: "paused" }]);
    expect(first.more).toBe(true);
    const v1 = (await h.su(`select instructions from ov.role_versions where role_id = 'analyst' order by version desc limit 1`))[0]!.instructions;
    await h.deps.db.tx("ov_gate", (c) => insertRoleVersion(c, ROLE_SPECS.analyst as never, `${v1}\nState the sample size of every metric you cite.`));
    let last = first;
    let slices = 1;
    while (last.more && slices < 100) {
      last = await runGate(slice(), ["analyse"]);
      slices++;
    }
    expect(statuses(last)).toEqual([{ capability: "analyse", status: "superseded" }]);
    const total = (casesFor("analyse", "dev").length + casesFor("analyse", "gate").length) * 3;
    expect(slices).toBe(total);
    expect(calls.filter((r) => r === "analyst")).toHaveLength(total); // no (case, repeat) ran twice
    // The next pass tests the deployed instructions and certifies them.
    expect(statuses(await runGate(envFor(h), ["analyse"]))).toEqual([{ capability: "analyse", status: "passed" }]);
    expect((await h.su(`select status from ov.gate_attempts order by seq`)).map((x) => x.status)).toEqual(["superseded", "passed"]);
    expect((await runRole(h.deps, "analyst", { question: "How did the week go?", metrics: [] }, { purpose: "live" })).certified).toBe(true);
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
