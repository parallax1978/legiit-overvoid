import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

export const MIGRATIONS_DIR = path.resolve(import.meta.dirname, "../../supabase/migrations");

/** Apply migrations in order, once each. Idempotent: running twice changes nothing. */
export async function migrate(connectionString: string): Promise<string[]> {
  const c = new pg.Client({ connectionString });
  await c.connect();
  try {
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
    return applied;
  } finally {
    await c.end();
  }
}
