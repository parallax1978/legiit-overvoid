/**
 * Strategy work goes before further model tests (D-083).
 *
 * The marketing strategy and the plan of each campaign decide what every other piece of work is. Each asks its model
 * once, and an attempt that produced nothing is not repeated for days. The private model check is long, can be
 * stopped at any question with its answers kept, and draws on the same prepaid credit at the provider. So while a
 * strategy run or the planning of a campaign is about to ask its model, or is asking it, the model check neither
 * begins nor continues a test. It looks again at its next scheduled check.
 *
 * Three things keep this from holding a test for nothing:
 * - nothing is held while the strategy work cannot run: the marketing lead, the campaign planner or the reader of
 *   their evidence has no tested model. Those first tests are therefore never held;
 * - a job the scheduler would not take now is not waited for: one in a paused scope, one of an isolated job class, and
 *   one that set its own later time to try again because no tested model can do its work;
 * - a strategy run that waits for earlier findings to be read again is waited for only while that reading is under
 *   way (its job is running or due), not between its hourly tries at pages that did not load;
 * - a strategy run that waits for research already found to be read is waited for only while the buyers' reader is
 *   going through those pages (its run is running or due). That wait ends by itself: when the last page is read, or
 *   one strategy interval after the run was created.
 *
 * One job that set its own later time is waited for all the same: one that waits for the model provider itself, which
 * refused the account (as when its credit has run out) or could not be reached. What it waits for is what a test would
 * use: while the provider takes no call a test could not run either, and when credit comes back the job asks at its
 * next look, a few pulses later. Without this a test could begin in between and spend the new credit first. The price
 * is known: if the provider keeps refusing the account for the strategy's work alone, the tests of other work wait
 * with it until the owner puts the provider right. The wait's own record says what is wrong and what to do.
 */
import type pg from "pg";
import type { Deps } from "../deps";
import { one, type DbRole } from "../../db/pool";
import { PAUSED } from "../jobs";
import { refusalBeforeCall } from "../../roles/harness";
import { READING_RESEARCH, WAKE_EVIDENCE, WAKE_PROVIDER, WAKE_RESEARCH } from "./strategy-wake";

/** What the model check reports for a test it holds. */
export const STRATEGY_FIRST = "waits for the marketing strategy and the planning of its campaigns, which go first";

/** The roles strategy work asks: the reader of its evidence, the marketing lead and the campaign planner. */
const STRATEGY_ROLES = ["extractor", "cmo", "planner"] as const;

/** A strategy run, or the planning of a campaign that has no plan yet, that is running or about to run. */
const WAITING = `
  select 1 from ov.jobs j
   where (j.class = 'strategy'
          or (j.class = 'campaign_plan' and coalesce(j.payload->>'closed', 'false') <> 'true'
              and exists (select 1 from ov.campaigns k where k.id::text = j.payload->>'campaignId' and k.state = 'proposed' and k.proposal = 'null'::jsonb)))
     and (j.state = 'running'
          or (j.state in ('queued', 'deferred') and not (${PAUSED})
              and (j.due_at <= $1
                   or j.wake_condition = '${WAKE_PROVIDER}'
                   or (j.wake_condition = '${WAKE_EVIDENCE}' and exists (
                         select 1 from ov.jobs e where e.class = 'evidence_recheck'
                            and (e.state = 'running' or (e.state in ('queued', 'deferred') and e.due_at <= $1))))
                   or (j.wake_condition = '${WAKE_RESEARCH}' and exists (${READING_RESEARCH})))))
   limit 1`;

export async function strategyWorkWaiting(c: pg.PoolClient, now: Date): Promise<boolean> {
  return !!(await one(c, WAITING, [now]));
}

/** Why a model test waits for strategy work, or null when it need not. */
export async function strategyWorkFirst(deps: Deps, tx: <T>(role: DbRole, fn: (c: pg.PoolClient) => Promise<T>) => Promise<T>, now: Date): Promise<string | null> {
  if (!(await tx("ov_app", (c) => strategyWorkWaiting(c, now)))) return null;
  for (const role of STRATEGY_ROLES) if (await refusalBeforeCall(deps, role)) return null;
  return STRATEGY_FIRST;
}
