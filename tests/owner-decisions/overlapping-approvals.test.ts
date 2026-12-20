/**
 * Owner decisions: overlapping approvals (OD-17, OD-18, OD-19, OD-27; plan section 13, "Owner decision: overlapping
 * approvals").
 *
 * Every requirement that applies to the actual action is evaluated at dispatch and at every retry, and the action goes
 * only when each is satisfied. A staff approval of a reply that proposes Chris releases review A only, and with A off
 * the reply still waits for him. A reply that would accept a fee needs its own purchase approval besides review A, and
 * a change to a published page that commits money needs review B and a purchase approval. One decision counts for
 * several requirements only where the decider holds each authority and the record names each exact scope (Chris on a
 * screen showing them all); a requirement the decider has no authority for stays open in the same entry, with no
 * second request. A changed scope or a lost authority at dispatch or at retry voids only the requirements it touches.
 *
 * Family 20 covers rule C for pitches approved as a list, an added recipient and a changed pitch; family 15 the fee
 * acknowledgement and the fee proposal.
 */
import { describe, expect, it } from "vitest";
import * as write from "../../src/web/dashboard/write";
import { Forbidden } from "../../src/web/session";
import { RESPONDERS } from "../../packages/emulators/src/model-double";
import { BLOG_UPDATE, blogWorld, CHANGES, decide, entryFor, entryState, outreachWorld, repliesTo, staff, until, SEND } from "./worlds";

/** The model drafts a reply agreeing to the fee when asked to go ahead (the code, not the model, sees the commitment). */
const AGREES_TO_PAY = { overrides: { responder: (i: any) => (/go ahead/i.test(String(i.classification?.summary ?? "")) ? { text: "Hi there,\n\nYes, let's proceed with the $150 sponsored link. Please invoice us.", attachesItem: false, proposesChris: false, acceptsFee: false } : RESPONDERS.responder!(i)) } };

const decisionsOn = (w: Parameters<typeof entryState>[0], itemId: string) =>
  w.q(`select u.email, d.covers from ov.approval_decisions d join ov.users u on u.id = d.decider_user_id where d.decision_item_id = $1 order by d.decided_at, d.id`, [itemId]).then((rows) => rows.map((r) => ({ by: r.email as string, kinds: (r.covers as Array<{ kind: string }>).map((x) => x.kind).sort() })));

