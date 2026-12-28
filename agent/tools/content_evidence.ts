import { defineTool } from "eve/tools";
import { z } from "zod";
import { forPeople } from "../../src/agents/eve-glue";
import { asPerson } from "../../src/cmo/eve-glue";
import * as cmo from "../../src/cmo/service";

export default forPeople(defineTool({
  description: "Per delivered item: what the platform reported (views, impressions, clicks) and, separately, the visits that can be proven to have come from it, by destination and visitor status. Use to separate items that got attention from items that drove visits, e.g. 'which YouTube videos sent visitors to Legiit'. Says unknown when no visit source covers it.",
  inputSchema: z.object({ channel: z.string().regex(/^[a-z0-9_.-]{1,40}$/).optional().describe('One channel, e.g. youtube'), days: z.number().int().min(1).max(120).default(30).describe('How far back') }),
  async execute(input, ctx) {
    return asPerson(ctx, (db, s, now) => cmo.contentEvidence(db, s, now, input));
  },
}));
