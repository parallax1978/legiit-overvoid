/**
 * Work orders move on once their actions settle (plan section 10: scheduled → measuring → learning → closed), so
 * every non-terminal work order has something that wakes it:
 * - every action settled and at least one delivered (verified or delivered-not-public): measuring, with its next
 *   decision at the end of the channel's recorded evaluation period after the last delivery;
 * - every action settled and none delivered (failed, unverified, declined, expired, voided, retired, skipped):
 *   closed, with the reason recorded;
 * - measuring past its evaluation time with no measurement read still queued: learning (its results are ready);
 * - learning once a learning run has finished since: closed.
 * A change to the same published asset is "in progress" only until its action settles (selection's capacity rule),
 * so a later change, such as withdrawing an underperforming variant, can follow a delivered one.
 */
import type pg from "pg";
import { all } from "../db/pool";
import { loadChoices, numOrNull } from "./choices";

type ChoiceReader = Awaited<ReturnType<typeof loadChoices>>;

const HOUR = 3600_000;
const DELIVERED = ["verified", "delivered_not_public"];
const SETTLED = [...DELIVERED, "failed", "unverified", "declined", "expired", "voided", "retired", "skipped"];
const BATCH = 200;

export async function advanceWorkOrders(c: pg.PoolClient, now: Date, choices: ChoiceReader, env: "production" | "other"): Promise<{ measuring: number; learning: number; closed: number }> {
  const res = { measuring: 0, learning: 0, closed: 0 };
  const settled = await all(
    c,
    `select w.id, w.channel, w.account_id, max(coalesce(a.verified_at, a.submitted_at)) filter (where a.state = any($1)) as delivered_at
       from ov.work_orders w join ov.actions a on a.work_order_id = w.id
      where w.state in ('eligible', 'scheduled')
      group by w.id
     having bool_and(a.state = any($2))
      limit ${BATCH}`,
    [DELIVERED, SETTLED],
  );
  // The guard is repeated in each update: an action added or reopened meanwhile keeps the work order where it is.
  const guard = `state in ('eligible', 'scheduled') and not exists (select 1 from ov.actions a where a.work_order_id = ov.work_orders.id and not (a.state = any($3)))`;
  for (const w of settled) {
    if (!w.delivered_at) {
      const r = await c.query(`update ov.work_orders set state = 'closed', meta = meta || $2, updated_at = $4 where id = $1 and ${guard}`, [w.id, { closed: "no action was delivered" }, SETTLED, now]);
      res.closed += r.rowCount ?? 0;
      continue;
    }
    const evaluate = numOrNull(choices, "measurement.evaluate_after_hours", [`account:${w.account_id}`, `channel:${w.channel}`], now, env);
    const decideAt = evaluate === null ? now : new Date(new Date(w.delivered_at).getTime() + evaluate * HOUR);
    const r = await c.query(`update ov.work_orders set state = 'measuring', next_decision_at = $2, updated_at = $4 where id = $1 and ${guard}`, [w.id, decideAt, SETTLED, now]);
    res.measuring += r.rowCount ?? 0;
  }
  const learning = await c.query(
    `update ov.work_orders w set state = 'learning', next_decision_at = $1, updated_at = $1
      where w.id in (select x.id from ov.work_orders x where x.state = 'measuring' and x.next_decision_at <= $1
                        and not exists (select 1 from ov.jobs j join ov.actions a on a.id::text = j.payload->>'actionId'
                                         where j.class = 'measure' and j.state in ('queued', 'running', 'deferred') and a.work_order_id = x.id)
                      limit ${BATCH})`,
    [now],
  );
  res.learning = learning.rowCount ?? 0;
  const closed = await c.query(
    `update ov.work_orders w set state = 'closed', updated_at = $1
      where w.id in (select x.id from ov.work_orders x where x.state = 'learning'
                        and exists (select 1 from ov.job_runs r join ov.jobs j on j.id = r.job_id where j.class = 'learn' and r.outcome = 'done' and r.finished_at > x.updated_at)
                      limit ${BATCH})`,
    [now],
  );
  res.closed += closed.rowCount ?? 0;
  return res;
}
