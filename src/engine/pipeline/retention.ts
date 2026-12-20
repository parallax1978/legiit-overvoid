/**
 * Data retention (OD-20, plan section 7: "raw data is kept only as long as a documented rule or analysis needs it").
 * A daily pass applies the two recorded retention choices:
 * - retention.raw_events_days: a raw tracking or redirect event older than this keeps its id (de-duplication and the
 *   visit derived from it) and loses its payload. Visits, outcomes and daily metrics derived from it stay.
 * - retention.raw_text_days: the body of an inbound reply older than this is emptied. Its classification (the extracted
 *   fields every later decision reads), the conversation, suppression and audit records stay.
 * Without a recorded choice nothing is pruned for that kind: deleting data needs a basis as much as keeping it does.
 * Audit records, suppressions and contact data are never touched here.
 */
import type { Handler } from "../runner";
import { envClass } from "../deps";
import { loadChoices, numOrNull } from "../choices";

const DAY = 86_400_000;
/** Rows per statement, so a first pass over a large backlog stays inside the job's lease; the rest goes next run. */
const BATCH = 5_000;

export const retentionHandler: Handler = async (ctx) => {
  const { deps } = ctx;
  const now = deps.clock.now();
  const env = envClass(deps);
  const result = await ctx.tx("ov_app", async (c) => {
    const choices = await loadChoices(c);
    const eventsDays = numOrNull(choices, "retention.raw_events_days", ["global"], now, env);
    const textDays = numOrNull(choices, "retention.raw_text_days", ["global"], now, env);
    const out: Record<string, unknown> = {};
    if (eventsDays !== null && eventsDays > 0) {
      const before = new Date(now.getTime() - eventsDays * DAY);
      const r = await c.query(
        `update ov.events_raw set payload = jsonb_build_object('pruned', true, 'prunedAt', $2::text, 'rule', 'retention.raw_events_days')
          where id in (select id from ov.events_raw where received_at < $1 and not (payload ? 'pruned') order by received_at limit $3)`,
        [before, now.toISOString(), BATCH],
      );
      out.rawEventsPruned = r.rowCount ?? 0;
      out.rawEventsBefore = before.toISOString();
    } else out.rawEvents = "no recorded retention.raw_events_days: nothing pruned";
    if (textDays !== null && textDays > 0) {
      const before = new Date(now.getTime() - textDays * DAY);
      const r = await c.query(
        `update ov.inbound_messages set body = ''
          where id in (select id from ov.inbound_messages where received_at < $1 and body <> '' order by received_at limit $2)`,
        [before, BATCH],
      );
      out.rawTextPruned = r.rowCount ?? 0;
      out.rawTextBefore = before.toISOString();
    } else out.rawText = "no recorded retention.raw_text_days: nothing pruned";
    return out;
  });
  return { kind: "done", result };
};
