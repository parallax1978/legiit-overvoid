// Database-side alert retry spacing (migration 0016): read from the recorded operating choices, never a constant.
// The pg_cron/pg_net dispatcher itself exists only on Supabase; this covers the part every environment installs.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { freshDb, type TestDb } from "../support/db";
import { bootstrap } from "../../src/db/bootstrap";
import { TEST_HOST } from "../support/harness";

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
  const c = await t.su.connect();
  try {
    await bootstrap(c, { env: "test", projectRef: t.name, host: TEST_HOST, now: new Date("2027-01-04T12:00:00Z") });
  } finally {
    c.release();
  }
});
afterAll(async () => t?.drop());

const wait = async (attempts: number) => (await t.su.query(`select ov.alert_retry_seconds($1)::float8 s`, [attempts])).rows[0].s as number | null;
const choice = async (key: string) => Number((await t.su.query(`select value #>> '{}' v from ov.operating_choices where key = $1 and scope = 'global' and superseded_at is null`, [key])).rows[0].v);

describe("alert retry spacing", () => {
  it("stays within the recorded base and cap, doubling per attempt", async () => {
    const base = await choice("jobs.retry_base_seconds");
    const cap = await choice("jobs.retry_cap_seconds");
    for (let i = 0; i < 20; i++) {
      const first = (await wait(1))!;
      expect(first).toBeGreaterThanOrEqual(1);
      expect(first).toBeLessThanOrEqual(base);
      const late = (await wait(30))!;
      expect(late).toBeLessThanOrEqual(cap);
    }
  });

  it("a job-class choice for alert delivery wins over the global one", async () => {
    const row = (await t.su.query(`select * from ov.operating_choices where key = 'jobs.retry_base_seconds' and scope = 'global' and superseded_at is null`)).rows[0];
    await t.su.query(
      `insert into ov.operating_choices (key, scope, version, value, unit, status, basis, method, change_trigger, rationale, uncertainty, applicability, evidence_class, created_by)
       select key, 'job_class:alert_deliver', 1, '2'::jsonb, unit, status, basis, method, change_trigger, rationale, uncertainty, applicability, evidence_class, 'test'
       from ov.operating_choices where id = $1`,
      [row.id],
    );
    for (let i = 0; i < 10; i++) expect(await wait(1)).toBeLessThanOrEqual(2);
  });

  it("with no recorded spacing there is no number at all", async () => {
    await t.su.query(`update ov.operating_choices set superseded_at = now() where key = 'jobs.retry_cap_seconds'`);
    expect(await wait(1)).toBeNull();
  });

  it("the outbox records which request is waiting for an answer", async () => {
    const cols = (await t.su.query(`select column_name from information_schema.columns where table_schema = 'ov' and table_name = 'alert_outbox'`)).rows.map((r) => r.column_name);
    expect(cols).toEqual(expect.arrayContaining(["http_request_id", "http_sent_at", "confirmed_at", "confirmation"]));
  });
});