describe("owner decisions: overlapping approvals", () => {
  it("a reply proposing Chris as a guest: staff release review A only, his one decision covers both scopes, with A off it waits for him alone, and each is rechecked at dispatch and at retry", async () => {
    const o = await outreachWorld(5);
    const { w, editors } = o;
    const [e1, e2, e3, e4, e5] = editors as [string, string, string, string, string];
    const guest = "Thanks for the note. Would Chris come on our podcast as a guest next month?";
    for (const e of [e1, e2, e3]) o.reply(e, guest);
    const held = await o.waitFor([e1, e2, e3]);
    for (const e of [e1, e2, e3]) {
      expect(held[e]!.open, e).toEqual(["review_a", "rule_c"]);
      expect(held[e]!.payload.proposesChris).toBe(true);
    }
    const reviewer = await staff(w, "reviewer-1", ["reviewer"]);
    const owner = await w.session("owner");

    // e1: the staff approval satisfies review A only; the entry keeps waiting for Chris, with no second request.
    const [r1] = await decide(w, await reviewer.session(), [held[e1]!.id]);
    expect(r1).toMatchObject({ decided: ["review_a"], stillOpen: ["rule_c"] });
    await expect(decide(w, await reviewer.session(), [held[e1]!.id])).rejects.toThrow(Forbidden);
    await w.run(6);
    expect(repliesTo(w, e1)).toEqual([]);
    expect(await entryState(w, held[e1]!.id)).toEqual({ state: "waiting", request_count: 1 });
    await decide(w, owner, [held[e1]!.id]);
    // e2: Chris's one decision, on a screen showing both scopes, satisfies both: he holds the authority for each and
    // the record names each.
    const [r2] = await decide(w, owner, [held[e2]!.id]);
    expect(r2).toMatchObject({ decided: ["review_a", "rule_c"], stillOpen: [] });
    expect(await decisionsOn(w, held[e2]!.id)).toEqual([{ by: "owner@example.test", kinds: ["review_a", "rule_c"] }]);
    expect(await until(w, 4, () => repliesTo(w, e1).length === 1 && repliesTo(w, e2).length === 1)).toBe(true);
    expect(await decisionsOn(w, held[e1]!.id)).toEqual([{ by: "reviewer-1@example.test", kinds: ["review_a"] }, { by: "owner@example.test", kinds: ["rule_c"] }]);

    // e3, at retry: approved by Chris, the first attempt fails, and a recipient is added before the retry. The retry
    // rechecks every requirement: both are void (rule C names its recipients, review A its exact scope), nothing goes,
    // and the entry returns once with both open.
    w.inject({ op: SEND, kind: "transient", times: 1, retryAfterSeconds: 1800 });
    await decide(w, owner, [held[e3]!.id]);
    expect(await until(w, 3, () => w.calls.some((c) => c.op === SEND && /transient/.test(c.answer)))).toBe(true);
    await CHANGES.recipients(w, held[e3]!.action_id);
    await w.run(4);
    expect(repliesTo(w, e3)).toEqual([]);
    expect(await entryState(w, held[e3]!.id)).toEqual({ state: "waiting", request_count: 2 });
    expect((await entryFor(w, e3))!.open).toEqual(["review_a", "rule_c"]);
    await decide(w, owner, [held[e3]!.id]);
    expect(await until(w, 4, () => repliesTo(w, e3).length === 1)).toBe(true);
    expect((repliesTo(w, e3)[0]!.payload as any).recipients.map((r: any) => r.address)).toEqual([e3, "colleague@publisher.example"]);

    // With review A off a reply proposing him still waits, for him alone; a staff reviewer cannot release it. At
    // dispatch, his approval of a pitch that then changes is void and the entry returns once.
    await write.setReviewControl(w.h.t.db, owner, "review_a", false, w.h.clock.now());
    for (const e of [e4, e5]) o.reply(e, guest);
    const offHeld = await o.waitFor([e4, e5]);
    for (const e of [e4, e5]) expect(offHeld[e]!.open, e).toEqual(["rule_c"]);
    await expect(decide(w, await reviewer.session(), [offHeld[e4]!.id])).rejects.toThrow(/no authority/);
    await decide(w, owner, [offHeld[e4]!.id, offHeld[e5]!.id]);
    await w.q(`update ov.actions set payload = jsonb_set(payload, '{pitch}', to_jsonb('A changed pitch for Chris'::text)) where id = $1`, [offHeld[e5]!.action_id]);
    expect(await until(w, 4, () => repliesTo(w, e4).length === 1)).toBe(true);
    await w.run(3);
    expect(repliesTo(w, e5)).toEqual([]);
    expect(await entryState(w, offHeld[e5]!.id)).toEqual({ state: "waiting", request_count: 2 });
    expect((await entryFor(w, e5))!.open).toEqual(["rule_c"]);
    await decide(w, owner, [offHeld[e5]!.id]);
    expect(await until(w, 4, () => repliesTo(w, e5).length === 1)).toBe(true);
    await w.run(6);
    for (const e of editors) expect(repliesTo(w, e), e).toHaveLength(1);
  }, 900_000);

  it("a reply that would accept a fee needs its own purchase approval besides review A; a decider lacking one authority leaves it open in the same entry; a lost authority at retry reopens only its requirement", async () => {
    const o = await outreachWorld(3, { model: AGREES_TO_PAY });
    const { w, editors } = o;
    const [e1, e2, e3] = editors as [string, string, string];
    for (const e of editors) o.reply(e, "We charge a $150 fee for a sponsored link on this page.");
    await o.waitFor(editors);
    for (const e of editors) o.reply(e, "Great. Shall we go ahead at $150 for the sponsored link?");
    // The drafted reply agreeing to pay replaces the acknowledgement in the same entry.
    const held: Record<string, Awaited<ReturnType<typeof entryFor>>> = {};
    expect(await until(w, 8, async () => {
      for (const e of editors) held[e] = await entryFor(w, e);
      return editors.every((e) => held[e]?.open.includes("purchase"));
    })).toBe(true);
    for (const e of editors) {
      expect(held[e]!.open, e).toEqual(["purchase", "review_a"]);
      expect(held[e]!.request_count, e).toBe(1);
    }
    const accepted = (e: string) => repliesTo(w, e).filter((x) => /\$150/.test(String((x.payload as any).text)));
    const reviewer = await staff(w, "reviewer-1", ["reviewer"]);
    const buyer = await staff(w, "buyer-1", ["purchase_approver"]);
    const both = await staff(w, "lead-1", ["reviewer", "purchase_approver"]);

    // e1: the reviewer has no authority for the purchase: it stays open in the same entry, with no second request.
    const [r1] = await decide(w, await reviewer.session(), [held[e1]!.id]);
    expect(r1).toMatchObject({ decided: ["review_a"], stillOpen: ["purchase"] });
    await w.run(4);
    expect(accepted(e1)).toEqual([]);
    expect(await entryState(w, held[e1]!.id)).toEqual({ state: "waiting", request_count: 1 });
    // The purchase approval needs the second sign-in step.
    await expect(decide(w, await buyer.session(false), [held[e1]!.id])).rejects.toThrow();
    await decide(w, await buyer.session(true), [held[e1]!.id]);
    // e2: one person holding both roles decides both scopes at once.
    const [r2] = await decide(w, await both.session(true), [held[e2]!.id]);
    expect(r2).toMatchObject({ decided: ["purchase", "review_a"], stillOpen: [] });
    expect(await until(w, 4, () => accepted(e1).length === 1 && accepted(e2).length === 1)).toBe(true);

    // e3, at retry: both approved, the first attempt fails, and the purchase approver loses the role before the
    // retry. Only the purchase reopens; review A stays satisfied; the entry returns once; nothing goes.
    await decide(w, await reviewer.session(), [held[e3]!.id]);
    w.inject({ op: SEND, kind: "transient", times: 1, retryAfterSeconds: 1800 });
    await decide(w, await buyer.session(true), [held[e3]!.id]);
    expect(await until(w, 3, () => w.calls.some((c) => c.op === SEND && /transient/.test(c.answer)))).toBe(true);
    await w.q(`delete from ov.user_roles where user_id = $1`, [buyer.id]);
    await w.run(4);
    expect(accepted(e3)).toEqual([]);
    expect(await entryState(w, held[e3]!.id)).toEqual({ state: "waiting", request_count: 2 });
    expect((await entryFor(w, e3))!.open).toEqual(["purchase"]);
    await decide(w, await both.session(true), [held[e3]!.id]);
    expect(await until(w, 4, () => accepted(e3).length === 1)).toBe(true);
    await w.run(6);
    for (const e of editors) expect(accepted(e), e).toHaveLength(1);
  }, 900_000);

  it("a change to a published page that commits money needs review B and its own purchase approval, rechecked at dispatch and at retry", async () => {
    const b = await blogWorld(["How to brief a freelance SEO writer", "What a local SEO audit should cover", "How agencies price link building"], { updateSpendEffect: "may_commit_or_increase" });
    const { w, posts } = b;
    const [p1, p2, p3] = posts as [string, string, string];
    const held = await b.held();
    for (const p of posts) expect(held[p]!.open, p).toEqual(["purchase", "review_b"]);
    const updates = (p?: string) => w.writes.filter((x) => x.op === BLOG_UPDATE && (!p || (x.payload as any).liveTarget.url === p));
    const reviewer = await staff(w, "reviewer-1", ["reviewer"]);
    const buyer = await staff(w, "buyer-1", ["purchase_approver"]);
    const owner = await w.session("owner", true);

    // p1: review B by a reviewer leaves the purchase open; the purchase approval releases it.
    const [r1] = await decide(w, await reviewer.session(), [held[p1]!.id]);
    expect(r1).toMatchObject({ decided: ["review_b"], stillOpen: ["purchase"] });
    await w.run(3);
    expect(updates()).toEqual([]);
    await decide(w, await buyer.session(true), [held[p1]!.id]);
    // p2, at dispatch: Chris approves both at once, then the page changes on the blog before the send. Both are void
    // (the live target is in each scope); the change is prepared again and returns once.
    const [r2] = await decide(w, owner, [held[p2]!.id]);
    expect(r2).toMatchObject({ decided: ["purchase", "review_b"], stillOpen: [] });
    w.live.set(p2, "rev-2");
    expect(await until(w, 4, () => updates(p1).length === 1)).toBe(true);
    await w.run(2);
    expect(updates(p2)).toEqual([]);
    expect(await entryState(w, held[p2]!.id)).toEqual({ state: "waiting", request_count: 2 });
    expect(await until(w, 6, async () => (await b.held())[p2]?.live.stateHash === "rev-2")).toBe(true);
    expect((await b.held())[p2]!.open).toEqual(["purchase", "review_b"]);
    // p3, at retry: approved by both, the first attempt fails, and the reviewer loses the role before the retry: only
    // review B reopens.
    w.inject({ op: BLOG_UPDATE, kind: "transient", times: 1, retryAfterSeconds: 1800 });
    await decide(w, await reviewer.session(), [held[p3]!.id]);
    await decide(w, await buyer.session(true), [held[p3]!.id]);
    expect(await until(w, 3, () => w.calls.some((c) => c.op === BLOG_UPDATE && /transient/.test(c.answer)))).toBe(true);
    await w.q(`delete from ov.user_roles where user_id = $1`, [reviewer.id]);
    await w.run(4);
    expect(updates(p3)).toEqual([]);
    expect(await entryState(w, held[p3]!.id)).toEqual({ state: "waiting", request_count: 2 });
    expect((await b.held())[p3]!.open).toEqual(["review_b"]);
    // Decided as they now stand, each page changes exactly once.
    const now = await b.held();
    await decide(w, owner, [now[p2]!.id, now[p3]!.id]);
    expect(await until(w, 4, () => updates(p2).length === 1 && updates(p3).length === 1)).toBe(true);
    await w.run(6);
    for (const p of posts) expect(updates(p), p).toHaveLength(1);
  }, 900_000);
});
