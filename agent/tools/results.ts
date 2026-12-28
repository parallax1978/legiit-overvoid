import { defineTool } from "eve/tools";
import { z } from "zod";
import { forPeople } from "../../src/agents/eve-glue";
import { asPerson } from "../../src/cmo/eve-glue";
import * as cmo from "../../src/cmo/service";

export default forPeople(defineTool({
  description: "Results for the last day and week: reach, verified deliveries, visits split by destination (Legiit.com, Legiit Leads, other) and by visitor status (new, returning, unknown), link-free awareness kept apart from visits, costs, and human touches (decisions, manual steps, waiting time). Use for 'what actually reached people'.",
  inputSchema: z.object({}),
  async execute(_input, ctx) {
    return asPerson(ctx, (db, s, now) => cmo.results(db, s, now));
  },
}));
