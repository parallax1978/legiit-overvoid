/**
 * What a strategy job that was put off waits for, and what ends the wait early.
 *
 * A job of class `strategy` or `campaign_plan` that cannot go on is put off with one of these wake conditions and looks
 * again by itself a few pulses later. Nothing here asks a model.
 */
import type pg from "pg";
import { one } from "../../db/pool";
import { EVIDENCE_RULE } from "../../families/evidence";
import { OUTDATED_FINDING, pageKinds } from "../evidence-rule";

/** Waits for a model that has passed the private check for this work: the model check is what ends this wait. */
export const WAKE_MODEL = "capability";
/**
 * Waits for the model provider itself, which refused the account or could not be reached. No model behind it would
 * answer, so the model check cannot end this wait: only the provider answering does.
 */
export const WAKE_PROVIDER = "provider";
/** A scheduled strategy run waits for earlier findings to be read again under the current evidence rule. */
export const WAKE_EVIDENCE = "evidence";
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
