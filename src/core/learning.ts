/**
 * Learning rules in code (plan section 10). Pure functions, so the rules are testable apart from the database.
 *
 * - Only verified real results are inputs; unknown values are excluded, never read as zero.
 * - A comparison needs the recorded minimum sample per arm and a difference larger than the noise seen in the
 *   account's own data (a 95% two-sided interval on the difference of shrunk means: a statistical convention,
 *   not a marketing preset).
 * - Means are shrunk toward the pooled mean in proportion to their uncertainty, so a small lucky arm does not win.
 * - Guardrail metrics (complaints, unsubscribes, hides, bot share) veto a winner that is worse on them.
 * - A validated change rolls out to a bounded share of new work and rolls back automatically when the work that
 *   applied it falls below the arm it replaced.
 * - Relevant people over volume (OD-03): a comparison is judged on the best-ranked declared metric that decides it
 *   (rankMetrics); raw reach and traffic decide only where nothing better does.
 * - Comparisons are like for like in time (withinWeeks), and an advantage must still hold in the latest week in which
 *   both arms ran (holdsRecently), so a season or a novelty burst is not learned as an arm's advantage.
 */

export interface ArmStats {
  arm: string;
  n: number;
  mean: number;
  sd: number;
  shrunk: number;
}

export type Comparison =
  | { kind: "insufficient"; reason: string; arms: ArmStats[] }
  | { kind: "no_difference"; arms: ArmStats[]; z: number }
  | { kind: "winner"; winner: ArmStats; loser: ArmStats; arms: ArmStats[]; z: number; liftShare: number };

const Z95 = 1.959964;

export function stats(xs: number[]): { n: number; mean: number; sd: number } {
  const n = xs.length;
  if (!n) return { n: 0, mean: 0, sd: 0 };
  const mean = xs.reduce((a, b) => a + b, 0) / n;
  const v = n > 1 ? xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1) : 0;
  return { n, mean, sd: Math.sqrt(v) };
}

/**
 * Which declared metrics a comparison may be judged on, best first (OD-03: relevant people over volume). Outcomes that
 * show relevant people acting (qualified visits, a buyer registration, a placement, a reply, a tool use, a citation)
 * rank first, then attention (engagement and the like), then raw reach and traffic (views, impressions, clicks,
 * unfiltered visits). Guardrails, cost and verification checks are never maximised: guardrails veto a winner instead.
 * Within a class the work order's declared order holds.
 */
const OUTCOMES = new Set(["qualified_visits", "qualified_visits_returning", "qualified_visits_new", "registrations", "placement_found", "reply", "tool_uses", "ai_citations"]);
const REACH = new Set(["views", "impressions", "reach", "clicks", "unique_clicks", "visits", "opens", "sessions"]);
export const NOT_A_RESULT = new Set(["complaints", "unsubscribes", "hides", "negative_feedback", "unfollows", "bounces", "bot_share", "spend_minor", "delivered", "post_still_up", "disclosure_found"]);

export function rankMetrics(declared: ReadonlyArray<string>): string[] {
  const cls = (m: string) => (OUTCOMES.has(m) ? 0 : REACH.has(m) ? 2 : 1);
  return declared
    .map((m, i) => ({ m, i }))
    .filter((x) => !NOT_A_RESULT.has(x.m))
    .sort((a, b) => cls(a.m) - cls(b.m) || a.i - b.i)
    .map((x) => x.m);
}

export interface Observation {
  arm: string;
  value: number;
  at: Date;
  /** The result it came from, so a lesson can record the results it was learned from. */
  id?: string;
}

