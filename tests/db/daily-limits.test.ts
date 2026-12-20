/**
 * Daily limits per actual account (OD-02: capacity is a ceiling, never a target; OD-18/19: every rule is rechecked on
 * the actual action at dispatch and at retry). One opportunity can produce work for several accounts; each account's
 * own recorded ceiling is checked at selection, and again at send, where simultaneous dispatches, retries and sends
 * whose outcome is still being reconciled all count against the account's day. An account at its limit waits for its
 * next slot; the account with room continues.
 */
import { describe, expect, it } from "vitest";
import { familyWorld, sentWith, type FamilyWorld, HOUR } from "../families/kit";

const SEO = "https://legiit.com/categories/seo";
const DAY_MS = 24 * HOUR * 1000;

const question = (marker: string) => ({ kind: "question", summary: `${marker} Who can recommend an SEO agency for a dentist?`, products: ["marketplace"], meta: { buyerIntent: "buyer" } });

async function twoAccounts(): Promise<FamilyWorld> {
  // Rendered images go to an in-memory store, so a variant with an image is produced like any other.
  const w = await familyWorld({ media: true });
  await w.account("x-legiit", "x", ["x.posts.create"]);
  await w.account("threads-legiit", "threads", ["threads.posts.create"]);
  await w.destination({ url: SEO, product: "marketplace" });
  return w;
}

/** Send times on one account, in order. */
const sendTimes = (w: FamilyWorld, account: string) => w.writes.filter((x) => x.accountId === account).map((x) => Date.parse(x.at)).sort((a, b) => a - b);

/** No rolling 24 hours holds more than `ceiling` sends on the account. */
function expectWithinCeiling(w: FamilyWorld, account: string, ceiling: number) {
  const t = sendTimes(w, account);
  for (let i = ceiling; i < t.length; i++) expect(t[i]! - t[i - ceiling]!, `${account}: send ${i + 1} came within 24h of send ${i + 1 - ceiling}`).toBeGreaterThanOrEqual(DAY_MS);
}

