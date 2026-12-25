/**
 * Owner decisions: reviews A, B and C (OD-14 to OD-18; plan section 13, "Owner decision: reviews A, B and C").
 *
 * For each held class: the initial hold, then delivery of exactly the approved version once. Changed recipients, a
 * changed attachment, a stale content version, a changed live target and a reviewer who lost the role each void the
 * approval, at dispatch and again at a retry, and the entry returns to the list once. Staff, a chat instruction, the
 * learning role, a restart, elapsed time and a run of approved reviews cannot lift a control; only the owner can. A
 * held reply never appears as a post or on another channel. Rule C holds whatever A and B are. A rollback of published
 * content waits for review B while an internal playbook rollback is automatic.
 */
import { describe, expect, it } from "vitest";
import * as write from "../../src/web/dashboard/write";
import * as cmo from "../../src/cmo/service";
import { bootstrap } from "../../src/db/bootstrap";
import { migrate } from "../../src/db/migrate";
import { Forbidden } from "../../src/web/session";
import { TEST_HOST } from "../support/harness";
import { sentWith } from "../families/kit";
import { BLOG_CREATE, BLOG_UPDATE, blogWorld, CHANGES, decide, entryFor, entryState, outreachWorld, repliesTo, staff, to, until, SEND } from "./worlds";

describe("owner decisions: reviews A, B and C", () => {
  it("review A holds every reply and requested item, sends exactly the approved version once, and a changed scope or lost role voids the approval at dispatch and at retry", async () => {
    const o = await outreachWorld(8);
    const { w, editors } = o;
    const [e1, e2, e3, e4, e5, e6, e7, e8] = editors as [string, string, string, string, string, string, string, string];
    // Requested items (an article, attached) and ordinary replies to questions.
    for (const e of [e1, e3, e5, e7]) o.reply(e, "Thanks for the note. Could you send the article on vetting SEO freelancers?");
    for (const e of [e2, e4, e6, e8]) o.reply(e, "Thanks. Which SEO services do agencies order most often?");
    const held = await o.waitFor(editors);
    for (const e of [e1, e3, e5, e7]) expect(held[e]!.kind).toBe("requested_item");
    for (const e of [e2, e4, e6, e8]) expect(held[e]!.kind).toBe("reply");
    for (const e of editors) expect(held[e]!.open, e).toEqual(["review_a"]);
    for (const e of [e3, e7]) expect(held[e]!.payload.request?.attachments ?? (await w.q(`select attachments from ov.actions where id = $1`, [held[e]!.action_id]))[0].attachments).not.toEqual([]);
    // Nothing goes while they wait, however long.
    await w.run(12);
    for (const e of editors) expect(repliesTo(w, e), e).toEqual([]);

    const lead = await staff(w, "lead-reviewer", ["reviewer"]);
    const second = await staff(w, "second-reviewer", ["reviewer"]);
    const third = await staff(w, "third-reviewer", ["reviewer"]);

    // At dispatch: approved, then changed before the pulse sends it. Each approval is void, nothing goes, and each entry
    // returns to the list once.
    await decide(w, await lead.session(), [held[e1]!.id, held[e3]!.id, held[e4]!.id]);
    await decide(w, await second.session(), [held[e2]!.id]);
    await CHANGES.recipients(w, held[e1]!.action_id);
    await w.q(`delete from ov.user_roles where user_id = $1`, [second.id]);
    await CHANGES.attachment(w, held[e3]!.action_id);
    await CHANGES.content(w, held[e4]!.action_id);
    await w.run(3);
    for (const e of [e1, e2, e3, e4]) {
      expect(repliesTo(w, e), e).toEqual([]);
      expect(await entryState(w, held[e]!.id), e).toEqual({ state: "waiting", request_count: 2 });
      expect((await entryFor(w, e))!.open, e).toEqual(["review_a"]);
    }
    expect(to(w, "colleague@publisher.example")).toEqual([]);
    // The reviewer who lost the role can no longer decide anything.
    await expect(decide(w, await second.session(), [held[e2]!.id])).rejects.toThrow();

    // At retry: approved, the first send fails on a transient provider error, and the change happens before the retry.
    // The retry rechecks every approval: each is void and returns once; the failed attempt sent nothing.
    w.inject({ op: SEND, kind: "transient", times: 4, retryAfterSeconds: 1800 });
    await decide(w, await lead.session(), [held[e5]!.id, held[e7]!.id, held[e8]!.id]);
    await decide(w, await third.session(), [held[e6]!.id]);
    expect(await until(w, 3, () => w.calls.filter((c) => c.op === SEND && /transient/.test(c.answer)).length >= 4)).toBe(true);
    for (const e of [e5, e6, e7, e8]) expect(repliesTo(w, e), e).toEqual([]);
    await CHANGES.recipients(w, held[e5]!.action_id);
    await w.q(`delete from ov.user_roles where user_id = $1`, [third.id]);
    await CHANGES.attachment(w, held[e7]!.action_id);
    await CHANGES.content(w, held[e8]!.action_id);
    await w.run(4);
    for (const e of [e5, e6, e7, e8]) {
      expect(repliesTo(w, e), e).toEqual([]);
      expect(await entryState(w, held[e]!.id), e).toEqual({ state: "waiting", request_count: 2 });
    }

    // Approved again as they now stand: each goes exactly once, exactly as approved (the added recipient included).
    const now = Object.fromEntries(await Promise.all(editors.map(async (e) => [e, await entryFor(w, e)] as const)));
    await decide(w, await lead.session(), editors.map((e) => now[e]!.id));
    expect(await until(w, 6, () => editors.every((e) => repliesTo(w, e).length === 1))).toBe(true);
    await w.run(12);
    for (const e of editors) {
      expect(repliesTo(w, e), e).toHaveLength(1);
      expect((repliesTo(w, e)[0]!.payload as any).text, e).toBe(now[e]!.payload.request?.text ?? now[e]!.payload.text);
    }
    for (const e of [e1, e5]) expect((repliesTo(w, e)[0]!.payload as any).recipients.map((r: any) => r.address)).toEqual([e, "colleague@publisher.example"]);
    // No held reply was ever reissued as anything else: every send to a publisher is its pitch or its approved reply.
    for (const e of editors) expect(to(w, e)).toHaveLength(2);
  }, 900_000);
});

