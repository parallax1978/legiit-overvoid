/**
 * The pulse. Idempotent and safe when the scheduler delivers it late, twice or overlapping.
 */
import type { Deps } from "./deps";
import { envClass } from "./deps";
import { claim, enqueue, reap } from "./jobs";
import { advanceWorkOrders } from "./work-orders";
import type pg from "pg";
import { all, one } from "../db/pool";
import { loadChoices, num, numOrNull } from "./choices";
import { recordUnattendedProof } from "./operating-proof";
import { requestRecheck } from "./content-clearance";
import { requestEvidenceRecheck } from "./evidence-rule";
import { requestSchedules, searchesUnpaid, wakeHeld, wakeUnpaidSearches } from "./pipeline/sources-sync";
import { lowNoticeDue, watchBalances } from "./pipeline/balances";
import { creditBalanceUsd } from "./pipeline/strategy-wake";
import { closeProviderWait, PROVIDER_WAIT, SPEAKS_OF_CREDIT, WAKE_PROVIDER } from "./provider-wait";

export interface TickResult {
  paused: boolean;
  reaped: number;
  scheduled: number;
  discovery: number;
  dispatchSwept: number;
  claimed: number;
  monitorStale: boolean;
}

/**
 * `via` says who called: the host scheduler ("pulse"), the monitor's recovery route ("recovery"), or a person or the
 * deploy command by hand ("manual"). Only the scheduler's pulses can count as scheduled cycles (src/engine/operating-proof.ts).
 */
