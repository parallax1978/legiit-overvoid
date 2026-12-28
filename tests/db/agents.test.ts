/**
 * The agent engine (the owner's order of 28 December 2026, D-125): it starts by itself, every channel gets a lead, and
 * the hard limits and the approval switches hold whatever an agent saves.
 */
import { afterEach, describe, expect, it } from "vitest";
import { harness, fixtureAccount, type Harness } from "../support/harness";
import { simAdapters, simWorld } from "../support/sim-adapters";
import { coreHandlers } from "../../src/engine/handlers";
import { createModelDouble } from "../../packages/emulators/src/model-double";
import { superviseAgents, type Send } from "../../src/agents/supervise";
import { callTool } from "../../src/agents/tools";
import { AGENT_CHANNELS } from "../../src/agents/roles";
import { resolveSession } from "../../src/web/session";
import { setReviewControl } from "../../src/web/dashboard/write";
import { runKey, runKeyMatches } from "../../src/agents/access";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});
const ok: Send = async (r) => ({ sessionId: `s-${r.id}` });
async function start() {
  h = await harness({ adapters: simAdapters(simWorld()), handlers: { ...coreHandlers, agents: async () => ({ kind: "done" }) }, model: createModelDouble(), certify: true });
  await h.su(`insert into ov.destinations (url, final_url, destination_class, destination_group, product, status, title, main_offer, last_rendered_at) values ('https://legiit.com/seo', 'https://legiit.com/seo', 'buyer', 'legiit_com', 'marketplace', 'healthy', 'SEO services', 'Hire SEO experts', ov.now())`);
  return h;
}
const runs = () => h!.su(`select * from ov.agent_runs order by created_at, role desc`);
const leadOf = async (channel: string) => String((await h!.su(`insert into ov.agent_runs (role, channel, goal, state, last_seen_at) values ('channel_lead', $1, 'x', 'running', ov.now()) returning id`, [channel]))[0]!.id);
const bet = { key: "a", name: "A", who: "w", reach: "1", why_care: "c", why_legiit: "l", spreads: "s", lasts: "l", channels: [{ channel: "x", job: "say it on X" }], measure: "m" };
const words = "Most agencies quote link building without saying what a link costs. Ask for the price of one link, the site it goes on and who writes the page. Then compare.";

