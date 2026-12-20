/**
 * Bounded country trials (family 21; OD-04, OD-20, OD-22, OD-23).
 *
 * A country's demand may be corroborated (two or more independent sources) while Legiit has no verified result
 * there yet. That is sparse evidence, so the first work for the country is one limited trial:
 * - it is labelled as an assumption on the experiment and on every work order in it;
 * - it is limited to the sample its own decision needs (the recorded `learning.min_sample`), and no more work for
 *   that country is planned while the decision is pending;
 * - learning decides it from verified outcomes only, against the same accounts' other verified work: held up, so
 *   the country scales (later work is planned like any other); fell, so it stops and a new trial may start once the
 *   decision expires; no verified outcome yet, so it is extended unchanged and still not scaled.
 * Selection may open a trial; only learning decides one. Simulated results never decide a production trial.
 */
import type pg from "pg";
import { all, one } from "../../db/pool";
import { numOrNull } from "../choices";
import type { ChoiceReader } from "../../core/operating-choices";
import { concludeTrial } from "../../core/learning";
import type { OpportunityRow, WorkOrderDraft } from "../../families/types";

const DAY = 86_400_000;
const COUNTRY_FAMILY = "21-international-experiments";

export interface CountryTrialLabel {
  id: string;
  country: string;
  /** The labelled assumption the trial tests (null once a decision scaled the country on verified outcomes). */
  assumption: string | null;
  bound: number | null;
  scaled: boolean;
}

export type CountryGate =
  | { kind: "none" }
  | { kind: "go"; drafts: WorkOrderDraft[]; label: CountryTrialLabel }
  | { kind: "hold"; reason: string; pool: string | null };

export function countryOf(o: Pick<OpportunityRow, "family" | "meta">): string | null {
  return o.family === COUNTRY_FAMILY && o.meta?.country ? String(o.meta.country) : null;
}

/** Selection's check for country work: opens the trial, keeps it inside its bound, or lets a scaled country run. */
export async function countryTrialGate(c: pg.PoolClient, o: OpportunityRow, drafts: WorkOrderDraft[], choices: ChoiceReader, now: Date, env: "production" | "other"): Promise<CountryGate> {
  const country = countryOf(o);
  if (!country) return { kind: "none" };
  const subject = `country:${country}`;
  const last = await one(c, `select * from ov.experiments where subject = $1 order by started_at desc limit 1`, [subject]);
  if (last?.state === "decided" && last.result?.scale === true) {
    return { kind: "go", drafts, label: { id: last.id, country, assumption: null, bound: null, scaled: true } };
  }
  if (last?.state === "decided" && last.result?.scale === false && last.result?.reopenAt && new Date(last.result.reopenAt) > now) {
    return { kind: "hold", reason: `the trial for ${country} concluded on ${iso(last.decision_at)} without scaling (${last.result.why}); a new trial may start after ${iso(last.result.reopenAt)}`, pool: `trial:${last.id}` };
  }
  let exp = last?.state === "running" ? last : null;
  if (!exp) {
    const bound = numOrNull(choices, "learning.min_sample", [`family:${o.family}`, "global"], now, env);
    // Without a recorded sample size the trial has no bound, so it does not start (OD-20: no value without a basis).
    if (bound === null) return { kind: "hold", reason: "not ready: no recorded minimum sample, so a trial for this country cannot be bounded", pool: null };
    const locale = o.locale ?? null;
    const metric = drafts[0]?.measurement.metrics[0] ?? "engagements";
    const assumption = `Labelled assumption: buyers in ${country} respond to localized${locale ? ` (${locale})` : ""} link-free posts. Legiit has no verified results there yet, so this trial is limited to ${bound} item(s), the sample its decision needs, and the country scales only on verified outcomes.`;
    exp = await one(
      c,
      `insert into ov.experiments (hypothesis, arms, metric, min_sample, state, started_at, decision_at, result, subject)
       values ($1, $2, $3, $4, 'running', $5, $6, $7, $8) on conflict (subject) where state = 'running' do nothing returning *`,
      [
        `Buyers in ${country} respond to localized link-free awareness`,
        JSON.stringify([{ arm: "trial", country, locale, products: o.products, assumption }]),
        metric, bound, now, o.deadline ?? null,
        { status: "labelled_assumption", assumption, bound, opportunityId: o.id, window: o.deadline ? "the evidence window of the country signal" : "until the sample is reached" },
        subject,
      ],
    );
    exp ??= await one(c, `select * from ov.experiments where subject = $1 and state = 'running'`, [subject]);
  }
  const used = (await one(c, `select count(*)::int n from ov.work_orders where meta->'experiment'->>'id' = $1 and state not in ('retired', 'blocked')`, [exp!.id]))!.n as number;
  const left = Number(exp!.min_sample) - used;
  if (left <= 0) return { kind: "hold", reason: `trial bound reached for ${country}: ${used} of ${exp!.min_sample} item(s) planned; more waits for the decision on verified results`, pool: `trial:${exp!.id}` };
  return { kind: "go", drafts: drafts.slice(0, left), label: { id: exp!.id, country, assumption: exp!.result?.assumption ?? null, bound: Number(exp!.min_sample), scaled: false } };
}

