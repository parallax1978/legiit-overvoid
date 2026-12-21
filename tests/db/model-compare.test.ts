/**
 * The route comparison behind pnpm eval:models (the model-selection pass, item 5): the same workload through the
 * automatic selector and through fixed-model baselines, scored by the gate's own expectations, with cost per successful
 * result counting failed attempts and retries, and one selection trace per behaviour. Runs against the deterministic
 * model double; only the model ids and their answers differ.
 */
import { afterEach, describe, expect, it } from "vitest";
import { harness, type Harness } from "../support/harness";
import { createModelDouble, MODEL_DOUBLE_ID, type ModelDoubleOptions } from "../../packages/emulators/src/model-double";
import { issueCertificates } from "../../src/roles/harness";
import { ModelUnavailable } from "../../src/roles/model";
import type { Tier } from "../../src/roles/difficulty";
import { compareRoutes, tracesByBehaviour, workload, type RouteSummary } from "../../src/gate/compare";

const CHEAP = "test-double/cheap-1";
const STRONG = "test-double/strong-1";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

/** The cheaper writer states a number nobody verified; every other role answers as the double does. */
const careless = { copywriter: (i: any) => ({ title: null, text: `Join 100K+ businesses that hire on Legiit. ${i.brief.destinationUrl ?? ""}`.trim(), altText: null, factIds: [], hashtags: [] }) };

async function world(double: ModelDoubleOptions, rates: Record<string, [number, number]>): Promise<Harness> {
  let tick: (() => void) | undefined;
  const hh = await harness({
    adapters: [],
    handlers: {},
    model: createModelDouble({ ...double, onCall: () => tick?.(), tokens: () => ({ inputTokens: 1000, outputTokens: 500 }) }),
    certify: false,
  });
  tick = () => hh.clock.advance(1);
  await hh.deps.db.tx("ov_gate", async (c) => {
    await c.query(`insert into ov.settings (key, value) values ('model.candidates', $1) on conflict (key) do update set value = excluded.value`, [JSON.stringify({ default: [MODEL_DOUBLE_ID], write: [CHEAP, STRONG] })]);
    const at = hh.clock.now();
    const tiers = (t: Tier[]) => t;
    await issueCertificates(c, { capability: "write", modelId: CHEAP, report: { fixture: "compare test" }, at, tiers: tiers(["routine"]) });
    await issueCertificates(c, { capability: "write", modelId: STRONG, report: { fixture: "compare test" }, at, tiers: tiers(["routine", "demanding"]) });
  });
  await hh.su(`insert into ov.settings (key, value) values ('cost.rates', $1) on conflict (key) do update set value = excluded.value`, [
    JSON.stringify({ models: Object.fromEntries(Object.entries(rates).map(([id, [inp, out]]) => [id, { inPerMTokMinor: inp, outPerMTokMinor: out, source: "https://example.test/rates", readAt: "2027-01-04", applicability: "test fixture" }])) }),
  ]);
  return hh;
}

const all = (s: RouteSummary[], route: string) => s.find((x) => x.route === route && x.tier === "all")!;
const tier = (s: RouteSummary[], route: string, t: Tier) => s.find((x) => x.route === route && x.tier === t)!;

