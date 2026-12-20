/**
 * Production composition: the same handlers the simulation runs, with real ports. Read once per server instance.
 *
 * Settings come from the host's environment (names only appear in code or docs; values live in the host's secret
 * store): OV_DATABASE_URL, OV_ENV, OV_PROJECT_REF, OV_MODEL_PROVIDER and the provider's own key, OV_HOST_* for
 * Legiit-side hosts. A database that belongs to another environment or project is refused before any job runs.
 * Media (src/media): SUPABASE_URL, SUPABASE_SECRET_KEY and OV_MEDIA_BUCKET for the media store; OV_FFMPEG_PATH and
 * OV_FFPROBE_PATH for the media_render runner. Missing media settings hold only the work that needs media.
 */
import { createGateway } from "@ai-sdk/gateway";
import type { LanguageModel } from "ai";
import { createDb, withClock, one, type Db } from "../db/pool";
import { redact } from "../core/redact";
import { createRegistry, type Deps, type Executor } from "../engine/deps";
import { defaultStrategies } from "../engine/strategies";
import { ADAPTERS, productionProviderContext } from "../providers/registry";
import { createAiSdkModel } from "../roles/ai-sdk-model";
import type { ModelPort } from "../roles/model";
import type { EnvironmentName } from "../core/policy/engine";
import { systemClock } from "../core/types";
import { createSafeFetch } from "./safe-fetch";
import type { CredentialResolver } from "../connections/types";
import { noCredentials } from "../connections/types";
import { mediaStoreFromEnv } from "../media/store";
import { shortLinkBase } from "../measurement/codes";
import { ffmpegFromEnv } from "../media/video";

export class RuntimeNotConfigured extends Error {}

export interface RuntimeConfig {
  databaseUrl: string;
  env: EnvironmentName;
  projectRef: string;
  modelProvider: "gateway" | null;
  dbPoolMax: number;
}

const ENVS: EnvironmentName[] = ["production", "staging", "test", "simulation"];

export function readRuntimeConfig(env: Record<string, string | undefined> = process.env): RuntimeConfig {
  const databaseUrl = env.OV_DATABASE_URL;
  const name = env.OV_ENV as EnvironmentName | undefined;
  const projectRef = env.OV_PROJECT_REF;
  if (!databaseUrl) throw new RuntimeNotConfigured("OV_DATABASE_URL is not set");
  if (!name || !ENVS.includes(name)) throw new RuntimeNotConfigured("OV_ENV must be production, staging, test or simulation");
  if (!projectRef) throw new RuntimeNotConfigured("OV_PROJECT_REF is not set");
  const mp = env.OV_MODEL_PROVIDER;
  if (mp && mp !== "gateway") throw new RuntimeNotConfigured(`OV_MODEL_PROVIDER ${mp} has no adapter here; add one in src/runtime/production.ts`);
  // One job per function invocation and the pulse's own transactions: a small pool per instance keeps the database's
  // connection limit for many concurrent instances (D-009).
  const dbPoolMax = Number(env.OV_DB_POOL_MAX ?? "2");
  return { databaseUrl, env: name, projectRef, modelProvider: (mp as "gateway" | undefined) ?? null, dbPoolMax };
}

/** Refuse a database that belongs to another environment or project (plan section 9, item 18). */
export async function checkEnvironmentIdentity(db: Db, cfg: Pick<RuntimeConfig, "env" | "projectRef">): Promise<{ targetKind: "real" | "emulator" }> {
  const row = await db.tx("ov_app", (c) => one<{ name: string; project_ref: string; target_kind: "real" | "emulator" }>(c, `select name, project_ref, target_kind from ov.env_identity where id = 1`));
  if (!row) throw new RuntimeNotConfigured("the database has not been installed (no environment identity)");
  if (row.name !== cfg.env || row.project_ref !== cfg.projectRef) throw new RuntimeNotConfigured(`the database belongs to ${row.name}/${row.project_ref}, not ${cfg.env}/${cfg.projectRef}`);
  if (cfg.env === "production" && row.target_kind !== "real") throw new RuntimeNotConfigured("production must target real providers");
  return { targetKind: row.target_kind };
}

export function modelPortFor(cfg: Pick<RuntimeConfig, "modelProvider">, env: Record<string, string | undefined> = process.env): ModelPort | null {
  if (cfg.modelProvider === "gateway") {
    // On Vercel the gateway authenticates with the deployment's OIDC token; elsewhere AI_GATEWAY_API_KEY is read by the provider.
    const provider = createGateway(env.AI_GATEWAY_API_KEY ? { apiKey: env.AI_GATEWAY_API_KEY } : {});
    return createAiSdkModel((id) => provider(id) as LanguageModel);
  }
  return null; // no model configured: capabilities that need one stay out of live use; the rest runs
}

/** Structured logs without secrets: callers pass identifiers and counts, never payloads or credentials. */
export function jsonLog(event: string, detail?: Record<string, unknown>): void {
  console.log(redact(JSON.stringify({ at: new Date().toISOString(), event, ...detail })));
}

export interface ProductionPorts {
  executor: Executor;
  credential?: CredentialResolver;
}

let cached: { key: string; deps: Promise<Deps> } | null = null;

export function productionDeps(ports: ProductionPorts, env: Record<string, string | undefined> = process.env): Promise<Deps> {
  const cfg = readRuntimeConfig(env);
  const key = `${cfg.env}:${cfg.projectRef}`;
  if (cached && cached.key === key) return cached.deps;
  const deps = (async () => {
    const db = withClock(createDb(cfg.databaseUrl, { max: cfg.dbPoolMax }), () => systemClock.now());
    const { targetKind } = await checkEnvironmentIdentity(db, cfg);
    const providerCtx = productionProviderContext({ fetch: createSafeFetch(), credential: ports.credential ?? noCredentials, now: () => systemClock.now(), env, target: targetKind });
    const d: Deps = {
      db, clock: systemClock, random: Math.random, env: { name: cfg.env, targetKind },
      providers: createRegistry(ADAPTERS), providerCtx, model: modelPortFor(cfg, env), executor: ports.executor,
      strategies: defaultStrategies, log: jsonLog,
      media: { store: (() => { const s = mediaStoreFromEnv(env); return s.ok ? s.store : null; })(), ffmpeg: ffmpegFromEnv(env) },
      links: { base: shortLinkBase(env) },
    };
    return d;
  })();
  cached = { key, deps };
  deps.catch(() => {
    if (cached?.deps === deps) cached = null;
  });
  return deps;
}
