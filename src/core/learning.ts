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

function stats(xs: number[]): { n: number; mean: number; sd: number } {
  const n = xs.length;
  if (!n) return { n: 0, mean: 0, sd: 0 };
  const mean = xs.reduce((a, b) => a + b, 0) / n;
  const v = n > 1 ? xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1) : 0;
  return { n, mean, sd: Math.sqrt(v) };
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
 * Frequency rule: raise the posting ceiling one step when qualifying work was held back by the ceiling and
 * results per post held up at the current rate with no fatigue signal; lower it one step on a fatigue or
 * deliverability signal or when results per post fell. Otherwise keep it.
 */
export function frequencyStep(i: { current: number; providerMax: number | null; capacityLimitedDays: number; perPostRecent: number[]; perPostPrior: number[]; fatigueRecent: number[]; fatiguePrior: number[] }): { next: number; why: string } {
  const r = stats(i.perPostRecent);
  const p = stats(i.perPostPrior);
  const fr = stats(i.fatigueRecent);
  const fp = stats(i.fatiguePrior);
  const step = Math.max(1, Math.round(i.current * 0.25));
  const fatigueUp = fr.n && fp.n ? (fr.mean - fp.mean) / (Math.sqrt(fr.sd ** 2 / fr.n + fp.sd ** 2 / fp.n) || 1e-9) >= Z95 : false;
  const perPostDown = r.n && p.n ? (p.mean - r.mean) / (Math.sqrt(r.sd ** 2 / r.n + p.sd ** 2 / p.n) || 1e-9) >= Z95 : false;
  if (fatigueUp) return { next: Math.max(1, i.current - step), why: "fatigue signals rose at the current rate" };
  if (perPostDown) return { next: Math.max(1, i.current - step), why: "results per post fell at the current rate" };
  if (i.capacityLimitedDays > 0 && r.n > 0 && (!p.n || r.mean >= p.mean - (p.sd / Math.sqrt(p.n || 1)) * Z95)) {
    const cap = i.providerMax ?? Number.POSITIVE_INFINITY;
    const next = Math.min(cap, i.current + step);
    return next > i.current ? { next, why: "qualifying work was held back by the ceiling and results per post held up" } : { next: i.current, why: "at the provider's limit" };
  }
  return { next: i.current, why: "no change: no capacity shortfall or signal" };
}

/**
 * Trial conclusion (OD-20, OD-22): a bounded trial is decided before it lapses, so its end never leaves a value
 * missing and work never stops because a trial ran out.
 * - No verified outcome during the trial: nothing to scale on, so it is extended unchanged (still a labelled trial).
 * - Results per item fell, or fatigue signals rose, against the period before the trial: back to the value in force
 *   before it, where there was one; otherwise extended unchanged (the first trial value is already the smallest).
 * - Otherwise the value is kept and recorded as verified on the trial's own outcomes.
 */
export function concludeTrial(i: { trialOutcomes: number; perItemTrial: number[]; perItemBefore: number[]; fatigueTrial: number[]; fatigueBefore: number[]; hasPrevious: boolean }): { action: "keep" | "revert" | "extend"; why: string } {
  if (i.trialOutcomes === 0) return { action: "extend", why: "no verified outcome during the trial: extended unchanged, not scaled" };
  const t = stats(i.perItemTrial);
  const b = stats(i.perItemBefore);
  const ft = stats(i.fatigueTrial);
  const fb = stats(i.fatigueBefore);
  const fell = t.n && b.n ? (b.mean - t.mean) / (Math.sqrt(t.sd ** 2 / t.n + b.sd ** 2 / b.n) || 1e-9) >= Z95 : false;
  const tired = ft.n && fb.n ? (ft.mean - fb.mean) / (Math.sqrt(ft.sd ** 2 / ft.n + fb.sd ** 2 / fb.n) || 1e-9) >= Z95 : false;
  if (fell || tired) {
    const why = tired ? "fatigue signals rose during the trial" : "results per item fell during the trial";
    return i.hasPrevious ? { action: "revert", why: `${why}: back to the value in force before it` } : { action: "extend", why: `${why}, with no earlier value to return to: extended unchanged` };
  }
  return { action: "keep", why: `held on ${i.trialOutcomes} verified outcome(s) during the trial with no fall in results per item and no rise in fatigue signals` };
}
