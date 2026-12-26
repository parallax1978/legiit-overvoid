/**
 * What a person can change about the plan (the strategy) and its campaigns (src/web/dashboard/strategy-write.ts): only
 * the owner asks for a fresh plan, approves, rejects or rewords one, and leaves a proposed campaign out; only a
 * reviewer or the owner runs a campaign or leaves it out; a decision changes nothing but the decision, and a campaign
 * left out is handed back to the engine once (D-103). The plan and campaign rows are seeded directly, in the shapes
 * the strategy job writes; no model is called.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { freshDb, type TestDb } from "../support/db";
import { TEST_HOST } from "../support/harness";
import { bootstrap } from "../../src/db/bootstrap";
import { AuthRequired, Forbidden, resolveSession, type WebSession } from "../../src/web/session";
import { InvalidInput } from "../../src/web/dashboard/write";
import * as sw from "../../src/web/dashboard/strategy-write";
import { strategyRequest } from "../../src/app/(app)/strategy/request";

const NOW = new Date("2027-01-04T12:00:20Z");
let t: TestDb;
const S: Record<string, WebSession> = {};
const C: Record<string, string> = {};

beforeAll(async () => {
  t = await freshDb();
  const c = await t.su.connect();
  try {
    await bootstrap(c, { env: "test", projectRef: t.name, host: TEST_HOST, now: NOW });
  } finally {
    c.release();
  }
  for (const [k, roles, owner] of [["owner", ["owner"], true], ["reviewer", ["reviewer"], false], ["operator", ["operator"], false], ["editor", ["instruction_editor"], false], ["approver", ["purchase_approver"], false], ["viewer", ["viewer"], false]] as const) {
    const id = (await t.su.query(`insert into ov.users (email, display_name, is_owner) values ($1, $2, $3) returning id`, [`${k}@example.test`, k, owner])).rows[0].id;
    for (const r of roles) await t.su.query(`insert into ov.user_roles (user_id, role) values ($1, $2)`, [id, r]);
    S[k] = (await resolveSession(t.db, { authUserId: k, email: `${k}@example.test`, aal: "aal1" }))!;
  }
  const strategy = (await t.su.query(`insert into ov.strategies (version, body, inputs, input_hash, reason, created_at, state) values (1, $1, '{}', 'h1', 'first', $2, 'approved') returning id`, [{ summary: "Help owners who do their own marketing." }, new Date(NOW.getTime() - 3_600_000)])).rows[0].id;
  const campaign = async (key: string, state: string) =>
    (C[key] = (
      await t.su.query(`insert into ov.campaigns (key, strategy_id, product, title, state, seed, proposal, inputs) values ($1, $2, 'command_center', $3, $4, $5, $6, '{}') returning id`, [
        key, strategy, `Campaign ${key}`, state, { key, product: "command_center", themeId: "t1", title: `Campaign ${key}`, whyNow: "Owners are asking this week." }, state === "proposed" ? {} : { title: `Campaign ${key}`, opportunity: "Owners want a plan." },
      ])
    ).rows[0].id);
  for (const k of ["plan-a", "plan-b", "plan-c"]) await campaign(k, "ready");
  await campaign("still-planning", "proposed");
});
afterAll(async () => t?.drop());

const jobs = async (cls: string) => (await t.su.query(`select key, class, payload, state, due_at from ov.jobs where class = $1 order by created_at, key`, [cls])).rows;
const row = async (key: string) => (await t.su.query(`select * from ov.campaigns where key = $1`, [key])).rows[0];
const audits = async () => (await t.su.query(`select actor, action, subject from ov.audit_log where action like 'strategy.%' or action like 'campaign.%' order by id`)).rows;

describe("the strategy and campaign writes", () => {
  it("every export refuses a caller with no session, and writes nothing", async () => {
    const fns = Object.entries(sw).filter(([, v]) => typeof v === "function") as Array<[string, (...a: unknown[]) => Promise<unknown>]>;
    expect(fns.map(([k]) => k).sort()).toEqual(["decideCampaign", "decidePlan", "editPlan", "leaveCampaignOut", "refreshStrategy", "tellOvervoid"]);
    for (const [name, fn] of fns) await expect(fn(t.db, null, { key: "plan-a", verdict: "approve" }, NOW), name).rejects.toBeInstanceOf(AuthRequired);
    expect(await jobs("strategy")).toEqual([]);
    expect((await row("plan-a")).state).toBe("ready");
    expect(await audits()).toEqual([]);
  });

  it("only the owner asks for a fresh strategy; the request is one job a minute with the owner trigger", async () => {
    for (const who of ["reviewer", "operator", "editor", "approver", "viewer"]) await expect(sw.refreshStrategy(t.db, S[who]!, {}, NOW), who).rejects.toBeInstanceOf(Forbidden);
    expect(await jobs("strategy")).toEqual([]);
    // Nothing was asked for yet, so the screen has nothing to show.
    const request = () => t.db.tx("ov_web", (c) => strategyRequest(c), { "ov.actor_user_id": S.viewer!.userId, "ov.actor_via": "dashboard" });
    expect(await request()).toBeNull();

    expect(await sw.refreshStrategy(t.db, S.owner!, {}, NOW)).toEqual({ key: "strategy:owner:2027-01-04T12:00", queued: true });
    // A second press in the same minute adds nothing.
    expect(await sw.refreshStrategy(t.db, S.owner!, {}, new Date(NOW.getTime() + 20_000))).toEqual({ key: "strategy:owner:2027-01-04T12:00", queued: false });
    const queued = await jobs("strategy");
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ key: "strategy:owner:2027-01-04T12:00", class: "strategy", payload: { trigger: "owner" }, state: "queued" });
    expect(new Date(queued[0].due_at).toISOString()).toBe(NOW.toISOString());
    expect(await audits()).toEqual([{ actor: S.owner!.userId, action: "strategy.refresh_requested", subject: "strategy:owner:2027-01-04T12:00" }]);

    // The screen says it was asked for until a newer version exists; a finished job that wrote none says why.
    expect(await request()).toMatchObject({ state: "waiting", note: null });
    await t.su.query(`update ov.jobs set state = 'succeeded', result = $1 where class = 'strategy'`, [{ skipped: "no product has a verified fact yet" }]);
    expect(await request()).toMatchObject({ state: "finished", note: "no product has a verified fact yet" });
    await t.su.query(`insert into ov.strategies (version, body, inputs, input_hash, reason, created_at) values (2, $1, '{}', 'h2', 'owner asked', $2)`, [{ summary: "A newer version." }, new Date(NOW.getTime() + 60_000)]);
    expect(await request()).toBeNull();
  });

  it("a viewer cannot decide a campaign, nor can anyone without the reviewer role", async () => {
    for (const who of ["viewer", "operator", "editor", "approver"]) {
      await expect(sw.decideCampaign(t.db, S[who]!, { key: "plan-a", verdict: "approve" }, NOW), who).rejects.toBeInstanceOf(Forbidden);
      await expect(sw.decideCampaign(t.db, S[who]!, { key: "plan-a", verdict: "decline", note: "No" }, NOW), who).rejects.toBeInstanceOf(Forbidden);
    }
    expect(await row("plan-a")).toMatchObject({ state: "ready", decided_by: null, decided_at: null, decision_note: null });
    expect(await jobs("campaign_plan")).toEqual([]);
    // The database holds the same line if the application were bypassed.
    const raw = (who: string, sql: string) => t.db.tx("ov_web", (c) => c.query(sql), { "ov.actor_user_id": S[who]!.userId, "ov.actor_via": "dashboard" });
    await expect(raw("viewer", `update ov.campaigns set state = 'approved' where key = 'plan-a'`)).rejects.toThrow(/role reviewer required/);
    await expect(raw("reviewer", `update ov.campaigns set title = 'Rewritten' where key = 'plan-a'`)).rejects.toThrow(/only a campaign's decision/);
    await expect(raw("owner", `update ov.campaigns set proposal = '{}' where key = 'plan-a'`)).rejects.toThrow(/only a campaign's decision/);
  });

  it("an approval changes only the decision, queues nothing and publishes nothing", async () => {
    const before = await row("plan-a");
    const counts = async () => (await t.su.query(`select (select count(*) from ov.actions)::int as actions, (select count(*) from ov.work_orders)::int as work, (select count(*) from ov.opportunities)::int as opportunities, (select count(*) from ov.jobs where class <> 'strategy')::int as jobs`)).rows[0];
    const was = await counts();
    expect(await sw.decideCampaign(t.db, S.reviewer!, { key: "plan-a", verdict: "approve", note: "  Good plan.  " }, NOW)).toEqual({ key: "plan-a", state: "approved" });
    const after = await row("plan-a");
    const changed = Object.keys(after).filter((k) => JSON.stringify(after[k]) !== JSON.stringify(before[k])).sort();
    expect(changed).toEqual(["decided_at", "decided_by", "decision_note", "state", "updated_at"]);
    expect(after).toMatchObject({ state: "approved", decided_by: S.reviewer!.userId, decision_note: "Good plan." });
    expect(new Date(after.decided_at).toISOString()).toBe(NOW.toISOString());
    expect(await counts()).toEqual(was);
    expect((await audits()).at(-1)).toEqual({ actor: S.reviewer!.userId, action: "campaign.approved", subject: "plan-a" });
    // It runs: running it a second time is refused and leaves it as it is.
    await expect(sw.decideCampaign(t.db, S.owner!, { key: "plan-a", verdict: "approve" }, NOW)).rejects.toThrow(/already set to run/);
    expect((await row("plan-a")).state).toBe("approved");
    expect(await jobs("campaign_plan")).toEqual([]);
  });

  it("declining changes only the decision and hands the campaign back to the engine once", async () => {
    const before = await row("plan-b");
    expect(await sw.decideCampaign(t.db, S.owner!, { key: "plan-b", verdict: "decline", note: "Not this quarter." }, NOW)).toEqual({ key: "plan-b", state: "declined" });
    const after = await row("plan-b");
    expect(Object.keys(after).filter((k) => JSON.stringify(after[k]) !== JSON.stringify(before[k])).sort()).toEqual(["decided_at", "decided_by", "decision_note", "state", "updated_at"]);
    expect(after).toMatchObject({ state: "declined", decided_by: S.owner!.userId, decision_note: "Not this quarter." });
    const close = await jobs("campaign_plan");
    expect(close).toHaveLength(1);
    expect(close[0]).toMatchObject({ key: `campaign_plan:closed:${C["plan-b"]}`, class: "campaign_plan", payload: { campaignId: C["plan-b"], closed: true }, state: "queued" });
    await expect(sw.decideCampaign(t.db, S.owner!, { key: "plan-b", verdict: "decline" }, NOW)).rejects.toThrow(/already left out/);
    await expect(sw.decideCampaign(t.db, S.reviewer!, { key: "plan-b", verdict: "approve" }, NOW)).rejects.toThrow(/was left out/);
    expect(await jobs("campaign_plan")).toHaveLength(1);
    expect((await row("plan-b")).state).toBe("declined");
    // A note is optional, and one campaign's decision touches no other.
    await sw.decideCampaign(t.db, S.reviewer!, { key: "plan-c", verdict: "decline" }, NOW);
    expect(await row("plan-c")).toMatchObject({ state: "declined", decision_note: null });
    expect((await jobs("campaign_plan")).map((j) => j.payload.campaignId).sort()).toEqual([C["plan-b"], C["plan-c"]].sort());
    expect((await row("still-planning")).state).toBe("proposed");
  });

  it("a campaign still being planned can be set to run ahead of its pieces; one that does not exist, and anything that is not a decision, is refused", async () => {
    // Run it now: the state stays as it is, the decision is on record, and the engine starts it when its pieces are written.
    expect(await sw.decideCampaign(t.db, S.reviewer!, { key: "still-planning", verdict: "approve" }, NOW)).toEqual({ key: "still-planning", state: "proposed" });
    expect(await row("still-planning")).toMatchObject({ state: "proposed", decided_by: S.reviewer!.userId });
    expect((await audits()).at(-1)).toEqual({ actor: S.reviewer!.userId, action: "campaign.approved_ahead", subject: "still-planning" });
    await expect(sw.decideCampaign(t.db, S.owner!, { key: "still-planning", verdict: "approve" }, NOW)).rejects.toThrow(/already set to run/);
    await t.su.query(`update ov.campaigns set decided_by = null, decided_at = null where key = 'still-planning'`);
    await expect(sw.decideCampaign(t.db, S.owner!, { key: "no-such-campaign", verdict: "approve" }, NOW)).rejects.toThrow(InvalidInput);
    await expect(sw.decideCampaign(t.db, S.owner!, { key: "plan-a", verdict: "publish" }, NOW)).rejects.toThrow(InvalidInput);
    await expect(sw.decideCampaign(t.db, S.owner!, { key: "Plan A'; drop table ov.campaigns; --", verdict: "approve" }, NOW)).rejects.toThrow(InvalidInput);
    await expect(sw.decideCampaign(t.db, S.owner!, { key: "plan-a", verdict: "decline", note: "x".repeat(2001) }, NOW)).rejects.toThrow(InvalidInput);
    expect((await row("still-planning")).state).toBe("proposed");
  });

  it("a running campaign can be stopped: it is left out and handed back to the engine once", async () => {
    expect((await row("plan-a")).state).toBe("approved");
    expect(await sw.decideCampaign(t.db, S.owner!, { key: "plan-a", verdict: "decline" }, NOW)).toEqual({ key: "plan-a", state: "declined" });
    expect((await row("plan-a")).state).toBe("declined");
    expect((await jobs("campaign_plan")).filter((j) => j.payload.campaignId === C["plan-a"])).toHaveLength(1);
  });
});

describe("the plan waits for the owner (D-103)", () => {
  const BODY = {
    summary: "Win owners who pay retainers, as e1 and s1 show.",
    positioning: [{ product: "marketplace", statement: "Priced before you order (f1).", factIds: ["f1"] }],
    audiences: [{ id: "a1", product: "marketplace", who: "Owners who pay retainers", problem: "They cannot see what they get, which is what e1 says.", motivation: "A fixed price.", objections: [], evidenceIds: ["e1"] }],
    themes: [{ id: "t1", product: "marketplace", audienceId: "a1", title: "Priced before you order", insight: "Owners ask for a price first (e1 and e2 both do).", evidenceIds: ["e1", "e2"], responses: [], status: "pursue", why: "Two owners asked." }],
    research: [],
    needs: [],
    campaigns: [
      { key: "new-one", product: "marketplace", themeId: "t1", title: "Fixed prices", whyNow: "Two owners asked this week." },
      { key: "new-two", product: "command_center", themeId: "t1", title: "One place", whyNow: "Searches rose." },
    ],
    changed: "First.",
  };
  const INPUTS = { evidence: [{ id: "e1" }, { id: "e2" }], search: [{ id: "s1" }], facts: [{ id: "f1" }] };
  const plan = async (version: number) => (await t.su.query(`select * from ov.strategies where version = $1`, [version])).rows[0];
  const planAudits = async () => (await t.su.query(`select actor, action, subject, detail from ov.audit_log where action like 'plan.%' order by id`)).rows;
  const applyJobs = async () => (await jobs("strategy")).filter((j) => j.payload?.apply);
  const raw = (who: string, sql: string) => t.db.tx("ov_web", (c) => c.query(sql), { "ov.actor_user_id": S[who]!.userId, "ov.actor_via": "dashboard" });
  const add = async (version: number, state = "waiting") =>
    (await t.su.query(`insert into ov.strategies (version, body, inputs, input_hash, reason, created_at, state) values ($1, $2, $3, $4, 'owner asked', $5, $6) returning id`, [version, BODY, INPUTS, `h${version}`, new Date(NOW.getTime() + version * 60_000), state])).rows[0].id as string;
  let P3 = "";

  beforeAll(async () => {
    await t.su.query(`update ov.strategies set state = 'replaced' where version = 2`);
    await t.su.query(`delete from ov.jobs where class in ('strategy', 'campaign_plan', 'sources_sync')`);
    P3 = await add(3);
  });

  it("only the owner decides, rewords or changes a plan, and the database holds the same line", async () => {
    for (const who of ["reviewer", "operator", "editor", "approver", "viewer"]) {
      await expect(sw.decidePlan(t.db, S[who]!, { version: 3, verdict: "approve" }, NOW), who).rejects.toBeInstanceOf(Forbidden);
      await expect(sw.editPlan(t.db, S[who]!, { version: 3, fields: { summary: "Mine." } }, NOW), who).rejects.toBeInstanceOf(Forbidden);
      await expect(sw.leaveCampaignOut(t.db, S[who]!, { version: 3, key: "new-one", out: true }, NOW), who).rejects.toBeInstanceOf(Forbidden);
    }
    await expect(raw("reviewer", `update ov.strategies set state = 'approved' where version = 3`)).rejects.toThrow(/role owner required/);
    await expect(raw("owner", `update ov.strategies set inputs = '{}' where version = 3`)).rejects.toThrow(/only a plan's decision/);
    await expect(raw("owner", `update ov.strategies set version = 9 where version = 3`)).rejects.toThrow(/only a plan's decision/);
    await expect(raw("owner", `delete from ov.strategies where version = 3`)).rejects.toThrow();
    expect(await plan(3)).toMatchObject({ state: "waiting", decided_by: null, left_out: [], original_body: null });
    expect(await planAudits()).toEqual([]);
    expect(await applyJobs()).toEqual([]);
  });

  it("the owner rewords a waiting plan: only what he changed is saved, a reader's words lead back to what they cite, and the model's wording is kept", async () => {
    const shown = "Win owners who pay retainers, as statement 1 and search figure 1 show.";
    // Sent back as shown, nothing is changed.
    await expect(sw.editPlan(t.db, S.owner!, { version: 3, fields: { summary: shown, "themes.0.status": "pursue" } }, NOW)).rejects.toThrow(/Nothing was changed/);
    expect(
      await sw.editPlan(t.db, S.owner!, { version: 3, fields: { summary: "Win owners who pay retainers first, as statements 1 and 2 show.", "positioning.0.statement": "Priced before you order (f1).", "themes.0.status": "watch", "campaigns.1.title": "One place for it all", "audiences.0.who": "Owners who pay retainers" } }, NOW),
    ).toEqual({ version: 3, changed: ["summary", "themes.0.status", "campaigns.1.title"] });
    const p = await plan(3);
    expect(p.body.summary).toBe("Win owners who pay retainers first, as e1 and e2 show.");
    expect(p.body.themes[0]).toMatchObject({ status: "watch", evidenceIds: ["e1", "e2"], insight: BODY.themes[0]!.insight });
    expect(p.body.campaigns[1]).toMatchObject({ key: "new-two", title: "One place for it all" });
    expect(p.body.positioning).toEqual(BODY.positioning);
    expect(p.original_body).toEqual(BODY);
    expect(p).toMatchObject({ state: "waiting", edited_by: S.owner!.userId, inputs: INPUTS, input_hash: "h3" });
    expect((await planAudits()).at(-1)).toMatchObject({ actor: S.owner!.userId, action: "plan.edited", subject: "3" });
    // A second change keeps the first wording the model wrote, not the first edit.
    await sw.editPlan(t.db, S.owner!, { version: 3, fields: { "themes.0.status": "pursue" } }, NOW);
    expect((await plan(3)).original_body).toEqual(BODY);
    // What cannot be changed, what is too long, and what is emptied.
    await expect(sw.editPlan(t.db, S.owner!, { version: 3, fields: { "themes.0.id": "t9" } }, NOW)).rejects.toThrow(/not a part of this plan/);
    await expect(sw.editPlan(t.db, S.owner!, { version: 3, fields: { "themes.5.title": "x" } }, NOW)).rejects.toThrow(/not a part of this plan/);
    await expect(sw.editPlan(t.db, S.owner!, { version: 3, fields: { "themes.0.status": "publish" } }, NOW)).rejects.toThrow(/pursued, watched or dropped/);
    await expect(sw.editPlan(t.db, S.owner!, { version: 3, fields: { "themes.0.title": "x".repeat(201) } }, NOW)).rejects.toThrow(/too long/);
    await expect(sw.editPlan(t.db, S.owner!, { version: 3, fields: { summary: "  " } }, NOW)).rejects.toThrow(/cannot be left empty/);
    await expect(sw.editPlan(t.db, S.owner!, { version: 2, fields: { summary: "Mine." } }, NOW)).rejects.toThrow(/Only a plan that waits/);
    await expect(sw.editPlan(t.db, S.owner!, { version: 99, fields: { summary: "Mine." } }, NOW)).rejects.toThrow(/does not exist/);
  });

  it("wording that recruits sellers is refused whoever types it, and the refusal is on record (the seller rule is not a setting)", async () => {
    const before = await plan(3);
    await expect(sw.editPlan(t.db, S.owner!, { version: 3, fields: { summary: "Get freelancers to sign up and start selling on Legiit." } }, NOW)).rejects.toThrow(/never recruits/);
    expect((await plan(3)).body).toEqual(before.body);
    expect((await planAudits()).at(-1)).toMatchObject({ actor: S.owner!.userId, action: "plan.edit_refused", subject: "seller_rule" });
    // A buyer plan that mentions freelancers is fine.
    await sw.editPlan(t.db, S.owner!, { version: 3, fields: { "audiences.0.motivation": "Hire an SEO freelancer at a fixed price." } }, NOW);
    expect((await plan(3)).body.audiences[0].motivation).toBe("Hire an SEO freelancer at a fixed price.");
  });

  it("a campaign can be left out of a waiting plan and put back; one that exists has its own buttons", async () => {
    expect(await sw.leaveCampaignOut(t.db, S.owner!, { version: 3, key: "new-two", out: true }, NOW)).toEqual({ key: "new-two", out: true, starts: false });
    expect(await sw.leaveCampaignOut(t.db, S.owner!, { version: 3, key: "new-two", out: true }, NOW)).toEqual({ key: "new-two", out: true, starts: false });
    expect((await plan(3)).left_out).toEqual(["new-two"]);
    expect(await sw.leaveCampaignOut(t.db, S.owner!, { version: 3, key: "new-two", out: false }, NOW)).toEqual({ key: "new-two", out: false, starts: false });
    expect((await plan(3)).left_out).toEqual([]);
    await sw.leaveCampaignOut(t.db, S.owner!, { version: 3, key: "new-two", out: true }, NOW);
    await expect(sw.leaveCampaignOut(t.db, S.owner!, { version: 3, key: "no-such", out: true }, NOW)).rejects.toThrow(/does not propose/);
    await expect(sw.leaveCampaignOut(t.db, S.owner!, { version: 2, key: "new-one", out: true }, NOW)).rejects.toThrow(/Only a plan that waits/);
    // Nothing started: no job, no campaign.
    expect(await applyJobs()).toEqual([]);
    expect((await t.su.query(`select 1 from ov.campaigns where key in ('new-one', 'new-two')`)).rows).toEqual([]);
  });

  it("rejecting a waiting plan changes nothing else: the plan in use stays, nothing is rewritten and nothing is queued", async () => {
    const P4 = await add(4);
    expect(await sw.decidePlan(t.db, S.owner!, { version: 4, verdict: "reject", note: "Not this." }, NOW)).toEqual({ version: 4, state: "rejected", campaigns: 0 });
    expect(await plan(4)).toMatchObject({ id: P4, state: "rejected", decided_by: S.owner!.userId, decision_note: "Not this." });
    expect(await plan(1)).toMatchObject({ state: "approved" });
    expect(await jobs("strategy")).toEqual([]);
    expect(await jobs("sources_sync")).toEqual([]);
    await expect(sw.decidePlan(t.db, S.owner!, { version: 4, verdict: "reject" }, NOW)).rejects.toThrow(/already rejected/);
    await expect(sw.decidePlan(t.db, S.owner!, { version: 4, verdict: "approve" }, NOW)).rejects.toThrow(/was rejected/);
    await expect(sw.decidePlan(t.db, S.owner!, { version: 2, verdict: "approve" }, NOW)).rejects.toThrow(/took this one's place/);
    await t.su.query(`delete from ov.strategies where version = 4`);
  });

  it("approving puts the plan to work: its undecided campaigns are approved with it, and one job sets the rest in motion", async () => {
    // A campaign of this plan that already waits, and one still being prepared.
    for (const [key, state] of [["old-ready", "ready"], ["old-planning", "proposed"]] as const)
      await t.su.query(`insert into ov.campaigns (key, strategy_id, product, title, state, seed, proposal, inputs) values ($1, $2, 'marketplace', $1, $3, '{}', '{}', '{}')`, [key, P3, state]);
    const others = await row("plan-b");
    expect(await sw.decidePlan(t.db, S.owner!, { version: 3, verdict: "approve" }, NOW)).toEqual({ version: 3, state: "approved", campaigns: 2 });
    expect(await plan(3)).toMatchObject({ state: "approved", decided_by: S.owner!.userId, left_out: ["new-two"] });
    expect(new Date((await plan(3)).decided_at).toISOString()).toBe(NOW.toISOString());
    expect(await row("old-ready")).toMatchObject({ state: "approved", decided_by: S.owner!.userId });
    expect(await row("old-planning")).toMatchObject({ state: "proposed", decided_by: S.owner!.userId });
    // Another plan's campaigns are not touched, and nothing is published or written by the approval itself.
    expect(await row("plan-b")).toEqual(others);
    const apply = await applyJobs();
    expect(apply).toHaveLength(1);
    expect(apply[0]).toMatchObject({ class: "strategy", payload: { apply: P3 }, state: "queued" });
    expect((await t.su.query(`select count(*)::int as n from ov.actions`)).rows[0].n).toBe(0);
    expect((await planAudits()).at(-1)).toMatchObject({ action: "plan.approved", subject: "3", detail: { campaigns: 2, leftOut: ["new-two"] } });
    await expect(sw.decidePlan(t.db, S.owner!, { version: 3, verdict: "approve" }, NOW)).rejects.toThrow(/already approved/);
    // The plan before it is no longer the one in use, so it can no longer be approved or changed.
    await expect(sw.decidePlan(t.db, S.owner!, { version: 1, verdict: "approve" }, NOW)).rejects.toThrow(/newer plan is in use/);
    await expect(sw.editPlan(t.db, S.owner!, { version: 1, fields: { summary: "Mine." } }, NOW)).rejects.toThrow(/Only a plan that waits/);
    // Putting back a campaign he left out has it prepared now.
    expect(await sw.leaveCampaignOut(t.db, S.owner!, { version: 3, key: "new-two", out: false }, new Date(NOW.getTime() + 1000))).toEqual({ key: "new-two", out: false, starts: true });
    expect(await applyJobs()).toHaveLength(2);
  });

  it("rejecting the plan in use takes it out of use: its campaigns not yet running are left out, a running one is not touched, and the plan before it is in use again", async () => {
    expect(await sw.decidePlan(t.db, S.owner!, { version: 3, verdict: "reject" }, new Date(NOW.getTime() + 2000))).toEqual({ version: 3, state: "rejected", campaigns: 1 });
    expect(await row("old-planning")).toMatchObject({ state: "declined", decision_note: "Left out when its plan was rejected." });
    expect(await row("old-ready")).toMatchObject({ state: "approved" });
    expect((await jobs("campaign_plan")).filter((j) => j.payload.campaignId === (C["old-planning"] ?? "")).length).toBe(0);
    expect((await t.su.query(`select count(*)::int as n from ov.jobs where class = 'campaign_plan' and payload->>'closed' = 'true' and payload->>'campaignId' = (select id::text from ov.campaigns where key = 'old-planning')`)).rows[0].n).toBe(1);
    // Version 1 is the newest approved plan again, and the searches are rebuilt from it.
    const v1 = (await plan(1)).id;
    expect((await applyJobs()).some((j) => j.payload.apply === v1)).toBe(true);
    expect(await jobs("sources_sync")).toHaveLength(1);
  });

  it("telling Overvoid what to change records the words and, for the owner, asks for a rewritten plan; recruiting words are refused", async () => {
    await t.su.query(`delete from ov.jobs where class = 'strategy'`);
    const at = new Date(NOW.getTime() + 600_000);
    expect(await sw.tellOvervoid(t.db, S.owner!, { text: "  Put everything into guest posts for local businesses.  " }, at)).toMatchObject({ asked: true, queued: true });
    expect((await t.su.query(`select text, status, created_by from ov.cmo_directions order by created_at desc limit 1`)).rows[0]).toEqual({ text: "Put everything into guest posts for local businesses.", status: "active", created_by: S.owner!.userId });
    expect((await jobs("strategy")).map((j) => j.payload)).toEqual([{ trigger: "owner" }]);
    // A person who may write shared instructions records the words; only the owner's request is a paid rewrite.
    expect(await sw.tellOvervoid(t.db, S.editor!, { text: "Lead with prices." }, at)).toMatchObject({ asked: false, queued: false });
    expect(await jobs("strategy")).toHaveLength(1);
    await expect(sw.tellOvervoid(t.db, S.viewer!, { text: "Anything." }, at)).rejects.toBeInstanceOf(Forbidden);
    await expect(sw.tellOvervoid(t.db, S.owner!, { text: "Recruit new freelancers to sell on Legiit." }, at)).rejects.toThrow(/never recruits/);
    await expect(sw.tellOvervoid(t.db, S.owner!, { text: "   " }, at)).rejects.toThrow(InvalidInput);
    expect(await jobs("strategy")).toHaveLength(1);
  });
});
