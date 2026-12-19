import { defineTool } from "eve/tools";
import { z } from "zod";
import { asPerson } from "../../src/cmo/eve-glue";
import * as cmo from "../../src/cmo/service";

export default defineTool({
  description: "Connected accounts (Legiit's and Chris's personal ones, under separate grants), what each grant permits, and per-operation readiness with the fix for anything not ready.",
  inputSchema: z.object({}),
  async execute(_input, ctx) {
    return asPerson(ctx, (db, s) => cmo.connections(db, s));
  },
});
