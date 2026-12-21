/**
 * Route comparison for automatic model selection (D-044): the same representative workload through the automatic
 * selector and through fixed-model baselines, scored independently.
 *
 * The workload is the private gate's cases, both sets, routine and demanding within each capability (easy and hard
 * versions of the same kind of task: plain reply classification and the hard replies, a routine post and a commissioned
 * article, a clean newsletter reading and a diagnosis with missing visits). Every case is scored by the gate's own
 * expectations (src/gate/expectations.ts) after the model has answered; nothing from them reaches a prompt.
 *
 * Routes:
 *   auto           runRole as live work runs it: the task's tier from code, the best certified model for that tier,
 *                  failover on availability faults, one escalation on an answer that does not fit its schema.
 *   fixed:<model>  the same harness pinned to one configured model. A task the model is not certified for is reported
 *                  "not_qualified": live work would never send it there.
 *
 * Every route gets the same retry budget: after a failed check, one more attempt at the whole case. The automatic
 * route's retry asks for the demanding tier (live work escalates the same way when a repair makes no progress); a fixed
 * route asks the same model again, since a single-model installation has nowhere else to go. The evaluation does not
 * reproduce the pipeline's defect-specific repair prompts, which differ by role; that is stated in every report.
 *
 * Calls run with purpose "simulation": the selector never reads them as evidence of quality (only live results and the
 * gate's runs count), and they never enter learning. Nothing is published or sent: the cases carry no recipients or
 * live targets.
 */
import type { Deps } from "../engine/deps";
import { all, one } from "../db/pool";
import { modelCallMinor, type CostRates } from "../core/cost-rates";
import type { ScoringModel } from "../core/scoring";
import type { PriorityRecord } from "../core/priority";
import { RoleRefused, runRole } from "../roles/harness";
import type { RoleId } from "../roles/specs";
import { casesFor } from "./cases";
import { check } from "./expectations";
import { caseTier } from "./tiers";
import type { GateCase, GateDefect, GateSet, StepOutcome } from "./types";
import type { Tier } from "../roles/difficulty";

export type Route = { kind: "auto" } | { kind: "fixed"; modelId: string };
export const routeName = (r: Route) => (r.kind === "auto" ? "auto" : `fixed:${r.modelId}`);

export type CaseOutcome = "pass" | "fail" | "not_qualified" | "unavailable";

export interface CallRecord {
  /** The role that made the call, and the task it belonged to (failover and escalation stay in one task). */
  roleId: string;
  taskKey: string;
  modelId: string;
  served: string | null;
  identity: string | null;
  tier: Tier | null;
  status: string;
  inputTokens: number | null;
  outputTokens: number | null;
  durationMs: number;
  selection: Record<string, unknown> | null;
}

export interface CompareRow {
  route: string;
  caseId: string;
  capability: string;
  set: GateSet;
  /** The tier the case stands for (what the selector assesses for its inputs). */
  tier: Tier;
  outcome: CaseOutcome;
  /** The first attempt's outcome, before the shared retry. */
  firstOutcome: CaseOutcome;
  attempts: number;
  defects: GateDefect[];
  /** Why the route could not take the task (not_qualified or unavailable). */
  reason: string | null;
  calls: CallRecord[];
  escalations: number;
  failovers: number;
  inputTokens: number;
  outputTokens: number;
  /** Estimated from the recorded rates; null when any call's model has no recorded rate or no token count. */
  costMinor: number | null;
  durationMs: number;
}

export interface RouteSummary {
  route: string;
  tier: Tier | "all";
  tasks: number;
  passed: number;
  passedFirstTry: number;
  failed: number;
  notQualified: number;
  unavailable: number;
  /** Passed over the tasks the route took (not_qualified and unavailable are reported, not scored). */
  quality: number | null;
  calls: number;
  escalations: number;
  failovers: number;
  costMinor: number | null;
  costBasis: "estimate" | "unknown";
  /** Total estimated cost, failed attempts and retries included, over the passes. Null when cost or passes are unknown. */
  costPerSuccessMinor: number | null;
  medianMs: number | null;
}

