/**
 * The rolling 30-day calendar (brief section 1). Nightly: run selection, record what is scheduled, waiting for a
 * decision and due for a check over the next 30 days, and when the calendar is thin, widen the search by bringing
 * discovery forward. No slot has to be filled: a thin calendar triggers more search, never filler.
 */
import type { Handler } from "../runner";
import { all, one } from "../../db/pool";
import { enqueue } from "../jobs";
import { expireOpportunities } from "./select";
import { syncSources } from "./sources-sync";

const DAY = 24 * 3600_000;

export const calendarRollHandler: Handler = async (ctx) => {
  const now = ctx.deps.clock.now();
  const horizon = new Date(now.getTime() + 30 * DAY);
  return ctx.tx("ov_app", async (c) => {
    await expireOpportunities(c, now);
    await syncSources(c, now);
    const scheduled = await all(c, `select a.id, a.channel, a.account_id, a.kind, a.wake_at, w.family from ov.actions a left join ov.work_orders w on w.id = a.work_order_id where a.state in ('eligible', 'scheduled', 'deferred') and a.wake_at <= $1 order by a.wake_at`, [horizon]);
    const waiting = await all(c, `select id, item_key, title, requested_at, expires_at from ov.decision_items where state = 'waiting' order by requested_at`);
    const checks = await all(c, `select id, family, products, angle, deadline, next_check_at, state from ov.opportunities where state in ('detected', 'scored', 'selected') and (deadline is null or deadline <= $1) order by coalesce(deadline, next_check_at)`, [horizon]);
    const inProduction = await one(c, `select count(*)::int n from ov.work_orders where state in ('queued', 'producing', 'checking', 'repairing')`);
    const next72 = scheduled.filter((a) => new Date(a.wake_at).getTime() <= now.getTime() + 3 * DAY && a.kind === "original").length;
    // Thin: nothing original scheduled for the next three days and nothing in production. Widen the search.
    let widened = 0;
    if (next72 === 0 && (inProduction?.n ?? 0) === 0) {
      const sources = await all(c, `update ov.sources set next_run_at = $1 where active and (next_run_at is null or next_run_at > $1) and (last_run_at is null or last_run_at < $1::timestamptz - interval '1 hour') returning id, family, channel, account_id`, [now]);
      for (const s of sources) {
        if (await enqueue(c, { key: `discover:${s.id}:${now.toISOString()}`, class: "discover", payload: { sourceId: s.id, family: s.family, channel: s.channel, accountId: s.account_id, widened: true }, dueAt: now, fairnessKey: `discover:${s.channel ?? s.family}` })) widened++;
      }
    }
    await enqueue(c, { key: `select:calendar:${now.toISOString()}`, class: "select", payload: { via: "calendar_roll" }, dueAt: now, fairnessKey: "select" });
    const body = {
      horizonDays: 30,
      scheduled: scheduled.map((a) => ({ id: a.id, channel: a.channel, account: a.account_id, kind: a.kind, family: a.family, at: a.wake_at })),
      waitingDecisions: waiting.map((d) => ({ id: d.id, key: d.item_key, title: d.title, since: d.requested_at, expires: d.expires_at })),
      opportunities: checks.map((o) => ({ id: o.id, family: o.family, products: o.products, angle: o.angle, deadline: o.deadline, nextCheck: o.next_check_at, state: o.state })),
      thin: next72 === 0,
      widenedSources: widened,
    };
    const dayStart = new Date(Math.floor(now.getTime() / DAY) * DAY);
    await c.query(`insert into ov.reports (kind, period_start, period_end, body, material) values ('calendar', $1, $2, $3, $4) on conflict (kind, period_start) do update set body = excluded.body, material = excluded.material`, [dayStart, horizon, body, false]);
    return { kind: "done" as const, result: { scheduled: scheduled.length, waiting: waiting.length, opportunities: checks.length, thin: next72 === 0, widened } };
  });
};

export const missedWindowScanHandler: Handler = async (ctx) => {
  const now = ctx.deps.clock.now();
  return ctx.tx("ov_app", async (c) => {
    const n = await expireOpportunities(c, now);
    // Review items past their expiry close as expired: recorded as expired in review, never as a defect.
    const items = await all(c, `update ov.decision_items set state = 'expired', resolved_at = $1 where state = 'waiting' and expires_at is not null and expires_at < $1 returning id, current_action_id`, [now]);
    for (const it of items) if (it.current_action_id) await c.query(`update ov.actions set state = 'expired', state_reason = 'waited past its review window' where id = $1 and state = 'pending_review'`, [it.current_action_id]);
    return { kind: "done" as const, result: { expiredOpportunities: n, expiredReviews: items.length } };
  });
};