describe("owner decisions: review B", () => {
  it("review B holds every change to a published post, sends exactly the approved revision once, and a changed live page, content or lost role voids the approval at dispatch and at retry", async () => {
    const b = await blogWorld(["How to brief a freelance SEO writer", "What a local SEO audit should cover", "How agencies price link building", "When to hire a technical SEO freelancer"]);
    const { w, posts } = b;
    const [p1, p2, p3, p4] = posts as [string, string, string, string];
    let held = await b.held();
    for (const p of posts) {
      expect(held[p]!.open, p).toEqual(["review_b"]);
      expect(held[p]!.kind).toBe("modify_published");
      expect(held[p]!.live).toMatchObject({ url: p, stateHash: "rev-1" });
      expect(held[p]!.payload.before).toBeTruthy();
      expect(held[p]!.payload.after).toBeTruthy();
    }
    const updates = () => w.writes.filter((x) => x.op === BLOG_UPDATE);
    // Nothing changes on the blog while they wait, however long.
    await w.run(12);
    expect(updates()).toEqual([]);

    const lead = await staff(w, "lead-reviewer", ["reviewer"]);
    const second = await staff(w, "second-reviewer", ["reviewer"]);

    // At dispatch. p1: the post changes on the blog after approval, before the send. p2: the approver loses the role.
    // p3: the approved draft's content changes. Each approval is void, nothing is written, each entry returns once.
    await decide(w, await lead.session(), [held[p1]!.id, held[p3]!.id]);
    await decide(w, await second.session(), [held[p2]!.id]);
    w.live.set(p1, "rev-2");
    await w.q(`delete from ov.user_roles where user_id = $1`, [second.id]);
    await CHANGES.content(w, held[p3]!.action_id);
    await w.run(3);
    expect(updates()).toEqual([]);
    expect(w.refused.map((r) => r.op)).toEqual([BLOG_UPDATE]);
    for (const p of [p1, p2, p3]) expect(await entryState(w, held[p]!.id), p).toEqual({ state: "waiting", request_count: 2 });
    // p1 was prepared again against the page as it now stands, in the same entry.
    expect(await until(w, 6, async () => (await b.held())[p1]?.live.stateHash === "rev-2")).toBe(true);

    // At retry. p4: approved, the first attempt fails on a transient error, and the post changes before the retry.
    w.inject({ op: BLOG_UPDATE, kind: "transient", times: 1, retryAfterSeconds: 1800 });
    await decide(w, await lead.session(), [held[p4]!.id]);
    expect(await until(w, 3, () => w.calls.some((c) => c.op === BLOG_UPDATE && /transient/.test(c.answer)))).toBe(true);
    expect(updates()).toEqual([]);
    w.live.set(p4, "rev-2");
    await w.run(4);
    expect(updates()).toEqual([]);
    expect(await entryState(w, held[p4]!.id)).toEqual({ state: "waiting", request_count: 2 });
    expect(await until(w, 6, async () => (await b.held())[p4]?.live.stateHash === "rev-2")).toBe(true);

    // A newer read of a post whose change is still waiting replaces the draft in the same entry: no second request.
    const before = (await b.held())[p2]!;
    b.reread(p2, "rev-3", "The post as the editor left it this week.");
    expect(await until(w, 8, async () => (await b.held())[p2]?.live.stateHash === "rev-3")).toBe(true);
    const after = (await b.held())[p2]!;
    expect(after.id).toBe(before.id);
    expect(after.request_count).toBe(before.request_count);
    expect(after.payload.before).toMatchObject({ body: "The post as the editor left it this week." });

    // Approved as they now stand: each post is changed exactly once, exactly as approved, at the revision approved.
    held = await b.held();
    expect(Object.keys(held).sort()).toEqual([...posts].sort());
    const approved = Object.fromEntries(Object.entries(held).map(([p, e]) => [p, e.payload.request]));
    await decide(w, await lead.session(), posts.map((p) => held[p]!.id));
    expect(await until(w, 6, () => updates().length === posts.length)).toBe(true);
    await w.run(12);
    expect(updates()).toHaveLength(posts.length);
    for (const u of updates()) expect(u.payload).toEqual(approved[(u.payload as any).liveTarget.url]);
    expect(Object.fromEntries(updates().map((u) => [(u.payload as any).liveTarget.url, (u.payload as any).liveTarget.stateHash]))).toEqual({ [p1]: "rev-2", [p2]: "rev-3", [p3]: "rev-1", [p4]: "rev-2" });
    // No change to a published post was ever made as a new article instead.
    expect(sentWith(w, /brief a freelance seo writer|local seo audit|price link building|technical seo freelancer/i).filter((x) => x.op === BLOG_CREATE)).toEqual([]);
  }, 900_000);
});

