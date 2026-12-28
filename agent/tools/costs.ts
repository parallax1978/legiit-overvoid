import { defineTool } from "eve/tools";
import { z } from "zod";
import { forPeople } from "../../src/agents/eve-glue";
import { asPerson } from "../../src/cmo/eve-glue";
import * as cmo from "../../src/cmo/service";

export default forPeople(defineTool({
  description: "Operating costs for the last 30 days by provider and category, with ad spend kept separate and approved purchases listed. Estimates and unknowns are labelled.",
  inputSchema: z.object({}),
  async execute(_input, ctx) {
    return asPerson(ctx, (db, s, now) => cmo.costs(db, s, now));
  },
}));
