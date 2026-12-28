import { defineTool } from "eve/tools";
import { z } from "zod";
import { forPeople } from "../../src/agents/eve-glue";
import { asPerson } from "../../src/cmo/eve-glue";
import * as cmo from "../../src/cmo/service";

export default forPeople(defineTool({
  description: "Everything on one channel sorted into: sent and public, sent but not public, in flight, held by a pause, scheduled, waiting for a person, not delivered, and cancelled or retired. Use after pausing a channel to say what was already sent and what is held.",
  inputSchema: z.object({ channel: z.string().regex(/^[a-z0-9_.-]{1,40}$/) }),
  async execute(input, ctx) {
    return asPerson(ctx, (db, s, now) => cmo.channelSchedule(db, s, now, input));
  },
}));
