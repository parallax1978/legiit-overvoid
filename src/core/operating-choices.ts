/**
 * Operating-choice registry (OD-20 to OD-23).
 *
 * Every value a scheduler or sender reads (a rate, a period, a threshold, a share, the scheduler interval itself)
 * comes from a versioned record with its basis, sources, date, applicability, uncertainty, rationale and status.
 * A value with no record is refused. A trial is bounded and expires; scaling needs verified outcomes.
 * Simulation never writes production records.
 */
import type { EvidenceClass, SourceRef } from "./types";

export type ChoiceStatus = "verified" | "trial" | "labelled_assumption";

export const CHOICE_KEYS = [
  "scheduler.pulse_interval_seconds",
  "scheduler.claim_batch_size",
  "jobs.lease_seconds",
  "jobs.retry_base_seconds",
  "jobs.retry_cap_seconds",
  "jobs.max_attempts", // per job class: limits are per class, no universal retry count
  "schedule.cadence_seconds", // per schedule id
  "monitor.pulse_late_after_seconds",
  "monitor.incident_after_seconds",
  "monitor.starvation_after_hours",
  "monitor.timer_cron",
  "posting.max_per_day", // per account; a ceiling, never a quota
  "posting.min_gap_minutes",
  "newsletter.min_days_between_issues", // per segment
  "outreach.max_new_per_day", // per sending account
  "outreach.follow_up_max", // per sequence
  "outreach.follow_up_gap_days",
  "cooldown.recontact_days",
  "cooldown.repeat_topic_days",
  "timing.active_hours_utc", // per audience: array of [startHour, endHour]
  "timing.quiet_hours_utc",
  "experiment.share",
  "attribution.window_hours", // per channel
  "measurement.evaluate_after_hours", // per channel+format
  "measurement.fast_check_minutes",
  "paid.max_open_proposals",
  "paid.run_days", // per ads channel: length of a proposed run (end date = start + days)
  "paid.reserve_share", // per ads channel: declared reserve for fees and overdelivery, as a share of the approved maximum
  "retention.raw_events_days",
  "retention.raw_text_days",
  "learning.min_sample", // per account+metric
  "learning.rollout_share",
  "alerts.usage_outlier_factor",
  "listening.max_reads_per_cycle", // per source
  "search.compare_period_days", // per search property: the window compared with the window before it
  "reconcile.probe_after_minutes",
  "catchup.max_items_after_outage",
  "review.draft_expiry_hours",
  "connections.state_ttl_seconds", // how long a started sign-in may take to come back
  "connections.expiry_warning_hours", // lead time before an authorization can no longer be renewed
  // Per event audience: when each milestone of a verified event is due, relative to its start, and how long it stays
  // open. {announce|reminder|replay: {offsetHours, windowHours}}; a milestone before the start never stays open past it.
  "events.milestones",
  // Per source host or global: hours after its last read before a staff-recorded fact's source page is read again.
  "facts.reverify_hours",
] as const;
export type ChoiceKey = (typeof CHOICE_KEYS)[number];

export interface ChoiceBasis {
  providerRequirements: SourceRef[];
  research: SourceRef[];
  firstParty: Array<{ metric: string; window: string; n: number; summary: string }>;
}

export interface OperatingChoice<V = unknown> {
  key: ChoiceKey;
  scope: string; // "global", "account:<id>", "segment:<id>", "channel:<id>", "audience:<id>"
  version: number;
  value: V;
  unit: string;
  status: ChoiceStatus;
  basis: ChoiceBasis;
  method: string; // the stated way to decide
  changeTrigger: string; // the stated trigger for change
  rationale: string;
  uncertainty: string;
  applicability: string;
  trial?: { startedAt: string; expiresAt: string; bound: string } | null;
  evidenceClass: EvidenceClass; // `live` for production records; simulation writes only `simulated`
  createdAt: string;
  createdBy: string;
}

export class NoOperatingChoice extends Error {
  constructor(
    public key: string,
    public scope: string,
    public why: string,
  ) {
    super(`no usable operating choice for ${key} @ ${scope}: ${why}`);
  }
}

