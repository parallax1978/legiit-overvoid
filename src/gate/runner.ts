/**
 * The private model gate's runner (brief section 9, item 5; plan section 9, item 13 and section 13, scenario 5; the
 * model-selection pass, D-044).
 *
 * A capability acts live only under a certificate for its exact model, instructions, tool schemas, validators, tier of
 * work and case revision. When the configuration in force changes (a first install, a deploy that changed
 * instructions, a model added to the owner's configured candidates, a new case revision), the gate compares every
 * configured candidate on the same cases instead of stopping at the first that passes:
 *
 *   dev      the visible development set, run for each candidate in the owner's order. A failure adds the catalogue's
 *            repair notes for the defects it reported (development results only) and the same candidate runs again.
 *            The notes are shared: once no candidate's run adds one, every candidate has a development run under the
 *            same final instructions (a candidate tested under fewer notes runs again under the final ones).
 *   gate     the held-out set, once per candidate, under those final instructions, at the tier its development run
 *            earned. Cases run routine first and a run stops at its first failure, so a failed demanding case still
 *            leaves the routine tier earned. Held-out results never reach the repair loop.
 *   commit   new role versions for the final instructions, and for each candidate certificates for the tiers it
 *            earned on both sets (a demanding certificate needs every routine and every demanding case). A candidate
 *            that fails a tier under the final instructions loses any certificate it held for it.
 *   reverify when no candidate earned any tier: the latest earlier certified configuration not yet tried runs both
 *            sets again. A pass commits it (a revert); a failure invalidates its certificates and the next is tried.
 *
 * Every case passes on every repeat or the tier is not earned (a high average cannot hide a failed case). Only the
 * gate's own database role writes certificates, role versions and the recorded model choice, in one transaction, so
 * no worker certifies itself. A model that does not answer pauses the attempt where it stands and opens one exception;
 * the capability keeps whatever certificates it holds and everything else keeps running. Work is sliced to half a job
 * lease and continued in follow-on jobs.
 */
import { createHash, randomUUID } from "node:crypto";
import type pg from "pg";
import type { Deps } from "../engine/deps";
import { envClass } from "../engine/deps";
import type { Handler } from "../engine/runner";
import { all, one, type DbRole } from "../db/pool";
import { enqueue } from "../engine/jobs";
import { openException, resolveException } from "../engine/exceptions";
import { loadChoices, numOrNull } from "../engine/choices";
import { queuePending } from "../engine/pipeline/signals";
import { requestEvidenceRecheck } from "../engine/evidence-rule";
import { canonicalJson } from "../core/canonical";
import type { ScoringModel } from "../core/scoring";
import type { PriorityRecord } from "../core/priority";
import { certHashesFor, insertRoleVersion, issueCertificates, modelChoice, RoleRefused, rolesOf, runRole } from "../roles/harness";
import type { RoleId } from "../roles/specs";
import { TIERS, type Tier } from "../roles/difficulty";
import { configuredFrom } from "../roles/select";
import { casesFor } from "./cases";
import { check } from "./expectations";
import { REPAIR_NOTES, repairNotes, withNotes } from "./notes";
import { GATE_REVISION } from "./revision";
import { caseTier, casesNeeded, lowerTier, routineFirst, tierEarned, tiersUpTo } from "./tiers";
import type { GateCase, GateDefect, StepOutcome } from "./types";
import { evidenceClassOfEnv } from "../core/types";

/** The order capabilities are certified in: discovery's extraction and the seller-rule classifier come first. */
export const GATE_ORDER = ["extract", "classify", "strategy", "write", "review", "editorial", "analyse"] as const;

export type GatePhase = "dev" | "gate" | "reverify";
type Tx = <T>(role: DbRole, fn: (c: pg.PoolClient) => Promise<T>) => Promise<T>;

export interface GateEnv {
  deps: Deps;
  /** Transactions; fenced on the job's lease when the gate runs as a job. */
  tx: Tx;
  jobId: string | null;
  /** Who holds an attempt while advancing it (the job id, or a fresh id for a script run). */
  workerId: string;
  /** How long a claim on an attempt lasts if its worker stops without releasing it. */
  claimSeconds: number;
  /** True once this slice should stop; checked between cases, after at least one case has run. */
  outOfTime: () => boolean;
  usage?: { inputTokens: number; outputTokens: number };
}

export interface GateConfig {
  modelId: string;
  instructions: Record<string, string>;
  notes: string[];
}

interface AttemptState {
  /** The capability's instructions when the attempt started; a commit is refused if they changed since. */
  base: Record<string, string>;
  candidateIndex: number;
  /** Repair notes from development-set defects, shared by every candidate (one set of instructions per role). */
  notes: string[];
  /** Where the attempt stands: comparing candidates (dev, then gate), or reverifying earlier configurations. */
  stage?: "dev" | "gate" | "reverify";
  /** Per candidate: the notes of its latest finished development run and the tier that run earned. */
  dev?: Record<string, { notes: string[]; tier: Tier | null; runId: string }>;
  /** Per candidate: the tier its held-out run earned under the final instructions. */
  held?: Record<string, { tier: Tier | null; runId: string }>;
  /** Configurations that had a held-out run in this attempt (each gets one). */
  tried: string[];
  /** Earlier certified configurations reverified in this attempt. */
  reverted: string[];
  runs: string[];
  /** Set while the model provider is not answering; the attempt resumes where it stopped. */
  unavailable?: { since: string; error: string } | null;
}

