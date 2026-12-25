/**
 * Team tasks: ready-to-use assignments for people (Chris, a developer, a marketer, a writer, a designer), each written
 * once under a stable key by whatever found the need (a blocked piece of work, a ticket, the strategy, a campaign).
 * Overvoid writes what the task says; a person on the dashboard only takes it, finishes it or dismisses it. Writing a
 * task contacts nobody: it is shown on the Team tasks screen for the owner to hand out.
 */
import type pg from "pg";
import { one } from "../db/pool";
import type { EvidenceClass } from "../core/types";

export const DEPARTMENTS = ["owner", "developer", "marketer", "writer", "designer", "other"] as const;
export type Department = (typeof DEPARTMENTS)[number];
export const TASK_STATES = ["open", "assigned", "done", "verified", "dismissed"] as const;
export type TaskState = (typeof TASK_STATES)[number];

/** Everything a person needs to do the task without asking anyone. */
export interface TeamTaskBody {
  /** The problem or the opportunity, in plain words. */
  problem: string;
  /** What Overvoid saw: each line stands on its own, with a link where one exists. */
  evidence: Array<{ text: string; url?: string | null }>;
  /** Why it matters to the business. */
  importance: string;
  /** Exact steps, in order. */
  instructions: string[];
  /** Pages, documents and screens the person will need. */
  urls: Array<{ label: string; url: string }>;
  /** What will be true when it is done. */
  expected: string;
  /** How anyone can tell it is finished. */
  criteria: string[];
  /** What finishing it lets Overvoid do. */
  unlocks: string;
  /** What Overvoid keeps doing until then. */
  meanwhile: string;
}

export interface TeamTaskInput {
  /** Stable identity of the need, e.g. "ticket:relative_og_url" or "blocker:blog_publishing". One task per key. */
  key: string;
  title: string;
  department: Department;
  /** Commercial value for ranking, larger first; null when it cannot be estimated. Never shown as a result. */
  value: number | null;
  /** What the value rests on, in words (e.g. "174 pages affected", "about 2,300 search clicks a month at stake"). */
  valueBasis: string | null;
  body: TeamTaskBody;
  /** Where the need came from: {kind: "ticket"|"blocker"|"strategy"|"campaign"|"measurement", ...ids}. */
  source: Record<string, unknown>;
  /** How Overvoid can check completion itself, or null when only a person can tell: {kind, ...}. */
  verify: Record<string, unknown> | null;
  evidenceClass: EvidenceClass;
}

/** A task only a person can judge: the columns for the check and for the value's basis are never null. */
const NO_CHECK = { kind: "none" };

/**
 * Write a task once, and keep what it says current while it is open. A task a person finished, had verified or
 * dismissed is left as they left it: it is never reopened or rewritten here (a need that returns later gets a new key
 * from its caller). Returns the task's id and whether it was created now.
 */
export async function upsertTeamTask(c: pg.PoolClient, t: TeamTaskInput, now: Date): Promise<{ id: string; created: boolean }> {
  const existing = await one<{ id: string; state: TaskState }>(c, `select id, state from ov.team_tasks where key = $1`, [t.key]);
  if (existing) {
    if (existing.state === "open" || existing.state === "assigned") {
      await c.query(
        `update ov.team_tasks set title = $2, department = $3, value = $4, value_basis = $5, body = $6, source = $7, verify = $8, updated_at = $9
          where id = $1 and (title, department, value, value_basis, body, source, verify) is distinct from ($2, $3, $4::numeric, $5, $6::jsonb, $7::jsonb, $8::jsonb)`,
        [existing.id, t.title, t.department, t.value, t.valueBasis ?? "", JSON.stringify(t.body), JSON.stringify(t.source), JSON.stringify(t.verify ?? NO_CHECK), now],
      );
    }
    return { id: existing.id, created: false };
  }
  const row = await one<{ id: string }>(
    c,
    `insert into ov.team_tasks (key, title, department, value, value_basis, body, source, verify, evidence_class, created_at, updated_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10) on conflict (key) do nothing returning id`,
    [t.key, t.title, t.department, t.value, t.valueBasis ?? "", JSON.stringify(t.body), JSON.stringify(t.source), JSON.stringify(t.verify ?? NO_CHECK), t.evidenceClass, now],
  );
  if (row) return { id: row.id, created: true };
  return { id: (await one<{ id: string }>(c, `select id from ov.team_tasks where key = $1`, [t.key]))!.id, created: false };
}

/** Record what a check of a finished task found, and mark it verified when the check passed. */
export async function recordVerification(c: pg.PoolClient, id: string, result: { ok: boolean; detail: string }, now: Date): Promise<void> {
  await c.query(
    `update ov.team_tasks set verification = $2, state = case when $3 and state = 'done' then 'verified' else state end, updated_at = $4 where id = $1`,
    [id, JSON.stringify({ ...result, at: now.toISOString() }), result.ok, now],
  );
}
