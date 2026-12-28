import { defineTool } from "eve/tools";
import { z } from "zod";
import { forPeople } from "../../src/agents/eve-glue";
import { asPerson } from "../../src/cmo/eve-glue";
import * as cmo from "../../src/cmo/service";

export default forPeople(defineTool({
  description: "Items waiting for a person (replies under review A, changes to published content under review B, pitches proposing Chris under rule C, purchases), with what each is, why it waits and who can decide. Read only: decisions are made on the dashboard, never in this chat.",
  inputSchema: z.object({}),
  async execute(_input, ctx) {
    return asPerson(ctx, (db, s) => cmo.decisionsWaiting(db, s));
  },
}));
