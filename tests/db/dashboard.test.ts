// The dashboard service layer: decisions waiting with each requirement's authority, overlapping approvals, step-up for
// purchases, owner-only controls, pauses, grants, people, and every read section on a fresh install.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { freshDb, type TestDb } from "../support/db";
import { bootstrap } from "../../src/db/bootstrap";
import { TEST_HOST } from "../support/harness";
import { holdForReview } from "../../src/engine/decisions";
import { resolveSession, Forbidden, StepUpRequired, type WebSession } from "../../src/web/session";
import * as read from "../../src/web/dashboard/read";
import * as write from "../../src/web/dashboard/write";
import { issueCertificates } from "../../src/roles/harness";

const NOW = new Date("2027-01-04T12:00:00Z");
let t: TestDb;
const S: Record<string, WebSession> = {};

async function held(key: string, kinds: string[], payload: Record<string, unknown>, recipients: unknown[] = [{ id: "c1", name: "Pat", address: "pat@example.test" }]) {
  const a = (await t.su.query(
    `insert into ov.actions (action_key, channel, operation, account_id, kind, content_hash, state, wake_at, payload, recipients, conversation_id)
     values ($1, 'email', 'email.reply', 'acct-legiit', 'reply', $1, 'eligible', $2, $3, $4, gen_random_uuid()) returning *`,
    [key, NOW, payload, JSON.stringify(recipients)],
  )).rows[0];
  const c = await t.su.connect();
  try {
    return (await holdForReview(c, a, kinds as never, NOW, null)).itemId;
  } finally {
    c.release();
  }
}

beforeAll(async () => {
  t = await freshDb();
  const c = await t.su.connect();
  try {
    await bootstrap(c, { env: "test", projectRef: t.name, host: TEST_HOST, now: NOW });
  } finally {
    c.release();
  }
  const people: Array<[string, string[], boolean]> = [["owner", ["owner"], true], ["reviewer", ["reviewer"], false], ["approver", ["purchase_approver"], false], ["operator", ["operator"], false], ["viewer", ["viewer"], false]];
  for (const [k, roles, owner] of people) {
    const id = (await t.su.query(`insert into ov.users (email, display_name, is_owner) values ($1, $2, $3) returning id`, [`${k}@example.test`, k, owner])).rows[0].id;
    for (const r of roles) await t.su.query(`insert into ov.user_roles (user_id, role) values ($1, $2)`, [id, r]);
  }
  for (const [k] of people) S[k] = (await resolveSession(t.db, { authUserId: k, email: `${k}@example.test`, aal: "aal1" }))!;
  S.approverStepped = (await resolveSession(t.db, { authUserId: "approver", email: "approver@example.test", aal: "aal2" }))!;
  S.ownerStepped = (await resolveSession(t.db, { authUserId: "owner", email: "owner@example.test", aal: "aal2" }))!;
  await t.su.query(`insert into ov.accounts (id, identity, channel, provider, external_id, display_name) values
    ('acct-legiit', 'legiit', 'email', 'getresponse', 'L1', 'Legiit newsletter'), ('acct-chris', 'chris_personal', 'x', 'x', 'C1', 'Chris on X')`);
});
afterAll(async () => t?.drop());

const view = (s: WebSession) => t.db.tx("ov_web", (c) => read.decisionsWaiting(c, s), { "ov.actor_user_id": s.userId, "ov.actor_via": "dashboard" });
const state = async (itemId: string) => (await t.su.query(`select a.state from ov.actions a join ov.decision_items d on d.current_action_id = a.id where d.id = $1`, [itemId])).rows[0].state;

