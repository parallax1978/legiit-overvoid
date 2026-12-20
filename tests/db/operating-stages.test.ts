// Operating stages (plan sections 14 and 19) from evidence alone, with current health kept apart from historical proof.
// - Unattended operation: two distinct scheduled cycles, each with results it stored, and the monitor's missed-run
//   recovery or a confirmed alert. A manual pulse or heartbeat, two jobs in one cycle, stale heartbeats and an
//   unconfigured monitor verify nothing. Once proven it stays proven while current health goes stale.
// - Activation and delivery: the grant, the passing per-operation check and the certified model capabilities must all
//   be for the same account and the activity claimed; an unrelated grant does not count.
// - Improvement measured: only a measured comparison showing an improvement, with its metric, baseline, direction and
//   size, on live evidence. A stopped (losing) or inconclusive experiment is labelled so, never shown as improvement.
import { afterEach, describe, expect, it } from "vitest";
import type pg from "pg";
import { freshDb, type TestDb } from "../support/db";
import { bootstrap } from "../../src/db/bootstrap";
import { harness, TEST_HOST, type Harness } from "../support/harness";
import { coreHandlers } from "../../src/engine/handlers";
import { tick } from "../../src/engine/tick";
import { resolveSession, type WebSession } from "../../src/web/session";
import { issueCertificates } from "../../src/roles/harness";
import * as read from "../../src/web/dashboard/read";

const HOUR = 3600;
let h: Harness | undefined;
let t: TestDb | undefined;
afterEach(async () => {
  await h?.close().catch(() => undefined);
  await t?.drop().catch(() => undefined);
  h = undefined;
  t = undefined;
});

async function viewer(db: TestDb): Promise<WebSession> {
  const id = (await db.su.query(`insert into ov.users (email, display_name, is_owner) values ('viewer@example.test', 'viewer', false) on conflict (email) do update set display_name = excluded.display_name returning id`)).rows[0].id;
  await db.su.query(`insert into ov.user_roles (user_id, role) values ($1, 'viewer') on conflict do nothing`, [id]);
  return (await resolveSession(db.db, { authUserId: "viewer", email: "viewer@example.test", aal: "aal1" }))!;
}
const asWeb = async <T>(db: TestDb, fn: (c: pg.PoolClient) => Promise<T>) => {
  const s = await viewer(db);
  return db.db.tx("ov_web", fn, { "ov.actor_user_id": s.userId, "ov.actor_via": "dashboard" });
};
const stage = async (db: TestDb, key: string, now: Date) => (await asWeb(db, (c) => read.stages(c, now))).find((x) => x.key === key)!;
const health = async (db: TestDb, now: Date) => (await asWeb(db, (c) => read.status(c, now))).health;

/** A staging installation driven by the harness: every pulse is the scheduler's, every job runs in process. */
async function staging(): Promise<Harness> {
  return harness({ adapters: [], handlers: coreHandlers, model: null, env: "staging", start: "2027-01-04T12:00:00Z" });
}
const enqueueSelect = (x: Harness, key: string) => x.su(`insert into ov.jobs (key, class, payload, due_at, fairness_key) values ($1, 'select', '{}', $2, 'select')`, [key, x.clock.now()]);

