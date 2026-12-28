/**
 * Discovery sources follow the families' source kinds and the standing grants (OD-24: listening runs wherever an API
 * or public source gives access).
 * - Computed sources (Overvoid's own tables) and public reads exist from install.
 * - Account-backed sources exist while the account's grant includes their read operation and the operation's
 *   capability is usable. A revoked grant deactivates them (cursor kept, nothing deleted).
 * - Search-style listening sources get one source per query. Queries come from Legiit's verified directory (category
 *   facts recorded by the crawler) and from queries staff add to shared settings; none are invented here.
 */
import { createHash } from "node:crypto";
import type pg from "pg";
import type { Handler } from "../runner";
import { all, one } from "../../db/pool";
import { allFamilies } from "../../families/registry";
import { USABLE_CAPABILITY } from "./context";
import { STAFF_LISTS } from "../../core/staff-lists";
import { enqueue } from "../jobs";
import { loadChoices, numOrNull } from "../choices";

/** The reason recorded on a source that is off only because no interval is recorded for it. Nothing else sets it. */
export const NO_CADENCE = "no recorded cadence for this source";
/**
 * Ask calibration to record an interval and a read limit for every source that has none: public and computed sources
 * under their own scope, which needs no account, and account-backed ones under their account. Called after every
 * sync and by the pulse, so a source left off by an earlier version, a failed calibration or a new integration comes
 * back by itself. A source somebody paused, or whose grant ended, carries another reason (or none) and stays off.
 * The key names the sources and the hour, so a calibration that cannot record one is tried hourly, not in a loop.
 */
export async function requestSchedules(c: pg.PoolClient, now: Date): Promise<number> {
  await restoreScheduled(c, now);
  const rows = await all(
    c,
    `select s.id, s.account_id from ov.sources s
      where (not s.active and s.last_error = $1)
         or (s.active and not exists (select 1 from ov.operating_choices o where o.key = 'schedule.cadence_seconds' and o.superseded_at is null and o.scope in ('source:' || s.id, 'source_kind:' || s.kind)))
      order by s.id`,
    [NO_CADENCE],
  );
  const scopes = new Map<string | null, string[]>();
  for (const r of rows) scopes.set(r.account_id ?? null, [...(scopes.get(r.account_id ?? null) ?? []), String(r.id)]);
  let n = 0;
  for (const [account, ids] of scopes) {
    const tag = `${createHash("sha256").update(ids.join("|")).digest("hex").slice(0, 12)}:${Math.floor(now.getTime() / 3600_000)}`;
    if (await enqueue(c, { key: `calibrate:schedules:${account ?? "public"}:${tag}`, class: "calibrate", payload: account ? { accountId: account } : { scope: "public" }, dueAt: now, fairnessKey: "calibrate" })) n++;
  }
  return n;
}

/**
 * Switch back on every source that is off only for want of an interval and now has one, with its cursor. Its next read
 * is one interval after its last good one, or now if that has passed or there was none.
 */
export async function restoreScheduled(c: pg.PoolClient, now: Date): Promise<number> {
  const off = await all(c, `select id, kind, last_success_at from ov.sources where not active and last_error = $1 order by id`, [NO_CADENCE]);
  if (!off.length) return 0;
  const env = (await all(c, `select name from ov.env_identity where id = 1`))[0]?.name === "production" ? "production" : "other";
  const choices = await loadChoices(c);
  let n = 0;
  for (const s of off) {
    const cadence = numOrNull(choices, "schedule.cadence_seconds", [`source:${s.id}`, `source_kind:${s.kind}`], now, env);
    if (cadence === null) continue;
    const due = s.last_success_at ? new Date(s.last_success_at).getTime() + cadence * 1000 : 0;
    const r = await c.query(`update ov.sources set active = true, last_error = null, next_run_at = $2 where id = $1 and not active and last_error = $3`, [s.id, new Date(Math.max(now.getTime(), due)), NO_CADENCE]);
    n += r.rowCount ?? 0;
  }
  return n;
}

