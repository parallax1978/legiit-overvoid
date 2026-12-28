/**
 * Operating-choice registry (OD-20 to OD-23).
 *
 * Every value a scheduler or sender reads (a rate, a period, a threshold, a share, the scheduler interval itself)
 * comes from a versioned record with its basis, sources, date, applicability, uncertainty, rationale and status.
 * A value with no record is refused. A trial is bounded and expires; scaling needs verified outcomes.
 * Simulation never writes production records.
 */
import type { EvidenceClass, SourceRef } from "./types";
import { shareToPpm } from "./money";

export type ChoiceStatus = "verified" | "trial" | "labelled_assumption";

export const CHOICE_KEYS = [
  "scheduler.pulse_interval_seconds",
  "scheduler.claim_batch_size",
  "scheduler.host_min_interval_seconds", // the selected host's shortest supported scheduler interval
  "scheduler.max_pickup_latency_seconds", // per job class: how late a due job may be picked up
  "scheduler.lengthen_when_empty_share_above", // share of pulses that find nothing due, above which the pulse lengthens
  "jobs.lease_seconds",
  "jobs.retry_base_seconds",
  "jobs.retry_cap_seconds",
  "jobs.max_attempts", // per job class: limits are per class, no universal retry count
  "schedule.cadence_seconds", // per schedule id
  "monitor.pulse_late_after_seconds",
  "monitor.incident_after_seconds",
  "monitor.starvation_after_hours",
  "monitor.timer_cron",
  "output.daily_min", // per channel: finished pieces a day, published or drafted, set by the owner (D-123)
  "posting.max_per_day", // per account; what the platform and the account's safety allow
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
  "preview.max_per_day", // global: private previews made in a day while no granted account can carry the work
  "strategy.review_days", // global: days after which a strategy attempt that stored nothing, or a stopped campaign plan, is tried again (D-105)
  "strategy.material_new_evidence", // global: new qualified evidence items after which a first strategy that stored nothing is tried again sooner
  "attribution.window_hours", // per channel
  "measurement.evaluate_after_hours", // per channel+format
  "measurement.fast_check_minutes",
  // Per site or global: the order in which visit sources (operation ids, "tag" for the first-party tag) are trusted where
  // two of them report the same site on the same days; only the first-ranked source's visits count there.
  "measurement.visit_source_precedence",
  "paid.max_open_proposals",
  "paid.run_days", // per ads channel: length of a proposed run (end date = start + days)
  "paid.reserve_share", // per ads channel: declared reserve for fees and overdelivery, as a share of the approved maximum
  // Per ads account: the tax and other charges the platform bills on top of ad spend, {share, currency}, from the
  // account's own billing evidence. Without it a paid maximum "including charges" cannot be guaranteed (OD-27).
  "paid.charges_on_top",
  "retention.raw_events_days",
  "retention.raw_text_days",
  "learning.min_sample", // per account+metric
  "learning.rollout_share",
  // Per account or global: the shortest length of a bounded trial of a frequency or timing value (calibration and
  // learning). A trial is concluded only on the recorded minimum sample; one that has not reached it is extended.
  "learning.trial_days",
  // Per account or global: the window a posting or outreach frequency step compares with the window before it.
  "learning.compare_window_days",
  // Global or per account: the period results are read over (twice this) when every lesson is re-evaluated, a stopped
  // country trial waits before it is reopened, and calibration reads an account's established rate over. It does not
  // end a lesson (D-047).
  "learning.horizon_days",
  "alerts.usage_outlier_factor",
  // Per provider or global: warn once when prepaid credits would run out within this many hours at the measured burn.
  "alerts.low_balance_runway_hours",
  "listening.max_reads_per_cycle", // per source
  // Per page reader, its kind or global: how many pages discovery found by itself a reader fetches in one run.
  "discovery.max_new_pages_per_run",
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
  // How many times the private model gate runs every case for one configuration; each repeat must pass.
  "gate.repeats",
  // How many questions of one gate run are asked of the model at once.
  "gate.concurrent_questions",
] as const;
export type ChoiceKey = (typeof CHOICE_KEYS)[number];

/**
 * The keys the learning role (learning and calibration) may write: frequency, timing, follow-ups, listening volume,
 * measurement periods, source cadence and the scheduler values tuned from observed latency (OD-20, OD-22). Evaluator criteria (learning.min_sample, learning.rollout_share),
 * the experimentation share, paid limits, retention, review expiry and every other key stay with the owner and the
 * deploy. Migration 0032 enforces the same list in the database; a test keeps the two in step.
 */
