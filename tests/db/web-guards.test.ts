// Database guards on dashboard writes (migration 0015): each write needs the signed-in person's role, is attributed to
// them, and a decision can only come from that person on the dashboard. These hold even if application code were bypassed.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { freshDb, type TestDb } from "../support/db";
import { bootstrap } from "../../src/db/bootstrap";
import { TEST_HOST } from "../support/harness";

let t: TestDb;
const u: Record<string, string> = {};
beforeAll(async () => {
  t = await freshDb();
  const c = await t.su.connect();
  try {
    await bootstrap(c, { env: "test", projectRef: t.name, host: TEST_HOST, now: new Date("2027-01-04T12:00:00Z") });
  } finally {
    c.release();
  }
  const add = async (key: string, roles: string[], owner = false) => {
    u[key] = (await t.su.query(`insert into ov.users (email, display_name, is_owner) values ($1, $2, $3) returning id`, [`${key}@example.test`, key, owner])).rows[0].id;
    for (const r of roles) await t.su.query(`insert into ov.user_roles (user_id, role) values ($1, $2)`, [u[key], r]);
  };
  await add("owner", ["owner"], true);
  await add("operator", ["operator"]);
  await add("viewer", ["viewer"]);
  await add("reviewer", ["reviewer"]);
  await add("editor", ["instruction_editor"]);
  await t.su.query(`insert into ov.accounts (id, identity, channel, provider, external_id, display_name) values
    ('acct-legiit', 'legiit', 'x', 'x', 'L1', 'Legiit on X'), ('acct-chris', 'chris_personal', 'x', 'x', 'C1', 'Chris on X')`);
});
afterAll(async () => t?.drop());

const as = (who: string, via = "dashboard") => ({ "ov.actor_user_id": u[who]!, "ov.actor_via": via });
const web = <T>(who: string | null, sql: string, params: unknown[] = [], via = "dashboard") =>
  t.db.tx("ov_web", (c) => c.query(sql, params) as Promise<T>, who ? as(who, via) : {});

describe("dashboard writes need the person's role", () => {
  it("a viewer cannot pause; an operator can, and the change is attributed to them whatever the client sent", async () => {
    const q = `insert into ov.pause_controls (scope_kind, scope_id, paused, changed_by, reason) values ('channel', 'x', true, $1, 'test')`;
    await expect(web("viewer", q, [u.viewer])).rejects.toThrow(/role operator required/);
    await expect(web(null, q, [u.operator])).rejects.toThrow(/signed-in person/);
    await web("operator", q, [u.owner]);
    const row = (await t.su.query(`select changed_by from ov.pause_controls where scope_kind = 'channel' and scope_id = 'x'`)).rows[0];
    expect(row.changed_by).toBe(u.operator);
  });
  it("the owner holds every staff authority", async () => {
    await web("owner", `update ov.pause_controls set paused = false where scope_kind = 'channel' and scope_id = 'x'`);
    expect((await t.su.query(`select changed_by, paused from ov.pause_controls where scope_id = 'x'`)).rows[0]).toEqual({ changed_by: u.owner, paused: false });
  });
  it("a staff operator can grant a Legiit account but only the owner can grant his personal one", async () => {
    const q = `insert into ov.grants (account_id, identity, operations, granted_by) values ($1, $2, '{x.post}', $3)`;
    await web("operator", q, ["acct-legiit", "legiit", u.owner]);
    expect((await t.su.query(`select granted_by from ov.grants where account_id = 'acct-legiit'`)).rows[0].granted_by).toBe(u.operator);
    await expect(web("operator", q, ["acct-chris", "chris_personal", u.operator])).rejects.toThrow(/only the owner/);
    await web("owner", q, ["acct-chris", "chris_personal", u.owner]);
    await expect(web("operator", `update ov.accounts set display_name = 'renamed' where id = 'acct-chris'`)).rejects.toThrow(/only the owner/);
  });
  it("grants and connections are not changed from the chat", async () => {
    await expect(web("owner", `update ov.grants set revoked_at = ov.now() where account_id = 'acct-legiit'`, [], "chat")).rejects.toThrow(/signed-in person/);
  });
  it("only the owner manages people and roles", async () => {
    await expect(web("operator", `insert into ov.user_roles (user_id, role) values ($1, 'purchase_approver')`, [u.viewer])).rejects.toThrow(/role owner required/);
    await expect(web("reviewer", `update ov.users set active = false where id = $1`, [u.viewer])).rejects.toThrow(/role owner required/);
    await web("owner", `insert into ov.user_roles (user_id, role) values ($1, 'purchase_approver')`, [u.viewer]);
    expect((await t.su.query(`select count(*)::int as n from ov.user_roles where user_id = $1 and role = 'purchase_approver'`, [u.viewer])).rows[0].n).toBe(1);
  });
  it("shared instructions need the instruction-editor role and are attributed to the editor", async () => {
    const q = `insert into ov.shared_instructions (scope, text, created_by) values ('global', 'Plain English', $1)`;
    await expect(web("operator", q, [u.operator])).rejects.toThrow(/instruction_editor/);
    await web("editor", q, [u.owner]);
    expect((await t.su.query(`select created_by from ov.shared_instructions`)).rows[0].created_by).toBe(u.editor);
  });
});

