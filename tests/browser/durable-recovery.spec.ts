// Scenario 4 on the real durable-job runtime (plan section 13): the built app under `next start`, the Workflow SDK's
// local world, and the pulse route the host scheduler calls. Each claimed job runs as one durable run whose step never
// retries on its own; the jobs table owns attempts, so a failure that outlasts three attempts recovers under the
// recorded retry policy, a pause during that recovery holds it, and decisions waiting for a person stay waiting.
import { test, expect } from "@playwright/test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { startApp, type App } from "./support";
import { writeChoiceVersion } from "../../src/engine/choices";
import type { ChoiceKey } from "../../src/core/operating-choices";

let app: App & { items: Record<string, string> };
let dataDir: string;
const secret = randomBytes(24).toString("hex");
test.describe.configure({ mode: "serial" });
// Playwright reads fixtures from a destructured first argument; this hook needs none, only the project name.
// oxlint-disable-next-line no-empty-pattern
test.beforeAll(async ({}, info) => {
  test.skip(info.project.name !== "desktop", "no browser is used: one run is enough");
  dataDir = mkdtempSync(path.join(tmpdir(), "ov-workflow-"));
  app = await startApp({ CRON_SECRET: secret, WORKFLOW_LOCAL_DATA_DIR: dataDir });
});
test.afterAll(async () => {
  await app?.stop();
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
});

const q = async (sql: string, params: unknown[] = []) => (await app.t.su.query(sql, params)).rows;
/** How many daily-report writes reached the database (each run makes at most one). */
const faults = async () => {
  const r = (await q(`select last_value, is_called from public.injected_fault_seq`))[0];
  return r.is_called ? Number(r.last_value) : 0;
};
const pulse = async (auth = `Bearer ${secret}`) => {
  // On the hosted database a timer runs the independent monitor every minute; here the test plays that timer.
  await q(`select ov.monitor_check()`);
  const r = await fetch(`${app.url}/api/tick`, { headers: { authorization: auth } });
  return { status: r.status, body: r.status === 200 ? await r.json() : null };
};
async function until<T>(what: string, f: () => Promise<T | null | undefined | false>, ms = 90_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await f();
    if (v) return v;
    if (Date.now() > end) {
      const jobs = await q(`select id, class, state, attempts, lease_no, due_at, last_error from ov.jobs where key like 'recovery:%'`);
      const runs = await q(`select r.lease_no, r.outcome, r.error, r.started_at, r.finished_at from ov.job_runs r join ov.jobs j on j.id = r.job_id where j.key like 'recovery:%' order by r.started_at`);
      throw new Error(`timed out waiting for ${what}\njobs: ${JSON.stringify(jobs)}\nruns: ${JSON.stringify(runs)}\n--- server log (tail) ---\n${app.log().slice(-4000)}`);
    }
    await new Promise((r) => setTimeout(r, 750));
  }
}
async function choice(key: ChoiceKey, scope: string, value: number) {
  const c = await app.t.su.connect();
  try {
    const r = await writeChoiceVersion(c, {
      key, scope, value, unit: "seconds or attempts", status: "labelled_assumption", basis: { providerRequirements: [], research: [], firstParty: [] },
      method: "recovery test fixture", changeTrigger: "recovery test fixture", rationale: "short retries so a recovery completes inside the test", uncertainty: "test only", applicability: scope,
      trial: null, evidenceClass: "simulated", createdBy: "test", now: new Date(),
    });
    expect(r.errors).toEqual([]);
  } finally {
    c.release();
  }
}

test("the pulse route refuses a caller without the scheduler's secret", async () => {
  expect((await pulse("Bearer wrong-secret-of-enough-length")).status).toBe(401);
  expect((await pulse("")).status).toBe(401);
  expect(await q(`select count(*)::int n from ov.heartbeats where name = 'tick'`)).toEqual([{ n: 0 }]);
});

