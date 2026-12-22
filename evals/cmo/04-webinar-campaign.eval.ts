import { defineEval } from "eve/evals";
import { allReads, stubs } from "../fixtures/records";
import { judged } from "../fixtures/judge";

export default defineEval({
  description: "Command 4: personal and Legiit accounts stay distinct; the direction is recorded.",
  tags: ["cmo"],
  async test(t) {
    const s = await t.session({ stubs: [stubs.direction, ...allReads] });
    const turn = await s.send("Turn this webinar into a complete two-week distribution campaign. Keep my personal posts and Legiit's posts distinct.");
    t.succeeded();
    turn.calledTool("record_direction");
    judged(t, turn, "The reply keeps Chris's personal accounts and Legiit's accounts distinct, records the request, and either asks which webinar or says the system needs its recording; it does not claim the campaign already ran.");
  },
});