describe("decisions waiting", () => {
  it("shows each requirement with who may decide it; a staff approval leaves rule C open in the same entry", async () => {
    const item = await held("guest-reply", ["review_a", "rule_c"], { text: "Chris would love to join your podcast as a guest." });
    const rv = (await view(S.reviewer!)).find((d) => d.id === item)!;
    expect(rv.requirements.map((r) => [r.kind, r.youCanDecide])).toEqual([["review_a", true], ["rule_c", false]]);
    expect(rv.preview.recipients[0]).toMatchObject({ name: "Pat" });
    const r1 = await write.decide(t.db, S.reviewer!, { itemIds: [item], verdict: "approve" }, NOW);
    expect(r1[0]).toMatchObject({ decided: ["review_a"], stillOpen: ["rule_c"], rejected: false });
    expect(await state(item)).toBe("pending_review");
    expect((await t.su.query(`select count(*)::int n from ov.decision_items where item_key like 'conversation:%' and state = 'waiting' and id = $1`, [item])).rows[0].n).toBe(1);
    const ov = (await view(S.owner!)).find((d) => d.id === item)!;
    expect(ov.requirements.find((r) => r.kind === "rule_c")!.youCanDecide).toBe(true);
    await write.decide(t.db, S.owner!, { itemIds: [item], verdict: "approve" }, NOW);
    expect(await state(item)).toBe("scheduled");
  });
  it("a person without authority cannot decide, and an entry that is no longer waiting is refused", async () => {
    const item = await held("plain-reply", ["review_a"], { text: "Thanks for the note." });
    await expect(write.decide(t.db, S.viewer!, { itemIds: [item], verdict: "approve" }, NOW)).rejects.toThrow(Forbidden);
    await expect(write.decide(t.db, S.approver!, { itemIds: [item], verdict: "approve" }, NOW)).rejects.toThrow(Forbidden);
    await write.decide(t.db, S.reviewer!, { itemIds: [item], verdict: "reject", note: "tone" }, NOW);
    expect(await state(item)).toBe("declined");
    await expect(write.decide(t.db, S.reviewer!, { itemIds: [item], verdict: "approve" }, NOW)).rejects.toThrow(/no longer waiting/);
  });
  it("a reply that commits money needs review A and a purchase approval made with the second sign-in step", async () => {
    const item = await held("fee-reply", ["review_a", "purchase"], { text: "We accept the $500 placement fee.", financial: { amountMinor: 50_000, currency: "USD" } });
    await expect(write.decide(t.db, S.approver!, { itemIds: [item], verdict: "approve" }, NOW)).rejects.toThrow(StepUpRequired);
    const r = await write.decide(t.db, S.approverStepped!, { itemIds: [item], verdict: "approve" }, NOW);
    expect(r[0]).toMatchObject({ decided: ["purchase"], stillOpen: ["review_a"] });
    await write.decide(t.db, S.reviewer!, { itemIds: [item], verdict: "approve" }, NOW);
    expect(await state(item)).toBe("scheduled");
  });
  it("Chris approves a list of pitches at once", async () => {
    const a = await held("pitch-1", ["rule_c"], { text: "Chris on scaling SEO agencies, for your show." }, [{ id: "h1" }]);
    const b = await held("pitch-2", ["rule_c"], { text: "Chris on hiring freelancers well, for your show." }, [{ id: "h2" }]);
    const r = await write.decide(t.db, S.owner!, { itemIds: [a, b], verdict: "approve" }, NOW);
    expect(r.map((x) => x.stillOpen)).toEqual([[], []]);
    expect([await state(a), await state(b)]).toEqual(["scheduled", "scheduled"]);
  });
});

