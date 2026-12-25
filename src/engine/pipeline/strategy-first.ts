/**
 * Strategy work goes before further model tests (D-083).
 *
 * The marketing strategy and the plan of each campaign decide what every other piece of work is. Each asks its model
 * once, and an attempt that produced nothing is not repeated for days. The private model check is long, can be
 * stopped at any question with its answers kept, and draws on the same prepaid credit at the provider. So while a
 * strategy run or the planning of a campaign is about to ask its model, or is asking it, the model check neither
 * begins nor continues a test. It looks again at its next scheduled check.
 *
 * Two things keep this from holding a test for nothing:
 * - nothing is held while the strategy work cannot run: the marketing lead, the campaign planner or the reader of
 *   their evidence has no tested model. Those first tests are therefore never held;
 * - a job the scheduler would not take now is not waited for: one in a paused scope, one of an isolated job class, and
 *   one that set its own later time to try again because no tested model can do its work.
 *
 * One job that set its own later time is waited for all the same: one that waits for the model provider itself, which
 * refused the account (as when its credit has run out) or could not be reached. What it waits for is what a test would
 * use: while the provider takes no call a test could not run either, and when credit comes back the job asks at its
 * next look, a few pulses later. Without this a test could begin in between and spend the new credit first. The price
 * is known: if the provider keeps refusing the account for the strategy's work alone, the tests of other work wait
 * with it until the owner puts the provider right. The wait's own record says what is wrong and what to do.
 *
 * A strategy run that has put itself off until its evidence is read (earlier findings read again under the current
 * evidence rule, or research already found) is about to run too, and both waits end by themselves: when the reading
 * is done, or one strategy interval after the run was created (strategy.ts). Every test waits for such a run for as
 * long as it waits, whether or not a reading run is under way at that moment, with one exception: the test of the
 * reader itself. What the run waits for is reading, and the reader's test is what gives that reading its model, so
 * that test is never held for such a run. It is held like any other while a strategy run is running, and while one
 * waits for the provider.
 *
 * From production, 2026-12-25. The first release held every test alike, and only while a reading run was running or
 * due. The re-reading then left 56 findings for a reader tested for demanding work, and the buyers' reader was saving
 * long pages for the same reason. No reading run was under way, so the next model check would have begun the
 * copywriting test, which comes before the reader's remaining candidates, and used the credit the strategy needed,
 * while the one test everything waited for stood behind it. At the check before, that test had itself been held by a
 * re-reading run that could do nothing without it.
 */
import type pg from "pg";
import type { Deps } from "../deps";
import { one, type DbRole } from "../../db/pool";
import { PAUSED } from "../jobs";
import { refusalBeforeCall } from "../../roles/harness";
import { ROLE_SPECS } from "../../roles/specs";
import { WAKE_EVIDENCE, WAKE_PROVIDER, WAKE_RESEARCH } from "./strategy-wake";

/** What the model check reports for a test it holds. */
export const STRATEGY_FIRST = "waits for the marketing strategy and the planning of its campaigns, which go first";

/** The roles strategy work asks: the reader of its evidence, the marketing lead and the campaign planner. */
const STRATEGY_ROLES = ["extractor", "cmo", "planner"] as const;

/** The capability whose test gives the strategy's evidence its reader. */
const READER_CAPABILITY = ROLE_SPECS.extractor.capability;

/**
 * A strategy run, or the planning of a campaign that has no plan yet, that is running or about to run.
 * $1 now, $2 whether the test that asks is the reader's own.
 */
const WAITING = `
  select 1 from ov.jobs j
   where (j.class = 'strategy'
          or (j.class = 'campaign_plan' and coalesce(j.payload->>'closed', 'false') <> 'true'
              and exists (select 1 from ov.campaigns k where k.id::text = j.payload->>'campaignId' and k.state = 'proposed' and k.proposal = 'null'::jsonb)))
     and (j.state = 'running'
          or (j.state in ('queued', 'deferred') and not (${PAUSED})
              and (j.wake_condition = '${WAKE_PROVIDER}'
                   or (case when coalesce(j.wake_condition, '') in ('${WAKE_EVIDENCE}', '${WAKE_RESEARCH}') then not $2::boolean else j.due_at <= $1 end))))
   limit 1`;

/** Whether strategy work holds the test of `capability` now (no capability: any test but the reader's). */
export async function strategyWorkWaiting(c: pg.PoolClient, now: Date, capability?: string): Promise<boolean> {
  return !!(await one(c, WAITING, [now, capability === READER_CAPABILITY]));
}

/** Why the model test of `capability` waits for strategy work, or null when it need not. */
export async function strategyWorkFirst(deps: Deps, tx: <T>(role: DbRole, fn: (c: pg.PoolClient) => Promise<T>) => Promise<T>, now: Date, capability?: string): Promise<string | null> {
  if (!(await tx("ov_app", (c) => strategyWorkWaiting(c, now, capability)))) return null;
  for (const role of STRATEGY_ROLES) if (await refusalBeforeCall(deps, role)) return null;
  return STRATEGY_FIRST;
}
