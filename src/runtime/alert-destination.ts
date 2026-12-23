/**
 * The alert destination has one entry: the dashboard's Alerts setup (or, on an installation made before it, the
 * host's OV_ALERT_URL). Every pulse makes the other two places that need it agree with that entry: the database's
 * vault, which the independent monitor and the daily summary post from (migration 0051), and the scheduler's standby
 * copy, used when the database is down. A failure here is logged without the address and never stops the pulse.
 */
import type { Db } from "../db/pool";
import { one } from "../db/pool";
import { keepStandby } from "./alert-standby";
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

/** Whether the owner removed the destination on the dashboard (then nothing may post to it, from anywhere). */
export async function alertDestinationRemoved(db: Db): Promise<boolean> {
  return !!(await db.tx("ov_app", (c) => one(c, `select 1 from ov.integration_settings where name = 'OV_ALERT_URL' and removed`)));
}

export async function clearAlertDestination(db: Db): Promise<void> {
  const r = await db.tx("ov_app", (c) => one<{ had: boolean }>(c, `select ov.clear_alert_destination() as had`));
  if (r?.had) jsonLog("alert_destination_cleared", {});
}

/** One pulse's upkeep: database and standby copy agree with the entry in force. */
export async function keepAlertDestination(db: Db, url: string | undefined, env: Record<string, string | undefined> = process.env): Promise<void> {
  try {
    const value = url?.trim();
    if (value) {
      await syncAlertDestination(db, value);
      await keepStandby({ url: value }, env.OV_STATE_SECRET);
    } else if (await alertDestinationRemoved(db)) {
      await clearAlertDestination(db);
      await keepStandby({ removed: true }, env.OV_STATE_SECRET);
    }
  } catch (e) {
    jsonLog("alert_destination_failed", { code: (e as { code?: string }).code ?? (e as Error).name });
  }
}
