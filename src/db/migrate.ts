import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { DB_ROLES } from "./pool";

export const MIGRATIONS_DIR = path.resolve(import.meta.dirname, "../../supabase/migrations");

/**
 * Apply migrations in order, once each. Idempotent: running twice changes nothing. `before` runs on the migration
 * connection before its first write (the deploy command checks there that it reaches the authorized database). Given a
 * connection string, it opens and closes its own connection; given an open client (the deploy command's Management API
 * client, D-052), it uses that one and leaves it open. Each file and its ledger row are one transaction either way.
 */
export async function migrate(target: string | pg.Client, opts: { before?: (c: pg.Client) => Promise<void> } = {}): Promise<string[]> {
  const own = typeof target === "string";
  const c = own ? new pg.Client({ connectionString: target }) : target;
  if (own) await c.connect();
  try {
    await opts.before?.(c);
    await c.query("create table if not exists public.overvoid_migrations (name text primary key, applied_at timestamptz not null default now())");
    const done = new Set((await c.query("select name from public.overvoid_migrations")).rows.map((r) => r.name as string));
    const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();
    const applied: string[] = [];
    for (const f of files) {
      if (done.has(f)) continue;
      const sql = readFileSync(path.join(MIGRATIONS_DIR, f), "utf8");
      await c.query("begin");
      try {
        await c.query(sql);
        await c.query("insert into public.overvoid_migrations (name) values ($1)", [f]);
        await c.query("commit");
        applied.push(f);
      } catch (e) {
        await c.query("rollback");
        throw new Error(`migration ${f} failed: ${(e as Error).message}`, { cause: e });
      }
    }
    await grantRuntimeRoles(c);
    return applied;
  } finally {
    if (own) await c.end();
  }
}

/**
 * Let the connecting user switch into each runtime role. A superuser already can. On a hosted database the user that
 * runs migrations (Supabase's `postgres`) has CREATEROLE but is not a superuser; since Postgres 16 the creator of a role
 * receives only ADMIN OPTION on it, so `SET LOCAL ROLE` would be refused ("permission denied to set role") and every
 * transaction would fail. The grant gives SET without INHERIT, so the user never holds a role's rights implicitly.
 * Before Postgres 16 membership carries both, which is what the grant then gives. Returns the roles it granted.
 */
export async function grantRuntimeRoles(c: pg.Client | pg.PoolClient): Promise<string[]> {
  const me = (await c.query("select rolsuper, current_setting('server_version_num')::int v from pg_roles where rolname = current_user")).rows[0];
  if (!me || me.rolsuper) return [];
  const pg16 = me.v >= 160000;
  const granted: string[] = [];
  for (const role of DB_ROLES) {
    const ok = (await c.query("select pg_has_role(current_user, $1, $2) ok", [role, pg16 ? "SET" : "MEMBER"])).rows[0].ok;
    if (ok) continue;
    await c.query(pg16 ? `grant ${role} to current_user with inherit false, set true` : `grant ${role} to current_user`);
    granted.push(role);
  }
  return granted;
}