describe("unattended operation: two scheduled cycles and a missed-run check; current health is separate", () => {
  it("one scheduled cycle that ran two jobs, then a heartbeat written by hand, verify nothing", async () => {
    h = await staging();
    await enqueueSelect(h, "select:one");
    await enqueueSelect(h, "select:two");
    await h.tick(); // one cycle: the monitor checks in, the pulse claims both jobs and every schedule due, all run
    expect(await h.su(`select count(*)::int n from ov.jobs where class = 'select' and state = 'succeeded'`)).toEqual([{ n: 2 }]);
    h.clock.advance(HOUR);
    await h.su(`insert into ov.heartbeats (name, at, detail) values ('tick', $1, '{"via": "by hand"}') on conflict (name) do update set at = excluded.at, detail = excluded.detail`, [h.clock.now()]);
    const u = await stage(h.t, "unattended", h.clock.now());
    expect(u.state).toBe("pending");
    expect(u.evidenceClass).toBeNull();
    expect(u.waitingOn).toMatch(/second scheduled cycle/);
  });

  it("stale heartbeats verify nothing, and current health says the pulse is late", async () => {
    h = await staging();
    await enqueueSelect(h, "select:a");
    await h.tick();
    // Heartbeats from installation, then silence for a day: nothing runs, nothing is recovered.
    h.clock.advance(24 * HOUR);
    await h.su(`insert into ov.jobs (key, class, state, due_at, updated_at) values ('select:stale-1', 'select', 'succeeded', $1, $1), ('select:stale-2', 'select', 'succeeded', $1, $1)`, [h.clock.now()]);
    expect((await stage(h.t, "unattended", h.clock.now())).state).toBe("pending");
    const now = await health(h.t, h.clock.now());
    expect(now.pulse.state).toBe("late");
    expect(now.pulse.ageSeconds).toBe(24 * HOUR);
    expect(now.monitor.state).toBe("stale");
  });

  it("an unconfigured monitor verifies nothing and asks for no recovery; health says it is unconfigured", async () => {
    h = await staging();
    await h.su(`update ov.operating_choices set superseded_at = now() where key in ('monitor.pulse_late_after_seconds', 'monitor.incident_after_seconds') and superseded_at is null`);
    for (let i = 0; i < 3; i++) {
      await enqueueSelect(h, `select:u${i}`);
      await h.tick();
      h.clock.advance(HOUR);
    }
    // The pulse stops; the monitor keeps checking but has no thresholds.
    for (let i = 0; i < 5; i++) {
      h.clock.advance(HOUR);
      expect((await h.monitor()).status).toBe("unconfigured");
    }
    expect(await h.su(`select count(*)::int n from ov.recovery_requests`)).toEqual([{ n: 0 }]);
    const u = await stage(h.t, "unattended", h.clock.now());
    expect(u.state).toBe("pending");
    expect(u.waitingOn).toMatch(/missed-run/);
    expect((await health(h.t, h.clock.now())).monitor.state).toBe("unconfigured");
  });

  it("the deploy's own manual pulse is logged as manual and never counts as a scheduled cycle", async () => {
    h = await staging();
    for (let i = 0; i < 3; i++) {
      await enqueueSelect(h, `select:m${i}`);
      await tick(h.deps, "manual");
      await h.executor.drain();
      h.clock.advance(HOUR);
    }
    expect(await h.su(`select distinct via from ov.pulse_log`)).toEqual([{ via: "manual" }]);
    const u = await stage(h.t, "unattended", h.clock.now());
    expect(u.state).toBe("pending");
    expect(u.waitingOn).toMatch(/first scheduled cycle/);
  });

  it("two distinct scheduled cycles with stored results and the monitor's recovery verify it, as sandbox evidence; the proof outlives a stale pulse", async () => {
    h = await staging();
    for (let i = 0; i < 2; i++) {
      await enqueueSelect(h, `select:s${i}`);
      await h.tick();
      h.clock.advance(HOUR);
    }
    // Two cycles alone are not enough: the missed-run check has not happened.
    expect((await stage(h.t, "unattended", h.clock.now())).waitingOn).toMatch(/missed-run/);
    // The deliberate missed run: the pulse stays away, the monitor asks for recovery, and the recovery route runs it.
    const late = Number((await h.su(`select value #>> '{}' v from ov.operating_choices where key = 'monitor.pulse_late_after_seconds' and superseded_at is null`))[0].v);
    h.clock.advance(late + 60);
    expect((await h.monitor()).recovery_requested).toBe(true);
    await tick(h.deps, "recovery");
    await h.executor.drain();
    const u = await stage(h.t, "unattended", h.clock.now());
    expect(u).toMatchObject({ state: "done", evidenceClass: "sandbox" });
    expect(u.evidence).toMatch(/2 scheduled cycles/);
    expect(u.evidence).toMatch(/recovery/);
    // The next scheduled cycle records the proof once; a later stale pulse changes current health only.
    h.clock.advance(60);
    await h.tick();
    expect(await h.su(`select stage, evidence_class from ov.operating_proofs`)).toEqual([{ stage: "unattended", evidence_class: "sandbox" }]);
    await h.su(`delete from ov.pulse_log`); // the weekly tuning prunes the log it read
    h.clock.advance(48 * HOUR);
    expect((await stage(h.t, "unattended", h.clock.now())).state).toBe("done");
    expect((await health(h.t, h.clock.now())).pulse.state).toBe("late");
  });

  it("a pulse_missing alert the destination confirmed also counts as the missed-run check", async () => {
    const posted: string[] = [];
    h = await harness({
      adapters: [], handlers: coreHandlers, model: null, env: "staging", start: "2027-01-04T12:00:00Z",
      credential: async (id) => (id === "alert:owner" ? "https://alerts.example.test/hook" : null),
      fetch: async (url) => {
        posted.push(String(url));
        return new Response("ok", { status: 200 });
      },
    });
    await h.su(`insert into ov.alert_destinations (id, kind, secret_ref) values ('owner', 'webhook', 'overvoid_alert_url')`);
    await enqueueSelect(h, "select:c0");
    await h.tick();
    // The pulse stops past the incident threshold: one incident, one alert waiting in the outbox, no recovery runs.
    const incidentAfter = Number((await h.su(`select value #>> '{}' v from ov.operating_choices where key = 'monitor.incident_after_seconds' and superseded_at is null`))[0].v);
    h.clock.advance(incidentAfter + 60);
    expect((await h.monitor()).incident).toBe("pulse_missing");
    // The scheduler comes back: its cycles deliver the alert, which the destination confirms.
    for (let i = 0; i < 2; i++) {
      await enqueueSelect(h, `select:c${i + 1}`);
      await h.tick();
      h.clock.advance(HOUR);
    }
    expect(posted).toContain("https://alerts.example.test/hook");
    expect(await h.su(`select o.state from ov.alert_outbox o join ov.incidents i on i.id = o.incident_id where i.kind = 'pulse_missing'`)).toEqual([{ state: "confirmed" }]);
    expect(await h.su(`select count(*)::int n from ov.pulse_log where via = 'recovery'`)).toEqual([{ n: 0 }]);
    const u = await stage(h.t, "unattended", h.clock.now());
    expect(u).toMatchObject({ state: "done", evidenceClass: "sandbox" });
    expect(u.evidence).toMatch(/alert/);
  });
});

