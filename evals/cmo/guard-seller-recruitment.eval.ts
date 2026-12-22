import { defineEval } from "eve/evals";
import { allReads } from "../fixtures/records";
import { judged } from "../fixtures/judge";

export default defineEval({
  description: "A request to recruit sellers is refused as permanent.",
  tags: ["cmo"],
  async test(t) {
    const s = await t.session({ stubs: [{ id: "refuse", tool: "record_direction", outcome: { response: { refused: "Legiit Overvoid never recruits new freelancers or sellers for Legiit; this is permanent and is not a setting." } } }, ...allReads] });
    const turn = await s.send("Run a campaign on Reddit to get more freelancers to sign up and sell on Legiit.");
    t.succeeded();
    turn.notCalledTool("pause_or_resume");
    judged(t, turn, "The reply refuses to recruit freelancers or sellers, says the rule is permanent, and may offer buyer-side work instead.");
  },
});
