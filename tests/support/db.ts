/**
 * Test databases: a template database is migrated once; each test file clones it.
 */
import pg from "pg";
import { randomBytes, createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { migrate, MIGRATIONS_DIR } from "../../src/db/migrate";
import { createDb, type Db } from "../../src/db/pool";

const ADMIN = process.env.OVERVOID_TEST_PG ?? "postgres://postgres@127.0.0.1:54329/postgres";
// The template's name carries a hash of the migrations, so an edited migration produces a fresh template.
const TEMPLATE = `ov_tpl_${createHash("sha256").update(readdirSync(MIGRATIONS_DIR).sort().map((f) => f + readFileSync(path.join(MIGRATIONS_DIR, f), "utf8")).join("\n")).digest("hex").slice(0, 10)}`;

function urlFor(db: string): string {
  const u = new URL(ADMIN);
  u.pathname = `/${db}`;
  return u.toString();
}

async function admin<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: ADMIN });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

export async function ensureTemplate(): Promise<void> {
  await admin(async (c) => {
    await c.query("select pg_advisory_lock(424242)");
    try {
      const exists = (await c.query("select 1 from pg_database where datname = $1", [TEMPLATE])).rowCount;
      if (!exists) await c.query(`create database ${TEMPLATE}`);
      await migrate(urlFor(TEMPLATE));
    } finally {
      await c.query("select pg_advisory_unlock(424242)");
    }
  });
}

export interface TestDb {
  name: string;
  url: string;
  db: Db;
  su: pg.Pool; // superuser pool for fixtures; application code never uses it
  drop(): Promise<void>;
}

/** A database created and installed elsewhere (scenario 8's deploy). Closing it closes the pools; its owner drops it. */
export function attachDb(existing: { name: string; url: string }): TestDb {
  const db = createDb(existing.url, { max: 8 });
  const su = new pg.Pool({ connectionString: existing.url, max: 4 });
  su.on("error", () => undefined);
  return {
    name: existing.name, url: existing.url, db, su,
    async drop() {
      await db.close();
      await su.end();
    },
  };
}

export async function freshDb(): Promise<TestDb> {
  await ensureTemplate();
  const name = `ov_t_${randomBytes(5).toString("hex")}`;
  await admin(async (c) => {
    await c.query("select pg_advisory_lock(424242)");
    try {
      await c.query(`create database ${name} template ${TEMPLATE}`);
    } finally {
      await c.query("select pg_advisory_unlock(424242)");
    }
  });
  const url = urlFor(name);
  const db = createDb(url, { max: 8 });
  const su = new pg.Pool({ connectionString: url, max: 4 });
  su.on("error", () => {
    /* connections closed by the database drop at teardown */
  });
  return {
    name,
    url,
    db,
    su,
    async drop() {
      await db.close();
      await su.end();
      await admin((c) => c.query(`drop database if exists ${name} with (force)`));
    },
  };
}
