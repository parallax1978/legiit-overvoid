/**
 * Send timing from recorded operating choices: the audience's active periods, quiet hours and the minimum gap
 * between posts on one account. Timestamps are UTC; local time comes from the audience's measured location mix,
 * recorded in the choice. With no record the send is due at once and the policy engine refuses it until a choice
 * exists (the action lists the choices it needs).
 */
import type pg from "pg";
import { one } from "../../db/pool";
import type { ChoiceReader } from "../../core/operating-choices";

const HOUR = 3600_000;

function rawChoice(choices: ChoiceReader, key: string, scopes: string[], now: Date): unknown {
  for (const s of scopes) {
    const r = choices.get(key as any, s);
    if (r && (!r.trial || new Date(r.trial.expiresAt) > now)) return r.value;
  }
  return undefined;
}

function inWindows(h: number, windows: Array<[number, number]>): boolean {
  return windows.some(([a, b]) => (a <= b ? h >= a && h < b : h >= a || h < b));
}

export async function nextSendTime(c: pg.PoolClient, i: { accountId: string | null; channel: string; kind: string; choices: ChoiceReader; now: Date; env: "production" | "other"; random: () => number }): Promise<Date> {
  let t = i.now.getTime();
  const scopes = i.accountId ? [`account:${i.accountId}`, `channel:${i.channel}`, "global"] : [`channel:${i.channel}`, "global"];
  const gap = rawChoice(i.choices, "posting.min_gap_minutes", scopes, i.now);
  if (i.accountId && typeof gap === "number" && i.kind === "original") {
    // Producers for one account take their send times one at a time (until their transaction commits), so two
    // drafts finished together cannot both read the same last send and land closer than the recorded gap.
    await c.query(`select pg_advisory_xact_lock(hashtext($1))`, [`send-time:${i.accountId}`]);
    const last = await one(c, `select max(coalesce(submitted_at, wake_at)) at from ov.actions where account_id = $1 and kind = 'original' and state not in ('voided', 'retired', 'declined', 'skipped', 'expired')`, [i.accountId]);
    if (last?.at) t = Math.max(t, new Date(last.at).getTime() + gap * 60_000);
  }
  const active = rawChoice(i.choices, "timing.active_hours_utc", scopes, i.now) as Array<[number, number]> | null | undefined;
  const quiet = rawChoice(i.choices, "timing.quiet_hours_utc", scopes, i.now) as Array<[number, number]> | null | undefined;
  for (let k = 0; k < 48; k++) {
    const h = new Date(t).getUTCHours();
    const okActive = !active || !active.length || inWindows(h, active);
    const okQuiet = !quiet || !quiet.length || !inWindows(h, quiet);
    if (okActive && okQuiet) break;
    t = Math.floor(t / HOUR) * HOUR + HOUR; // next whole hour
  }
  return new Date(t);
}