export interface CompareOptions {
  routes: Route[];
  capabilities: readonly string[];
  sets?: readonly GateSet[];
  repeats?: number;
  /** One more attempt after a failed check (default true). */
  retry?: boolean;
  /** A label unique to this run; it prefixes every call's task key. */
  runLabel: string;
  onRow?: (row: CompareRow) => void;
}

/** The workload: the gate's cases for these capabilities, in a fixed order (routine and demanding interleaved by set). */
export function workload(capabilities: readonly string[], sets: readonly GateSet[] = ["dev", "gate"]): GateCase[] {
  return capabilities.flatMap((cap) => sets.flatMap((s) => casesFor(cap, s)));
}

export function costOf(calls: readonly CallRecord[], rates: CostRates): number | null {
  let total = 0;
  for (const c of calls) {
    const r = rates.models?.[c.modelId];
    if (!r || c.inputTokens === null || c.outputTokens === null) return null;
    total += modelCallMinor(r, c.inputTokens, c.outputTokens);
  }
  return total;
}

interface Attempt {
  outcome: CaseOutcome;
  defects: GateDefect[];
  reason: string | null;
}

async function attemptCase(deps: Deps, gc: GateCase, route: Route, ctx: { scoring: ScoringModel; priorities: PriorityRecord }, keyPrefix: string, escalate: boolean): Promise<Attempt> {
  const outcomes: StepOutcome[] = [];
  for (const [i, step] of gc.steps.entries()) {
    const input = typeof step.input === "function" ? step.input(outcomes) : step.input;
    try {
      const r = await runRole(deps, step.role as RoleId, input as never, {
        purpose: "simulation",
        taskKey: `${keyPrefix}:${i}`,
        ...(route.kind === "fixed" ? { pin: route.modelId } : {}),
        ...(escalate ? { escalate: true } : {}),
      });
      outcomes.push({ role: step.role, output: r.output, defects: r.defects });
    } catch (e) {
      if (!(e instanceof RoleRefused)) throw e;
      if (e.code === "no_qualified_model" || e.code === "not_certified") return { outcome: "not_qualified", defects: [], reason: `${step.role}: ${e.message.slice(0, 400)}` };
      // A request the provider refused as invalid for the model fails the task, as it does in the gate.
      if (e.code === "error" && e.requestRejected) return { outcome: "fail", defects: [{ code: "provider_rejected_request", detail: `${step.role}: ${e.message.slice(0, 300)}` }], reason: null };
      if (e.code === "timeout" || e.code === "unavailable" || e.code === "error" || e.code === "no_model") return { outcome: "unavailable", defects: [], reason: `${step.role}: ${e.code}: ${e.message.slice(0, 300)}` };
      if ((e.code === "schema_invalid" && !e.message.startsWith("input for")) || e.code === "model_mismatch") {
        return { outcome: "fail", defects: [{ code: e.code, detail: `${step.role}: ${e.message.slice(0, 300)}` }], reason: null };
      }
      throw e; // a case the harness refuses outright is a defect in the case, not in the route
    }
  }
  const verdict = check({ gateCase: gc, steps: outcomes, scoring: ctx.scoring, priorities: ctx.priorities });
  return { outcome: verdict.defects.length ? "fail" : "pass", defects: verdict.defects, reason: null };
}

async function callsFor(deps: Deps, keyPrefix: string): Promise<CallRecord[]> {
  const rows = await deps.db.tx("ov_app", (c) =>
    all(
      c,
      `select role_id, task_key, model_id, served_model_id, identity, tier, status, input_tokens, output_tokens, duration_ms, selection
         from ov.role_runs where task_key like $1 order by created_at, id`,
      [`${keyPrefix}:%`],
    ),
  );
  return rows.map((r) => ({
    roleId: String(r.role_id),
    taskKey: String(r.task_key),
    modelId: String(r.model_id),
    served: r.served_model_id ?? null,
    identity: r.identity ?? null,
    tier: (r.tier as Tier | null) ?? null,
    status: String(r.status),
    inputTokens: r.input_tokens === null ? null : Number(r.input_tokens),
    outputTokens: r.output_tokens === null ? null : Number(r.output_tokens),
    durationMs: Number(r.duration_ms),
    selection: (r.selection as Record<string, unknown> | null) ?? null,
  }));
}

