// The one state every screen shows and what needs the reader in person, read from the records through the dashboard's
// own database role: credit that ran out, and credit that came back before the next run cleared the record.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { freshDb, type TestDb } from "../support/db";
import { bootstrap } from "../../src/db/bootstrap";
import { TEST_HOST } from "../support/harness";
import { resolveSession, webTx, type WebSession } from "../../src/web/session";
import { issueCertificates } from "../../src/roles/harness";
import { MODEL_DOUBLE_ID } from "../../packages/emulators/src/model-double";
import { PROVIDER_REFUSED_WHY } from "../../src/gate/credit-words";
import { closeProviderWait, recordProviderWait } from "../../src/engine/provider-wait";
import { AI_TASKS } from "../../src/web/dashboard/ai";
import { integrationFacts, integrationViews } from "../../src/web/dashboard/integrations";
import { shellState } from "../../src/web/dashboard/overview";
import { CREDIT_PAGE, standing } from "../../src/web/dashboard/home";

const NOW = new Date("2027-01-04T12:00:00Z");
let t: TestDb;
let owner: WebSession;
let viewer: WebSession;

const stands = (s: WebSession, creditMinor: number | null) =>
  webTx(t.db, s, async (c) => {
    const views = integrationViews(await integrationFacts(c, {}, []));
    return standing(c, NOW, { frame: await shellState(c, s, NOW, views), views, isOwner: s.isOwner, roles: s.roles, creditMinor });
  });
// As the engine records it when the provider refuses a call for want of credit (src/engine/provider-wait.ts).
const refuse = () =>
  t.db.tx("ov_app", (c) => recordProviderWait(c, { reason: "the model provider did not answer.", why: PROVIDER_REFUSED_WHY, words: "Insufficient credits. Add credits to continue." }, "job-1"));

beforeAll(async () => {
  t = await freshDb();
  const c = await t.su.connect();
  try {
    await bootstrap(c, { env: "test", projectRef: t.name, host: TEST_HOST, now: NOW });
  } finally {
    c.release();
  }
  await t.su.query(`insert into ov.users (email, display_name, is_owner) values ('owner@example.test', 'Owner', true), ('viewer@example.test', 'Viewer', false)`);
  await t.su.query(`insert into ov.user_roles (user_id, role) select id, case when is_owner then 'owner' else 'viewer' end from ov.users`);
  owner = (await resolveSession(t.db, { authUserId: "owner", email: "owner@example.test", aal: "aal1" }))!;
  viewer = (await resolveSession(t.db, { authUserId: "viewer", email: "viewer@example.test", aal: "aal1" }))!;
  // A run a minute ago, and every kind of work with a tested model: nothing stands in the way.
  await t.su.query(`insert into ov.heartbeats (name, at, detail) values ('tick', $1, '{}') on conflict (name) do update set at = excluded.at`, [new Date(NOW.getTime() - 60_000)]);
  await t.su.query(`insert into ov.settings (key, value) values ('model.candidates', $1) on conflict (key) do update set value = excluded.value`, [JSON.stringify([MODEL_DOUBLE_ID])]);
  await t.db.tx("ov_gate", async (g) => {
    for (const k of AI_TASKS) await issueCertificates(g, { capability: k.id, modelId: MODEL_DOUBLE_ID, report: { fixture: "test" }, at: NOW });
  });
});
afterAll(async () => t?.drop());

describe("the one state and what needs the reader", () => {
  it("says it is working and asks for nothing while nothing stands in the way", async () => {
    const g = await stands(owner, null);
    expect(g.status).toMatchObject({ tone: "good", label: "Working", note: "Running by itself", href: "/activity" });
    expect(g.needs).toEqual([]);
    expect(g.facts).toMatchObject({ held: null, resuming: false });
  });

  it("waits for AI credit once the provider refuses for want of it, and asks only the owner", async () => {
    await refuse();
    const g = await stands(owner, null);
    expect(g.status).toMatchObject({ tone: "warn", label: "Waiting for AI credit", href: "/accounts/ai" });
    expect(g.needs.map((n) => [n.id, n.title, n.link.href, n.link.external])).toEqual([["credit", "Add AI credit", CREDIT_PAGE, true]]);
    expect(g.facts).toMatchObject({ held: "needs credit", resuming: false });
    // The balance, when it was read, is part of the one line.
    expect((await stands(owner, -68)).needs[0]!.note).toContain("Balance −$0.68");
    // Credit is the owner's alone: nobody else is asked for it.
    const staff = await stands(viewer, null);
    expect(staff.status.label).toBe("Waiting for AI credit");
    expect(staff.needs).toEqual([]);
  });

  it("stops asking the moment credit is back, before the next run has cleared the record", async () => {
    const g = await stands(owner, 500);
    expect(g.status).toMatchObject({ tone: "good", label: "Working", note: "Credit received. Writing resumes within minutes." });
    expect(g.needs).toEqual([]);
    expect(g.facts).toMatchObject({ held: null, resuming: true });
  });

  it("is plainly working again once the run has cleared the record, and says so early when the balance is used up", async () => {
    await t.db.tx("ov_app", (c) => closeProviderWait(c, NOW));
    expect((await stands(owner, 500)).status).toMatchObject({ label: "Working", note: "Running by itself" });
    const g = await stands(owner, 0);
    expect(g.status.label).toBe("Waiting for AI credit");
    expect(g.needs.map((n) => n.id)).toEqual(["credit"]);
  });
});
