/**
 * A long outage, then recovery (PLAN: "Bounded catch-up, expired items retired, facts and links revalidated before
 * any delayed send. Approvals are rechecked like any other dispatch."). Work planned before the outage is delayed for
 * three days. On recovery the delayed work stays bounded (catchup.max_items_after_outage, a share of the account's own
 * recorded daily ceiling, freshest first, and never more than the ceiling in any 24 hours), timely (nothing goes after
 * its window closed) and eligible (every rule is rechecked on the actual action: an account whose grant expired during
 * the outage sends nothing). A reply waiting for a person is never released, retired or reordered by the catch-up.
 */
import { describe, expect, it } from "vitest";
import { familyWorld, sentWith, type FamilyWorld, HOUR } from "../families/kit";
import { holdForReview } from "../../src/engine/decisions";
import { tick } from "../../src/engine/tick";

const SEO = "https://legiit.com/categories/seo";
const DAY_MS = 24 * HOUR * 1000;
const CEILING = 6;

const question = (marker: string, freshUntil: Date) => ({ kind: "question", summary: `${marker} Who can recommend an SEO agency for a dentist?`, products: ["marketplace"], meta: { buyerIntent: "buyer" }, freshUntil });

async function world(): Promise<{ w: FamilyWorld; held: string }> {
  const w = await familyWorld({ media: true });
  await w.account("x-legiit", "x", ["x.posts.create", "x.posts.reply"]);
  await w.account("threads-legiit", "threads", ["threads.posts.create"]);
  await w.choice("posting.max_per_day", "account:x-legiit", CEILING);
  await w.choice("posting.min_gap_minutes", "account:x-legiit", 30);
  await w.choice("posting.max_per_day", "account:threads-legiit", 8);
  await w.choice("posting.min_gap_minutes", "account:threads-legiit", 30);
  // Both audiences' recorded active hours start at midnight UTC, so work planned at noon waits for them.
  for (const id of ["x-legiit", "threads-legiit"]) await w.choice("timing.active_hours_utc", `account:${id}`, [[0, 12]]);
  await w.destination({ url: SEO, product: "marketplace" });
  // A reply waiting for review A on the account that catches up.
  const now = w.h.clock.now();
  const conv = (await w.q(`insert into ov.conversations (channel, account_id, handle, state) values ('x', 'x-legiit', '@agencyowner', 'open') returning id`))[0].id;
  const a = (
    await w.q(
      `insert into ov.actions (action_key, channel, operation, account_id, kind, content_hash, state, wake_at, payload, recipients, conversation_id, evidence_class)
       values ('held-reply-outage', 'x', 'x.posts.reply', 'x-legiit', 'reply', 'held-reply-outage', 'eligible', $1, $2, $3, $4, 'simulated') returning *`,
      [now, { text: "HELD-OUTAGE Thanks, here is how buyers compare SEO providers.", seller: { objective: "buyer_acquisition", products: ["marketplace"] } }, JSON.stringify([{ id: "agencyowner", address: "@agencyowner" }]), conv],
    )
  )[0];
  const held = await w.h.deps.db.tx("ov_app", (c) => holdForReview(c, a, ["review_a"], now, null));
  return { w, held: held.itemId };
}

const sendTimes = (w: FamilyWorld, account: string) => w.writes.filter((x) => x.accountId === account).map((x) => Date.parse(x.at)).sort((a, b) => a - b);