describe("controls", () => {
  it("only the owner switches review A or B, each on its own, with history", async () => {
    await expect(write.setReviewControl(t.db, S.reviewer!, "review_a", false)).rejects.toThrow(Forbidden);
    await write.setReviewControl(t.db, S.owner!, "review_a", false);
    const rows = (await t.su.query(`select control, enabled from ov.review_controls order by control`)).rows;
    expect(rows).toEqual([{ control: "review_a", enabled: false }, { control: "review_b", enabled: true }, { control: "review_o", enabled: false }]);
    expect((await t.su.query(`select count(*)::int n from ov.review_control_history where control = 'review_a'`)).rows[0].n).toBe(1);
    await write.setReviewControl(t.db, S.owner!, "review_a", true);
  });
  it("the one pause for everything, by an operator; a viewer cannot", async () => {
    await expect(write.setPause(t.db, S.viewer!, { scopeKind: "org", scopeId: "x", paused: true })).rejects.toThrow(Forbidden);
    await write.setPause(t.db, S.operator!, { scopeKind: "org", scopeId: "ignored", paused: true, reason: "checking" });
    const st = await t.db.tx("ov_web", (c) => read.status(c, NOW), { "ov.actor_user_id": S.viewer!.userId, "ov.actor_via": "dashboard" });
    expect(st.orgPaused).toBe(true);
    expect(st.pauses[0]).toMatchObject({ scopeKind: "org", scopeId: "*", by: "operator" });
    await write.setPause(t.db, S.operator!, { scopeKind: "org", scopeId: "*", paused: false });
  });
  it("priorities are the owner's: a new version, never an edit", async () => {
    const input = { classes: { marketplace: "primary", command_center: "primary", legiit_leads: "distant_third", courses: "eligible", other_verified: "eligible", seller_plus: "low", seller_advertising: "low" }, override: { minEvidence: 0.8, minRelevance: 0.7, maxHoursToClose: 48, maxPrimaryDelayCost: 0.1 }, weights: { primary: 1, distant_third: 0.5, eligible: 0.5, low: 0.35 }, rationale: "Tighter evidence bar." };
    await expect(write.setPriorities(t.db, S.operator!, input, NOW)).rejects.toThrow(Forbidden);
    const rec = await write.setPriorities(t.db, S.owner!, input, NOW);
    const p = await t.db.tx("ov_web", (c) => read.priorities(c), { "ov.actor_user_id": S.owner!.userId, "ov.actor_via": "dashboard" });
    expect(p!.version).toBe(rec.version);
    expect(p!.record.basis.status).toBe("owner_set");
  });
  it("grants: staff grant Legiit accounts; Chris's personal accounts need the owner", async () => {
    await write.grantAccount(t.db, S.operator!, { accountId: "acct-legiit", operations: ["email.send"] }, NOW);
    await expect(write.grantAccount(t.db, S.operator!, { accountId: "acct-chris", operations: ["x.post"] }, NOW)).rejects.toThrow(Forbidden);
    await write.grantAccount(t.db, S.owner!, { accountId: "acct-chris", operations: ["x.post"] }, NOW);
    await write.grantAccount(t.db, S.operator!, { accountId: "acct-legiit", operations: ["email.send", "email.reply"] }, NOW);
    const conns = await t.db.tx("ov_web", (c) => read.connections(c), { "ov.actor_user_id": S.viewer!.userId, "ov.actor_via": "dashboard" });
    expect(conns.accounts.find((a) => a.id === "acct-legiit")!.grant!.operations).toEqual(["email.send", "email.reply"]);
    expect((await t.su.query(`select count(*)::int n from ov.grants where account_id = 'acct-legiit'`)).rows[0].n).toBe(2);
  });
  it("people and roles are the owner's to manage", async () => {
    await expect(write.invitePerson(t.db, S.operator!, { email: "new@example.test", name: "New", roles: ["viewer"] })).rejects.toThrow(Forbidden);
    const id = await write.invitePerson(t.db, S.owner!, { email: "new@example.test", name: "New", roles: ["viewer", "reviewer"] });
    await write.setPersonRoles(t.db, S.owner!, id, ["viewer"]);
    expect((await t.su.query(`select array_agg(role) r from ov.user_roles where user_id = $1`, [id])).rows[0].r).toEqual(["viewer"]);
    await write.setPersonActive(t.db, S.owner!, id, false);
    expect(await resolveSession(t.db, { authUserId: "n", email: "new@example.test", aal: "aal2" })).toBeNull();
  });
  it("a purchase approver states the values a proposal needs; a job builds the version", async () => {
    const p = (await t.su.query(`insert into ov.paid_proposals (platform, account_id, needs, draft) values ('google_ads', null, '{amount}', '{"spec":{}}') returning id`)).rows[0].id;
    await expect(write.setPaidValues(t.db, S.reviewer!, p, { amountMinor: 20_000 }, NOW)).rejects.toThrow(Forbidden);
    await expect(write.setPaidValues(t.db, S.approver!, p, { amountMinor: -5 }, NOW)).rejects.toThrow(write.InvalidInput);
    await write.setPaidValues(t.db, S.approver!, p, { amountMinor: 20_000, currency: "USD" }, NOW);
    const row = (await t.su.query(`select requested, requested_by from ov.paid_proposals where id = $1`, [p])).rows[0];
    expect(row).toEqual({ requested: { amountMinor: 20_000, currency: "USD" }, requested_by: S.approver!.userId });
    expect((await t.su.query(`select count(*)::int n from ov.jobs where class = 'paid_version' and payload->>'proposalId' = $1`, [p])).rows[0].n).toBe(1);
  });
  it("instructions and directions need the instruction-editor role", async () => {
    await expect(write.addSharedInstruction(t.db, S.reviewer!, { scope: "global", text: "Use plain English." })).rejects.toThrow(Forbidden);
    await expect(write.addSharedInstruction(t.db, S.owner!, { scope: "nonsense", text: "x" })).rejects.toThrow(write.InvalidInput);
    await write.addSharedInstruction(t.db, S.owner!, { scope: "global", text: "Use plain English." });
    await write.addDirection(t.db, S.owner!, "Focus on Command Center this week.");
    const ins = await t.db.tx("ov_web", (c) => read.instructions(c), { "ov.actor_user_id": S.viewer!.userId, "ov.actor_via": "dashboard" });
    expect(ins.shared[0]).toMatchObject({ scope: "global", by: "owner" });
    expect(ins.directions[0]).toMatchObject({ text: "Focus on Command Center this week.", status: "active" });
  });

  it("staff lists: an instruction editor saves one, attributed and audited; bad lines and recruitment wording are refused; the change queues a source sync", async () => {
    const asViewer = <T>(fn: (c: import("pg").PoolClient) => Promise<T>) => t.db.tx("ov_web", fn, { "ov.actor_user_id": S.viewer!.userId, "ov.actor_via": "dashboard" });
    expect((await asViewer((c) => read.staffLists(c))).map((l) => [l.key, l.items.length])).toEqual([["listening_queries", 0], ["ai_panel_questions", 0], ["watched_pages", 0], ["podcast_feeds", 0], ["podcast_shows", 0], ["speaking_events", 0]]);
    await expect(write.setStaffList(t.db, S.operator!, "watched_pages", "https://example.org/resources")).rejects.toThrow(Forbidden);
    await expect(write.setStaffList(t.db, S.owner!, "nonsense", "x")).rejects.toThrow(write.InvalidInput);
    await expect(write.setStaffList(t.db, S.owner!, "watched_pages", "https://example.org/resources\nftp://example.org/file")).rejects.toThrow(/Line 2 is not a web address/);
    await expect(write.setStaffList(t.db, S.owner!, "listening_queries", "need a logo designer\nlooking for freelance work become a seller")).rejects.toThrow(/Line 2 looks for people seeking freelance or seller work/);
    // The web role cannot write a list behind the dashboard's back either.
    await expect(asViewer((c) => c.query(`insert into ov.staff_lists (key, items) values ('podcast_shows', '[]')`))).rejects.toThrow(/role instruction_editor required/);

    const r = await write.setStaffList(t.db, S.owner!, "watched_pages", " https://example.org/resources \n\nhttps://example.org/resources\nhttps://example.net/best-seo-tools ");
    expect(r).toEqual({ title: "Watched pages", count: 2, changed: true });
    const lists = await asViewer((c) => read.staffLists(c));
    expect(lists.find((l) => l.key === "watched_pages")).toMatchObject({ items: ["https://example.org/resources", "https://example.net/best-seo-tools"], by: "owner" });
    expect((await t.su.query(`select updated_by from ov.staff_lists where key = 'watched_pages'`)).rows[0].updated_by).toBe(S.owner!.userId);
    expect((await t.su.query(`select detail from ov.audit_log where action = 'staff_list.set' and subject = 'watched_pages'`)).rows[0].detail).toMatchObject({ added: ["https://example.org/resources", "https://example.net/best-seo-tools"], removed: [], count: 2 });
    expect((await t.su.query(`select count(*)::int n from ov.jobs where class = 'sources_sync' and payload->>'list' = 'watched_pages' and state = 'queued'`)).rows[0].n).toBe(1);
    // Saving the same list again changes nothing and queues nothing more.
    expect(await write.setStaffList(t.db, S.owner!, "watched_pages", "https://example.org/resources\nhttps://example.net/best-seo-tools")).toMatchObject({ changed: false });
    expect((await t.su.query(`select count(*)::int n from ov.audit_log where action = 'staff_list.set'`)).rows[0].n).toBe(1);
  });
});

