/**
 * Recovery route (plan section 11): the database monitor calls it when the pulse is late. It runs the same claim
 * logic with the same duplicate-prevention keys as the pulse, so recovery can never create a second publisher.
 */
import { tick } from "../../../engine/tick";
import { runtime } from "../../../runtime/wiring";
import { workflowExecutor } from "../../../runtime/workflow-executor";
import { bearerMatches } from "../../../runtime/bearer";
import { jsonLog } from "../../../runtime/production";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request): Promise<Response> {
  if (!bearerMatches(req, process.env.OV_RECOVERY_TOKEN)) return new Response("unauthorized", { status: 401 });
  const deps = await runtime(workflowExecutor);
  const r = await tick(deps, "recovery");
  jsonLog("recovery", { ...r });
  return Response.json({ ok: true, ...r });
}