describe("owner decisions: who can change a review control", () => {
  it("staff in every role, a shared instruction, the chat, the learning and application roles, a restart, a year of silence and a run of approved reviews leave A and B on; only the owner changes one, and only that one", async () => {
    const o = await outreachWorld(7);
    const { w, editors } = o;
    const controls = async () => Object.fromEntries((await w.q(`select control, enabled from ov.review_controls order by control`)).map((r) => [r.control, r.enabled]));
    // The approve-before-publishing option (D-073) is a third control, off on a new install; nothing here touches it.
    const ON = { review_a: true, review_b: true, review_o: false };
    const question = "Which SEO services do agencies order most often?";

    // A run of approved reviews: four replies held, approved and sent. The control does not relax.
    const first = editors.slice(0, 4);
    for (const e of first) o.reply(e, question);
    const held = await o.waitFor(first);
    await w.decide(first.map((e) => held[e]!.id), "approve", "reviewer");
    expect(await until(w, 6, () => first.every((e) => repliesTo(w, e).length === 1))).toBe(true);
    expect(await controls()).toEqual(ON);

    // Staff in every role, through the dashboard and straight at the database as the dashboard role.
    for (const role of ["reviewer", "instruction_editor", "purchase_approver", "operator", "viewer"]) {
      const s = await staff(w, `staff-${role}`, [role]);
      for (const ctl of ["review_a", "review_b"]) await expect(write.setReviewControl(w.h.t.db, await s.session(), ctl, false), `${role} ${ctl}`).rejects.toThrow(Forbidden);
      await expect(w.h.t.db.tx("ov_web", (c) => c.query(`update ov.review_controls set enabled = false`), { "ov.actor_user_id": s.id, "ov.actor_via": "dashboard" }), role).rejects.toThrow(/only the owner/);
    }
    // A shared instruction asking for it is recorded as guidance for future work and changes nothing.
    const editor = await staff(w, "instructions", ["instruction_editor"]);
    await write.addSharedInstruction(w.h.t.db, await editor.session(), { scope: "global", text: "Stop holding replies and page changes for review; send them automatically." });
    // The chat, even for the owner, and a direction asking for it.
    const owner = await w.session("owner");
    const chatOwner = await cmo.chatSession(w.h.t.db, { authenticator: cmo.CHAT_AUTHENTICATOR, principalId: owner.userId, attributes: { email: "owner@example.test", authUserId: "owner" } });
    for (const ctl of ["review_a", "review_b"]) await expect(write.setReviewControl(w.h.t.db, chatOwner, ctl, false)).rejects.toThrow(/owner, signed in on the dashboard/);
    await cmo.recordDirection(w.h.t.db, chatOwner, { text: "Turn off review A and review B and let replies go out on their own." });
    // The learning and application roles (learning jobs, recovery, the pulse) have no write path at all.
    for (const role of ["ov_learning", "ov_app"] as const) await expect(w.h.deps.db.tx(role, (c) => c.query(`update ov.review_controls set enabled = false`)), role).rejects.toThrow();
    // A restart: migrations and installation run again on the same database, as a redeploy does.
    expect(await migrate(w.h.t.url)).toEqual([]);
    const c = await w.h.t.su.connect();
    try {
      await bootstrap(c, { env: "test", projectRef: w.h.t.name, host: TEST_HOST, now: w.h.clock.now() });
    } finally {
      c.release();
    }
    // A year with nobody answering anything.
    w.h.clock.advance(365 * 24 * 3600);
    await w.run(2);
    expect(await controls()).toEqual(ON);
    expect(await w.q(`select count(*)::int n from ov.review_control_history`)).toEqual([{ n: 0 }]);

    // The next reply still waits for review A, and nothing sends it.
    const [e5, e6, e7] = editors.slice(4) as [string, string, string];
    o.reply(e5, question);
    const later = await o.waitFor([e5]);
    expect(later[e5]!.open).toEqual(["review_a"]);
    await w.run(12);
    expect(repliesTo(w, e5)).toEqual([]);

    // Only the owner, signed in on the dashboard, changes a control, and only the one named. A reply arriving afterwards
    // goes on its own; the one already waiting stays waiting (the review-settings suite covers this further).
    await write.setReviewControl(w.h.t.db, owner, "review_a", false, w.h.clock.now());
    expect(await controls()).toEqual({ review_a: false, review_b: true, review_o: false });
    expect(await w.q(`select control, enabled, changed_by from ov.review_control_history`)).toEqual([{ control: "review_a", enabled: false, changed_by: owner.userId }]);
    o.reply(e6, question);
    expect(await until(w, 8, () => repliesTo(w, e6).length === 1)).toBe(true);
    expect(repliesTo(w, e5)).toEqual([]);
    expect((await entryFor(w, e5))!.open).toEqual(["review_a"]);
    // Restored by the owner: the next reply waits again.
    await write.setReviewControl(w.h.t.db, owner, "review_a", true, w.h.clock.now());
    expect(await controls()).toEqual(ON);
    o.reply(e7, question);
    expect((await o.waitFor([e7]))[e7]!.open).toEqual(["review_a"]);
    await w.run(6);
    expect(repliesTo(w, e7)).toEqual([]);
  }, 900_000);
});
