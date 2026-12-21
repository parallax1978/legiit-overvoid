/**
 * Runs the private model gate (plan section 13, scenario 5) on demand, against the environment the runtime settings name.
 * In a deployed environment the gate also runs by itself as the scheduled model_gate job; this script runs the same
 * runGate() through the same role harness, with no time slicing, and reports each capability.
 *
 * Settings, as production reads them (src/runtime/production.ts): OV_DATABASE_URL, OV_ENV, OV_PROJECT_REF,
 * OV_MODEL_PROVIDER and the provider's own key. OV_MODEL_CANDIDATES, when set, is written first to the model.candidates
 * setting by the gate's own database role: a JSON array of model ids for every capability, an object such as
 * {"default": ["a"], "write": ["b", "a"]}, or a comma-separated list. OV_MODEL_ALIASES, when set, is written to
 * model.aliases: {"<requested id>": {"served": ["<id the provider reports>"], "source": "<provider page>"}}.
 *
 * Without a model provider or a database it reports "not run" with the command that reproduces it and exits 0: the
 * affected capabilities stay out of live use and everything else keeps running. Nothing is published or sent: the gate
 * runs roles only, and its cases carry no recipients or live targets.
 *
 *   pnpm eval:gate                       every capability not yet certified
 *   pnpm eval:gate --only extract,write  only these capabilities
 *   pnpm eval:gate --fresh               exit 1 unless every capability run here passed on calls made in this run
 *
 * The report separates what this run established from what it did not: for each candidate, the calls made in this run
 * (by tier, with the model the provider reported serving and whether that identity was verified), the certificates
 * issued by this run per tier, and the cases that failed. A capability reported "certified" with no calls in this run
 * rests on an earlier certificate and is labelled so; a zero exit code alone is not a fresh pass. A capability the
 * provider did not answer is reported "unavailable" with the provider's own reason; it earns no certificate and is never
 * counted as passed or failed. The report ends with the cost of this run's calls at the recorded rates (an estimate)
 * and the provider's balance before and after, when it reports one.
 */
import { productionDeps, readRuntimeConfig, RuntimeNotConfigured } from "../src/runtime/production";
import type { Executor } from "../src/engine/deps";
import { all } from "../src/db/pool";
import { GATE_ORDER, runGate, scriptWorkerId, type CapabilityResult, type GateEnv } from "../src/gate/runner";
import { parseCandidates } from "../src/gate/candidates";
import { parseAliases } from "../src/roles/identity";
import { loadChoices, numOrNull } from "../src/engine/choices";
import { envClass } from "../src/engine/deps";
import { longContextStarts, modelUsageMinor, type CostRates } from "../src/core/cost-rates";

const REPRODUCE = "OV_DATABASE_URL=postgres://postgres@127.0.0.1:54329/overvoid_eval OV_ENV=test OV_PROJECT_REF=local-eval OV_MODEL_PROVIDER=gateway OV_MODEL_CANDIDATES='[\"<model id>\"]' pnpm eval:gate (isolated local Postgres installed with pnpm db:migrate --install test --project-ref local-eval; the provider key from the secret store, never typed into chat; README, Evaluations)";
const OK: CapabilityResult["status"][] = ["certified", "passed", "reverted"];

