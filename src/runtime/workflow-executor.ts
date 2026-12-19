/**
 * Starts one durable run per claimed job. The start key is the job and its lease number, so an overlapping or
 * repeated pulse that claims nothing new cannot start a second run for the same lease.
 */
import { start } from "workflow/api";
import { HookConflictError } from "workflow/errors";
import type { Executor } from "../engine/deps";
import { runJobWorkflow } from "../workflows/run-job";

export const workflowExecutor: Executor = {
  async start(jobId: string, leaseNo: number) {
    try {
      await start(runJobWorkflow, [jobId, leaseNo], { hook: { token: `ov-job:${jobId}:${leaseNo}` } });
    } catch (e) {
      if (!HookConflictError.is(e)) throw e; // already started for this lease
    }
  },
};
