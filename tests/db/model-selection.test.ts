/**
 * Automatic model selection per task (the model-selection pass, item 6): routing within one capability, a failed
 * quality check, an unavailable model and an unavailable provider, revoked certification, an unapproved model,
 * incomplete pricing, simultaneous jobs, retries and recovery, one configured model and no qualified alternative.
 * Everything runs through the production role harness against the deterministic model double; only the model ids differ.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { harness, type Harness } from "../support/harness";
import { createModelDouble, MODEL_DOUBLE_ID, type ModelDoubleOptions } from "../../packages/emulators/src/model-double";
import { issueCertificates, runRole } from "../../src/roles/harness";
import { ModelUnavailable } from "../../src/roles/model";
import type { Tier } from "../../src/roles/difficulty";
import { untrusted } from "../../src/roles/specs";
import * as read from "../../src/web/dashboard/read";

// These cases use the copywriter to exercise the certificate rules, which still decide every kind of model work
// except writing. No writing test is asked for any more (D-100, tests/db/writing-test-off.test.ts), so the rule is
// switched on here to keep each case as it was written.
vi.mock("../../src/roles/writing-test", () => ({ WRITING_TEST: true }));

const CHEAP = "test-double/cheap-1";
const STRONG = "test-double/strong-1";
const ROGUE = "test-double/rogue-1";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const brief = (over: Record<string, unknown> = {}) => ({
  brief: {
    angle: "Hire an SEO freelancer for a site audit",
    channel: "x",
    form: "post",
    language: "en",
    locale: null,
    facts: [{ id: "f1", statement: "Legiit has processed over one million orders since 2018." }],
    destinationUrl: "https://legiit.com/categories/seo",
    cta: "hire_freelancer" as const,
    maxChars: 280,
    voice: "legiit_brand" as const,
    recipientName: null,
    requestedItem: null,
    ...over,
  },
});
const routine = () => brief();
const demanding = () => brief({ form: "sales_letter", maxChars: null });
/** A sales letter whose brief makes a direct offer: the copy that has to close the sale by itself (effort.ts). */
const directOffer = () =>
  brief({
    form: "sales_letter", maxChars: null,
    creative: {
      reader: "The owner of a bakery who has never bought SEO work", problem: "Does not know what a local SEO audit should cost or contain", theirWords: [], motivation: "More local customers finding the shop",
      objections: ["Agencies want a retainer"], help: "A local SEO audit bought as one service", difference: "One service at a stated price", proofFactIds: ["f1"], action: "Order a local SEO audit",
      whyHere: "A letter has room for the whole argument", approach: "proof", concept: "The audit is the cheapest way to find out what is wrong", register: "serious", sell: "direct",
    },
  });

// Reading, sorting and checking are routed by cost per usable answer. The reviewer stands for that kind of work here;
// strategy, campaigns, copy and editorial judgement go to the owner's first choice instead (D-071, tested further down).
const reviewIn = (form = "post") => ({
  asset: { channel: "x", form, title: null, text: "Planning a local SEO audit for your bakery? Legiit's SEO category lists services for audits, link building and local SEO from independent providers. https://legiit.com/categories/seo" },
  brief: { angle: "A local SEO audit for a bakery", audience: "buyers_of_services", cta: "hire_freelancer" },
  facts: [{ id: "f1", statement: "Legiit's SEO category lists services for audits, link building and local SEO from independent providers." }],
  rules: ["claims only from the facts"],
});
const routineCheck = () => reviewIn();
const demandingCheck = () => reviewIn("sales_letter");

/** Calls the double received, by model, in order. */
type Calls = Array<{ modelId: string; roleId: string; reasoning?: string }>;

