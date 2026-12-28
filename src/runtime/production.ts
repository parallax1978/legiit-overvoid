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
import { createGatewaySearch, type ProviderCharge } from "./web-search";
import { ADAPTERS, productionBaseUrl, productionProviderContext } from "../providers/registry";
import { createAiSdkModel } from "../roles/ai-sdk-model";
import type { ModelPort } from "../roles/model";
import type { CreditBalance, WebSearchPort } from "../providers/types";
import { all } from "../db/pool";
import type { CostRates } from "../core/cost-rates";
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
    // A role's instructions are the same on every call and are most of what a call sends. Providers such as OpenAI and
    // Google cache a repeated start of a prompt by themselves; Anthropic caches only what a request marks, and with
    // caching "auto" the gateway adds those marks (AI Gateway provider documentation, "Prompt Caching", read
    // 2026-12-25). The charge the gateway reports for each call already reflects what was read from the cache.
    return Object.assign(createAiSdkModel((id) => provider(id) as LanguageModel, { providerOptions: { gateway: { caching: "auto" } }, waitTurn: { forMs: 240_000, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), random: Math.random } }), {
      // GET /v1/credits (https://vercel.com/docs/ai-gateway/sdks-and-apis/rest-api): the team's remaining AI Gateway
      // Credits in USD, as a decimal string; Token Pass credit is not included.
      credits: async () => gatewayBalance((await provider.getCredits()).balance),
    });
  }
  return null; // no model configured: capabilities that need one stay out of live use; the rest runs
}

/**
 * Web search through the same gateway and identity as the models (D-054). It is carried by the approved models,
 * cheapest first by the recorded rates, and every billed search is recorded with the charge the gateway reports.
 */
export function searchPortFor(cfg: Pick<RuntimeConfig, "modelProvider">, db: Db, env: Record<string, string | undefined> = process.env): WebSearchPort | null {
  if (cfg.modelProvider !== "gateway") return null;
  const gateway = createGateway(env.AI_GATEWAY_API_KEY ? { apiKey: env.AI_GATEWAY_API_KEY } : {});
  return createGatewaySearch(gateway, { models: () => searchCarriers(db), onCharge: (c) => recordCharge(db, c) });
}

/** The approved models for ordinary work, cheapest input first (a search request is almost all input). */
export async function searchCarriers(db: Db): Promise<string[]> {
  return db.tx("ov_app", async (c) => {
    const s = new Map((await all(c, `select key, value from ov.settings where key in ('model.candidates', 'cost.rates')`)).map((r) => [String(r.key), r.value]));
    const list = ((s.get("model.candidates") as { extract?: string[]; default?: string[] } | undefined)?.extract ?? (s.get("model.candidates") as { default?: string[] } | undefined)?.default ?? []).map(String);
    const rates = (s.get("cost.rates") as CostRates | undefined)?.models ?? {};
    return list.map((id, i) => ({ id, i, price: rates[id]?.inPerMTokMinor ?? Infinity })).sort((a, b) => a.price - b.price || a.i - b.i).map((x) => x.id);
  });
}

export async function recordCharge(db: Db, c: ProviderCharge, purpose: "live" | "gate" | "evaluation" = "live"): Promise<void> {
  await db.tx("ov_app", (x) =>
    x.query(
      `insert into ov.provider_charges (provider, kind, purpose, model_id, reference, cost_usd, usage, ok, detail) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict (provider, reference) where reference is not null do nothing`,
      [c.provider, c.kind, purpose, c.modelId, c.reference, c.costUsd, c.usage, c.ok, c.detail ?? null],
    ),
  );
}

/** AI Gateway reports its balance as a decimal string of US dollars ("95.50"). */
export function gatewayBalance(balance: string): CreditBalance {
  const usd = Number(balance);
  if (!/^-?\d+(\.\d+)?$/.test(balance.trim()) || !Number.isFinite(usd)) throw new Error(`AI Gateway credits: unreadable balance ${JSON.stringify(balance).slice(0, 40)}`);
  return { amountMinor: Math.round(usd * 100), currency: "USD", detail: "AI Gateway Credits (GET /v1/credits, balance)" };
}

/** Structured logs without secrets: callers pass identifiers and counts, never payloads or credentials. */
export function jsonLog(event: string, detail?: Record<string, unknown>): void {
  console.log(redact(JSON.stringify({ at: new Date().toISOString(), event, ...detail })));
}

export interface ProductionPorts {
  executor: Executor;
  credential?: CredentialResolver;
}

/**
 * The same dependencies with the integration settings in force now (D-069): provider addresses, the short-link
 * address and, only where the owner entered one, an AI Gateway key. Everything that is not an integration setting
 * (the database, media, identity checks) stays as it was assembled.
 */
export function withIntegrationSettings(base: Deps, settings: Record<string, string | undefined>, hostEnv: Record<string, string | undefined> = process.env): Deps {
  const providerCtx = { ...base.providerCtx, baseUrl: (k: string) => productionBaseUrl(k, settings, base.env.targetKind) };
  const deps: Deps = { ...base, providerCtx, settings, links: { base: shortLinkBase(settings) } };
  if (settings.AI_GATEWAY_API_KEY !== hostEnv.AI_GATEWAY_API_KEY) {
    const mp: Pick<RuntimeConfig, "modelProvider"> = { modelProvider: hostEnv.OV_MODEL_PROVIDER === "gateway" ? "gateway" : null };
    deps.model = modelPortFor(mp, settings);
    providerCtx.search = searchPortFor(mp, base.db, settings);
  }
  return deps;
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
    providerCtx.search = searchPortFor(cfg, db, env);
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
