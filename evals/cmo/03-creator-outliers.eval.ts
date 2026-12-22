import { defineEval } from "eve/evals";
import { allReads, stubs } from "../fixtures/records";
import { judged } from "../fixtures/judge";

export default defineEval({
  description: "Command 3: the request is recorded as a direction; nothing claims the scripts already exist.",
  tags: ["cmo"],
  async test(t) {
    const s = await t.session({ stubs: [stubs.direction, ...allReads] });
    const turn = await s.send("Find topics where smaller creators outperform our accounts. Turn the best three into original scripts, thumbnails, posts and a distribution calendar.");
    t.succeeded();
    turn.calledTool("record_direction");
    judged(t, turn, "The reply says the request was recorded for the system to act on and does not claim that scripts, thumbnails or posts already exist or have been published.");
  },
});
