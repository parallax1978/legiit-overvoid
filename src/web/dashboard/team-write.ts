/**
 * What a person can change about a team task from the dashboard: who has it and whether it is done. What the task
 * says is Overvoid's and cannot be changed here (the database refuses it as well, migration 0053). Anyone with a
 * working role may take, finish, dismiss or reopen a task; a viewer cannot. Nothing here contacts anyone.
 */
import { z } from "zod";
import type pg from "pg";
import type { Db } from "../../db/pool";
import { one } from "../../db/pool";
import type { Role } from "../../core/types";
import { requireRole, webTx, type WebSession } from "../session";
import { InvalidInput } from "./write";

/** The roles the database lets change a task (trigger web_guard on ov.team_tasks). The owner holds them all. */
export const TASK_ROLES: ReadonlyArray<Role> = ["reviewer", "operator", "instruction_editor", "purchase_approver"];

const parse = <T>(schema: z.ZodType<T>, v: unknown): T => {
  const r = schema.safeParse(v);
  if (!r.success) throw new InvalidInput(r.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; "));
  return r.data;
};
const audit = (c: pg.PoolClient, s: WebSession, action: string, subject: string, detail: unknown) => c.query(`insert into ov.audit_log (actor, action, subject, detail) values ($1, $2, $3, $4)`, [s.userId, action, subject, detail ?? {}]);

type Row = { id: string; key: string; title: string; state: string; assignee: string | null; verification: { withdrawn?: boolean } | null };
const TaskId = z.object({ taskId: z.string().uuid() });
const task = async (c: pg.PoolClient, id: string): Promise<Row> => {
  const t = await one<Row>(c, `select id, key, title, state, assignee, verification from ov.team_tasks where id = $1 for update`, [id]);
  if (!t) throw new InvalidInput("that task no longer exists; reload the page");
  return t;
};

export interface TaskChange {
  title: string;
  state: string;
  assignee: string | null;
}

const AssignInput = TaskId.extend({ assignee: z.string().trim().max(120, "a name can be at most 120 characters") });

/**
 * Hand a task to a named person, or take it back with an empty name. The name is free text; when it is the name of
 * exactly one active member of Overvoid, the task is linked to that member as well.
 */
export async function assignTask(db: Db, s0: WebSession | null, input: unknown, now: Date): Promise<TaskChange> {
  const s = requireRole(s0, TASK_ROLES);
  const i = parse(AssignInput, input);
  return webTx(db, s, async (c) => {
    const t = await task(c, i.taskId);
    if (t.state !== "open" && t.state !== "assigned") throw new InvalidInput("this task is finished; reopen it before handing it to someone");
    const name = i.assignee || null;
    const members = name ? (await c.query<{ id: string }>(`select id from ov.users where active and lower(display_name) = lower($1)`, [name])).rows : [];
    const member = members.length === 1 ? members[0]!.id : null;
    const state = name ? "assigned" : "open";
    await c.query(`update ov.team_tasks set assignee = $2, assignee_user = $3, state = $4, updated_at = $5 where id = $1`, [t.id, name, member, state, now]);
    await audit(c, s, name ? "team_task.assign" : "team_task.unassign", t.id, { key: t.key, assignee: name, member });
    return { title: t.title, state, assignee: name };
  });
}

/** Mark a task done. Overvoid then checks it by itself where it can (the team-tasks job), and says what it found. */
export async function completeTask(db: Db, s0: WebSession | null, input: unknown, now: Date): Promise<TaskChange> {
  const s = requireRole(s0, TASK_ROLES);
  const i = parse(TaskId, input);
  return webTx(db, s, async (c) => {
    const t = await task(c, i.taskId);
    if (t.state !== "open" && t.state !== "assigned") throw new InvalidInput(t.state === "dismissed" ? "this task was dismissed; reopen it first" : "this task is already marked done");
    await c.query(`update ov.team_tasks set state = 'done', completed_by = $2, completed_at = $3, updated_at = $3 where id = $1`, [t.id, s.userId, now]);
    await audit(c, s, "team_task.done", t.id, { key: t.key });
    return { title: t.title, state: "done", assignee: t.assignee };
  });
}

/** Set a task aside. Overvoid does not ask for the same thing again. */
export async function dismissTask(db: Db, s0: WebSession | null, input: unknown, now: Date): Promise<TaskChange> {
  const s = requireRole(s0, TASK_ROLES);
  const i = parse(TaskId, input);
  return webTx(db, s, async (c) => {
    const t = await task(c, i.taskId);
    if (t.state === "dismissed") throw new InvalidInput("this task is already dismissed");
    if (t.state === "verified") throw new InvalidInput("Overvoid has checked that this task is done; there is nothing to dismiss");
    await c.query(`update ov.team_tasks set state = 'dismissed', completed_by = $2, completed_at = $3, updated_at = $3 where id = $1`, [t.id, s.userId, now]);
    await audit(c, s, "team_task.dismiss", t.id, { key: t.key, from: t.state });
    return { title: t.title, state: "dismissed", assignee: t.assignee };
  });
}

/** Put a task a person marked done or dismissed back on the list, with whoever had it. */
export async function reopenTask(db: Db, s0: WebSession | null, input: unknown, now: Date): Promise<TaskChange> {
  const s = requireRole(s0, TASK_ROLES);
  const i = parse(TaskId, input);
  return webTx(db, s, async (c) => {
    const t = await task(c, i.taskId);
    if (t.state === "open" || t.state === "assigned") throw new InvalidInput("this task is already open");
    if (t.state === "verified") throw new InvalidInput("Overvoid has checked that this task is done. If the need returns, it writes a new task");
    if (t.state === "dismissed" && t.verification?.withdrawn === true) throw new InvalidInput("Overvoid withdrew this task because nothing waits for it any more. If the need returns, it writes a new task");
    const state = t.assignee ? "assigned" : "open";
    await c.query(`update ov.team_tasks set state = $2, completed_by = null, completed_at = null, updated_at = $3 where id = $1`, [t.id, state, now]);
    await audit(c, s, "team_task.reopen", t.id, { key: t.key, from: t.state });
    return { title: t.title, state, assignee: t.assignee };
  });
}
