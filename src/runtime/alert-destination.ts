/**
 * The host's OV_ALERT_URL is the one place the alert destination is entered. The scheduler's own alert path reads it
 * there, because it has to work with the database down; every pulse copies it to the database's vault when it changed,
 * so the independent monitor and the daily summary use the same destination (migration 0051). A failure here is logged
 * without the address and never stops the pulse.
 */
import type { Db } from "../db/pool";
import { one } from "../db/pool";
import { jsonLog } from "./production";

export async function syncAlertDestination(db: Db, url: string | undefined): Promise<"set" | "unchanged" | "no_vault" | "failed" | "none"> {
  const value = url?.trim();
  if (!value) return "none";
  try {
    const r = await db.tx("ov_app", (c) => one<{ r: "set" | "unchanged" | "no_vault" }>(c, `select ov.sync_alert_destination($1) as r`, [value]));
    if (r!.r === "set") jsonLog("alert_destination_set", {});
    return r!.r;
  } catch (e) {
    jsonLog("alert_destination_failed", { code: (e as { code?: string }).code ?? (e as Error).name });
    return "failed";
  }
}
