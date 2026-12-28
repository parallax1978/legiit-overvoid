/**
 * Learning pass (plan section 10), under the learning database role, which can write lessons, playbook versions
 * and operating choices and nothing that governs permissions, priorities, reviews, suppressions or limits.
 *
 * Inputs are verified real results only (production reads `live` evidence; tests and simulation read their own
 * class, which can never reach production). Unknown values are excluded. Results are judged on the metrics each
 * work order declared, in order; a metric that depends on a missing source (website analytics) holds back only
 * the comparisons that need it, and learning continues from the other verified results.
 *
 * What it changes: variant preferences per account (new lessons and playbook versions with a bounded rollout and
 * an automatic rollback trigger), audience fit per account and product, measurement periods from the account's own accrual curves, and posting ceilings,
 * outreach volume and newsletter spacing from demonstrated results, fatigue and deliverability signals. Excluded
 * seller outcomes never enter any comparison (OD-11).
 *
 * Quality of what is learned (scenario 7): a comparison is judged on the best-ranked declared metric that decides it
 * (qualified people before attention, attention before raw reach); like for like in time, so a season or a shifted mix
 * is not an arm's advantage; an advantage seen only in the earlier results (novelty) waits; a lesson whose own results,
 * read again, no longer show it (a corrected or late reading) is withdrawn as invalidated; and work that applied a
 * change is judged against the arm it replaced, on all of it and on its recent half, so a change whose advantage faded
 * is rolled back. The database lets the learning role record only the operating choices results tune
 * (LEARNABLE_CHOICE_KEYS).
 *
 * Lessons last (D-047): marketing knowledge accumulates for the system's life. No lesson ends because time passed.
 * Each pass re-evaluates every active lesson against the verified results in its scope over the results window and
 * records what it found (confirmed, not contradicted, inconclusive, insufficient, or no recent evidence) on the lesson
 * and in its history (lesson-history.ts). Established knowledge is kept unless adequate evidence supports a change
 * (D-050): insufficient evidence (below the recorded sample) and inconclusive evidence (no significant difference, but
 * consistent with what the lesson was learned from) change nothing; genuine contradiction (another arm significantly
 * ahead, or a difference significantly smaller than the one learned) replaces, reverses, rolls back, withdraws or clears
 * it; and invalidated evidence (its own results, read again, no longer showing it) withdraws it. Each change is kept
 * with its reason and figures, and a later lesson on the same question names the one it follows. Lessons set aside arms and accounts only up to the recorded exploration share
 * (chooseVariant, planOn), so evidence on the alternatives keeps arriving and an approach that lost can win later.
 *
 * A trial of one of those values is concluded only on the evidence that used it (trialEvidence): the work that reads
 * the value, for the account (and segment) the trial is for, created while this record governed that work with the
 * trial's value, against the same work before the trial; each side needs the recorded minimum sample (concludeTrial).
 * Trial lengths and frequency comparison windows are recorded operating choices (learning.trial_days,
 * learning.compare_window_days), never constants here.
 */
import { spacingScope, spacingScopes } from "./newsletter-spacing";
import type pg from "pg";
import type { Handler } from "../runner";
import { envClass } from "../deps";
import { all, one } from "../../db/pool";
import { loadChoices, numOrNull, valueOrNull, writeChoiceVersion } from "../choices";
import { accrualAgeHours, compareArms, concludeTrial, effectContradicted, frequencyStep, guardrailVeto, holdsRecently, rankMetrics, shouldRollBack, stats, withinWeeks, type Comparison, type Observation } from "../../core/learning";
import { readingsOf } from "./exploration";
import { LEARNABLE_CHOICE_KEYS, type ChoiceKey, type ChoiceReader } from "../../core/operating-choices";
import { validateNoRecruitmentSteps } from "../../core/policy/seller-rule";
import { decideCountryTrials } from "./country-trials";
import { changeLesson, lessonEvent, previousOnQuestion, recordReviews, Reviews, setAsideArm } from "./lesson-history";
import { DIMENSIONS } from "./variants";
import { poolKey } from "./capacity-pools";
import { USABLE_CAPABILITY } from "./context";
import { priorityClass, type PriorityClass, type PriorityRecord } from "../../core/priority";
import type { Product } from "../../core/types";

/** Values the owner set himself are left as he set them. */
const OWNER_SET = "owner-instruction";
import { siteCoverage, siteOf, trackedPaths } from "../../measurement/visit-sources";

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const GUARDRAILS = ["complaints", "unsubscribes", "hides", "negative_feedback", "unfollows", "bounces"];
/** Metrics that need a website-visit source. */
const VISIT_METRICS = new Set(["qualified_visits", "qualified_visits_new", "qualified_visits_returning", "qualified_visits_unknown", "visits", "registrations"]);

export interface ActionResult {
  actionId: string;
  accountId: string;
  channel: string;
  family: string;
  kind: string;
  /** The email segment of a newsletter or return campaign. */
  segment: string | null;
  /** The products the work was for (audience fit is judged per account and product). */
  products: string[];
  variant: Record<string, unknown>;
  metrics: Record<string, number | null>;
  declared: string[];
  verifiedAt: Date;
  lessons: string[];
  /** The work order the result came from (its reading is recorded for exploration, D-050). */
  workOrderId?: string;
}

export function learnableClasses(env: "production" | "other", envName: string): string[] {
  if (env === "production") return ["live"];
  return envName === "staging" ? ["sandbox"] : ["simulated"];
}

export async function visitSourceAvailable(c: pg.PoolClient): Promise<boolean> {
  const r = await one(c, `select 1 from ov.capability_status where status = any($1) and (operation like 'matomo.%' or operation like 'ga4.%' or operation like 'clicky.%' or operation like 'tag.%') limit 1`, [USABLE_CAPABILITY]);
  return !!r;
}

/**
 * Results of matured verified actions: each metric at the reading closest to (and not before) its measurement period.
 * Visit metrics come from the work as it was delivered: only an attributable path (a link carrying the work order's
 * campaign id in the delivered content, its short link, or visits attributed to it) can bring a visit; a planned
 * destination the delivered content left out cannot. They count each real visit once (counted visits only) and read
 * unknown while a site the work links to is not measured by a counted source across the action's attribution window
 * (from delivery to the end of the window `attributionHoursFor` gives, or open-ended where it gives none), up to the
 * latest coverage evidence: an outage or an interval no source is shown to cover makes them unknown, never zero.
 */
export async function loadResults(c: pg.PoolClient, now: Date, classes: string[], evaluateFor: (accountId: string, channel: string) => number | null, visitsAvailable: boolean, horizonDays: number, attributionHoursFor: (channel: string) => number | null = () => null, only: ReadonlyArray<string> | null = null): Promise<ActionResult[]> {
  const rows = await all(
    c,
    `select a.id, a.account_id, a.channel, a.kind, a.payload->>'segment' as segment, a.verified_at, w.id as work_order_id, w.family, w.variant, w.measurement, w.products, w.destination_url,
            a.payload - 'members' - 'audience' as content,
            coalesce((select array_agg(lesson_id::text) from ov.lesson_applications la where la.work_order_id = w.id), '{}') as lessons,
            coalesce((select array_agg(distinct l.target_url) from ov.links l where l.work_order_id = w.id), '{}') as short_links,
            coalesce((select array_agg(distinct v.site) from ov.visits v where v.action_id = a.id and v.site is not null), '{}') as visit_sites,
            exists (select 1 from ov.visits v where v.action_id = a.id) as visited
       from ov.actions a join ov.work_orders w on w.id = a.work_order_id
      where a.state = 'verified' and a.evidence_class = any($1) and a.kind in ('original', 'newsletter', 'return_campaign', 'cold_outreach', 'follow_up')
        and ${only ? "a.id = any($2::uuid[])" : "a.verified_at > $2"}`,
    // `only`: these results read again wherever they fall (a lesson's own evidence, D-050); otherwise the results window.
    [classes, only ? [...only] : new Date(now.getTime() - horizonDays * 2 * DAY)],
  );
  const out: ActionResult[] = [];
  for (const r of rows) {
    const evalH = evaluateFor(r.account_id, r.channel);
    if (evalH === null) continue;
    const verifiedAt = new Date(r.verified_at);
    if (now.getTime() - verifiedAt.getTime() < evalH * HOUR) continue; // not matured yet
    const mrows = await all(c, `select distinct on (metric) metric, value from ov.action_metrics where action_id = $1 and age_hours >= $2 order by metric, age_hours asc`, [r.id, evalH]);
    const metrics: Record<string, number | null> = {};
    for (const m of mrows) metrics[m.metric] = m.value === null ? null : Number(m.value);
    // Work that delivered no link (a link-free post or video, or a link-free arm whose work order kept its planned
    // destination) brings no attributable visit: its visit metrics are not applicable, never zero, so a link-free arm
    // is compared with linked work on what both can produce. A record that holds no delivered links (made outside the
    // production path) falls back to the plan, less a link-free arm.
    const tracked = trackedPaths(r.content, r.work_order_id);
    const recorded = Array.isArray(r.content?.links);
    const planned = !recorded && !!r.destination_url && r.variant?.link !== false;
    const linked = tracked.length > 0 || r.short_links.length > 0 || r.visited || planned;
    // The sites the work sends people to must each be measured from its delivery on: unknown otherwise, never zero.
    const sites = [...new Set([...tracked, ...r.short_links].map(siteOf).filter((x): x is string => !!x).concat(r.visit_sites))];
    const window = attributionHoursFor(r.channel);
    const until = window === null ? null : new Date(verifiedAt.getTime() + window * HOUR);
    const measured = visitsAvailable && linked && [...(await siteCoverage(c, sites, verifiedAt, until)).values()].every((why) => why === null);
    if (measured) {
      const v = await one(
        c,
        `select count(*) filter (where qualified and filter_reason is null)::int q, count(*) filter (where filter_reason is null)::int n, count(*) filter (where filter_reason = 'bot')::int bots,
                count(*) filter (where qualified and filter_reason is null and visitor_status = 'new')::int qn,
                count(*) filter (where qualified and filter_reason is null and visitor_status = 'returning')::int qr,
                count(*) filter (where qualified and filter_reason is null and visitor_status = 'unknown')::int qu
           from ov.visits where action_id = $1 and counted`,
        [r.id],
      );
      metrics.qualified_visits = v?.q ?? 0;
      // New, returning and unknown stay separate outcomes, each from the visit's own evidence (never the campaign's
      // purpose). Where no visit's status is known, new and returning are unknown rather than zero.
      const known = (v?.qn ?? 0) + (v?.qr ?? 0);
      metrics.qualified_visits_new = known > 0 ? v!.qn : null;
      metrics.qualified_visits_returning = known > 0 ? v!.qr : null;
      metrics.qualified_visits_unknown = v?.qu ?? 0;
      metrics.visits = v?.n ?? 0;
      metrics.bot_share = v && v.n + v.bots > 0 ? v.bots / (v.n + v.bots) : null;
      // Registrations the action brought, counting only outcomes that may count as results: seller registrations,
      // recruitment leads, first listings and unclear registrations are recorded as excluded and earn nothing (OD-11).
      const reg = await one(c, `select count(*)::int n from ov.outcomes where action_id = $1 and type = 'registration' and not excluded`, [r.id]);
      metrics.registrations = reg?.n ?? 0;
    }
    out.push({ actionId: r.id, accountId: r.account_id, channel: r.channel, family: r.family, kind: r.kind, segment: r.segment ?? null, products: r.products ?? [], variant: r.variant ?? {}, metrics, declared: r.measurement?.metrics ?? [], verifiedAt, lessons: r.lessons ?? [] , workOrderId: String(r.work_order_id) });
  }
  return out;
}