describe("decisions come only from the signed-in person on the dashboard", () => {
  let itemId: string;
  let actionId: string;
  beforeAll(async () => {
    itemId = (await t.su.query(`insert into ov.decision_items (item_key, title, summary) values ('conversation:g1', 'Reply', 'Reply to a publisher') returning id`)).rows[0].id;
    actionId = (await t.su.query(
      `insert into ov.actions (action_key, channel, operation, account_id, kind, content_hash, state, decision_item_id, requirement_kinds, payload)
       values ('g1', 'email', 'email.reply', 'acct-legiit', 'reply', 'h1', 'pending_review', $1, '{review_a}', '{"text":"Thanks"}') returning id`, [itemId])).rows[0].id;
    await t.su.query(`insert into ov.action_requirements (action_id, kind, scope, scope_hash) values ($1, 'review_a', '{}', 's1')`, [actionId]);
  });
  const decide = (who: string, decider: string, via = "dashboard") =>
    web(who, `insert into ov.approval_decisions (decision_item_id, decider_user_id, verdict, covers) values ($1, $2, 'approve', '[]') returning id`, [itemId, decider], via);

  it("the chat cannot record a decision, and nobody can decide in someone else's name", async () => {
    await expect(decide("owner", u.owner!, "chat")).rejects.toThrow(/signed-in person on the dashboard/);
    await expect(decide("reviewer", u.owner!)).rejects.toThrow(/signed-in person on the dashboard/);
    await expect(t.db.tx("ov_app", (c) => c.query(`insert into ov.approval_decisions (decision_item_id, decider_user_id, verdict, covers) values ($1, $2, 'approve', '[]')`, [itemId, u.owner]))).rejects.toThrow(/permission denied/);
  });
  it("a recorded decision cannot be edited or removed", async () => {
    const d = (await decide("reviewer", u.reviewer!)).rows[0].id;
    await expect(t.su.query(`update ov.approval_decisions set verdict = 'reject' where id = $1`, [d])).rejects.toThrow();
    await expect(t.su.query(`delete from ov.approval_decisions where id = $1`, [d])).rejects.toThrow();
  });
  it("an action with an open requirement cannot be released, and a decision never changes what it sends", async () => {
    const release = `update ov.actions set state = 'scheduled', wake_at = ov.now() where id = $1`;
    await expect(web("reviewer", release, [actionId])).rejects.toThrow(/open requirements/);
    await expect(web("reviewer", `update ov.actions set payload = '{"text":"Changed"}' where id = $1`, [actionId])).rejects.toThrow(/cannot change what an action sends/);
    await expect(web("reviewer", `update ov.actions set recipients = '["someone@example.test"]' where id = $1`, [actionId])).rejects.toThrow(/cannot change what an action sends/);
    await expect(web("reviewer", release, [actionId], "chat")).rejects.toThrow(/dashboard decision/);
    await t.su.query(`update ov.action_requirements set state = 'satisfied' where action_id = $1`, [actionId]);
    await web("reviewer", release, [actionId]);
    expect((await t.su.query(`select state from ov.actions where id = $1`, [actionId])).rows[0].state).toBe("scheduled");
    await expect(web("reviewer", `update ov.actions set state = 'dispatching', job_key = 'k' where id = $1`, [actionId])).rejects.toThrow(/only release or decline/);
  });
});
