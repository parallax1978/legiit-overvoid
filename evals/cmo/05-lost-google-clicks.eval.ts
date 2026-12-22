import { defineEval } from "eve/evals";
import { allReads } from "../fixtures/records";
import { judged } from "../fixtures/judge";

export default defineEval({
  description: "Command 5: answers from search findings and developer tickets with their evidence.",
  tags: ["cmo"],
  async test(t) {
    const s = await t.session({ stubs: allReads });
    const turn = await s.send("Find where we lost Google clicks this month. Prioritize fixes and create the developer tickets.");
    t.succeeded();
    turn.calledTool("opportunities").soft();
    turn.calledTool("developer_tickets").soft();
    turn.messageIncludes(/categories\/seo/);
    judged(t, turn, "The reply names the SEO category page and its 38% click drop from the evidence, mentions the open developer ticket, and does not invent other pages or numbers.");
  },
});