/** Validation at write time: a value without basis, method, trigger and rationale is not a record. */
export function validateChoice(c: OperatingChoice): string[] {
  const e: string[] = [];
  if (!(CHOICE_KEYS as readonly string[]).includes(c.key)) e.push(`unknown key ${c.key}`);
  const b = c.basis;
  const sources = b.providerRequirements.length + b.research.length + b.firstParty.length;
  if (sources === 0 && c.status !== "labelled_assumption") e.push("verified or trial value needs at least one source or first-party data point");
  if (c.status === "verified" && b.firstParty.length === 0 && b.providerRequirements.length === 0) e.push("verified needs provider requirements or first-party data");
  if (!c.method.trim()) e.push("method missing");
  if (!c.changeTrigger.trim()) e.push("change trigger missing");
  if (!c.rationale.trim()) e.push("rationale missing");
  if (!c.uncertainty.trim()) e.push("uncertainty missing");
  if (!c.applicability.trim()) e.push("applicability missing");
  if (c.status === "trial" && !c.trial) e.push("trial needs start, expiry and bound");
  // The scheduler interval rests on the selected host's documented scheduling (its supported cadence, limits and cost
  // per run) or on measurements of the deployed system (pickup latency, missed windows, empty runs): never on a
  // rationale alone, even as a labelled assumption (OD-20).
  if (c.key === "scheduler.pulse_interval_seconds" && b.providerRequirements.length === 0 && b.firstParty.length === 0) e.push("the scheduler interval needs the selected host's documented scheduling or measurements of the deployed pulse");
  for (const s of [...b.providerRequirements, ...b.research]) {
    if (!/^https?:\/\//.test(s.url)) e.push(`source without url: ${s.title}`);
    if (!/^\d{4}-\d{2}-\d{2}/.test(s.readAt)) e.push(`source without read date: ${s.url}`);
  }
  return e;
}

export interface ChoiceReader {
  get<V>(key: ChoiceKey, scope: string): OperatingChoice<V> | undefined;
}

/**
 * Resolve the value in force, falling back from the specific scope to broader ones
 * ("account:x" → "channel:<c>" → "global") only where those records exist. A missing record is refused.
 */
export function requireChoice<V>(reader: ChoiceReader, key: ChoiceKey, scopes: ReadonlyArray<string>, now: Date, env: "production" | "other"): OperatingChoice<V> {
  for (const scope of scopes) {
    const c = reader.get<V>(key, scope);
    if (!c) continue;
    if (env === "production" && c.evidenceClass !== "live") throw new NoOperatingChoice(key, scope, "non-live record cannot steer production");
    if (c.status === "trial" && c.trial && new Date(c.trial.expiresAt) <= now) throw new NoOperatingChoice(key, scope, `trial expired ${c.trial.expiresAt}`);
    return c;
  }
  throw new NoOperatingChoice(key, scopes.join(" > "), "no record");
}

/**
 * Initial scheduler interval (OD-20): derived from the selected host's supported cadence and the jobs' needs.
 * To pick up a job within L seconds of it falling due, the pulse interval must not exceed L.
 * The interval is the tightest job need, but never below what the host supports.
 */
export function deriveSchedulerInterval(input: {
  hostMinIntervalSeconds: number;
  hostSource: SourceRef;
  jobNeeds: ReadonlyArray<{ jobClass: string; maxPickupLatencySeconds: number; why: string }>;
}): { seconds: number; rationale: string; shortfall: string | null } {
  const needs = [...input.jobNeeds].sort((a, b) => a.maxPickupLatencySeconds - b.maxPickupLatencySeconds);
  const tightest = needs[0];
  if (!tightest) return { seconds: input.hostMinIntervalSeconds, rationale: "no job needs recorded; host minimum used", shortfall: null };
  const seconds = Math.max(input.hostMinIntervalSeconds, tightest.maxPickupLatencySeconds);
  const shortfall = input.hostMinIntervalSeconds > tightest.maxPickupLatencySeconds ? `host minimum ${input.hostMinIntervalSeconds}s exceeds the ${tightest.jobClass} need of ${tightest.maxPickupLatencySeconds}s` : null;
  return {
    seconds,
    rationale: `Tightest need: ${tightest.jobClass} must be picked up within ${tightest.maxPickupLatencySeconds}s (${tightest.why}). Host minimum ${input.hostMinIntervalSeconds}s per ${input.hostSource.url} (read ${input.hostSource.readAt}).`,
    shortfall,
  };
}

/**
 * Tuning rule for the pulse (OD-20): shorten when observed pickup latency misses job needs or opportunities are
 * missed for lateness; lengthen when runs cost more than they return and no need is being missed. Bounded by host minimum.
 */
export function tuneSchedulerInterval(current: number, obs: { p95PickupLatencySeconds: number; tightestNeedSeconds: number; missedForLateness: number; emptyRunShare: number; hostMinIntervalSeconds: number; lengthenWhenEmptyShareAbove: number }): { seconds: number; reason: string } {
  if (obs.missedForLateness > 0 || obs.p95PickupLatencySeconds > obs.tightestNeedSeconds) {
    const s = Math.max(obs.hostMinIntervalSeconds, Math.floor(current / 2));
    return { seconds: s, reason: `p95 pickup ${obs.p95PickupLatencySeconds}s vs need ${obs.tightestNeedSeconds}s; ${obs.missedForLateness} missed for lateness` };
  }
  if (obs.emptyRunShare > obs.lengthenWhenEmptyShareAbove && current * 2 <= obs.tightestNeedSeconds) {
    return { seconds: current * 2, reason: `${Math.round(obs.emptyRunShare * 100)}% of runs found nothing due and doubling still meets the tightest need` };
  }
  return { seconds: current, reason: "observations within need" };
}