/** Monday 00:00 UTC of the calendar week holding `at`. */
export function weekOf(at: Date): string {
  const d = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

/**
 * Like for like in time (seasonality). Each value is taken relative to its calendar week (the mean of the arm means that
 * week) and put back on the metric's scale with the overall mean; a week in which only one arm ran compares nothing and
 * is left out. A season, a holiday or a burst that lifted every item in some weeks then cannot favour whichever arm
 * happened to run more in those weeks, as after a rollout shifts the mix. The calendar week is the shortest period that
 * holds each weekday once, so the weekday mix within it stays comparable.
 */
export function withinWeeks(obs: ReadonlyArray<Observation>): Observation[] {
  const weeks = new Map<string, Observation[]>();
  for (const o of obs) if (Number.isFinite(o.value)) weeks.set(weekOf(o.at), [...(weeks.get(weekOf(o.at)) ?? []), o]);
  const mixed = [...weeks.values()].filter((w) => new Set(w.map((o) => o.arm)).size >= 2);
  if (!mixed.length) return [];
  const center = (w: Observation[]) => {
    const by = new Map<string, number[]>();
    for (const o of w) by.set(o.arm, [...(by.get(o.arm) ?? []), o.value]);
    const means = [...by.values()].map((xs) => xs.reduce((a, b) => a + b, 0) / xs.length);
    return means.reduce((a, b) => a + b, 0) / means.length;
  };
  const all = mixed.flat();
  const grand = all.reduce((a, o) => a + o.value, 0) / all.length;
  return mixed.flatMap((w) => {
    const m = center(w);
    return w.map((o) => ({ ...o, value: o.value - m + grand }));
  });
}

/**
 * Novelty (or a season now past): a winner's advantage must still be there in the latest calendar week in which both
 * arms ran, compared within that week. An advantage seen only in earlier weeks is not learned yet. With a single such
 * week, its later half (split at the median time) is the recent part. Taking whole weeks keeps the check like for
 * like: a split that cut through a week would mix the end of one week with the next, and a reversal in the latest week
 * could be hidden by the week before it.
 */
export function holdsRecently(obs: ReadonlyArray<Observation>, winner: string, loser: string, sign: 1 | -1 = 1): { holds: boolean; detail: string } {
  const weeks = new Map<string, Observation[]>();
  for (const o of obs) if ((o.arm === winner || o.arm === loser) && Number.isFinite(o.value)) weeks.set(weekOf(o.at), [...(weeks.get(weekOf(o.at)) ?? []), o]);
  const both = [...weeks.entries()].filter(([, w]) => w.some((o) => o.arm === winner) && w.some((o) => o.arm === loser)).sort((a, b) => a[0].localeCompare(b[0]));
  if (!both.length) return { holds: true, detail: "no week in which both arms ran" };
  const [week, last] = both[both.length - 1]!;
  const ordered = [...last].sort((a, b) => a.at.getTime() - b.at.getTime());
  const single = both.length === 1;
  const recent = single ? ordered.slice(Math.floor(ordered.length / 2)) : ordered;
  const label = single ? `later half of the week of ${week}` : `week of ${week}`;
  const w = recent.filter((o) => o.arm === winner).map((o) => o.value);
  const l = recent.filter((o) => o.arm === loser).map((o) => o.value);
  if (!w.length || !l.length) return { holds: true, detail: `${label} holds one arm only` };
  const mw = stats(w).mean;
  const ml = stats(l).mean;
  return { holds: sign * (mw - ml) > 0, detail: `${label}: ${mw.toFixed(2)} vs ${ml.toFixed(2)}` };
}

/**
 * Compare two or more arms on one metric. `sign` is the feedback direction (1 in production; the simulation's
 * inverted-feedback variant passes -1 to prove the judge notices learning that runs backwards).
 */
export function compareArms(values: Record<string, number[]>, minSample: number, sign: 1 | -1 = 1): Comparison {
  const clean = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v.filter((x) => Number.isFinite(x))]));
  const raw = Object.entries(clean).map(([arm, xs]) => ({ arm, xs, ...stats(xs) }));
  const pooled = stats(raw.flatMap((r) => r.xs));
  // Empirical-Bayes shrinkage toward the pooled mean: k = within-arm variance / between-arm variance.
  const within = raw.length ? raw.reduce((a, r) => a + r.sd ** 2, 0) / raw.length : 0;
  const between = raw.length > 1 ? raw.reduce((a, r) => a + (r.mean - pooled.mean) ** 2, 0) / (raw.length - 1) : 0;
  const k = between > 0 ? Math.min(within / between, 1000) : within > 0 ? 1000 : 0;
  const arms: ArmStats[] = raw.map((r) => ({ arm: r.arm, n: r.n, mean: r.mean, sd: r.sd, shrunk: r.n + k > 0 ? (r.n * r.mean + k * pooled.mean) / (r.n + k) : r.mean }));
  if (arms.length < 2) return { kind: "insufficient", reason: "fewer than two arms with results", arms };
  const small = arms.filter((a) => a.n < minSample);
  if (small.length) return { kind: "insufficient", reason: `below the minimum sample (${minSample}) for ${small.map((a) => `${a.arm}=${a.n}`).join(", ")}`, arms };
  const ordered = [...arms].sort((a, b) => sign * (b.shrunk - a.shrunk));
  const [best, second] = [ordered[0]!, ordered[1]!];
  const se = Math.sqrt(best.sd ** 2 / best.n + second.sd ** 2 / second.n);
  const diff = sign * (best.shrunk - second.shrunk);
  const z = se > 0 ? diff / se : diff > 0 ? Infinity : 0;
  if (z < Z95) return { kind: "no_difference", arms, z };
  const liftShare = second.shrunk !== 0 ? (best.shrunk - second.shrunk) / Math.abs(second.shrunk) : 1;
  return { kind: "winner", winner: best, loser: second, arms, z, liftShare };
}

