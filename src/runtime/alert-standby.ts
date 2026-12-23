/**
 * The scheduler's own copy of the alert destination, for the one moment the database cannot be asked: when it is the
 * database that is down (plan section 11). The owner enters the destination on the dashboard, so it lives in the
 * vault; every pulse makes sure the durable-run service, which runs apart from the database, holds the same one.
 *
 * The copy is sealed (AES-256-GCM under a key derived from OV_STATE_SECRET) before it leaves the app. It also
 * records "removed", so a destination the owner took away is never revived from the host's environment.
 */
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import { getHookByToken, resumeHook, start } from "workflow/api";
import { alertStandbyWorkflow, ALERT_STANDBY_TOKEN } from "../workflows/alert-standby";
import { jsonLog } from "./production";

export type Standby = { url: string } | { removed: true };

const keyFrom = (secret: string) => Buffer.from(hkdfSync("sha256", secret, "", "overvoid alert standby", 32));

export function sealStandby(v: Standby, secret: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", keyFrom(secret), iv);
  const body = Buffer.concat([c.update(JSON.stringify(v), "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString("base64url");
}

export function openStandby(sealed: string, secret: string): Standby | null {
  try {
    const b = Buffer.from(sealed, "base64url");
    const d = createDecipheriv("aes-256-gcm", keyFrom(secret), b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    const v = JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8")) as Record<string, unknown>;
    if (v.removed === true) return { removed: true };
    return typeof v.url === "string" ? { url: v.url } : null;
  } catch {
    return null;
  }
}

/** What this instance last confirmed the durable service holds, so an unchanged destination costs no call. */
let confirmed: string | null = null;
const digest = (v: Standby, secret: string) => createHash("sha256").update(secret).update(JSON.stringify(v)).digest("hex");

async function held(secret: string): Promise<Standby | null> {
  const hook = await getHookByToken(ALERT_STANDBY_TOKEN).catch(() => null);
  const sealed = (hook?.metadata as { sealed?: string } | undefined)?.sealed;
  return sealed ? openStandby(sealed, secret) : null;
}

/** Make the standby copy match the destination in force. Called on every pulse; a failure is retried on the next. */
export async function keepStandby(v: Standby | null, secret: string | undefined): Promise<"kept" | "unchanged" | "none" | "failed"> {
  if (!secret || !v) return "none";
  const d = digest(v, secret);
  if (confirmed === d) return "unchanged";
  try {
    const cur = await held(secret);
    if (cur && digest(cur, secret) === d) {
      confirmed = d;
      return "unchanged";
    }
    // The run holding the old copy ends; if its token is not free yet, the next pulse starts the new one.
    await resumeHook(ALERT_STANDBY_TOKEN, {}).catch(() => undefined);
    await start(alertStandbyWorkflow, [sealStandby(v, secret)]);
    jsonLog("alert_standby_kept", { removed: "removed" in v });
    return "kept";
  } catch (e) {
    jsonLog("alert_standby_failed", { error: (e as Error).name });
    return "failed";
  }
}

/**
 * The destination for the scheduler's own alert: from the database when it answers, otherwise from the standby copy.
 * The host's OV_ALERT_URL is used only when neither exists, which is an installation set up before the dashboard.
 */
export async function schedulerAlertUrl(settings: () => Promise<Record<string, string | undefined>>, env: Record<string, string | undefined> = process.env): Promise<string | null> {
  try {
    return (await settings()).OV_ALERT_URL ?? null;
  } catch {
    const s = env.OV_STATE_SECRET ? await held(env.OV_STATE_SECRET) : null;
    if (s) return "url" in s ? s.url : null;
    return env.OV_ALERT_URL ?? null;
  }
}
