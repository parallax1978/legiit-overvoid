// The conversational CMO's tools (src/cmo/service.ts) against a real database: who the chat acts as, what it may
// write, and that the database refuses everything else from the chat even when the person holds the authority.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { freshDb, type TestDb } from "../support/db";
import { bootstrap } from "../../src/db/bootstrap";
import { TEST_HOST } from "../support/harness";
import * as cmo from "../../src/cmo/service";
import { setReviewControl, setPriorities } from "../../src/web/dashboard/write";
import { AuthRequired, Forbidden, type WebSession } from "../../src/web/session";
import { InvalidInput } from "../../src/web/dashboard/write";

const NOW = new Date("2027-01-04T12:00:00Z");
let t: TestDb;
const u: Record<string, string> = {};
const principal = (key: string) => ({ authenticator: cmo.CHAT_AUTHENTICATOR, principalId: u[key]!, attributes: { email: `${key}@example.test` } });
const chat = (key: string) => cmo.chatSession(t.db, principal(key));

beforeAll(async () => {
  t = await freshDb();
  const c = await t.su.connect();
  try {
    await bootstrap(c, { env: "test", projectRef: t.name, host: TEST_HOST, now: NOW });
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
  await add("editor", ["instruction_editor"]);
  await add("leaver", ["operator"]);
  await t.su.query(`insert into ov.accounts (id, identity, channel, provider, external_id, display_name) values ('acct-x', 'legiit', 'x', 'x', 'L1', 'Legiit on X')`);
  // One sent post that is public, one queued post, both on X.
  // Only the reconciler may record delivery, so the sent post is recorded the way production records it.
  const asset = (await t.su.query(`insert into ov.assets (kind, channel) values ('post', 'x') returning id`)).rows[0].id;
  const version = (await t.su.query(`insert into ov.asset_versions (asset_id, version, content, content_hash, quality_passed) values ($1, 1, '{"text":"fixture"}', 'h1', true) returning id`, [asset])).rows[0].id;
  const gate = (await t.su.query(`insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome) values ('send', 'asset_version', $1, 'h1', 'seller-rule/1', true, 'pass') returning id`, [version])).rows[0].id;
  const sent = (await t.su.query(`insert into ov.actions (action_key, channel, operation, account_id, kind, content_hash, state, wake_at, asset_version_id, send_gate_id) values ('k-sent', 'x', 'x.post.create', 'acct-x', 'post', 'h1', 'eligible', $1, $2, $3) returning id`, [NOW, version, gate])).rows[0].id;
  await t.db.tx("ov_reconciler", (rc) =>
    rc.query(`update ov.actions set state = 'verified', public_url = 'https://x.com/legiit/status/1', verified_at = $2, external_id = '1' where id = $1`, [sent, new Date(NOW.getTime() - 3600_000)]),
  );
  await t.su.query(`insert into ov.actions (action_key, channel, operation, account_id, kind, content_hash, state, wake_at) values ('k-queued', 'x', 'x.post.create', 'acct-x', 'post', 'h2', 'scheduled', $1)`, [new Date(NOW.getTime() + 3600_000)]);
});
afterAll(async () => t?.drop());

describe("who the chat acts as", () => {
  it("only a dashboard-authenticated principal of an invited, active person; always via chat, never with the second step", async () => {
    await expect(cmo.chatSession(t.db, null)).rejects.toBeInstanceOf(AuthRequired);
    await expect(cmo.chatSession(t.db, { authenticator: "local-dev", principalId: "local-dev", attributes: {} })).rejects.toBeInstanceOf(AuthRequired);
    await expect(cmo.chatSession(t.db, { ...principal("viewer"), principalId: u.owner! })).rejects.toBeInstanceOf(AuthRequired);
    const s = await chat("owner");
    expect(s).toMatchObject({ via: "chat", stepUp: false, isOwner: true });
  });

  it("a deactivated person loses the chat at their next call", async () => {
    await chat("leaver");
    await t.su.query(`update ov.users set active = false where id = $1`, [u.leaver]);
    await expect(chat("leaver")).rejects.toBeInstanceOf(AuthRequired);
  });
});

describe("reads answer from the records", () => {
  it("every read works for a viewer on a fresh install", async () => {
    const s = await chat("viewer");
    const o = (await cmo.overview(t.db, s, NOW)) as any;
    expect(o.decisionsWaiting.decideOn).toMatch(/dashboard/);
    expect(Array.isArray(o.stages)).toBe(true);
    expect((await cmo.activity(t.db, s, NOW, { channel: "x" })) as any).toMatchObject({ channel: "x" });
    expect(((await cmo.activity(t.db, s, NOW, {})) as any).delivered).toHaveLength(1);
    expect(await cmo.results(t.db, s, NOW)).toBeTruthy();
    expect(await cmo.learning(t.db, s)).toBeTruthy();
    expect(((await cmo.decisionsWaiting(t.db, s)) as any).decideOn).toMatch(/cannot approve/);
    expect(await cmo.costs(t.db, s, NOW)).toBeTruthy();
    expect(((await cmo.paid(t.db, s)) as any).openProposals).toEqual([]);
    expect(await cmo.opportunities(t.db, s, { product: "marketplace" })).toEqual([]);
    expect(await cmo.developerTickets(t.db, s)).toEqual([]);
    expect(await cmo.connections(t.db, s)).toBeTruthy();
    await expect(cmo.inspectWork(t.db, s, { workOrderId: "not-a-uuid" })).rejects.toBeInstanceOf(InvalidInput);
  });

  it("content evidence keeps platform reach apart from visits, and says unknown with no visit source", async () => {
    const s = await chat("viewer");
    const sent = (await t.su.query(`select id from ov.actions where action_key = 'k-sent'`)).rows[0].id;
    await t.su.query(`insert into ov.action_metrics (action_id, metric, observed_at, age_hours, value, source, evidence_class) values ($1, 'views', $2, 1, 420, 'x.post.metrics', 'live'), ($1, 'link_clicks', $2, 1, null, 'x.post.metrics', 'live')`, [sent, NOW]);
    const e = (await cmo.contentEvidence(t.db, s, NOW, { channel: "x", days: 7 })) as any;
    expect(e.visitSourceConnected).toBe(false);
    expect(e.items[0]).toMatchObject({ platformReported: { views: 420, link_clicks: "not reported" }, visits: "unknown: no visit source is connected", proven: "unknown" });
    // The dashboard's measurement stage reads the same stored results.
    const stages = ((await cmo.overview(t.db, s, NOW)) as any).stages as Array<{ key: string; state: string }>;
    expect(stages.find((x) => x.key === "measurement")?.state).toBe("done");
  });
});

describe("what the chat may change", () => {
  it("records a direction for an instruction editor, marked as from the chat and approving no spending", async () => {
    await expect(cmo.recordDirection(t.db, await chat("viewer"), { text: "More agency owners to the SEO category" })).rejects.toBeInstanceOf(Forbidden);
    const r = await cmo.recordDirection(t.db, await chat("editor"), { text: "Get more qualified agency owners to the Legiit SEO category over the next 30 days. Show paid tests separately.", products: ["marketplace"], horizonDays: 30, paidTestsSeparately: true });
    const row = (await t.su.query(`select structured, created_by from ov.cmo_directions where id = $1`, [r.directionId])).rows[0];
    expect(row.created_by).toBe(u.editor);
    expect(row.structured).toMatchObject({ source: "chat", approvesSpending: false, horizonDays: 30 });
    const audit = (await t.su.query(`select detail from ov.audit_log where subject = $1`, [r.directionId])).rows[0];
    expect(audit.detail).toEqual({ via: "chat" });
  });

  it("refuses a direction to recruit sellers, and keeps a buyer direction that mentions freelancers", async () => {
    const s = await chat("owner");
    await expect(cmo.recordDirection(t.db, s, { text: "Encourage buyers to become a seller on Legiit and create their first gig" })).rejects.toThrow(/never recruits/);
    await expect(cmo.recordDirection(t.db, s, { text: "Promote 'Hire an SEO freelancer' to agency owners" })).resolves.toMatchObject({ recorded: true });
  });

  it("pauses a channel for an operator: queued work is held, sent work is reported as sent, nothing is cancelled", async () => {
    await expect(cmo.pauseOrResume(t.db, await chat("viewer"), NOW, { scopeKind: "channel", scopeId: "x", paused: true })).rejects.toBeInstanceOf(Forbidden);
    const r = (await cmo.pauseOrResume(t.db, await chat("operator"), NOW, { scopeKind: "channel", scopeId: "x", paused: true, reason: "stop everything scheduled on X" })) as any;
    expect(r.done).toBe("paused");
    // What a pause does is said as it is: approved ads already running keep spending, and how to stop them.
    expect(r.note).toMatch(/does not stop approved ads already running/);
    expect(r.note).toMatch(/Revoke approval and stop/);
    expect(r.channel.sentAndPublic).toHaveLength(1);
    expect(r.channel.heldByPause).toHaveLength(1);
    expect(r.channel.scheduled).toHaveLength(0);
    expect(r.channel.cancelledOrRetired).toHaveLength(0);
    const p = (await t.su.query(`select changed_by from ov.pause_controls where scope_kind = 'channel' and scope_id = 'x'`)).rows[0];
    expect(p.changed_by).toBe(u.operator);
    const back = (await cmo.pauseOrResume(t.db, await chat("operator"), NOW, { scopeKind: "channel", scopeId: "x", paused: false })) as any;
    expect(back.channel.scheduled).toHaveLength(1);
  });

  it("the database refuses owner-only changes from the chat even for the owner", async () => {
    const owner: WebSession = await chat("owner");
    await expect(setReviewControl(t.db, owner, "review_a", false)).rejects.toThrow(/owner, signed in on the dashboard/);
    await expect(setPriorities(t.db, owner, { primary: ["marketplace", "command_center"] }, NOW)).rejects.toThrow();
    // A decision recorded from the chat is refused by the approval guard.
    await expect(
      t.db.tx("ov_web", (c) => c.query(`insert into ov.approval_decisions (decision_item_id, decider, verdict, covers, via) values (gen_random_uuid(), $1, 'approve', '[]', 'chat')`, [u.owner]), { "ov.actor_user_id": u.owner!, "ov.actor_via": "chat" }),
    ).rejects.toThrow();
  });
});
