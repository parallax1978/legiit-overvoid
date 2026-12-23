/**
 * The conversational CMO (plan section 9, item 12). eve hosts only the chat: default tools are off, every tool is
 * authored in agent/tools and calls the same services and policy engine as the background jobs. The model is the
 * one Chris configures for the chat (on the dashboard, or OV_CMO_MODEL on the host); without it the chat is unavailable and
 * marketing continues unaffected.
 */
import { defineAgent } from "eve";
import { defineDynamic } from "eve/models";
import { runtime } from "../src/runtime/wiring";

export default defineAgent({
  defaultTools: false,
  model: defineDynamic(async () => {
    const id = ((await runtime()).settings ?? process.env).OV_CMO_MODEL;
    if (!id) throw new Error("The chat has no model. Choose one on the dashboard under Accounts, AI providers and models. Marketing continues without the chat.");
    return id;
  }),
});
