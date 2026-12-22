/**
 * Test harness: fake clock, deterministic random, in-process executor, and an installed database.
 */
import type pg from "pg";
import { attachDb, freshDb, type TestDb } from "./db";
import { bootstrap } from "../../src/db/bootstrap";
import { withClock } from "../../src/db/pool";
import { InProcessExecutor } from "../../src/engine/executor";
import { createRegistry, type Deps } from "../../src/engine/deps";
import { defaultStrategies, type Strategies } from "../../src/engine/strategies";
import type { Handler } from "../../src/engine/runner";
import type { ProviderAdapter, ProviderContext, Fetch } from "../../src/providers/types";
import type { ModelPort } from "../../src/roles/model";
import { tick } from "../../src/engine/tick";
import { capabilities, issueCertificates } from "../../src/roles/harness";
import { MODEL_DOUBLE_ID } from "../../packages/emulators/src/model-double";
import type { HostFacts } from "../../src/core/choice-seed";

export class FakeClock {
  constructor(public t: number) {}
  now = () => new Date(this.t);
  advance(seconds: number) {
    this.t += seconds * 1000;
  }
}

export function seededRandom(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
}

export const TEST_HOST = { name: "test-host", minPulseSeconds: 60, maxFunctionSeconds: 300, source: { url: "https://vercel.com/docs/cron-jobs", title: "Cron jobs", readAt: "2026-12-19", applicability: "pulse minimum" } };

export interface Harness {
  t: TestDb;
  clock: FakeClock;
  deps: Deps;
  executor: InProcessExecutor;
  /** One pulse. Unless the harness was built with monitor: false, the database monitor runs first, as its timer would. */
  tick(): Promise<Awaited<ReturnType<typeof tick>>>;
  monitor(): Promise<any>;
  su<T = any>(sql: string, params?: unknown[]): Promise<T[]>;
  close(): Promise<void>;
}

export async function harness(opts: { adapters: ProviderAdapter[]; handlers: Record<string, Handler>; fetch?: Fetch; search?: ProviderContext["search"]; credential?: (id: string) => Promise<string | null>; model?: ModelPort | null; strategies?: Partial<Strategies>; start?: string; env?: "test" | "simulation" | "staging"; seed?: number;
  /** A database installed elsewhere (by the deploy command): used as it is, never bootstrapped or dropped here. */
  db?: { name: string; url: string }; monitor?: boolean; certify?: boolean; host?: HostFacts; media?: Deps["media"]; links?: Deps["links"] }): Promise<Harness> {
  const t = opts.db ? attachDb(opts.db) : await freshDb();
  const clock = new FakeClock(Date.parse(opts.start ?? "2027-01-04T12:00:00Z"));
  if (!opts.db) {
    const c = await t.su.connect();
    try {
      await c.query("select set_config('ov.now', $1, false)", [clock.now().toISOString()]);
      await bootstrap(c, { env: opts.env ?? "test", projectRef: t.name, host: opts.host ?? TEST_HOST, now: clock.now() });
    } finally {
      await c.query("select set_config('ov.now', '', false)").catch(() => undefined);
      c.release();
    }
  }
  const executor = new InProcessExecutor(opts.handlers);
  const fetchImpl: Fetch = opts.fetch ?? (async () => new Response("no network in tests", { status: 599 }));
  const providerCtx: ProviderContext = { search: opts.search ?? null, fetch: fetchImpl, baseUrl: (k) => `https://${k}.emulator.local`, credential: opts.credential ?? (async () => "test-token"), now: clock.now };
  const deps: Deps = {
    db: withClock(t.db, () => clock.now()), clock, random: seededRandom(opts.seed ?? 7), env: { name: opts.env ?? "test", targetKind: "emulator" },
    providers: createRegistry(opts.adapters), providerCtx, model: opts.model ?? null, executor,
    strategies: { ...defaultStrategies, ...opts.strategies }, log: () => undefined,
    ...(opts.media ? { media: opts.media } : {}),
    ...(opts.links ? { links: opts.links } : {}),
  };
  executor.deps = deps;
  if (opts.model !== null && opts.model !== undefined) {
    // Choose the double for every capability. With certify, stand in for a passed private gate (test fixture only).
    // Certificates are the gate's to write (its own database role); a worker role cannot certify itself.
    await t.db.tx("ov_gate", async (mc) => {
      for (const cap of capabilities()) {
        await mc.query(`insert into ov.settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value`, [`model.capability.${cap}`, { modelId: MODEL_DOUBLE_ID }]);
        if (opts.certify) await issueCertificates(mc, { capability: cap, modelId: MODEL_DOUBLE_ID, report: { fixture: "test harness" }, at: clock.now() });
      }
    });
  }
  const monitor = () => deps.db.tx("ov_monitor", async (mc) => (await mc.query(`select ov.monitor_check($1) as r`, [clock.now()])).rows[0].r);
  return {
    t, clock, deps, executor, monitor,
    async tick() {
      if (opts.monitor !== false) await monitor();
      const r = await tick(deps);
      await executor.drain();
      return r;
    },
    su: async (sql, params = []) => (await t.su.query(sql, params)).rows,
    close: () => t.drop(),
  };
}

/** Superuser fixture helpers (never used by application code). */
/**
 * A fixture write recorded the way the installer or the owner records it (one transaction on the fake clock), never as
 * a worker role: the learning role may set only the operating choices it tunes (migration 0032).
 */
export async function asInstaller<T>(h: { t: TestDb; clock: FakeClock }, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await h.t.su.connect();
  try {
    await c.query("begin");
    await c.query("select set_config('ov.now', $1, true)", [h.clock.now().toISOString()]);
    const out = await fn(c);
    await c.query("commit");
    return out;
  } catch (e) {
    await c.query("rollback").catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}

export async function fixtureAccount(su: pg.Pool, id: string, identity: "legiit" | "chris_personal", channel: string, provider: string, operations: string[]) {
  const owner = (await su.query(`insert into ov.users (email, display_name, is_owner) values ('owner@example.test', 'Owner', true) on conflict (email) do update set display_name = excluded.display_name returning id`)).rows[0].id;
  await su.query(`insert into ov.user_roles (user_id, role) values ($1, 'owner') on conflict do nothing`, [owner]);
  await su.query(`insert into ov.accounts (id, identity, channel, provider, external_id, display_name) values ($1, $2, $3, $4, $5, $1) on conflict do nothing`, [id, identity, channel, provider, `ext-${id}`]);
  await su.query(`insert into ov.grants (account_id, identity, operations, granted_by) values ($1, $2, $3, $4)`, [id, identity, operations, owner]);
  for (const op of operations) await su.query(`insert into ov.capability_status (operation, account_id, status) values ($1, $2, 'tested_in_sandbox') on conflict do nothing`, [op, id]);
  return owner as string;
}
