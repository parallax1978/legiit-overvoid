import { defineTool } from "eve/tools";
import { z } from "zod";
import { forPeople } from "../../src/agents/eve-glue";
import { asPerson } from "../../src/cmo/eve-glue";
import * as cmo from "../../src/cmo/service";

export default forPeople(defineTool({
  description: "Pause or resume work at one scope: org (everything), campaign, account, channel, spend_category or family. A pause holds queued work at once and nothing already sent is removed; a resume never restarts a paid campaign the system paused. Needs the operator role or the owner. For a channel the result lists what was sent and what is now held.",
  inputSchema: z.object({ scopeKind: z.enum(['org', 'campaign', 'account', 'channel', 'spend_category', 'family']), scopeId: z.string().min(1).max(200).describe('The scope id, e.g. x for the X channel; any value for org'), paused: z.boolean(), reason: z.string().max(1000).optional() }),
  async execute(input, ctx) {
    return asPerson(ctx, (db, s, now) => cmo.pauseOrResume(db, s, now, input));
  },
}));
