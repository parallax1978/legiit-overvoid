/**
 * The conversational CMO (plan section 9, item 12). eve hosts only the chat: default tools are off, every tool is
 * authored in agent/tools and calls the same services and policy engine as the background jobs. The model is the
 * one Chris configures for the chat (OV_CMO_MODEL, an AI Gateway model id); without it the chat is unavailable and
 * marketing continues unaffected.
 */
import { defineAgent } from "eve";
import { defineDynamic } from "eve/models";

export default defineAgent({
  defaultTools: false,
  model: defineDynamic(() => {
    const id = process.env.OV_CMO_MODEL;
    if (!id) throw new Error("The chat model is not configured (OV_CMO_MODEL). Marketing continues without the chat.");
    return id;
  }),
});
