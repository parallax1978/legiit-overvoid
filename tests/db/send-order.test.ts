/**
 * Send order on one account (OD-02: a strong, time-sensitive opportunity can still run; OD-20: the recorded gap
 * between posts and the audience's active hours hold). Posts produced at different times share the account's slots
 * earliest deadline first: work whose window closes soonest takes the soonest slot, whichever was produced first, so
 * its window is not left to the slack of one pulse. The post that gives up its slot moves to the later time only where
 * its own window allows it, and the gap between the two sends still holds.
 */
import { describe, expect, it } from "vitest";
import { familyWorld, sentWith, type FamilyWorld } from "../families/kit";

const SEO = "https://legiit.com/categories/seo";
const HOUR = 3600_000;
const GAP_MINUTES = 360;

async function world(): Promise<FamilyWorld> {
  const w = await familyWorld();
  await w.account("x-legiit", "x", ["x.posts.create"]);
  await w.choice("posting.max_per_day", "account:x-legiit", 2);
  await w.choice("posting.min_gap_minutes", "account:x-legiit", GAP_MINUTES);
  // The audience is active from 20:00 to 04:00 UTC, so the first post waits for 20:00 and the second can follow
  // inside the same night.
  await w.choice("timing.active_hours_utc", "account:x-legiit", [[20, 4]]);
  await w.destination({ url: SEO, product: "marketplace" });
  return w;
}

const finding = (summary: string, closes: Date) => ({ kind: "question", summary, products: ["marketplace"], evidenceStrength: 0.85, meta: { buyerIntent: "buyer" }, freshUntil: closes });

describe("send order on one account", () => {
  it("work whose window closes first takes the earlier slot even when it was produced second; the other post keeps its window and the gap", async () => {
    const w = await world();
    const start = w.h.clock.now().getTime();
    const longCloses = new Date(start + 6 * 24 * HOUR);
    await w.ingest("02-research-listening", [finding("ORDER-LONG agency owners comparing SEO freelancers for a link building project next month", longCloses)]);
    // The long-window post is produced first and holds the account's next slot (20:00, the start of the active hours).
    for (let i = 0; i < 8; i++) {
      await w.run(1);
      if ((await w.q(`select 1 from ov.actions where account_id = 'x-legiit' and kind = 'original'`)).length) break;
    }
    const [held] = await w.q(`select wake_at from ov.actions where account_id = 'x-legiit' and kind = 'original'`);
    expect(held, "the long-window post was produced").toBeTruthy();
    const slot = new Date(held.wake_at).getTime();
    expect(slot).toBeGreaterThan(w.h.clock.now().getTime());
    expect(w.writes).toHaveLength(0);

    // Then work arrives whose window closes half an hour after the gap following that slot: it fits either slot.
    const urgentCloses = new Date(slot + GAP_MINUTES * 60_000 + 30 * 60_000);
    await w.ingest("02-research-listening", [finding("ORDER-URGENT agency asking tonight for an SEO freelancer to fix a broken site before a launch", urgentCloses)]);
    await w.run(Math.ceil((urgentCloses.getTime() - w.h.clock.now().getTime()) / HOUR) + 8);

    const urgent = sentWith(w, "ORDER-URGENT");
    const long = sentWith(w, "ORDER-LONG");
    expect(urgent).toHaveLength(1);
    expect(long).toHaveLength(1);
    const u = Date.parse(urgent[0]!.at);
    const l = Date.parse(long[0]!.at);
    // Earliest deadline first, whichever was produced first.
    expect(u, "the post whose window closes first goes first").toBeLessThan(l);
    expect(u).toBeLessThan(urgentCloses.getTime());
    expect(l).toBeLessThan(longCloses.getTime());
    // The recorded gap between the two sends still holds.
    expect(l - u).toBeGreaterThanOrEqual(GAP_MINUTES * 60_000);
    // The post that moved says why; nothing was retired.
    const moved = await w.q(`select a.state, a.state_reason from ov.actions a join ov.work_orders wo on wo.id = a.work_order_id join ov.opportunities o on o.id = wo.opportunity_id where o.angle like 'ORDER-LONG%'`);
    expect(moved).toHaveLength(1);
    expect(moved[0].state).toBe("verified");
    expect(await w.q(`select count(*)::int n from ov.actions where account_id = 'x-legiit' and state = 'retired'`)).toEqual([{ n: 0 }]);
    // Each post reached the provider once.
    for (const k of new Set(w.calls.filter((c) => c.op === "x.posts.create").map((c) => c.key))) expect(w.calls.filter((c) => c.key === k)).toHaveLength(1);
  }, 300_000);
});
