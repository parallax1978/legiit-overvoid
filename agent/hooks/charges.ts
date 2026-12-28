/**
 * What the chat costs: each model answer's tokens and the charge AI Gateway reported for it, recorded with the other
 * provider charges so the cost report includes the chat. Only a signed-in person's chat is recorded; no question or
 * answer is read or kept here.
 */
import { defineHook } from "eve/hooks";
import { recordChatCharge } from "../../src/cmo/eve-glue";
import { recordRunCall } from "../../src/agents/eve-glue";

export default defineHook({
  events: {
    async "usage.recorded"(event, ctx) {
      const run = { principal: ctx.session.auth.current, usage: event.data.usage, reference: ctx.occurrence.idempotencyKey };
      if (await recordRunCall(run)) return;
      await recordChatCharge({ principal: ctx.session.auth.current, usage: event.data.usage, reference: ctx.occurrence.idempotencyKey });
    },
  },
});