describe("agents", () => {
  it("starts the marketing lead by itself, then a lead for every channel, a few sessions at a time", async () => {
    await start();
    await superviseAgents(h!.deps, ok);
    expect((await runs()).map((r) => [r.role, r.state])).toEqual([["marketing_lead", "running"]]);
    const made: any = await callTool(h!.deps, (await runs())[0]!.id, "set_strategy", { summary: "s".repeat(50), why: "w".repeat(50), bets: [bet], stop: [], turned_down: [], changed: "" });
    expect(made.recorded).toBe(true);
    await callTool(h!.deps, (await runs())[0]!.id, "finish", { report: "The first strategy is recorded." });
    await superviseAgents(h!.deps, ok);
    const leads = (await runs()).filter((r) => r.role === "channel_lead");
    expect(leads.map((r) => r.channel).toSorted()).toEqual(AGENT_CHANNELS.map((c) => c.key).toSorted());
    expect(leads.filter((r) => r.state === "running")).toHaveLength(16);
    // One that goes quiet is told to go on; the rest wait and none is dropped.
    h!.clock.advance(600);
    const r = await superviseAgents(h!.deps, ok);
    expect(r.nudged).toBe(16);
  });

  it("saves a finished draft where nothing may publish, and never sends it", async () => {
    await start();
    const id = await leadOf("seo_blog");
    const s: any = await callTool(h!.deps, id, "save_piece", { form: "article", title: "What one link should cost", text: words, reach: 5000, reach_why: "monthly searches" });
    expect(s, JSON.stringify(s)).toMatchObject({ saved: true });
    for (let i = 0; i < 4; i++) {
      await h!.tick();
      h!.clock.advance(60);
    }
    const w = (await h!.su(`select w.state, w.preview, v.content from ov.work_orders w left join ov.assets a on a.work_order_id = w.id left join ov.asset_versions v on v.asset_id = a.id where w.id = $1`, [s.id]))[0]!;
    expect(w).toMatchObject({ state: "preview", preview: true });
    expect(w.content.text).toContain("Ask for the price of one link");
    expect((await h!.su(`select count(*)::int as n from ov.actions where work_order_id = $1`, [s.id]))[0]!.n).toBe(0);
  });

  it("keeps one version of a piece saved again", async () => {
    await start();
    const id = await leadOf("seo_blog");
    const piece = { form: "article", title: "What one link should cost", text: words, reach: 5000, reach_why: "monthly searches" };
    const first: any = await callTool(h!.deps, id, "save_piece", piece);
    const second: any = await callTool(h!.deps, id, "save_piece", { ...piece, text: `${words} Ask who writes the page.` });
    expect(second, JSON.stringify(second)).toMatchObject({ saved: true, id: first.id });
    for (let i = 0; i < 4; i++) {
      await h!.tick();
      h!.clock.advance(60);
    }
    const w = await h!.su(`select v.content->>'text' as text from ov.work_orders w join ov.assets a on a.work_order_id = w.id join ov.asset_versions v on v.asset_id = a.id where w.meta ? 'agent'`);
    expect(w).toHaveLength(1);
    expect(w[0]!.text).toContain("Ask who writes the page");
  });

  it("a post for a connected account waits for Chris while his switch is on", async () => {
    await start();
    await fixtureAccount(h!.t.su, "x:1", "legiit", "x", "x", ["x.posts.create"]);
    const owner = (await resolveSession(h!.t.db, { authUserId: "owner", email: "owner@example.test", aal: "aal2" }))!;
    await setReviewControl(h!.t.db, owner, "review_o", true, h!.clock.now());
    const id = await leadOf("x");
    const long: any = await callTool(h!.deps, id, "save_piece", { form: "x_post", title: "Link prices", text: `${words} ${words}`, link: "https://legiit.com/seo", reach: 5000, reach_why: "followers and shares" });
    expect(long.fix.join(" ")).toContain("Shorten it by");
    const s: any = await callTool(h!.deps, id, "save_piece", { form: "x_post", title: "Link prices", text: "Before you buy a link, ask what it costs and which site it goes on.", link: "https://legiit.com/seo", reach: 5000, reach_why: "followers and shares" });
    expect(s, JSON.stringify(s)).toMatchObject({ saved: true });
    for (let i = 0; i < 6; i++) {
      await h!.tick();
      h!.clock.advance(60);
    }
    const a = (await h!.su(`select x.state, x.submitted_at, w.state as work, v.quality from ov.work_orders w left join ov.actions x on x.work_order_id = w.id left join ov.assets s on s.work_order_id = w.id left join ov.asset_versions v on v.asset_id = s.id where w.id = $1`, [s.id]))[0]!;
    expect(a, JSON.stringify(a)).toMatchObject({ state: "pending_review", submitted_at: null });
  });

  it("refuses recruitment, invented prices, gaps, people who opted out and people already written to", async () => {
    await start();
    const id = await leadOf("outreach");
    const save = (o: object): Promise<any> => callTool(h!.deps, id, "save_piece", { form: "pitch", title: "An idea for your list", text: words, reach: 5000, reach_why: "readers", to: { name: "Editor", address: "ed@site.example", page: "https://site.example/list" }, ...o }) as Promise<any>;
    expect((await save({ text: "Become a seller on Legiit and start selling your services to thousands of buyers today. Create your first service now." })).saved).toBe(false);
    expect((await save({ text: `Hi [Name], ${words}` })).fix.join(" ")).toContain("gap");
    await h!.su(`insert into ov_contacts.suppressions (address, reason, source) values ('ed@site.example', 'opt_out', 'test')`);
    expect((await save({})).fix.join(" ")).toContain("asked not to be contacted");
    expect(await save({ to: { name: "Ann", address: "ann@other.example", page: "https://other.example/a" } })).toMatchObject({ saved: true });
    expect((await save({ to: { name: "Bob", address: "bob@other.example", page: "https://other.example/b" } })).fix.join(" ")).toContain("already written to");
  });

  it("a key opens one run only", () => {
    expect(runKeyMatches(`Bearer ${runKey("a", "secret")}`, "a", "secret")).toBe(true);
    expect(runKeyMatches(`Bearer ${runKey("a", "secret")}`, "b", "secret")).toBe(false);
    expect(runKeyMatches("Bearer secret", "a", "secret")).toBe(false);
    expect(runKeyMatches(null, "a", undefined)).toBe(false);
  });
});
