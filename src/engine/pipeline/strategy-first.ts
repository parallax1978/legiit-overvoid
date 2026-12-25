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
 *
 * The reader's own test is the one exception to waiting (2026-12-25, from production). A strategy run that has put
 * itself off until earlier findings are read again, or until found research is read, is about to run: every test but
 * the reader's waits for it for as long as it waits, whether or not a reading run is under way at that moment. The
 * first release held them only while a reading run was running or due. In production the re-reading then left 56
 * findings for a reader tested for demanding work, no reading run was under way, and the next model check would have
 * begun the copywriting test, which comes before the reader's remaining candidates and would have used the credit
 * the strategy needed, while the one test the strategy was waiting for stood behind it. The reader's test keeps the
 * first rule (it waits only while a reading run is under way), so it runs in between and gives the re-reading its
 * reader. One case ends the wait: the reader's test has no candidate left to try and no model is tested for
 * demanding reading, so nothing more can come of waiting.
 */
import type pg from "pg";
import type { Deps } from "../deps";
import { one, type DbRole } from "../../db/pool";
import { PAUSED } from "../jobs";
import { refusalBeforeCall } from "../../roles/harness";
import { ROLE_SPECS } from "../../roles/specs";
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

/** The capability whose test gives the strategy's evidence its reader. */
const READER_CAPABILITY = ROLE_SPECS.extractor.capability;

/** A strategy run that has put itself off until its evidence is read: what it waits for, or null. */
const AWAITS_READING = `
  select j.wake_condition as wake from ov.jobs j
   where j.class = 'strategy' and j.state = 'deferred' and not (${PAUSED}) and j.wake_condition in ('${WAKE_EVIDENCE}', '${WAKE_RESEARCH}')
   order by (j.wake_condition = '${WAKE_RESEARCH}') desc limit 1`;

/**
 * Why a model test waits for strategy work, or null when it need not. `capability` is the test asking, and
 * `readerTestOpen` says whether the reader's own test still has a candidate to try (the model check knows).
 */
export async function strategyWorkFirst(deps: Deps, tx: <T>(role: DbRole, fn: (c: pg.PoolClient) => Promise<T>) => Promise<T>, now: Date, capability?: string, readerTestOpen = false): Promise<string | null> {
  let waiting = await tx("ov_app", (c) => strategyWorkWaiting(c, now));
  if (!waiting && capability !== READER_CAPABILITY) {
    const wake = (await tx("ov_app", (c) => one<{ wake: string }>(c, AWAITS_READING)))?.wake ?? null;
    // Found research is waited for at most one strategy interval, so this ends by itself. Earlier findings wait for
    // the re-reading or for a reader tested for demanding work: that can still come while the reader's test is open,
    // and has come when such a reader is tested (the re-reading takes them up at the strategy run's next look).
    if (wake === WAKE_RESEARCH) waiting = true;
    else if (wake === WAKE_EVIDENCE) waiting = readerTestOpen || !(await refusalBeforeCall(deps, "extractor", "demanding"));
  }
  if (!waiting) return null;
  for (const role of STRATEGY_ROLES) if (await refusalBeforeCall(deps, role)) return null;
  return STRATEGY_FIRST;
}