/** Run every case through every route and score it; one row per (route, case, repeat). */
export async function compareRoutes(deps: Deps, opts: CompareOptions): Promise<{ rows: CompareRow[]; summaries: RouteSummary[] }> {
  const cases = workload(opts.capabilities, opts.sets);
  const repeats = Math.max(1, opts.repeats ?? 1);
  const ctx = await deps.db.tx("ov_app", async (c) => ({
    scoring: (await one(c, `select model from ov.scoring_models order by version desc limit 1`))!.model as ScoringModel,
    priorities: (await one(c, `select record from ov.priorities order by version desc limit 1`))!.record as PriorityRecord,
    rates: ((await one(c, `select value from ov.settings where key = 'cost.rates'`))?.value ?? {}) as CostRates,
  }));
  const rows: CompareRow[] = [];
  for (const route of opts.routes) {
    for (const gc of cases) {
      for (let rep = 1; rep <= repeats; rep++) {
        const base = `eval:${opts.runLabel}:${routeName(route)}:${gc.id}:${rep}`;
        const started = performance.now();
        const first = await attemptCase(deps, gc, route, ctx, `${base}:1`, false);
        let last = first;
        let attempts = 1;
        if (first.outcome === "fail" && opts.retry !== false) {
          attempts = 2;
          last = await attemptCase(deps, gc, route, ctx, `${base}:2`, route.kind === "auto");
        }
        const durationMs = Math.round(performance.now() - started);
        const firstCalls = await callsFor(deps, `${base}:1`);
        const retryCalls = attempts > 1 ? await callsFor(deps, `${base}:2`) : [];
        const calls = [...firstCalls, ...retryCalls];
        // An escalation is an event, not a call: one when the retry moved routine work to the demanding tier, and one
        // for each answer that did not fit its schema and sent the step to a demanding-tier model.
        const retryEscalated = route.kind === "auto" && attempts > 1 && firstCalls.some((c) => c.tier === "routine") && retryCalls.some((c) => c.tier === "demanding");
        const schemaEscalations = calls.filter((c) => c.selection && "escalatedFrom" in c.selection).length;
        const row: CompareRow = {
          route: routeName(route),
          caseId: gc.id,
          capability: gc.capability,
          set: gc.set,
          tier: caseTier(gc),
          outcome: last.outcome,
          firstOutcome: first.outcome,
          attempts,
          defects: last.defects,
          reason: last.reason,
          calls,
          escalations: schemaEscalations + (retryEscalated ? 1 : 0),
          failovers: calls.filter((c) => c.selection && "failoverFrom" in c.selection).length,
          inputTokens: calls.reduce((a, c) => a + (c.inputTokens ?? 0), 0),
          outputTokens: calls.reduce((a, c) => a + (c.outputTokens ?? 0), 0),
          costMinor: calls.length ? costOf(calls, ctx.rates) : 0,
          durationMs,
        };
        rows.push(row);
        opts.onRow?.(row);
      }
    }
  }
  return { rows, summaries: summarize(rows) };
}

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
}

/** Per route: all tasks, then routine and demanding separately. */
export function summarize(rows: readonly CompareRow[]): RouteSummary[] {
  const out: RouteSummary[] = [];
  const routes = [...new Set(rows.map((r) => r.route))];
  for (const route of routes) {
    for (const tier of ["all", "routine", "demanding"] as const) {
      const mine = rows.filter((r) => r.route === route && (tier === "all" || r.tier === tier));
      if (!mine.length) continue;
      const taken = mine.filter((r) => r.outcome === "pass" || r.outcome === "fail");
      const passed = mine.filter((r) => r.outcome === "pass").length;
      const costUnknown = mine.some((r) => r.costMinor === null);
      const costMinor = costUnknown ? null : mine.reduce((a, r) => a + (r.costMinor ?? 0), 0);
      out.push({
        route,
        tier,
        tasks: mine.length,
        passed,
        passedFirstTry: mine.filter((r) => r.firstOutcome === "pass").length,
        failed: mine.filter((r) => r.outcome === "fail").length,
        notQualified: mine.filter((r) => r.outcome === "not_qualified").length,
        unavailable: mine.filter((r) => r.outcome === "unavailable").length,
        quality: taken.length ? passed / taken.length : null,
        calls: mine.reduce((a, r) => a + r.calls.length, 0),
        escalations: mine.reduce((a, r) => a + r.escalations, 0),
        failovers: mine.reduce((a, r) => a + r.failovers, 0),
        costMinor,
        costBasis: costUnknown ? "unknown" : "estimate",
        costPerSuccessMinor: costMinor !== null && passed ? costMinor / passed : null,
        medianMs: median(mine.map((r) => r.durationMs)),
      });
    }
  }
  return out;
}

