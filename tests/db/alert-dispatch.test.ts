// The Supabase-only alert dispatcher (0016, its message shape from 0051), run against stub pg_net and vault schemas that mimic the documented
// shapes (net.http_post returns a request id; net._http_response holds status_code, timed_out, error_msg).
import { readFileSync } from "node:fs";
import { it, expect } from "vitest";
import { freshDb } from "../support/db";
import { installVaultDouble } from "../support/commissioning";
import { directAlertBody } from "../../src/runtime/alert-body";
import { syncAlertDestination } from "../../src/runtime/alert-destination";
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
    const sql = readFileSync("supabase/migrations/0051_alert_messages.sql", "utf8");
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

it("writes a sentence a person can read, in the shape each receiver accepts", async () => {
  const t = await freshDb();
  const c = await t.su.connect();
  try {
    await bootstrap(c, { env: "test", projectRef: t.name, host: TEST_HOST, now: new Date("2027-01-04T12:00:00Z") });
    await c.query(`insert into ov.settings (key, value) values ('recovery_url', '"https://overvoid.example.test/api/recover"') on conflict (key) do update set value = excluded.value`);
    const body = async (url: string, p: object) => (await c.query(`select ov.alert_body($1, gen_random_uuid(), $2) as b`, [url, p])).rows[0].b;
    const exception = { kind: "exception", exceptionKind: "low_balance", scope: "gateway", summary: "The AI balance is low", tried: [], ifNoAnswer: "model work waits", smallestFix: "add credit" };
    // Slack refuses a message without text and gets nothing else; Discord takes content.
    const slack = await body("https://hooks.slack.com/services/T0/B0/x", exception);
    expect(Object.keys(slack)).toEqual(["text"]);
    expect(slack.text).toBe("Legiit Overvoid needs attention: The AI balance is low\nSmallest fix: add credit\nIf nobody answers: model work waits\nhttps://overvoid.example.test");
    expect(Object.keys(await body("https://discord.com/api/webhooks/1/x", exception))).toEqual(["content"]);
    const other = await body("https://alerts.example.test/hook", { kind: "pulse_missing", scope: "global", detail: { last_tick: "2027-01-04T11:00:00Z", age_seconds: 3600 } });
    expect(other).toMatchObject({ kind: "pulse_missing", text: expect.stringMatching(/^Legiit Overvoid's scheduler has stopped: last run 2027-01-04 11:00 UTC/) });
    expect((await body("https://hooks.slack.com/services/T0/B0/x", { kind: "daily_report", text: "Daily summary" })).text).toMatch(/^Daily summary\n/);
    // Every incident kind the monitor opens has words, with missing details too.
    for (const kind of ["pulse_missing", "monitor_unconfigured", "starvation", "something_new"]) expect((await body("https://hooks.slack.com/services/T0/B0/x", { kind, scope: "global" })).text.length).toBeGreaterThan(20);
    // The scheduler's own path, used when the database is down, follows the same shapes.
    const direct = { source: "legiit-overvoid", path: "scheduler", kind: "database_unreachable", state: "opened", detail: {}, at: "2027-01-04T12:00:00Z" } as const;
    expect(Object.keys(directAlertBody("https://hooks.slack.com/services/T0/B0/x", direct))).toEqual(["text"]);
    expect(directAlertBody("https://alerts.example.test/hook", direct)).toMatchObject({ kind: "database_unreachable", text: expect.stringMatching(/cannot reach its database/) });
  } finally {
    c.release();
    await t.drop();
  }
});

it("takes the destination from the host's one setting, announces itself once, and follows a change", async () => {
  const t = await freshDb();
  const c = await t.su.connect();
  try {
    await bootstrap(c, { env: "test", projectRef: t.name, host: TEST_HOST, now: new Date("2027-01-04T12:00:00Z") });
    expect(await syncAlertDestination(t.db, undefined)).toBe("none");
    expect(await syncAlertDestination(t.db, "https://hooks.slack.com/services/T0/B0/one")).toBe("no_vault");
    await installVaultDouble({ su: t.su } as never);
    expect(await syncAlertDestination(t.db, "https://hooks.slack.com/services/T0/B0/one")).toBe("set");
    expect(await syncAlertDestination(t.db, " https://hooks.slack.com/services/T0/B0/one ")).toBe("unchanged");
    expect((await c.query(`select payload->>'kind' kind, payload->>'text' text from ov.alert_outbox`)).rows).toEqual([{ kind: "destination_set", text: "Legiit Overvoid will send its alerts and daily summary here. Nothing needs attention right now." }]);
    expect(await syncAlertDestination(t.db, "https://hooks.slack.com/services/T0/B0/two")).toBe("set");
    expect((await c.query(`select decrypted_secret from vault.decrypted_secrets where name = 'overvoid_alert_url'`)).rows).toEqual([{ decrypted_secret: "https://hooks.slack.com/services/T0/B0/two" }]);
    expect((await c.query(`select id, active from ov.alert_destinations`)).rows).toEqual([{ id: "owner", active: true }]);
    // Not an https address: refused, and the working destination stays.
    for (const bad of ["http://hooks.slack.com/x", "https://user:pass@example.test/x", "javascript:alert(1)"]) expect(await syncAlertDestination(t.db, bad)).toBe("failed");
    expect((await c.query(`select decrypted_secret from vault.decrypted_secrets where name = 'overvoid_alert_url'`)).rows[0].decrypted_secret).toMatch(/two$/);
  } finally {
    c.release();
    await t.drop();
  }
});