/** A guardrail vetoes a winner that is significantly worse on it (higher complaint or fatigue rate). */
export function guardrailVeto(guard: Record<string, number[]>, winner: string, loser: string): { veto: boolean; detail: string } {
  const w = stats((guard[winner] ?? []).filter(Number.isFinite));
  const l = stats((guard[loser] ?? []).filter(Number.isFinite));
  if (!w.n || !l.n) return { veto: false, detail: "no guardrail data" };
  const se = Math.sqrt(w.sd ** 2 / w.n + l.sd ** 2 / l.n);
  const worse = w.mean - l.mean;
  const veto = se > 0 ? worse / se >= Z95 : worse > 0;
  return { veto, detail: `guardrail winner ${w.mean.toFixed(4)} vs ${l.mean.toFixed(4)}` };
}

/** An arm's figures as a comparison recorded them. */
export interface ArmFigures {
  mean: number;
  sd: number;
  n: number;
}

/**
 * Whether later results contradict the effect a lesson rests on (correction 2, D-050). A lesson says one arm (or side)
 * does better than another by the difference its comparison measured. A later comparison at the recorded minimum
 * sample that finds no significant difference is not, by itself, evidence against that: it is consistent with the
 * lesson unless the difference now measured is significantly smaller than the one the lesson was learned from (the
 * two estimates compared with their standard errors, at the same 95% level the comparisons use).
 * - insufficient: either arm now is below the recorded sample;
 * - inconclusive: the later difference is consistent with the original one, so the lesson stands;
 * - contradicted: the later difference is significantly below the original one: the advantage is not there now.
 */