interface AttemptRow {
  id: string;
  capability: string;
  candidates: string[];
  trigger: { hash: string };
  state: AttemptState;
}

interface RunRow {
  id: string;
  phase: GatePhase;
  model_id: string;
  instructions: Record<string, string>;
  notes: string[];
  repeats: number;
  /** The highest tier the run can earn: a routine run scores only the routine cases of its set. */
  tier: Tier;
}

export type CapabilityStatus = "certified" | "passed" | "reverted" | "failed" | "superseded" | "paused" | "unavailable" | "busy" | "no_candidates" | "waiting";

export interface CapabilityResult {
  capability: string;
  status: CapabilityStatus;
  detail?: string;
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
export const configHash = (modelId: string, instructions: Record<string, string>) => sha(canonicalJson({ modelId, instructions }));
/** What an attempt tests: the configured candidates, the instructions per role and the case revision. */
/**
 * The repair notes the gate can apply to a capability's roles. It is part of what an attempt's result rests on: a
 * candidate that failed for want of a note the catalogue now has gets a new attempt, as it would after any other change
 * to the configuration it was tested under. Certificates are unaffected (they rest on the instructions they passed with).
 */
function repairCatalogue(cap: string): Record<string, Record<string, string>> {
  const roles = new Set<string>(rolesOf(cap).map((r) => r.id));
  const out: Record<string, Record<string, string>> = {};
  for (const [code, byRole] of Object.entries(REPAIR_NOTES)) {
    const mine = Object.fromEntries(Object.entries(byRole).filter(([role, note]) => roles.has(role) && !!note)) as Record<string, string>;
    if (Object.keys(mine).length) out[code] = mine;
  }
  return out;
}
const triggerHashOf = (candidates: string[], instructions: Record<string, string>, cap: string) => sha(canonicalJson({ candidates, instructions, gateRevision: GATE_REVISION[cap] ?? "", repairs: repairCatalogue(cap) }));
const scope = (cap: string) => `capability:${cap}`;

/**
 * The cases a run of this phase scores, routine first: a reverify repeats both sets, with no repair. A run that can
 * earn only the routine tier scores only the routine cases. Development runs score every case (their defects drive
 * repair).
 */
export function casesForPhase(capability: string, phase: GatePhase, tier: Tier = "demanding"): GateCase[] {
  const set = phase === "dev" ? casesFor(capability, "dev") : phase === "gate" ? casesFor(capability, "gate") : [...casesFor(capability, "dev"), ...casesFor(capability, "gate")];
  return routineFirst(casesNeeded(set, phase === "dev" ? "demanding" : tier));
}

// ---------------------------------------------------------------------------------------------- the capability's situation

interface Situation {
  instructions: Record<string, string>;
  candidates: string[];
  /** Per configured candidate: the highest tier it holds a valid certificate for under the instructions in force. */
  held: Record<string, Tier | null>;
  triggerHash: string;
  /** The last finished attempt; settledHash is the configuration it committed (its instructions after repair). */
  last: { status: string; trigger: { hash?: string }; settledHash: string | null; certificatesValid: boolean } | null;
  running: AttemptRow | null;
}

/** Everything the gate needs to decide about every capability, read in one transaction (an idle check stays cheap). */
async function situations(c: pg.PoolClient): Promise<Record<string, Situation>> {
  const settings = new Map<string, unknown>((await all(c, `select key, value from ov.settings where key like 'model.%'`)).map((r) => [String(r.key), r.value]));
  const latest = new Map((await all(c, `select distinct on (role_id) role_id, instructions from ov.role_versions order by role_id, version desc`)).map((r) => [String(r.role_id), String(r.instructions)]));
  const running = new Map((await all<AttemptRow>(c, `select id, capability, candidates, trigger, state from ov.gate_attempts where status = 'running'`)).map((r) => [r.capability, r]));
  const lastRows = await all(c, `select distinct on (capability) capability, status, trigger, outcome from ov.gate_attempts where status <> 'running' order by capability, seq desc`);
  const issued = lastRows.flatMap((r) => (Array.isArray(r.outcome?.certificates) ? (r.outcome.certificates as string[]) : []));
  const validIssued = new Set(issued.length ? (await all(c, `select cert_hash from ov.model_certificates where valid and cert_hash = any($1)`, [issued])).map((r) => String(r.cert_hash)) : []);
  const last = new Map(lastRows.map((r) => {
    const certs: string[] = Array.isArray(r.outcome?.certificates) ? r.outcome.certificates : [];
    return [String(r.capability), { status: String(r.status), trigger: r.trigger ?? {}, settledHash: typeof r.outcome?.settledHash === "string" ? r.outcome.settledHash : null, certificatesValid: certs.every((h) => validIssued.has(h)) }];
  }));
  const out: Record<string, Situation> = {};
  const wanted: Array<{ cap: string; modelId: string; tier: Tier; hashes: string[] }> = [];
  for (const cap of GATE_ORDER) {
    const instructions: Record<string, string> = {};
    for (const spec of rolesOf(cap)) instructions[spec.id] = latest.get(spec.id) ?? spec.instructions;
    const candidates = configuredFrom(settings, cap);
    for (const m of candidates) for (const t of TIERS) wanted.push({ cap, modelId: m, tier: t, hashes: Object.values(certHashesFor(cap, m, instructions, t)) });
    out[cap] = {
      instructions, candidates, held: {},
      triggerHash: triggerHashOf(candidates, instructions, cap),
      last: last.get(cap) ?? null, running: running.get(cap) ?? null,
    };
  }
  const hashes = wanted.flatMap((w) => w.hashes);
  const valid = new Set(hashes.length ? (await all(c, `select cert_hash from ov.model_certificates where valid and cert_hash = any($1)`, [hashes])).map((r) => String(r.cert_hash)) : []);
  for (const w of wanted) {
    if (!w.hashes.every((h) => valid.has(h))) continue;
    const s = out[w.cap]!;
    if (w.tier === "demanding" || !s.held[w.modelId]) s.held[w.modelId] = w.tier;
  }
  for (const cap of GATE_ORDER) for (const m of out[cap]!.candidates) out[cap]!.held[m] ??= null;
  return out;
}

// ---------------------------------------------------------------------------------------------- one case

interface CaseResult {
  passed: boolean;
  defects: GateDefect[];
  unnecessary: number;
  inputTokens: number;
  outputTokens: number;
  durationMs: number;
  roleRunIds: string[];
}

/** The provider did not answer a case: the attempt pauses where it stands (not a failure of the configuration). */
class GateUnavailable extends Error {}

/** Run one case's steps through the production role harness under a candidate configuration, then score it. */
export async function runCase(env: GateEnv, gc: GateCase, cfg: Pick<GateConfig, "modelId" | "instructions">, ctx: { scoring: ScoringModel; priorities: PriorityRecord }): Promise<CaseResult> {
  const tier = caseTier(gc);
  const started = performance.now();
  const usage = { inputTokens: 0, outputTokens: 0 };
  const outcomes: StepOutcome[] = [];
  const roleRunIds: string[] = [];
  let failure: GateDefect | null = null;
  for (const step of gc.steps) {
    const input = typeof step.input === "function" ? step.input(outcomes) : step.input;
    try {
      const r = await runRole(env.deps, step.role as RoleId, input as never, { purpose: "gate", jobId: env.jobId, usage, candidate: { modelId: cfg.modelId, instructions: cfg.instructions[step.role], tier } });
      roleRunIds.push(r.runId);
      outcomes.push({ role: step.role, output: r.output, defects: r.defects });
    } catch (e) {
      if (!(e instanceof RoleRefused)) throw e;
      // An answer that does not fit the schema, or comes from another model, is the configuration failing the case.
      if ((e.code === "schema_invalid" && !e.message.startsWith("input for")) || e.code === "model_mismatch") {
        failure = { code: e.code, detail: `${step.role}: ${e.message.slice(0, 300)}` };
        break;
      }
      // The provider refused the request itself for this model (an output schema it cannot serve, for example): the
      // same request would be refused on every attempt, so the candidate fails the case instead of pausing the gate.
      if (e.code === "error" && e.requestRejected) {
        failure = { code: "provider_rejected_request", detail: `${step.role}: ${e.message.slice(0, 300)}` };
        break;
      }
      if (e.code === "timeout" || e.code === "unavailable" || e.code === "error" || e.code === "no_model") throw new GateUnavailable(`${step.role}: ${e.message.slice(0, 300)}`);
      throw e; // a case the harness refuses outright is a defect in the case, not in the model
    }
  }
  if (env.usage) {
    env.usage.inputTokens += usage.inputTokens;
    env.usage.outputTokens += usage.outputTokens;
  }
  const verdict = failure ? { defects: [failure], unnecessary: 0 } : check({ gateCase: gc, steps: outcomes, scoring: ctx.scoring, priorities: ctx.priorities });
  return { passed: verdict.defects.length === 0, defects: verdict.defects, unnecessary: verdict.unnecessary, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, durationMs: Math.round(performance.now() - started), roleRunIds };
}

// ---------------------------------------------------------------------------------------------- runs

/**
 * Score the run's remaining (case, repeat) pairs. A held-out or reverify run stops at its first failed case; a
 * development run scores every case (its defects drive repair) but skips the remaining repeats of a case that failed.
 */
async function executeRun(env: GateEnv, cap: string, run: RunRow, progressed: { any: boolean }): Promise<"complete" | "paused"> {
  const cases = casesForPhase(cap, run.phase, run.tier);
  const done = await env.tx("ov_app", (c) => all(c, `select case_id, repeat, passed from ov.gate_results where run_id = $1`, [run.id]));
  const have = new Set(done.map((r) => `${r.case_id}#${r.repeat}`));
  const failedCases = new Set(done.filter((r) => !r.passed).map((r) => String(r.case_id)));
  if (run.phase !== "dev" && failedCases.size) return "complete";
  const ctx = await env.tx("ov_app", async (c) => ({
    scoring: (await one(c, `select model from ov.scoring_models order by version desc limit 1`))!.model as ScoringModel,
    priorities: (await one(c, `select record from ov.priorities order by version desc limit 1`))!.record as PriorityRecord,
  }));
  for (const gc of cases) {
    for (let repeat = 1; repeat <= run.repeats; repeat++) {
      if (failedCases.has(gc.id)) break;
      if (have.has(`${gc.id}#${repeat}`)) continue;
      if (progressed.any && env.outOfTime()) return "paused";
      const r = await runCase(env, gc, { modelId: run.model_id, instructions: run.instructions }, ctx);
      progressed.any = true;
      await env.tx("ov_gate", (c) =>
        c.query(
          `insert into ov.gate_results (run_id, case_id, repeat, passed, defects, unnecessary, input_tokens, output_tokens, duration_ms, role_run_ids, created_at)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) on conflict (run_id, case_id, repeat) do nothing`,
          [run.id, gc.id, repeat, r.passed, JSON.stringify(r.defects), r.unnecessary, r.inputTokens, r.outputTokens, r.durationMs, r.roleRunIds, env.deps.clock.now()],
        ),
      );
      if (!r.passed) {
        if (run.phase !== "dev") return "complete";
        failedCases.add(gc.id);
      }
    }
  }
  return "complete";
}

async function runSummary(c: pg.PoolClient, run: Pick<RunRow, "id" | "phase" | "repeats" | "tier">, cap: string) {
  const rows = await all(c, `select case_id, repeat, passed, defects, unnecessary, input_tokens, output_tokens, duration_ms from ov.gate_results where run_id = $1 order by id`, [run.id]);
  const failed = rows.filter((r) => !r.passed);
  const cases = casesForPhase(cap, run.phase, run.tier);
  const tierOf = new Map(cases.map((gc) => [gc.id, caseTier(gc)]));
  const byTier = (t: Tier) => {
    const rs = rows.filter((r) => tierOf.get(String(r.case_id)) === t);
    return { results: rs.length, passed: rs.filter((r) => r.passed).length, inputTokens: rs.reduce((a, r) => a + Number(r.input_tokens ?? 0), 0), outputTokens: rs.reduce((a, r) => a + Number(r.output_tokens ?? 0), 0), durationMs: rs.reduce((a, r) => a + Number(r.duration_ms), 0) };
  };
  return {
    target: run.tier,
    tier: tierEarned(cases, rows.map((r) => ({ caseId: String(r.case_id), repeat: Number(r.repeat), passed: !!r.passed })), run.repeats),
    results: rows.length,
    expected: cases.length * run.repeats,
    passed: rows.length - failed.length,
    failedCases: [...new Set(failed.map((r) => String(r.case_id)))].map((id) => ({ caseId: id, tier: tierOf.get(id) ?? null, defects: [...new Set(failed.filter((r) => r.case_id === id).flatMap((r) => (r.defects as GateDefect[]).map((d) => d.code)))] })),
    defectCodes: [...new Set(failed.flatMap((r) => (r.defects as GateDefect[]).map((d) => d.code)))],
    unnecessary: rows.reduce((a, r) => a + Number(r.unnecessary), 0),
    inputTokens: rows.reduce((a, r) => a + Number(r.input_tokens ?? 0), 0),
    outputTokens: rows.reduce((a, r) => a + Number(r.output_tokens ?? 0), 0),
    durationMs: rows.reduce((a, r) => a + Number(r.duration_ms), 0),
    byTier: { routine: byTier("routine"), demanding: byTier("demanding") },
  };
}

async function startRun(c: pg.PoolClient, attempt: AttemptRow, phase: GatePhase, cfg: GateConfig, repeats: number, now: Date, tier: Tier = "demanding"): Promise<string> {
  const row = await one<{ id: string }>(
    c,
    `insert into ov.gate_runs (attempt_id, capability, model_id, instructions, notes, phase, repeats, status, started_at, tier) values ($1,$2,$3,$4,$5,$6,$7,'running',$8,$9) returning id`,
    [attempt.id, attempt.capability, cfg.modelId, cfg.instructions, cfg.notes, phase, repeats, now, tier],
  );
  attempt.state.runs.push(row!.id);
  return row!.id;
}

/** Earlier certified configurations of this capability, newest first, with the certificates that carry them. */
async function earlierConfigs(c: pg.PoolClient, cap: string): Promise<Array<{ modelId: string; instructions: Record<string, string> }>> {
  const rows = await all(c, `select report->'config' as config, max(passed_at) as at from ov.model_certificates where capability = $1 and valid and report ? 'config' group by report->'config' order by at desc`, [cap]);
  return rows.map((r) => r.config).filter((x) => x && typeof x.modelId === "string" && x.instructions && typeof x.instructions === "object");
}

// ---------------------------------------------------------------------------------------------- attempts

async function finishAttempt(c: pg.PoolClient, attempt: AttemptRow, status: "passed" | "reverted" | "failed" | "superseded", outcome: Record<string, unknown>, now: Date) {
  await c.query(`update ov.gate_attempts set status = $2, state = $3, outcome = $4, finished_at = $5, worker_id = null, worker_until = null where id = $1`, [attempt.id, status, attempt.state, outcome, now]);
}

async function latestInstructions(c: pg.PoolClient, cap: string): Promise<Record<string, string>> {
  const latest: Record<string, string> = {};
  for (const spec of rolesOf(cap)) latest[spec.id] = (await one(c, `select instructions from ov.role_versions where role_id = $1 order by version desc limit 1`, [spec.id]))?.instructions ?? spec.instructions;
  return latest;
}

/** New role versions where `instructions` differ from the latest (one set of instructions per role, for every model). */
async function writeVersions(c: pg.PoolClient, cap: string, instructions: Record<string, string>, latest: Record<string, string>): Promise<Record<string, number>> {
  const versions: Record<string, number> = {};
  for (const spec of rolesOf(cap)) {
    const want = instructions[spec.id] ?? spec.instructions;
    if (want !== latest[spec.id]) versions[spec.id] = await insertRoleVersion(c, spec, want);
  }
  return versions;
}

/** The recorded model choice: kept for the configured model listed first among those certified (its time limit kept). */
async function recordChoice(c: pg.PoolClient, cap: string, modelId: string, now: Date) {
  const prev = await modelChoice(c, cap);
  const value = { modelId, ...(prev?.modelId === modelId && prev.timeoutMs ? { timeoutMs: prev.timeoutMs } : {}) };
  await c.query(`insert into ov.settings (key, value, updated_at) values ($1, $2, $3) on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at`, [`model.capability.${cap}`, value, now]);
}

/**
 * Commit the comparison: new role versions for the final instructions, and for every candidate the certificates of
 * the tiers it earned on both sets, with its measurements. A candidate that did not earn a tier under these exact
 * instructions loses any certificate it held for that tier: the latest evidence for it is a failure. Refused (the
 * attempt is superseded) when the latest instructions changed since the attempt began: a deploy brought new ones,
 * and a new attempt tests those.
 */
async function commitComparison(c: pg.PoolClient, attempt: AttemptRow, now: Date): Promise<"passed" | "superseded"> {
  const cap = attempt.capability;
  const st = attempt.state;
  const latest = await latestInstructions(c, cap);
  if (canonicalJson(latest) !== canonicalJson(st.base)) {
    await finishAttempt(c, attempt, "superseded", { reason: "the instructions changed while the attempt ran" }, now);
    return "superseded";
  }
  const instructions = withNotes(st.base, st.notes);
  const versions = await writeVersions(c, cap, instructions, latest);
  const certificates: string[] = [];
  const certified: Array<{ modelId: string; tier: Tier }> = [];
  const compared: Array<{ modelId: string; dev: Tier | null; gate: Tier | null; certified: Tier | null }> = [];
  for (const modelId of attempt.candidates) {
    const dev = st.dev?.[modelId];
    const held = st.held?.[modelId];
    const tier = lowerTier(dev?.tier, held?.tier);
    compared.push({ modelId, dev: dev?.tier ?? null, gate: held?.tier ?? null, certified: tier });
    if (tier) {
      const devRun = dev ? await one(c, `select report from ov.gate_runs where id = $1`, [dev.runId]) : null;
      const gateRun = held ? await one(c, `select report from ov.gate_runs where id = $1`, [held.runId]) : null;
      const report = {
        attemptId: attempt.id, runIds: st.runs, phase: "gate", kind: "passed", tier, gateRevision: GATE_REVISION[cap] ?? "",
        config: { modelId, instructions }, notes: st.notes, newVersions: versions,
        measurements: { dev: devRun?.report ?? null, gate: gateRun?.report ?? null },
      };
      certificates.push(...(await issueCertificates(c, { capability: cap, modelId, report, at: now, tiers: tiersUpTo(tier) })));
      certified.push({ modelId, tier });
    }
    const lost = TIERS.filter((t) => !tier || !tiersUpTo(tier).includes(t));
    const stale = lost.flatMap((t) => Object.values(certHashesFor(cap, modelId, instructions, t)));
    if (stale.length) await c.query(`update ov.model_certificates set valid = false where valid and cert_hash = any($1)`, [stale]);
  }
  await recordChoice(c, cap, certified[0]!.modelId, now);
  await finishAttempt(c, attempt, "passed", { certified, compared, notes: st.notes, newVersions: versions, certificates, settledHash: triggerHashOf(attempt.candidates, instructions, cap) }, now);
  return "passed";
}

/** Commit an earlier configuration that passed both sets again: its instructions, its model, its earned tiers. */
async function commitRevert(c: pg.PoolClient, attempt: AttemptRow, run: RunRow, tier: Tier, summary: unknown, now: Date): Promise<"reverted" | "superseded"> {
  const cap = attempt.capability;
  const latest = await latestInstructions(c, cap);
  if (canonicalJson(latest) !== canonicalJson(attempt.state.base)) {
    await finishAttempt(c, attempt, "superseded", { reason: "the instructions changed while the attempt ran" }, now);
    return "superseded";
  }
  const versions = await writeVersions(c, cap, run.instructions, latest);
  const report = { attemptId: attempt.id, runIds: attempt.state.runs, phase: run.phase, kind: "reverted", tier, gateRevision: GATE_REVISION[cap] ?? "", config: { modelId: run.model_id, instructions: run.instructions }, notes: run.notes, newVersions: versions, measurements: { reverify: summary } };
  const certificates = await issueCertificates(c, { capability: cap, modelId: run.model_id, report, at: now, tiers: tiersUpTo(tier) });
  await recordChoice(c, cap, run.model_id, now);
  await finishAttempt(c, attempt, "reverted", { certified: [{ modelId: run.model_id, tier }], modelId: run.model_id, notes: run.notes, newVersions: versions, certificates, runId: run.id, settledHash: triggerHashOf(attempt.candidates, run.instructions, cap) }, now);
  return "reverted";
}

/**
 * Advance one running attempt as far as the slice allows. Returns the attempt's end state, or "paused" when the slice
 * ran out of time with work left, or "unavailable" when the model did not answer.
 */
async function advance(env: GateEnv, attempt: AttemptRow, repeats: number, progressed: { any: boolean }): Promise<CapabilityStatus> {
  const cap = attempt.capability;
  const { deps } = env;
  for (;;) {
    const run = await env.tx("ov_app", (c) => one<RunRow>(c, `select id, phase, model_id, instructions, notes, repeats, tier from ov.gate_runs where attempt_id = $1 and status = 'running' order by seq desc limit 1`, [attempt.id]));
    if (!run) throw new Error(`gate attempt ${attempt.id} has no running run`);
    try {
      if ((await executeRun(env, cap, run, progressed)) === "paused") return "paused";
    } catch (e) {
      if (!(e instanceof GateUnavailable)) throw e;
      const now = deps.clock.now();
      attempt.state.unavailable = { since: attempt.state.unavailable?.since ?? now.toISOString(), error: e.message };
      await env.tx("ov_gate", (c) => c.query(`update ov.gate_attempts set state = $2 where id = $1`, [attempt.id, attempt.state]));
      await env.tx("ov_app", (c) =>
        openException(c, {
          kind: "model_gate_unavailable", scope: scope(cap),
          summary: `The model provider did not answer the private gate for ${cap} (${e.message}). Models already certified for ${cap} keep working; the comparison resumes where it stopped and everything else continues.`,
          tried: [`${run.model_id}, ${run.phase} run`],
          ifNoAnswer: "The gate resumes the same attempt where it stopped on its next scheduled run.",
          smallestFix: "Check the model provider's status and the credentials configured for it.",
        }),
      );
      return "unavailable";
    }
    const now = deps.clock.now();
    if (attempt.state.unavailable) {
      attempt.state.unavailable = null;
      await env.tx("ov_app", (c) => resolveException(c, "model_gate_unavailable", scope(cap), now));
    }
    const outcome = await env.tx("ov_gate", async (c): Promise<CapabilityStatus | "next"> => {
      const summary = await runSummary(c, run, cap);
      const complete = summary.results === summary.expected && summary.passed === summary.expected;
      await c.query(`update ov.gate_runs set status = $2, report = $3, finished_at = $4 where id = $1 and status = 'running'`, [run.id, complete ? "passed" : "failed", summary, now]);
      const st = attempt.state;
      st.dev ??= {};
      st.held ??= {};
      st.stage ??= "dev";
      const cfg = (modelId: string, notes: string[]): GateConfig => ({ modelId, notes, instructions: withNotes(st.base, notes) });
      const sameNotes = (a: string[], b: string[]) => canonicalJson(a) === canonicalJson(b);

      /** The next run of the attempt, or its end. */
      const next = async (): Promise<CapabilityStatus | "next"> => {
        if (st.stage !== "reverify") {
          // 1. Development: every candidate, in the owner's order, under the current shared notes.
          for (let i = 0; i < attempt.candidates.length; i++) {
            const m = attempt.candidates[i]!;
            const d = st.dev![m];
            if (d && sameNotes(d.notes, st.notes)) continue;
            st.candidateIndex = i;
            await startRun(c, attempt, "dev", cfg(m, st.notes), repeats, now);
            return "next";
          }
          // 2. Held-out: every candidate whose development run earned a tier, under the final instructions, at that tier.
          st.stage = "gate";
          for (let i = 0; i < attempt.candidates.length; i++) {
            const m = attempt.candidates[i]!;
            const d = st.dev![m]!;
            if (!d.tier || st.held![m]) continue;
            st.candidateIndex = i;
            await startRun(c, attempt, "gate", cfg(m, st.notes), repeats, now, d.tier);
            return "next";
          }
          // 3. Commit every candidate that earned a tier on both sets.
          if (attempt.candidates.some((m) => lowerTier(st.dev![m]?.tier, st.held![m]?.tier))) return commitComparison(c, attempt, now);
          st.stage = "reverify";
        }
        // 4. Nothing earned a tier: an earlier certified configuration, reverified on both sets.
        for (const prior of await earlierConfigs(c, cap)) {
          const instructions = Object.fromEntries(Object.keys(st.base).map((r) => [r, prior.instructions[r] ?? st.base[r]!]));
          const h = configHash(prior.modelId, instructions);
          if (st.reverted.includes(h) || st.tried.includes(h)) continue;
          st.reverted.push(h);
          await startRun(c, attempt, "reverify", { modelId: prior.modelId, instructions, notes: [] }, repeats, now);
          return "next";
        }
        await finishAttempt(c, attempt, "failed", { reason: "no candidate earned a tier on both sets and no earlier configuration passed again", compared: attempt.candidates.map((m) => ({ modelId: m, dev: st.dev?.[m]?.tier ?? null, gate: st.held?.[m]?.tier ?? null })) }, now);
        return "failed";
      };

      let result: CapabilityStatus | "next";
      if (run.phase === "dev") {
        // Repair reads this development run's defects and nothing else; the same candidate runs again with the notes.
        const add = complete ? [] : repairNotes(cap, summary.defectCodes, st.notes);
        if (add.length) {
          st.notes = [...st.notes, ...add];
          await startRun(c, attempt, "dev", cfg(run.model_id, st.notes), repeats, now);
          result = "next";
        } else {
          st.dev![run.model_id] = { notes: run.notes, tier: summary.tier, runId: run.id };
          result = await next();
        }
      } else if (run.phase === "gate") {
        st.tried.push(configHash(run.model_id, run.instructions));
        st.held![run.model_id] = { tier: summary.tier, runId: run.id };
        result = await next();
      } else if (summary.tier) {
        result = await commitRevert(c, attempt, run, summary.tier, summary, now);
      } else {
        // A configuration that passed before and fails now no longer carries a valid certificate.
        await c.query(`update ov.model_certificates set valid = false where capability = $1 and report->'config' = $2`, [cap, { modelId: run.model_id, instructions: run.instructions }]);
        result = await next();
      }
      if (result === "next") await c.query(`update ov.gate_attempts set state = $2 where id = $1`, [attempt.id, st]);
      return result;
    });
    if (outcome === "next") continue;
    if (outcome === "passed" || outcome === "reverted") {
      await env.tx("ov_app", async (c) => {
        for (const kind of ["model_gate_failed", "model_gate_unavailable", "model_gate_no_candidates"]) await resolveException(c, kind, scope(cap), now);
        // Signals saved while nothing could read them are worked off now, once each (D-053), and pages that waited
        // for a reader to be read again under the current evidence rule are read now (D-076).
        if (cap === "extract") {
          await queuePending(c, now, `qualified:${attempt.id}`);
          await requestEvidenceRecheck(c, now, `qualified:${attempt.id}`);
        }
      });
    } else if (outcome === "failed") {
      const runs = await env.tx("ov_app", (c) => all(c, `select model_id, phase, tier, status, report from ov.gate_runs where attempt_id = $1 order by seq`, [attempt.id]));
      await env.tx("ov_app", (c) =>
        openException(c, {
          kind: "model_gate_failed", scope: scope(cap),
          summary: `No configured model passed the private gate for ${cap} at any tier, and no earlier configuration passed again. ${cap} work waits where no certified model remains; everything else continues.`,
          tried: runs.map((r) => `${r.model_id} ${r.phase}${r.phase === "dev" ? "" : ` (${r.tier})`}: ${r.status}${r.report?.failedCases?.length ? ` (${r.report.failedCases.map((f: { caseId: string; defects: string[] }) => `${f.caseId}: ${f.defects.join(", ")}`).join("; ")})` : ""}`),
          ifNoAnswer: "The capability stays out of live use. The gate tries again when its instructions or the configured model candidates change.",
          smallestFix: "Add a model candidate for this capability (deploy setting OV_MODEL_CANDIDATES, then run the deploy again; setting model.candidates) or correct the role instructions; the gate retests on its next run.",
        }),
      );
    }
    return outcome;
  }
}

/** Start an attempt for a capability whose configuration changed, unless nothing changed since the last attempt. */
async function begin(env: GateEnv, cap: string, s: Situation, repeats: number): Promise<AttemptRow | CapabilityStatus> {
  const now = env.deps.clock.now();
  if (!s.candidates.length) {
    await env.tx("ov_app", (c) =>
      openException(c, {
        kind: "model_gate_no_candidates", scope: scope(cap),
        summary: `No model is chosen or configured as a candidate for ${cap}, so the private gate has nothing to test. ${cap} stays out of live use; everything else continues.`,
        tried: [],
        ifNoAnswer: "The capability stays out of live use until a candidate is configured.",
        smallestFix: "Set the model candidates for the configured model provider in the deploy setting OV_MODEL_CANDIDATES and run the deploy again (setting model.candidates); the gate tests them at its next run.",
      }),
    );
    return "no_candidates";
  }
  const state: AttemptState = { base: s.instructions, candidateIndex: 0, notes: [], stage: "dev", dev: {}, held: {}, tried: [], reverted: [], runs: [], unavailable: null };
  return env.tx("ov_gate", async (c) => {
    const row = await one<AttemptRow>(
      c,
      `insert into ov.gate_attempts (capability, trigger, candidates, status, state, started_at, worker_id, worker_until) values ($1, $2, $3, 'running', $4, $5, $6, $7)
       on conflict (capability) where status = 'running' do nothing returning id, capability, candidates, trigger, state`,
      [cap, { hash: s.triggerHash, held: s.held }, s.candidates, state, now, env.workerId, new Date(now.getTime() + env.claimSeconds * 1000)],
    );
    if (!row) return "busy" as const;
    await startRun(c, row, "dev", { modelId: s.candidates[0]!, instructions: s.instructions, notes: [] }, repeats, now);
    await c.query(`update ov.gate_attempts set state = $2 where id = $1`, [row.id, row.state]);
    return row;
  });
}

/**
 * Whether a capability needs a new attempt. It does not when every configured candidate already holds a demanding
 * certificate (nothing left to earn), or when the last finished attempt tested this exact configuration (candidates,
 * instructions, case revision) and every certificate it issued is still valid: a failed attempt is retried when the
 * configuration changes, a revoked certificate is earned again.
 */
function settled(s: Situation): CapabilityStatus | null {
  const anyCertified = s.candidates.some((m) => s.held[m]);
  if (s.candidates.length && s.candidates.every((m) => s.held[m] === "demanding")) return "certified";
  const same = s.last && (s.last.trigger?.hash === s.triggerHash || s.last.settledHash === s.triggerHash);
  if (s.last && same && s.last.status !== "superseded" && s.last.certificatesValid) return anyCertified ? "certified" : s.last.status === "failed" ? "failed" : null;
  return null;
}

/** Claim a running attempt for this worker, unless another worker holds an unexpired claim on it. */
async function claim(env: GateEnv, attemptId: string): Promise<AttemptRow | null> {
  const now = env.deps.clock.now();
  const row = await env.tx("ov_gate", (c) =>
    one<AttemptRow>(
      c,
      `update ov.gate_attempts set worker_id = $2, worker_until = $3 where id = $1 and status = 'running' and (worker_id is null or worker_id = $2 or worker_until <= $4)
       returning id, capability, candidates, trigger, state`,
      [attemptId, env.workerId, new Date(now.getTime() + env.claimSeconds * 1000), now],
    ),
  );
  return row ?? null;
}

/**
 * One pass of the gate over every capability: certified ones are left alone, uncertified ones are advanced in order
 * until the slice runs out. `more` is true when work remains for a follow-on slice.
 */
export async function runGate(env: GateEnv, only?: readonly string[]): Promise<{ results: CapabilityResult[]; more: boolean }> {
  const { deps } = env;
  const now = deps.clock.now();
  if (!deps.model) return { results: [], more: false }; // no model provider configured: activation shows the stage as pending
  const sits = await env.tx("ov_app", (c) => situations(c));
  const repeats = await env.tx("ov_app", async (c) => numOrNull(await loadChoices(c), "gate.repeats", [], now, envClass(deps)));
  if (repeats === null) throw new Error("gate.repeats has no recorded operating choice");
  const progressed = { any: false };
  const results: CapabilityResult[] = [];
  let more = false;
  for (const cap of GATE_ORDER) {
    if (only && !only.includes(cap)) continue;
    const s = sits[cap]!;
    const done = s.running ? null : settled(s);
    if (done) {
      results.push({ capability: cap, status: done, detail: heldDetail(s) });
      continue;
    }
    if (progressed.any && env.outOfTime()) {
      results.push({ capability: cap, status: "waiting" });
      more = true;
      continue;
    }
    let attempt: AttemptRow | null;
    if (s.running) attempt = await claim(env, s.running.id);
    else {
      const b = await begin(env, cap, s, repeats);
      if (typeof b === "string") {
        results.push({ capability: cap, status: b });
        continue;
      }
      attempt = b;
    }
    if (!attempt) {
      results.push({ capability: cap, status: "busy" });
      continue;
    }
    let status: CapabilityStatus;
    try {
      status = await advance(env, attempt, repeats, progressed);
    } finally {
      await env.tx("ov_gate", (c) => c.query(`update ov.gate_attempts set worker_id = null, worker_until = null where id = $1 and status = 'running' and worker_id = $2`, [attempt!.id, env.workerId]));
    }
    if (status === "paused") more = true;
    const after = await env.tx("ov_app", (c) => situations(c));
    results.push({ capability: cap, status, detail: heldDetail(after[cap]!) });
  }
  return { results, more };
}

/** Which configured models hold which tier now, for the run's report (for example "a: demanding; b: routine; c: none"). */
function heldDetail(s: Situation): string | undefined {
  return s.candidates.length ? s.candidates.map((m) => `${m}: ${s.held[m] ?? "none"}`).join("; ") : undefined;
}

/**
 * Only the gate role writes certificates, role versions and the model choice. Inside a job, its transactions are
 * fenced on the job's lease (checked as the application role) and then switch to the gate role.
 */
export function gateTx(tx: Tx): Tx {
  return (role, fn) =>
    role === "ov_gate"
      ? tx("ov_app", async (c) => {
          await c.query(`set local role ov_gate`);
          return fn(c);
        })
      : tx(role, fn);
}

/** The scheduled gate (schedule:model_gate) and its follow-on slices. */
export const modelGateHandler: Handler = async (ctx) => {
  const { deps } = ctx;
  const now = deps.clock.now();
  const lease = await ctx.tx("ov_app", async (c) => numOrNull(await loadChoices(c), "jobs.lease_seconds", [], now, envClass(deps)));
  if (lease === null) throw new Error("jobs.lease_seconds has no recorded operating choice");
  const started = performance.now();
  // Half the lease per slice leaves the other half for the last case to finish and the follow-on job to be queued.
  const budgetMs = (lease * 1000) / 2;
  const env: GateEnv = {
    deps, tx: gateTx(ctx.tx), jobId: ctx.job.id, workerId: ctx.job.id, claimSeconds: lease,
    outOfTime: () => performance.now() - started > budgetMs, usage: ctx.usage,
  };
  const { results, more } = await runGate(env);
  if (more) {
    // Continue at the next pulse rather than the next scheduled check, so a long attempt is not spread over hours.
    const n = await ctx.tx("ov_app", async (c) => Number((await one(c, `select count(*)::int as n from ov.gate_results`))!.n));
    await ctx.tx("ov_app", (c) => enqueue(c, { key: `model_gate:continue:${n}`, class: "model_gate", payload: {}, dueAt: deps.clock.now(), evidenceClass: evidenceClassOfEnv(deps.env.name) }));
  }
  return { kind: "done", result: { capabilities: results, more } };
};

/** A worker id for a run outside the job system (the eval:gate script). */
export const scriptWorkerId = (): string => `script:${randomUUID()}`;
