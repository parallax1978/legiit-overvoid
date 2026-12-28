import { defineTool } from "eve/tools";
import { z } from "zod";
import { forPeople } from "../../src/agents/eve-glue";
import { asPerson } from "../../src/cmo/eve-glue";
import * as cmo from "../../src/cmo/service";

export default forPeople(defineTool({
  description: "Paid marketing: campaigns the system manages with their caps, spend and state, and open proposals with their exact limits and evidence. Use for 'which ads are wasting money' and 'show me proposed spending changes'. Nothing here launches, increases or approves spend.",
  inputSchema: z.object({}),
  async execute(_input, ctx) {
    return asPerson(ctx, (db, s) => cmo.paid(db, s));
  },
}));
