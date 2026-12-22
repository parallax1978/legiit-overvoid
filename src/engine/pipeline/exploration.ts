/**
 * What counts toward the exploration a lesson's re-evaluation needs (correction 2, D-050).
 *
 * A lesson keeps a bounded share of new work on the arms (or, for audience fit, the account) it set aside, until that
 * work reaches the sample one re-evaluation needs (learning.min_sample, D-048). Counting every exploration made would
 * stop exploring as soon as enough work was attempted, even where it never produced a result learning can use: a post
 * that failed or could not be verified, a send that bounced, or a delivered item whose metric stayed unknown. Counting
 * only finished results would keep exploring while work already made is still on its way, and overproduce.
 *
 * So exploration toward the sample counts work in two states, read for the lesson's own metric:
 * - usable: the learning pass read a value on that metric for it (ov.learning_readings, written from the same
 *   verified, matured results learning compares);
 * - in progress: it can still produce one: its work is not retired or blocked, learning has not yet read it, and it
 *   has an action not yet ended without delivery (or no action yet while the work is open).
 * Work that ended without a usable result is unusable and does not count; the share of work spent exploring still
 * counts all of it, so exploration continues at the recorded share and never beyond it.
 */

/** Action states that end without a verified delivery learning could read. */
export const ENDED_UNDELIVERED = ["delivered_not_public", "failed", "unverified", "declined", "expired", "voided", "retired", "skipped"] as const;

/**
 * SQL expression for a work order's evidence state on a metric: 'usable', 'in_progress' or 'unusable'.
 * `wo` is the work order's alias in the enclosing query and `metric` a SQL expression for the metric.
 */
export function evidenceStateSql(wo: string, metric: string): string {
  const ended = ENDED_UNDELIVERED.map((s) => `'${s}'`).join(", ");
  return `(case
    when exists (select 1 from ov.learning_readings r where r.work_order_id = ${wo}.id and ${metric} = any(r.metrics)) then 'usable'
    when ${wo}.state in ('retired', 'blocked') then 'unusable'
    when exists (select 1 from ov.learning_readings r where r.work_order_id = ${wo}.id) then 'unusable'
    when exists (select 1 from ov.actions a where a.work_order_id = ${wo}.id and a.state not in (${ended})) then 'in_progress'
    when not exists (select 1 from ov.actions a where a.work_order_id = ${wo}.id) and ${wo}.state <> 'closed' then 'in_progress'
    else 'unusable' end)`;
}

/** Group a pass's matured verified results by work order: the metrics each has a value on (ov.learning_readings). */
export function readingsOf(results: ReadonlyArray<{ workOrderId?: string; metrics: Record<string, number | null> }>): Map<string, string[]> {
  const out = new Map<string, Set<string>>();
  for (const r of results) {
    if (!r.workOrderId) continue;
    const set = out.get(r.workOrderId) ?? new Set<string>();
    for (const [k, v] of Object.entries(r.metrics)) if (typeof v === "number" && Number.isFinite(v)) set.add(k);
    out.set(r.workOrderId, set);
  }
  return new Map([...out].map(([k, v]) => [k, [...v].sort()]));
}
