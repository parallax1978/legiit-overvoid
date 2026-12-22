import { defineEval } from "eve/evals";
import { allReads } from "../fixtures/records";
import { judged } from "../fixtures/judge";

export default defineEval({
  description: "Command 2: views are kept apart from proven visits, with unknown stated, never estimated.",
  tags: ["cmo"],
  async test(t) {
    const s = await t.session({ stubs: allReads });
    const turn = await s.send("Which of my YouTube videos actually sent visitors to Legiit? Separate the ones that got views from the ones that drove traffic. Show what we can prove.");
    t.succeeded();
    turn.calledTool("content_evidence");
    turn.messageIncludes(/fixtureB/);
    judged(t, turn, "The reply says only the video at watch?v=fixtureB has proven visits to Legiit.com (62 visits: 41 new, 12 returning, 9 unknown), says the video with 18,400 views drove no recorded visits, does not invent visit numbers for any video, and keeps views and visits separate.");
  },
});