/**
 * A source held for want of something to read is due as soon as discovery has it, not one interval later: a page
 * reader when web search or the answer panel queued pages for it after its last run, and the category readers when the
 * sitemap has verified categories they were not yet given (one sync an hour until they have them). Each new input
 * wakes a source once, and the run it had queued for later is dropped so nothing is read (or billed) twice. Called by
 * the pulse.
 */
export async function wakeHeld(c: pg.PoolClient, now: Date): Promise<number> {
  const r = await c.query(
    `update ov.sources s set next_run_at = $1
      where s.active and s.last_outcome = 'held' and s.next_run_at > $1 and s.last_run_at is not null
        and exists (select 1 from ov.found_pages p where p.source_id = s.id and p.read_at is null and p.found_at >= s.last_run_at)
      returning s.id`,
    [now],
  );
  const woken = r.rows.map((x) => String(x.id));
  if (woken.length) await c.query(`update ov.jobs set state = 'cancelled' where class = 'discover' and state = 'queued' and due_at > $2 and payload->>'sourceId' = any($1::text[]) and coalesce(payload->>'pendingOnly', '') <> 'true'`, [woken, now]);
  const lacking = await all(
    c,
    `select 1 from ov.sources s where s.active and s.account_id is null and s.last_outcome = 'held'
        and ((s.kind = 'legiit.render' and coalesce(jsonb_array_length(s.config->'urls'), 0) = 0) or (s.kind = 'web.search' and coalesce(jsonb_array_length(s.config->'searches'), 0) = 0))
        and exists (select 1 from ov.facts f where f.key like 'category:%' and f.status = 'verified') limit 1`,
  );
  if (lacking.length) await enqueue(c, { key: `sources_sync:categories:${Math.floor(now.getTime() / 3600_000)}`, class: "sources_sync", payload: { reason: "categories verified" }, dueAt: now, fairnessKey: "sources_sync" });
  return woken.length;
}

/** A web search the gateway refused for want of credit (src/runtime/web-search.ts), as its source records it. */
const UNPAID_SEARCH = "s.active and s.last_outcome = 'held' and s.last_outcome_detail like 'web.search.query failed: credits_exhausted%'";

export async function searchesUnpaid(c: pg.PoolClient): Promise<boolean> {
  return !!(await one(c, `select 1 from ov.sources s where ${UNPAID_SEARCH} limit 1`));
}

/**
 * Searches refused for want of credit are due as soon as the account has credit again, not at their next interval,
 * which is up to a day later (D-108). One refused again within `againSeconds` waits that long before it asks once more.
 */
export async function wakeUnpaidSearches(c: pg.PoolClient, now: Date, againSeconds: number): Promise<number> {
  const r = await c.query(
    `update ov.sources s set next_run_at = $1 where ${UNPAID_SEARCH} and s.next_run_at > $1 and (s.last_run_at is null or s.last_run_at <= $1::timestamptz - make_interval(secs => $2)) returning s.id`,
    [now, againSeconds],
  );
  const woken = r.rows.map((x) => String(x.id));
  if (woken.length) await c.query(`update ov.jobs set state = 'cancelled' where class = 'discover' and state = 'queued' and due_at > $2 and payload->>'sourceId' = any($1::text[])`, [woken, now]);
  return woken.length;
}

