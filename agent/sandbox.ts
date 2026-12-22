/** The chat runs no commands, so its sandbox is never opened. Without this, a local eval run installs a shell package into this repository. */
import { DefaultSandbox, defineSandbox } from "eve/sandbox";

export const environment = DefaultSandbox.environment({ justBash: { autoInstall: false } });

export default defineSandbox(() => environment.open());
