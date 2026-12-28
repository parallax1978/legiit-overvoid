import { defineTool } from "eve/tools";
import { z } from "zod";
import { forPeople } from "../../src/agents/eve-glue";
import { asPerson } from "../../src/cmo/eve-glue";
import * as cmo from "../../src/cmo/service";

export default forPeople(defineTool({
  description: "Where Overvoid stands now: which operating stages are proven (deployed, activated, unattended, delivery, measurement, adaptation, improvement), the pulse and monitor heartbeats, pauses, the review A and B switches, open incidents and exceptions, and how many decisions wait for a person. Start here for 'how is it going' or 'is it running'.",
  inputSchema: z.object({}),
  async execute(_input, ctx) {
    return asPerson(ctx, (db, s, now) => cmo.overview(db, s, now));
  },
}));
