import { defineTool } from "eve/tools";
import { z } from "zod";
import { forPeople } from "../../src/agents/eve-glue";
import { asPerson } from "../../src/cmo/eve-glue";
import * as cmo from "../../src/cmo/service";

export default forPeople(defineTool({
  description: "Opportunities with their evidence (quote, URL, date, baseline) and the decision on each: selected, declined with a reason, expired. Filter by marketing family (two digits, e.g. 02 research, 04 SEO, 10 YouTube), product or state.",
  inputSchema: z.object({ family: z.string().regex(/^[0-9]{2}$/).optional(), product: z.enum(['marketplace', 'command_center', 'legiit_leads', 'other']).optional(), state: z.enum(['detected', 'scored', 'selected', 'declined', 'expired', 'acted', 'retired']).optional(), limit: z.number().int().min(1).max(50).default(20) }),
  async execute(input, ctx) {
    return asPerson(ctx, (db, s) => cmo.opportunities(db, s, input));
  },
}));