describe("stages and isolation", () => {
  const asViewer = <T>(fn: (c: import("pg").PoolClient) => Promise<T>) => t.db.tx("ov_web", fn, { "ov.actor_user_id": S.viewer!.userId, "ov.actor_via": "dashboard" });
  it("stages come from evidence: deployed is done, nothing later is shown before its evidence exists", async () => {
    const st = await asViewer((c) => read.stages(c, NOW));
    expect(st.map((x) => [x.key, x.state])).toEqual([
      ["deployed", "done"], ["activated", "pending"], ["unattended", "pending"], ["delivery", "pending"], ["measurement", "pending"], ["adaptation", "pending"], ["improvement", "pending"],
    ]);
    expect(st.find((x) => x.key === "delivery")!.waitingOn).toMatch(/first real delivery/);
  });
  it("activation needs a grant, an operation whose checks passed and the certified models its work needs, and says which is missing", async () => {
    const activated = async () => (await asViewer((c) => read.stages(c, NOW))).find((x) => x.key === "activated")!;
    await t.su.query(`insert into ov.accounts (id, identity, channel, provider, external_id, display_name) values ('acct-stage', 'legiit', 'x', 'x', 'ext-stage', 'Stage') on conflict do nothing`);
    const g = (await t.su.query(`insert into ov.grants (account_id, identity, operations, granted_by) values ('acct-stage', 'legiit', '{x.posts.create}', $1) returning id`, [S.owner!.userId])).rows[0].id;
    try {
      await t.su.query(`insert into ov.capability_status (operation, account_id, status) values ('x.posts.create', 'acct-stage', 'needs_connection')`);
      expect(await activated()).toMatchObject({ state: "pending" });
      expect((await activated()).waitingOn).toMatch(/^a passing per-operation check/);
      // A passed read-only check leaves the operation implemented but unverified: that already counts.
      await t.su.query(`update ov.capability_status set status = 'implemented_unverified' where account_id = 'acct-stage'`);
      expect(await activated()).toMatchObject({ state: "pending" });
      expect((await activated()).waitingOn).toMatch(/models certified by the private model gate.*strategy, write, classify, review/);
      // A certificate for some other capability is not the one this work needs.
      await t.su.query(`insert into ov.model_certificates (capability, model_id, instructions_hash, tools_hash, validators_hash, cert_hash) values ('copywriter', 'provider/model-2026-12-01', 'i', 't', 'v', 'stage-cert')`);
      expect(await activated()).toMatchObject({ state: "pending" });
      // The private gate passes the capabilities original work runs: strategy, writing, the seller-rule check, review.
      await t.db.tx("ov_gate", async (c) => {
        for (const cap of ["strategy", "write", "classify", "review"]) {
          await c.query(`insert into ov.settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value`, [`model.capability.${cap}`, { modelId: "provider/model-2026-12-01" }]);
          await issueCertificates(c, { capability: cap, modelId: "provider/model-2026-12-01", report: { fixture: "stage test" }, at: NOW });
        }
      });
      expect(await activated()).toMatchObject({ state: "done" });
      expect((await activated()).evidence).toMatch(/acct-stage: x\.posts\.create \(original\).*models certified for classify, review, strategy, write/);
    } finally {
      await t.su.query(`delete from ov.model_certificates where cert_hash = 'stage-cert' or report->>'fixture' = 'stage test'`);
      await t.su.query(`delete from ov.settings where key like 'model.capability.%'`);
      await t.su.query(`delete from ov.capability_status where account_id = 'acct-stage'`);
      await t.su.query(`update ov.grants set revoked_at = now() where id = $1`, [g]);
    }
  });
  it("an operator releases an isolated job class, its exception closes, and the class can be isolated again", async () => {
    await t.su.query(`insert into ov.job_class_isolation (job_class, isolated_at, reason) values ('discover', $1, 'usage 900 > 5 × p99 100')`, [NOW]);
    await t.su.query(`insert into ov.exceptions (kind, scope, summary, if_no_answer) values ('usage_outlier', 'job_class:discover', 'isolated', 'stays isolated')`);
    expect((await asViewer((c) => read.isolatedJobClasses(c))).map((j) => j.jobClass)).toEqual(["discover"]);
    await expect(write.releaseJobClass(t.db, S.viewer!, "discover", NOW)).rejects.toThrow(Forbidden);
    await expect(t.db.tx("ov_web", (c) => c.query(`update ov.job_class_isolation set reason = 'edited' where job_class = 'discover'`), { "ov.actor_user_id": S.operator!.userId, "ov.actor_via": "dashboard" })).rejects.toThrow(/only release/);
    await write.releaseJobClass(t.db, S.operator!, "discover", NOW);
    const row = (await t.su.query(`select released_by from ov.job_class_isolation where job_class = 'discover'`)).rows[0];
    expect(row.released_by).toBe(S.operator!.userId);
    expect((await t.su.query(`select state from ov.exceptions where scope = 'job_class:discover'`)).rows[0].state).toBe("resolved");
    // The monitor's insert re-isolates a released class (the same statement ops.ts runs as ov_app).
    const again = await t.db.tx("ov_app", (c) => c.query(`insert into ov.job_class_isolation (job_class, isolated_at, reason) values ('discover', $1, 'again')
       on conflict (job_class) do update set isolated_at = excluded.isolated_at, reason = excluded.reason, released_at = null, released_by = null
       where ov.job_class_isolation.released_at is not null returning job_class`, [NOW]));
    expect(again.rowCount).toBe(1);
    expect((await asViewer((c) => read.isolatedJobClasses(c))).map((j) => j.reason)).toEqual(["again"]);
  });

  it("lists dead jobs; only an operator replays one, only from dead, attributed, with its attempts counted afresh", async () => {
    const j = (await t.su.query(`insert into ov.jobs (key, class, payload, state, due_at, attempts, last_error, updated_at) values ('produce:wo-dead', 'produce', '{"workOrderId": "wo-dead"}', 'dead', $1, 5, 'model call timed out', $1) returning id`, [NOW])).rows[0].id as string;
    const list = await asViewer((c) => read.deadJobs(c));
    expect(list.total).toBe(1);
    expect(list.jobs[0]).toMatchObject({ id: j, jobClass: "produce", subject: "workOrderId wo-dead", error: "model call timed out", replays: 0, resumedAlready: false });
    await expect(write.replayJob(t.db, S.viewer!, j, NOW)).rejects.toThrow(Forbidden);
    const asOperator = <T>(fn: (c: import("pg").PoolClient) => Promise<T>) => t.db.tx("ov_web", fn, { "ov.actor_user_id": S.operator!.userId, "ov.actor_via": "dashboard" });
    // The web role moves a job only from dead to queued, and touches nothing else on it.
    await expect(asOperator((c) => c.query(`update ov.jobs set state = 'succeeded' where id = $1`, [j]))).rejects.toThrow(/only replay a dead job/);
    await expect(asOperator((c) => c.query(`update ov.jobs set payload = '{}' where id = $1`, [j]))).rejects.toThrow(/permission denied/);
    await write.replayJob(t.db, S.operator!, j, NOW);
    const row = (await t.su.query(`select state, attempts, replays, replayed_by from ov.jobs where id = $1`, [j])).rows[0];
    expect(row).toEqual({ state: "queued", attempts: 0, replays: 1, replayed_by: S.operator!.userId });
    expect((await t.su.query(`select count(*)::int n from ov.audit_log where action = 'job.replay' and subject = $1`, [j])).rows[0].n).toBe(1);
    await expect(write.replayJob(t.db, S.operator!, j, NOW)).rejects.toThrow(write.InvalidInput);
    expect((await asViewer((c) => read.deadJobs(c))).total).toBe(0);
  });
});

