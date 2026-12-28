/**
 * The agent service. It hosts two things on one setup: the chat with a signed-in person (Ask Overvoid), and
 * Overvoid's own agents, which the background job starts: the marketing lead, a lead for every channel and their
 * workers (D-125). Default tools are off; every tool is authored in agent/tools and goes through the same services,
 * checks and approval switches as everything else. The model is the one Chris configures (on the dashboard, or
 * OV_CMO_MODEL on the host); channel leads and workers run on the one he chose for them (src/agents/eve-glue.ts). There is no cap on what a session may use: the owner's order of 28 December 2026.
 */
import { defineAgent } from "eve";
import { defineDynamic } from "eve/models";
import { sessionModel } from "../src/agents/eve-glue";

export default defineAgent({
  defaultTools: false,
  model: defineDynamic((ctx) => sessionModel(ctx.session.auth.current)),
  limits: { sessionUsage: false },
});