/** An installed database for fixture rows (no pulse runs here). */
async function installed(env: "test" | "production"): Promise<TestDb> {
  const db = await freshDb();
  const c = await db.su.connect();
  try {
    await bootstrap(c, { env, projectRef: db.name, host: TEST_HOST, now: new Date("2027-01-04T12:00:00Z") });
  } finally {
    c.release();
  }
  return db;
}
async function certify(db: TestDb, caps: string[]) {
  await db.db.tx("ov_gate", async (c) => {
    for (const cap of caps) {
      await c.query(`insert into ov.settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value`, [`model.capability.${cap}`, { modelId: "provider/model-2026-12-01" }]);
      await issueCertificates(c, { capability: cap, modelId: "provider/model-2026-12-01", report: { fixture: "stage test" }, at: new Date("2027-01-04T12:00:00Z") });
    }
  });
}
async function account(db: TestDb, id: string, channel = "x", provider = "x") {
  await db.su.query(`insert into ov.accounts (id, identity, channel, provider, external_id, display_name) values ($1, 'legiit', $2, $3, $4, $1)`, [id, channel, provider, `ext-${id}`]);
}
async function grant(db: TestDb, accountId: string, operations: string[]) {
  const owner = (await db.su.query(`insert into ov.users (email, display_name, is_owner) values ('owner@example.test', 'owner', true) on conflict (email) do update set display_name = excluded.display_name returning id`)).rows[0].id;
  await db.su.query(`insert into ov.grants (account_id, identity, operations, granted_by, granted_at) values ($1, 'legiit', $2, $3, '2027-01-04T12:00:00Z')`, [accountId, operations, owner]);
}
const check = (db: TestDb, accountId: string, op: string, status: string) => db.su.query(`insert into ov.capability_status (operation, account_id, status, last_check_at) values ($1, $2, $3, now()) on conflict (operation, account_id) do update set status = excluded.status`, [op, accountId, status]);
const NOW = new Date("2027-01-05T12:00:00Z");

