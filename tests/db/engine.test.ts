import { afterEach, describe, expect, it } from "vitest";
import { harness, fixtureAccount, type Harness } from "../support/harness";
import { ledgerAdapter } from "../support/ledger-adapter";
import { coreHandlers } from "../../src/engine/handlers";
import { createAction } from "../../src/engine/outbox";
import { recordDecision } from "../../src/engine/decisions";
import { enqueue, claim, reap, assertLease, finish, LeaseLost } from "../../src/engine/jobs";
import { tick } from "../../src/engine/tick";
import { capabilityAfterVerified } from "../../src/engine/reconcile";
import type { Handler } from "../../src/engine/runner";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

async function setup(extraHandlers: Record<string, Handler> = {}) {
  const L = ledgerAdapter();
  h = await harness({ adapters: [L.adapter], handlers: { ...coreHandlers, ...extraHandlers } });
  const owner = await fixtureAccount(h.t.su, "acc-x", "legiit", "x", "test", ["test.posts.create"]);
  await h.su(`insert into ov.heartbeats (name, at) values ('monitor', $1)`, [h.clock.now()]);
  return { L, owner };
}

async function asset(text: string) {
  const a = (await h!.su(`insert into ov.assets (kind, channel) values ('post', 'x') returning id`))[0].id;
  return (await h!.su(`insert into ov.asset_versions (asset_id, version, content, content_hash, quality_passed) values ($1, 1, $2, 'h', true) returning id`, [a, { text }]))[0].id as string;
}

async function newAction(kind: "original" | "reply", text: string, extra: Record<string, any> = {}) {
  const av = await asset(text);
  return h!.deps.db.tx("ov_app", (c) =>
    createAction(c, { actionKey: `k-${Math.random()}`, assetVersionId: av, channel: "x", operation: "test.posts.create", spendEffect: "none", accountId: "acc-x", kind, payload: { text, seller: { objective: "buyer_acquisition", products: ["marketplace"] }, ...extra }, sendAt: h!.clock.now(), evidenceClass: "simulated", ...(kind === "reply" ? { conversationId: null, recipients: [{ id: "p1", address: "@p1" }] } : {}) }),
  );
}

const state = async (id: string) => (await h!.su(`select state from ov.actions where id = $1`, [id]))[0].state;

