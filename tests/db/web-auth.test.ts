import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { freshDb, type TestDb } from "../support/db";
import { bootstrap } from "../../src/db/bootstrap";
import { TEST_HOST } from "../support/harness";
import { resolveSession, staticAuthPort, requireRole, requireOwner, requireStepUp, webTx, Forbidden, AuthRequired, StepUpRequired } from "../../src/web/session";
import { checkEnvironmentIdentity } from "../../src/runtime/production";

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
  const c = await t.su.connect();
  try {
    await bootstrap(c, { env: "test", projectRef: t.name, host: TEST_HOST, now: new Date("2027-01-04T12:00:00Z") });
  } finally {
    c.release();
  }
  const owner = (await t.su.query(`insert into ov.users (email, display_name, is_owner) values ('owner@example.test', 'Owner', true) returning id`)).rows[0].id;
  await t.su.query(`insert into ov.user_roles (user_id, role) values ($1, 'owner')`, [owner]);
  const rev = (await t.su.query(`insert into ov.users (email, display_name) values ('Reviewer@Example.test', 'Reviewer') returning id`)).rows[0].id;
  await t.su.query(`insert into ov.user_roles (user_id, role) values ($1, 'reviewer')`, [rev]);
  const gone = (await t.su.query(`insert into ov.users (email, display_name, active) values ('former@example.test', 'Former', false) returning id`)).rows[0].id;
  await t.su.query(`insert into ov.user_roles (user_id, role) values ($1, 'purchase_approver')`, [gone]);
});
afterAll(async () => t?.drop());

const id = (email: string, aal: "aal1" | "aal2" = "aal1") => ({ authUserId: `auth-${email}`, email, aal });

describe("invite-only dashboard sessions", () => {
  it("an identity without an invitation gets no session", async () => {
    expect(await resolveSession(t.db, id("stranger@example.test"))).toBeNull();
    expect(await resolveSession(t.db, await staticAuthPort(null).identity())).toBeNull();
  });
  it("a deactivated person gets no session", async () => {
    expect(await resolveSession(t.db, id("former@example.test", "aal2"))).toBeNull();
  });
  it("email matching ignores case; roles come from the database, not the identity", async () => {
    const s = await resolveSession(t.db, id("reviewer@example.test"));
    expect(s).toMatchObject({ roles: ["reviewer"], isOwner: false, stepUp: false });
    expect(() => requireRole(s, ["purchase_approver"])).toThrow(Forbidden);
    expect(() => requireOwner(s)).toThrow(Forbidden);
    expect(requireRole(s, ["reviewer"]).email).toBe("Reviewer@Example.test");
    expect(() => requireRole(null, ["reviewer"])).toThrow(AuthRequired);
  });
  it("step-up comes only from a completed second sign-in step", async () => {
    const plain = (await resolveSession(t.db, id("owner@example.test")))!;
    expect(() => requireStepUp(plain)).toThrow(StepUpRequired);
    const stepped = (await resolveSession(t.db, id("owner@example.test", "aal2")))!;
    expect(requireStepUp(stepped).isOwner).toBe(true);
    expect((await t.su.query(`select mfa_enrolled from ov.users where email = 'owner@example.test'`)).rows[0].mfa_enrolled).toBe(true);
  });
  it("only the owner on the dashboard passes the owner-only database check", async () => {
    const owner = (await resolveSession(t.db, id("owner@example.test")))!;
    const rev = (await resolveSession(t.db, id("reviewer@example.test")))!;
    const q = `select ov.actor_is_owner_on_dashboard() as ok`;
    expect((await webTx(t.db, owner, (c) => c.query(q))).rows[0].ok).toBe(true);
    expect((await webTx(t.db, rev, (c) => c.query(q))).rows[0].ok).toBe(false);
    expect((await t.db.tx("ov_web", (c) => c.query(q), { "ov.actor_user_id": owner.userId, "ov.actor_via": "chat" })).rows[0].ok).toBe(false);
  });
  it("the web role cannot list other people through the sign-in lookup without an actor", async () => {
    const rows = await t.db.tx("ov_web", (c) => c.query(`select * from ov.users`));
    expect(rows.rowCount).toBe(0); // row-level security: no actor, no rows
  });
});

describe("environment identity", () => {
  it("refuses a database that belongs to another environment or project", async () => {
    await expect(checkEnvironmentIdentity(t.db, { env: "production", projectRef: t.name })).rejects.toThrow(/belongs to test/);
    await expect(checkEnvironmentIdentity(t.db, { env: "test", projectRef: "other-project" })).rejects.toThrow(/belongs to/);
    expect(await checkEnvironmentIdentity(t.db, { env: "test", projectRef: t.name })).toEqual({ targetKind: "emulator" });
  });
});