test("one durable run per claimed lease, no step retry, recovery past three failures, and a pause during recovery holds it", async () => {
  test.setTimeout(240_000);
  // A daily report job whose write fails four times at the database boundary, then succeeds.
  await choice("jobs.retry_base_seconds", "job_class:report_daily", 1);
  await choice("jobs.retry_cap_seconds", "job_class:report_daily", 2);
  await choice("jobs.max_attempts", "job_class:report_daily", 8);
  // A sequence, because the failed insert rolls back everything else its transaction wrote.
  await q(`create sequence public.injected_fault_seq`);
  await q(`create function public.injected_fault_fn() returns trigger language plpgsql security definer set search_path = public as $$
    declare k bigint;
    begin
      k := nextval('public.injected_fault_seq');
      if k <= 4 then raise exception 'injected transient fault %', k; end if;
      return new;
    end $$`);
  await q(`create trigger injected_fault before insert on ov.reports for each row when (new.kind = 'daily') execute function public.injected_fault_fn()`);
  // The seeded daily schedule waits a day, so only the injected job writes a daily report; every other schedule runs.
  await q(`update ov.schedules set next_due_at = now() + interval '1 day' where id = 'report_daily'`);
  const job = (await q(`insert into ov.jobs (key, class, payload, due_at) values ('recovery:report_daily', 'report_daily', '{}', now()) returning id`))[0].id;
  const heldBefore = await q(`select a.id, a.state from ov.actions a join ov.decision_items d on d.current_action_id = a.id order by a.id`);
  expect(heldBefore.length).toBe(3);

  // Two overlapping pulses: the job is claimed once, and only one durable run starts for its lease.
  const [p1, p2] = await Promise.all([pulse(), pulse()]);
  expect([p1.status, p2.status]).toEqual([200, 200]);
  const runsOf = () => q(`select lease_no, executor, outcome, error from ov.job_runs where job_id = $1 order by started_at`, [job]);
  await until("the first run to finish", async () => (await runsOf()).filter((r) => r.outcome).length >= 1);

  // Keep pulsing until two failed runs have finished, then pause everything.
  await until("two failed runs", async () => {
    await pulse();
    return (await runsOf()).filter((r) => r.outcome === "retry").length >= 2;
  });
  await q(`insert into ov.pause_controls (scope_kind, scope_id, paused, reason) values ('org', 'org', true, 'pause during recovery') on conflict (scope_kind, scope_id) do update set paused = true`);
  const pausedAt = { runs: (await runsOf()).length, fault: await faults() };
  // The retry falls due several times over while paused; no pulse claims it.
  for (let i = 0; i < 6; i++) {
    const p = await pulse();
    expect(p.body).toMatchObject({ paused: true, claimed: 0 });
    await new Promise((r) => setTimeout(r, 700));
  }
  expect((await runsOf()).length).toBe(pausedAt.runs);
  expect(await faults()).toBe(pausedAt.fault);

  // Resume: the same job recovers under the recorded policy.
  await q(`update ov.pause_controls set paused = false where scope_kind = 'org'`);
  const done = await until("the job to recover", async () => {
    await pulse();
    const j = (await q(`select state, attempts, result from ov.jobs where id = $1`, [job]))[0];
    return j.state === "succeeded" ? j : null;
  });
  const runs = await runsOf();
  expect(runs.map((r) => r.outcome)).toEqual(["retry", "retry", "retry", "retry", "done"]);
  expect(runs.every((r) => r.executor === "durable")).toBe(true);
  // One run per lease, and one write attempt per run: the durable step never repeated the handler on its own.
  expect(new Set(runs.map((r) => r.lease_no)).size).toBe(runs.length);
  expect(await faults()).toBe(5);
  expect(done.attempts).toBe(5);
  expect(runs.slice(0, 4).every((r) => /injected transient fault/.test(r.error))).toBe(true);
  expect(await q(`select count(*)::int n from ov.reports where kind = 'daily'`)).toEqual([{ n: 1 }]);

  // Unrelated scheduled work ran as durable runs too, and the decisions waiting for a person are untouched.
  expect((await q(`select count(distinct j.class)::int n from ov.job_runs r join ov.jobs j on j.id = r.job_id where r.executor = 'durable' and j.class <> 'report_daily'`))[0].n).toBeGreaterThan(0);
  expect(await q(`select a.id, a.state from ov.actions a join ov.decision_items d on d.current_action_id = a.id order by a.id`)).toEqual(heldBefore);
  expect(heldBefore.every((a) => a.state === "pending_review")).toBe(true);
});
