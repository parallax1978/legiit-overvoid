// The Supabase-only alert dispatcher (0016), run against stub pg_net and vault schemas that mimic the documented
// shapes (net.http_post returns a request id; net._http_response holds status_code, timed_out, error_msg).
import { readFileSync } from "node:fs";
import { it, expect } from "vitest";
import { freshDb } from "../support/db";
import { bootstrap } from "../../src/db/bootstrap";
import { TEST_HOST } from "../support/harness";

it("confirms only on the destination's 2xx, retries failures on recorded spacing, never guesses an interval", async () => {
  const t = await freshDb();
  const c = await t.su.connect();
  try {
    await bootstrap(c, { env: "test", projectRef: t.name, host: TEST_HOST, now: new Date("2027-01-04T12:00:00Z") });
    await c.query(`create schema net; create table net.calls (id bigserial primary key, url text, body jsonb);
      create table net._http_response (id bigint, status_code int, timed_out bool, error_msg text, created timestamptz default now());
      create function net.http_post(url text, body jsonb, headers jsonb) returns bigint language sql as $$ insert into net.calls (url, body) values (url, body) returning id $$;
      create schema vault; create table vault.decrypted_secrets (name text, decrypted_secret text);
      insert into vault.decrypted_secrets values ('alert-url', 'https://alerts.example.test/hook');`);
    const sql = readFileSync("supabase/migrations/0016_alert_confirmation.sql", "utf8");
    const body = sql.split("execute $f$")[1]!.split("$f$;")[0]!;
    await c.query(body);
    await c.query(`insert into ov.alert_destinations (id, kind, secret_ref) values ('d1', 'webhook', 'alert-url')`);
    await c.query(`insert into ov.alert_outbox (destination, payload, next_attempt_at) values ('d1', '{"m":"a"}', now() - interval '1 s'), ('d1', '{"m":"b"}', now() - interval '1 s')`);
    await c.query(`select ov.dispatch_recovery_and_alerts()`);
    let rows = (await c.query(`select payload->>'m' m, state, http_request_id, attempts, next_attempt_at > now() later from ov.alert_outbox order by payload->>'m'`)).rows;
    expect(rows.map((r) => r.state)).toEqual(["sent", "sent"]);
    expect(rows.every((r) => r.later)).toBe(true);
    await c.query(`insert into net._http_response (id, status_code) values ($1, 204), ($2, 500)`, [rows[0].http_request_id, rows[1].http_request_id]);
    await c.query(`select ov.dispatch_recovery_and_alerts()`);
    rows = (await c.query(`select payload->>'m' m, state, confirmation, attempts from ov.alert_outbox order by payload->>'m'`)).rows;
    expect(rows[0]).toMatchObject({ state: "confirmed", confirmation: "HTTP 204", attempts: 1 });
    expect(rows[1]).toMatchObject({ state: "failed", confirmation: "HTTP 500", attempts: 1 });
    expect((await c.query(`select count(*)::int n from net.calls`)).rows[0].n).toBe(2); // the failed one waits for its retry time
    await c.query(`update ov.alert_outbox set next_attempt_at = now() - interval '1 s' where state = 'failed'`);
    await c.query(`select ov.dispatch_recovery_and_alerts()`);
    expect((await c.query(`select count(*)::int n from net.calls`)).rows[0].n).toBe(3);
    // Without a recorded spacing, the alert is posted once and no retry time is guessed.
    await c.query(`update ov.operating_choices set superseded_at = now() where key = 'jobs.retry_base_seconds'`);
    await c.query(`insert into ov.alert_outbox (destination, payload, next_attempt_at) values ('d1', '{"m":"c"}', now() - interval '1 s')`);
    await c.query(`select ov.dispatch_recovery_and_alerts()`);
    const cRow = (await c.query(`select state, next_attempt_at::text n, confirmation from ov.alert_outbox where payload->>'m' = 'c'`)).rows[0];
    expect(cRow).toMatchObject({ state: "sent", n: "infinity" });
    expect(cRow.confirmation).toMatch(/no operating-choice record/);
  } finally {
    c.release();
    await t.drop();
  }
});
