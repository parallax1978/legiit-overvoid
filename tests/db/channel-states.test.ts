/**
 * Where Overvoid may publish today, as the strategy and the campaign planner are told it: from accounts, standing
 * permissions, operation checks and pauses. A connection alone never reads as open.
 */
import { afterEach, describe, expect, it } from "vitest";
import { fixtureAccount, harness, type Harness } from "../support/harness";
import { coreHandlers } from "../../src/engine/handlers";
import { channelStates, NOT_ASKED_NOTE, WRITABLE_CHANNELS } from "../../src/engine/channel-states";
import { CAMPAIGN_FORMS } from "../../src/families/campaign-forms";
import { ROLE_SPECS } from "../../src/roles/specs";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const states = async () => {
  const list = await h!.deps.db.tx("ov_app", (c) => channelStates(c, h!.clock.now()));
  return Object.fromEntries(list.map((s) => [s.channel, s]));
};

describe("channel states", () => {
  it("covers every channel a campaign piece can be written for, and nothing Overvoid cannot post on by itself", () => {
    const channels = WRITABLE_CHANNELS.map((w) => w.channel);
    for (const f of CAMPAIGN_FORMS) expect(channels).toContain(f.channel);
    expect(channels).toEqual(expect.arrayContaining(["legiit_blog", "overvoid_site", "forum", "youtube", "x", "linkedin", "email", "outreach", "push", "bluesky", "facebook", "instagram", "threads"]));
    // Platforms that forbid unattended posting, networks Overvoid only answers on, and paid advertising are not channels to plan on.
    for (const never of ["tiktok", "pinterest", "reddit", "google_ads", "meta_ads"]) expect(channels).not.toContain(never);
    expect(new Set(channels).size).toBe(channels.length);
  });

  it("says what is true for a read-only connection, a permitted account, no account and an interface nobody has built", async () => {
    h = await harness({ adapters: [], handlers: coreHandlers, model: null });
    // X is connected and may only read. The forum account may start topics. GetResponse may only read its lists.
    await fixtureAccount(h.t.su, "x:legiit", "legiit", "x", "x", ["x.posts.search"]);
    await fixtureAccount(h.t.su, "discourse:forum", "legiit", "forum", "discourse", ["discourse.topics.create", "discourse.latest.read"]);
    await fixtureAccount(h.t.su, "getresponse:main", "legiit", "email", "getresponse", ["getresponse.campaigns.read"]);
    const s = await states();
    // The list is what the strategy role is given: it has to fit that role's contract as it stands.
    expect(ROLE_SPECS.cmo.input.shape.channels.safeParse(Object.values(s)).success).toBe(true);

    expect(s.x).toMatchObject({ state: "needs_permission", name: "X" });
    expect(s.x!.note).toMatch(/reading only/);
    expect(s.email!.state).toBe("needs_permission");
    expect(s.forum!.state).toBe("ready");
    expect(s.linkedin).toMatchObject({ state: "needs_connection", note: "No account is connected." });
    expect(s.youtube!.state).toBe("needs_connection");
    // Legiit's developers have to build these before anything can be published there.
    expect(s.legiit_blog!.state).toBe("needs_developer");
    expect(s.legiit_blog!.note).toMatch(/developers build a publishing interface for the blog/);
    expect(s.overvoid_site!.state).toBe("needs_developer");
    expect(s.push!.state).toBe("needs_developer");
    // No Bluesky account exists and Meta's networks are left alone: said in these words, like any unconnected channel otherwise.
    for (const ch of ["bluesky", "facebook", "instagram", "threads"]) expect(s[ch]).toMatchObject({ state: "needs_connection", note: NOT_ASKED_NOTE });
    expect(NOT_ASKED_NOTE).toBe("not connected; the owner has not asked for this channel");
  });

  it("a permission is not enough until the operation passed its check; a revoked or expired permission reads as none", async () => {
    h = await harness({ adapters: [], handlers: coreHandlers, model: null });
    await fixtureAccount(h.t.su, "x:legiit", "legiit", "x", "x", ["x.posts.create"]);
    await fixtureAccount(h.t.su, "linkedin:legiit", "legiit", "linkedin", "linkedin", ["linkedin.org.posts.create"]);
    await fixtureAccount(h.t.su, "blog:legiit", "legiit", "legiit_blog", "blog", ["blog.posts.create"]);
    expect((await states()).x!.state).toBe("ready");
    // The first check has not passed: allowed, and still not open.
    await h.su(`update ov.capability_status set status = 'needs_connection' where account_id = 'x:legiit'`);
    expect((await states()).x).toMatchObject({ state: "needs_connection" });
    expect((await states()).x!.note).toMatch(/has not passed its check/);
    // The blog's interface is unconfirmed however the account is set up: it stays with the developers.
    await h.su(`update ov.capability_status set status = 'needs_review' where account_id = 'blog:legiit'`);
    expect((await states()).legiit_blog!.state).toBe("needs_developer");
    // The owner withdraws the permission: the account is connected and may do nothing.
    await h.su(`update ov.grants set revoked_at = $1 where account_id = 'linkedin:legiit'`, [h.clock.now()]);
    expect((await states()).linkedin!.state).toBe("needs_permission");
    await h.su(`update ov.capability_status set status = 'tested_in_sandbox' where account_id = 'x:legiit'`);
    await h.su(`update ov.grants set expires_at = $1 where account_id = 'x:legiit'`, [new Date(h.clock.now().getTime() - 1000)]);
    expect((await states()).x!.state).toBe("needs_permission");
  });

  it("a paused channel, a paused account and a paused Overvoid read as off", async () => {
    h = await harness({ adapters: [], handlers: coreHandlers, model: null });
    await fixtureAccount(h.t.su, "x:legiit", "legiit", "x", "x", ["x.posts.create"]);
    await fixtureAccount(h.t.su, "discourse:forum", "legiit", "forum", "discourse", ["discourse.topics.create"]);
    await h.su(`insert into ov.pause_controls (scope_kind, scope_id, paused) values ('channel', 'x', true), ('account', 'discourse:forum', true)`);
    let s = await states();
    expect(s.x).toMatchObject({ state: "off", note: "This channel is paused." });
    expect(s.forum).toMatchObject({ state: "off", note: "Its account is paused." });
    expect(s.linkedin!.state).toBe("needs_connection");
    await h.su(`update ov.pause_controls set paused = false`);
    s = await states();
    expect([s.x!.state, s.forum!.state]).toEqual(["ready", "ready"]);
    await h.su(`insert into ov.pause_controls (scope_kind, scope_id, paused) values ('org', '*', true)`);
    expect(new Set(Object.values(await states()).map((x) => x.state))).toEqual(new Set(["off"]));
  });
});
