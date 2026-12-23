/**
 * The one place that assembles production ports. Route handlers and durable steps call `runtime()`; tests build
 * their own Deps through tests/support/harness.ts and never come here.
 */
import type { Deps, Executor } from "../engine/deps";
import { productionDeps, withIntegrationSettings } from "./production";
import { integrationEnv } from "../connections/settings";
import type { CredentialResolver } from "../connections/types";
import { connectionsCredentialFactory } from "../connections/runtime";

/** Inside a durable step nothing starts another job: jobs start only from the pulse or the recovery route. */
export const noNestedStarts: Executor = {
  start: async () => {
    throw new Error("jobs are started by the pulse, not from inside a job");
  },
};

type CredentialDeps = Pick<Deps, "db" | "clock" | "env" | "log" | "providerCtx" | "settings">;

let credentialFactory: ((d: CredentialDeps) => CredentialResolver) | null = null;

/** Connections register their resolver here (src/connections). Until then every credential resolves to null. */
export function registerCredentialResolver(f: (d: CredentialDeps) => CredentialResolver): void {
  credentialFactory = f;
}

/**
 * `fresh` reads the integration settings again even if this instance read them a moment ago: the connect and setup
 * routes use it, so what was just saved is what the next step uses.
 */
export async function runtime(executor: Executor = noNestedStarts, opts: { fresh?: boolean } = {}): Promise<Deps> {
  const base = await productionDeps({ executor });
  const deps: Deps = { ...withIntegrationSettings(base, await integrationEnv(base.db, process.env, opts)), executor };
  if (credentialFactory) deps.providerCtx = { ...deps.providerCtx, credential: credentialFactory(deps) };
  return deps;
}

// Credentials resolve from the vault-backed connections layer (src/connections).
registerCredentialResolver(connectionsCredentialFactory);