describe("openings nobody is pitched for", () => {
  it("lists a call for speakers without an address and a contact the rules do not settle, with the reason, once per page", async () => {
    const add = (url: string, kind: string, meta: Record<string, unknown>, family = "20-events", key = url) =>
      t.su.query(`insert into ov.findings (family, kind, summary, quote, url, observed_at, products, evidence_strength, meta, dedupe_key, signal_ids) values ($1, $2, 'summary', 'Call for speakers', $3, $4, '{}', 0.7, $5, $6, '{}')`, [family, kind, url, NOW, JSON.stringify(meta), key]);
    await add("https://conf.example/speak", "speaking_invitation", { title: "Speak at Conf", contact: null, eligibility: null });
    await add("https://partner.example/join", "partner_candidate", { title: "Partner Co", contact: "hello@partner.example", eligibility: { status: "unknown", reasons: ["no rules recorded for BR"] } }, "17-partnerships");
    await add("https://partner.example/join", "partner_candidate", { title: "Partner Co", contact: "hello@partner.example", eligibility: { status: "unknown", reasons: ["no rules recorded for BR"] } }, "15-outreach", "same page, other family");
    await add("https://ok.example/join", "partner_candidate", { title: "Ok Co", contact: "hello@ok.example", eligibility: { status: "eligible", reasons: [] } }, "17-partnerships");
    const o = (await t.db.tx("ov_web", (c) => read.activity(c, NOW), { "ov.actor_user_id": S.viewer!.userId, "ov.actor_via": "dashboard" })).openings;
    expect(o.total).toBe(2);
    expect(o.items.map((x) => [x.url, x.kind, x.chrisOnly])).toEqual([["https://conf.example/speak", "Speaking slot", true], ["https://partner.example/join", "Partnership", false]]);
    expect(o.items[0]!.reason).toMatch(/no email address/);
    expect(o.items[1]!.reason).toBe("No first email is sent: no rules recorded for BR.");
    // The page shows a few at a time and can reach the rest.
    const next = await t.db.tx("ov_web", (c) => read.openings(c, NOW, 1, 1), { "ov.actor_user_id": S.viewer!.userId, "ov.actor_via": "dashboard" });
    expect([next.total, next.items.map((x) => x.url)]).toEqual([2, ["https://partner.example/join"]]);
  });
});

