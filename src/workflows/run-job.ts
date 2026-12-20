/**
 * One claimed job runs as one short durable run (D-003). The jobs table owns attempts and leases, so the step's own
 * automatic retry is off: a provider call can never be repeated by two retry systems.
 */
import { runJob } from "../engine/runner";
import { coreHandlers } from "../engine/handlers";
import { runtime } from "../runtime/wiring";

export async function runJobWorkflow(jobId: string, leaseNo: number) {
  "use workflow";
  return await runJobStep(jobId, leaseNo);
}

async function runJobStep(jobId: string, leaseNo: number) {
  "use step";
  const deps = await runtime();
  return await runJob(deps, coreHandlers, jobId, leaseNo, "durable");
}
runJobStep.maxRetries = 0;
