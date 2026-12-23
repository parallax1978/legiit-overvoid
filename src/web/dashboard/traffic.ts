/**
 * Traffic for the Results screen: every counted visit to Legiit, and apart from it the visits that came through a link
 * Overvoid placed. Uses the same counted, unfiltered visits as every other figure. Read only.
 */
import type pg from "pg";
import { all, one } from "../../db/pool";
import { startOf, type Period } from "./overview";

const COUNTED = `v.counted and v.filter_reason is null`;

export async function traffic(c: pg.PoolClient, now: Date, p: Period) {
  const start = startOf(p, now);
  const before = new Date(start.getTime() - (now.getTime() - start.getTime()));
  const sum = async (a: Date, b: Date) =>
    (await one<{ visits: number; qualified: number; ours: number; ours_qualified: number; fresh: number; returning: number }>(
      c,
      `select count(*)::int as visits, count(*) filter (where v.qualified)::int as qualified, count(*) filter (where v.action_id is not null)::int as ours, count(*) filter (where v.action_id is not null and v.qualified)::int as ours_qualified,
              count(*) filter (where v.visitor_status = 'new')::int as fresh, count(*) filter (where v.visitor_status = 'returning')::int as returning
         from ov.visits v where ${COUNTED} and v.occurred_at > $1 and v.occurred_at <= $2`,
      [a, b],
    ))!;
  const first = (await one<{ at: Date | null }>(c, `select min(occurred_at) as at from ov.visits v where ${COUNTED}`))?.at ?? null;
  const outage = await one(c, `select 1 from ov.visit_coverage where status = 'outage' and from_at < $2 and to_at > $1 limit 1`, [before, now]);
  const ours = `from ov.visits v join ov.actions a on a.id = v.action_id left join ov.work_orders w on w.id = a.work_order_id left join ov.opportunities o on o.id = w.opportunity_id where ${COUNTED} and v.occurred_at > $1 and v.occurred_at <= $2`;
  const channels = await all<{ k: string; n: number; q: number }>(c, `select a.channel as k, count(*)::int as n, count(*) filter (where v.qualified)::int as q ${ours} group by 1 order by 2 desc, 1`, [start, now]);
  // Work for two products counts for each of them, so these can add up to more than the visits.
  const products = await all<{ k: string; n: number; q: number }>(c, `select p as k, count(*)::int as n, count(*) filter (where v.qualified)::int as q from (select v.qualified, unnest(coalesce(nullif(w.products, '{}'), o.products, '{}')) as p ${ours}) v group by 1 order by 2 desc, 1`, [start, now]);
  const work = await all<{ id: string; angle: string; channel: string; n: number; q: number }>(c, `select w.id, w.angle, w.channel, count(*)::int as n, count(*) filter (where v.qualified)::int as q ${ours} and w.id is not null group by 1, 2, 3 order by 4 desc, 1 limit 8`, [start, now]);
  return {
    start, now: await sum(start, now),
    // A comparison is only fair when the whole earlier period was measured too.
    previous: first && new Date(first) <= before && !outage ? await sum(before, start) : null,
    firstVisitAt: first ? new Date(first).toISOString() : null, channels, products, work,
  };
}