async function world(models: string[], double: ModelDoubleOptions = {}, extra: Record<string, unknown> = {}): Promise<{ h: Harness; calls: Calls }> {
  const calls: Calls = [];
  // Each model call moves the clock on a second, so run records sort in the order the calls were made.
  let tickOn: (() => void) | undefined;
  const hh = await harness({
    adapters: [],
    handlers: {},
    model: createModelDouble({ ...double, onCall: (c) => {
      calls.push({ modelId: c.modelId, roleId: c.roleId, ...(c.reasoning ? { reasoning: c.reasoning } : {}) });
      tickOn?.();
    }, tokens: double.tokens ?? (() => ({ inputTokens: 1000, outputTokens: 500 })) }),
    certify: false,
  });
  tickOn = () => hh.clock.advance(1);
  await hh.deps.db.tx("ov_gate", (c) => c.query(`insert into ov.settings (key, value) values ('model.candidates', $1) on conflict (key) do update set value = excluded.value`, [JSON.stringify({ default: [MODEL_DOUBLE_ID], write: models, review: models, ...extra })]));
  return { h: hh, calls };
}

const certify = (hh: Harness, modelId: string, tiers: readonly Tier[], capability = "write") =>
  hh.deps.db.tx("ov_gate", (c) => issueCertificates(c, { capability, modelId, report: { fixture: "model-selection test" }, at: hh.clock.now(), tiers }));

const prices = (hh: Harness, models: Record<string, [number, number]>) =>
  hh.su(`insert into ov.settings (key, value) values ('cost.rates', $1) on conflict (key) do update set value = excluded.value`, [
    JSON.stringify({ models: Object.fromEntries(Object.entries(models).map(([id, [inp, out]]) => [id, { inPerMTokMinor: inp, outPerMTokMinor: out, source: "https://example.test/rates", readAt: "2027-01-04", applicability: "test fixture" }])) }),
  ]);

/** One private-gate call per model, so each has a measured token count per run (as the gate gives it before live work). */
async function measure(hh: Harness, models: string[], role: "copywriter" | "reviewer" = "reviewer") {
  // A failed answer is part of the measurement too: the run is recorded with its status either way.
  for (const m of models) await runRole(hh.deps, role, role === "reviewer" ? routineCheck() : routine(), { purpose: "gate", candidate: { modelId: m } }).catch(() => undefined);
}
const certifyBoth = async (hh: Harness, modelId: string, tiers: readonly Tier[]) => {
  await certify(hh, modelId, tiers, "write");
  await certify(hh, modelId, tiers, "review");
};

const live = (hh: Harness) =>
  hh.su(`select model_id, served_model_id, status, tier, identity, selection, task_key from ov.role_runs where purpose = 'live' order by created_at`);

const settingsNow = (hh: Harness) => hh.su(`select key, value from ov.settings where key like 'model.%' order by key`);