/** Declared metrics a comparison may use, best first (rankMetrics), skipping metrics whose source is missing. */
export function usableMetrics(group: ReadonlyArray<ActionResult>, visitsAvailable: boolean): { metrics: string[]; heldBack: string[] } {
  const ranked = rankMetrics(group[0]?.declared ?? []);
  return { metrics: ranked.filter((m) => visitsAvailable || !VISIT_METRICS.has(m)), heldBack: visitsAvailable ? [] : ranked.filter((m) => VISIT_METRICS.has(m)) };
}

/** Best-ranked declared metric with values on this group, skipping metrics whose source is missing. */
export function primaryMetric(group: ActionResult[], visitsAvailable: boolean): { metric: string | null; heldBack: string[] } {
  const declared = rankMetrics(group[0]?.declared ?? []);
  const heldBack: string[] = [];
  for (const m of declared) {
    if (VISIT_METRICS.has(m) && !visitsAvailable) {
      heldBack.push(m);
      continue;
    }
    if (group.some((g) => g.metrics[m] !== undefined && g.metrics[m] !== null)) return { metric: m, heldBack };
  }
  return { metric: null, heldBack };
}

export interface DimensionTrace {
  metric: string;
  kind: string;
  arms: Array<{ arm: string; n: number; mean: number }>;
  why?: string;
}
/** Each metric a judgement compared: the comparison and the results behind each arm (a lesson's own evidence). */
export type Compared = Record<string, { cmp: Comparison; ids: Record<string, string[]> }>;
export type DimensionVerdict =
  | { kind: "winner"; metric: string; cmp: Extract<Comparison, { kind: "winner" }>; trace: DimensionTrace[]; compared: Compared }
  | { kind: "none"; trace: DimensionTrace[]; noDifference: string[]; compared: Compared };

/**
 * One variant dimension on one account, judged on the best-ranked metric that decides it:
 * - only results that used an arm of the dimension and have a value on the metric count (unknown is never zero), and
 *   they are compared week by week (withinWeeks), so a season or a shifted mix is not an arm's advantage;
 * - a metric on which the arms do not differ, or lack the sample, passes the decision to the next one down;
 * - a winner whose advantage is gone in the latest week in which both arms ran (novelty, or a season now past) is not
 *   learned.
 */
export function judgeDimension(group: ReadonlyArray<ActionResult>, dim: string, metrics: ReadonlyArray<string>, minSample: number, sign: 1 | -1): DimensionVerdict {
  const trace: DimensionTrace[] = [];
  const noDifference: string[] = [];
  const compared: Compared = {};
  for (const metric of metrics) {
    const obs: Observation[] = [];
    for (const r of group) {
      if (r.variant[dim] === undefined) continue;
      const v = r.metrics[metric];
      if (typeof v !== "number" || !Number.isFinite(v)) continue;
      obs.push({ arm: JSON.stringify(r.variant[dim]), value: v, at: r.verifiedAt, id: r.actionId });
    }
    if (new Set(obs.map((o) => o.arm)).size < 2) continue;
    const timed = withinWeeks(obs);
    const arms: Record<string, number[]> = {};
    const ids: Record<string, string[]> = {};
    for (const o of timed) {
      (arms[o.arm] ??= []).push(o.value);
      if (o.id) (ids[o.arm] ??= []).push(o.id);
    }
    const cmp = compareArms(arms, minSample, sign);
    compared[metric] = { cmp, ids };
    const t: DimensionTrace = { metric, kind: cmp.kind, arms: cmp.arms.map((a) => ({ arm: a.arm, n: a.n, mean: Number(a.mean.toFixed(3)) })) };
    if (cmp.kind === "winner") {
      const recent = holdsRecently(timed, cmp.winner.arm, cmp.loser.arm, sign);
      if (recent.holds) {
        trace.push(t);
        return { kind: "winner", metric, cmp, trace, compared };
      }
      trace.push({ ...t, kind: "held", why: `novelty: ${cmp.winner.arm} led overall but not in the latest results (${recent.detail})` });
      continue;
    }
    trace.push(cmp.kind === "insufficient" ? { ...t, why: cmp.reason } : t);
    if (cmp.kind === "no_difference") noDifference.push(metric);
  }
  return { kind: "none", trace, noDifference, compared };
}

/** Playbook versions learning writes hold preferences over the closed variant dimensions only, and nothing in them may
 * read as seller acquisition (OD-09, OD-10). */
function playbookDefinitionValid(definition: Record<string, any>): boolean {
  if (Object.keys(definition).some((k) => k !== "preferences")) return false;
  for (const [dim, arm] of Object.entries(definition.preferences ?? {})) {
    if (!DIMENSIONS[dim]?.arms.some((a) => JSON.stringify(a) === JSON.stringify(arm))) return false;
  }
  return validateNoRecruitmentSteps(Object.entries(definition.preferences ?? {}).map(([dim, arm]) => ({ id: dim, description: String(arm) }))).length === 0;
}

/**
 * The two arms of an audience-fit comparison, like for like: results are grouped by the variant arms they used (hook,
 * link and the other tested dimensions), only groups holding both the product's work and comparison work count, and
 * each value is taken relative to its group's mean (put back on the metric's scale with the overall mean). Otherwise a
 * product whose posts happened to use a weaker hook would look like a poor fit for the audience.
 */
export function fitArms(measured: ReadonlyArray<ActionResult>, metric: string, isProduct: (r: ActionResult) => boolean, comparable: (r: ActionResult) => boolean): { product: number[]; other: number[] } {
  const strata = new Map<string, { product: number[]; other: number[] }>();
  for (const r of measured) {
    const side = isProduct(r) ? "product" : comparable(r) ? "other" : null;
    if (!side) continue;
    const key = JSON.stringify(Object.keys(DIMENSIONS).filter((d) => r.variant?.[d] !== undefined).map((d) => [d, r.variant[d]]));
    const s = strata.get(key) ?? { product: [], other: [] };
    s[side].push(r.metrics[metric] as number);
    strata.set(key, s);
  }
  const mixed = [...strata.values()].filter((s) => s.product.length && s.other.length);
  const pooled = mixed.flatMap((s) => [...s.product, ...s.other]);
  const grand = pooled.length ? pooled.reduce((a, b) => a + b, 0) / pooled.length : 0;
  const out = { product: [] as number[], other: [] as number[] };
  for (const s of mixed) {
    const xs = [...s.product, ...s.other];
    const m = xs.reduce((a, b) => a + b, 0) / xs.length;
    out.product.push(...s.product.map((v) => v - m + grand));
    out.other.push(...s.other.map((v) => v - m + grand));
  }
  return out;
}

/** The action kinds learning reads results for (loadResults). */
const RESULT_KINDS = ["original", "newsletter", "return_campaign", "cold_outreach", "follow_up"] as const;
type ReadingWork = Pick<ActionResult, "accountId" | "channel" | "segment">;
const accountThenChannel = (r: ReadingWork) => [`account:${r.accountId}`, `channel:${r.channel}`, "global"];

/**
 * Which work reads each value results tune, and the scopes it reads, in order (the first scope with a record in force
 * governs): posting ceilings and pools in select.ts, send times in timing.ts, follow-ups in sequences.ts, and the
 * newsletter spacing in select.ts, where a segment's record comes before the account's. Daily new contacts are read
 * only by first pitches (the sequences opened); follow-ups read their own count and spacing. A value no item of work
 * reads (a period, a cadence, a scheduler setting) has no per-item results to conclude a trial on.
 */
export const READ_BY: Partial<Record<ChoiceKey, { kinds: ReadonlyArray<string>; scopes: (r: ReadingWork) => string[] }>> = {
  "posting.max_per_day": { kinds: ["original"], scopes: accountThenChannel },
  "posting.min_gap_minutes": { kinds: ["original"], scopes: accountThenChannel },
  "timing.active_hours_utc": { kinds: RESULT_KINDS, scopes: accountThenChannel },
  "timing.quiet_hours_utc": { kinds: RESULT_KINDS, scopes: accountThenChannel },
  "newsletter.min_days_between_issues": { kinds: ["newsletter", "return_campaign"], scopes: (r) => [...spacingScopes(r.accountId, r.segment), "global"] },
  "outreach.max_new_per_day": { kinds: ["cold_outreach"], scopes: (r) => [`account:${r.accountId}`, "global"] },
  "outreach.follow_up_max": { kinds: ["follow_up"], scopes: (r) => [`account:${r.accountId}`, "global"] },
  "outreach.follow_up_gap_days": { kinds: ["follow_up"], scopes: (r) => [`account:${r.accountId}`, "global"] },
};

export interface ChoiceVersion {
  scope: string;
  version: number;
  value: unknown;
  createdAt: Date;
  supersededAt: Date | null;
}

/** The version of a record at `scope` in force at `at`, from the record's history. */
export function versionAt(versions: ReadonlyArray<ChoiceVersion>, scope: string, at: Date): ChoiceVersion | null {
  return versions.find((v) => v.scope === scope && v.createdAt.getTime() <= at.getTime() && (!v.supersededAt || v.supersededAt.getTime() > at.getTime())) ?? null;
}

