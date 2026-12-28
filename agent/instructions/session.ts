/** A person's chat gets the chat's instructions; one of Overvoid's own runs gets those of its role (src/agents/roles.ts). */
import { defineDynamic, defineInstructions } from "eve/instructions";
import { runInstructions } from "../../src/agents/eve-glue";
import { CHAT_INSTRUCTIONS } from "../../src/cmo/chat-instructions";

export default defineDynamic((ctx) => defineInstructions({ content: runInstructions(ctx.session.auth.current) ?? CHAT_INSTRUCTIONS }));