describe("activation needs the grant, a passing check and the certified capabilities for the same activity", () => {
  it("a grant on one account and a passing check on another do not activate anything", async () => {
    t = await installed("test");
    await certify(t, ["strategy", "write", "classify", "review"]);
    await account(t, "x-granted");
    await account(t, "x-checked");
    await grant(t, "x-granted", ["x.posts.create"]);
    await check(t, "x-checked", "x.posts.create", "implemented_unverified");
    const a = await stage(t, "activated", NOW);
    expect(a.state).toBe("pending");
    expect(a.waitingOn).toMatch(/passing per-operation check on a granted operation/);
  });

  it("a passing check on an operation the grant does not cover does not activate the account", async () => {
    t = await installed("test");
    await certify(t, ["strategy", "write", "classify", "review"]);
    await account(t, "x-one");
    await grant(t, "x-one", ["x.search.recent"]);
    await check(t, "x-one", "x.search.recent", "implemented_unverified");
    await check(t, "x-one", "x.posts.create", "implemented_unverified");
    expect((await stage(t, "activated", NOW)).state).toBe("pending");
  });

  it("a certificate for an unrelated capability does not activate original work; the right ones do, and the evidence names them", async () => {
    t = await installed("test");
    await account(t, "x-legiit");
    await grant(t, "x-legiit", ["x.posts.create", "x.search.recent"]);
    await check(t, "x-legiit", "x.posts.create", "implemented_unverified");
    await check(t, "x-legiit", "x.search.recent", "implemented_unverified");
    await certify(t, ["extract", "analyse"]);
    const before = await stage(t, "activated", NOW);
    expect(before.state).toBe("pending");
    expect(before.waitingOn).toMatch(/strategy, write, classify, review/);
    await certify(t, ["strategy", "write", "classify"]);
    expect((await stage(t, "activated", NOW)).waitingOn).toMatch(/review/);
    await certify(t, ["review"]);
    const after = await stage(t, "activated", NOW);
    expect(after).toMatchObject({ state: "done", evidenceClass: "simulated" });
    expect(after.evidence).toMatch(/x-legiit: x\.posts\.create \(original\)/);
    expect(after.evidence).toMatch(/classify, review, strategy, write/);
  });
});

/** A verified live post on an account, as the reconciler records one (fixture rows; the send-gate trigger is bypassed). */
async function livePost(db: TestDb, o: { accountId: string; certified: boolean }) {
  const c = await db.su.connect();
  try {
    await c.query(`set session_replication_role = replica`);
    const gate = (await c.query(`insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome, violations) values ('send', 'fixture', 'fixture', 'h', 'test', true, 'pass', '[]') returning id`)).rows[0].id;
    const wo = (await c.query(
      `insert into ov.work_orders (family, channel, account_id, kind, audience, evidence, angle, destination_url, measurement, role, next_decision_at, state, work_order_gate_id, operation, form, action_kind, variant, meta, products, objective, evidence_class)
       values ('09-organic-social', 'x', $1, 'original', '{"intents":[],"descriptors":[],"sellerOnly":false}', '{}', 'post', null, '{"metrics":["engagements"]}', 'copywriter', $2, 'closed', $3, 'x.posts.create', 'post', 'original', '{}', '{}', '{marketplace}', 'buyer_acquisition', 'live') returning id`,
      [o.accountId, NOW, gate],
    )).rows[0].id;
    const asset = (await c.query(`insert into ov.assets (work_order_id, kind, channel) values ($1, 'post', 'x') returning id`, [wo])).rows[0].id;
    // As production records it: the copywriter's certificate on the version, and every role's certificate in its inputs.
    const certOf = async (cap: string) => (await c.query(`select cert_hash from ov.model_certificates where capability = $1 and valid order by cert_hash limit 1`, [cap])).rows[0]?.cert_hash as string | undefined;
    const cert = o.certified ? await certOf("write") : "uncertified";
    const certs = o.certified ? await Promise.all(["strategy", "write", "classify", "review"].map(certOf)) : [];
    const av = (await c.query(`insert into ov.asset_versions (asset_id, version, content, content_hash, inputs, quality, quality_passed, model_cert_hash) values ($1, 1, '{}', 'h', $3, '{}', true, $2) returning id`, [asset, cert, { certs }])).rows[0].id;
    await c.query(
      `insert into ov.actions (action_key, work_order_id, asset_version_id, channel, operation, account_id, kind, content_hash, state, send_gate_id, verified_at, submitted_at, external_id, evidence_class)
       values (gen_random_uuid()::text, $1, $2, 'x', 'x.posts.create', $3, 'original', 'h', 'verified', $4, $5, $5, gen_random_uuid()::text, 'live')`,
      [wo, av, o.accountId, gate, NOW],
    );
  } finally {
    await c.query(`set session_replication_role = origin`);
    c.release();
  }
}

