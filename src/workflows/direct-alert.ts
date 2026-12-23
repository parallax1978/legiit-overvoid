/**
 * The scheduler's own alert path (plan section 11): used when the database is unreachable or the database timer
 * (the independent monitor) has stopped, so the database cannot deliver the alert itself. One run per condition
 * holds the start key `ov-alert:<kind>` until the condition clears, so repeats are consolidated into one alert and
 * one recovery notice. The destination is the one set on the dashboard; when the database is down it comes from the
 * sealed standby copy the durable-run service holds (src/runtime/alert-standby.ts), never from code.
 */
import { sleep, RetryableError, FatalError } from "workflow";
import { createSafeFetch } from "../runtime/safe-fetch";
import { runtime } from "../runtime/wiring";
import { schedulerAlertUrl } from "../runtime/alert-standby";
import { one } from "../db/pool";
import { directAlertBody } from "../runtime/alert-body";

export type DirectAlertKind = "database_unreachable" | "monitor_missing";

export async function directAlertWorkflow(kind: DirectAlertKind, detail: Record<string, unknown>, recheckSeconds: number | null) {
  "use workflow";
  await postAlertStep(kind, "opened", detail);
  if (recheckSeconds === null) return; // no recorded pulse interval on the host: alert once, the next pulse re-checks
  for (;;) {
    await sleep(`${recheckSeconds}s`);
    if (await clearedStep(kind)) break;
  }
  await postAlertStep(kind, "closed", {});
}

async function postAlertStep(kind: DirectAlertKind, state: "opened" | "closed", detail: Record<string, unknown>) {
  "use step";
  const url = await schedulerAlertUrl(async () => (await runtime(undefined, { fresh: true })).settings ?? process.env);
  if (!url) throw new FatalError("no alert destination is set: add one on the dashboard, Accounts, Alerts");
  const res = await createSafeFetch()(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(directAlertBody(url, { source: "legiit-overvoid", path: "scheduler", kind, state, detail, at: new Date().toISOString() })),
  });
  // A 2xx answer is the destination's confirmation of receipt; anything else is retried.
  if (!res.ok) throw new RetryableError(`alert destination answered ${res.status}`, { retryAfter: "1m" });
  return res.status;
}
postAlertStep.maxRetries = 60;

async function clearedStep(kind: DirectAlertKind): Promise<boolean> {
  "use step";
  try {
    const deps = await runtime();
    if (kind === "database_unreachable") return true;
    const row = await deps.db.tx("ov_app", (c) => one(c, `select 1 from ov.incidents where kind = 'monitor_missing' and scope = 'global' and closed_at is null`));
    return !row;
  } catch {
    return false;
  }
}
