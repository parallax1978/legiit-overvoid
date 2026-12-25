/**
 * The owner's option to approve every original piece before it is published (Chris, 2026-12-25; D-073).
 *
 * It is a third review control beside A and B: off on a new install (ordinary original work runs on its own, owner
 * decision 13), switched only by the owner, and when on every new piece waits for a person. Like A and B, turning it
 * off releases nothing that is already waiting, and it never touches the other two.
 */
import { describe, expect, it } from "vitest";
import * as write from "../../src/web/dashboard/write";
import { BLOG_CREATE, blogWorld, decide, staff, until } from "./worlds";

describe("owner option: approve before publishing", () => {
  it("is off on a new install; on, each new piece waits for a person and goes once as approved; off again releases nothing waiting; A and B are untouched; only the owner changes it", async () => {
    const b = await blogWorld([], {});
    const { w } = b;
    const controls = async () => Object.fromEntries((await w.q(`select control, enabled from ov.review_controls order by control`)).map((r) => [r.control, r.enabled]));
    const creates = () => w.writes.filter((x) => x.op === BLOG_CREATE);
    const waiting = () =>
      w.q(
        `select d.id, d.state, d.request_count, coalesce(array(select r.kind from ov.action_requirements r where r.action_id = a.id and r.state = 'open' order by r.kind), '{}') as open
           from ov.decision_items d join ov.actions a on a.id = d.current_action_id where a.kind = 'original' order by d.requested_at`,
      );
    expect(await controls()).toEqual({ review_a: true, review_b: true, review_o: false });
    const owner = await w.session("owner");
    const reviewer = await staff(w, "reviewer-1", ["reviewer"]);

    // Off: an ordinary new article is published on its own (owner decision 13).
    await b.ask("How to brief a freelance SEO writer");
    expect(await until(w, 48, () => creates().length === 1)).toBe(true);
    expect(await waiting()).toEqual([]);

    // Staff cannot switch it; the owner can.
    await expect(write.setReviewControl(w.h.t.db, await reviewer.session(), "review_o", true, w.h.clock.now())).rejects.toThrow();
    expect(await controls()).toEqual({ review_a: true, review_b: true, review_o: false });
    await write.setReviewControl(w.h.t.db, owner, "review_o", true, w.h.clock.now());
    expect(await controls()).toEqual({ review_a: true, review_b: true, review_o: true });

    // On: the next article is written, then waits for a person. Nothing is published meanwhile.
    await b.ask("What a local SEO audit should cover");
    expect(await until(w, 48, async () => (await waiting()).length === 1)).toBe(true);
    const [item] = await waiting();
    expect(item.open).toEqual(["review_o"]);
    await w.run(12);
    expect(creates()).toHaveLength(1);
    expect((await waiting())[0]).toMatchObject({ state: "waiting", request_count: 1 });

    // Off again: what is already waiting is not released; work created afterwards runs on its own.
    await write.setReviewControl(w.h.t.db, owner, "review_o", false, w.h.clock.now());
    await w.run(12);
    expect(creates()).toHaveLength(1);
    expect((await waiting())[0]).toMatchObject({ state: "waiting", request_count: 1 });
    await b.ask("How agencies price link building");
    expect(await until(w, 48, () => creates().length === 2)).toBe(true);

    // A reviewer approves the waiting piece: it is published once, exactly.
    await decide(w, await reviewer.session(), [item.id]);
    expect(await until(w, 12, () => creates().length === 3)).toBe(true);
    await w.run(6);
    expect(creates()).toHaveLength(3);
    expect(await controls()).toEqual({ review_a: true, review_b: true, review_o: false });
  }, 900_000);
});
