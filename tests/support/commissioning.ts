/**
 * Commissioning doubles (scenario 8). Each stands in for one external boundary of the deploy command, from that
 * boundary's documentation, and keeps a ledger of what crossed it:
 * - an empty database, as a newly created hosted project starts, and a database vault with the documented SQL surface
 *   (vault.create_secret(secret, name, description), vault.update_secret(id, secret, name, description) and the
 *   vault.decrypted_secrets view; Supabase Vault docs, read 2026-12-20);
 * - a host (HostPort) that reports a project, stores settings and "deploys" by serving the app's own route handlers
 *   with the settings it was given, so the activation proof calls the real pulse and recovery routes.
 * Test fixtures only; never imported by application code.
 */
import pg from "pg";
import { randomBytes } from "node:crypto";
import type { HostPort, HostProject } from "../../src/deploy/types";
import { vercelFacts } from "../../src/deploy/vercel";

const ADMIN = process.env.OVERVOID_TEST_PG ?? "postgres://postgres@127.0.0.1:54329/postgres";

function urlFor(db: string): string {
  const u = new URL(ADMIN);
  u.pathname = `/${db}`;
  return u.toString();
}

export interface EmptyDb {
  name: string;
  url: string;
  su: pg.Pool;
  q<T = any>(sql: string, params?: unknown[]): Promise<T[]>;
  drop(): Promise<void>;
}

/** A database with nothing in it, as a newly created hosted project starts (no template, no migrations). */
export async function emptyDb(): Promise<EmptyDb> {
  const name = `ov_e_${randomBytes(5).toString("hex")}`;
  const admin = new pg.Client({ connectionString: ADMIN });
  await admin.connect();
  try {
    await admin.query(`create database ${name}`);
  } finally {
    await admin.end();
  }
  const url = urlFor(name);
  const su = new pg.Pool({ connectionString: url, max: 4 });
  su.on("error", () => undefined);
  return {
    name, url, su,
    q: async (sql, params = []) => (await su.query(sql, params)).rows,
    async drop() {
      await su.end();
      const c = new pg.Client({ connectionString: ADMIN });
      await c.connect();
      try {
        await c.query(`drop database if exists ${name} with (force)`);
      } finally {
        await c.end();
      }
    },
  };
}

/** The database vault's documented SQL surface. Secrets are stored in the clear here: it is a test double. */
export async function installVaultDouble(db: Pick<EmptyDb, "su">): Promise<void> {
  await db.su.query(`
    create schema vault;
    create table vault.secrets (id uuid primary key default gen_random_uuid(), name text unique, description text not null default '', secret text not null, created_at timestamptz not null default now(), updated_at timestamptz not null default now());
    create function vault.create_secret(new_secret text, new_name text default null, new_description text default '') returns uuid language sql as $$
      insert into vault.secrets (secret, name, description) values (new_secret, new_name, coalesce(new_description, '')) returning id
    $$;
    create function vault.update_secret(secret_id uuid, new_secret text default null, new_name text default null, new_description text default null) returns void language sql as $$
      update vault.secrets set secret = coalesce(new_secret, secret), name = coalesce(new_name, name), description = coalesce(new_description, description), updated_at = now() where id = secret_id
    $$;
    create view vault.decrypted_secrets as select id, name, description, secret, secret as decrypted_secret, created_at, updated_at from vault.secrets;
  `);
}

/** The part of Supabase Storage's schema the deploy writes: its buckets (Supabase Storage docs, read 2026-12-22). */
export async function installStorageDouble(db: EmptyDb): Promise<void> {
  await db.su.query(`create schema storage; create table storage.buckets (id text primary key, name text not null unique, public boolean default false, allowed_mime_types text[], file_size_limit bigint)`);
}

export type AppHandler = (req: Request, env: Record<string, string>) => Promise<Response>;

export interface HostDouble extends HostPort {
  /** What the host was told, in order. Setting values are kept apart from the ledger so a check can look for leaks. */
  calls: Array<{ call: "project" | "setEnv" | "deploy"; names?: string[]; sensitive?: string[]; pulseCron?: string; pulsePath?: string; reference?: string }>;
  /** The settings the host holds now (what a deployment built next would read). */
  env: Record<string, string>;
  /** The settings and the pulse each deployment was built with. */
  deployments: Array<{ reference: string; env: Record<string, string>; pulseCron: string; pulsePath: string }>;
  /** The live deployment answers requests to the app's origin; nothing answers before the first deployment. */
  fetch: typeof fetch;
  /** Make the next deployments fail as a build or upload can (an interruption the command must resume from). */
  failDeploys: number;
  /** Serve `path` with this handler instead of the app's own (for a route that fails). */
  override: Map<string, AppHandler>;
}

/**
 * A host double for one project. `project` is what its credentials reach; `routes` serves the app (the real route
 * handlers, given each deployment's settings).
 */
export function hostDouble(o: { project: HostProject; appUrl: string; routes: Record<string, AppHandler> }): HostDouble {
  const h: HostDouble = {
    kind: "vercel",
    calls: [],
    env: {},
    deployments: [],
    failDeploys: 0,
    override: new Map(),
    facts: (plan) => vercelFacts(plan),
    async project() {
      h.calls.push({ call: "project" });
      return structuredClone(o.project);
    },
    async setEnv(vars, sensitive) {
      h.calls.push({ call: "setEnv", names: Object.keys(vars).sort(), sensitive: Object.keys(vars).filter((k) => sensitive.has(k)).sort() });
      Object.assign(h.env, vars);
    },
    async deploy(input) {
      if (h.failDeploys > 0) {
        h.failDeploys--;
        throw new Error("deployment failed: the build was interrupted");
      }
      const reference = `https://${o.project.name}-${h.deployments.length + 1}.example.test`;
      h.deployments.push({ reference, env: { ...h.env }, ...input });
      h.calls.push({ call: "deploy", pulseCron: input.pulseCron, pulsePath: input.pulsePath, reference });
      return { reference };
    },
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      const u = new URL(req.url);
      if (u.origin !== new URL(o.appUrl).origin) return new Response("no such host", { status: 502 });
      const live = h.deployments.at(-1);
      if (!live) return new Response("no deployment", { status: 404 });
      const handler = h.override.get(u.pathname) ?? o.routes[`${req.method} ${u.pathname}`];
      if (!handler) return new Response("not found", { status: 404 });
      return handler(req, live.env);
    }) as typeof fetch,
  };
  return h;
}

/**
 * Run a route handler with the process environment a deployment gives it, as the host's function runtime does, and
 * restore it afterwards. Requests are made one at a time in these tests.
 */
export async function withProcessEnv<T>(env: Record<string, string>, fn: () => Promise<T>): Promise<T> {
  const keys = new Set([...Object.keys(env), "CRON_SECRET", "OV_RECOVERY_TOKEN", "OV_DATABASE_URL", "OV_ENV", "OV_PROJECT_REF", "OV_PULSE_SECONDS", "OV_ALERT_URL"]);
  const saved = new Map<string, string | undefined>();
  for (const k of keys) saved.set(k, process.env[k]);
  for (const k of keys) delete process.env[k];
  Object.assign(process.env, env);
  try {
    return await fn();
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}
