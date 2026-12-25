/**
 * Owner decisions: changing the review settings (OD-16; plan section 13, "Owner decision: changing review settings").
 *
 * For review A and for review B separately. Turned off: drafts already waiting are never released and never requested
 * again, and stay available to approve, reject or leave to expire; work created afterwards runs. Turned back on: every
 * affected action not yet sent, scheduled ones and retries in progress included, moves to "Decisions waiting" at once.
 * Changing one control leaves the other as it is, and unrelated work runs throughout.
 */
import { describe, expect, it } from "vitest";
import * as write from "../../src/web/dashboard/write";
import { BLOG_CREATE, BLOG_UPDATE, blogWorld, decide, entryFor, entryState, outreachWorld, repliesTo, staff, to, until, SEND } from "./worlds";
import type { FamilyWorld } from "../families/kit";

const controls = async (w: FamilyWorld) => Object.fromEntries((await w.q(`select control, enabled from ov.review_controls order by control`)).map((r) => [r.control, r.enabled]));
const items = async (w: FamilyWorld) => (await w.q(`select count(*)::int n from ov.decision_items`))[0].n as number;

describe("owner decisions: changing review settings", () => {
  it("review A: off releases nothing waiting and asks nothing twice while new replies go; back on holds every unsent reply at once, scheduled and mid-retry; B and unrelated work are untouched", async () => {
    const o = await outreachWorld(8, { followUpGapDays: 2 });
    const { w, editors } = o;
    const [e1, e2, e3, e4, e5, e6, e7, e8] = editors as [string, string, string, string, string, string, string, string];
    const q = "Which SEO services do agencies order most often?";
    for (const e of [e1, e2, e3]) o.reply(e, q);
    const held = await o.waitFor([e1, e2, e3]);
    const owner = await w.session("owner");
    const reviewer = await staff(w, "reviewer-1", ["reviewer"]);

    // Off. The three drafts already waiting are not released and not requested again, however long.
    await write.setReviewControl(w.h.t.db, owner, "review_a", false, w.h.clock.now());
    expect(await controls(w)).toEqual({ review_a: false, review_b: true, review_o: false });
    await w.run(12);
    for (const e of [e1, e2, e3]) {
      expect(repliesTo(w, e), e).toEqual([]);
      expect(await entryState(w, held[e]!.id), e).toEqual({ state: "waiting", request_count: 1 });
    }
    expect(await items(w)).toBe(3);
    // Work created afterwards runs on its own.
    o.reply(e4, q);
    expect(await until(w, 8, () => repliesTo(w, e4).length === 1)).toBe(true);
    expect(await entryFor(w, e4, true)).toBeUndefined();
    // The waiting drafts can still be approved, rejected or left to expire.
    await decide(w, await reviewer.session(), [held[e1]!.id]);
    await decide(w, await reviewer.session(), [held[e2]!.id], "reject");
    expect(await until(w, 4, () => repliesTo(w, e1).length === 1)).toBe(true);
    expect(await until(w, 24 * 9, async () => (await entryState(w, held[e3]!.id)).state === "expired")).toBe(true);
    expect(await entryState(w, held[e2]!.id)).toEqual({ state: "rejected", request_count: 1 });
    for (const e of [e2, e3]) expect(repliesTo(w, e), e).toEqual([]);
    expect(await items(w)).toBe(3);
    // Unrelated work ran throughout: the publishers who never replied had their follow-up.
    for (const e of [e5, e6, e7, e8]) expect(to(w, e), e).toHaveLength(2);

    // Back on, with affected replies not yet sent. e5's reply fails once and waits for its retry; e6's reply waits for
    // the account's next active hour.
    w.inject({ op: SEND, kind: "transient", times: 1, retryAfterSeconds: 72 * 3600 });
    o.reply(e5, q);
    expect(await until(w, 8, () => w.calls.some((c) => c.op === SEND && /transient/.test(c.answer)))).toBe(true);
    const hour = w.h.clock.now().getUTCHours();
    await w.choice("timing.active_hours_utc", "account:mail-legiit", [[(hour + 12) % 24, (hour + 13) % 24]]);
    o.reply(e6, q);
    const pending = (e: string) => w.q(`select a.state, a.wake_at from ov.actions a where a.kind = 'reply' and a.recipients @> $1::jsonb and a.state in ('eligible', 'scheduled')`, [JSON.stringify([{ address: e }])]);
    expect(await until(w, 8, async () => (await pending(e6)).length === 1)).toBe(true);
    for (const e of [e5, e6]) {
      const [p] = await pending(e);
      // Queued for its time (eligible) or for its retry (scheduled).
      expect(["eligible", "scheduled"], e).toContain(p.state);
      expect(new Date(p.wake_at).getTime(), e).toBeGreaterThan(w.h.clock.now().getTime());
      expect(await entryFor(w, e, true), e).toBeUndefined();
    }
    await write.setReviewControl(w.h.t.db, owner, "review_a", true, w.h.clock.now());
    await w.run(1);
    // Both wait at once, before their send time came, each requested once; B is as it was.
    for (const e of [e5, e6]) {
      const x = await entryFor(w, e);
      expect(x?.open, e).toEqual(["review_a"]);
      expect(x?.request_count, e).toBe(1);
    }
    expect(await controls(w)).toEqual({ review_a: true, review_b: true, review_o: false });
    await w.run(30);
    for (const e of [e5, e6]) expect(repliesTo(w, e), e).toEqual([]);
    // Approved, each goes once.
    await decide(w, await reviewer.session(), [(await entryFor(w, e5))!.id, (await entryFor(w, e6))!.id]);
    expect(await until(w, 30, () => repliesTo(w, e5).length === 1 && repliesTo(w, e6).length === 1)).toBe(true);
    for (const e of editors) expect(repliesTo(w, e).length, e).toBeLessThanOrEqual(1);
  }, 900_000);

  it("review B: off releases nothing waiting and asks nothing twice while new changes go live; back on holds every unsent change at once, scheduled and mid-retry; A and new articles are untouched", async () => {
    const titles = ["How to brief a freelance SEO writer", "What a local SEO audit should cover", "How agencies price link building", "When to hire a technical SEO freelancer", "How to read an SEO proposal", "What an SEO content calendar needs"];
    const b = await blogWorld(titles, { askFirst: 3 });
    const { w, posts } = b;
    const [p1, p2, p3, p4, p5, p6] = posts as [string, string, string, string, string, string];
    const held = await b.held();
    const owner = await w.session("owner");
    const reviewer = await staff(w, "reviewer-1", ["reviewer"]);
    const updates = (p: string) => w.writes.filter((x) => x.op === BLOG_UPDATE && (x.payload as any).liveTarget.url === p);

    // Off. The three changes already waiting are not released and not requested again.
    await write.setReviewControl(w.h.t.db, owner, "review_b", false, w.h.clock.now());
    expect(await controls(w)).toEqual({ review_a: true, review_b: false, review_o: false });
    await w.run(12);
    for (const p of [p1, p2, p3]) {
      expect(updates(p), p).toEqual([]);
      expect(await entryState(w, held[p]!.id), p).toEqual({ state: "waiting", request_count: 1 });
    }
    expect(await items(w)).toBe(3);
    // A change prepared afterwards goes live on its own.
    await b.ask(titles[3]!);
    expect(await until(w, 30, () => updates(p4).length === 1)).toBe(true);
    // The waiting changes can still be approved, rejected or left to expire.
    await decide(w, await reviewer.session(), [held[p1]!.id]);
    await decide(w, await reviewer.session(), [held[p2]!.id], "reject");
    expect(await until(w, 4, () => updates(p1).length === 1)).toBe(true);
    expect(await until(w, 24 * 9, async () => (await entryState(w, held[p3]!.id)).state === "expired")).toBe(true);
    for (const p of [p2, p3]) expect(updates(p), p).toEqual([]);
    expect(await items(w)).toBe(3);

    // Back on, with affected changes not yet made: p5's change fails once and waits for its retry; p6's waits for the
    // account's next active hour.
    w.inject({ op: BLOG_UPDATE, kind: "transient", times: 1, retryAfterSeconds: 96 * 3600 });
    await b.ask(titles[4]!);
    expect(await until(w, 36, () => w.calls.some((c) => c.op === BLOG_UPDATE && /transient/.test(c.answer)))).toBe(true);
    const hour = w.h.clock.now().getUTCHours();
    await w.choice("timing.active_hours_utc", "account:blog-legiit", [[(hour + 12) % 24, (hour + 13) % 24]]);
    await b.ask(titles[5]!);
    const pending = (p: string) => w.q(`select state, wake_at from ov.actions where kind = 'modify_published' and live_target->>'url' = $1 and state in ('eligible', 'scheduled')`, [p]);
    expect(await until(w, 36, async () => (await pending(p6)).length === 1)).toBe(true);
    for (const p of [p5, p6]) {
      const [x] = await pending(p);
      expect(["eligible", "scheduled"], p).toContain(x.state);
      expect(new Date(x.wake_at).getTime(), p).toBeGreaterThan(w.h.clock.now().getTime());
    }
    await write.setReviewControl(w.h.t.db, owner, "review_b", true, w.h.clock.now());
    await w.run(1);
    const now = await b.held();
    for (const p of [p5, p6]) {
      expect(now[p]?.open, p).toEqual(["review_b"]);
      expect(now[p]?.request_count, p).toBe(1);
    }
    expect(await controls(w)).toEqual({ review_a: true, review_b: true, review_o: false });
    // New articles on real gaps keep going while they wait.
    await b.ask("How to write a brief for a link building campaign");
    expect(await until(w, 36, () => w.writes.some((x) => x.op === BLOG_CREATE && /link building campaign/i.test(JSON.stringify(x.payload))))).toBe(true);
    for (const p of [p5, p6]) expect(updates(p), p).toEqual([]);
    // Approved, each goes once.
    await decide(w, await reviewer.session(), [now[p5]!.id, now[p6]!.id]);
    expect(await until(w, 30, () => updates(p5).length === 1 && updates(p6).length === 1)).toBe(true);
    for (const p of posts) expect(updates(p).length, p).toBeLessThanOrEqual(1);
  }, 900_000);
});
