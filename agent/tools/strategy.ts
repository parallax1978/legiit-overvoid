import { defineTool } from "eve/tools";
import { z } from "zod";
import { forPeople } from "../../src/agents/eve-glue";
import { asPerson } from "../../src/cmo/eve-glue";
import * as cmo from "../../src/cmo/service";

export default forPeople(defineTool({
  description: "The marketing strategy in force and its campaigns, from the stored records: its summary and what changed, why it was written, positioning with the verified facts behind it, audiences and themes with the buyer statements they rest on, the research questions being searched, what it needs from people, and each campaign with its plan, pieces and state. Use for 'what is the strategy', 'why are we doing this', 'what is planned for Command Center or the marketplace', 'which campaigns are waiting for me' and 'why is there no strategy yet'. Read only: campaigns are approved or declined on the dashboard.",
  inputSchema: z.object({}),
  async execute(_input, ctx) {
    return asPerson(ctx, (db, s) => cmo.strategy(db, s));
  },
}));
