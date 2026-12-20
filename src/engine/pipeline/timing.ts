/**
 * Send timing from recorded operating choices: the audience's active periods, quiet hours and the minimum gap
 * between posts on one account. Timestamps are UTC; local time comes from the audience's measured location mix,
 * recorded in the choice. Active hours are calibrated from the account's own history (calibrate.ts) and quiet hours are
 * set by the owner. Where neither is recorded no audience time zone or quiet period is assumed (OD-20): the send is due
 * as soon as the recorded gap between posts allows. The volume and spacing choices a send needs are listed on the
 * action, and the policy engine refuses it while one of those is missing (produce.ts requiredChoicesFor).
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

export async function nextSendTime(c: pg.PoolClient, i: { accountId: string | null; channel: string; kind: string; choices: ChoiceReader; now: Date; env: "production" | "other"; random: () => number; deadline?: Date | null }): Promise<Date> {
  let t = i.now.getTime();
  let ordered = false;
  const scopes = i.accountId ? [`account:${i.accountId}`, `channel:${i.channel}`, "global"] : [`channel:${i.channel}`, "global"];
  const gap = rawChoice(i.choices, "posting.min_gap_minutes", scopes, i.now);
  if (i.accountId && typeof gap === "number" && i.kind === "original") {
    // Producers for one account take their send times one at a time (until their transaction commits), so two
    // drafts finished together cannot both read the same last send and land closer than the recorded gap.
    await c.query(`select pg_advisory_xact_lock(hashtext($1))`, [`send-time:${i.accountId}`]);
    // A post being sent right now has no send time left on its row (dispatch clears it): it counts as sent now, as the
    // send-time recheck counts it (dispatch.ts rateCheck), so a draft finished while it is in flight still keeps the gap.
    const last = await one(c, `select max(case when state = 'dispatching' then $2::timestamptz else coalesce(submitted_at, wake_at) end) at from ov.actions where account_id = $1 and kind = 'original' and state not in ('voided', 'retired', 'declined', 'skipped', 'expired')`, [i.accountId, i.now]);
    if (last?.at) t = Math.max(t, new Date(last.at).getTime() + gap * 60_000);
    ordered = true;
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
  // Earliest deadline first: work with a window takes the earliest post scheduled on the account, before its own next
  // free time, whose window closes later than its own and which can still go at that later time inside its window;
  // that post moves to the later time. So the post that must go soonest gets the soonest slot whichever was produced
  // first, and a window is not left to the slack of one pulse (a post goes at the first pulse after its time and the
  // gap is rechecked from the previous post's actual send, dispatch.ts). The times themselves are unchanged, so the
  // recorded gap and active hours still hold; nothing is moved past its own window, and a post with no window keeps no
  // claim to an earlier slot over one that has a window. A post due now that has not started sending can move: its
  // dispatch sequence moves on with it, so a dispatch job already made for its old time stops as stale.
  if (ordered && i.accountId && i.deadline) {
    const later = new Date(t);
    const swap = await one(c,
      `select a.id, a.wake_at from ov.actions a join ov.work_orders w on w.id = a.work_order_id left join ov.opportunities o on o.id = w.opportunity_id
        where a.account_id = $1 and a.kind = 'original' and a.state in ('eligible', 'scheduled') and a.wake_at >= $2 and a.wake_at < least($3::timestamptz, $4::timestamptz)
          and (o.deadline is null or o.deadline > greatest($3::timestamptz, $4::timestamptz))
          and (w.meta->>'closesAt' is null or (w.meta->>'closesAt')::timestamptz > greatest($3::timestamptz, $4::timestamptz))
        order by a.wake_at, a.id limit 1 for update of a skip locked`, [i.accountId, i.now, i.deadline, later]);
    if (swap) {
      // Its recorded send time moves too, so the window and catch-up rules read when it is now planned to go.
      const r = await c.query(`update ov.actions set wake_at = $2, dispatch_seq = dispatch_seq + 1, payload = case when payload ? 'sendAt' then jsonb_set(payload, '{sendAt}', to_jsonb($4::text)) else payload end, state_reason = $3 where id = $1 and state in ('eligible', 'scheduled')`, [swap.id, later, `moved to ${later.toISOString()} so work whose window closes at ${i.deadline.toISOString()} goes first; this post's own window closes later and allows the later time`, later.toISOString()]);
      if (r.rowCount) return new Date(swap.wake_at);
    }
  }
  return new Date(t);
}
