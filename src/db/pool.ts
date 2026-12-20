/**
 * Postgres access. Every transaction switches into a database role (SET LOCAL ROLE) so grants and
 * row-level security apply: workers, the reconciler, learning, the web app and the monitor are separate.
 */
import pg from "pg";

/** Every database role the application switches into. A new role must be added here so the migrator can grant it. */
export const DB_ROLES = ["ov_app", "ov_reconciler", "ov_learning", "ov_web", "ov_monitor", "ov_ingest", "ov_gate"] as const;
export type DbRole = (typeof DB_ROLES)[number];

export interface Db {
  pool: pg.Pool;
  tx<T>(role: DbRole, fn: (c: pg.PoolClient) => Promise<T>, settings?: Record<string, string>): Promise<T>;
  close(): Promise<void>;
}

/**
 * Bind a database to the engine clock: every transaction sets ov.now, which the schema's timestamp defaults read.
 * Production passes the real clock; simulation passes its fake clock.
 */
export function withClock(db: Db, now: () => Date): Db {
  return { pool: db.pool, close: () => db.close(), tx: (role, fn, settings = {}) => db.tx(role, fn, { "ov.now": now().toISOString(), ...settings }) };
}

export function createDb(connectionString: string, opts: { max?: number } = {}): Db {
  const pool = new pg.Pool({ connectionString, max: opts.max ?? 10 });
  pool.on("error", () => {
    /* idle client errors are surfaced on the next query */
  });
  return {
    pool,
    async tx(role, fn, settings = {}) {
      const c = await pool.connect();
      try {
        await c.query("begin");
        await c.query(`set local role ${role}`);
        for (const [k, v] of Object.entries(settings)) await c.query("select set_config($1, $2, true)", [k, v]);
        const out = await fn(c);
        await c.query("commit");
        return out;
      } catch (e) {
        await c.query("rollback").catch(() => undefined);
        throw e;
      } finally {
        c.release();
      }
    },
    close: () => pool.end(),
  };
}

export async function one<T = any>(c: pg.PoolClient | pg.Pool, sql: string, params: unknown[] = []): Promise<T | undefined> {
  const r = await c.query(sql, params);
  return r.rows[0] as T | undefined;
}

export async function all<T = any>(c: pg.PoolClient | pg.Pool, sql: string, params: unknown[] = []): Promise<T[]> {
  const r = await c.query(sql, params);
  return r.rows as T[];
}
