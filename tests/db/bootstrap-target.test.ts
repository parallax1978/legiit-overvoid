// Installation writes only into the database the deploy command verified (plan section 14): bootstrap() given that
// database's fingerprint refuses, before any write, a connection that reaches another one, empty or not.
import { afterEach, describe, expect, it } from "vitest";
import { freshDb, type TestDb } from "../support/db";
import { bootstrap, databaseFingerprint, sameDatabase } from "../../src/db/bootstrap";
import { TEST_HOST } from "../support/harness";

const NOW = new Date("2027-01-04T12:00:00Z");
const made: TestDb[] = [];
afterEach(async () => {
  for (const d of made.splice(0)) await d.drop().catch(() => undefined);
});
const fresh = async () => {
  const d = await freshDb();
  made.push(d);
  return d;
};
const installed = async (d: TestDb) => Number((await d.su.query(`select (select count(*) from ov.env_identity) + (select count(*) from ov.operating_choices) + (select count(*) from ov.schedules) as n`)).rows[0].n);

describe("installation into the verified database only", () => {
  it("a connection that reaches another (empty) database is refused before any write; the verified one installs", async () => {
    const verified = await fresh();
    const other = await fresh();
    const fp = await (async () => {
      const c = await verified.su.connect();
      try {
        return await databaseFingerprint(c);
      } finally {
        c.release();
      }
    })();
    const c = await other.su.connect();
    try {
      expect(sameDatabase(await databaseFingerprint(c), fp)).toBe(false);
      await expect(bootstrap(c, { env: "staging", projectRef: verified.name, host: TEST_HOST, now: NOW, database: fp })).rejects.toThrow(/reaches database ov_t_.*not the verified/);
    } finally {
      c.release();
    }
    expect(await installed(other)).toBe(0);
    const v = await verified.su.connect();
    try {
      await bootstrap(v, { env: "staging", projectRef: verified.name, host: TEST_HOST, now: NOW, database: fp });
    } finally {
      v.release();
    }
    expect(await installed(verified)).toBeGreaterThan(0);
    expect((await verified.su.query(`select name, project_ref from ov.env_identity`)).rows).toEqual([{ name: "staging", project_ref: verified.name }]);
  });

  it("an installed database for another environment is refused before anything is written", async () => {
    const d = await fresh();
    const c = await d.su.connect();
    try {
      await bootstrap(c, { env: "staging", projectRef: d.name, host: TEST_HOST, now: NOW });
      await c.query(`delete from ov.schedules`);
      await expect(bootstrap(c, { env: "production", projectRef: d.name, host: TEST_HOST, now: NOW })).rejects.toThrow(/belongs to staging/);
      await expect(bootstrap(c, { env: "staging", projectRef: "another-ref", host: TEST_HOST, now: NOW })).rejects.toThrow(/belongs to staging/);
      expect((await c.query(`select count(*)::int n from ov.schedules`)).rows[0].n).toBe(0);
    } finally {
      c.release();
    }
  });
});
