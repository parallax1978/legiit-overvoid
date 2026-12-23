/**
 * The pulse (D-005). The host scheduler calls it at the recorded interval with `Authorization: Bearer CRON_SECRET`.
 * Delivery is best-effort, so the tick is idempotent and overlap-safe; each claimed job starts one durable run.
 * A call made by hand (the deploy command's installation proof) carries the manual-pulse header and is logged as
 * manual, so it never counts as one of the scheduler's cycles.
 */
import { pulseDue, tick } from "../../../engine/tick";
import { MANUAL_PULSE_HEADER } from "../../../engine/operating-proof";
import { runtime } from "../../../runtime/wiring";
import { workflowExecutor } from "../../../runtime/workflow-executor";
import { bearerMatches } from "../../../runtime/bearer";
import { raiseDirectAlert } from "../../../runtime/direct-alert";
import { jsonLog } from "../../../runtime/production";
import { keepAlertDestination } from "../../../runtime/alert-destination";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: Request): Promise<Response> {
  if (!bearerMatches(req, process.env.CRON_SECRET)) return new Response("unauthorized", { status: 401 });
  let deps;
  try {
    deps = await runtime(workflowExecutor);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    jsonLog("tick_no_database", { message });
    await raiseDirectAlert("database_unreachable", { message });
    return Response.json({ ok: false, reason: "database_unreachable" }, { status: 503 });
  }
  const gate = await pulseDue(deps);
  if (!gate.due) return Response.json({ ok: true, skipped: "before the recorded pulse interval", nextInSeconds: gate.nextInSeconds });
  await keepAlertDestination(deps.db, (deps.settings ?? process.env).OV_ALERT_URL);
  const r = await tick(deps, req.headers.has(MANUAL_PULSE_HEADER) ? "manual" : "pulse");
  if (r.monitorStale) await raiseDirectAlert("monitor_missing", {});
  jsonLog("tick", { ...r });
  return Response.json({ ok: true, ...r });
}