/**
 * The evidence a trial is concluded on (OD-20 to OD-23). The trial side is the verified, matured results of the work
 * that reads the value (READ_BY), for the account the trial is for and, for a segment record, that segment, created
 * since the trial began while this record governed that work (the first scope it reads had its record in force) with
 * the trial's own value. Work of another account, even to a segment with the same name, of another segment, of a kind
 * that does not read the value, or created under an earlier value is not evidence. The comparison side is the same
 * work in the period of the same length before the trial, under the value in force before it at this scope where
 * there was one. A segment record's account is the one named on the trial, else the audience's owner, else the only
 * account whose work used it; with several and none named, no evidence is matched (unknown stays unknown).
 */
export function trialEvidence(i: {
  key: ChoiceKey;
  scope: string;
  value: unknown;
  startedAt: Date;
  spanMs: number;
  /** The account the trial names (or owns its segment), where known. */
  account: string | null;
  /** The version of this record in force just before the trial began, if any. */
  prior: ChoiceVersion | null;
  versions: ReadonlyArray<ChoiceVersion>;
  results: ReadonlyArray<ActionResult & { createdAt: Date }>;
}): { during: ActionResult[]; before: ActionResult[]; account: string | null; why: string | null } {
  const reads = READ_BY[i.key];
  if (!reads) return { during: [], before: [], account: i.account, why: `no item of work reads ${i.key}, so no per-item result can conclude it` };
  const [kind, ...rest] = i.scope.split(":");
  const id = rest.join(":");
  const inScope = (r: ActionResult) => (kind === "account" ? r.accountId === id : kind === "segment" ? (r.segment ?? "all") === id : kind === "channel" ? r.channel === id : kind === "global");
  const governing = (r: ActionResult & { createdAt: Date }) => {
    for (const s of reads.scopes(r)) {
      const v = versionAt(i.versions, s, r.createdAt);
      if (v) return v;
    }
    return null;
  };
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const start = i.startedAt.getTime();
  const work = i.results.filter((r) => reads.kinds.includes(r.kind) && inScope(r));
  const during = work.filter((r) => {
    const g = r.createdAt.getTime() >= start ? governing(r) : null;
    return !!g && g.scope === i.scope && same(g.value, i.value);
  });
  const before = work.filter((r) => {
    const t = r.createdAt.getTime();
    if (t >= start || t < start - i.spanMs) return false;
    if (!i.prior) return true;
    const g = governing(r);
    return !!g && g.scope === i.scope && g.version === i.prior.version;
  });
  let account = kind === "account" ? id : i.account;
  if (!account && kind === "segment") {
    const senders = new Set([...during, ...before].map((r) => r.accountId));
    if (senders.size > 1) return { during: [], before: [], account: null, why: `${i.scope} is used by ${senders.size} accounts and the trial names none: whose audience it was judged on is unknown` };
    account = [...senders][0] ?? null;
  }
  const mine = (r: ActionResult) => !account || r.accountId === account;
  return { during: during.filter(mine), before: before.filter(mine), account, why: null };
}

/** An item of work for a frequency step: whose it is, what kind, and when it was created (the value it read is the one
 * in force then). */
export interface StepItem {
  accountId: string;
  channel: string;
  kind: string;
  segment: string | null;
  createdAt: Date;
}

/**
 * The evidence one frequency step may be taken on (steps 4, 4b and 4c; OD-20, OD-22, OD-24). Each result serves one
 * decision about a value:
 * - The work is the work that reads the setting (READ_BY): its kind, and the account, channel and segment `match`
 *   names, each item matched to the version of the record in force when it was created.
 * - The recent side is only work created under the value now in force at `scope`, since that value took effect. A trial
 *   kept or extended with the same value does not restart it; any change of value does. So after a step, the results
 *   that prompted it cannot count again as evidence of how the new value performs: a further step waits until the
 *   recorded minimum sample of fresh, matured results exists under the new value (`freshOnly` says the recent side is
 *   held to them). An old item whose readings matured late is no evidence of the new value, whichever way it points.
 * - The prior side is the baseline: the same work just before the recent side began, under whatever value governed it.
 * A value in force for a whole window (or, counted in items, for all of the latest items) is judged as before: the
 * latest window against the one before it.
 */
export function stepEvidence<T extends StepItem>(i: {
  key: ChoiceKey;
  /** The scope whose record governs the work (the one the value in force was read from). */
  scope: string;
  versions: ReadonlyArray<ChoiceVersion>;
  items: ReadonlyArray<T>;
  match: (r: T) => boolean;
  now: Date;
  window: { days: number } | { items: number };
}): { since: Date | null; recent: T[]; prior: T[]; freshOnly: boolean; from: Date } {
  const reads = READ_BY[i.key];
  const current = versionAt(i.versions, i.scope, i.now);
  if (!reads || !current) return { since: null, recent: [], prior: [], freshOnly: false, from: i.now };
  // The value took effect with the earliest of the unbroken run of versions at this scope that hold it.
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const atScope = i.versions.filter((v) => v.scope === i.scope).sort((a, b) => b.version - a.version);
  let first = current;
  for (const v of atScope) {
    if (v.version >= current.version) continue;
    if (v.version !== first.version - 1 || !same(v.value, current.value)) break;
    first = v;
  }
  const since = first.createdAt;
  const governed = (r: T) => {
    for (const s of reads.scopes(r)) {
      const v = versionAt(i.versions, s, r.createdAt);
      if (v) return v.scope === i.scope && v.version >= first.version && v.version <= current.version;
    }
    return false;
  };
  const work = i.items.filter((r) => reads.kinds.includes(r.kind) && i.match(r)).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const fresh = work.filter((r) => r.createdAt.getTime() >= since.getTime() && governed(r));
  if ("days" in i.window) {
    const span = i.window.days * DAY;
    const from = new Date(Math.max(since.getTime(), i.now.getTime() - span));
    const recent = fresh.filter((r) => r.createdAt.getTime() >= from.getTime());
    const prior = work.filter((r) => r.createdAt.getTime() < from.getTime() && r.createdAt.getTime() >= from.getTime() - span);
    return { since, recent, prior, freshOnly: since.getTime() > i.now.getTime() - span, from };
  }
  const n = i.window.items;
  const recent = fresh.slice(0, n);
  const from = recent.length ? recent[recent.length - 1]!.createdAt : since;
  const prior = work.filter((r) => r.createdAt.getTime() < from.getTime()).slice(0, n);
  return { since, recent, prior, freshOnly: fresh.length < n && work.some((r) => r.createdAt.getTime() < since.getTime()), from };
}

/** Every version of a record, at every scope (the history stepEvidence and trialEvidence match work against). */
async function versionsOf(c: pg.PoolClient, key: ChoiceKey): Promise<ChoiceVersion[]> {
  return (await all(c, `select scope, version, value, created_at, superseded_at from ov.operating_choices where key = $1`, [key])).map((v) => ({ scope: v.scope, version: v.version, value: v.value, createdAt: new Date(v.created_at), supersededAt: v.superseded_at ? new Date(v.superseded_at) : null }));
}

/** The evidence a frequency step was taken on, as its record states it. */
function stepWindow(ev: { since: Date | null; recent: ReadonlyArray<StepItem>; prior: ReadonlyArray<StepItem>; from: Date }, value: unknown): string {
  return `${ev.recent.length} item(s) of work created under ${JSON.stringify(value)} from ${ev.from.toISOString()} (the value in force since ${ev.since?.toISOString() ?? "unknown"}), against ${ev.prior.length} just before`;
}

/** Fatigue and deliverability signals of one item, from the guardrails it reported (none reported: unknown, not zero).
 * An email issue is read per delivered message, since issues differ in size. */
export function fatigueOf(r: ActionResult): number | null {
  const g = GUARDRAILS.map((k) => r.metrics[k]).filter((x): x is number => typeof x === "number" && Number.isFinite(x));
  if (!g.length) return null;
  const sum = g.reduce((a, b) => a + b, 0);
  if (r.kind !== "newsletter" && r.kind !== "return_campaign") return sum;
  const delivered = r.metrics.delivered;
  return typeof delivered === "number" && delivered > 0 ? sum / delivered : null;
}

/** The recorded minimum sample, trial length and comparison window for an account (OD-20); null where none is recorded. */
function evaluation(choices: ChoiceReader, account: string | null, now: Date, env: "production" | "other") {
  const scopes = account ? [`account:${account}`] : [];
  return {
    minSample: numOrNull(choices, "learning.min_sample", scopes, now, env),
    trialDays: numOrNull(choices, "learning.trial_days", scopes, now, env),
    windowDays: numOrNull(choices, "learning.compare_window_days", scopes, now, env),
  };
}