export interface TrialResult {
  actionId: string;
  accountId: string;
  channel: string;
  metrics: Record<string, number | null>;
  verifiedAt: Date;
}

/**
 * Learning's decision on running country trials, from matured verified results only (the caller passes results of
 * the learnable evidence classes). Returns what it decided, for the learning summary.
 */
export async function decideCountryTrials(c: pg.PoolClient, results: TrialResult[], now: Date, horizonDays: number, fatigue: (r: TrialResult) => number | null): Promise<Array<{ subject: string; action: "scale" | "stop" | "extend" | "wait"; why: string }>> {
  const out: Array<{ subject: string; action: "scale" | "stop" | "extend" | "wait"; why: string }> = [];
  const running = await all(c, `select * from ov.experiments where state = 'running' and subject like 'country:%' order by started_at`);
  for (const e of running) {
    const ids = new Set((await all(c, `select a.id from ov.actions a join ov.work_orders w on w.id = a.work_order_id where w.meta->'experiment'->>'id' = $1`, [e.id])).map((r) => String(r.id)));
    const metric = String(e.metric);
    const trial = results.filter((r) => ids.has(r.actionId) && typeof r.metrics[metric] === "number");
    // The comparison is the same accounts' other verified work on the same metric; with none there, the same channels'.
    const accounts = new Set(trial.map((r) => r.accountId));
    const channels = new Set(trial.map((r) => r.channel));
    const others = results.filter((r) => !ids.has(r.actionId) && typeof r.metrics[metric] === "number");
    const sameAccount = others.filter((r) => accounts.has(r.accountId));
    const before = sameAccount.length ? sameAccount : others.filter((r) => channels.has(r.channel));
    const due = e.decision_at ? new Date(e.decision_at) <= now : false;
    const n = Number(e.min_sample);
    if (trial.length < n) {
      if (!due) {
        out.push({ subject: e.subject, action: "wait", why: `${trial.length} of ${n} verified outcome(s)` });
        continue;
      }
      // The window closed with too few verified outcomes: extended unchanged (still bounded, still not scaled).
      const span = Math.max(DAY, new Date(e.decision_at).getTime() - new Date(e.started_at).getTime());
      const why = trial.length ? `only ${trial.length} of ${n} verified outcome(s) by the decision date: extended unchanged, not scaled` : "no verified outcome by the decision date: extended unchanged, not scaled";
      await c.query(`update ov.experiments set decision_at = $2, result = result || $3 where id = $1`, [e.id, new Date(now.getTime() + span), { extended: [...(e.result?.extended ?? []), { at: now.toISOString(), why }] }]);
      out.push({ subject: e.subject, action: "extend", why });
      continue;
    }
    // Decided on the experiment's own recorded sample, on both sides of the comparison: a trial with no comparable
    // earlier work, or too little of it, is not scaled because no decline could be seen (OD-22). Fatigue signals that
    // were not reported are unknown, never zero.
    const tired = (rs: TrialResult[]) => rs.map(fatigue).filter((v): v is number => v !== null);
    const verdict = concludeTrial({
      trialOutcomes: trial.length,
      perItemTrial: trial.map((r) => r.metrics[metric] as number),
      perItemBefore: before.map((r) => r.metrics[metric] as number),
      fatigueTrial: tired(trial),
      fatigueBefore: tired(before),
      hasPrevious: true,
      minSample: n,
    });
    if (verdict.action === "extend") {
      // No meaningful comparison yet: still bounded, still labelled, extended by the trial's own length.
      const span = Math.max(DAY, new Date(e.decision_at ?? now).getTime() - new Date(e.started_at).getTime());
      const why = `${verdict.why} (${before.length} comparable earlier item(s))`;
      await c.query(`update ov.experiments set decision_at = $2, result = result || $3 where id = $1`, [e.id, new Date(now.getTime() + span), { extended: [...(e.result?.extended ?? []), { at: now.toISOString(), why }], checks: verdict.checks }]);
      out.push({ subject: e.subject, action: "extend", why });
      continue;
    }
    const scale = verdict.action === "keep";
    const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
    const result = {
      scale, why: verdict.why, metric, n: trial.length, baselineN: before.length, minSample: n,
      // Delivery, comparison, measured improvement and fatigue, kept apart: "improved" only on a significant rise.
      improvement: verdict.checks.improvement, checks: verdict.checks,
      trialMean: mean(trial.map((r) => r.metrics[metric] as number)), baselineMean: mean(before.map((r) => r.metrics[metric] as number)),
      decidedOn: "verified outcomes", reopenAt: scale ? null : new Date(now.getTime() + horizonDays * DAY).toISOString(),
    };
    await c.query(`update ov.experiments set state = 'decided', decision_at = $2, result = result || $3 where id = $1`, [e.id, now, result]);
    out.push({ subject: e.subject, action: scale ? "scale" : "stop", why: verdict.why });
  }
  return out;
}

function iso(d: unknown): string {
  return d ? new Date(d as string).toISOString().slice(0, 10) : "an unknown date";
}
