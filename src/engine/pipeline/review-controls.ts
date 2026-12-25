/**
 * A review control turned back on (OD-16): every affected unsent action, scheduled ones and retries included, moves to
 * "Decisions waiting" at once. The owner's switch enqueues this job; it runs at the next pulse (dispatch already holds
 * any affected action it reaches before then, since it reads the control's current state).
 */
import type { Handler } from "../runner";
import { envClass } from "../deps";
import { one } from "../../db/pool";
import { applyControlTurnedOn } from "../outbox";
import { loadChoices, numOrNull } from "../choices";

export const reviewControlOnHandler: Handler = async (ctx) => {
  const control = ctx.job.payload?.control;
  if (control !== "review_a" && control !== "review_b" && control !== "review_o") return { kind: "done", result: { skipped: "unknown control" } };
  const env = envClass(ctx.deps);
  const held = await ctx.tx("ov_app", async (c) => {
    // Turned off again before this ran: the later switch governs.
    if ((await one(c, `select enabled from ov.review_controls where control = $1`, [control]))?.enabled === false) return 0;
    const choices = await loadChoices(c);
    return applyControlTurnedOn(c, control, ctx.now, (channel) => numOrNull(choices, "review.draft_expiry_hours", [`channel:${channel}`, "global"], ctx.now, env));
  });
  return { kind: "done", result: { control, held } };
};
