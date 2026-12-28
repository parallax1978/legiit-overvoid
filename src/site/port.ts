/**
 * What the site routes (/api/site/v1/..., and the public pages on the marketing host) need: the database, the clock,
 * the site settings, the credential resolver (the site API's bearer key is the key stored for the site account, the
 * same one the adapter sends) and a random source for variant assignment. Production resolves them through runtime();
 * tests provide their own through provideSitePort so the exported route handlers run unchanged.
 */
import { randomInt } from "node:crypto";
import type { Db } from "../db/pool";
import { runtime } from "../runtime/wiring";
import { readSiteConfig, type SiteConfig } from "./config";

export interface SitePort {
  db: Db;
  now(): Date;
  config: SiteConfig;
  /** The stored key of a site account (never logged). */
  credential(accountId: string): Promise<string | null>;
  /** Uniform in [0, 1): which version a view is shown while a variant runs. */
  random(): number;
  log(event: string, detail?: Record<string, unknown>): void;
  /** A stored picture by its key. */
  picture?(key: string): Promise<Uint8Array | null>;
}

let provided: (() => Promise<SitePort>) | null = null;

/** Tests and the simulation supply their own port here; null restores the production runtime. */
export function provideSitePort(f: (() => Promise<SitePort>) | null): void {
  provided = f;
}

export const cryptoRandom = (): number => randomInt(0, 2 ** 48) / 2 ** 48;

export async function sitePort(): Promise<SitePort> {
  if (provided) return provided();
  const deps = await runtime();
  return { db: deps.db, now: () => deps.clock.now(), config: readSiteConfig(deps.settings ?? process.env), credential: (id) => deps.providerCtx.credential(id), random: cryptoRandom, log: deps.log, picture: async (key) => (await deps.media?.store?.get(key)) ?? null };
}
