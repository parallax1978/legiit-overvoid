/**
 * Runs one claimed job. Production calls this inside one short durable step with automatic retry disabled;
 * the simulation calls it from the in-process executor. Both paths run the same handler code.
 */
import type pg from "pg";
import type { Deps } from "./deps";
import { envClass } from "./deps";
import { assertLease, finish, LeaseLost, type JobOutcome, type JobRow } from "./jobs";
import type { DbRole } from "../db/pool";
import { one } from "../db/pool";
import { loadChoices, numOrNull } from "./choices";
import { backoffSeconds } from "../core/recovery";
import { redact } from "../core/redact";

export interface JobCtx {
  deps: Deps;
  job: JobRow;
  leaseNo: number;
  now: Date;
  /** Transaction fenced on this run's lease. */
  tx<T>(role: DbRole, fn: (c: pg.PoolClient) => Promise<T>): Promise<T>;
  usage: { events: number; inputTokens: number; outputTokens: number; providerCalls: number; renderSeconds: number };
}

/**
 * A handler, optionally with `onDead`: what the job leaves behind when it runs out of attempts, run in the same
 * transaction that marks the job dead, so no record it claimed is left waiting with no job behind it.
 */
export type Handler = ((ctx: JobCtx) => Promise<JobOutcome>) & { onDead?: (c: pg.PoolClient, job: JobRow, error: string, now: Date, env: "production" | "other") => Promise<void> };

/** `executor` names what actually runs the job: the durable step in production, the in-process executor elsewhere. */
export async function runJob(deps: Deps, handlers: Record<string, Handler>, jobId: string, leaseNo: number, executor: "durable" | "in_process" = "in_process"): Promise<{ ran: boolean; outcome?: JobOutcome["kind"] }> {
  const now = deps.clock.now();
  const job = await deps.db.tx("ov_app", (c) => one<JobRow>(c, `select * from ov.jobs where id = $1`, [jobId]));
  if (!job || job.state !== "running" || job.lease_no !== leaseNo) return { ran: false };
  const run = await deps.db.tx("ov_app", (c) => one<{ id: string }>(c, `insert into ov.job_runs (job_id, lease_no, started_at, executor) values ($1, $2, $3, $4) returning id`, [jobId, leaseNo, now, executor]));
  const ctx: JobCtx = {
    deps,
    job,
    leaseNo,
    now,
    usage: { events: 0, inputTokens: 0, outputTokens: 0, providerCalls: 0, renderSeconds: 0 },
    tx: (role, fn) =>
      deps.db.tx(role, async (c) => {
        await assertLease(c, jobId, leaseNo);
        return fn(c);
      }),
  };
  const handler = handlers[job.class];
  let outcome: JobOutcome;
  try {
    if (!handler) outcome = { kind: "dead", error: `no handler for job class ${job.class}` };
    else outcome = await handler(ctx);
  } catch (e) {
    if (e instanceof LeaseLost) return { ran: true };
    outcome = await genericFailure(deps, job, e as Error);
  }
  await deps.db.tx("ov_app", async (c) => {
    const finished = await finish(c, jobId, leaseNo, deps.clock.now(), outcome);
    if (finished && outcome.kind === "dead" && handler?.onDead) await handler.onDead(c, job, outcome.error, deps.clock.now(), envClass(deps));
    await c.query(`update ov.job_runs set finished_at = $2, outcome = $3, error = $4, usage = $5 where id = $1`, [run!.id, deps.clock.now(), outcome.kind, "error" in outcome ? outcome.error : null, ctx.usage]);
  });
  return { ran: true, outcome: outcome.kind };
}

async function genericFailure(deps: Deps, job: JobRow, e: Error): Promise<JobOutcome> {
  // A thrown error can carry what the code that threw it had in hand (a URL with a token, a header): it is stored,
  // shown on the dead-letter list and logged only with credentials removed.
  const message = redact(String(e?.message ?? e));
  deps.log("job_error", { job: job.key, error: message });
  const env = envClass(deps);
  const now = deps.clock.now();
  const choices = await deps.db.tx("ov_app", (c) => loadChoices(c));
  const max = numOrNull(choices, "jobs.max_attempts", [`job_class:${job.class}`], now, env);
  const base = numOrNull(choices, "jobs.retry_base_seconds", [`job_class:${job.class}`], now, env);
  const cap = numOrNull(choices, "jobs.retry_cap_seconds", [`job_class:${job.class}`], now, env);
  if (max === null || base === null || cap === null) return { kind: "dead", error: `${message} (no retry operating choice recorded)` };
  if (job.attempts >= max) return { kind: "dead", error: message };
  return { kind: "retry", afterSeconds: backoffSeconds(job.attempts, base, cap, deps.random), error: message };
}
