import { defineTool } from "eve/tools";
import { z } from "zod";
import { forPeople } from "../../src/agents/eve-glue";
import { asPerson } from "../../src/cmo/eve-glue";
import * as cmo from "../../src/cmo/service";

export default forPeople(defineTool({
  description: "The last seven days of work: delivered items with links, items waiting for provider confirmation, items not delivered and why, missed opportunities, upcoming sends, current opportunities and declined ones. Optionally for one channel (x, facebook, instagram, youtube, linkedin, email, forum, blog...).",
  inputSchema: z.object({ channel: z.string().regex(/^[a-z0-9_.-]{1,40}$/).optional().describe('One channel, e.g. x or youtube; omit for all') }),
  async execute(input, ctx) {
    return asPerson(ctx, (db, s, now) => cmo.activity(db, s, now, input));
  },
}));