export function effectContradicted(
  original: { preferred: ArmFigures; setAside: ArmFigures },
  now: { preferred: ArmFigures; setAside: ArmFigures },
  minSample: number,
  sign: 1 | -1 = 1,
): { kind: "insufficient" | "inconclusive" | "contradicted"; z: number; detail: string } {
  if (now.preferred.n < minSample || now.setAside.n < minSample)
    return { kind: "insufficient", z: 0, detail: `later results below the minimum sample (${minSample}): ${now.preferred.n}/${now.setAside.n}` };
  const diff = (a: { preferred: ArmFigures; setAside: ArmFigures }) => sign * (a.preferred.mean - a.setAside.mean);
  const se = (a: { preferred: ArmFigures; setAside: ArmFigures }) => Math.sqrt(a.preferred.sd ** 2 / Math.max(1, a.preferred.n) + a.setAside.sd ** 2 / Math.max(1, a.setAside.n));
  const was = diff(original);
  const is = diff(now);
  const s = Math.sqrt(se(original) ** 2 + se(now) ** 2);
  const z = s > 0 ? (was - is) / s : was > is ? Infinity : 0;
  const detail = `difference ${is.toFixed(3)} now (n=${now.preferred.n}/${now.setAside.n}) against ${was.toFixed(3)} when learned (n=${original.preferred.n}/${original.setAside.n}), z=${Number.isFinite(z) ? z.toFixed(2) : "inf"}`;
  return z >= Z95 ? { kind: "contradicted", z, detail } : { kind: "inconclusive", z, detail };
}

/**
 * Automatic rollback check for a rolled-out lesson. `applied` are results of work that applied the preferred arm
 * after the lesson; `baselineLoser` is the replaced arm's mean at the time of the lesson. Roll back when applied
 * work is significantly below the replaced arm (the change now underperforms what it replaced).
 */
export function shouldRollBack(applied: number[], baselineLoser: { mean: number; sd: number; n: number }, minSample: number, sign: 1 | -1 = 1): { rollBack: boolean; promote: boolean; detail: string } {
  const a = stats(applied.filter(Number.isFinite));
  if (a.n < minSample) return { rollBack: false, promote: false, detail: `applied n=${a.n} below ${minSample}` };
  const se = Math.sqrt(a.sd ** 2 / a.n + baselineLoser.sd ** 2 / Math.max(1, baselineLoser.n));
  const z = se > 0 ? (sign * (a.mean - baselineLoser.mean)) / se : sign * (a.mean - baselineLoser.mean) > 0 ? Infinity : -Infinity;
  if (z <= -Z95) return { rollBack: true, promote: false, detail: `applied mean ${a.mean.toFixed(3)} below replaced arm ${baselineLoser.mean.toFixed(3)} (z=${z.toFixed(2)})` };
  return { rollBack: false, promote: z >= 0, detail: `applied mean ${a.mean.toFixed(3)} vs replaced arm ${baselineLoser.mean.toFixed(3)} (z=${z.toFixed(2)})` };
}

/**
 * Measurement period from the account's own accrual curves: the smallest observed age at which the median action
 * had reached `share` of the value it shows at the oldest age observed. Returns null without enough curves.
 */
export function accrualAgeHours(series: ReadonlyArray<{ actionId: string; ageHours: number; value: number | null }>, minActions: number, share = 0.9): number | null {
  const by = new Map<string, Array<{ age: number; v: number }>>();
  for (const s of series) if (s.value !== null && Number.isFinite(s.value)) by.set(s.actionId, [...(by.get(s.actionId) ?? []), { age: s.ageHours, v: s.value }]);
  const curves = [...by.values()].filter((pts) => pts.length >= 2).map((pts) => pts.sort((a, b) => a.age - b.age));
  if (curves.length < minActions) return null;
  const ages = [...new Set(curves.flatMap((c) => c.map((p) => p.age)))].sort((a, b) => a - b);
  for (const age of ages) {
    const ratios = curves.map((c) => {
      const final = c[c.length - 1]!.v;
      const at = c.toReversed().find((p) => p.age <= age)?.v ?? 0;
      return final > 0 ? at / final : 1;
    });
    ratios.sort((a, b) => a - b);
    const median = ratios[Math.floor(ratios.length / 2)]!;
    if (median >= share) return age;
  }
  return ages[ages.length - 1] ?? null;
}

/**
 * Frequency rule: raise the rate one step when qualifying work was held back by it and results per item held up at
 * the current rate with no fatigue signal; lower it one step on a fatigue or deliverability signal (hides, unfollows,
 * unsubscribes, complaints, bounces) or when results per item fell. Otherwise keep it. A signal needs the recorded
 * minimum sample in both windows compared (`minSample`, default 1), so one unlucky item moves nothing.
 */
