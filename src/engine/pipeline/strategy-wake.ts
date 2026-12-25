/**
 * What a strategy job that was put off waits for, and what ends the wait early.
 *
 * A job of class `strategy` or `campaign_plan` that cannot go on is put off with one of these wake conditions and looks
 * again by itself a few pulses later. Nothing here asks a model.
 */
import type pg from "pg";
import { one } from "../../db/pool";
import type { Deps } from "../deps";
import { EVIDENCE_RULE } from "../../families/evidence";
import { OUTDATED_FINDING, pageKinds } from "../evidence-rule";
import { LANES } from "../../families/search-plan";

/** Waits for a model that has passed the private check for this work: the model check is what ends this wait. */
export const WAKE_MODEL = "capability";
/**
 * Waits for the model provider itself, which refused the account or could not be reached. No model behind it would
 * answer, so the model check cannot end this wait: only the provider answering does.
 */
export const WAKE_PROVIDER = "provider";
/** A scheduled strategy run waits for earlier findings to be read again under the current evidence rule. */
export const WAKE_EVIDENCE = "evidence";
/** A scheduled strategy run waits for research already found to be read (researchBeingRead). */
export const WAKE_RESEARCH = "research";
/** The reader of what buyers say in their own words: the pages the demand searches find go to it. */
export const BUYER_READER = LANES.demand.reader;
/**
 * How the recorded reason of a job begins when the model provider did not take its call. Such a wait ends on either
 * wake above, by what stopped the call, so a screen tells it from a wait for a tested model by these words.
 */
export const PROVIDER_SILENT = "the model provider did not answer.";

/**
 * Findings kept from public pages under an earlier evidence rule that the re-reading has not tried yet: never
 * attempted, or waiting for a tested reader. A finding whose page could not be loaded has been tried (the re-reading
 * records the try on it) and is not counted: it does not stand until it is read, like any finding that does not stand,
 * and what a strategy is written from leaves it out.
 */
export async function stillToRead(c: pg.PoolClient): Promise<number> {
  const row = await one<{ n: number }>(
    c,
    `select count(*)::int as n from ov.findings f join ov.sources s on s.id = f.source_id where ${OUTDATED_FINDING} and (f.meta->'evidenceRecheck'->>'tries') is null`,
    [EVIDENCE_RULE, pageKinds()],
  );
  return Number(row?.n ?? 0);
}

/**
 * Called when a re-reading run ends. With nothing left untried, a scheduled strategy run that was put off to wait for
 * the reading is due now: it starts at the next pulse and not at its own next look. Returns how many runs were made
 * due. While something is still untried it changes nothing.
 */
export async function wakeStrategyAfterRereading(c: pg.PoolClient, now: Date): Promise<number> {
  if ((await stillToRead(c)) > 0) return 0;
  const r = await c.query(`update ov.jobs set due_at = $1 where class = 'strategy' and state = 'deferred' and wake_condition = $2 and due_at > $1`, [now, WAKE_EVIDENCE]);
  return r.rowCount ?? 0;
}

/**
 * The buyers' reader is working through what was found for it: one of its runs is under way, or a run that only goes
 * through the pages found earlier (discover.ts, payload `foundOnly`) or through statements saved earlier
 * (`pendingOnly`) is due. The reader's own scheduled run counts while it is under way: it reads found pages too, and
 * ends by queuing the run that goes on with them. `$1` is now. Shared with the model check's hold (strategy-first.ts).
 */
export const READING_RESEARCH = `
  select 1 from ov.jobs e join ov.sources rs on rs.id = e.payload->>'sourceId'
   where e.class = 'discover' and rs.kind = '${BUYER_READER}'
     and (e.state = 'running'
       or ((e.payload->>'foundOnly' = 'true' or e.payload->>'pendingOnly' = 'true') and e.state in ('queued', 'deferred') and e.due_at <= $1))`;

/**
 * Research found for the buyers' readers that is not worked through yet: pages not tried yet (reader switched on),
 * and pages already fetched whose statements have not been taken out yet (saved signals). A page that could not be
 * loaded is not counted: it is tried again at the reader's own look (found-pages.ts), and is not waited for.
 */