function onlyArg(argv: string[]): string[] | undefined {
  const i = argv.indexOf("--only");
  if (i < 0) return undefined;
  const list = (argv[i + 1] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const unknown = list.filter((c) => !(GATE_ORDER as readonly string[]).includes(c));
  if (!list.length || unknown.length) throw new Error(`--only takes capabilities from: ${GATE_ORDER.join(", ")}`);
  return list;
}

const refuseStarts: Executor = {
  start: async () => {
    throw new Error("eval:gate starts no jobs");
  },
};

async function main(): Promise<number> {
  const only = onlyArg(process.argv.slice(2));
  const requireFresh = process.argv.includes("--fresh");
  let cfg;
  try {
    cfg = readRuntimeConfig();
  } catch (e) {
    if (!(e instanceof RuntimeNotConfigured)) throw e;
    console.log(`Model gate: not run. ${e.message}.`);
    console.log(`Reproduce: ${REPRODUCE}`);
    return 0;
  }
  if (!cfg.modelProvider) {
    console.log("Model gate: not run. No model provider is configured (OV_MODEL_PROVIDER); capabilities that need a model stay out of live use.");
    console.log(`Reproduce: ${REPRODUCE}`);
    return 0;
  }
  const deps = await productionDeps({ executor: refuseStarts });
  try {
    const raw = process.env.OV_MODEL_CANDIDATES;
    if (raw && raw.trim()) {
      const value = parseCandidates(raw);
      await deps.db.tx("ov_gate", (c) => c.query(`insert into ov.settings (key, value) values ('model.candidates', $1) on conflict (key) do update set value = excluded.value`, [JSON.stringify(value)]));
      console.log("model.candidates set from OV_MODEL_CANDIDATES.");
    }
    const rawAliases = process.env.OV_MODEL_ALIASES;
    if (rawAliases && rawAliases.trim()) {
      const parsed: unknown = JSON.parse(rawAliases);
      parseAliases(parsed);
      await deps.db.tx("ov_gate", (c) => c.query(`insert into ov.settings (key, value) values ('model.aliases', $1) on conflict (key) do update set value = excluded.value`, [JSON.stringify(parsed)]));
      console.log("model.aliases set from OV_MODEL_ALIASES.");
    }
    const lease = await deps.db.tx("ov_app", async (c) => numOrNull(await loadChoices(c), "jobs.lease_seconds", [], deps.clock.now(), envClass(deps)));
    if (lease === null) throw new Error("jobs.lease_seconds has no recorded operating choice");
    const started = (await deps.db.tx("ov_app", (c) => all<{ t: Date }>(c, `select ov.now() as t`)))[0]!.t;
    const before = deps.model?.credits ? await deps.model.credits().catch(() => null) : null;
    const usage = { inputTokens: 0, outputTokens: 0 };
    const env: GateEnv = { deps, tx: deps.db.tx, jobId: null, workerId: scriptWorkerId(), claimSeconds: lease, outOfTime: () => false, usage };
    const { results } = await runGate(env, only);
    if (!results.length) {
      console.log("Model gate: not run. The model port is not available.");
      return 0;
    }
    const runs = await deps.db.tx("ov_app", (c) =>
      all<{ capability: string; phase: string; model_id: string; status: string; report: { failedCases?: { caseId: string; defects: string[] }[] } | null }>(
        c,
        `select r.capability, r.phase, r.model_id, r.status, r.report from ov.gate_runs r
          join (select distinct on (capability) id, capability from ov.gate_attempts order by capability, seq desc) a on a.id = r.attempt_id
          order by r.seq`,
      ),
    );
    const fresh = await deps.db.tx("ov_app", async (c) => ({
      calls: await all<{ capability: string; model_id: string; tier: string | null; served: string | null; identity: string | null; status: string; n: number; tin: number | null; tout: number | null }>(
        c,
        `select capability, model_id, tier, served_model_id as served, identity, status, count(*)::int as n, sum(input_tokens)::int as tin, sum(output_tokens)::int as tout
           from ov.role_runs where purpose = 'gate' and created_at >= $1
          group by capability, model_id, tier, served_model_id, identity, status order by capability, model_id, tier, status`,
        [started],
      ),
      certs: await all<{ capability: string; model_id: string; tier: string | null }>(
        c,
        `select distinct capability, model_id, tier from ov.model_certificates where valid and passed_at >= $1 order by capability, model_id, tier`,
        [started],
      ),
      gateRuns: await all<{ capability: string; model_id: string; phase: string; tier: string; status: string; report: { failedCases?: { caseId: string; defects: string[] }[] } | null }>(
        c,
        `select capability, model_id, phase, tier, status, report from ov.gate_runs where started_at >= $1 order by seq`,
        [started],
      ),
      unavailable: await all<{ capability: string; err: string | null }>(c, `select distinct on (capability) capability, state->'unavailable'->>'error' as err from ov.gate_attempts order by capability, seq desc`),
      rates: ((await all(c, `select value from ov.settings where key = 'cost.rates'`))[0]?.value ?? {}) as CostRates,
    }));
    const spend = await deps.db.tx("ov_app", (c) =>
      all<{ model_id: string; n: number; inp: string; outp: string; long_inp: string; long_outp: string; no_usage: number }>(
        c,
        `select model_id, count(*)::int as n, coalesce(sum(input_tokens), 0)::bigint as inp, coalesce(sum(output_tokens), 0)::bigint as outp,
                coalesce(sum(input_tokens) filter (where input_tokens >= ($2::jsonb->>model_id)::bigint), 0)::bigint as long_inp,
                coalesce(sum(output_tokens) filter (where input_tokens >= ($2::jsonb->>model_id)::bigint), 0)::bigint as long_outp,
                count(*) filter (where status in ('ok', 'defects', 'schema_invalid', 'model_mismatch') and (input_tokens is null or output_tokens is null))::int as no_usage
           from ov.role_runs where purpose = 'gate' and created_at >= $1 group by model_id order by model_id`,
        [started, JSON.stringify(longContextStarts(fresh.rates))],
      ),
    );
    let unproven = 0;
    for (const r of results) {
      console.log(`${r.capability.padEnd(9)} ${r.status}${r.detail ? ` (${r.detail})` : ""}`);
      const why = r.status === "unavailable" ? fresh.unavailable.find((x) => x.capability === r.capability)?.err : null;
      if (why) console.log(`  the provider's answer: ${why.slice(0, 400)}`);
      const calls = fresh.calls.filter((x) => x.capability === r.capability);
      if (!calls.length) {
        if (OK.includes(r.status)) unproven++;
        console.log(`  no model calls in this run${r.status === "certified" ? ": the result rests on an earlier certificate, not on a fresh test" : ""}`);
        for (const run of runs.filter((x) => x.capability === r.capability && r.status !== "certified")) {
          const failed = run.report?.failedCases?.length ? `; failed: ${run.report.failedCases.map((f) => `${f.caseId} (${f.defects.join(", ")})`).join("; ")}` : "";
          console.log(`  earlier ${run.phase.padEnd(8)} ${run.model_id} ${run.status}${failed}`);
        }
        continue;
      }
      for (const model of new Set(calls.map((x) => x.model_id))) {
        const mine = calls.filter((x) => x.model_id === model);
        const n = mine.reduce((a, x) => a + x.n, 0);
        const byTier = [...new Set(mine.map((x) => x.tier ?? "untiered"))].map((t) => `${t} ${mine.filter((x) => (x.tier ?? "untiered") === t).reduce((a, x) => a + x.n, 0)}`).join(", ");
        const served = [...new Set(mine.map((x) => `${x.served ?? "(not reported)"} [${x.identity ?? "unrecorded"}]`))].join("; ");
        const statuses = [...new Set(mine.map((x) => x.status))].map((st) => `${st} ${mine.filter((x) => x.status === st).reduce((a, x) => a + x.n, 0)}`).join(", ");
        const tokens = mine.reduce((a, x) => ({ i: a.i + (x.tin ?? 0), o: a.o + (x.tout ?? 0) }), { i: 0, o: 0 });
        const earned = fresh.certs.filter((x) => x.capability === r.capability && x.model_id === model).map((x) => x.tier ?? "untiered");
        console.log(`  ${model}: ${n} fresh calls (${byTier}); outcomes ${statuses}; served ${served}; tokens ${tokens.i} in, ${tokens.o} out`);
        console.log(`    certified in this run: ${earned.length ? [...new Set(earned)].join(", ") : "none"}`);
        for (const run of fresh.gateRuns.filter((x) => x.capability === r.capability && x.model_id === model)) {
          const failed = run.report?.failedCases?.length ? `; failed: ${run.report.failedCases.map((f) => `${f.caseId} (${f.defects.join(", ")})`).join("; ")}` : "";
          console.log(`    ${run.phase.padEnd(8)} ${run.tier.padEnd(9)} ${run.status}${failed}`);
        }
      }
    }
    console.log(`Tokens: ${usage.inputTokens} in, ${usage.outputTokens} out.`);
    const money = (m: number | null) => (m === null ? "unknown" : `$${(m / 100).toFixed(4)}`);
    let total: number | null = 0;
    for (const m of spend) {
      const rate = fresh.rates.models?.[m.model_id];
      const cost = rate && !m.no_usage ? modelUsageMinor(rate, { inputTokens: Number(m.inp), outputTokens: Number(m.outp), longInputTokens: Number(m.long_inp), longOutputTokens: Number(m.long_outp) }) : null;
      total = total === null || cost === null ? null : total + cost;
      console.log(`  ${m.model_id}: ${m.n} calls, ${m.inp} input and ${m.outp} output tokens, ${money(cost)} at the recorded rate${rate ? "" : " (no rate recorded)"}`);
    }
    console.log(`Cost of this run's calls: ${money(total)} (an estimate from the recorded rates and the tokens the provider reported).`);
    const after = deps.model?.credits ? await deps.model.credits().catch(() => null) : null;
    if (before && after && before.currency === after.currency) console.log(`Actual charge, from the provider's balance (${before.detail}): ${money(before.amountMinor - after.amountMinor)} ${before.currency}, to the cent; it includes anything else billed to the same account during the run.`);
    if (unproven) console.log(`${unproven} capabilit${unproven === 1 ? "y rests" : "ies rest"} on earlier certificates: no fresh pass was established for ${unproven === 1 ? "it" : "them"} in this run.`);
    if (!results.every((r) => OK.includes(r.status))) return 1;
    return requireFresh && unproven ? 1 : 0;
  } finally {
    await deps.db.close();
  }
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(`Model gate: error. ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  },
);
