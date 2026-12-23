/**
 * Holds the sealed alert destination outside the database until it changes (src/runtime/alert-standby.ts). The run
 * does nothing else: it waits on one hook whose metadata is the sealed copy, and ends when a new copy replaces it.
 */
import { createHook } from "workflow";

export const ALERT_STANDBY_TOKEN = "ov-alert-standby";

export async function alertStandbyWorkflow(sealed: string) {
  "use workflow";
  const replaced = createHook<Record<string, never>>({ token: ALERT_STANDBY_TOKEN, metadata: { sealed } });
  await replaced;
}