export type Behaviour = "routine_low_cost" | "demanding_direct" | "escalated" | "failover" | "held_no_qualified_model" | "single_model";

/** One actual trace per behaviour the automatic route showed in this run (rows from the auto route only). */
export function tracesByBehaviour(rows: readonly CompareRow[]): Partial<Record<Behaviour, CompareRow>> {
  const auto = rows.filter((r) => r.route === "auto");
  const out: Partial<Record<Behaviour, CompareRow>> = {};
  const first = (pred: (r: CompareRow) => boolean) => auto.find(pred);
  const configured = (r: CompareRow) => {
    const s = r.calls[0]?.selection;
    return s && Array.isArray(s.alternatives) ? (s.alternatives as unknown[]).length : 0;
  };
  const routineLow = first((r) => r.calls[0]?.tier === "routine" && r.escalations === 0 && configured(r) > 0);
  if (routineLow) out.routine_low_cost = routineLow;
  const direct = first((r) => r.tier === "demanding" && r.calls[0]?.tier === "demanding" && r.escalations === 0 && r.failovers === 0);
  if (direct) out.demanding_direct = direct;
  const esc = first((r) => r.escalations > 0);
  if (esc) out.escalated = esc;
  const fo = first((r) => r.failovers > 0);
  if (fo) out.failover = fo;
  const held = first((r) => r.outcome === "not_qualified");
  if (held) out.held_no_qualified_model = held;
  const single = first((r) => r.calls.length > 0 && configured(r) === 0 && r.escalations === 0);
  if (single) out.single_model = single;
  return out;
}

export interface RoleMonth {
  role: string;
  /** Role runs in the simulated month (each one a task the pipeline gave the role). */
  runsPerMonth: number;
  /** Tasks this route ran for the role in the comparison (first attempts), and every call they took, retries included. */
  tasks: number;
  calls: number;
  /** Everything those tasks cost (failed calls, failovers, escalations and the shared retry included) per task. */
  costPerTaskMinor: number | null;
  monthlyMinor: number | null;
}

/**
 * A month's model cost for one route, estimated from a simulated month's role runs and what the route actually spent
 * per task of each role in the comparison: every call it made for that role (failed ones, failovers, escalations and
 * the shared retry included) over the tasks it was given. A role the comparison never ran (no gate case uses it) or
 * whose calls lack a rate or a token count is left unpriced and listed, never counted as free. An estimate: the gate's
 * cases stand in for live inputs, and the simulated month for the real workload.
 */
export function monthlyEstimate(rows: readonly CompareRow[], route: string, runsPerMonth: Readonly<Record<string, number>>, rates: CostRates): { roles: RoleMonth[]; pricedMinor: number; unpriced: string[] } {
  const calls = rows.filter((r) => r.route === route).flatMap((r) => r.calls);
  const roles: RoleMonth[] = Object.entries(runsPerMonth).map(([role, n]) => {
    const mine = calls.filter((c) => c.roleId === role);
    const tasks = new Set(mine.filter((c) => /:1:\d+$/.test(c.taskKey)).map((c) => c.taskKey)).size;
    const cost = mine.length ? costOf(mine, rates) : null;
    const perTask = tasks && cost !== null ? cost / tasks : null;
    return { role, runsPerMonth: n, tasks, calls: mine.length, costPerTaskMinor: perTask, monthlyMinor: perTask === null ? null : perTask * n };
  });
  return { roles, pricedMinor: roles.reduce((a, r) => a + (r.monthlyMinor ?? 0), 0), unpriced: roles.filter((r) => r.monthlyMinor === null).map((r) => r.role) };
}
