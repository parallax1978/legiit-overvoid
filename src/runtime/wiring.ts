/**
 * The one place that assembles production ports. Route handlers and durable steps call `runtime()`; tests build
 * their own Deps through tests/support/harness.ts and never come here.
 */
import type { Deps, Executor } from "../engine/deps";
import { productionDeps } from "./production";
import type { CredentialResolver } from "../connections/types";
import { connectionsCredentialFactory } from "../connections/runtime";

/** Inside a durable step nothing starts another job: jobs start only from the pulse or the recovery route. */
export const noNestedStarts: Executor = {
  start: async () => {
    throw new Error("jobs are started by the pulse, not from inside a job");
  },
};

type CredentialDeps = Pick<Deps, "db" | "clock" | "env" | "log" | "providerCtx">;

let credentialFactory: ((d: CredentialDeps) => CredentialResolver) | null = null;

/** Connections register their resolver here (src/connections). Until then every credential resolves to null. */
export function registerCredentialResolver(f: (d: CredentialDeps) => CredentialResolver): void {
  credentialFactory = f;
}

export async function runtime(executor: Executor = noNestedStarts): Promise<Deps> {
  const base = await productionDeps({ executor });
  const deps: Deps = { ...base, executor };
  if (credentialFactory) deps.providerCtx = { ...base.providerCtx, credential: credentialFactory(base) };
  return deps;
}

// Credentials resolve from the vault-backed connections layer (src/connections).
registerCredentialResolver(connectionsCredentialFactory);
