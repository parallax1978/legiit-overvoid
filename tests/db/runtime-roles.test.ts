// A hosted database's migrating user is not a superuser and, since Postgres 16, cannot SET ROLE into roles it created
// until it grants itself SET. This mirrors that state (ADMIN OPTION only) with a separate login and checks the fix.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";
import { randomBytes } from "node:crypto";
import { freshDb, type TestDb } from "../support/db";
import { grantRuntimeRoles } from "../../src/db/migrate";
import { createDb, DB_ROLES } from "../../src/db/pool";

let t: TestDb;
const login = `ov_t_creator_${randomBytes(4).toString("hex")}`;
let url: string;
beforeAll(async () => {
  t = await freshDb();
  await t.su.query(`create role ${login} login createrole`);
  for (const r of DB_ROLES) await t.su.query(`grant ${r} to ${login} with admin true, inherit false, set false`);
  const u = new URL(t.url);
  u.username = login;
  url = u.toString();
});
afterAll(async () => {
  await t?.drop();
  const c = new pg.Client({ connectionString: process.env.OVERVOID_TEST_PG ?? "postgres://postgres@127.0.0.1:54329/postgres" });
  await c.connect();
  await c.query(`drop role if exists ${login}`);
  await c.end();
});

describe("runtime roles on a non-superuser connection", () => {
  it("are refused before the grant and usable after it; a second run grants nothing", async () => {
    const db = createDb(url, { max: 2 });
    try {
      await expect(db.tx("ov_app", (c) => c.query("select 1"))).rejects.toThrow(/permission denied to set role/);
      const c = new pg.Client({ connectionString: url });
      await c.connect();
      try {
        expect(await grantRuntimeRoles(c)).toEqual([...DB_ROLES]);
        expect(await grantRuntimeRoles(c)).toEqual([]);
        // SET without INHERIT: the login never holds a role's rights implicitly.
        const inh = (await c.query(`select bool_or(inherit_option) i from pg_auth_members a join pg_roles m on m.oid = a.member where m.rolname = $1 and a.inherit_option`, [login])).rows[0].i;
        expect(inh).toBeNull();
      } finally {
        await c.end();
      }
      for (const r of DB_ROLES) expect((await db.tx(r, (cx) => cx.query("select current_user u"))).rows[0].u).toBe(r);
    } finally {
      await db.close();
    }
  });
});