export async function researchUnread(c: pg.PoolClient): Promise<number> {
  const row = await one<{ n: number }>(
    c,
    `select (select count(*) from ov.found_pages p join ov.sources s on s.id = p.source_id where s.kind = $1 and s.active and p.read_at is null and p.attempts = 0)::int
          + (select count(*) from ov.signals g join ov.sources s on s.id = g.source_id where s.kind = $1 and s.active and g.extraction in ('pending', 'claimed'))::int as n`,
    [BUYER_READER],
  );
  return Number(row?.n ?? 0);
}

/**
 * Research already found that is being read: what `researchUnread` counts, while the buyers' reader is working through
 * it. Zero when it is not (nothing can be fetched, the reader is switched off, its run died, no model may read): what
 * nobody is reading is not waited for.
 */
export async function researchBeingRead(c: pg.PoolClient, now: Date): Promise<number> {
  return (await one(c, READING_RESEARCH, [now])) ? researchUnread(c) : 0;
}

/**
 * Called when the buyers' reader has worked through the last of what was found for it. A scheduled strategy run that
 * was put off to wait for that reading is due now. Returns how many runs were made due.
 */
export async function wakeStrategyAfterResearch(c: pg.PoolClient, now: Date): Promise<number> {
  const r = await c.query(`update ov.jobs set due_at = $1 where class = 'strategy' and state = 'deferred' and wake_condition = $2 and due_at > $1`, [now, WAKE_RESEARCH]);
  return r.rowCount ?? 0;
}

/** How long a strategy run waits for the provider to say its balance before going on without knowing it. */
const BALANCE_READ_MS = 10_000;

/** The model provider's prepaid credit now, in dollars. Null when it cannot be read in time: unknown is not empty. */
export async function creditBalanceUsd(deps: Deps): Promise<number | null> {
  const model = deps.model;
  if (!model?.credits) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), BALANCE_READ_MS);
    });
    const b = await Promise.race([model.credits(), late]);
    return b && b.currency.toUpperCase() === "USD" ? b.amountMinor / 100 : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The reader's recent work: its live readings of the last day say what a reading costs now. */
const READING_COST_HOURS = 24;

/**
 * What reading `pages` more found pages before the strategy would cost, and what the strategy's own calls cost, both
 * from recorded runs and nothing else.
 *
 * A reading is counted at the average recorded cost of a live reading in the last day, on the dearest reader in use.
 * A long page goes to the reader tested for demanding work, most found pages are long, and that reader costs many
 * times the routine one (production, 2026-12-25: $0.0146 a page against $0.0008), so the dearer average is the one
 * that says what a backlog costs. The strategy's own work is the marketing lead's call and one campaign plan, each at
 * its dearest recorded average, test answers included (before the first strategy only the test has asked them).
 * Null when one of the three has no recorded cost: nothing is assumed, and the run waits as it would have.
 */
export async function costOfReadingFirst(c: pg.PoolClient, pages: number, now: Date): Promise<{ readingUsd: number; ownUsd: number } | null> {
  const dearestAverage = async (role: string, live: boolean): Promise<number | null> => {
    const r = await one<{ usd: number | null }>(
      c,
      `select max(a)::float8 as usd from (
         select avg(cost_usd) as a from ov.role_runs
          where role_id = $1 and status = 'ok' and cost_usd is not null and ($2::timestamptz is null or (purpose = 'live' and created_at > $2))
          group by coalesce(served_model_id, model_id)) x`,
      [role, live ? new Date(now.getTime() - READING_COST_HOURS * 3_600_000) : null],
    );
    return r?.usd ?? null;
  };
  const page = await dearestAverage("extractor", true);
  const lead = await dearestAverage("cmo", false);
  const plan = await dearestAverage("planner", false);
  if (page === null || lead === null || plan === null) return null;
  return { readingUsd: pages * page, ownUsd: lead + plan };
}
