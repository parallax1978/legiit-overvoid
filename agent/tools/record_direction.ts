import { defineTool } from "eve/tools";
import { z } from "zod";
import { forPeople } from "../../src/agents/eve-glue";
import { asPerson } from "../../src/cmo/eve-glue";
import * as cmo from "../../src/cmo/service";

export default forPeople(defineTool({
  description: "Record a direction from the signed-in person, e.g. 'more qualified agency owners to the SEO category over 30 days, existing channels first'. Workers read the recorded direction. It steers future work inside the owner decisions, approves no spending or purchase, and cannot recruit sellers. Needs the instruction editor role or the owner.",
  inputSchema: z.object({ text: z.string().min(1).max(4000).describe('The direction in the person\'s own words'), products: z.array(z.enum(['marketplace', 'command_center', 'legiit_leads', 'other'])).max(4).optional(), channels: z.array(z.string().regex(/^[a-z0-9_.-]{1,40}$/)).max(20).optional(), horizonDays: z.number().int().min(1).max(365).optional(), paidTestsSeparately: z.boolean().optional() }),
  async execute(input, ctx) {
    return asPerson(ctx, (db, s) => cmo.recordDirection(db, s, input));
  },
}));