describe("engine (plan sections 9 and 11)", () => {
  it("sends original content once and records delivery only after reconciliation", async () => {
    const { L } = await setup();
    const { id } = await newAction("original", "Hire an SEO freelancer for your agency's overflow work");
    await h!.tick();
    expect(await state(id)).toBe("submitted");
    h!.clock.advance(180);
    await h!.tick();
    expect(await state(id)).toBe("verified");
    expect(L.ledger).toHaveLength(1);
    const kinds = (await h!.su(`select kind from ov.receipts where action_id = $1 order by observed_at`, [id])).map((r) => r.kind);
    expect(kinds).toEqual(["submitted", "public_verified"]);
  });

  it("a verified action promotes its operation's capability by itself only in production; an emulator run promotes nothing", async () => {
    await setup();
    const cap = async () => (await h!.su(`select status from ov.capability_status where operation = 'test.posts.create' and account_id = 'acc-x'`))[0].status;
    await h!.su(`update ov.capability_status set status = 'implemented_unverified' where operation = 'test.posts.create' and account_id = 'acc-x'`);
    const { id } = await newAction("original", "Agency owners: outsource technical SEO audits");
    await h!.tick();
    h!.clock.advance(180);
    await h!.tick();
    expect(await state(id)).toBe("verified");
    expect(await cap()).toBe("implemented_unverified");
    expect(capabilityAfterVerified({ name: "test", targetKind: "emulator" })).toBeNull();
    expect(capabilityAfterVerified({ name: "staging", targetKind: "emulator" })).toBeNull();
    expect(capabilityAfterVerified({ name: "production", targetKind: "real" })).toBe("verified_live");
    // The reconciler confirming a delivery where only production may call real hosts promotes the operation.
    const second = await newAction("original", "A checklist for hiring a link builder");
    for (let i = 0; i < 24 && (await state(second.id)) !== "submitted"; i++) {
      h!.clock.advance(3600);
      await h!.tick();
    }
    expect(await state(second.id)).toBe("submitted");
    // Production reads only live operating-choice records; the fixture's records stand in as live for this step.
    await h!.su(`update ov.operating_choices set evidence_class = 'live'`);
    h!.deps.env = { name: "production", targetKind: "real" };
    h!.clock.advance(180);
    await h!.tick();
    expect(await state(second.id)).toBe("verified");
    expect(await cap()).toBe("verified_live");
  });

  it("timeout after success: reconciles and never resends", async () => {
    const { L } = await setup();
    L.state.mode = "timeout_after_success";
    const { id } = await newAction("original", "Agency owners: outsource on-page SEO");
    await h!.tick();
    expect(await state(id)).toBe("uncertain");
    for (let i = 0; i < 5; i++) {
      h!.clock.advance(300);
      await h!.tick();
    }
    expect(await state(id)).toBe("verified");
    expect(L.ledger).toHaveLength(1);
  });

  it("an unconfirmable action stays unverified and is never retried", async () => {
    const { L } = await setup();
    L.state.mode = "timeout_after_success";
    const { id } = await newAction("original", "Agency owners: outsource on-page SEO");
    L.adapter.reconcile = async () => ({ state: "unknown", evidence: {} });
    for (let i = 0; i < 40; i++) {
      h!.clock.advance(600);
      await h!.tick();
    }
    expect(await state(id)).toBe("unverified");
    expect(L.ledger).toHaveLength(1);
  });

  it("an action whose public check could not run ends unverified with the adapter's reason (for X: no app-only token)", async () => {
    const { L } = await setup();
    const { id } = await newAction("original", "Agency owners: outsource link building");
    L.adapter.reconcile = async () => ({ state: "submitted", evidence: { externalId: "ext-1", publicCheck: "no X app-only bearer token is stored (Paste a key → X app-only bearer token), so public status was not checked" } });
    for (let i = 0; i < 40; i++) {
      h!.clock.advance(600);
      await h!.tick();
    }
    expect(await state(id)).toBe("unverified");
    expect((await h!.su(`select state_reason from ov.actions where id = $1`, [id]))[0].state_reason).toBe("could not be confirmed: public check pending (no X app-only bearer token is stored (Paste a key → X app-only bearer token), so public status was not checked)");
    expect(L.ledger).toHaveLength(1);
  });

  it("only the reconciler can record delivery states", async () => {
    await setup();
    const { id } = await newAction("original", "Hire an SEO freelancer");
    await expect(h!.deps.db.tx("ov_app", (c) => c.query(`update ov.actions set state = 'verified' where id = $1`, [id]))).rejects.toThrow(/reconciler/);
  });

  it("no external call without a passed send gate for the exact version", async () => {
    await setup();
    const { id } = await newAction("original", "Hire an SEO freelancer");
    await expect(h!.deps.db.tx("ov_app", (c) => c.query(`update ov.actions set state = 'dispatching', job_key = 'x' where id = $1`, [id]))).rejects.toThrow(/check constraint/);
  });

  it("retires seller recruitment at dispatch, whatever else is approved", async () => {
    const { L } = await setup();
    const { id } = await newAction("original", "Become a seller on Legiit and start earning");
    await h!.tick();
    expect(await state(id)).toBe("retired");
    expect(L.ledger).toHaveLength(0);
  });

  it("holds a reply for review A, sends exactly the approved version once, and voids on a changed recipient", async () => {
    const { L } = await setup();
    const staff = (await h!.su(`insert into ov.users (email, display_name) values ('rev@example.test', 'Reviewer') returning id`))[0].id;
    await h!.su(`insert into ov.user_roles (user_id, role) values ($1, 'reviewer')`, [staff]);
    const { id } = await newAction("reply", "Thanks, here is the checklist you asked for.");
    await h!.tick();
    expect(await state(id)).toBe("pending_review");
    const item = (await h!.su(`select * from ov.decision_items`))[0];
    expect(item.request_count).toBe(1);
    for (let i = 0; i < 3; i++) {
      h!.clock.advance(600);
      await h!.tick();
    }
    expect(L.ledger).toHaveLength(0); // nothing sends while waiting; the request is not repeated
    expect((await h!.su(`select request_count from ov.decision_items`))[0].request_count).toBe(1);
    await h!.deps.db.tx("ov_web", (c) => recordDecision(c, { itemId: item.id, userId: staff, verdict: "approve", kinds: ["review_a"], stepUp: false, now: h!.clock.now() }), { "ov.actor_user_id": staff, "ov.actor_via": "dashboard" });
    // The recipient changes after approval: the approval is void and the item returns to the list once.
    await h!.su(`update ov.actions set recipients = '[{"id":"p2","address":"@p2"}]' where id = $1`, [id]);
    await h!.tick();
    expect(await state(id)).toBe("pending_review");
    expect(L.ledger).toHaveLength(0);
    expect((await h!.su(`select request_count, state from ov.decision_items`))[0]).toMatchObject({ request_count: 2, state: "waiting" });
    await h!.deps.db.tx("ov_web", (c) => recordDecision(c, { itemId: item.id, userId: staff, verdict: "approve", kinds: ["review_a"], stepUp: false, now: h!.clock.now() }), { "ov.actor_user_id": staff, "ov.actor_via": "dashboard" });
    await h!.tick();
    expect(L.ledger).toHaveLength(1);
    expect(L.ledger[0]!.payload).toEqual({});
  });

  it("never revives a voided draft: a decision on an entry whose draft was replaced releases nothing", async () => {
    const { L } = await setup();
    const staff = (await h!.su(`insert into ov.users (email, display_name) values ('rev2@example.test', 'Reviewer') returning id`))[0].id;
    await h!.su(`insert into ov.user_roles (user_id, role) values ($1, 'reviewer')`, [staff]);
    const { id } = await newAction("reply", "Thanks, here is the list you asked for.");
    await h!.tick();
    expect(await state(id)).toBe("pending_review");
    const item = (await h!.su(`select * from ov.decision_items`))[0];
    // The draft is voided (a newer draft is being prepared for the same entry) before the reviewer decides.
    await h!.su(`update ov.actions set state = 'voided', state_reason = 'superseded by a newer draft' where id = $1`, [id]);
    await expect(h!.deps.db.tx("ov_web", (c) => recordDecision(c, { itemId: item.id, userId: staff, verdict: "approve", kinds: ["review_a"], stepUp: false, now: h!.clock.now() }), { "ov.actor_user_id": staff, "ov.actor_via": "dashboard" })).rejects.toThrow(/being prepared again/);
    await h!.tick();
    expect(await state(id)).toBe("voided");
    expect((await h!.su(`select state from ov.decision_items where id = $1`, [item.id]))[0].state).toBe("waiting");
    expect(L.ledger).toHaveLength(0);
  });

  it("overlapping pulses claim each job once", async () => {
    let runs = 0;
    await setup({ noop: async () => (runs++, { kind: "done" }) });
    await h!.deps.db.tx("ov_app", async (c) => {
      for (let i = 0; i < 60; i++) await enqueue(c, { key: `noop:${i}`, class: "noop", dueAt: h!.clock.now(), fairnessKey: `f${i % 3}` });
    });
    await Promise.all([tick(h!.deps), tick(h!.deps), tick(h!.deps), tick(h!.deps)]);
    await h!.executor.drain();
    await h!.tick();
    await h!.tick();
    const perJob = await h!.su(`select job_id, count(*)::int n from ov.job_runs group by job_id having count(*) > 1`);
    expect(perJob).toEqual([]);
    expect(runs).toBe(60);
  });

  it("a pulse claims across job classes, so a due send is not held behind one class's backlog", async () => {
    await setup();
    const now = h!.clock.now();
    const claimed = await h!.deps.db.tx("ov_app", async (c) => {
      // Thirty discovery jobs on thirty sources, all due an hour earlier, and one send due now.
      for (let i = 0; i < 30; i++) await enqueue(c, { key: `discover:s${i}`, class: "discover", dueAt: new Date(now.getTime() - 3600_000), fairnessKey: `discover:s${i}` });
      await enqueue(c, { key: "dispatch:a1:0", class: "dispatch", dueAt: now, fairnessKey: "dispatch:x" });
      await enqueue(c, { key: "dispatch:a2:0", class: "dispatch", dueAt: now, fairnessKey: "dispatch:newsletter" });
      return claim(c, now, 5, 60);
    });
    const keys = claimed.map((j) => j.key);
    expect(keys).toHaveLength(5);
    // One round takes a job from each class: both sends (two channels of one class) go in the first two rounds.
    expect(keys).toEqual(expect.arrayContaining(["dispatch:a1:0", "dispatch:a2:0"]));
    expect(keys.filter((k) => k.startsWith("discover:"))).toHaveLength(3);
  });

  it("a stalled run cannot write after its lease is reassigned", async () => {
    await setup();
    const now = h!.clock.now();
    const [job] = await h!.deps.db.tx("ov_app", async (c) => {
      await enqueue(c, { key: "j1", class: "noop", dueAt: now });
      return claim(c, now, 1, 60);
    });
    h!.clock.advance(120);
    await h!.deps.db.tx("ov_app", async (c) => {
      expect(await reap(c, h!.clock.now())).toBe(1);
      const [again] = await claim(c, h!.clock.now(), 1, 60);
      expect(again!.lease_no).toBe(job!.lease_no + 1);
    });
    await expect(h!.deps.db.tx("ov_app", (c) => assertLease(c, job!.id, job!.lease_no))).rejects.toBeInstanceOf(LeaseLost);
    expect(await h!.deps.db.tx("ov_app", (c) => finish(c, job!.id, job!.lease_no, h!.clock.now(), { kind: "done" }))).toBe(false);
  });

  it("a paused channel sends nothing; resuming sends", async () => {
    const { L } = await setup();
    await h!.su(`insert into ov.pause_controls (scope_kind, scope_id, paused) values ('channel', 'x', true)`);
    await newAction("original", "Hire an SEO freelancer");
    await h!.tick();
    h!.clock.advance(600);
    await h!.tick();
    expect(L.ledger).toHaveLength(0);
    await h!.su(`update ov.pause_controls set paused = false`);
    h!.clock.advance(600);
    await h!.tick();
    expect(L.ledger).toHaveLength(1);
  });

  it("review controls change only for the owner on the dashboard", async () => {
    const { owner } = await setup();
    const staff = (await h!.su(`insert into ov.users (email, display_name) values ('s@example.test', 'S') returning id`))[0].id;
    await h!.su(`insert into ov.user_roles (user_id, role) values ($1, 'reviewer'), ($1, 'operator')`, [staff]);
    const upd = (who: string, via: string) => h!.deps.db.tx("ov_web", (c) => c.query(`update ov.review_controls set enabled = false where control = 'review_a'`), { "ov.actor_user_id": who, "ov.actor_via": via });
    await expect(upd(staff, "dashboard")).rejects.toThrow(/only the owner/);
    await expect(upd(owner, "chat")).rejects.toThrow(/only the owner/);
    await upd(owner, "dashboard");
    expect((await h!.su(`select enabled from ov.review_controls where control = 'review_a'`))[0].enabled).toBe(false);
    expect((await h!.su(`select enabled from ov.review_controls where control = 'review_b'`))[0].enabled).toBe(true);
  });

  it("the monitor requests recovery, opens one incident and alerts once; a pause raises nothing", async () => {
    await setup();
    await h!.su(`insert into ov.alert_destinations (id, kind, secret_ref) values ('owner-hook', 'webhook', 'alert_url')`);
    const late = Number((await h!.su(`select ov.choice_seconds('monitor.incident_after_seconds') s`))[0].s);
    await h!.su(`insert into ov.heartbeats (name, at) values ('tick', $1) on conflict (name) do update set at = excluded.at`, [h!.clock.now()]);
    h!.clock.advance(late + 1);
    await h!.su(`select ov.monitor_check($1)`, [h!.clock.now()]);
    await h!.su(`select ov.monitor_check($1)`, [h!.clock.now()]);
    expect(await h!.su(`select kind from ov.incidents where closed_at is null`)).toEqual([{ kind: "pulse_missing" }]);
    expect((await h!.su(`select count(*)::int n from ov.alert_outbox`))[0].n).toBe(1);
    expect((await h!.su(`select count(*)::int n from ov.recovery_requests`))[0].n).toBe(1);
    await h!.tick();
    await h!.su(`select ov.monitor_check($1)`, [h!.clock.now()]);
    expect(await h!.su(`select kind from ov.incidents where closed_at is null`)).toEqual([]);
    await h!.su(`insert into ov.pause_controls (scope_kind, scope_id, paused) values ('org', 'org', true)`);
    h!.clock.advance(late * 3);
    expect((await h!.su(`select ov.monitor_check($1) r`, [h!.clock.now()]))[0].r).toEqual({ status: "paused" });
    expect(await h!.su(`select kind from ov.incidents where closed_at is null`)).toEqual([]);
  });

  it("a monitor check before the first pulse raises nothing; a pulse that never starts is caught from installation", async () => {
    await setup();
    await h!.su(`delete from ov.heartbeats where name = 'tick'`);
    await h!.su(`select ov.monitor_check($1)`, [h!.clock.now()]);
    expect(await h!.su(`select kind from ov.incidents`)).toEqual([]);
    const late = Number((await h!.su(`select ov.choice_seconds('monitor.incident_after_seconds') s`))[0].s);
    h!.clock.advance(late + 1);
    await h!.su(`select ov.monitor_check($1)`, [h!.clock.now()]);
    expect(await h!.su(`select kind from ov.incidents where closed_at is null`)).toEqual([{ kind: "pulse_missing" }]);
    expect((await h!.su(`select reason from ov.recovery_requests`))[0].reason).toMatch(/never ran/);
  });
});