describe("a long outage, then recovery", () => {
  for (const recorded of [true, false]) {
    it(`delayed work stays bounded, timely and eligible${recorded ? " (catch-up recorded as half a day of the ceiling)" : " (no catch-up record: only the ceiling and each item's window bound it)"}`, async () => {
      const { w, held } = await world();
      if (recorded) await w.choice("catchup.max_items_after_outage", "account:x-legiit", 0.5);
      else await w.q(`update ov.operating_choices set superseded_at = $1 where key = 'catchup.max_items_after_outage' and superseded_at is null`, [w.h.clock.now()]);
      const t0 = w.h.clock.now();
      // Six opportunities, each planned for both accounts: two with windows that close during the outage, four open
      // for ten days.
      const short = new Date(t0.getTime() + 30 * HOUR * 1000);
      const long = new Date(t0.getTime() + 10 * DAY_MS);
      await w.ingest("02-research-listening", [question("OUT-1", short), question("OUT-2", short), question("OUT-3", long), question("OUT-4", long), question("OUT-5", long), question("OUT-6", long)]);
      // Selected, then produced; the posts wait for their send times after midnight.
      for (let i = 0; i < 8 && (await w.q(`select count(*)::int n from ov.actions where kind = 'original'`))[0].n < 12; i++) await w.run(1);
      const planned = await w.q(`select a.id, w.angle as text, (a.payload->>'sendAt')::timestamptz as send_at from ov.actions a join ov.work_orders w on w.id = a.work_order_id where a.account_id = 'x-legiit' and a.kind = 'original' order by (a.payload->>'sendAt')::timestamptz, a.id`);
      expect(planned).toHaveLength(6);
      expect(w.writes).toEqual([]);

      expect(w.h.clock.now().getUTCHours()).toBeGreaterThan(12);
      // The outage: no scheduler pulse for three days. Meanwhile the Threads grant expires.
      await w.q(`update ov.grants set expires_at = $1 where account_id = 'threads-legiit'`, [new Date(t0.getTime() + DAY_MS)]);
      w.h.clock.advance(72 * HOUR);
      const back = w.h.clock.now();
      await tick(w.h.deps, "recovery");
      await w.h.executor.drain();
      await w.run(12);

      const xSent = w.writes.filter((x) => x.accountId === "x-legiit");
      const states = await w.q(`select a.id, a.state, a.state_reason, w.angle as text from ov.actions a join ov.work_orders w on w.id = a.work_order_id where a.account_id = 'x-legiit' and a.kind = 'original'`);
      const byId = new Map(states.map((r) => [r.id, r]));
      // Timely: nothing goes after its window closed; those items are retired with the reason.
      for (const m of ["OUT-1", "OUT-2"]) {
        expect(sentWith(w, m)).toEqual([]);
        const r = states.find((x) => String(x.text).includes(m))!;
        expect(r.state).toBe("retired");
        expect(r.state_reason).toMatch(/window/);
      }
      // Bounded: of the four still inside their window, the freshest go; with a record of half a day of a ceiling of
      // six, three; the oldest is retired as caught up. Without a record all four go, still within the ceiling.
      const open = planned.filter((p) => !/OUT-[12] /.test(String(p.text)));
      expect(open).toHaveLength(4);
      const keep = recorded ? 3 : 4;
      const kept = open.slice(open.length - keep);
      const dropped = open.slice(0, open.length - keep);
      for (const k of kept) expect(byId.get(k.id)!.state).toBe("verified");
      for (const d of dropped) {
        expect(byId.get(d.id)!.state).toBe("retired");
        expect(byId.get(d.id)!.state_reason).toMatch(/catch-up/);
      }
      expect(xSent.filter((x) => /OUT-\d/.test(JSON.stringify(x.payload)))).toHaveLength(keep);
      // The delayed work went promptly after recovery, spaced by the recorded gap, and never above the ceiling.
      const t = sendTimes(w, "x-legiit");
      expect(t[0]! - back.getTime()).toBeLessThanOrEqual(2 * HOUR * 1000);
      for (let i = 1; i < t.length; i++) expect(t[i]! - t[i - 1]!).toBeGreaterThanOrEqual(30 * 60_000);
      for (let i = CEILING; i < t.length; i++) expect(t[i]! - t[i - CEILING]!).toBeGreaterThanOrEqual(DAY_MS);
      // Eligible: the account whose grant expired during the outage sends nothing.
      expect(w.writes.filter((x) => x.accountId === "threads-legiit")).toEqual([]);
      // The reply waiting for a person was neither released, retired nor asked for again.
      expect(await w.q(`select d.state, d.request_count, a.state as action_state from ov.decision_items d join ov.actions a on a.id = d.current_action_id where d.id = $1`, [held])).toEqual([{ state: "waiting", request_count: 1, action_state: "pending_review" }]);
      expect(sentWith(w, "HELD-OUTAGE")).toEqual([]);

      // New work after recovery is not held back by the backlog: it goes on the same account within its day.
      await w.ingest("02-research-listening", [question("AFTER-OUTAGE", new Date(w.h.clock.now().getTime() + 2 * DAY_MS))]);
      await w.run(4);
      expect(sentWith(w, "AFTER-OUTAGE").filter((x) => x.accountId === "x-legiit")).toHaveLength(1);
      const all = sendTimes(w, "x-legiit");
      for (let i = CEILING; i < all.length; i++) expect(all[i]! - all[i - CEILING]!).toBeGreaterThanOrEqual(DAY_MS);
    });
  }
});
