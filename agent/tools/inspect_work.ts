import { defineTool } from "eve/tools";
import { z } from "zod";
import { forPeople } from "../../src/agents/eve-glue";
import { asPerson } from "../../src/cmo/eve-glue";
import * as cmo from "../../src/cmo/service";

export default forPeople(defineTool({
  description: "One campaign (work order) in full: its opportunity and evidence, assets and versions, actions with receipts and links, and visits.",
  inputSchema: z.object({ workOrderId: z.string().uuid() }),
  async execute(input, ctx) {
    return asPerson(ctx, (db, s) => cmo.inspectWork(db, s, input));
  },
}));