describe("automatic model selection per task", () => {
  it("routes routine and demanding work of one capability to different models, by tier and measured cost per usable answer", async () => {
    ({ h } = await world([STRONG, CHEAP]));
    await certifyBoth(h, CHEAP, ["routine"]);
    await certifyBoth(h, STRONG, ["routine", "demanding"]);
    await prices(h, { [CHEAP]: [10, 50], [STRONG]: [300, 1500] });
    await measure(h, [CHEAP, STRONG]);

    const easy = await runRole(h.deps, "reviewer", routineCheck(), { purpose: "live" });
    expect(easy).toMatchObject({ modelId: CHEAP, tier: "routine", certified: true });
    const hard = await runRole(h.deps, "reviewer", demandingCheck(), { purpose: "live" });
    expect(hard).toMatchObject({ modelId: STRONG, tier: "demanding" });

    const runs = await live(h);
    expect(runs.map((r) => [r.model_id, r.tier, r.status])).toEqual([
      [CHEAP, "routine", "ok"],
      [STRONG, "demanding", "ok"],
    ]);
    // The record says why: the tier, the expected cost, the alternatives and what was left out.
    expect(runs[0].selection.reason).toMatch(/^routine task; test-double\/cheap-1 certified for routine; .* USD expected per usable answer/);
    expect(runs[0].selection.alternatives.map((a: { modelId: string }) => a.modelId)).toEqual([STRONG]);
    expect(runs[0].selection.priceKnown).toBe(true);
    expect(runs[0].selection.basis).toBe("cost");
    expect(runs[1].selection.signals).toEqual(["form sales_letter"]);
    expect(runs[1].selection.excluded).toEqual([{ modelId: CHEAP, why: "certified for routine work only; this task is demanding" }]);
  });

  it("ranks by cost per usable answer, so a stronger model that answers right first time can beat a cheaper one that fails", async () => {
    // The cheaper model's answers mostly fail the role's own checks in the gate's record; the stronger one's pass.
    ({ h } = await world([CHEAP, STRONG], {
      // An answer that does not fit the role's schema: unusable, and recorded as such.
      byModel: { [CHEAP]: { reviewer: () => ({ pass: "yes", defects: "none" }) } },
    }));
    await certifyBoth(h, CHEAP, ["routine"]);
    await certifyBoth(h, STRONG, ["routine", "demanding"]);
    await prices(h, { [CHEAP]: [100, 500], [STRONG]: [150, 750] });
    for (let i = 0; i < 8; i++) await measure(h, [CHEAP, STRONG]);
    const r = await runRole(h.deps, "reviewer", routineCheck(), { purpose: "live" });
    expect(r.modelId).toBe(STRONG);
    const [run] = await live(h);
    expect(run.selection.alternatives[0]).toMatchObject({ modelId: CHEAP });
    expect(run.selection.alternatives[0].expectedCostPerSuccessMinor).toBeGreaterThan(run.selection.expectedCostPerSuccessMinor);
  });

  it("keeps choosing the cheaper model after it has done long live tasks the others never ran", async () => {
    // Live prompts are ten times the gate's cases. Only the model that serves them has such runs on record.
    let long = false;
    ({ h } = await world([CHEAP, STRONG], { tokens: () => (long ? { inputTokens: 10_000, outputTokens: 500 } : { inputTokens: 1000, outputTokens: 500 }) }));
    await certifyBoth(h, CHEAP, ["routine"]);
    await certifyBoth(h, STRONG, ["routine", "demanding"]);
    await prices(h, { [CHEAP]: [100, 500], [STRONG]: [150, 750] });
    for (let i = 0; i < 4; i++) await measure(h, [CHEAP, STRONG]);
    long = true;
    for (let i = 0; i < 6; i++) expect(await runRole(h.deps, "reviewer", routineCheck(), { purpose: "live" })).toMatchObject({ modelId: CHEAP });
    // Both are expected to cost what a task of the live size costs on them: 1.25 and 1.875 cents at a full success rate.
    const last = (await live(h)).at(-1)!.selection;
    expect(last.reason).toMatch(/0\.01\d\d USD expected per usable answer/);
  });

  it("never treats an unknown price as free: priced models rank first, and with no prices the owner's order holds and cost reads unknown", async () => {
    ({ h } = await world([STRONG, CHEAP]));
    await certifyBoth(h, CHEAP, ["routine", "demanding"]);
    await certifyBoth(h, STRONG, ["routine", "demanding"]);
    await measure(h, [CHEAP, STRONG]);
    // Only the cheap model's price is recorded: it ranks before the unpriced one, although the owner listed it second.
    await prices(h, { [CHEAP]: [10, 50] });
    expect((await runRole(h.deps, "reviewer", routineCheck(), { purpose: "live" })).modelId).toBe(CHEAP);
    // No price at all: the configured order, and the record says the cost is unknown (never zero).
    await h.su(`delete from ov.settings where key = 'cost.rates'`);
    expect((await runRole(h.deps, "reviewer", routineCheck(), { purpose: "live" })).modelId).toBe(STRONG);
    const runs = await live(h);
    expect(runs[1].selection).toMatchObject({ priceKnown: false, expectedCostPerSuccessMinor: null });
    expect(runs[1].selection.reason).toMatch(/price not recorded: cost unknown/);
  });

  it("gives strategy and creative work to the owner's first choice, however much cheaper another qualified model is (D-071)", async () => {
    let calls: Calls;
    ({ h, calls } = await world([STRONG, CHEAP]));
    await certifyBoth(h, CHEAP, ["routine", "demanding"]);
    await certifyBoth(h, STRONG, ["routine", "demanding"]);
    await prices(h, { [CHEAP]: [10, 50], [STRONG]: [800, 4000] });
    await measure(h, [CHEAP, STRONG], "copywriter");
    await measure(h, [CHEAP, STRONG], "reviewer");
    const before = calls.length;

    // The writer: the first model the owner listed, although the other passed the same gate at an eightieth of the price.
    const copy = await runRole(h.deps, "copywriter", routine(), { purpose: "live" });
    expect(copy).toMatchObject({ modelId: STRONG, certified: true });
    const long = await runRole(h.deps, "copywriter", demanding(), { purpose: "live" });
    expect(long.modelId).toBe(STRONG);
    const offer = await runRole(h.deps, "copywriter", directOffer(), { purpose: "live" });
    expect(offer.modelId).toBe(STRONG);
    // Checking stays with the cheapest qualified model, from the same list.
    const check = await runRole(h.deps, "reviewer", routineCheck(), { purpose: "live" });
    expect(check.modelId).toBe(CHEAP);

    const runs = await live(h);
    expect(runs[0].selection).toMatchObject({ basis: "quality", preferred: STRONG, priceKnown: true });
    expect(runs[0].selection.reason).toMatch(/the preferred model for this work \(quality before cost\)/);
    expect(runs[0].selection.alternatives.map((a: { modelId: string }) => a.modelId)).toEqual([CHEAP]);
    expect(runs[0].selection.fallbackFor).toBeUndefined();
    expect(runs[3].selection).toMatchObject({ basis: "cost" });
    expect(runs[3].selection.preferred).toBeUndefined();

    // Reasoning is asked for by the task: one piece of work at medium whatever its length, more for the sales letter
    // that has to close a direct offer by itself, none at all for the routine check.
    expect(calls.slice(before).map((c) => [c.roleId, c.reasoning ?? null])).toEqual([
      ["copywriter", "medium"],
      ["copywriter", "medium"],
      ["copywriter", "high"],
      ["reviewer", null],
    ]);
    expect(runs.map((r) => r.selection.effort ?? null)).toEqual(["medium", "medium", "high", null]);
  });

  it("uses a qualified fallback only when the preferred model is not qualified for the task or does not answer, and records why", async () => {
    let down = false;
    let calls: Calls;
    ({ h, calls } = await world([STRONG, CHEAP], { fail: (c) => (down && c.modelId === STRONG ? new ModelUnavailable("server", "503 from the provider") : undefined) }));
    // The preferred model holds a routine certificate only; the other is qualified for demanding work.
    await certifyBoth(h, STRONG, ["routine"]);
    await certifyBoth(h, CHEAP, ["routine", "demanding"]);

    const hard = await runRole(h.deps, "copywriter", demanding(), { purpose: "live" });
    expect(hard.modelId).toBe(CHEAP);
    const [first] = await live(h);
    expect(first.selection).toMatchObject({ basis: "quality", preferred: STRONG, fallbackFor: STRONG, fallbackWhy: "certified for routine work only; this task is demanding" });
    expect(first.selection.reason).toMatch(/fallback for test-double\/strong-1 \(certified for routine work only; this task is demanding\)/);

    // The preferred model does not answer: one call to it, then the fallback, and the record names both.
    down = true;
    const before = calls.length;
    const easy = await runRole(h.deps, "copywriter", routine(), { purpose: "live", taskKey: "task:fallback" });
    expect(easy.modelId).toBe(CHEAP);
    expect(calls.slice(before).map((c) => c.modelId)).toEqual([STRONG, CHEAP]);
    const runs = (await live(h)).filter((r) => r.task_key === "task:fallback");
    expect(runs.map((r) => [r.model_id, r.status])).toEqual([[STRONG, "unavailable"], [CHEAP, "ok"]]);
    expect(runs[1].selection).toMatchObject({ failoverFrom: STRONG, preferred: STRONG, fallbackFor: STRONG });

    // Back again: the preferred model takes the next task.
    down = false;
    expect((await runRole(h.deps, "copywriter", routine(), { purpose: "live" })).modelId).toBe(STRONG);
  });

  it("never hands creative work to another model because the preferred one's answer failed a check", async () => {
    let calls: Calls;
    ({ h, calls } = await world([STRONG, CHEAP], {
      byModel: { [STRONG]: { copywriter: () => ({ title: null, text: "Join 100K+ businesses https://legiit.com/categories/seo", altText: null, factIds: ["f1"], hashtags: [] }) } },
    }));
    await certifyBoth(h, STRONG, ["routine", "demanding"]);
    await certifyBoth(h, CHEAP, ["routine", "demanding"]);
    const r = await runRole(h.deps, "copywriter", routine(), { purpose: "live" });
    // The answer comes back with its defects for the pipeline to repair or block; no second model is asked.
    expect(r.modelId).toBe(STRONG);
    expect(r.defects.map((d) => d.code)).toContain("unverified_number");
    expect(calls.map((c) => c.modelId)).toEqual([STRONG]);
  });

  it("never uses a model the owner did not configure, however well it is certified", async () => {
    ({ h } = await world([CHEAP]));
    await certify(h, ROGUE, ["routine", "demanding"]);
    await certify(h, CHEAP, ["routine"]);
    expect((await runRole(h.deps, "copywriter", routine(), { purpose: "live" })).modelId).toBe(CHEAP);
    // The listed model cannot take demanding work; the certified but unlisted one is still not used.
    await expect(runRole(h.deps, "copywriter", demanding(), { purpose: "live" })).rejects.toMatchObject({ code: "no_qualified_model" });
    expect((await live(h)).map((r) => r.model_id)).toEqual([CHEAP]);
    // A pinned evaluation baseline cannot reach an unlisted model either, and a pin is never live work.
    await expect(runRole(h.deps, "copywriter", routine(), { purpose: "simulation", pin: ROGUE })).rejects.toMatchObject({ code: "no_qualified_model" });
    await expect(runRole(h.deps, "copywriter", routine(), { purpose: "live", pin: CHEAP })).rejects.toThrow(/evaluation baselines/);
  });

  it("stops using a model the moment its certificate is revoked, and holds the task when no qualified model is left", async () => {
    let calls: Calls;
    ({ h, calls } = await world([CHEAP, STRONG]));
    await certify(h, CHEAP, ["routine", "demanding"]);
    await certify(h, STRONG, ["routine", "demanding"]);
    await prices(h, { [CHEAP]: [10, 50], [STRONG]: [300, 1500] });
    await measure(h, [CHEAP, STRONG]);
    expect((await runRole(h.deps, "copywriter", routine(), { purpose: "live" })).modelId).toBe(CHEAP);
    await h.su(`update ov.model_certificates set valid = false where model_id = $1`, [CHEAP]);
    expect((await runRole(h.deps, "copywriter", routine(), { purpose: "live" })).modelId).toBe(STRONG);
    await h.su(`update ov.model_certificates set valid = false where model_id = $1`, [STRONG]);
    const before = calls.length;
    const err = await runRole(h.deps, "copywriter", routine(), { purpose: "live" }).catch((e) => e);
    expect(err).toMatchObject({ code: "no_qualified_model" });
    expect(err.message).toMatch(/no valid certificate/);
    expect(calls.length).toBe(before); // nothing was called on a revoked model
  });

  it("fails over to a qualified alternative when one model is rate limited or times out, without calling it twice", async () => {
    let calls: Calls;
    ({ h, calls } = await world([CHEAP, STRONG], { fail: (c) => (c.modelId === CHEAP ? new ModelUnavailable("rate_limit", "429 from the gateway for this model") : undefined) }));
    await certify(h, CHEAP, ["routine", "demanding"]);
    await certify(h, STRONG, ["routine", "demanding"]);
    const r = await runRole(h.deps, "copywriter", routine(), { purpose: "live", taskKey: "task:failover" });
    expect(r.modelId).toBe(STRONG);
    expect(r.calls.map((x) => [x.modelId, x.status])).toEqual([
      [CHEAP, "rate_limited"],
      [STRONG, "ok"],
    ]);
    expect(calls.map((x) => x.modelId)).toEqual([CHEAP, STRONG]);
    const runs = await live(h);
    expect(runs.map((x) => x.task_key)).toEqual(["task:failover", "task:failover"]);
    expect(runs[1].selection.failoverFrom).toBe(CHEAP);
    // Every configured model timing out: each is tried once, then the task stops (the job's own retry applies later).
    const all: Calls = [];
    const h2 = await world([CHEAP, STRONG, ROGUE], { fail: () => new ModelUnavailable("timeout", "no answer in time") });
    try {
      for (const m of [CHEAP, STRONG, ROGUE]) await certify(h2.h, m, ["routine", "demanding"]);
      const before = h2.calls.length;
      await expect(runRole(h2.h.deps, "copywriter", routine(), { purpose: "live" })).rejects.toMatchObject({ code: "timeout" });
      all.push(...h2.calls.slice(before));
      expect(all.map((x) => x.modelId).sort()).toEqual([CHEAP, ROGUE, STRONG].sort());
    } finally {
      await h2.h.close();
    }
  });

  it("does not shop around a provider outage: an account refusal or unreachable gateway stops the task after one call, and the next task recovers", async () => {
    let down = true;
    let calls: Calls;
    ({ h, calls } = await world([CHEAP, STRONG], { fail: () => (down ? new ModelUnavailable("provider_refused", "401 from the gateway") : undefined) }));
    await certify(h, CHEAP, ["routine", "demanding"]);
    await certify(h, STRONG, ["routine", "demanding"]);
    await expect(runRole(h.deps, "copywriter", routine(), { purpose: "live" })).rejects.toMatchObject({ code: "unavailable" });
    expect(calls).toHaveLength(1);
    expect(new ModelUnavailable("network", "ECONNREFUSED").scope).toBe("provider");
    expect(new ModelUnavailable("server", "502").scope).toBe("model");
    down = false;
    expect((await runRole(h.deps, "copywriter", routine(), { purpose: "live" })).modelId).toBe(CHEAP);
  });

  it("with no qualified alternative, an unavailable model stops the task after one call", async () => {
    let calls: Calls;
    ({ h, calls } = await world([CHEAP], { fail: () => new ModelUnavailable("server", "502 upstream") }));
    await certify(h, CHEAP, ["routine", "demanding"]);
    await expect(runRole(h.deps, "copywriter", routine(), { purpose: "live" })).rejects.toMatchObject({ code: "unavailable" });
    expect(calls).toHaveLength(1);
    expect((await live(h)).map((r) => r.status)).toEqual(["unavailable"]);
  });

  it("checks the model actually served: a mismatch fails over, a documented alias is accepted, an unreported id is recorded as unverified", async () => {
    ({ h } = await world([CHEAP, STRONG], { serveAs: (m) => (m === CHEAP ? "someone-else/model-9" : m === STRONG ? "strong-2027-01-04" : m) }));
    await certify(h, CHEAP, ["routine", "demanding"]);
    await certify(h, STRONG, ["routine", "demanding"]);
    // Without a documented alias the strong model's answer is a mismatch too: neither is used.
    await expect(runRole(h.deps, "copywriter", routine(), { purpose: "live" })).rejects.toMatchObject({ code: "model_mismatch" });
    await h.deps.db.tx("ov_gate", (c) => c.query(`insert into ov.settings (key, value) values ('model.aliases', $1)`, [JSON.stringify({ [STRONG]: { served: ["strong-2027-01-04"], source: "https://example.test/models#aliases" } })]));
    const r = await runRole(h.deps, "copywriter", routine(), { purpose: "live" });
    expect(r).toMatchObject({ modelId: STRONG, servedModelId: "strong-2027-01-04", identity: "alias" });
    const runs = await live(h);
    expect(runs.filter((x) => x.model_id === CHEAP).map((x) => [x.status, x.identity])).toEqual([
      ["model_mismatch", "mismatch"],
      ["model_mismatch", "mismatch"],
    ]);
    // An answer that names no model is used and recorded honestly as unverified.
    const h2 = await world([CHEAP], { serveAs: null });
    try {
      await certify(h2.h, CHEAP, ["routine"]);
      const u = await runRole(h2.h.deps, "copywriter", routine(), { purpose: "live" });
      expect(u).toMatchObject({ modelId: CHEAP, servedModelId: null, identity: "unverified" });
    } finally {
      await h2.h.close();
    }
  });

  it("escalates an answer that does not fit its schema once to a demanding-tier model, and never further", async () => {
    let calls: Calls;
    ({ h, calls } = await world([CHEAP, STRONG], { byModel: { [CHEAP]: { copywriter: () => ({ text: 42 }) } } }));
    await certify(h, CHEAP, ["routine"]);
    await certify(h, STRONG, ["routine", "demanding"]);
    await prices(h, { [CHEAP]: [10, 50], [STRONG]: [300, 1500] });
    await measure(h, [CHEAP, STRONG]);
    const before = calls.length;
    const r = await runRole(h.deps, "copywriter", routine(), { purpose: "live" });
    expect(r).toMatchObject({ modelId: STRONG, tier: "demanding" });
    expect(calls.slice(before).map((c) => c.modelId)).toEqual([CHEAP, STRONG]);
    const runs = await live(h);
    expect(runs.map((x) => [x.model_id, x.status, x.tier])).toEqual([
      [CHEAP, "schema_invalid", "routine"],
      [STRONG, "ok", "demanding"],
    ]);
    expect(runs[1].selection.escalatedFrom).toBe(CHEAP);
    expect(runs[1].selection.signals).toContain("escalated: test-double/cheap-1's answer did not fit the output schema");
  });

  it("with one configured model, does the work it is proven for and holds harder work instead of downgrading it", async () => {
    ({ h } = await world([CHEAP]));
    await certify(h, CHEAP, ["routine"]);
    expect((await runRole(h.deps, "copywriter", routine(), { purpose: "live" })).modelId).toBe(CHEAP);
    const err = await runRole(h.deps, "copywriter", demanding(), { purpose: "live" }).catch((e) => e);
    expect(err).toMatchObject({ code: "no_qualified_model" });
    expect(err.message).toMatch(/demanding write work as copywriter \(form sales_letter\).*certified for routine work only/);
    // An installation configured before the candidate list, with one recorded model and its certificates, still works.
    const h2 = await harness({ adapters: [], handlers: {}, model: createModelDouble(), certify: true });
    try {
      expect(await h2.su(`select count(*)::int as n from ov.settings where key = 'model.candidates'`)).toEqual([{ n: 0 }]);
      expect((await runRole(h2.deps, "copywriter", demanding(), { purpose: "live" })).modelId).toBe(MODEL_DOUBLE_ID);
    } finally {
      await h2.close();
    }
  });

  it("lets two jobs running at once use different models for the same capability, without writing any shared setting", async () => {
    ({ h } = await world([STRONG, CHEAP]));
    await certifyBoth(h, CHEAP, ["routine"]);
    await certifyBoth(h, STRONG, ["routine", "demanding"]);
    await prices(h, { [CHEAP]: [10, 50], [STRONG]: [300, 1500] });
    await measure(h, [CHEAP, STRONG]);
    const before = await settingsNow(h);
    const [a, b, c2] = await Promise.all([
      runRole(h.deps, "reviewer", routineCheck(), { purpose: "live" }),
      runRole(h.deps, "reviewer", demandingCheck(), { purpose: "live" }),
      runRole(h.deps, "reviewer", routineCheck(), { purpose: "live" }),
    ]);
    expect([a.modelId, b.modelId, c2.modelId]).toEqual([CHEAP, STRONG, CHEAP]);
    expect(await settingsNow(h)).toEqual(before);
  });

  it("treats a block as an answer, never as a reason to try a more agreeable model", async () => {
    let calls: Calls;
    ({ h, calls } = await world([CHEAP], {}, { classify: [CHEAP, STRONG] }));
    await certify(h, CHEAP, ["routine", "demanding"], "classify");
    await certify(h, STRONG, ["routine", "demanding"], "classify");
    const before = calls.length;
    const r = await runRole(h.deps, "seller_rule_classifier", { creative: untrusted("Start selling your skills on Legiit today.", "own_draft"), ctaText: null, destinationTitle: null }, { purpose: "live" });
    expect(r.output.recruits).toBe(true);
    expect(r.tier).toBe("demanding");
    expect(calls.slice(before)).toHaveLength(1);
  });

  it("summarises each model's calls, cost, identity and switching for the dashboard, with unknown cost kept unknown", async () => {
    let mode: "cheap-down" | "ok" | "all-down" = "cheap-down";
    ({ h } = await world([CHEAP, STRONG], {
      fail: (c) => (mode === "all-down" ? new ModelUnavailable("timeout", "no answer") : mode === "cheap-down" && c.modelId === CHEAP ? new ModelUnavailable("rate_limit", "429") : undefined),
    }));
    await certify(h, CHEAP, ["routine", "demanding"]);
    await certify(h, STRONG, ["routine", "demanding"]);
    await prices(h, { [CHEAP]: [100, 500] });
    await runRole(h.deps, "copywriter", routine(), { purpose: "live" }); // the cheap model is rate limited: the strong one takes over
    mode = "ok";
    await runRole(h.deps, "copywriter", demanding(), { purpose: "live" });
    mode = "all-down";
    await runRole(h.deps, "copywriter", routine(), { purpose: "live" }).catch(() => undefined);
    const m = await h.deps.db.tx("ov_app", (c) => read.models(c, h!.clock.now()));
    const cheap = m.models.find((x) => x.modelId === CHEAP)!;
    const strong = m.models.find((x) => x.modelId === STRONG)!;
    expect(cheap).toMatchObject({ calls: 3, usable: 1, byOutcome: { rate_limited: 1, ok: 1, timeout: 1 }, byTier: { routine: 2, demanding: 1 }, callsWithoutUsage: 2, cost: { basis: "estimate" } });
    // One answered call of 1000 tokens in and 500 out at 100 and 500 cents per million: 0.35 cents.
    expect(cheap.cost.amountMinor).toBe(0);
    expect(cheap.whyDemanding).toEqual([{ signal: "form sales_letter", calls: 1 }]);
    expect(strong).toMatchObject({ calls: 2, usable: 1, tookOver: 1, cost: { basis: "unknown", amountMinor: null }, costPerUsableMinor: null });
    expect(strong.certified).toEqual(expect.arrayContaining([{ capability: "write", tier: "demanding" }]));
    expect(m.failedSwitches).toEqual([{ models: [CHEAP, STRONG].sort(), tasks: 1 }]);
  });
});
