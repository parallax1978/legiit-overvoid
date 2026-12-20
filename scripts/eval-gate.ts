/**
 * Runs the private model gate (plan section 13, scenario 5) on demand, against the environment the runtime settings name.
 * In a deployed environment the gate also runs by itself as the scheduled model_gate job; this script runs the same
 * runGate() through the same role harness, with no time slicing, and reports each capability.
 *
 * Settings, as production reads them (src/runtime/production.ts): OV_DATABASE_URL, OV_ENV, OV_PROJECT_REF,
 * OV_MODEL_PROVIDER and the provider's own key. OV_MODEL_CANDIDATES, when set, is written first to the model.candidates
 * setting by the gate's own database role: a JSON array of model ids for every capability, an object such as
 * {"default": ["a"], "write": ["b", "a"]}, or a comma-separated list.
 *
 * Without a model provider or a database it reports "not run" with the command that reproduces it and exits 0: the
 * affected capabilities stay out of live use and everything else keeps running. Nothing is published or sent: the gate
 * runs roles only, and its cases carry no recipients or live targets.
 *
 *   pnpm eval:gate                       every capability not yet certified
 *   pnpm eval:gate --only extract,write  only these capabilities
 */
import { productionDeps, readRuntimeConfig, RuntimeNotConfigured } from "../src/runtime/production";
import type { Executor } from "../src/engine/deps";
import { all } from "../src/db/pool";
import { GATE_ORDER, runGate, scriptWorkerId, type CapabilityResult, type GateEnv } from "../src/gate/runner";
import { parseCandidates } from "../src/gate/candidates";
import { loadChoices, numOrNull } from "../src/engine/choices";
import { envClass } from "../src/engine/deps";

const REPRODUCE = "OV_DATABASE_URL=… OV_ENV=staging OV_PROJECT_REF=… OV_MODEL_PROVIDER=gateway OV_MODEL_CANDIDATES='[\"<model id>\"]' pnpm eval:gate";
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
    const lease = await deps.db.tx("ov_app", async (c) => numOrNull(await loadChoices(c), "jobs.lease_seconds", [], deps.clock.now(), envClass(deps)));
    if (lease === null) throw new Error("jobs.lease_seconds has no recorded operating choice");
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
    for (const r of results) {
      console.log(`${r.capability.padEnd(9)} ${r.status}${r.detail ? ` (${r.detail})` : ""}`);
      for (const run of runs.filter((x) => x.capability === r.capability && r.status !== "certified")) {
        const failed = run.report?.failedCases?.length ? `; failed: ${run.report.failedCases.map((f) => `${f.caseId} (${f.defects.join(", ")})`).join("; ")}` : "";
        console.log(`  ${run.phase.padEnd(8)} ${run.model_id} ${run.status}${failed}`);
      }
    }
    console.log(`Tokens: ${usage.inputTokens} in, ${usage.outputTokens} out.`);
    return results.every((r) => OK.includes(r.status)) ? 0 : 1;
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
