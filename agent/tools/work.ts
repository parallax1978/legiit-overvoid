/** The tools of Overvoid's own agents, by role (src/agents/tools.ts). A person's chat is not offered them. */
import { defineDynamic } from "eve/tools";
import { runTools } from "../../src/agents/eve-glue";

export default defineDynamic((ctx) => runTools(ctx.session.auth.current));
