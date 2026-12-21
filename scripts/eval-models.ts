/**
 * Compares the automatic model selector with fixed-model baselines on the same workload (D-044), against the
 * environment the runtime settings name, through the production role harness.
 *
 * Settings, as production reads them: OV_DATABASE_URL, OV_ENV (never production), OV_PROJECT_REF, OV_MODEL_PROVIDER and
 * the provider's own key, and the configured candidates (OV_MODEL_CANDIDATES, written to model.candidates as
 * eval:gate does). Run pnpm eval:gate first: only certified models take work, on either route.
 *
 *   pnpm eval:models                              every capability, auto against every configured model
 *   pnpm eval:models --only write,analyse         only these capabilities
 *   pnpm eval:models --baselines <a>,<b>          only these fixed models
 *   pnpm eval:models --repeats 3                  each case three times per route
 *   pnpm eval:models --out <file.json>            also write every row and trace as JSON
 *   pnpm eval:models --against <model>            the fixed model the automatic route is judged against (default:
 *                                                 the strongest candidate by certification evidence)
 *   pnpm eval:models --workload <sim.json>        the simulated month whose role runs the monthly estimate uses
 *                                                 (default docs/autonomy/sim-20270118.json)
 *
 * The workload is the gate's cases (easy and hard versions of the same kind of task), scored by the gate's own
 * expectations. Calls are recorded with purpose "simulation": they never count as evidence of quality for the selector
 * and never enter learning. Nothing is published or sent. Costs are estimates from the rates recorded in
 * config/cost-rates.json (models); a model with no recorded rate makes every total it touches unknown, never zero. When
 * the provider reports a balance, the balance before and after the run is shown as the actual charge, labelled with
 * what else it may include.
 *
 * A task the provider did not answer is reported, never scored as passed, and no saving is claimed while any task on
 * either compared route has no answer; the run then exits 1 as incomplete. It also exits 1 when the automatic route or
 * the comparison model held tasks for want of a certified model: those tasks are unscored. The monthly estimate prices each role's
 * runs in the simulated month at what each route actually spent per task of that role here (monthlyEstimate).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { productionDeps, readRuntimeConfig, RuntimeNotConfigured } from "../src/runtime/production";
import type { Executor } from "../src/engine/deps";
import { all } from "../src/db/pool";
import { GATE_ORDER } from "../src/gate/runner";
import { parseCandidates } from "../src/gate/candidates";
import { configuredModels } from "../src/roles/select";
import { compareRoutes, monthlyEstimate, routeName, tracesByBehaviour, type CompareRow, type Route, type RouteSummary } from "../src/gate/compare";
import type { CostRates } from "../src/core/cost-rates";

const REPRODUCE = "OV_DATABASE_URL=postgres://postgres@127.0.0.1:54329/overvoid_eval OV_ENV=test OV_PROJECT_REF=local-eval OV_MODEL_PROVIDER=gateway OV_MODEL_CANDIDATES='{\"default\":[\"<model a>\",\"<model b>\"]}' pnpm eval:models (isolated local Postgres installed with pnpm db:migrate --install test --project-ref local-eval; the provider key from the secret store, never typed into chat; README, Evaluations)";

function listArg(argv: string[], flag: string): string[] | undefined {
  const i = argv.indexOf(flag);
  if (i < 0) return undefined;
  const list = (argv[i + 1] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!list.length) throw new Error(`${flag} takes a comma-separated list`);
  return list;
}

const refuseStarts: Executor = {
  start: async () => {
    throw new Error("eval:models starts no jobs");
  },
};

const money = (m: number | null) => (m === null ? "unknown" : `$${(m / 100).toFixed(4)}`);
const pct = (q: number | null) => (q === null ? "n/a" : `${Math.round(q * 100)}%`);

function printSummaries(summaries: RouteSummary[]) {
  console.log("\nRoute                                   tier       tasks pass first fail held unav  quality calls esc  fo   cost (estimate)  per success   median ms");
  for (const s of summaries) {
    console.log(
      `${s.route.padEnd(40)}${s.tier.padEnd(11)}${String(s.tasks).padStart(5)} ${String(s.passed).padStart(4)} ${String(s.passedFirstTry).padStart(5)} ${String(s.failed).padStart(4)} ${String(s.notQualified).padStart(4)} ${String(s.unavailable).padStart(4)}  ${pct(s.quality).padStart(7)} ${String(s.calls).padStart(5)} ${String(s.escalations).padStart(3)} ${String(s.failovers).padStart(3)}   ${money(s.costMinor).padStart(14)}  ${money(s.costPerSuccessMinor).padStart(11)}  ${String(s.medianMs ?? "n/a").padStart(9)}`,
    );
  }
}

function printTrace(name: string, r: CompareRow) {
  console.log(`\n  ${name}: ${r.caseId} (${r.tier} task, ${r.outcome}${r.reason ? `: ${r.reason}` : ""})`);
  for (const c of r.calls) {
    const sel = c.selection ?? {};
    const alts = Array.isArray(sel.alternatives) ? (sel.alternatives as Array<{ modelId: string }>).map((a) => a.modelId).join(", ") : "";
    const excl = Array.isArray(sel.excluded) ? (sel.excluded as Array<{ modelId: string; why: string }>).map((x) => `${x.modelId} (${x.why})`).join("; ") : "";
    const signals = Array.isArray(sel.signals) && sel.signals.length ? ` signals: ${(sel.signals as string[]).join("; ")}.` : "";
    console.log(`    ${c.tier ?? "?"} → ${c.modelId} served ${c.served ?? "(not reported)"} [${c.identity ?? "?"}] ${c.status}, ${c.inputTokens ?? "?"}+${c.outputTokens ?? "?"} tokens, ${c.durationMs} ms`);
    console.log(`      reason: ${String(sel.reason ?? "")}.${signals}${alts ? ` alternatives: ${alts}.` : ""}${excl ? ` excluded: ${excl}.` : ""}${sel.failoverFrom ? ` took over from ${String(sel.failoverFrom)}.` : ""}${sel.escalatedFrom ? ` escalated from ${String(sel.escalatedFrom)}.` : ""}`);
  }
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const only = listArg(argv, "--only");
  if (only?.some((c) => !(GATE_ORDER as readonly string[]).includes(c))) throw new Error(`--only takes capabilities from: ${GATE_ORDER.join(", ")}`);
  const baselinesArg = listArg(argv, "--baselines");
  const repeatsArg = argv.indexOf("--repeats");
  const repeats = repeatsArg >= 0 ? Number(argv[repeatsArg + 1]) : 1;
  if (!Number.isInteger(repeats) || repeats < 1) throw new Error("--repeats takes a whole number of at least 1");
  const outArg = argv.indexOf("--out");
  const out = outArg >= 0 ? argv[outArg + 1] : undefined;
  const againstArg = argv.indexOf("--against");
  const against = againstArg >= 0 ? argv[againstArg + 1] : undefined;
  if (againstArg >= 0 && !against) throw new Error("--against takes a configured model id");
  const workloadArg = argv.indexOf("--workload");
  const workloadPath = workloadArg >= 0 ? argv[workloadArg + 1]! : "docs/autonomy/sim-20270118.json";

  let cfg;
  try {
    cfg = readRuntimeConfig();
  } catch (e) {
    if (!(e instanceof RuntimeNotConfigured)) throw e;
    console.log(`Model comparison: not run. ${e.message}.`);
    console.log(`Reproduce: ${REPRODUCE}`);
    return 0;
  }
  if (cfg.env === "production") {
    console.log("Model comparison: not run. It runs against staging, test or a local installation, never production.");
    return 1;
  }
  if (!cfg.modelProvider) {
    console.log("Model comparison: not run. No model provider is configured (OV_MODEL_PROVIDER).");
    console.log(`Reproduce: ${REPRODUCE}`);
    return 0;
  }
  const deps = await productionDeps({ executor: refuseStarts });
  try {
    const raw = process.env.OV_MODEL_CANDIDATES;
    if (raw && raw.trim()) {
      await deps.db.tx("ov_gate", (c) => c.query(`insert into ov.settings (key, value) values ('model.candidates', $1) on conflict (key) do update set value = excluded.value`, [JSON.stringify(parseCandidates(raw))]));
      console.log("model.candidates set from OV_MODEL_CANDIDATES.");
    }
    const capabilities = only ?? [...GATE_ORDER];
    const situation = await deps.db.tx("ov_app", async (c) => {
      const configured: Record<string, string[]> = {};
      for (const cap of capabilities) configured[cap] = await configuredModels(c, cap);
      const certs = await all<{ model_id: string; capability: string; tier: string | null }>(c, `select distinct model_id, capability, tier from ov.model_certificates where valid`);
      const rates = ((await all(c, `select value from ov.settings where key = 'cost.rates'`))[0]?.value ?? {}) as CostRates;
      return { configured, certs, rates };
    });
    const models = [...new Set(Object.values(situation.configured).flat())];
    if (!models.length) {
      console.log("Model comparison: not run. No models are configured (OV_MODEL_CANDIDATES or the model.candidates setting).");
      return 0;
    }
    const baselines = baselinesArg ?? models;
    const unknown = baselines.filter((m) => !models.includes(m));
    if (unknown.length) throw new Error(`--baselines names models that are not configured: ${unknown.join(", ")}`);
    // The strongest candidate by evidence: the most capabilities certified for demanding work, then the higher
    // recorded output rate, then the owner's order. Price alone never makes a model the strongest.
    const demanding = (m: string) => new Set(situation.certs.filter((x) => x.model_id === m && x.tier === "demanding" && capabilities.includes(x.capability)).map((x) => x.capability)).size;
    const strongestByEvidence = [...models].sort((a, b) => demanding(b) - demanding(a) || (situation.rates.models?.[b]?.outPerMTokMinor ?? -1) - (situation.rates.models?.[a]?.outPerMTokMinor ?? -1) || models.indexOf(a) - models.indexOf(b))[0]!;
    if (against && !models.includes(against)) throw new Error(`--against names a model that is not configured: ${against}`);
    const strongest = against ?? strongestByEvidence;
    if (!baselines.includes(strongest)) baselines.push(strongest);
    console.log(`Capabilities: ${capabilities.join(", ")}. Configured models: ${models.join(", ")}.`);
    for (const m of models) {
      const held = situation.certs.filter((x) => x.model_id === m && capabilities.includes(x.capability)).map((x) => `${x.capability} ${x.tier ?? "untiered"}`);
      console.log(`  ${m}${m === strongest ? (against ? " (the comparison named with --against)" : " (strongest by certification evidence)") : ""}: ${held.length ? held.join(", ") : "no valid certificate: it takes no work on any route"}`);
    }
    const routes: Route[] = [{ kind: "auto" }, ...baselines.map((m) => ({ kind: "fixed" as const, modelId: m }))];
    const before = deps.model?.credits ? await deps.model.credits().catch(() => null) : null;
    const runLabel = randomUUID().slice(0, 8);
    console.log(`Run ${runLabel}: ${routes.map(routeName).join(", ")}; ${repeats} repeat${repeats === 1 ? "" : "s"} per case; one retry after a failed check on every route.`);
    const { rows, summaries } = await compareRoutes(deps, {
      routes,
      capabilities,
      repeats,
      runLabel,
      onRow: (r) => console.log(`  ${r.route.padEnd(36)} ${r.caseId.padEnd(34)} ${r.tier.padEnd(9)} ${r.outcome}${r.firstOutcome !== r.outcome ? ` (first try ${r.firstOutcome})` : ""}${r.defects.length ? `: ${r.defects.map((d) => d.code).join(", ")}` : ""}${r.reason ? `: ${r.reason.slice(0, 160)}` : ""}`),
    });
    const after = deps.model?.credits ? await deps.model.credits().catch(() => null) : null;
    printSummaries(summaries);
    const traces = tracesByBehaviour(rows);
    console.log("\nSelection traces from the automatic route (one per behaviour this run showed):");
    const shown = Object.entries(traces);
    if (!shown.length) console.log("  none: the automatic route made no calls.");
    for (const [name, r] of shown) printTrace(name, r!);
    const missing = ["routine_low_cost", "demanding_direct", "escalated", "failover", "held_no_qualified_model"].filter((b) => !(b in traces));
    if (missing.length) console.log(`\nBehaviours not shown in this run (the configured models or the results did not call for them): ${missing.join(", ")}.`);
    const fails = rows.filter((r) => r.outcome === "fail");
    if (fails.length) {
      console.log("\nFailed tasks:");
      for (const r of fails) console.log(`  ${r.route} ${r.caseId}: ${r.defects.map((d) => `${d.code} (${d.detail.slice(0, 140)})`).join("; ")}`);
    }
    if (before && after && before.currency === after.currency) {
      console.log(`\nActual charge, from the provider's balance (${before.detail}): ${money(before.amountMinor - after.amountMinor)} ${before.currency}. It includes anything else billed to the same account during the run.`);
    } else {
      console.log("\nActual charge: not available (the provider reported no balance). Costs above are estimates from recorded rates, or unknown.");
    }
    const auto = summaries.find((s) => s.route === "auto" && s.tier === "all");
    const strong = summaries.find((s) => s.route === `fixed:${strongest}` && s.tier === "all");
    const noAnswer = rows.filter((r) => r.outcome === "unavailable");
    if (auto && strong) {
      const verdict =
        auto.unavailable || strong.unavailable
          ? `savings unproven: ${auto.unavailable + strong.unavailable} task(s) on these two routes had no answer from the provider, and a task with no answer is never scored`
          : strong.notQualified
            ? `${strongest} for everything is not a qualified configuration: it is not certified for ${strong.notQualified} of the ${strong.tasks} tasks, so live work could not run on it alone`
            : auto.costPerSuccessMinor === null || strong.costPerSuccessMinor === null
          ? "savings unproven: a cost per success is unknown (record each model's rates in config/cost-rates.json)"
          : (auto.quality ?? 0) < (strong.quality ?? 0)
            ? `the automatic route passed fewer tasks (${pct(auto.quality)} against ${pct(strong.quality)}); no saving is claimed at lower quality`
            : auto.costPerSuccessMinor < strong.costPerSuccessMinor
              ? `the automatic route cost ${money(auto.costPerSuccessMinor)} per success against ${money(strong.costPerSuccessMinor)} at equal or better quality, on ${auto.tasks} tasks`
              : `no saving: the automatic route cost ${money(auto.costPerSuccessMinor)} per success against ${money(strong.costPerSuccessMinor)}`;
      console.log(`\nAgainst ${against ? `${strongest} for everything` : `the strongest candidate (${strongest})`}: ${verdict}.`);
    }

    // A month at the simulated workload, priced at what each route actually spent per task of each role here.
    let workload: Record<string, number> | null = null;
    try {
      const sim = JSON.parse(readFileSync(workloadPath, "utf8")) as { days?: number; workload?: { roleRuns?: Array<{ role: string; purpose: string; runs: number }> } };
      const live = (sim.workload?.roleRuns ?? []).filter((r) => r.purpose === "live");
      if (live.length) workload = Object.fromEntries(live.map((r) => [r.role, Number(r.runs) * (30 / (sim.days ?? 30))]));
    } catch {
      workload = null;
    }
    const months: Record<string, ReturnType<typeof monthlyEstimate>> = {};
    if (!workload) console.log(`\nMonthly estimate: not made (no role runs in ${workloadPath}).`);
    else {
      console.log(`\nMonthly model cost at the simulated workload (${workloadPath}: role runs over 30 days), priced at what each route spent per task of each role in this run, failed calls, failovers, escalations and retries included. An estimate: the gate's cases stand in for live inputs.`);
      for (const route of ["auto", `fixed:${strongest}`]) {
        const m = monthlyEstimate(rows, route, workload, situation.rates);
        months[route] = m;
        console.log(`  ${route}: ${money(m.pricedMinor)} for the priced roles${m.unpriced.length ? `; not priced (${m.unpriced.map((r) => `${r} ${Math.round(workload![r]!)} runs`).join(", ")}): no task of theirs ran on this route, or a call had no rate or token count` : ""}`);
        for (const r of m.roles) console.log(`    ${r.role.padEnd(24)} ${String(Math.round(r.runsPerMonth)).padStart(5)} runs  ${String(r.tasks).padStart(3)} tasks ${String(r.calls).padStart(4)} calls here  ${money(r.costPerTaskMinor).padStart(10)} per task  ${money(r.monthlyMinor).padStart(10)} a month`);
      }
      const a = months.auto;
      const b = months[`fixed:${strongest}`];
      if (a && b && auto && strong) {
        const comparable = !a.unpriced.length && !b.unpriced.length && !auto.unavailable && !strong.unavailable && !strong.notQualified && (auto.quality ?? 0) >= (strong.quality ?? 0);
        console.log(comparable
          ? `  Estimated monthly saving of the automatic route against ${strongest} for everything: ${money(b.pricedMinor - a.pricedMinor)} (${money(a.pricedMinor)} against ${money(b.pricedMinor)}), at equal or better quality on this workload.`
          : `  No monthly saving is claimed: ${[a.unpriced.length || b.unpriced.length ? "some roles are not priced on both routes" : null, auto.unavailable || strong.unavailable ? "some tasks had no answer" : null, strong.notQualified ? `${strongest} is not certified for every task` : null, (auto.quality ?? 0) < (strong.quality ?? 0) ? "the automatic route passed fewer tasks" : null].filter(Boolean).join("; ")}.`);
      }
    }
    if (noAnswer.length) console.log(`\nINCOMPLETE: ${noAnswer.length} task(s) had no answer from the provider (${[...new Set(noAnswer.map((r) => (r.reason ?? "").split(":").slice(0, 2).join(":")))].slice(0, 4).join("; ")}); none is scored.`);
    // A task no certified model could take is held, never scored: the comparison of the two routes is unfinished for it.
    const unscored = [auto, strong].filter((s): s is RouteSummary => Boolean(s?.notQualified));
    if (unscored.length) console.log(`${noAnswer.length ? "" : "\n"}INCOMPLETE: ${unscored.map((s) => `${s.notQualified} of ${s.tasks} task(s) on ${s.route}`).join(" and ")} had no certified model and were held, not scored; the comparison is unfinished for them.`);
    console.log("Not reproduced here: the pipeline's defect-specific repair prompts. Every route got the same one retry.");
    if (out) {
      writeFileSync(out, JSON.stringify({ runLabel, capabilities, routes: routes.map(routeName), strongest, repeats, summaries, traces, months, rows, balance: { before, after } }, null, 2));
      console.log(`Rows and traces written to ${out}.`);
    }
    return noAnswer.length || unscored.length ? 1 : 0;
  } finally {
    await deps.db.close();
  }
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(`Model comparison: error. ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  },
);
