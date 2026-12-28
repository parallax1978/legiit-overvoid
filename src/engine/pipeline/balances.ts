/**
 * Low-balance warning (plan section 4: "one low-balance warning is sent ahead of time from the measured burn rate").
 *
 * Where a configured provider documents a prepaid balance endpoint (AI Gateway credits through the model port, X
 * pay-per-use credits through its adapter), each cost collection reads it and records the reading. The burn rate is
 * measured from those readings themselves: the fall in balance since the last top-up (a rise between two readings),
 * divided by the hours between them. When the runway at that burn falls below the recorded lead time plus one
 * collection interval, one exception is opened for that provider; it resolves itself once a later reading shows enough
 * runway again (for example after a top-up). Nothing here buys credits, changes a plan or pauses work: an "out of
 * credits" answer is handled where it happens (the affected jobs defer) and everything else continues (OD-26).
 */
import type pg from "pg";
import type { Deps } from "../deps";
import type { CreditBalance } from "../../providers/types";
import { all, one } from "../../db/pool";
import { evidenceClassOfEnv } from "../../core/types";
import { numOrNull } from "../choices";
import type { ChoiceReader } from "../../core/operating-choices";
import { openException, resolveException } from "../exceptions";

export interface BalanceReading extends CreditBalance {
  provider: string;
}

/** Read every documented balance; a provider that cannot be read now is skipped and named. Runs outside a transaction. */
export async function readBalances(deps: Deps): Promise<{ readings: BalanceReading[]; unreadable: Array<{ provider: string; reason: string }> }> {
  const readings: BalanceReading[] = [];
  const unreadable: Array<{ provider: string; reason: string }> = [];
  const sources: Array<{ provider: string; read: () => Promise<CreditBalance | null> }> = [];
  if (deps.model?.credits) sources.push({ provider: "model", read: () => deps.model!.credits!() });
  for (const a of deps.providers.adapters.values()) if (a.balance) sources.push({ provider: a.id, read: () => a.balance!(deps.providerCtx) });
  for (const s of sources) {
    try {
      const b = await s.read();
      if (b) readings.push({ provider: s.provider, ...b });
    } catch (e) {
      unreadable.push({ provider: s.provider, reason: (e as Error).message.slice(0, 200) });
    }
  }
  return { readings, unreadable };
}

export interface Runway {
  balanceMinor: number;
  burnPerHourMinor: number | null;
  runwayHours: number | null;
  measuredOverHours: number;
}

/**
 * Burn and runway from readings in time order. Only the readings since the last top-up count, so a top-up never
 * looks like negative spend. Null burn when there is no measured fall yet (one reading, under an hour of span, or a
 * balance that did not fall).
 */
export function runwayOf(readings: Array<{ amountMinor: number; at: Date }>): Runway | null {
  if (!readings.length) return null;
  let start = 0;
  for (let i = 1; i < readings.length; i++) if (readings[i]!.amountMinor > readings[i - 1]!.amountMinor) start = i;
  const first = readings[start]!;
  const last = readings.at(-1)!;
  const hours = (last.at.getTime() - first.at.getTime()) / 3_600_000;
  const fall = first.amountMinor - last.amountMinor;
  if (hours < 1 || fall <= 0) return { balanceMinor: last.amountMinor, burnPerHourMinor: null, runwayHours: null, measuredOverHours: Math.max(0, hours) };
  const burn = fall / hours;
  return { balanceMinor: last.amountMinor, burnPerHourMinor: burn, runwayHours: Math.max(0, last.amountMinor) / burn, measuredOverHours: hours };
}

const LOOKBACK_DAYS = 30; // the readings a runway is measured from are those since the last top-up, within the cost report's own 30 days

const NAMES: Record<string, { name: string; fix: string }> = {
  model: { name: "AI Gateway credits (the model provider)", fix: "Add AI Gateway credits in the Vercel dashboard (AI Gateway, Credits), or turn on its auto top-up there." },
  x: { name: "X API pay-per-use credits", fix: "Add credits in the X Developer Console, or turn on auto-recharge there." },
};

const usd = (minor: number) => `$${(minor / 100).toFixed(2)}`;