describe("route comparison: automatic selection against fixed-model baselines", () => {
  it("scores the same workload on every route and compares quality, failures, escalations and cost per successful result", async () => {
    h = await world({ byModel: { [CHEAP]: careless } }, { [CHEAP]: [10, 50], [STRONG]: [200, 1000] });
    const cases = workload(["write"]);
    expect(cases.some((c) => c.steps.some((s) => s.role === "copywriter"))).toBe(true);
    const { rows, summaries } = await compareRoutes(h.deps, { routes: [{ kind: "auto" }, { kind: "fixed", modelId: CHEAP }, { kind: "fixed", modelId: STRONG }], capabilities: ["write"], runLabel: "t1" });
    expect(rows).toHaveLength(cases.length * 3);

    // The strongest candidate passes everything; the cheaper one alone fails its writing and cannot take demanding work.
    expect(all(summaries, `fixed:${STRONG}`)).toMatchObject({ passed: cases.length, failed: 0, notQualified: 0, quality: 1, escalations: 0 });
    const cheap = all(summaries, `fixed:${CHEAP}`);
    expect(cheap.failed).toBeGreaterThan(0);
    // A demanding case can hold routine steps (a post, then its localisation): the cheaper model writes those and fails
    // the case; a demanding step is held before any call to it.
    const cheapHard = tier(summaries, `fixed:${CHEAP}`, "demanding");
    expect(cheapHard.passed).toBe(0);
    expect(cheapHard.notQualified).toBeGreaterThan(0);
    expect(cheapHard.notQualified + cheapHard.failed).toBe(cheapHard.tasks);
    for (const r of rows.filter((x) => x.route === `fixed:${CHEAP}`)) {
      expect(r.calls.every((c) => c.modelId === CHEAP && c.tier === "routine")).toBe(true); // never asked for work it is not certified for
      if (r.outcome === "not_qualified") expect(r.reason).toMatch(/certified for routine work only/);
    }

    // The automatic route keeps the strongest route's quality: routine work goes to the cheaper model, demanding work
    // straight to the stronger one, and the writing the cheaper model got wrong is escalated once and passes.
    const auto = all(summaries, "auto");
    expect(auto).toMatchObject({ passed: cases.length, failed: 0, notQualified: 0, quality: 1 });
    expect(auto.passedFirstTry).toBeLessThan(cases.length);
    expect(auto.escalations).toBe(auto.tasks - auto.passedFirstTry);
    for (const r of rows.filter((x) => x.route === "auto")) {
      expect(r.calls.filter((c) => c.tier === "demanding").every((c) => c.modelId === STRONG)).toBe(true);
      expect(r.calls.filter((c) => c.tier === "routine").every((c) => c.modelId === CHEAP)).toBe(true);
      if (r.firstOutcome === "fail") {
        expect(r.calls[0]).toMatchObject({ modelId: CHEAP, tier: "routine" });
        expect(r.calls.at(-1)).toMatchObject({ modelId: STRONG, tier: "demanding" });
      }
    }
    // Cost per successful result counts every call, the failed first attempts and the escalations included.
    const failedFirst = rows.filter((r) => r.route === "auto" && r.firstOutcome === "fail");
    expect(failedFirst.length).toBeGreaterThan(0);
    for (const r of failedFirst) expect(r.costMinor).toBeCloseTo(r.calls.reduce((a, c) => a + (c.modelId === CHEAP ? 0.035 : 0.7), 0), 6);
    expect(auto.costPerSuccessMinor!).toBeLessThan(all(summaries, `fixed:${STRONG}`).costPerSuccessMinor!);
    expect(auto.costBasis).toBe("estimate");

    // One actual trace per behaviour the run showed.
    const traces = tracesByBehaviour(rows);
    expect(traces.routine_low_cost?.calls[0]).toMatchObject({ modelId: CHEAP, tier: "routine" });
    expect(traces.demanding_direct?.calls[0]).toMatchObject({ modelId: STRONG, tier: "demanding" });
    expect(traces.escalated?.calls.at(-1)?.selection?.signals).toContain("escalated after a failed answer");
    expect(traces.demanding_direct?.calls[0]?.selection?.excluded).toEqual(expect.arrayContaining([expect.objectContaining({ modelId: CHEAP, why: expect.stringMatching(/routine work only/) })]));

    // Simulation calls are recorded as such: never live work, never the gate's evidence of quality.
    const purposes = await h.su(`select distinct purpose from ov.role_runs where task_key like 'eval:t1:%'`);
    expect(purposes.map((r) => r.purpose)).toEqual(["simulation"]);
  }, 180_000);

  it("reports an unpriced model's totals as unknown, never as free, and shows a failover trace", async () => {
    // The cheaper model is rate-limited on design work; the stronger one has no recorded rate.
    h = await world({ fail: (c) => (c.modelId === CHEAP && c.roleId === "designer" ? new ModelUnavailable("rate_limit", "429 for this model") : undefined) }, { [CHEAP]: [10, 50] });
    const { rows, summaries } = await compareRoutes(h.deps, { routes: [{ kind: "auto" }], capabilities: ["write"], sets: ["dev"], runLabel: "t2" });
    const auto = all(summaries, "auto");
    expect(auto.quality).toBe(1);
    expect(auto).toMatchObject({ costMinor: null, costBasis: "unknown", costPerSuccessMinor: null });
    expect(tier(summaries, "auto", "routine").failovers).toBeGreaterThan(0);
    const fo = tracesByBehaviour(rows).failover!;
    expect(fo.calls.map((c) => [c.modelId, c.status])).toEqual([[CHEAP, "rate_limited"], [STRONG, "ok"]]);
    expect(fo.calls[1]!.selection).toMatchObject({ failoverFrom: CHEAP });
    // A row that touched only the priced model keeps its estimate.
    const pricedOnly = rows.find((r) => r.calls.length && r.calls.every((c) => c.modelId === CHEAP));
    expect(pricedOnly?.costMinor).toBeCloseTo(0.035 * pricedOnly!.calls.length, 6);
  }, 120_000);
});