export const LEARNABLE_CHOICE_KEYS = [
  "posting.max_per_day",
  "posting.min_gap_minutes",
  "newsletter.min_days_between_issues",
  "outreach.max_new_per_day",
  "outreach.follow_up_max",
  "outreach.follow_up_gap_days",
  "listening.max_reads_per_cycle",
  "measurement.evaluate_after_hours",
  "timing.active_hours_utc",
  "timing.quiet_hours_utc",
  "schedule.cadence_seconds",
  "scheduler.pulse_interval_seconds",
  "monitor.pulse_late_after_seconds",
  "monitor.incident_after_seconds",
] as const satisfies ReadonlyArray<ChoiceKey>;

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
  /**
   * `accountId` names the account whose work the trial is judged on. A segment scope ("segment:<id>") does not name one,
   * and another account's segment with the same name is a different audience, so calibration and learning record it.
   */
  trial?: { startedAt: string; expiresAt: string; bound: string; accountId?: string; extendedAt?: string } | null;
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
  // What an ads platform bills on top of ad spend depends on the account's billing country, tax status and currency:
  // it is a fact about one account, read from its billing evidence, and never assumed (OD-22, OD-27).
  if (c.key === "paid.charges_on_top") {
    const v = c.value as { share?: unknown; currency?: unknown } | null;
    if (!v || typeof v !== "object" || shareToPpm(v.share) === null || typeof v.currency !== "string" || !/^[A-Z]{3}$/.test(v.currency)) e.push('charges on top are {"share": a share of ad spend from 0 to below 1 with at most six decimals, "currency": the three-letter billing currency}');
    if (!/^account:\S+$/.test(c.scope)) e.push("charges on top are recorded per ads account (scope account:<id>)");
    if (sources === 0) e.push("charges on top need the evidence that shows them (the account's billing settings, an invoice or your own billing data): a rate is never assumed");
  }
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
 * Tuning rule for the pulse (OD-20): shorten when observed pickup latency misses the tightest job need or qualifying
 * opportunities were missed; lengthen when most pulses find nothing due and twice the measured latency would still
 * meet the tightest need (so a lengthening is never undone by the next week's measurements). Never below the host's
 * minimum.
 */
export function tuneSchedulerInterval(current: number, obs: { p95PickupLatencySeconds: number; tightestNeedSeconds: number; missedForLateness: number; emptyRunShare: number; hostMinIntervalSeconds: number; lengthenWhenEmptyShareAbove: number }): { seconds: number; reason: string } {
  const p95 = Math.round(obs.p95PickupLatencySeconds);
  if (obs.missedForLateness > 0 || obs.p95PickupLatencySeconds > obs.tightestNeedSeconds) {
    const s = Math.max(obs.hostMinIntervalSeconds, Math.floor(current / 2));
    const why = `p95 pickup ${p95}s against a need of ${obs.tightestNeedSeconds}s; ${obs.missedForLateness} qualifying opportunit${obs.missedForLateness === 1 ? "y" : "ies"} missed before selection`;
    return { seconds: s, reason: s === current ? `${why}; already at the host minimum of ${obs.hostMinIntervalSeconds}s` : why };
  }
  if (obs.emptyRunShare > obs.lengthenWhenEmptyShareAbove && obs.p95PickupLatencySeconds * 2 <= obs.tightestNeedSeconds) {
    return { seconds: current * 2, reason: `${Math.round(obs.emptyRunShare * 100)}% of pulses found nothing due, and twice the p95 pickup of ${p95}s still meets the need of ${obs.tightestNeedSeconds}s` };
  }
  return { seconds: current, reason: `p95 pickup ${p95}s within the need of ${obs.tightestNeedSeconds}s; ${Math.round(obs.emptyRunShare * 100)}% of pulses found nothing due` };
}

/** Nearest-rank percentile; null for no observations. */
export function percentile(xs: ReadonlyArray<number>, p: number): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))]!;
}

/**
 * Monitor thresholds from the measured pulse (plan section 11): a pulse is late after two intervals plus the p99
 * lateness the host's scheduler actually shows, so normal lateness raises nothing; an incident opens when it is still
 * missing after the p99 time a recovery took (two more intervals while no recovery has been measured).
 */
export function monitorThresholds(interval: number, obs: { p99LatenessSeconds: number; p99RecoverySeconds: number | null }): { lateAfterSeconds: number; incidentAfterSeconds: number } {
  const lateAfterSeconds = Math.ceil(2 * interval + Math.max(0, obs.p99LatenessSeconds));
  return { lateAfterSeconds, incidentAfterSeconds: Math.ceil(lateAfterSeconds + (obs.p99RecoverySeconds ?? 2 * interval)) };
}
