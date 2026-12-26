/**
 * Exceptions are sent once, with what was tried and what happens if nobody answers.
 * Repeats are consolidated into the open entry.
 */
import type pg from "pg";
import { one } from "../db/pool";

/**
 * Kinds that are written down and shown in the dashboard and send no alert (D-101). A support request, a dispute or a
 * question about selling that arrives in a marketing conversation is routed to support and needs nothing from the
 * owner; there is one per conversation, so the first read of an account's mentions sent an alert for each (eight in
 * seven minutes on 26 December 2026, when X was first read).
 */
const ON_RECORD_ONLY: ReadonlySet<string> = new Set(["support_routing"]);

export async function openException(c: pg.PoolClient, e: { kind: string; scope: string; summary: string; tried: string[]; ifNoAnswer: string; smallestFix: string | null }): Promise<{ id: string; isNew: boolean }> {
  const existing = await one(c, `select id from ov.exceptions where kind = $1 and scope = $2 and state = 'open'`, [e.kind, e.scope]);
  if (existing) return { id: existing.id, isNew: false };
  const row = await one(c, `insert into ov.exceptions (kind, scope, summary, tried, if_no_answer, smallest_fix) values ($1, $2, $3, $4, $5, $6) on conflict do nothing returning id`, [e.kind, e.scope, e.summary, JSON.stringify(e.tried), e.ifNoAnswer, e.smallestFix]);
  if (!row) return { id: (await one(c, `select id from ov.exceptions where kind = $1 and scope = $2 and state = 'open'`, [e.kind, e.scope]))!.id, isNew: false };
  // One alert per exception to each active destination, except the kinds that are on record for the team only.
  if (!ON_RECORD_ONLY.has(e.kind)) await c.query(`insert into ov.alert_outbox (exception_id, destination, payload) select $1, d.id, $2 from ov.alert_destinations d where d.active`, [row.id, { kind: "exception", exceptionKind: e.kind, scope: e.scope, summary: e.summary, tried: e.tried, ifNoAnswer: e.ifNoAnswer, smallestFix: e.smallestFix }]);
  return { id: row.id, isNew: true };
}

export async function resolveException(c: pg.PoolClient, kind: string, scope: string, at: Date): Promise<void> {
  await c.query(`update ov.exceptions set state = 'resolved', resolved_at = $3 where kind = $1 and scope = $2 and state = 'open'`, [kind, scope, at]);
}

/**
 * The scopes under which work records that it waits for a tested model: one per refusal that means "no model may take
 * this" (RoleRefused in src/roles/harness.ts), written by production and by dispatch.
 */
export const MODEL_WAIT_SCOPES: readonly string[] = ["no_model", "no_model_choice", "not_certified", "no_qualified_model"].map((code) => `capability:${code}`);

/**
 * A model has just passed its test for a kind of work: the record that work waited for a tested model is closed.
 * Work that still cannot go on (another kind of work has no model yet, or a harder task needs a stronger one) records
 * it again at its next attempt, with what is missing then, so the record never outlives its cause.
 */
export async function resolveModelWaits(c: pg.PoolClient, capability: string, at: Date): Promise<void> {
  await c.query(`update ov.exceptions set state = 'resolved', resolved_at = $2 where kind = 'capability' and state = 'open' and scope = any($1)`, [[...MODEL_WAIT_SCOPES, `capability:${capability}`], at]);
}
