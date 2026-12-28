/**
  * The agent service's HTTP channel. Overvoid's own runs come with a key made for that one run (src/agents/access.ts).
 * Besides them only people invited to the dashboard and signed in there can talk to the CMO: the
 * dashboard's own sign-in authenticates each request (src/cmo/eve-glue.ts). During local development (eve dev) the
 * development stand-in is admitted too, with tool stubs allowed so evals can run without a database; it is not a
 * person, so every tool answers it with a refusal unless the eval stubs the tool.
 */
import { localDev } from "eve/channels/auth";
import { eveChannel } from "eve/channels/eve";
import { dashboardChatAuth } from "../../src/cmo/eve-glue";
import { agentRunAuth } from "../../src/agents/eve-glue";

const dev = localDev();

export default eveChannel({
  auth: [
    agentRunAuth(),
    dashboardChatAuth(),
    async (request: Request) => {
      const caller = await dev(request);
      return caller ? { ...caller, allowToolStubs: true } : null;
    },
  ],
});