export const learnHandler: Handler = async (ctx) => {
  const { deps } = ctx;
  const now = deps.clock.now();
  const env = envClass(deps);
  const sign = deps.strategies.feedbackSign;
  return ctx.tx("ov_learning", async (c) => {
    // One learning run at a time: two runs due in the same pulse would otherwise both find no lesson and both record
    // it. The second waits here, then reads what the first committed.
    await c.query(`select pg_advisory_xact_lock(hashtext('ov.learn'))`);
    const choices = await loadChoices(c);
    const classes = learnableClasses(env, deps.env.name);
    const visitsAvailable = await visitSourceAvailable(c);
    const evaluateFor = (acct: string, ch: string) => numOrNull(choices, "measurement.evaluate_after_hours", [`account:${acct}`, `channel:${ch}`], now, env);
    // The learning horizon is a recorded operating choice (learning.horizon_days, OD-20); without one nothing is judged.
    const horizon = numOrNull(choices, "learning.horizon_days", [], now, env);
    if (horizon === null) return { kind: "done", result: { skipped: "no learning horizon is recorded (learning.horizon_days)" } };
    // A visit counts for an action only inside its attribution window (visits.ts): coverage is needed across it alone.
    const attributionHoursFor = (ch: string) => numOrNull(choices, "attribution.window_hours", [`channel:${ch}`], now, env);
    const results = await loadResults(c, now, classes, evaluateFor, visitsAvailable, horizon, attributionHoursFor);
    // What each matured verified result gave learning, per work order: exploration counts work with a value on a
    // lesson's metric as usable evidence, and work that ended without one no longer counts (D-050, exploration.ts).
    for (const [workOrderId, metrics] of readingsOf(results)) {
      await c.query(
        `insert into ov.learning_readings (work_order_id, metrics, read_at, evidence_class) values ($1, $2, $3, $4)
         on conflict (work_order_id) do update set metrics = excluded.metrics, read_at = excluded.read_at, evidence_class = excluded.evidence_class`,
        [workOrderId, metrics, now, classes[0]],
      );
    }
    const summary = { results: results.length, lessons: 0, withdrawn: 0, invalidated: 0, contradicted: 0, rolledBack: 0, promoted: 0, reversed: 0, reviewed: {} as Record<string, number>, heldBack: [] as string[], periods: 0, ceilings: 0, trials: [] as Array<{ key: string; scope: string; action: string }>, countryTrials: [] as Array<{ subject: string; action: string; why: string }>, comparisons: [] as any[] };

    // No lesson ends by time (D-047): the passes below re-evaluate each one, and only evidence changes it.
    const reviews = new Reviews();

    // 0. Trials are concluded before they lapse (two learning cycles ahead), so a bounded trial never leaves a value
    //    missing: kept as verified on a comparison that meets the recorded sample, returned to the earlier value,
    //    or extended unchanged, still labelled. Each is judged only on the evidence that used it (trialEvidence).
    const learnEvery = numOrNull(choices, "schedule.cadence_seconds", ["schedule:learn"], now, env) ?? DAY / 1000;
    // Only trials of what results tune are learning's to conclude; a trial the owner recorded stays his.
    const dueTrials = await all(c, `select * from ov.operating_choices where superseded_at is null and status = 'trial' and (trial->>'expiresAt')::timestamptz <= $1 and key = any($2) order by key, scope`, [new Date(now.getTime() + 2 * learnEvery * 1000), LEARNABLE_CHOICE_KEYS]);
    // When each result's work was created: the value it read is the one in force then (the version under test, and
    // the version a frequency step judges in steps 4 to 4c).
    const createdAt = new Map<string, Date>();
    if (results.length) {
      for (const row of await all(c, `select id::text as id, created_at from ov.actions where id = any($1::uuid[])`, [results.map((r) => r.actionId)])) createdAt.set(row.id, new Date(row.created_at));
    }
    const timed = results.flatMap((r) => (createdAt.has(r.actionId) ? [{ ...r, createdAt: createdAt.get(r.actionId)! }] : []));
    const segmentIds = [...new Set(dueTrials.filter((t) => String(t.scope).startsWith("segment:")).map((t) => String(t.scope).slice("segment:".length)))];
    const owners = new Map<string, string>();
    for (const r of segmentIds.length ? await all(c, `select id, account_id from ov.audiences where id = any($1) and account_id is not null`, [segmentIds]) : []) owners.set(r.id, r.account_id);
    for (const t of dueTrials) {
      const versions = await versionsOf(c, t.key);
      const started = new Date(t.trial?.startedAt ?? t.created_at);
      const span = Math.max(DAY, now.getTime() - started.getTime());
      // The value in force at this scope just before the trial began (an extension keeps the trial's start, so the
      // version before it is the same trial, not the earlier value).
      const prior = versionAt(versions, t.scope, new Date(started.getTime() - 1));
      const prev = prior ? await one(c, `select value, status, trial from ov.operating_choices where key = $1 and scope = $2 and version = $3`, [t.key, t.scope, prior.version]) : null;
      const named = typeof t.trial?.accountId === "string" ? t.trial.accountId : String(t.scope).startsWith("segment:") ? (owners.get(String(t.scope).slice("segment:".length)) ?? null) : null;
      const ev = trialEvidence({ key: t.key, scope: t.scope, value: t.value, startedAt: started, spanMs: span, account: named, prior, versions, results: timed });
      const { metric } = primaryMetric([...ev.during, ...ev.before], visitsAvailable);
      const per = (rs: ActionResult[]) => (metric ? rs.map((r) => r.metrics[metric]).filter((v): v is number => typeof v === "number" && Number.isFinite(v)) : []);
      const tired = (rs: ActionResult[]) => rs.map(fatigueOf).filter((v): v is number => v !== null);
      const { minSample } = evaluation(choices, ev.account, now, env);
      const verdict =
        ev.why !== null || minSample === null
          ? { action: "extend" as const, why: `${ev.why ?? "no minimum sample is recorded for this account, so no comparison can be judged"}: extended unchanged as a limited, labelled trial` }
          : concludeTrial({ trialOutcomes: ev.during.length, perItemTrial: per(ev.during), perItemBefore: per(ev.before), fatigueTrial: tired(ev.during), fatigueBefore: tired(ev.before), hasPrevious: !!prev, minSample });
      // The spacing actually applied between the issues that used a newsletter spacing under test.
      const gaps = t.key === "newsletter.min_days_between_issues" ? ev.during.map((r) => createdAt.get(r.actionId)!.getTime()).sort((a, b) => a - b).flatMap((x, k, xs) => (k ? [(x - xs[k - 1]!) / DAY] : [])) : [];
      const applied = gaps.length ? `; issues went out a median of ${[...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)]!.toFixed(1)} days apart` : "";
      const evidence = { metric: metric ?? "verified outcomes", window: `${started.toISOString().slice(0, 10)} to ${now.toISOString().slice(0, 10)}, against the ${Math.round(span / DAY)} days before`, n: ev.during.length, summary: `${verdict.why}${applied}` };
      const basis = { providerRequirements: t.basis?.providerRequirements ?? [], research: t.basis?.research ?? [], firstParty: [...(t.basis?.firstParty ?? []), evidence] };
      const common = { key: t.key, scope: t.scope, unit: t.unit, basis, changeTrigger: t.change_trigger, applicability: t.applicability, evidenceClass: classes[0] as any, createdBy: "learning", now };
      const accountId = ev.account ?? t.trial?.accountId;
      const w =
        verdict.action === "keep"
          ? await writeChoiceVersion(c, { ...common, value: t.value, status: "verified", trial: null, method: `Trial concluded: ${t.method}`, rationale: verdict.why, uncertainty: `measured on ${ev.during.length} verified outcome(s) under the value against ${ev.before.length} before it` })
          : verdict.action === "revert"
            ? await writeChoiceVersion(c, { ...common, value: prev!.value, status: prev!.status === "trial" ? "trial" : prev!.status, trial: prev!.status === "trial" ? { startedAt: now.toISOString(), expiresAt: new Date(now.getTime() + span).toISOString(), bound: prev!.trial?.bound ?? "earlier value", ...(accountId ? { accountId } : {}) } : null, method: "Trial concluded: returned to the value in force before it.", rationale: verdict.why, uncertainty: t.uncertainty })
            : await writeChoiceVersion(c, { ...common, value: t.value, status: "trial", trial: { ...t.trial, expiresAt: new Date(new Date(t.trial.expiresAt).getTime() + span).toISOString(), extendedAt: now.toISOString(), ...(accountId ? { accountId } : {}) }, method: t.method, rationale: `${t.rationale} Extended: ${verdict.why}.`, uncertainty: t.uncertainty });
      if (w.written) summary.trials.push({ key: t.key, scope: t.scope, action: verdict.action });
    }

    // 0b. Country trials (family 21): each is decided on its own matured verified outcomes against the same accounts'
    //     other verified work; until then it stays bounded and labelled, and a country scales only on that decision.
    summary.countryTrials = await decideCountryTrials(c, results, now, horizon, (r) => fatigueOf({ ...r, kind: "original" } as ActionResult));

    // 1. Rollout and automatic rollback of active lessons, judged on the work that applied them against the arm they
    //    replaced (audience-fit lessons are judged afresh in 2b instead: no work applies them). The reference is the
    //    replaced arm running beside the change where the rollout left it enough work (same weeks, same season), else
    //    the replaced arm as it was when the lesson was made. All the applied work and its recent half are both judged,
    //    so a change whose advantage faded (novelty) rolls back even while its early results hold the average up.
    //    Judged before new comparisons, which then hold a preference the latest week no longer supports (novelty), so a
    //    rolled-back preference is not re-learned from the same results.
    const byAccount = new Map<string, ActionResult[]>();
    for (const r of results) byAccount.set(r.accountId, [...(byAccount.get(r.accountId) ?? []), r]);
    const active = await all(c, `select * from ov.lessons where status = 'active' and dimension is not null and dimension not like 'fit:%' and evidence_class = any($1)`, [classes]);
    for (const l of active) {
      const acct = String(l.scope).replace(/^account:/, "");
      const minSample = numOrNull(choices, "learning.min_sample", [`account:${acct}`], now, env);
      if (minSample === null) continue;
      const mine = byAccount.get(acct) ?? [];
      const valueOf = (r: ActionResult) => r.metrics[l.metric];
      const applied = mine.filter((r) => r.lessons.includes(l.id) && typeof valueOf(r) === "number").sort((a, b) => a.verifiedAt.getTime() - b.verifiedAt.getTime()).map((r) => valueOf(r) as number);
      const replacedArm = l.rollback_trigger?.belowArm ?? l.baseline?.loser?.arm ?? null;
      const beside = mine.filter((r) => !r.lessons.includes(l.id) && replacedArm !== null && JSON.stringify(r.variant[l.dimension]) === replacedArm && r.verifiedAt >= new Date(l.created_at) && typeof valueOf(r) === "number").map((r) => valueOf(r) as number);
      const reference = beside.length >= minSample ? { ...stats(beside), source: "the replaced arm running beside it" } : { ...(l.baseline?.loser ?? { mean: 0, sd: 0, n: 1 }), source: "the replaced arm when the lesson was made" };
      const whole = shouldRollBack(applied, reference, minSample, sign);
      const recent = shouldRollBack(applied.slice(Math.floor(applied.length / 2)), reference, minSample, sign);
      // Whether a rollout may widen is judged on all work in the preferred arm since the lesson: the share the rollout
      // leaves to chance picks that arm too, and its results are the same evidence that the change holds up (D-065).
      const inArm = mine.filter((r) => (r.lessons.includes(l.id) || (r.verifiedAt >= new Date(l.created_at) && JSON.stringify(r.variant[l.dimension]) === JSON.stringify(l.prefer?.arm))) && typeof valueOf(r) === "number").sort((a, b) => a.verifiedAt.getTime() - b.verifiedAt.getTime()).map((r) => valueOf(r) as number);
      const wideWhole = shouldRollBack(inArm, reference, minSample, sign);
      const wideRecent = shouldRollBack(inArm.slice(Math.floor(inArm.length / 2)), reference, minSample, sign);
      const figures = { metric: l.metric, applied: stats(applied), reference: { mean: reference.mean, sd: reference.sd, n: reference.n, source: reference.source }, minSample };
      if (whole.rollBack || recent.rollBack) {
        const detail = whole.rollBack ? whole.detail : `recent applied work: ${recent.detail}`;
        await changeLesson(c, l, "rolled_back", "rolled_back", { why: `${detail}, against ${reference.source}`, figures }, now);
        if (l.playbook_version_id) await c.query(`update ov.playbook_versions set status = 'rolled_back' where id = $1`, [l.playbook_version_id]);
        summary.rolledBack++;
      } else if (wideWhole.promote && wideRecent.promote && Number(l.baseline?.rolloutShare ?? 1) < 1) {
        await c.query(`update ov.lessons set baseline = baseline || '{"rolloutShare": 1}'::jsonb, evidence = evidence || $2 where id = $1`, [l.id, { promoted: `${wideWhole.detail}, against ${reference.source}`, at: now.toISOString() }]);
        if (l.playbook_version_id) await c.query(`update ov.playbook_versions set status = 'active', rollout_share = 1 where id = $1`, [l.playbook_version_id]);
        await lessonEvent(c, { lessonId: l.id, kind: "promoted", before: "active", after: "active", detail: { why: `${wideWhole.detail}, against ${reference.source}`, figures: { ...figures, applied: stats(inArm) } }, evidenceClass: l.evidence_class, at: now });
        reviews.note(l.id, { outcome: "not_contradicted", detail: `work in its preferred arm held up against ${reference.source} (${wideWhole.detail})`, figures });
        summary.promoted++;
      } else if (applied.length >= minSample) {
        reviews.note(l.id, { outcome: "not_contradicted", detail: `the work that applied it is not significantly below ${reference.source} (${whole.detail}; recent half: ${recent.detail})`, figures });
      }
    }

    // 1b. Invalidated evidence (D-050): each lesson that recorded the results it was learned from has them read again
    //     (wherever they now fall in time), with the sample recorded when it was learned. Where they no longer show what
    //     it says (a corrected or late reading, or results since found not delivered, which no longer count), the lesson
    //     is withdrawn as invalidated and its playbook version rolled back: new work explores again. Where they still
    //     show it, nothing changes here; later results are judged in 2 and 2b.
    for (const l of await all(c, `select * from ov.lessons where status = 'active' and dimension is not null and evidence_class = any($1) and evidence ? 'basis'`, [classes])) {
      const basis = l.evidence.basis as { metric: string; minSample: number; arms: Record<string, string[]> };
      const ids = [...new Set(Object.values(basis.arms ?? {}).flat())];
      if (!ids.length || !(basis.minSample > 0)) continue;
      const reread = await loadResults(c, now, classes, evaluateFor, visitsAvailable, horizon, attributionHoursFor, ids);
      const fit = String(l.dimension).startsWith("fit:");
      let holds: boolean;
      let figures: Record<string, unknown>;
      if (fit) {
        const side = new Map(Object.entries(basis.arms).flatMap(([arm, xs]) => xs.map((id) => [id, arm] as const)));
        const arms = fitArms(reread.filter((r) => typeof r.metrics[basis.metric] === "number"), basis.metric, (r) => side.get(r.actionId) === "product", (r) => side.get(r.actionId) === "other");
        const cmp = compareArms(arms, basis.minSample, sign);
        holds = cmp.kind === "winner" && cmp.loser.arm === "product";
        figures = { metric: basis.metric, arms: cmp.arms.map((a) => ({ arm: a.arm, n: a.n, mean: Number(a.mean.toFixed(3)) })), minSample: basis.minSample };
      } else {
        const v = judgeDimension(reread, l.dimension, [basis.metric], basis.minSample, sign);
        holds = v.kind === "winner" && v.cmp.winner.arm === JSON.stringify(l.prefer?.arm);
        figures = { metric: basis.metric, arms: v.trace[0]?.arms ?? [], minSample: basis.minSample };
      }
      if (holds) continue;
      const gone = ids.length - reread.length;
      const why = `the results it was learned from, read again, no longer show it on ${basis.metric}${gone ? ` (${gone} of ${ids.length} no longer count as verified results)` : ""}`;
      await changeLesson(c, l, "superseded", "invalidated", { why, figures: { ...figures, results: ids.length, noLongerCounted: gone } }, now);
      if (l.playbook_version_id) await c.query(`update ov.playbook_versions set status = 'rolled_back' where id = $1`, [l.playbook_version_id]);
      summary.withdrawn++;
      summary.invalidated++;
    }

    // 2. Variant preferences per account, each dimension judged on the best-ranked metric that decides it
    //    (judgeDimension). An established lesson changes only on adequate evidence (D-050): a later comparison that
    //    prefers another arm significantly replaces or reverses it, and one whose measured difference is significantly
    //    smaller than the one it was learned from contradicts it (withdrawn, its playbook version rolled back: new work
    //    explores again). A comparison that finds no significant difference but is consistent with the lesson is
    //    inconclusive and changes nothing, nor does a winner on a metric ranked below the lesson's own while its own
    //    metric does not contradict it.
    for (const [acct, group] of byAccount) {
      const { metrics, heldBack } = usableMetrics(group, visitsAvailable);
      if (heldBack.length) summary.heldBack.push(...heldBack.map((m) => `${acct}:${m}`));
      if (!metrics.length) continue;
      const minSample = numOrNull(choices, "learning.min_sample", [`account:${acct}`, `family:${group[0]!.family}`], now, env);
      if (minSample === null) continue;
      const rollout = numOrNull(choices, "learning.rollout_share", [`account:${acct}`], now, env);
      if (rollout === null) continue; // a validated change needs a recorded rollout share before it is applied
      const evidenceClass = classes[0]!;
      const scope = `account:${acct}`;
      for (const dim of Object.keys(DIMENSIONS)) {
        const verdict = judgeDimension(group, dim, metrics, minSample, sign);
        if (!verdict.trace.length) continue;
        const lead = verdict.kind === "winner" ? verdict.trace[verdict.trace.length - 1]! : verdict.trace[0]!;
        summary.comparisons.push({ acct, dim, metric: lead.metric, kind: verdict.kind === "winner" ? "winner" : lead.kind, arms: lead.arms, trace: verdict.trace });
        const current = await one(c, `select id, status, prefer, metric, playbook_version_id, evidence_class, rollback_trigger, baseline from ov.lessons where scope = $1 and dimension = $2 and status = 'active'`, [scope, dim]);
        // The current lesson judged on its own metric in this pass: contradicted, inconclusive, or nothing to judge.
        const ownMetric = (): { kind: "contradicted" | "inconclusive"; detail: string; figures: Record<string, unknown> } | null => {
          const own = current ? verdict.compared[current.metric] : undefined;
          if (!current || !own || own.cmp.kind === "insufficient") return null;
          const preferred = own.cmp.arms.find((a) => a.arm === JSON.stringify(current.prefer?.arm));
          const aside = own.cmp.arms.find((a) => a.arm === setAsideArm(current));
          const figures = { metric: current.metric, arms: own.cmp.arms.map((a) => ({ arm: a.arm, n: a.n, mean: Number(a.mean.toFixed(3)) })), minSample };
          const was = current.baseline?.winner && current.baseline?.loser ? { preferred: current.baseline.winner, setAside: current.baseline.loser } : null;
          if (!preferred || !aside || !was) return { kind: "inconclusive", detail: `no significant difference on ${current.metric}, and no recorded difference to test it against; the lesson stays in force`, figures };
          const e = effectContradicted(was, { preferred, setAside: aside }, minSample, sign);
          if (e.kind === "contradicted") return { kind: "contradicted", detail: `later results contradict it on ${current.metric}: ${e.detail}`, figures: { ...figures, z: e.z } };
          if (e.kind === "insufficient") return null;
          return { kind: "inconclusive", detail: `later results at the minimum sample are consistent with it on ${current.metric} (${e.detail}); the lesson stays in force`, figures: { ...figures, z: e.z } };
        };
        const contradict = async (finding: { detail: string; figures: Record<string, unknown> }) => {
          await changeLesson(c, current!, "superseded", "contradicted", { why: finding.detail, figures: finding.figures }, now);
          if (current!.playbook_version_id) await c.query(`update ov.playbook_versions set status = 'rolled_back' where id = $1`, [current!.playbook_version_id]);
          summary.withdrawn++;
          summary.contradicted++;
        };
        if (verdict.kind !== "winner") {
          const finding = ownMetric();
          if (finding?.kind === "contradicted") await contradict(finding);
          else if (finding) reviews.note(current!.id, { outcome: "inconclusive", detail: finding.detail, figures: finding.figures });
          continue;
        }
        const { cmp, metric } = verdict;
        // A winner on a metric ranked below the lesson's own changes it only where its own metric contradicts it.
        if (current && JSON.stringify(current.prefer?.arm) !== cmp.winner.arm && metrics.indexOf(metric) > metrics.indexOf(current.metric) && metrics.includes(current.metric)) {
          const finding = ownMetric();
          if (finding?.kind !== "contradicted") {
            reviews.note(current.id, { outcome: "inconclusive", detail: `${cmp.winner.arm} leads on ${metric}, ranked below the lesson's own metric ${current.metric}, which does not contradict it${finding ? ` (${finding.detail})` : ""}; the lesson stays in force`, figures: { metric, arms: lead.arms, z: cmp.z, minSample } });
            continue;
          }
        }
        const guard: Record<string, number[]> = {};
        for (const r of group) {
          if (r.variant[dim] === undefined || typeof r.metrics[metric] !== "number") continue;
          const g = GUARDRAILS.map((k) => r.metrics[k]).filter((x): x is number => typeof x === "number");
          if (g.length) (guard[JSON.stringify(r.variant[dim])] ??= []).push(g.reduce((a, b) => a + b, 0));
        }
        const veto = guardrailVeto(guard, cmp.winner.arm, cmp.loser.arm);
        if (veto.veto) continue;
        const arm = JSON.parse(cmp.winner.arm);
        if (current && JSON.stringify(current.prefer?.arm) === JSON.stringify(arm)) {
          reviews.note(current.id, { outcome: "confirmed", detail: `${cmp.winner.arm} still beats ${cmp.loser.arm} on ${metric} (z=${cmp.z.toFixed(2)})`, figures: { metric, arms: lead.arms, z: cmp.z, minSample } });
          continue;
        }
        const playbookId = `${group[0]!.family}/${group[0]!.channel}/${acct}`;
        const prev = await one(c, `select id, version from ov.playbook_versions where playbook_id = $1 order by version desc limit 1`, [playbookId]);
        // The version holds the account's preferences still in force (withdrawn and rolled-back ones are left out).
        const kept = await all(c, `select dimension, prefer from ov.lessons where scope = $1 and status = 'active' and dimension is not null and dimension not like 'fit:%' and dimension <> $2`, [scope, dim]);
        const definition = { preferences: { ...Object.fromEntries(kept.map((k) => [k.dimension, k.prefer?.arm])), [dim]: arm } };
        if (!playbookDefinitionValid(definition)) continue;
        // The lesson this one follows on the same question, active or not: a newer comparison replaces an active one, and
        // where the new winner is the arm the earlier lesson set aside, an approach that lost is recognized as better.
        const earlier = current ?? (await previousOnQuestion(c, scope, dim));
        const reversal = !!earlier && setAsideArm(earlier) === cmp.winner.arm;
        if (current) {
          await changeLesson(c, current, "superseded", reversal ? "reversed" : "replaced", { why: `${cmp.winner.arm} now beats ${cmp.loser.arm} on ${metric} (z=${cmp.z.toFixed(2)})`, figures: { metric, arms: lead.arms, z: cmp.z, minSample } }, now);
          if (current.playbook_version_id) await c.query(`update ov.playbook_versions set status = 'retired' where id = $1 and status in ('trial', 'active')`, [current.playbook_version_id]);
        }
        if (reversal) summary.reversed++;
        const followsNote = earlier ? (reversal ? ` This reverses an earlier lesson on this account that had preferred ${JSON.stringify(earlier.prefer?.arm)}.` : ` It replaces an earlier lesson that had preferred ${JSON.stringify(earlier.prefer?.arm)}.`) : "";
        await c.query(`insert into ov.playbooks (id, family, name) values ($1, $2, $3) on conflict (id) do nothing`, [playbookId, group[0]!.family, `${group[0]!.family} on ${group[0]!.channel} (${acct})`]);
        const pv = await one(c, `insert into ov.playbook_versions (playbook_id, version, definition, status, rollout_share, rollback_trigger, evidence, parent_version_id) values ($1,$2,$3,'trial',$4,$5,$6,$7) returning id`, [
          playbookId, (prev?.version ?? 0) + 1, definition, Math.min(1, rollout),
          { metric, dimension: dim, below: { arm: cmp.loser.arm, mean: cmp.loser.mean, sd: cmp.loser.sd, n: cmp.loser.n } },
          JSON.stringify([{ metric, z: cmp.z, arms: cmp.arms, evidenceClass, at: now.toISOString(), judged: verdict.trace }]), prev?.id ?? null,
        ]);
        const made = await one(
          c,
          `insert into ov.lessons (scope, statement, evidence, status, dimension, prefer, metric, baseline, evidence_class, rollback_trigger, playbook_version_id, created_at, supersedes)
           values ($1,$2,$3,'active',$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id`,
          [
            scope,
            `On ${group[0]!.channel} (${acct}), ${dim} = ${cmp.winner.arm} beat ${cmp.loser.arm} on ${metric}: ${cmp.winner.mean.toFixed(2)} vs ${cmp.loser.mean.toFixed(2)} per item, week by week (n=${cmp.winner.n}/${cmp.loser.n}, z=${cmp.z.toFixed(2)}).${followsNote}`,
            {
              arms: cmp.arms, z: cmp.z, liftShare: cmp.liftShare, actions: group.length, guardrail: veto.detail, judged: verdict.trace,
              // The results it was learned from, read again on every pass (1b, D-050).
              basis: { metric, minSample, arms: verdict.compared[metric]?.ids ?? {} },
              ...(earlier ? { follows: { lessonId: earlier.id, preferred: earlier.prefer?.arm ?? null, reversal } } : {}),
            },
            dim, { arm }, metric,
            { winner: cmp.winner, loser: cmp.loser, rolloutShare: Math.min(1, rollout) }, evidenceClass,
            { metric, belowArm: cmp.loser.arm, belowMean: cmp.loser.mean }, pv!.id, now, earlier?.id ?? null,
          ],
        );
        await lessonEvent(c, { lessonId: made!.id, kind: "learned", before: null, after: "active", detail: { why: `${cmp.winner.arm} beat ${cmp.loser.arm} on ${metric}`, figures: { metric, arms: lead.arms, z: cmp.z, minSample }, ...(earlier ? { follows: earlier.id, reversal } : {}) }, evidenceClass, at: now });
        reviews.note(made!.id, { outcome: "confirmed", detail: `learned in this pass: ${cmp.winner.arm} beat ${cmp.loser.arm} on ${metric} (z=${cmp.z.toFixed(2)})`, figures: { metric, arms: lead.arms, z: cmp.z, minSample } });
        summary.lessons++;
      }
    }

    // 2b. Audience fit per account and product: an account whose own work for one product drew significantly less of
    //     its primary metric than its other work has a poor fit for that product, recorded as a lesson that planning
    //     reads: the product's original work goes to its other accounts, less the recorded exploration share, and where
    //     that account is its only placement it ranks after same-class work there (never giving its slot to
    //     lower-priority work), so results keep arriving and a later run can confirm or clear the lesson.
    //     Without enough results on both sides nothing is recorded: the account stays eligible, as a limited trial.
    //     The hierarchy governs learning (OD-02): a product is compared only with work of the same or a higher priority
    //     class, so lower-priority work drawing more attention (easier clicks) never makes a primary product look unfit.
    const priorities = (await one(c, `select record from ov.priorities order by version desc limit 1`))?.record as PriorityRecord | undefined;
    const RANK: PriorityClass[] = ["primary", "distant_third", "eligible", "low"];
    const rankOf = (products: ReadonlyArray<string>) => (priorities ? RANK.indexOf(priorityClass(priorities, products as Product[])) : 0);
    for (const [acct, group] of byAccount) {
      const { metric } = primaryMetric(group, visitsAvailable);
      if (!metric) continue;
      const minSample = numOrNull(choices, "learning.min_sample", [`account:${acct}`, `family:${group[0]!.family}`], now, env);
      if (minSample === null) continue;
      const measured = group.filter((r) => typeof r.metrics[metric] === "number");
      for (const product of new Set(measured.flatMap((r) => r.products))) {
        const own = rankOf([product]);
        const arms = fitArms(measured, metric, (r) => r.products.includes(product), (r) => rankOf(r.products) <= own);
        const cmp = compareArms(arms, minSample, sign);
        if (cmp.kind === "insufficient") continue; // the lesson, if any, stays in force (recorded below as insufficient)
        const scope = `account:${acct}`;
        const dim = `fit:${product}`;
        const current = await one(c, `select id, status, evidence_class, metric, baseline from ov.lessons where scope = $1 and dimension = $2 and status = 'active'`, [scope, dim]);
        const poor = cmp.kind === "winner" && cmp.loser.arm === "product";
        const figures = { metric, arms: cmp.arms.map((a) => ({ arm: a.arm, n: a.n, mean: Number(a.mean.toFixed(3)) })), z: cmp.z ?? null, minSample };
        if (!poor) {
          if (!current) continue;
          // A fit lesson is cleared only on adequate evidence (D-050): the product's work now significantly ahead of the
          // account's other work, or a gap significantly smaller than the one the lesson was learned from. A comparison
          // that finds no significant gap but is consistent with the recorded one is inconclusive: the lesson stays.
          const p = cmp.arms.find((a) => a.arm === "product");
          const o = cmp.arms.find((a) => a.arm === "other");
          const was = current.metric === metric && current.baseline?.product && current.baseline?.other ? { preferred: current.baseline.other, setAside: current.baseline.product } : null;
          const e = was && p && o ? effectContradicted(was, { preferred: o, setAside: p }, minSample, sign) : null;
          if (cmp.kind === "winner" || e?.kind === "contradicted") {
            const why = cmp.kind === "winner" ? `${product} work is now significantly ahead of the account's other work on ${metric} (z=${cmp.z.toFixed(2)})` : `the gap it was learned from is significantly smaller now on ${metric}: ${e!.detail}`;
            await changeLesson(c, current, "superseded", "fit_cleared", { why, grounds: "contradicted", figures: { ...figures, ...(e ? { contradictionZ: e.z } : {}) } }, now);
            summary.withdrawn++;
            summary.contradicted++;
          } else {
            reviews.note(current.id, { outcome: "inconclusive", detail: `no significant gap on ${metric} now${e ? `, consistent with the one it was learned from (${e.detail})` : ", and no recorded gap on this metric to test it against"}; the lesson stays in force`, figures });
          }
          continue;
        }
        if (current) {
          reviews.note(current.id, { outcome: "confirmed", detail: `${product} work still below the account's other work on ${metric} (z=${cmp.z.toFixed(2)})`, figures });
          continue;
        }
        const p = cmp.arms.find((a) => a.arm === "product")!;
        const o = cmp.arms.find((a) => a.arm === "other")!;
        const earlier = await previousOnQuestion(c, scope, dim);
        const made = await one(
          c,
          `insert into ov.lessons (scope, statement, evidence, status, dimension, prefer, metric, baseline, evidence_class, rollback_trigger, created_at, supersedes)
           values ($1,$2,$3,'active',$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
          [
            scope,
            `On ${group[0]!.channel} (${acct}), work for ${product} drew ${p.mean.toFixed(2)} ${metric} per item against ${o.mean.toFixed(2)} for its other work of the same or a higher priority, like for like on the account's variant arms (n=${p.n}/${o.n}, z=${cmp.z.toFixed(2)}): a poor audience fit for ${product} there.`,
            {
              arms: cmp.arms, z: cmp.z, actions: measured.length, comparedWith: "work of the same or a higher priority class, within the same variant arms",
              // The results it was learned from, read again on every pass (1b, D-050).
              basis: { metric, minSample, arms: { product: measured.filter((r) => r.products.includes(product)).map((r) => r.actionId), other: measured.filter((r) => !r.products.includes(product) && rankOf(r.products) <= own).map((r) => r.actionId) } },
              ...(earlier ? { follows: { lessonId: earlier.id, status: earlier.status } } : {}),
            },
            dim, { arm: false, product }, metric,
            { product: p, other: o }, classes[0]!, { metric, clearedWhen: "the account's results for the product are no longer below its other work, at the recorded minimum sample" }, now, earlier?.id ?? null,
          ],
        );
        await lessonEvent(c, { lessonId: made!.id, kind: "learned", before: null, after: "active", detail: { why: `${product} work below the account's other work on ${metric}`, figures, ...(earlier ? { follows: earlier.id } : {}) }, evidenceClass: classes[0]!, at: now });
        reviews.note(made!.id, { outcome: "confirmed", detail: `learned in this pass: ${product} work below the account's other work on ${metric} (z=${cmp.z.toFixed(2)})`, figures });
        summary.lessons++;
      }
    }

    // Every active lesson's re-evaluation is recorded, including those this pass could not judge: no verified result in
    // its scope within the results window (no recent evidence), or results short of the recorded sample (insufficient).
    // Neither changes the lesson.
    summary.reviewed = await recordReviews(c, reviews, classes, new Set([...byAccount.keys()].map((a) => `account:${a}`)), horizon * 2, now);

    // 3. Measurement periods from the account's own accrual curves.
    const pairs = await all(c, `select distinct a.account_id, a.channel from ov.actions a where a.state = 'verified' and a.evidence_class = any($1) and a.account_id is not null`, [classes]);
    for (const p of pairs) {
      const minSample = numOrNull(choices, "learning.min_sample", [`account:${p.account_id}`], now, env);
      if (minSample === null) continue;
      const series = await all(c, `select m.action_id as "actionId", m.age_hours::float as "ageHours", m.value::float as value from ov.action_metrics m join ov.actions a on a.id = m.action_id join ov.work_orders w on w.id = a.work_order_id where a.account_id = $1 and a.channel = $2 and m.metric = (w.measurement->'metrics'->>0) and a.evidence_class = any($3)`, [p.account_id, p.channel, classes]);
      const age = accrualAgeHours(series, minSample);
      if (age === null || age <= 0) continue;
      const cur = valueOrNull<number>(choices, "measurement.evaluate_after_hours", [`account:${p.account_id}`], now, env);
      const rounded = Math.ceil(age);
      if (cur !== null && Math.abs(cur - rounded) / cur < 0.25) continue; // within a quarter: no change
      const w = await writeChoiceVersion(c, {
        key: "measurement.evaluate_after_hours", scope: `account:${p.account_id}`, value: rounded, unit: "hours", status: "verified",
        basis: { providerRequirements: [], research: [], firstParty: [{ metric: "primary declared metric accrual", window: `last ${horizon * 2} days`, n: new Set(series.map((s) => s.actionId)).size, summary: `median item reaches 90% of its latest reading by ${rounded}h` }] },
        method: "Smallest age at which the median item had reached 90% of its latest reading (accrualAgeHours).", changeTrigger: "The accrual curve moves by a quarter or more.",
        rationale: "Evaluating once results have largely arrived avoids judging slow formats early and fast ones late.", uncertainty: "medium: depends on the sample of curves", applicability: `account ${p.account_id} on ${p.channel}`,
        trial: null, evidenceClass: classes[0] as any, createdBy: "learning", now,
      });
      if (w.written) summary.periods++;
    }

    // 4. Posting ceilings from demonstrated results and fatigue signals. The latest window (learning.compare_window_days)
    //    is compared with the one before it; each needs the recorded minimum sample, and a change is a trial of the
    //    recorded length (learning.trial_days). Without those records nothing is changed. Each result serves one step
    //    (stepEvidence): after a change, only posts created under the new ceiling count as its recent results, so the
    //    posts that prompted a cut never prompt another. Steps 4 to 4c read the values in force after step 0 concluded
    //    any trial in this pass.
    const current = await loadChoices(c);
    const ceilingVersions = await versionsOf(c, "posting.max_per_day");
    const accts = await all(c, `select distinct account_id, channel from ov.actions where kind = 'original' and state = 'verified' and evidence_class = any($1) and account_id is not null`, [classes]);
    for (const p of accts) {
      const scope = `account:${p.account_id}`;
      const cur = valueOrNull<number>(current, "posting.max_per_day", [scope], now, env);
      if (cur === null) continue;
      // The owner's own number stands (D-123): it rises every week and is held only by a platform's warning.
      if (current.get("posting.max_per_day", scope)?.createdBy === OWNER_SET) continue;
      const { minSample, trialDays, windowDays } = evaluation(current, p.account_id, now, env);
      if (minSample === null || trialDays === null || windowDays === null) continue;
      const ev = stepEvidence({ key: "posting.max_per_day", scope, versions: ceilingVersions, items: timed, match: (r) => r.accountId === p.account_id && r.channel === p.channel, now, window: { days: windowDays } });
      const { metric } = primaryMetric([...ev.recent, ...ev.prior], visitsAvailable);
      if (!metric) continue;
      const perPost = (rs: ActionResult[]) => rs.map((r) => r.metrics[metric]).filter((v): v is number => typeof v === "number");
      const fatigue = (rs: ActionResult[]) => rs.map(fatigueOf).filter((v): v is number => v !== null);
      if (ev.freshOnly && perPost(ev.recent).length < minSample) {
        summary.heldBack.push(`posting.max_per_day:${p.account_id}: waits for ${minSample} results of work under the current value (${perPost(ev.recent).length} so far)`);
        continue;
      }
      const limited = await one(c, `select count(distinct date_trunc('day', updated_at))::int n from ov.opportunities where state in ('scored', 'expired') and qualifies and decision->>'pool' = $1 and updated_at > $2`, [poolKey("post", p.account_id, p.channel), ev.from]);
      const reg = deps.providers.adapters;
      let providerMax: number | null = null;
      for (const a of reg.values()) for (const s of a.operations) if (s.channel === p.channel && !s.isRead && s.limits?.perDay) providerMax = providerMax === null ? s.limits.perDay : Math.min(providerMax, s.limits.perDay);
      const step = frequencyStep({ current: cur, providerMax, capacityLimitedDays: limited?.n ?? 0, perPostRecent: perPost(ev.recent), perPostPrior: perPost(ev.prior), fatigueRecent: fatigue(ev.recent), fatiguePrior: fatigue(ev.prior), minSample });
      if (step.next === cur) continue;
      // A raise is itself a trial: no further raise until that trial has been concluded on its outcomes (step 0).
      // Lowering on fatigue or falling results is not held back by a running trial; it needs its own fresh evidence.
      const rec = current.get<number>("posting.max_per_day", scope);
      if (step.next > cur && rec?.status === "trial" && rec.trial && new Date(rec.trial.expiresAt) > now) {
        summary.heldBack.push(`posting.max_per_day:${p.account_id}: raise waits for the running trial`);
        continue;
      }
      const w = await writeChoiceVersion(c, {
        key: "posting.max_per_day", scope, value: step.next, unit: "posts per day (ceiling)", status: "trial",
        basis: { providerRequirements: [], research: [], firstParty: [{ metric, window: stepWindow(ev, cur), n: perPost(ev.recent).length + perPost(ev.prior).length, summary: step.why }] },
        method: "frequencyStep: raise one step when the ceiling held back qualifying work and results per post held; lower one step on fatigue or falling results. Recent results are only posts created under the ceiling in force, each used for one step (stepEvidence).",
        changeTrigger: "Fatigue signals, results per post, or qualifying work held back by the ceiling, on posts made under the ceiling in force.", rationale: step.why, uncertainty: `medium: up to two ${windowDays}-day windows`, applicability: `account ${p.account_id}`,
        trial: { startedAt: now.toISOString(), expiresAt: new Date(now.getTime() + trialDays * DAY).toISOString(), bound: `ceiling ${step.next}; lowered at once on fatigue in posts made under it`, accountId: p.account_id },
        evidenceClass: classes[0] as any, createdBy: "learning", now,
      });
      if (w.written) summary.ceilings++;
    }

    // 4b. Outreach volume per sending account (new contacts a day): raised one step when qualifying prospects waited for
    //     the day's volume while replies per message held, nothing bounced more and nobody complained more; lowered one
    //     step when bounces or complaints rose (deliverability) or replies per message fell. A bounced message is not a
    //     verified delivery, so it is read from its failure receipt as soon as it bounces. The latest window
    //     (learning.compare_window_days) is compared with the one before it. The evidence is first pitches only: the
    //     volume is read by the first message of each sequence (READ_BY), while a follow-up belongs to a sequence opened
    //     earlier, under whatever volume was in force then, and has its own settings. Each message serves one step
    //     (stepEvidence): after a change, only first pitches sent under the new volume are its recent evidence, so
    //     bounces or complaints already acted on never move it again, and new ones on messages sent under it count as
    //     soon as the recorded minimum sample of them exists. Suppressing a bounced or complaining address is not
    //     learning's: that happens at once, whatever this step does.
    const volumeVersions = await versionsOf(c, "outreach.max_new_per_day");
    const senders = await all(c, `select distinct account_id from ov.actions where kind = 'cold_outreach' and state in ('verified', 'failed') and evidence_class = any($1) and account_id is not null`, [classes]);
    for (const p of senders) {
      const scope = `account:${p.account_id}`;
      const cur = valueOrNull<number>(current, "outreach.max_new_per_day", [scope], now, env);
      if (cur === null) continue;
      const { minSample, trialDays, windowDays } = evaluation(current, p.account_id, now, env);
      if (minSample === null || trialDays === null || windowDays === null) continue;
      const priorStart = new Date(now.getTime() - 2 * windowDays * DAY);
      const firstPitches = results.filter((r) => r.accountId === p.account_id && r.kind === "cold_outreach");
      const { metric } = primaryMetric(firstPitches, visitsAvailable);
      if (!metric) continue;
      const sent = await all(c,
        `select a.id, a.channel, a.created_at, exists (select 1 from ov.receipts r where r.action_id = a.id and r.kind = 'failed' and r.evidence ? 'bounce') as bounced
           from ov.actions a where a.account_id = $1 and a.kind = 'cold_outreach' and a.evidence_class = any($2) and a.created_at >= $3 and a.state in ('verified', 'failed')`,
        [p.account_id, classes, priorStart]);
      const byId = new Map(firstPitches.map((r) => [r.actionId, r]));
      // A message counts once it bounced or its readings matured; one still maturing is not evidence yet.
      const messages = sent.flatMap((m) =>
        m.bounced || byId.has(m.id) ? [{ accountId: p.account_id as string, channel: m.channel as string, kind: "cold_outreach", segment: null, createdAt: new Date(m.created_at), bounced: !!m.bounced, result: byId.get(m.id) ?? null }] : [],
      );
      const ev = stepEvidence({ key: "outreach.max_new_per_day", scope, versions: volumeVersions, items: messages, match: (m) => m.accountId === p.account_id, now, window: { days: windowDays } });
      const perMessage = (ms: typeof messages) => ms.flatMap((m) => (m.bounced ? [] : [m.result?.metrics[metric]])).filter((v): v is number => typeof v === "number");
      const delivery = (ms: typeof messages) => ms.map((m) => (m.bounced ? 1 : 0) + (typeof m.result?.metrics.complaints === "number" ? (m.result.metrics.complaints as number) : 0));
      if (ev.freshOnly && ev.recent.length < minSample) {
        summary.heldBack.push(`outreach.max_new_per_day:${p.account_id}: waits for ${minSample} first pitches sent under the current value (${ev.recent.length} so far)`);
        continue;
      }
      const limited = await one(c, `select count(distinct date_trunc('day', updated_at))::int n from ov.opportunities where state in ('scored', 'expired') and qualifies and decision->>'pool' = $1 and updated_at > $2`, [poolKey("outreach", p.account_id), ev.from]);
      let providerMax: number | null = null;
      for (const a of deps.providers.adapters.values()) for (const s of a.operations) if (s.channel === "outreach" && !s.isRead && s.limits?.perDay) providerMax = providerMax === null ? s.limits.perDay : Math.min(providerMax, s.limits.perDay);
      const step = frequencyStep({ current: cur, providerMax, capacityLimitedDays: limited?.n ?? 0, perPostRecent: perMessage(ev.recent), perPostPrior: perMessage(ev.prior), fatigueRecent: delivery(ev.recent), fatiguePrior: delivery(ev.prior), minSample });
      if (step.next === cur) continue;
      const rec = current.get<number>("outreach.max_new_per_day", scope);
      if (step.next > cur && rec?.status === "trial" && rec.trial && new Date(rec.trial.expiresAt) > now) {
        summary.heldBack.push(`outreach.max_new_per_day:${p.account_id}: raise waits for the running trial`);
        continue;
      }
      const why = step.why.replace("fatigue signals rose", "bounces or complaints rose (deliverability)").replace("results per post", "replies per message");
      const w = await writeChoiceVersion(c, {
        key: "outreach.max_new_per_day", scope, value: step.next, unit: "new contacts per day", status: "trial",
        basis: { providerRequirements: [], research: [], firstParty: [{ metric: `${metric}; bounces and complaints per first pitch`, window: stepWindow(ev, cur), n: ev.recent.length + ev.prior.length, summary: why }] },
        method: "frequencyStep: raise one step when prospects waited for the day's volume and replies held with no rise in bounces or complaints; lower one step on a rise in bounces or complaints or a fall in replies. Evidence is first pitches only, and recent evidence only those sent under the volume in force, each used for one step (stepEvidence).",
        changeTrigger: "Bounce, complaint or reply rates of first pitches sent under the volume in force; prospects held back by the volume.", rationale: why, uncertainty: `medium: up to two ${windowDays}-day windows`, applicability: `sending account ${p.account_id}`,
        trial: { startedAt: now.toISOString(), expiresAt: new Date(now.getTime() + trialDays * DAY).toISOString(), bound: `volume ${step.next}; lowered at once on bounces or complaints in first pitches sent under it`, accountId: p.account_id },
        evidenceClass: classes[0] as any, createdBy: "learning", now,
      });
      if (w.written) summary.ceilings++;
    }

    // 4c. Newsletter spacing per segment (days between issues): issues come sooner when verified material waited for the
    //     spacing while results per issue held and unsubscribes, complaints and bounces per delivered message did not
    //     rise; they are spaced further apart when those rose or results per issue fell. The segment's latest issues
    //     (the recorded minimum sample of them) are compared with the same number before them.
    //     A segment record ("segment:<id>") does not name its account, and another account's segment with the same name
    //     is a different audience: the record moves only on the issues of the account it belongs to (the account named
    //     on its trial, else the audience's owner, else the only account sending to the segment). Issues of any other
    //     account leave it alone, and with several accounts and none named nothing is moved.
    //     Each issue serves one step (stepEvidence): after a change, only issues sent under the new spacing are its recent
    //     evidence, so the issues that prompted a change never prompt another, in either direction.
    const spacingVersions = await versionsOf(c, "newsletter.min_days_between_issues");
    const segments = new Map<string, Array<ActionResult & { createdAt: Date }>>();
    for (const r of timed) {
      if ((r.kind !== "newsletter" && r.kind !== "return_campaign") || !r.segment) continue;
      const k = JSON.stringify([r.accountId, r.segment]);
      segments.set(k, [...(segments.get(k) ?? []), r]);
    }
    const sendersTo = new Map<string, Set<string>>();
    for (const k of segments.keys()) {
      const [a, seg] = JSON.parse(k) as [string, string];
      sendersTo.set(seg, new Set([...(sendersTo.get(seg) ?? []), a]));
    }
    const segmentOwners = new Map<string, string>();
    for (const r of sendersTo.size ? await all(c, `select id, account_id from ov.audiences where id = any($1) and account_id is not null`, [[...sendersTo.keys()]]) : []) segmentOwners.set(r.id, r.account_id);
    for (const [k, issues] of segments) {
      const [acct, segment] = JSON.parse(k) as [string, string];
      // The whole list is the account's own record; a named segment's record is read first (spacingScopes).
      const scope = spacingScope(acct, segment);
      const cur = valueOrNull<number>(current, "newsletter.min_days_between_issues", spacingScopes(acct, segment), now, env);
      if (cur === null) continue;
      // The record the spacing in force was read from (the segment's own, else the account's): it governs the issues.
      const governing = spacingScopes(acct, segment).find((sc) => current.get("newsletter.min_days_between_issues", sc)) ?? scope;
      const named = scope.startsWith("account:") ? acct : (current.get<number>("newsletter.min_days_between_issues", scope)?.trial?.accountId ?? segmentOwners.get(segment) ?? null);
      const segmentSenders = sendersTo.get(segment)!;
      const owner = named ?? (segmentSenders.size === 1 ? acct : null);
      if (owner !== acct) {
        summary.heldBack.push(`newsletter.min_days_between_issues:${segment}: ${owner ? `the record is ${owner}'s; issues of ${acct} are not its evidence` : `${segmentSenders.size} accounts send to this segment and its record names none`}`);
        continue;
      }
      const { minSample, trialDays } = evaluation(current, acct, now, env);
      if (minSample === null || trialDays === null) continue;
      const { metric } = primaryMetric(issues, visitsAvailable);
      if (!metric) continue;
      const ev = stepEvidence({ key: "newsletter.min_days_between_issues", scope: governing, versions: spacingVersions, items: issues, match: (r) => r.accountId === acct && r.segment === segment, now, window: { items: minSample } });
      const { recent, prior } = ev;
      const per = (rs: ActionResult[]) => rs.map((r) => r.metrics[metric]).filter((v): v is number => typeof v === "number");
      const tired = (rs: ActionResult[]) => rs.map(fatigueOf).filter((v): v is number => v !== null);
      if (ev.freshOnly) {
        summary.heldBack.push(`newsletter.min_days_between_issues:${segment}: waits for ${minSample} issues sent under the current spacing (${recent.length} so far)`);
        continue;
      }
      const limited = await one(c, `select count(distinct date_trunc('day', updated_at))::int n from ov.opportunities where state in ('scored', 'expired') and qualifies and decision->>'pool' = $1 and updated_at > $2`, [poolKey("newsletter", acct, segment), ev.from]);
      // Spacing is the inverse of a rate: a step up in frequency is a step down in days, never below one day.
      const step = frequencyStep({ current: cur, providerMax: null, capacityLimitedDays: limited?.n ?? 0, perPostRecent: per(recent), perPostPrior: per(prior), fatigueRecent: tired(recent), fatiguePrior: tired(prior), minSample });
      const next = Math.max(1, cur - (step.next - cur));
      if (next === cur) continue;
      const rec = current.get<number>("newsletter.min_days_between_issues", scope);
      if (next < cur && rec?.status === "trial" && rec.trial && new Date(rec.trial.expiresAt) > now) {
        summary.heldBack.push(`newsletter.min_days_between_issues:${segment}: sooner issues wait for the running trial`);
        continue;
      }
      const why = step.why.replace("fatigue signals rose", "unsubscribes, complaints or bounces per delivered message rose").replace("results per post", "results per issue").replace("held back by the ceiling", "held back by the spacing");
      const w = await writeChoiceVersion(c, {
        key: "newsletter.min_days_between_issues", scope, value: next, unit: "days", status: "trial",
        basis: { providerRequirements: [], research: [], firstParty: [{ metric: `${metric}; unsubscribes, complaints and bounces per delivered message`, window: stepWindow(ev, cur), n: recent.length + prior.length, summary: why }] },
        method: "frequencyStep on the issue rate: sooner when material waited for the spacing and results held with no rise in unsubscribes, complaints or bounces; further apart when those rose or results per issue fell.",
        changeTrigger: "Unsubscribe, complaint or bounce rates per delivered message; results per issue; material held back by the spacing.", rationale: why, uncertainty: "medium: a few issues per window", applicability: `segment ${segment} on ${acct}`,
        // At least the recorded trial length, and long enough for twice the minimum sample of issues at the new spacing.
        trial: { startedAt: now.toISOString(), expiresAt: new Date(now.getTime() + Math.max(trialDays, 2 * minSample * next) * DAY).toISOString(), bound: `${next} days; spaced further at once on fatigue`, accountId: acct },
        evidenceClass: classes[0] as any, createdBy: "learning", now,
      });
      if (w.written) summary.ceilings++;
    }
    return { kind: "done" as const, result: summary };
  });
};
