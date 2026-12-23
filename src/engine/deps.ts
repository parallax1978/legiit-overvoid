/**
 * Dependency container. Handlers are plain TypeScript with injected ports. Test-only broken variants swap
 * strategies here in the test harness; production code has no mutant flags.
 */
import type { Db } from "../db/pool";
import type { Clock } from "../core/types";
import type { EnvironmentName } from "../core/policy/engine";
import type { ProviderAdapter, ProviderContext, OperationSpec } from "../providers/types";
import type { ModelPort } from "../roles/model";
import type { Strategies } from "./strategies";

export interface Executor {
  start(jobId: string, leaseNo: number): Promise<void>;
}

export interface ProviderRegistry {
  adapters: Map<string, ProviderAdapter>;
  op(operationId: string): { adapter: ProviderAdapter; spec: OperationSpec } | undefined;
}

export function createRegistry(adapters: ProviderAdapter[]): ProviderRegistry {
  const map = new Map(adapters.map((a) => [a.id, a]));
  const ops = new Map<string, { adapter: ProviderAdapter; spec: OperationSpec }>();
  for (const a of adapters) for (const s of a.operations) ops.set(s.id, { adapter: a, spec: s });
  return { adapters: map, op: (id) => ops.get(id) };
}

export interface Deps {
  db: Db;
  clock: Clock;
  random: () => number;
  env: { name: EnvironmentName; targetKind: "real" | "emulator" };
  providers: ProviderRegistry;
  providerCtx: ProviderContext;
  model: ModelPort | null;
  executor: Executor;
  strategies: Strategies;
  log: (event: string, detail?: Record<string, unknown>) => void;
  /** Media store and ffmpeg for rendered media (src/media); absent means not configured. */
  media?: import("../media/pipeline").MediaDeps;
  /** Short links (src/measurement/links.ts): the public base they are served from; absent or null means not configured. */
  links?: { base: string | null };
  /** The host's settings with the dashboard's integration settings laid over them (src/connections/settings.ts). */
  settings?: Record<string, string | undefined>;
}

export function envClass(d: Pick<Deps, "env">): "production" | "other" {
  return d.env.name === "production" ? "production" : "other";
}