export async function syncSources(c: pg.PoolClient, now: Date): Promise<{ created: number; activated: number; deactivated: number }> {
  const grants = await all(c, `select g.account_id, g.operations, a.channel from ov.grants g join ov.accounts a on a.id = g.account_id where g.revoked_at is null and (g.expires_at is null or g.expires_at > $1)`, [now]);
  const caps = await all(c, `select operation, account_id, status from ov.capability_status`);
  const usable = (op: string, acct: string) => caps.some((x) => x.operation === op && (x.account_id === acct || x.account_id === "*") && USABLE_CAPABILITY.includes(x.status));
  const wanted = new Map<string, { family: string; kind: string; channel: string | null; account: string | null; config: Record<string, unknown> }>();
  for (const fam of allFamilies()) {
    for (const k of fam.sourceKinds) {
      if (!k.needsAccount) {
        wanted.set(`${fam.id}:${k.id}`, { family: fam.id, kind: k.id, channel: null, account: null, config: {} });
        continue;
      }
      for (const g of grants) {
        if (!k.operation || !(g.operations as string[]).some((op) => op === k.operation || op === "*") || !usable(k.operation, g.account_id)) continue;
        wanted.set(`${fam.id}:${k.id}:${g.account_id}`, { family: fam.id, kind: k.id, channel: g.channel, account: g.account_id, config: {} });
      }
    }
  }
  let created = 0;
  for (const [id, w] of wanted) {
    const r = await c.query(`insert into ov.sources (id, family, kind, channel, account_id, config, next_run_at) values ($1, $2, $3, $4, $5, $6, $7) on conflict (id) do nothing`, [id, w.family, w.kind, w.channel, w.account, w.config, now]);
    if (r.rowCount) created++;
  }
  // The public pages staff list are the configuration of the sources this sync owns (sources staff or tests added
  // themselves keep their own). A changed list makes the source read again at once.
  for (const def of STAFF_LISTS.filter((d) => d.sourceKind)) {
    const row = (await all(c, `select items from ov.staff_lists where key = $1`, [def.key]))[0];
    if (!row) continue;
    const owned = [...wanted.entries()].filter(([, w]) => w.kind === def.sourceKind && !w.account).map(([id]) => id);
    if (owned.length) await c.query(`update ov.sources set config = config || jsonb_build_object('urls', $2::jsonb), next_run_at = $3 where id = any($1::text[]) and (config->'urls') is distinct from $2::jsonb`, [owned, JSON.stringify(row.items), now]);
  }
  // Family 04 looks at Legiit's own service category pages as a visitor sees them, in turn. New ones join the round.
  const categoryPages = (await all(c, `select value->>'url' as url from ov.facts where key like 'category:%' and status = 'verified' and value->>'url' is not null order by key`)).map((r) => String(r.url));
  if (categoryPages.length) {
    await c.query(`update ov.sources set config = config || jsonb_build_object('urls', $1::jsonb), next_run_at = case when last_outcome = 'held' then $2::timestamptz else next_run_at end where kind = 'legiit.render' and account_id is null and (config->'urls') is distinct from $1::jsonb`, [JSON.stringify(categoryPages), now]);
  }
  // Every account-backed source, generated here or configured by staff, runs exactly while its own read operation
  // is granted and usable on its account. Stopping keeps the cursor; a re-grant resumes it.
  const opOf = new Map<string, string | null>();
  for (const fam of allFamilies()) for (const k of fam.sourceKinds) opOf.set(k.id, k.operation ?? null);
  const granted = (op: string, acct: string) => grants.some((g) => g.account_id === acct && (g.operations as string[]).some((o) => o === op || o === "*")) && usable(op, acct);
  const backed = await all(c, `select id, kind, account_id, active, last_error from ov.sources where account_id is not null`);
  let activated = 0;
  let deactivated = 0;
  for (const s of backed) {
    const op = opOf.get(s.kind);
    const ok = !!op && granted(op, s.account_id);
    if (s.active && !ok) {
      await c.query(`update ov.sources set active = false, last_error = 'grant: read operation no longer granted or usable' where id = $1`, [s.id]);
      deactivated++;
    } else if (!s.active && ok && String(s.last_error ?? "").startsWith("grant:")) {
      await c.query(`update ov.sources set active = true, last_error = null, next_run_at = coalesce(next_run_at, $2) where id = $1`, [s.id, now]);
      activated++;
    }
  }
  await requestSchedules(c, now);
  return { created, activated, deactivated };
}

/** Job class `sources_sync`: run after grants change and nightly from the calendar roll. */
export const sourcesSyncHandler: Handler = async (ctx) => {
  const now = ctx.deps.clock.now();
  const r = await ctx.tx("ov_app", (c) => syncSources(c, now));
  return { kind: "done", result: r };
};