/** Whether a low-credit notice for the model provider is open and its balance was last read an hour or more ago. */
export async function lowNoticeDue(c: pg.PoolClient, now: Date): Promise<boolean> {
  return !!(await one(
    c,
    `select 1 from ov.exceptions e where e.kind = 'low_balance' and e.scope = 'provider:model' and e.state = 'open'
        and not exists (select 1 from ov.provider_balances b where b.provider = 'model' and b.observed_at > $1)`,
    [new Date(now.getTime() - 3_600_000)],
  ));
}

/** Record the readings and open or resolve one exception per provider. Runs in the cost collection's transaction. */
export async function watchBalances(c: pg.PoolClient, deps: Deps, readings: BalanceReading[], choices: ChoiceReader, now: Date, env: "production" | "other"): Promise<Array<{ provider: string; runwayHours: number | null; warned: boolean }>> {
  const evidenceClass = evidenceClassOfEnv(deps.env.name);
  const out: Array<{ provider: string; runwayHours: number | null; warned: boolean }> = [];
  const cadence = numOrNull(choices, "schedule.cadence_seconds", ["schedule:cost_collect"], now, env);
  for (const r of readings) {
    await c.query(`insert into ov.provider_balances (provider, amount_minor, currency, detail, observed_at, evidence_class) values ($1, $2, $3, $4, $5, $6)`, [r.provider, r.amountMinor, r.currency, r.detail, now, evidenceClass]);
    const rows = await all(c, `select amount_minor, observed_at from ov.provider_balances where provider = $1 and currency = $2 and evidence_class = $3 and observed_at > $4 order by observed_at, id`, [r.provider, r.currency, evidenceClass, new Date(now.getTime() - LOOKBACK_DAYS * 86_400_000)]);
    const rw = runwayOf(rows.map((x) => ({ amountMinor: Number(x.amount_minor), at: new Date(x.observed_at) })))!;
    const lead = numOrNull(choices, "alerts.low_balance_runway_hours", [`provider:${r.provider}`], now, env);
    const scope = `provider:${r.provider}`;
    // Without a recorded lead time or a measured burn there is nothing to compare: no warning, and no guess.
    if (lead === null || rw.runwayHours === null) {
      if (rw.burnPerHourMinor === null && rw.balanceMinor > 0) await resolveException(c, "low_balance", scope, now);
      out.push({ provider: r.provider, runwayHours: rw.runwayHours, warned: false });
      continue;
    }
    const horizon = lead + (cadence ?? 0) / 3600;
    const n = NAMES[r.provider] ?? { name: `${r.provider} credits`, fix: `Add credits at ${r.provider}, or turn on its automatic top-up.` };
    if (rw.runwayHours <= horizon) {
      await openException(c, {
        kind: "low_balance", scope,
        summary: `${n.name}: ${usd(rw.balanceMinor)} left. At the burn measured over the last ${Math.round(rw.measuredOverHours)} hours (${usd(rw.burnPerHourMinor! * 24)} a day) that lasts about ${Math.floor(rw.runwayHours)} hours.`,
        tried: [`Read the balance from the provider (${r.detail}).`, "Measured the burn from the readings since the last top-up."],
        ifNoAnswer: "When the credits run out the provider refuses calls: only the work that uses it waits, and everything else continues. Overvoid never buys credits or changes a plan.",
        smallestFix: n.fix,
      });
      out.push({ provider: r.provider, runwayHours: rw.runwayHours, warned: true });
    } else {
      await resolveException(c, "low_balance", scope, now);
      out.push({ provider: r.provider, runwayHours: rw.runwayHours, warned: false });
    }
  }
  return out;
}

/** How long to wait for the provider to say its balance before going on without knowing it. */
const BALANCE_READ_MS = 10_000;

/** The model provider's prepaid credit now, in dollars. Null when it cannot be read in time: unknown is not empty. */
export async function creditBalanceUsd(deps: Deps): Promise<number | null> {
  const model = deps.model;
  if (!model?.credits) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), BALANCE_READ_MS);
    });
    const b = await Promise.race([model.credits(), late]);
    return b && b.currency.toUpperCase() === "USD" ? b.amountMinor / 100 : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