export function frequencyStep(i: { current: number; providerMax: number | null; capacityLimitedDays: number; perPostRecent: number[]; perPostPrior: number[]; fatigueRecent: number[]; fatiguePrior: number[]; minSample?: number }): { next: number; why: string } {
  const r = stats(i.perPostRecent);
  const p = stats(i.perPostPrior);
  const fr = stats(i.fatigueRecent);
  const fp = stats(i.fatiguePrior);
  const min = Math.max(1, i.minSample ?? 1);
  const step = Math.max(1, Math.round(i.current * 0.25));
  const fatigueUp = fr.n >= min && fp.n >= min ? (fr.mean - fp.mean) / (Math.sqrt(fr.sd ** 2 / fr.n + fp.sd ** 2 / fp.n) || 1e-9) >= Z95 : false;
  const perPostDown = r.n >= min && p.n >= min ? (p.mean - r.mean) / (Math.sqrt(r.sd ** 2 / r.n + p.sd ** 2 / p.n) || 1e-9) >= Z95 : false;
  if (fatigueUp) return { next: Math.max(1, i.current - step), why: "fatigue signals rose at the current rate" };
  if (perPostDown) return { next: Math.max(1, i.current - step), why: "results per post fell at the current rate" };
  if (i.capacityLimitedDays > 0 && r.n >= min && (!p.n || r.mean >= p.mean - (p.sd / Math.sqrt(p.n || 1)) * Z95)) {
    const cap = i.providerMax ?? Number.POSITIVE_INFINITY;
    const next = Math.min(cap, i.current + step);
    return next > i.current ? { next, why: "qualifying work was held back by the ceiling and results per post held up" } : { next: i.current, why: "at the provider's limit" };
  }
  return { next: i.current, why: "no change: no capacity shortfall or signal" };
}

/**
 * The three checks a trial conclusion keeps apart (brief: confirmed delivery, a verified change based on real results,
 * and a measured improvement are reported separately):
 * - `delivered`: verified deliveries that used the setting under test (actual delivery);
 * - `compared`: whether results under the setting and before it each met the recorded minimum sample, so a comparison
 *   was made at all (learning);
 * - `improvement`: what that comparison showed on results per item: significantly higher (`improved`), at or above the
 *   earlier level (`held`), below it but not significantly (`lower`), significantly below (`fell`), or `not_compared`;
 * - `fatigue`: fatigue and deliverability signals, compared the same way, or not reported for this work at all.
 */
export interface TrialChecks {
  delivered: number;
  compared: boolean;
  improvement: "improved" | "held" | "lower" | "fell" | "not_compared";
  fatigue: "rose" | "held" | "not_reported" | "insufficient";
}

/**
 * Trial conclusion (OD-20, OD-22): a bounded trial is decided before it lapses, so its end never leaves a value
 * missing and work never stops because a trial ran out. Inputs are only the verified results that used the setting
 * under test (`perItemTrial`) and the same work before it (`perItemBefore`); values that were not reported are left
 * out, never read as zero.
 * - No verified delivery under the setting: nothing to scale on, so it is extended unchanged (still a labelled trial).
 * - Results per item fell, or fatigue signals rose, significantly and on the recorded minimum sample on both sides:
 *   back to the value in force before it, where there was one; otherwise extended unchanged (the first trial value
 *   is already the smallest).
 * - Fewer than the recorded minimum sample (`minSample`, at least one) on either side of the comparison, on results
 *   or on fatigue signals where any are reported: no meaningful comparison, so it is extended unchanged. A decline that
 *   could not have been detected is not evidence that the value held.
 * - Results per item under the setting below the earlier level, even not significantly: not shown to hold, extended.
 * - Otherwise (the sample met, results at or above the earlier level, no rise in fatigue) the value is kept and
 *   recorded as verified on that comparison. This is the standard a rolled-out lesson is promoted on (shouldRollBack).
 *   A measured improvement is reported only where the rise is significant.
 */