describe("daily limits are checked for each actual account", () => {
  for (const full of ["x-legiit", "threads-legiit"] as const) {
    const other = full === "x-legiit" ? "threads-legiit" : "x-legiit";
    const fullChannel = full === "x-legiit" ? "x" : "threads";
    it(`an opportunity planned for two accounts: ${other} has room and posts at once, ${full} is at its daily limit and waits for its next slot`, async () => {
      const w = await twoAccounts();
      await w.choice("posting.max_per_day", `account:${full}`, 1);
      await w.choice("posting.max_per_day", `account:${other}`, 8);

      // The first opportunity uses the full account's one slot for the day.
      await w.ingest("02-research-listening", [question("DL-FIRST")]);
      await w.run(3);
      expect(sentWith(w, "DL-FIRST").map((x) => x.accountId).sort()).toEqual(["threads-legiit", "x-legiit"]);

      // The second opportunity is planned for both accounts. The account with room continues at once.
      await w.ingest("02-research-listening", [question("DL-SECOND")]);
      await w.run(3);
      expect(sentWith(w, "DL-SECOND").filter((x) => x.accountId === other)).toHaveLength(1);
      // The account at its limit gets no work beyond its ceiling: no second post within its day.
      expect(sentWith(w, "DL-SECOND").filter((x) => x.accountId === full)).toHaveLength(0);
      expect(await w.q(`select count(*)::int n from ov.work_orders w join ov.opportunities o on o.id = w.opportunity_id where o.angle like '%DL-SECOND%' and w.account_id = $1`, [full])).toEqual([{ n: 0 }]);
      // Its share of the opportunity waits for the account's next slot (capacity-limited, not declined or dropped).
      const [opp] = await w.q(`select state, decision from ov.opportunities where angle like '%DL-SECOND%'`);
      expect(opp.state).toBe("scored");
      expect(opp.decision.pool).toBe(`post:${full}:${fullChannel}`);
      expect(opp.decision.slotOpensAt).toBeTruthy();

      // Once the slot opens (a day after the first post was made), the waiting account posts it once.
      await w.run(26);
      expect(sentWith(w, "DL-SECOND").filter((x) => x.accountId === full)).toHaveLength(1);
      // The account that already posted is not given the same work again.
      expect(sentWith(w, "DL-SECOND").filter((x) => x.accountId === other)).toHaveLength(1);
      expect(await w.q(`select count(*)::int n from ov.work_orders w join ov.opportunities o on o.id = w.opportunity_id where o.angle like '%DL-SECOND%'`)).toEqual([{ n: 2 }]);
      expectWithinCeiling(w, full, 1);
      expectWithinCeiling(w, other, 8);
    });
  }

  for (const fault of ["none", "crash_after_write"] as const) {
    it(`simultaneous sends on one account are checked against its day at send time${fault === "none" ? "" : "; a send whose outcome is still being reconciled counts as sent"}`, async () => {
      const w = await twoAccounts();
      await w.choice("posting.max_per_day", "account:x-legiit", 8);
      await w.choice("posting.max_per_day", "account:threads-legiit", 8);
      // Both posts are due at the same hour (the account's recorded active hour), so their dispatches run together.
      await w.choice("timing.active_hours_utc", "account:x-legiit", [[16, 17]]);
      await w.ingest("02-research-listening", [question("SIM-A"), question("SIM-B")]);
      await w.run(2);
      const due = await w.q(`select id, state, wake_at from ov.actions where account_id = 'x-legiit' and kind = 'original' order by created_at`);
      expect(due.map((a) => a.state)).toEqual(["eligible", "eligible"]);
      expect(new Set(due.map((a) => new Date(a.wake_at).toISOString())).size).toBe(1);
      // The account's ceiling is lowered to one after both were produced: the recheck at send uses the current record.
      await w.choice("posting.max_per_day", "account:x-legiit", 1);
      if (fault !== "none") w.inject({ op: "x.posts.create", kind: fault });
      // Past the recorded gap between posts as well, so only the day's ceiling can still hold the second one.
      await w.run(6);
      expect(w.writes.filter((x) => x.accountId === "x-legiit")).toHaveLength(1);
      const waiting = await w.q(`select state, wake_at, state_reason from ov.actions where account_id = 'x-legiit' and kind = 'original' and id not in (select id from ov.actions where action_key = any($1))`, [w.writes.filter((x) => x.accountId === "x-legiit").map((x) => x.key)]);
      expect(waiting).toHaveLength(1);
      // Deferred to the account's next slot, not failed or retired.
      expect(waiting[0].state).toBe("deferred");
      expect(waiting[0].state_reason).toMatch(/posting\.max_per_day/);
      // The unrelated account was never held by the other account's limit.
      expect(sentWith(w, /SIM-[AB]/).filter((x) => x.accountId === "threads-legiit")).toHaveLength(2);

      await w.run(28);
      expect(w.writes.filter((x) => x.accountId === "x-legiit")).toHaveLength(2);
      expect(await w.q(`select state from ov.actions where account_id = 'x-legiit' and kind = 'original' order by created_at`)).toEqual([{ state: "verified" }, { state: "verified" }]);
      expectWithinCeiling(w, "x-legiit", 1);
      // Each post reached the provider once.
      for (const k of new Set(w.calls.filter((c) => c.op === "x.posts.create").map((c) => c.key))) expect(w.calls.filter((c) => c.key === k)).toHaveLength(1);
    });
  }

  it("a retry is checked against the account's day again: it waits for the next slot instead of exceeding the ceiling", async () => {
    const w = await twoAccounts();
    await w.choice("posting.max_per_day", "account:x-legiit", 8);
    await w.choice("posting.max_per_day", "account:threads-legiit", 8);
    await w.choice("timing.active_hours_utc", "account:x-legiit", [[16, 17]]);
    // No spacing between posts is recorded for this account, so only the day's ceiling can hold the retry.
    await w.choice("posting.min_gap_minutes", "account:x-legiit", 0);
    await w.ingest("02-research-listening", [question("RETRY-A"), question("RETRY-B")]);
    await w.run(2);
    // One of the two simultaneous sends meets a transient failure and is scheduled for a retry; the other goes.
    w.inject({ op: "x.posts.create", kind: "transient" });
    for (let i = 0; i < 6 && w.calls.filter((c) => c.op === "x.posts.create").length < 2; i++) await w.run(1);
    expect(w.calls.filter((c) => c.op === "x.posts.create").map((c) => c.answer).sort()).toEqual(["submitted", "transient"]);
    // Before the retry falls due, the account's ceiling is lowered to one.
    await w.choice("posting.max_per_day", "account:x-legiit", 1);
    await w.run(6);
    expect(w.writes.filter((x) => x.accountId === "x-legiit")).toHaveLength(1);
    const retried = (await w.q(`select state, state_reason from ov.actions a where account_id = 'x-legiit' and kind = 'original' and not exists (select 1 from ov.receipts r where r.action_id = a.id and r.kind = 'submitted')`))[0];
    expect(retried.state).toBe("deferred");
    expect(retried.state_reason).toMatch(/posting\.max_per_day/);
    await w.run(24);
    expect(w.writes.filter((x) => x.accountId === "x-legiit")).toHaveLength(2);
    expectWithinCeiling(w, "x-legiit", 1);
  });
});
