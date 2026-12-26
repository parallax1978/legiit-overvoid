/**
 * The jobs table is the only scheduling authority. Claims are fair across channels and job classes and safe
 * under overlapping pulses (FOR UPDATE SKIP LOCKED). Every write carries the lease number (fencing).
 */
import type pg from "pg";
import { all, one } from "../db/pool";

export interface JobRow {
  id: string;
  key: string;
  class: string;
  payload: Record<string, any>;
  state: string;
  fairness_key: string;
  due_at: Date;
  lease_no: number;
  lease_until: Date | null;
  attempts: number;
  evidence_class: string;
  /** What the job's last wait was for, if it ever waited. */
  wake_condition?: string | null;
}

export class LeaseLost extends Error {
  constructor(jobId: string) {
    super(`lease lost for job ${jobId}`);
  }
}

/**
 * Work that waited for a tested model is taken up at the next pulse once a model has passed its test, not when its
 * own timer runs out (up to four pulses later). A job that still has no model for its work asks nothing of any model
 * and waits again (D-083).
 */
export async function wakeModelWaits(c: pg.PoolClient, now: Date): Promise<number> {
  const r = await c.query(`update ov.jobs set due_at = $1 where state = 'deferred' and wake_condition = 'capability' and due_at > $1`, [now]);
  return r.rowCount ?? 0;
}

export async function enqueue(c: pg.PoolClient, j: { key: string; class: string; payload?: Record<string, unknown>; dueAt: Date; fairnessKey?: string; evidenceClass?: string }): Promise<boolean> {
  const r = await c.query(
    `insert into ov.jobs (key, class, payload, due_at, fairness_key, evidence_class) values ($1, $2, $3, $4, $5, $6) on conflict (key) do nothing`,
    [j.key, j.class, j.payload ?? {}, j.dueAt, j.fairnessKey ?? j.class, j.evidenceClass ?? "live"],
  );
  return (r.rowCount ?? 0) > 0;
}

/** The marker a stop of spend carries on its jobs (dispatch, verification, the monitor run after it): no pause holds it (D-036). */
export function stopMark(a: { kind?: string | null; spend_effect?: string | null }): { stop?: true } {
  return (a.kind === "paid_pause" || a.kind === "paid_reduce") && a.spend_effect === "reduce_or_stop" ? { stop: true } : {};
}

// A pause holds work, never a stop: a job marked as stopping spend on a managed campaign (the dispatch of a pause or
// reduction, the monitor run a revocation queues) runs while its scope is paused (D-036).
export const PAUSED = `(not coalesce((j.payload->>'stop')::boolean, false) and exists (select 1 from ov.pause_controls p where p.paused and (
  (p.scope_kind = 'org') or
  (p.scope_kind = 'channel' and p.scope_id = j.payload->>'channel') or
  (p.scope_kind = 'account' and p.scope_id = j.payload->>'accountId') or
  (p.scope_kind = 'family' and p.scope_id = j.payload->>'family') or
  (p.scope_kind = 'campaign' and p.scope_id = j.payload->>'campaignId') or
  (p.scope_kind = 'spend_category' and p.scope_id = j.payload->>'spendCategory')))) or exists (
  select 1 from ov.job_class_isolation i where i.job_class = j.class and i.released_at is null)`;

/**
 * Claim up to `n` due jobs, round-robin across job classes and, inside each class, across its fairness keys (its
 * channels or sources), oldest due first. One class with many keys (discovery has one per source) therefore cannot
 * fill a pulse while a send that is due waits behind it. Ties break on the job's stable key, so the same queue is
 * claimed in the same order on every run (a seeded simulation reproduces). Paused scopes are skipped.
 */