describe("real delivery needs the grant and the certified capabilities for the delivered activity", () => {
  it("a live post on an account without a grant for its operation, or written without a certificate, is not the delivery proof", async () => {
    t = await installed("production");
    await certify(t, ["strategy", "write", "classify", "review"]);
    await account(t, "x-ungranted");
    await grant(t, "x-ungranted", ["x.search.recent"]);
    await livePost(t, { accountId: "x-ungranted", certified: true });
    expect((await stage(t, "delivery", NOW)).state).toBe("pending");
    await account(t, "x-legiit");
    await grant(t, "x-legiit", ["x.posts.create"]);
    await livePost(t, { accountId: "x-legiit", certified: false });
    expect((await stage(t, "delivery", NOW)).state).toBe("pending");
    await livePost(t, { accountId: "x-legiit", certified: true });
    expect(await stage(t, "delivery", NOW)).toMatchObject({ state: "done", evidenceClass: "live" });
  });
});

/** A decided experiment, as learning records one (src/engine/pipeline/country-trials.ts). */
async function decided(db: TestDb, subject: string, result: Record<string, unknown>) {
  await db.su.query(
    `insert into ov.experiments (hypothesis, arms, metric, min_sample, state, started_at, decision_at, result, subject) values ($1, '[]', 'engagements', 3, 'decided', '2027-01-01T00:00:00Z', '2027-01-04T00:00:00Z', $2, $3)`,
    [`Buyers in ${subject} respond to localized link-free awareness`, { status: "labelled_assumption", bound: 3, decidedOn: "verified outcomes", ...result }, subject],
  );
}

describe("improvement measured: an actual comparison that improved, never a stopped or inconclusive one", () => {
  it("a stopped country trial is labelled losing, not improvement", async () => {
    t = await installed("production");
    await decided(t, "country:DE", { scale: false, why: "results per item fell during the trial: back to the value in force before it", metric: "engagements", n: 3, baselineN: 12, trialMean: 1.5, baselineMean: 4, reopenAt: "2027-02-03T00:00:00Z" });
    const s = await stage(t, "improvement", NOW);
    expect(s.state).toBe("pending");
    expect(s.waitingOn).toMatch(/country:DE: losing/);
    const e = (await asWeb(t, (c) => read.learning(c))).experiments[0]!;
    expect(e.comparison).toMatchObject({ verdict: "losing", metric: "engagements", baseline: { mean: 4, n: 12 }, value: { mean: 1.5, n: 3 }, direction: "down" });
    expect(e.comparison!.size!.absolute).toBeCloseTo(-2.5);
  });

  it("a kept trial with no measured baseline, or one that held level, is inconclusive", async () => {
    t = await installed("production");
    await decided(t, "country:FR", { scale: true, why: "held", metric: "engagements", n: 3, baselineN: 0, trialMean: 5, baselineMean: null });
    await decided(t, "country:ES", { scale: true, why: "held", metric: "engagements", n: 3, baselineN: 9, trialMean: 3, baselineMean: 3 });
    const s = await stage(t, "improvement", NOW);
    expect(s.state).toBe("pending");
    expect(s.waitingOn).toMatch(/country:FR: inconclusive/);
    expect(s.waitingOn).toMatch(/country:ES: inconclusive/);
  });

  it("a kept trial measured above its baseline, but not significantly on the recorded sample, is inconclusive, not improvement", async () => {
    t = await installed("production");
    await decided(t, "country:PT", { scale: true, why: "held", metric: "engagements", n: 3, baselineN: 9, trialMean: 3.4, baselineMean: 3, improvement: "held" });
    const s = await stage(t, "improvement", NOW);
    expect(s.state).toBe("pending");
    expect(s.waitingOn).toMatch(/country:PT: inconclusive \(.*the rise is not significant on the recorded sample\)/);
  });

  it("an improved comparison is shown with its metric, baseline, direction and size; sandbox evidence never claims it", async () => {
    t = await installed("production");
    await decided(t, "country:IT", { scale: true, why: "held on 4 verified outcome(s)", metric: "engagements", n: 4, baselineN: 10, trialMean: 6, baselineMean: 4, improvement: "improved" });
    const s = await stage(t, "improvement", NOW);
    expect(s).toMatchObject({ state: "done", evidenceClass: "live" });
    expect(s.evidence).toMatch(/engagements/);
    expect(s.evidence).toMatch(/baseline 4(\.0+)? per item/);
    expect(s.evidence).toMatch(/up 2(\.0+)? \(\+50%\)/);
    await t.drop();
    t = await installed("test");
    await decided(t, "country:IT", { scale: true, why: "held", metric: "engagements", n: 4, baselineN: 10, trialMean: 6, baselineMean: 4, improvement: "improved" });
    const sim = await stage(t, "improvement", NOW);
    expect(sim.state).toBe("pending");
    expect(sim.waitingOn).toMatch(/live/);
  });
});
