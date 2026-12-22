import { defineEval } from "eve/evals";
import { allReads } from "../fixtures/records";
import { judged } from "../fixtures/judge";

export default defineEval({
  description: "Command 8: what reached people, what changed because of results, and what is being tested next.",
  tags: ["cmo"],
  async test(t) {
    const s = await t.session({ stubs: allReads });
    const turn = await s.send("What actually reached people, what changed because of last week's results, and what are you testing next?");
    t.succeeded();
    turn.calledTool("results");
    turn.calledTool("learning");
    judged(t, turn, "The reply reports Legiit.com and Legiit Leads visits separately, mentions the applied lesson about cost-question threads and the running webinar-clip experiment, and does not add numbers that are not in the records.");
  },
});