export async function tick(deps: Deps, via: "pulse" | "recovery" | "manual" = "pulse"): Promise<TickResult> {
  const now = deps.clock.now();
  const env = envClass(deps);
  const res: TickResult = { paused: false, reaped: 0, scheduled: 0, discovery: 0, dispatchSwept: 0, claimed: 0, monitorStale: false };
  // Work that waits because the model provider refused the account for want of credit (provider-wait.ts) goes on at
  // the first pulse after the account has credit again, and is not sent to ask while the provider says it has none.
  // Reading the balance costs nothing, and it is read only while such a wait is on record. A balance that cannot be
  // read, or a refusal for another reason, changes nothing: such work asks again at its own time.
  const refused = await deps.db.tx("ov_app", (c) => one<{ summary: string }>(c, `select summary from ov.exceptions where kind = $1 and scope = $2 and state = 'open'`, [PROVIDER_WAIT.kind, PROVIDER_WAIT.scope]));
  const unpaidSearches = await deps.db.tx("ov_app", (c) => searchesUnpaid(c));
  // An open low-credit notice is checked again hourly, so it goes once credit was added and does not stand until the next
  // daily cost reading (D-110).
  const lowNotice = await deps.db.tx("ov_app", (c) => lowNoticeDue(c, now));
  const credit = unpaidSearches || lowNotice || (refused && SPEAKS_OF_CREDIT.test(refused.summary)) ? await creditBalanceUsd(deps) : null;
  const claimed = await deps.db.tx("ov_app", async (c) => {
    await c.query(`insert into ov.heartbeats (name, at, detail) values ($1, $2, $3) on conflict (name) do update set at = excluded.at, detail = excluded.detail`, [via === "recovery" ? "recovery" : "tick", now, { via }]);
    if (via === "recovery") {
      await c.query(`insert into ov.heartbeats (name, at, detail) values ('tick', $1, '{"via":"recovery"}') on conflict (name) do update set at = excluded.at, detail = excluded.detail`, [now]);
      await c.query(`update ov.recovery_requests set handled_at = $1 where handled_at is null`, [now]);
    }
    const orgPaused = await one(c, `select 1 from ov.pause_controls where scope_kind = 'org' and paused`);
    res.reaped = await reap(c, now);
    if (orgPaused) {
      res.paused = true;
      // A pause holds work, never a stop of spend (D-036): a due pause or reduction of a managed campaign, and the monitor
      // run a revocation queued, still go. Everything else waits; a paused pulse is not logged as an idle one.
      const choices = await loadChoices(c);
      res.dispatchSwept = await sweepDue(c, now, true);
      return claim(c, now, num(choices, "scheduler.claim_batch_size", [], now, env), num(choices, "jobs.lease_seconds", [], now, env));
    }
    const choices = await loadChoices(c);
    if (lowNotice && credit !== null) await watchBalances(c, deps, [{ provider: "model", amountMinor: Math.round(credit * 100), currency: "USD", detail: "AI Gateway Credits (GET /v1/credits, balance)" }], choices, now, env);
    if (credit !== null && credit > 0) {
      const woken = await c.query(`update ov.jobs set due_at = $1 where state = 'deferred' and wake_condition = $2 and due_at > $1`, [now, WAKE_PROVIDER]);
      if ((woken.rowCount ?? 0) > 0) deps.log("provider_waits_resumed", { jobs: woken.rowCount, creditUsd: credit });
      await closeProviderWait(c, now);
      const searches = await wakeUnpaidSearches(c, now, num(choices, "scheduler.pulse_interval_seconds", [], now, env) * 4);
      if (searches) deps.log("unpaid_searches_resumed", { sources: searches, creditUsd: credit });
    } else if (credit !== null) {
      const again = num(choices, "scheduler.pulse_interval_seconds", [], now, env) * 4;
      await c.query(`update ov.jobs set due_at = $1::timestamptz + make_interval(secs => $3) where state = 'deferred' and wake_condition = $2 and due_at <= $1`, [now, WAKE_PROVIDER, again]);
    }
    // Due schedules: one job per due time under a unique key, cadence from its operating choice.
    const schedules = await all(c, `select * from ov.schedules where active and next_due_at <= $1 for update skip locked`, [now]);
    for (const s of schedules) {
      const cadence = numOrNull(choices, "schedule.cadence_seconds", [`schedule:${s.id}`], now, env);
      if (cadence === null) continue; // no recorded cadence: the schedule does not run
      if (await enqueue(c, { key: `${s.id}:${new Date(s.next_due_at).toISOString()}`, class: s.job_class, payload: { schedule: s.id }, dueAt: now, fairnessKey: s.job_class })) res.scheduled++;
      let next = new Date(s.next_due_at).getTime() + cadence * 1000;
      while (next <= now.getTime()) next += cadence * 1000; // bounded catch-up: one run per schedule per tick
      await c.query(`update ov.schedules set next_due_at = $2 where id = $1`, [s.id, new Date(next)]);
    }
    // A source without a recorded interval gets one, whatever left it without (a new integration, an earlier version).
    await requestSchedules(c, now);
    // A reader that had nothing to read is due once discovery has something for it.
    await wakeHeld(c, now);
    // Open work judged by an earlier version of the seller rule is judged again by the current one.
    await requestRecheck(c, now);
    // What was kept from public pages under an earlier evidence rule is read again under the current one.
    await requestEvidenceRecheck(c, now);
    // Every active source has a future discovery job.
    const sources = await all(c, `select id, family, channel, account_id, next_run_at from ov.sources where active and (next_run_at is null or next_run_at <= $1::timestamptz + interval '1 day')`, [now]);
    for (const s of sources) {
      const due = s.next_run_at ? new Date(s.next_run_at) : now;
      const job = { class: "discover", payload: { sourceId: s.id, family: s.family, channel: s.channel, accountId: s.account_id }, fairnessKey: `discover:${s.channel ?? s.family}` };
      if (await enqueue(c, { ...job, key: `discover:${s.id}:${due.toISOString()}`, dueAt: due })) res.discovery++;
      // The job of this due time is over and left the source on it (its first read ran before its interval was
      // recorded and the interval came at that very instant, or a job was cancelled). The due time's key is spent, so
      // without this no later pulse could queue the source again and it would stay silent while shown as on.
      else if (
        due <= now &&
        (await one(
          c,
          `select 1 from ov.sources s where s.id = $1 and s.active and (s.next_run_at is null or s.next_run_at < $2::timestamptz + interval '1 millisecond')
             and not exists (select 1 from ov.jobs j where j.class = 'discover' and j.payload->>'sourceId' = s.id and j.state not in ('succeeded', 'dead', 'cancelled'))`,
          [s.id, due],
        )) &&
        (await enqueue(c, { ...job, key: `discover:${s.id}:${now.toISOString()}`, dueAt: now }))
      )
        res.discovery++;
    }
    // An opportunity's recheck time is a wake time: when one falls due, one selection run is queued, keyed on that due
    // time, so a row selection leaves unchanged cannot queue runs in a loop.
    const recheck = await one(c, `select min(next_check_at) as at from ov.opportunities where state in ('detected', 'scored') and next_check_at <= $1`, [now]);
    if (recheck?.at) await enqueue(c, { key: `select:recheck:${new Date(recheck.at).toISOString()}`, class: "select", payload: { via: "recheck" }, dueAt: now, fairnessKey: "select" });
    // While the owner's daily numbers are in force the day's work is looked at every hour, from midnight UTC on, so it
    // never waits for something else to be found first, and a piece that was turned away is replaced the same day (D-123).
    const daily = await one(c, `select 1 from ov.operating_choices where key = 'output.daily_min' and superseded_at is null limit 1`);
    if (daily) {
      const day = now.toISOString().slice(0, 10);
      await enqueue(c, { key: `select:day:${now.toISOString().slice(0, 13)}`, class: "select", payload: { via: "daily" }, dueAt: now, fairnessKey: "select" });
      // Sunday: what companies with the same buyers do and what their customers complain about. Monday: three big
      // campaigns for the owner to pick from.
      if (now.getUTCDay() === 0) await enqueue(c, { key: `market_study:${day}`, class: "market_study", payload: {}, dueAt: now, fairnessKey: "campaign_ideas" });
      if (now.getUTCDay() === 1) await enqueue(c, { key: `campaign_ideas:${day}`, class: "campaign_ideas", payload: {}, dueAt: now, fairnessKey: "campaign_ideas" });
    }
    res.dispatchSwept = await sweepDue(c, now, false);
    await advanceWorkOrders(c, now, choices, env);
    const batch = num(choices, "scheduler.claim_batch_size", [], now, env);
    const lease = num(choices, "jobs.lease_seconds", [], now, env);
    const monitorStaleAfter = numOrNull(choices, "monitor.incident_after_seconds", [], now, env);
    // A monitor that has never run is measured from installation, as the monitor measures a pulse that never ran
    // (migration 0010): the first pulse after a deploy raises nothing, a timer that never starts is still caught.
    const mon = await one(c, `select at from ov.heartbeats where name = 'monitor'`);
    const since = mon?.at ?? (await one(c, `select created_at from ov.env_identity where id = 1`))?.created_at ?? now;
    if (monitorStaleAfter !== null && now.getTime() - new Date(since).getTime() > monitorStaleAfter * 1000) {
      // The scheduler alerts directly when the monitor's heartbeat is missing.
      res.monitorStale = true;
      await c.query(`select ov.open_incident('monitor_missing', 'global', $1, $2)`, [{ lastMonitor: mon?.at ?? null }, now]);
    } else if (mon) {
      await c.query(`select ov.close_incident('monitor_missing', 'global', $1)`, [now]);
    }
    const jobs = await claim(c, now, batch, lease);
    // The pulse log the weekly tuning reads (gaps between pulses, pulses that found nothing due), with the jobs this
    // cycle claimed and the lease it gave each, so the results they store trace back to this cycle. A paused pulse is
    // not logged: a deliberate pause must not read as idle pulses.
    await c.query(`insert into ov.pulse_log (at, via, claimed, jobs) values ($1, $2, $3, $4)`, [now, via, jobs.length, JSON.stringify(jobs.map((j) => ({ id: j.id, lease: j.lease_no })))]);
    // Unattended operation, once the records prove it, is recorded with its evidence before the log it was read from
    // is pruned. A failure to record it never costs the cycle: it is tried again at the next one.
    await c.query("savepoint unattended_proof");
    try {
      await recordUnattendedProof(c);
      await c.query("release savepoint unattended_proof");
    } catch (e) {
      await c.query("rollback to savepoint unattended_proof");
      deps.log("unattended_proof_not_recorded", { error: e instanceof Error ? e.message : String(e) });
    }
    return jobs;
  });
  res.claimed = claimed.length;
  for (const j of claimed) await deps.executor.start(j.id, j.lease_no);
  return res;
}

