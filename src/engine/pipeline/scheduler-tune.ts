/**
 * Weekly tuning of the scheduler pulse and the monitor's thresholds from the deployed system's own runs (OD-20, plan
 * sections 7 and 11). The initial interval comes from the selected host and the jobs' needs; from then on it follows
 * observed pickup latency, missed opportunities and cost (pulses that find nothing due), and the thresholds follow the
 * host's measured lateness and the measured time recoveries take. Each change is a new operating-choice version with
 * its measurements; nothing changes until a full window has been observed.
 */
import type { Handler } from "../runner";
import { envClass } from "../deps";
import { all, one } from "../../db/pool";
import { loadChoices, num, numOrNull, writeChoiceVersion } from "../choices";
import { monitorThresholds, percentile, tuneSchedulerInterval } from "../../core/operating-choices";
import type { EvidenceClass } from "../../core/types";

export const schedulerTuneHandler: Handler = async (ctx) => {
  const { deps } = ctx;
  const now = deps.clock.now();
  const env = envClass(deps);
  const evidenceClass: EvidenceClass = deps.env.name === "production" ? "live" : deps.env.name === "staging" ? "sandbox" : "simulated";
  const result = await ctx.tx("ov_learning", async (c) => {
    const choices = await loadChoices(c);
    const windowSeconds = num(choices, "schedule.cadence_seconds", ["schedule:scheduler_tune"], now, env);
    const start = new Date(now.getTime() - windowSeconds * 1000);
    const first = await one(c, `select min(at) as at from ov.pulse_log where via = 'pulse'`);
    if (!first?.at || new Date(first.at).getTime() > start.getTime()) return { skipped: "less than one tuning window of pulses observed", start };
    const pulses = (await all(c, `select at, claimed from ov.pulse_log where via = 'pulse' and at >= $1 and at <= $2 order by at`, [start, now])).map((r) => ({ at: new Date(r.at).getTime(), claimed: Number(r.claimed) }));
    if (pulses.length < 2) return { skipped: "fewer than two pulses in the window", start };
    const gaps = pulses.slice(1).map((p, i) => (p.at - pulses[i]!.at) / 1000);
    const current = num(choices, "scheduler.pulse_interval_seconds", [], now, env);
    const hostMin = num(choices, "scheduler.host_min_interval_seconds", [], now, env);
    const lengthenAbove = num(choices, "scheduler.lengthen_when_empty_share_above", [], now, env);
    const needScopes = (await all(c, `select distinct scope from ov.operating_choices where key = 'scheduler.max_pickup_latency_seconds' and superseded_at is null`)).map((r) => String(r.scope));
    const needs = needScopes.map((s) => ({ scope: s, seconds: numOrNull(choices, "scheduler.max_pickup_latency_seconds", [s], now, env) })).filter((n): n is { scope: string; seconds: number } => n.seconds !== null);
    if (!needs.length) return { skipped: "no job pickup need recorded", start };
    const tightest = needs.reduce((a, b) => (b.seconds < a.seconds ? b : a));
    // A due send waits for the next pulse (at most one gap), then for a claim slot (the queue delay of dispatch jobs).
    const queue = (await all(c, `select extract(epoch from (min(r.started_at) - j.created_at))::float8 as s from ov.jobs j join ov.job_runs r on r.job_id = j.id where j.class = 'dispatch' and j.created_at >= $1 and j.created_at <= $2 group by j.id`, [start, now])).map((r) => Math.max(0, Number(r.s)));
    const p95Gap = percentile(gaps, 0.95)!;
    const p95Queue = percentile(queue, 0.95) ?? 0;
    const p95Pickup = p95Gap + p95Queue;
    const missed = Number((await one(c, `select count(*)::int n from ov.missed_windows where stage = 'selection' and not in_review and created_at >= $1 and created_at <= $2`, [start, now]))!.n);
    const emptyShare = pulses.filter((p) => p.claimed === 0).length / pulses.length;
    const tuned = tuneSchedulerInterval(current, { p95PickupLatencySeconds: p95Pickup, tightestNeedSeconds: tightest.seconds, missedForLateness: missed, emptyRunShare: emptyShare, hostMinIntervalSeconds: hostMin, lengthenWhenEmptyShareAbove: lengthenAbove });
    const days = Math.round(windowSeconds / 8640) / 10;
    const window = `${days} days to ${now.toISOString().slice(0, 16)}Z`;
    const common = { scope: "global", unit: "seconds", trial: null, evidenceClass, createdBy: "scheduler tuning", now, applicability: "this deployment's scheduler" };
    const pulse = await writeChoiceVersion(c, {
      ...common,
      key: "scheduler.pulse_interval_seconds",
      value: tuned.seconds,
      status: "verified",
      basis: {
        providerRequirements: [],
        research: [],
        firstParty: [
          { metric: "pulse gaps, p95", window, n: gaps.length, summary: `${Math.round(p95Gap)}s at an interval of ${current}s` },
          { metric: "dispatch queue delay, p95", window, n: queue.length, summary: `${Math.round(p95Queue)}s` },
          { metric: "qualifying opportunities missed before selection", window, n: missed, summary: `${missed}` },
          { metric: "pulses that found nothing due", window, n: pulses.length, summary: `${Math.round(emptyShare * 100)}%` },
        ],
      },
      method: `tuneSchedulerInterval: p95 pickup (pulse gap plus dispatch queue delay) against the tightest recorded need (${tightest.scope}, ${tightest.seconds}s), missed windows, and the share of empty pulses; never below the host minimum of ${hostMin}s.`,
      changeTrigger: "Weekly, from the last window of runs.",
      rationale: tuned.reason,
      uncertainty: `${gaps.length < 100 ? "medium" : "low"}: ${gaps.length} pulse gaps, ${queue.length} dispatch runs`,
    });
    const lateness = gaps.map((g) => Math.max(0, g - current));
    const recoveries = (await all(c, `select extract(epoch from (handled_at - requested_at))::float8 as s from ov.recovery_requests where handled_at is not null and requested_at >= $1 and requested_at <= $2`, [start, now])).map((r) => Math.max(0, Number(r.s)));
    const p99Late = percentile(lateness, 0.99)!;
    const p99Recovery = percentile(recoveries, 0.99);
    const t = monitorThresholds(tuned.seconds, { p99LatenessSeconds: p99Late, p99RecoverySeconds: p99Recovery });
    const latenessBasis = { metric: "pulse lateness past the interval, p99", window, n: lateness.length, summary: `${Math.round(p99Late)}s` };
    const late = await writeChoiceVersion(c, {
      ...common,
      key: "monitor.pulse_late_after_seconds",
      value: t.lateAfterSeconds,
      status: "verified",
      basis: { providerRequirements: [], research: [], firstParty: [latenessBasis] },
      method: "monitorThresholds: two pulse intervals plus the p99 lateness the deployed scheduler showed in the window.",
      changeTrigger: "Weekly, from the last window of pulses; a false alert or a late detection.",
      rationale: `A pulse as late as the host's scheduler normally delivers raises nothing; ${t.lateAfterSeconds}s without one asks the database timer for a recovery.`,
      uncertainty: `${lateness.length < 100 ? "medium" : "low"}: ${lateness.length} pulse gaps`,
    });
    const incident = await writeChoiceVersion(c, {
      ...common,
      key: "monitor.incident_after_seconds",
      value: t.incidentAfterSeconds,
      status: "verified",
      basis: { providerRequirements: [], research: [], firstParty: [latenessBasis, { metric: "recovery duration, p99", window, n: recoveries.length, summary: p99Recovery === null ? "no recovery in the window" : `${Math.round(p99Recovery)}s` }] },
      method: "monitorThresholds: the late threshold plus the p99 time a recovery took in the window (two pulse intervals while none has been measured).",
      changeTrigger: "Weekly, from the last window of pulses and recoveries; a false alert or a late detection.",
      rationale: p99Recovery === null ? "No recovery was needed in the window; an incident opens after two more intervals without a pulse." : `Recoveries took up to ${Math.round(p99Recovery)}s; an incident opens when the pulse is still missing after that.`,
      uncertainty: p99Recovery === null ? "medium: no recovery measured yet" : `${recoveries.length < 10 ? "medium" : "low"}: ${recoveries.length} recoveries`,
    });
    return { start, interval: { from: current, to: tuned.seconds, written: pulse.written, errors: pulse.errors }, lateAfter: { value: t.lateAfterSeconds, written: late.written }, incidentAfter: { value: t.incidentAfterSeconds, written: incident.written }, p95Pickup, missed, emptyShare };
  });
  // The window read is the only use of the log: older rows go once the record above keeps their aggregates.
  if (!("skipped" in result)) await ctx.tx("ov_app", (c) => c.query(`delete from ov.pulse_log where at < $1`, [result.start]));
  const { start: _start, ...rest } = result;
  return { kind: "done", result: rest };
};
