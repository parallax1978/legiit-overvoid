/**
 * Live state of published assets (OD-15, OD-18). A change to published content is prepared against the live page
 * as last read, and its approval covers that state (the approval scope hashes the live target). When discovery reads
 * the page again and its state differs, every unsent change prepared against the older state is voided and prepared
 * again against the current page. A waiting entry keeps its place (the new draft replaces the old one, no second
 * request); an entry already approved returns to "Decisions waiting" once, with the current version. A change already
 * being sent is left to the provider's own check (the blog update carries the approved revision in If-Match).
 */
import type pg from "pg";
import { all } from "../../db/pool";
import { enqueue } from "../jobs";

export interface LiveObservation {
  url: string;
  stateHash: string;
  /** What the page shows now, when the read carries it: the "before" of a change prepared again. */
  before?: Record<string, unknown> | null;
}

const UNSENT = ["pending_review", "eligible", "scheduled", "deferred"];

export async function observeLiveState(c: pg.PoolClient, obs: LiveObservation, now: Date): Promise<number> {
  if (!obs.url || !obs.stateHash) return 0;
  // A change to this page that was waiting for a read of it can now be planned: bring it forward. Selection holds
  // these rows locked while it plans; the condition is on the state alone, so this update waits for a selection in
  // progress (which may have read the page before this read was stored) and then moves its recheck to now.
  const waiting = await c.query(
    `update ov.opportunities set next_check_at = least(coalesce(next_check_at, $2), $2) where work_kind = 'modify_published' and meta->>'liveUrl' = $1 and state in ('detected', 'scored')`,
    [obs.url, now],
  );
  if (waiting.rowCount) await enqueue(c, { key: `select:live:${now.toISOString()}`, class: "select", payload: {}, dueAt: now, fairnessKey: "select" });
  const stale = await all(
    c,
    `select a.id, a.work_order_id from ov.actions a
      where a.kind = 'modify_published' and a.live_target->>'url' = $1 and a.live_target->>'stateHash' is distinct from $2 and a.state = any($3)
      for update of a`,
    [obs.url, obs.stateHash, UNSENT],
  );
  let n = 0;
  for (const a of stale) n += await prepareAgain(c, { actionId: a.id, workOrderId: a.work_order_id, stateHash: obs.stateHash, before: obs.before ?? null, voidFrom: UNSENT }, now);
  return n;
}

/**
 * Void one change prepared against an older live state and queue its work order to be prepared again against the
 * current one. Used by discovery (a newer read) and by dispatch (the provider refused because the live asset moved on).
 */
export async function prepareAgain(c: pg.PoolClient, i: { actionId: string; workOrderId: string | null; stateHash: string; before: Record<string, unknown> | null; voidFrom: string[] }, now: Date): Promise<number> {
  const voided = await all(c, `update ov.actions set state = 'voided', state_reason = 'the live page changed since this change was prepared; prepared again against the current page' where id = $1 and state = any($2) returning decision_item_id`, [i.actionId, i.voidFrom]);
  if (!voided.length) return 0;
  // An approval of the older state is void: its entry returns to "Decisions waiting" once (the same entry, so the
  // change prepared again replaces the draft in it and nothing is requested twice).
  const itemId = voided[0]!.decision_item_id as string | null;
  if (itemId) {
    await c.query(
      `update ov.decision_items d set state = 'waiting', request_count = request_count + 1, resolved_at = null
        where d.id = $1 and d.state = 'approved' and not exists (select 1 from ov.decision_items w where w.item_key = d.item_key and w.state = 'waiting')`,
      [itemId],
    );
  }
  if (!i.workOrderId) return 0;
  const wo = await all(
    c,
    `update ov.work_orders set state = 'queued', updated_at = $2,
       meta = jsonb_set(jsonb_set(meta, '{liveTarget,stateHash}', to_jsonb($3::text), true), '{revision}', to_jsonb(coalesce((meta->>'revision')::int, 1) + 1), true)
              || case when $4::jsonb is null then '{}'::jsonb else jsonb_build_object('before', $4::jsonb) end
     where id = $1 and state in ('scheduled', 'eligible') returning id, channel, account_id, family, (meta->>'revision')::int as revision`,
    [i.workOrderId, now, i.stateHash, i.before ? JSON.stringify(i.before) : null],
  );
  for (const w of wo) await enqueue(c, { key: `produce:${w.id}:r${w.revision}`, class: "produce", payload: { workOrderId: w.id, channel: w.channel, accountId: w.account_id, family: w.family }, dueAt: now, fairnessKey: `produce:${w.channel}` });
  return wo.length;
}