/**
 * Actions whose time has come get a dispatch job, unique per action and dispatch evaluation: overlapping pulses
 * produce one job, and an action held or deferred earlier gets a fresh job when it is due again. A stop of spend on a
 * managed campaign (after a revocation, a cap breach or waste) is marked as one, so no pause holds it (D-036).
 */
async function sweepDue(c: pg.PoolClient, now: Date, onlyStops: boolean): Promise<number> {
  const stop = `(kind in ('paid_pause', 'paid_reduce') and spend_effect = 'reduce_or_stop')`;
  const ready = await all(c, `select id, channel, account_id, dispatch_seq, ${stop} as stop from ov.actions where state in ('eligible', 'scheduled', 'deferred') and wake_at <= $1 ${onlyStops ? `and ${stop}` : ""} order by wake_at limit 500`, [now]);
  let n = 0;
  for (const a of ready) {
    if (await enqueue(c, { key: `dispatch:${a.id}:${a.dispatch_seq}`, class: "dispatch", payload: { actionId: a.id, seq: a.dispatch_seq, channel: a.channel, accountId: a.account_id, ...(a.stop ? { stop: true } : {}) }, dueAt: now, fairnessKey: `dispatch:${a.channel}` })) n++;
  }
  return n;
}

/**
 * Whether a call from the host's scheduler is a pulse. The deploy command may register the host's scheduler at the
 * host's minimum interval and record that as the setting `scheduler.registered_pulse_seconds`, so a tuned interval
 * takes effect without a redeploy: a call that comes sooner than the recorded interval (less half a registered
 * period, for the host's jitter) does nothing. With no such setting, or a registration no faster than the recorded
 * interval, every call is a pulse.
 */
export async function pulseDue(deps: Deps): Promise<{ due: true } | { due: false; nextInSeconds: number }> {
  const now = deps.clock.now();
  return deps.db.tx("ov_app", async (c) => {
    const reg = await one(c, `select value from ov.settings where key = 'scheduler.registered_pulse_seconds'`);
    const registered = reg ? Number(reg.value) : NaN;
    if (!Number.isFinite(registered) || registered <= 0) return { due: true as const };
    const interval = numOrNull(await loadChoices(c), "scheduler.pulse_interval_seconds", [], now, envClass(deps));
    if (interval === null || registered >= interval) return { due: true as const };
    const last = await one(c, `select max(at) as at from ov.pulse_log where via = 'pulse'`);
    if (!last?.at) return { due: true as const };
    const elapsed = (now.getTime() - new Date(last.at).getTime()) / 1000;
    return elapsed >= interval - registered / 2 ? { due: true as const } : { due: false as const, nextInSeconds: Math.ceil(interval - elapsed) };
  });
}
