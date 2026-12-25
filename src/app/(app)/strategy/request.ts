/**
 * What the Strategy screen says about the strategy job itself, read only: whether the owner's request for a fresh
 * strategy is still open, and, before the first strategy exists, what Overvoid has on record to write one from. The
 * request is written by refreshStrategy (src/web/dashboard/strategy-write.ts) as a job whose key starts with
 * "strategy:owner:" and ends with the minute it was asked for.
 */
import type pg from "pg";
import { all, one } from "../../../db/pool";

export interface StrategyRequest {
  askedAt: string;
  /**
   * waiting: in the queue, or put back to wait for something (`note` then says what, when the job recorded it).
   * working: being written now. finished: the job ended without a newer version (`note` is the reason it recorded,
   * when it recorded one). failed: the job stopped on an error.
   */
  state: "waiting" | "working" | "finished" | "failed";
  note: string | null;
}

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
/** The reasons the strategy job records as single words, as a sentence. Anything else is shown as it was recorded. */
const SKIPPED: Record<string, string> = { unchanged: "nothing it reads has changed enough since the current version" };
/** Why a finished run stored no new version: it looked and skipped, or a model answered and the answer could not be used. */
const skippedOf = (result: unknown): string | null => {
  const r = (result ?? {}) as Record<string, unknown>;
  const s = text(r.skipped);
  if (s) return SKIPPED[s] ?? s;
  return r.stored === false ? text(r.reason) : null;
};
/**
 * Why a run was put back to wait. The one reason that names roles and model ids (no configured model may take the work,
 * src/roles/harness.ts) is said in plain words; the job wakes by itself when a model qualifies. Anything else is shown
 * as it was recorded.
 */
const waitingOf = (reason: string | null): string | null => {
  if (!reason) return null;
  if (/no configured model is certified/.test(reason)) return "no model has passed its private test for strategy work yet. It starts by itself when one has";
  if (/no model provider is configured/.test(reason)) return "no AI provider is connected";
  return reason;
};
/** The minute a request was made, from its key. */
const askedIn = (key: string): number | null => {
  const m = /^strategy:owner:(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})$/.exec(key);
  const t = m ? Date.parse(`${m[1]}:00Z`) : NaN;
  return Number.isNaN(t) ? null : t;
};

/** The owner's latest request, while no version newer than it exists; null when there is nothing to show. */
export async function strategyRequest(c: pg.PoolClient): Promise<StrategyRequest | null> {
  const j = await one<{ key: string; state: string; created_at: Date; result: unknown; defer_reason: string | null }>(
    c,
    `select key, state, created_at, result, defer_reason from ov.jobs where class = 'strategy' and key like 'strategy:owner:%' and state <> 'cancelled' order by key desc limit 1`,
  );
  if (!j) return null;
  // The key holds the minute it was asked for and the row the moment it was stored: the later of the two.
  const asked = Math.max(askedIn(j.key) ?? 0, new Date(j.created_at).getTime());
  const latest = await one<{ at: Date | null }>(c, `select max(created_at) as at from ov.strategies`);
  if (latest?.at && new Date(latest.at).getTime() >= asked) return null;
  const state = j.state === "running" ? "working" : j.state === "succeeded" ? "finished" : j.state === "failed" || j.state === "dead" ? "failed" : "waiting";
  return { askedAt: new Date(asked).toISOString(), state, note: state === "finished" ? skippedOf(j.result) : j.state === "deferred" ? waitingOf(text(j.defer_reason)) : null };
}

export interface StrategyGround {
  /** Facts about Legiit's products that were checked against a page. */
  verifiedFacts: number;
  /** Statements read from public sources in which a prospective customer speaks, that still stand. */
  buyerEvidence: number;
  /** The last time the strategy job ran and wrote nothing, with the reason it recorded. */
  lastTry: { at: string; note: string | null } | null;
}

/** What is on record for a first strategy to be written from. */
export async function strategyGround(c: pg.PoolClient): Promise<StrategyGround> {
  const n = (await one<{ facts: number; evidence: number }>(
    c,
    `select (select count(*)::int from ov.facts where status = 'verified') as facts,
            (select count(*)::int from ov.findings f where f.meta->>'buyerIntent' = 'buyer' and not (f.meta ? 'withdrawn')) as evidence`,
  ))!;
  const tries = await all<{ state: string; updated_at: Date; result: unknown; defer_reason: string | null }>(
    c,
    `select state, updated_at, result, defer_reason from ov.jobs where class = 'strategy' and state in ('succeeded', 'deferred') order by updated_at desc limit 1`,
  );
  const t = tries[0];
  return { verifiedFacts: n.facts, buyerEvidence: n.evidence, lastTry: t ? { at: new Date(t.updated_at).toISOString(), note: t.state === "deferred" ? waitingOf(text(t.defer_reason)) : skippedOf(t.result) } : null };
}
