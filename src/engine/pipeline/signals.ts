/**
 * Saved signals and the record of every read (D-053).
 *
 * A signal is stored the moment it is read and stays pending until its findings are stored in the same transaction
 * that marks it done. A run takes the pending signals of its source, newest first, whether it read them itself or an
 * earlier run saved them while no model was qualified, a provider was down or its job was cut off. Each is therefore
 * processed exactly once, and a long outage is worked off in bounded batches instead of in one flood.
 */
import type pg from "pg";
import { all } from "../../db/pool";
import { enqueue } from "../jobs";
import type { DiscoveryItem } from "../../providers/types";

/** An item that fails on its own this many times, while other items in the same runs succeed, is set aside. */
export const MAX_ITEM_ATTEMPTS = 3;

export interface SavedSignal {
  id: string;
  item: DiscoveryItem;
}

/**
 * Take up to `limit` pending signals of a source for this job. A signal held by a job that is no longer running
 * (finished, cut off, dead) is taken over; one held by a job that is running is left to it.
 */
export async function claimSignals(c: pg.PoolClient, sourceId: string, jobId: string, limit: number): Promise<SavedSignal[]> {
  const rows = await all(
    c,
    `with take as (
       select s.id from ov.signals s
        where s.source_id = $1 and (s.extraction = 'pending' or (s.extraction = 'claimed' and (s.extraction_job = $2 or not exists (select 1 from ov.jobs j where j.id = s.extraction_job and j.state = 'running'))))
        order by s.observed_at desc, s.id limit $3 for update skip locked)
     update ov.signals s set extraction = 'claimed', extraction_job = $2 from take where s.id = take.id returning s.id, s.payload, s.observed_at`,
    [sourceId, jobId, limit],
  );
  return rows
    .sort((a, b) => new Date(b.observed_at).getTime() - new Date(a.observed_at).getTime() || String(a.id).localeCompare(String(b.id)))
    .map((r) => ({ id: String(r.id), item: r.payload as DiscoveryItem }));
}

export async function markDone(c: pg.PoolClient, ids: string[]): Promise<void> {
  if (ids.length) await c.query(`update ov.signals set extraction = 'done', extraction_job = null, extraction_error = null where id = any($1::uuid[])`, [ids]);
}

/** Back to pending. `counted`: the item failed by itself, so this counts toward setting it aside. */
export async function release(c: pg.PoolClient, ids: string[], error: string | null, counted: boolean): Promise<void> {
  if (!ids.length) return;
  await c.query(
    `update ov.signals set extraction_attempts = extraction_attempts + $2::int, extraction_error = coalesce($3, extraction_error), extraction_job = null,
       extraction = case when extraction_attempts + $2::int >= $4 then 'failed' else 'pending' end where id = any($1::uuid[])`,
    [ids, counted ? 1 : 0, error?.slice(0, 500) ?? null, MAX_ITEM_ATTEMPTS],
  );
}

export async function pendingCount(c: pg.PoolClient, sourceId: string): Promise<number> {
  return Number((await all(c, `select count(*)::int as n from ov.signals where source_id = $1 and extraction = 'pending'`, [sourceId]))[0]!.n);
}

/**
 * Queue one bounded recovery run for each active source that still holds pending signals. Called when extraction
 * becomes possible again (a model qualified) and by a run that left some behind. It does not touch the source's own
 * schedule or cursor. `tag` makes the key: the same event queues one run per source.
 */
export async function queuePending(c: pg.PoolClient, now: Date, tag: string, sourceId?: string): Promise<number> {
  const rows = await all(c, `select distinct s.id, s.family, s.channel, s.account_id from ov.sources s join ov.signals g on g.source_id = s.id and g.extraction = 'pending' where s.active and ($1::text is null or s.id = $1)`, [sourceId ?? null]);
  let n = 0;
  for (const s of rows) {
    if (await enqueue(c, { key: `discover:${s.id}:pending:${tag}`, class: "discover", payload: { sourceId: s.id, family: s.family, channel: s.channel, accountId: s.account_id, pendingOnly: true }, dueAt: now, fairnessKey: `discover:${s.channel ?? s.family}` })) n++;
  }
  return n;
}

export type ReadOutcome = "read" | "unchanged" | "failed" | "held";

/** What one run of a source did, for the dashboard and the operating proof. */
export async function recordRead(c: pg.PoolClient, r: { sourceId: string; jobId: string | null; at: Date; outcome: ReadOutcome; detail: string | null; items?: number; newItems?: number; findings?: number; opportunities?: number; waiting?: number; nextRunAt: Date | null }): Promise<number> {
  await c.query(
    `insert into ov.source_reads (source_id, job_id, at, outcome, detail, items, new_items, findings, opportunities, waiting, next_run_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [r.sourceId, r.jobId, r.at, r.outcome, r.detail?.slice(0, 500) ?? null, r.items ?? 0, r.newItems ?? 0, r.findings ?? 0, r.opportunities ?? 0, r.waiting ?? 0, r.nextRunAt],
  );
  const ok = r.outcome === "read" || r.outcome === "unchanged";
  const u = await c.query(
    `update ov.sources set last_outcome = $2, last_outcome_detail = $3, last_success_at = case when $4 then $5::timestamptz else last_success_at end,
       consecutive_failures = case when $2 = 'failed' then consecutive_failures + 1 when $4 then 0 else consecutive_failures end where id = $1 returning consecutive_failures`,
    [r.sourceId, r.outcome, r.detail?.slice(0, 500) ?? null, ok, r.at],
  );
  return Number(u.rows[0]?.consecutive_failures ?? 0);
}
