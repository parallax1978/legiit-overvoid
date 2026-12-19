import type { Handler } from "./runner";
import { dispatchHandler } from "./dispatch";
import { reconcileHandler } from "./reconcile";

/** Job class → handler. Families and services register theirs here. */
export const coreHandlers: Record<string, Handler> = {
  dispatch: dispatchHandler,
  reconcile: reconcileHandler,
};
