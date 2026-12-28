import { defineTool } from "eve/tools";
import { z } from "zod";
import { forPeople } from "../../src/agents/eve-glue";
import { asPerson } from "../../src/cmo/eve-glue";
import * as cmo from "../../src/cmo/service";

export default forPeople(defineTool({
  description: "Open developer tickets: URL-level SEO and page defects on Legiit, and Legiit-side requests, each with its evidence.",
  inputSchema: z.object({}),
  async execute(_input, ctx) {
    return asPerson(ctx, (db, s) => cmo.developerTickets(db, s));
  },
}));