export async function claim(c: pg.PoolClient, now: Date, n: number, leaseSeconds: number): Promise<JobRow[]> {
  return all<JobRow>(
    c,
    `with keyed as (
       select j.id, j.class, j.due_at, j.fairness_key, j.key,
              row_number() over (partition by j.fairness_key order by j.due_at, j.key) as rk
       from ov.jobs j
       where j.state in ('queued', 'deferred') and j.due_at <= $1 and not (${PAUSED})
     ), due as (
       select k.id, k.class, k.due_at, k.key,
              row_number() over (partition by k.class order by k.rk, k.due_at, k.fairness_key, k.key) as rc
       from keyed k
       order by rc, due_at, class, key
       limit $2 * 4
     ), picked as (
       select j.id from ov.jobs j join due d on d.id = j.id
       where j.state in ('queued', 'deferred')
       order by d.rc, d.due_at, d.class, d.key
       limit $2
       for update of j skip locked
     )
     update ov.jobs j set state = 'running', lease_no = j.lease_no + 1, lease_until = $1::timestamptz + make_interval(secs => $3),
       attempts = j.attempts + 1, updated_at = $1
     from picked where j.id = picked.id
     returning j.*`,
    [now, n, leaseSeconds],
  );
}

/** Return expired leases to the queue. The attempt stays counted; a resumed stale run can no longer write. */
export async function reap(c: pg.PoolClient, now: Date): Promise<number> {
  const r = await c.query(`update ov.jobs set state = 'queued', lease_until = null, due_at = $1, last_error = 'lease expired', updated_at = $1 where state = 'running' and lease_until < $1`, [now]);
  // An action claimed by a dispatch job that has ended without recording an outcome may have reached the provider:
  // it is reconciled, never resent.
  const orphans = await c.query(
    `update ov.actions a set state = 'uncertain', state_reason = 'dispatch job ended without an outcome'
      where a.state = 'dispatching' and not exists (select 1 from ov.jobs j where j.key = a.job_key and j.state in ('queued', 'running'))
      returning a.id, a.channel, a.account_id, a.attempts, a.kind, a.spend_effect`,
  );
  for (const o of orphans.rows) {
    await enqueue(c, { key: `reconcile:${o.id}:${o.attempts}`, class: "reconcile", payload: { actionId: o.id, channel: o.channel, accountId: o.account_id, ...stopMark(o) }, dueAt: now, fairnessKey: `reconcile:${o.channel}` });
  }
  return (r.rowCount ?? 0) + (orphans.rowCount ?? 0);
}

/** Fence: lock the job row and confirm this run still holds the lease. */
export async function assertLease(c: pg.PoolClient, jobId: string, leaseNo: number): Promise<void> {
  const row = await one(c, `select 1 from ov.jobs where id = $1 and lease_no = $2 and state = 'running' for update`, [jobId, leaseNo]);
  if (!row) throw new LeaseLost(jobId);
}

export type JobOutcome =
  | { kind: "done"; result?: Record<string, unknown> }
  | { kind: "retry"; afterSeconds: number; error: string }
  | { kind: "defer"; dueAt: Date; wake: string; reason: string }
  | { kind: "dead"; error: string };

export async function finish(c: pg.PoolClient, jobId: string, leaseNo: number, now: Date, o: JobOutcome): Promise<boolean> {
  let r: pg.QueryResult;
  switch (o.kind) {
    case "done":
      r = await c.query(`update ov.jobs set state = 'succeeded', lease_until = null, result = $3, updated_at = $4 where id = $1 and lease_no = $2 and state = 'running'`, [jobId, leaseNo, o.result ?? {}, now]);
      break;
    case "retry":
      r = await c.query(`update ov.jobs set state = 'queued', lease_until = null, last_error = $3, due_at = $4::timestamptz + make_interval(secs => $5), updated_at = $4 where id = $1 and lease_no = $2 and state = 'running'`, [jobId, leaseNo, o.error.slice(0, 2000), now, o.afterSeconds]);
      break;
    case "defer":
      // A wait is not a failed attempt: the claim that found the job still waiting is not counted against it, so a job
      // that waited many times keeps all its recorded retries for a real failure (D-095).
      r = await c.query(`update ov.jobs set state = 'deferred', lease_until = null, defer_reason = $3, wake_condition = $4, due_at = $5, updated_at = $6, attempts = greatest(attempts - 1, 0) where id = $1 and lease_no = $2 and state = 'running'`, [jobId, leaseNo, o.reason, o.wake, o.dueAt, now]);
      break;
    case "dead":
      r = await c.query(`update ov.jobs set state = 'dead', lease_until = null, last_error = $3, updated_at = $4 where id = $1 and lease_no = $2 and state = 'running'`, [jobId, leaseNo, o.error.slice(0, 2000), now]);
      break;
  }
  return (r.rowCount ?? 0) > 0;
}
