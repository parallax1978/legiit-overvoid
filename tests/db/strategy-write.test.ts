/**
 * What a person can change about the strategy and its campaigns (src/web/dashboard/strategy-write.ts): only the owner
 * asks for a fresh strategy, only a reviewer or the owner decides a campaign, a decision changes nothing but the
 * decision, and a declined campaign is handed back to the engine once. The strategy and campaign rows are seeded
 * directly, in the shapes the strategy job writes; no model is called.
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
  const strategy = (await t.su.query(`insert into ov.strategies (version, body, inputs, input_hash, reason, created_at) values (1, $1, '{}', 'h1', 'first', $2) returning id`, [{ summary: "Help owners who do their own marketing." }, new Date(NOW.getTime() - 3_600_000)])).rows[0].id;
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
    expect(fns.map(([k]) => k).sort()).toEqual(["decideCampaign", "refreshStrategy"]);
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
    // Decided once: a second decision is refused and leaves it as it is.
    await expect(sw.decideCampaign(t.db, S.owner!, { key: "plan-a", verdict: "decline" }, NOW)).rejects.toThrow(/already been decided/);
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
    await expect(sw.decideCampaign(t.db, S.owner!, { key: "plan-b", verdict: "decline" }, NOW)).rejects.toThrow(/already been decided/);
    await expect(sw.decideCampaign(t.db, S.reviewer!, { key: "plan-b", verdict: "approve" }, NOW)).rejects.toThrow(/already been decided/);
    expect(await jobs("campaign_plan")).toHaveLength(1);
    expect((await row("plan-b")).state).toBe("declined");
    // A note is optional, and one campaign's decision touches no other.
    await sw.decideCampaign(t.db, S.reviewer!, { key: "plan-c", verdict: "decline" }, NOW);
    expect(await row("plan-c")).toMatchObject({ state: "declined", decision_note: null });
    expect((await jobs("campaign_plan")).map((j) => j.payload.campaignId).sort()).toEqual([C["plan-b"], C["plan-c"]].sort());
    expect((await row("still-planning")).state).toBe("proposed");
  });

  it("refuses a campaign that is still being planned, one that does not exist, and anything that is not a decision", async () => {
    await expect(sw.decideCampaign(t.db, S.owner!, { key: "still-planning", verdict: "approve" }, NOW)).rejects.toThrow(/still being planned/);
    await expect(sw.decideCampaign(t.db, S.owner!, { key: "no-such-campaign", verdict: "approve" }, NOW)).rejects.toThrow(InvalidInput);
    await expect(sw.decideCampaign(t.db, S.owner!, { key: "plan-a", verdict: "publish" }, NOW)).rejects.toThrow(InvalidInput);
    await expect(sw.decideCampaign(t.db, S.owner!, { key: "Plan A'; drop table ov.campaigns; --", verdict: "approve" }, NOW)).rejects.toThrow(InvalidInput);
    await expect(sw.decideCampaign(t.db, S.owner!, { key: "plan-a", verdict: "decline", note: "x".repeat(2001) }, NOW)).rejects.toThrow(InvalidInput);
    expect((await row("still-planning")).state).toBe("proposed");
  });
});
