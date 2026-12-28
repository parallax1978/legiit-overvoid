import { defineTool } from "eve/tools";
import { z } from "zod";
import { forPeople } from "../../src/agents/eve-glue";
import { asPerson } from "../../src/cmo/eve-glue";
import * as cmo from "../../src/cmo/service";

export default forPeople(defineTool({
  description: "What the system learned and applied: lessons with where they were applied, experiments and their state, playbook versions, and operating choices (frequencies, timing, thresholds) with their recorded basis and status. Use for 'what changed because of results' and 'what are you testing next'.",
  inputSchema: z.object({}),
  async execute(_input, ctx) {
    return asPerson(ctx, (db, s) => cmo.learning(db, s));
  },
}));