describe("developer tickets", () => {
  it("puts real defects before new services that only wait for their page check", async () => {
    const add = (kind: string, at: string) => t.su.query(`insert into ov.tickets (family, url, kind, detail, dedupe_key, created_at) values ('04-seo', $1, $2, '{}', $1, $3)`, [`https://legiit.com/${kind}/${at}`, kind, at]);
    await add("relative_og_url", "2026-01-01T00:00:00Z");
    await add("unverified_destination", "2026-02-01T00:00:00Z");
    const seen = await t.db.tx("ov_web", (c) => read.tickets(c, 1), { "ov.actor_user_id": S.viewer!.userId, "ov.actor_via": "dashboard" });
    expect(seen.map((x) => x.kind)).toEqual(["relative_og_url"]);
  });
});

describe("every section reads on a fresh install, with unknown kept unknown", () => {
  it("renders status, activity, results, learning, costs, exceptions, connections, people and touches", async () => {
    const out = await t.db.tx(
      "ov_web",
      async (c) => ({
        status: await read.status(c, NOW),
        activity: await read.activity(c, NOW),
        results: await read.results(c, NOW),
        learning: await read.learning(c),
        costs: await read.costs(c, NOW),
        models: await read.models(c, NOW),
        exceptions: await read.exceptions(c),
        people: await read.people(c),
        touches: await read.touches(c, NOW),
        proposals: await read.proposalsNeedingValues(c),
        purchases: await read.purchases(c),
        tickets: await read.tickets(c),
      }),
      { "ov.actor_user_id": S.viewer!.userId, "ov.actor_via": "dashboard" },
    );
    expect(out.status.reviewControls.map((r) => r.control)).toEqual(["review_a", "review_b", "review_o"]);
    expect((out.results.day.visits as { status: string }).status).toBe("unknown");
    expect(out.touches.decisions.total).toBeGreaterThan(0);
    expect(out.touches.decisions.purchasesAndAds).toBe(1);
    expect(out.touches.decisions.speakingPitches).toBeGreaterThan(0);
    expect(out.touches.costPerVerifiedOutcome.amountMinor).toBeNull();
    expect(out.learning.operatingChoices.length).toBeGreaterThan(0);
    expect(out.people.find((p) => p.isOwner)!.roles).toEqual(["owner"]);
    expect(out.models.failedSwitches).toEqual([]);
  });
});