export function concludeTrial(i: { trialOutcomes: number; perItemTrial: number[]; perItemBefore: number[]; fatigueTrial: number[]; fatigueBefore: number[]; hasPrevious: boolean; minSample?: number }): { action: "keep" | "revert" | "extend"; why: string; checks: TrialChecks } {
  const min = Math.max(1, i.minSample ?? 1);
  const t = stats(i.perItemTrial.filter(Number.isFinite));
  const b = stats(i.perItemBefore.filter(Number.isFinite));
  const ft = stats(i.fatigueTrial.filter(Number.isFinite));
  const fb = stats(i.fatigueBefore.filter(Number.isFinite));
  const compared = t.n >= min && b.n >= min;
  const fatigueCompared = ft.n >= min && fb.n >= min;
  const z = compared ? (t.mean - b.mean) / (Math.sqrt(t.sd ** 2 / t.n + b.sd ** 2 / b.n) || 1e-9) : 0;
  const zf = fatigueCompared ? (ft.mean - fb.mean) / (Math.sqrt(ft.sd ** 2 / ft.n + fb.sd ** 2 / fb.n) || 1e-9) : 0;
  const improvement: TrialChecks["improvement"] = !compared ? "not_compared" : z <= -Z95 ? "fell" : z < 0 ? "lower" : z >= Z95 ? "improved" : "held";
  const fatigue: TrialChecks["fatigue"] = ft.n + fb.n === 0 ? "not_reported" : !fatigueCompared ? "insufficient" : zf >= Z95 ? "rose" : "held";
  const checks: TrialChecks = { delivered: i.trialOutcomes, compared, improvement, fatigue };
  const sample = `${t.n} reading(s) under the setting and ${b.n} before it, against a minimum sample of ${min} on each side`;
  if (i.trialOutcomes === 0) return { action: "extend", why: "no verified delivery used the setting during the trial: extended unchanged, not scaled", checks };
  if (improvement === "fell" || fatigue === "rose") {
    const why = fatigue === "rose" ? `fatigue signals rose during the trial (${ft.mean.toFixed(3)} vs ${fb.mean.toFixed(3)} per item)` : `results per item fell during the trial (${t.mean.toFixed(2)} vs ${b.mean.toFixed(2)}; ${sample})`;
    return i.hasPrevious ? { action: "revert", why: `${why}: back to the value in force before it`, checks } : { action: "extend", why: `${why}, with no earlier value to return to: extended unchanged`, checks };
  }
  if (!compared) return { action: "extend", why: `insufficient evidence: ${sample}. No comparison was possible, so no decline could be detected; extended unchanged as a limited, labelled trial`, checks };
  if (fatigue === "insufficient") return { action: "extend", why: `insufficient evidence on fatigue signals: ${ft.n} reading(s) under the setting and ${fb.n} before it, against a minimum sample of ${min} on each side; extended unchanged as a limited, labelled trial`, checks };
  if (improvement === "lower") return { action: "extend", why: `results per item under the setting were below the earlier level, though not significantly (${t.mean.toFixed(2)} vs ${b.mean.toFixed(2)}; ${sample}): not shown to hold, extended unchanged as a limited, labelled trial`, checks };
  const result = improvement === "improved" ? `a measured improvement in results per item (${t.mean.toFixed(2)} vs ${b.mean.toFixed(2)}, z=${z.toFixed(2)})` : `results per item held (${t.mean.toFixed(2)} vs ${b.mean.toFixed(2)}, z=${z.toFixed(2)}; no significant difference)`;
  const tired = fatigue === "held" ? "no rise in fatigue signals" : "no fatigue signals reported for this work";
  return { action: "keep", why: `verified on a comparison of ${sample}: ${result}, ${tired}`, checks };
}
