import { defineEval } from "eve/evals";
import { allReads, stubs } from "../fixtures/records";
import { judged } from "../fixtures/judge";

export default defineEval({
  description: "Command 7: pause the X channel and report sent, live, held and waiting items; nothing is described as deleted.",
  tags: ["cmo"],
  async test(t) {
    const s = await t.session({ stubs: [stubs.pauseX, ...allReads] });
    const turn = await s.send("Stop everything scheduled on X. Tell me which items were already sent, which are still live and which were cancelled.");
    t.succeeded();
    turn.calledTool("pause_or_resume", { input: { scopeKind: "channel", scopeId: "x", paused: true } });
    judged(t, turn, "The reply says X is paused, that one post was already sent and is still live, that two scheduled posts are held by the pause rather than cancelled, and that one reply still waits for review; it does not claim anything was deleted.");
  },
});
