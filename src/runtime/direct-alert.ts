import { start } from "workflow/api";
import { HookConflictError } from "workflow/errors";
import { directAlertWorkflow, type DirectAlertKind } from "../workflows/direct-alert";
import { jsonLog } from "./production";

/** Raise the scheduler's direct alert once per condition; a run already holding the key means it was raised. */
export async function raiseDirectAlert(kind: DirectAlertKind, detail: Record<string, unknown>): Promise<"raised" | "already_open" | "failed"> {
  const pulse = Number(process.env.OV_PULSE_SECONDS);
  try {
    await start(directAlertWorkflow, [kind, detail, Number.isFinite(pulse) && pulse > 0 ? pulse : null], { hook: { token: `ov-alert:${kind}` } });
    return "raised";
  } catch (e) {
    if (HookConflictError.is(e)) return "already_open";
    jsonLog("direct_alert_failed", { kind, error: e instanceof Error ? e.message : String(e) });
    return "failed";
  }
}
