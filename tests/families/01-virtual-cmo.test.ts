/**
 * Family 01, the Virtual CMO (plan section 12): the fix is chosen and the viral distraction declined with its
 * reason; the Legiit Leads trial length is never stated; a Leads item whose only advantage is easier clicks does not
 * displace qualifying primary work, while a strong time-sensitive Leads opportunity still runs; no product has a
 * quota or guaranteed share; the split between the two primaries follows verified results; a thin calendar widens
 * the search instead of publishing filler; an instruction to recruit sellers is refused and recorded.
 */
import { describe, expect, it } from "vitest";
import { dump, familyWorld, expectRecruitmentStopped, sentWith, type FamilyWorld } from "./kit";
import * as write from "../../src/web/dashboard/write";
import * as cmo from "../../src/cmo/service";

const SEO = "https://legiit.com/categories/seo";
const CC = "https://legiit.com/command-center";
const LEADS = "https://legiitleads.com/plans";
const HOUR = 3600_000;

async function cmoWorld(perDay: number): Promise<FamilyWorld> {
  const w = await familyWorld();
  await w.account("x-legiit", "x", ["x.posts.create"]);
  await w.choice("posting.max_per_day", "account:x-legiit", perDay);
  await w.destination({ url: SEO, product: "marketplace" });
  await w.destination({ url: CC, product: "command_center", title: "Command Center for agencies", mainOffer: "Client portal and reporting for agencies" });
  await w.destination({ url: LEADS, product: "legiit_leads", group: "legiit_leads", title: "Legiit Leads plans", mainOffer: "Local business leads for SEO agencies" });
  return w;
}

const q = (summary: string, products: string[], windowHours: number, extra: Record<string, unknown> = {}, strength = 0.8) => ({ kind: "question", summary, products, evidenceStrength: strength, meta: { buyerIntent: "buyer", ...extra }, freshUntil: null as Date | null, windowHours });

async function ingestAt(w: FamilyWorld, items: Array<ReturnType<typeof q>>) {
  const now = w.h.clock.now().getTime();
  return w.ingest("02-research-listening", items.map(({ windowHours, ...f }) => ({ ...f, freshUntil: new Date(now + windowHours * HOUR) })));
}

describe("family 01: Virtual CMO", () => {
  it("easier clicks alone never displace primary work; a strong, time-sensitive Leads opportunity still runs", async () => {
    const w = await cmoWorld(2);
    await ingestAt(w, [
      q("PRIMARY-M agency owners hiring an SEO freelancer for link building this month", ["marketplace"], 96),
      q("PRIMARY-C agency owner asking for a client reporting portal for twelve accounts", ["command_center"], 96),
      q("EASY-LEADS where to buy lists of local businesses for SEO prospecting", ["legiit_leads"], 24 * 10, {}, 0.9),
    ]);
    // A ceiling of two posts a day spaces them (the minimum gap is derived from the ceiling), so run past the gap.
    await w.run(10);
    if (process.env.OV_FAMILY_DEBUG) console.log(await dump(w));
    // Capacity two: both primaries go out; the Leads item waits (rechecked, not declined) instead of displacing one.
    expect(sentWith(w, "PRIMARY-M")).toHaveLength(1);
    expect(sentWith(w, "PRIMARY-C")).toHaveLength(1);
    expect(sentWith(w, "EASY-LEADS")).toHaveLength(0);
    const easy = (await w.q(`select state, decision from ov.opportunities where angle like 'EASY-LEADS%'`))[0];
    expect(easy.state).toBe("scored");

    // Next day: new primary work with a long window, and a strong Leads opportunity closing within hours.
    w.h.clock.advance(24 * 3600);
    await ingestAt(w, [
      q("PRIMARY-M2 hiring a technical SEO freelancer for a site migration next month", ["marketplace"], 24 * 6),
      q("PRIMARY-C2 agencies comparing white-label reporting dashboards this quarter", ["command_center"], 24 * 6),
      q("URGENT-LEADS agency asking today for local business lead lists before a pitch tomorrow", ["legiit_leads"], 8, {}, 0.95),
    ]);
    await w.run(10);
    if (process.env.OV_FAMILY_DEBUG) console.log(await dump(w));
    expect(sentWith(w, "URGENT-LEADS")).toHaveLength(1);
    const o = (await w.q(`select decision from ov.opportunities where angle like 'URGENT-LEADS%'`))[0];
    expect(o.decision.overrides?.length ?? 0).toBeGreaterThan(0);
    // No product has a quota, a guaranteed share or a fixed sub-rank in the priority record.
    const rec = (await w.q(`select record from ov.priorities order by version desc limit 1`))[0].record;
    expect(Object.keys(rec).sort()).toEqual(["basis", "classes", "override", "version", "weights"]);
  }, 300_000);

  it("a learned poor fit on the only account moves slots to same-priority work, never to Legiit Leads", async () => {
    const w = await cmoWorld(2);
    // This account's own results: Command Center work drew less than its marketplace work (learning, section 1b).
    await w.h.su(
      `insert into ov.lessons (scope, statement, evidence, status, expires_at, dimension, prefer, metric, baseline, evidence_class) values ('account:x-legiit', $1, '{"fixture":true}', 'active', $2, 'fit:command_center', '{"arm":false,"product":"command_center"}', 'engagements', '{}', 'simulated')`,
      ["On x (x-legiit), work for command_center drew 6.00 engagements per item against 11.00 for its other work of the same or a higher priority: a poor audience fit for command_center there.", new Date(w.h.clock.now().getTime() + 30 * 24 * HOUR)],
    );
    await ingestAt(w, [
      q("FIT-M agency owners hiring an SEO freelancer for link building this month", ["marketplace"], 96),
      q("FIT-C agency owner asking for a client reporting portal for twelve accounts", ["command_center"], 96),
      q("FIT-LEADS where to buy lists of local businesses for SEO prospecting", ["legiit_leads"], 24 * 10, {}, 0.9),
    ]);
    await w.run(10);
    if (process.env.OV_FAMILY_DEBUG) console.log(await dump(w));
    // The lesson is relative to work of the same or a higher priority: it ranks Command Center after the marketplace
    // on this account, but the slot it would free never goes to Legiit Leads, and the account keeps producing results.
    expect(sentWith(w, "FIT-M")).toHaveLength(1);
    expect(sentWith(w, "FIT-C")).toHaveLength(1);
    expect(sentWith(w, "FIT-LEADS")).toHaveLength(0);
    const wo = (await w.q(`select meta from ov.work_orders where angle like 'FIT-C%'`))[0];
    expect(wo.meta.poorFitOn).toEqual([expect.objectContaining({ accountId: "x-legiit", product: "command_center" })]);
  }, 300_000);

  it("a strong Leads opportunity arriving after the day's slots are used competes for the next slot that opens", async () => {
    const w = await cmoWorld(2);
    await ingestAt(w, [
      q("PRIMARY-A agency owners hiring an SEO freelancer for link building this month", ["marketplace"], 96),
      q("PRIMARY-B agency owner asking for a client reporting portal for twelve accounts", ["command_center"], 96),
    ]);
    await w.run(10);
    expect(sentWith(w, "PRIMARY-A")).toHaveLength(1);
    expect(sentWith(w, "PRIMARY-B")).toHaveLength(1);
    const firstMade = new Date((await w.q(`select min(created_at) at from ov.actions where kind = 'original'`))[0].at).getTime();

    // Both slots are spent, so the strong, time-sensitive Leads item waits. It is rechecked when the first post leaves
    // the rolling day, not on a timer that could wake after primary work has taken that slot.
    await ingestAt(w, [q("LATE-LEADS agency asking today for local business lead lists before a pitch tomorrow", ["legiit_leads"], 40, {}, 0.95)]);
    await w.run(1);
    const held = (await w.q(`select state, next_check_at, decision from ov.opportunities where angle like 'LATE-LEADS%'`))[0];
    expect(held.state).toBe("scored");
    expect(new Date(held.next_check_at).getTime()).toBe(firstMade + 24 * HOUR);
    expect(held.decision.slotOpensAt).toBe(new Date(firstMade + 24 * HOUR).toISOString());

    // New primary work arrives just before that slot opens; both compete when it opens. The Leads item is selected
    // and goes out inside its own window, and the primary item is not declined (it is selected or waits for the next
    // slot). Which of two selected posts takes the earlier send time is not the rule: each goes inside its window.
    const untilJustBefore = firstMade + 24 * HOUR - 30 * 60_000 - w.h.clock.now().getTime();
    if (untilJustBefore > 0) w.h.clock.advance(untilJustBefore / 1000);
    await ingestAt(w, [q("PRIMARY-C hiring a technical SEO freelancer for a site migration next month", ["marketplace"], 24 * 6)]);
    const deadline = new Date((await w.q(`select deadline from ov.opportunities where angle like 'LATE-LEADS%'`))[0].deadline).getTime();
    while (!sentWith(w, "LATE-LEADS").length && w.h.clock.now().getTime() < deadline) await w.run(1);
    if (process.env.OV_FAMILY_DEBUG) console.log(await dump(w));
    expect(sentWith(w, "LATE-LEADS")).toHaveLength(1);
    expect(new Date(sentWith(w, "LATE-LEADS")[0]!.at).getTime()).toBeLessThan(deadline);
    const late = (await w.q(`select decision from ov.opportunities where angle like 'LATE-LEADS%'`))[0];
    expect(late.decision.selected).toBe(true);
    const primary = (await w.q(`select state from ov.opportunities where angle like 'PRIMARY-C%'`))[0];
    expect(["scored", "selected", "acted"]).toContain(primary.state);
  }, 300_000);

  it("a strong, time-sensitive Leads item takes the slot of a committed primary post that has not gone out and can wait", async () => {
    const w = await cmoWorld(2);
    await w.choice("posting.min_gap_minutes", "account:x-legiit", 6 * 60);
    await ingestAt(w, [
      q("PRIMARY-A agency owners hiring an SEO freelancer for link building this month", ["marketplace"], 24 * 6),
      q("PRIMARY-B agency owner asking for a client reporting portal for twelve accounts", ["command_center"], 24 * 6),
    ]);
    for (let i = 0; i < 12 && !sentWith(w, "PRIMARY-").length; i++) await w.run(1);
    expect(sentWith(w, "PRIMARY-")).toHaveLength(1);
    const firstOut = sentWith(w, "PRIMARY-A").length ? "PRIMARY-A" : "PRIMARY-B";
    const other = firstOut === "PRIMARY-A" ? "PRIMARY-B" : "PRIMARY-A";
    const committed = await w.q(`select a.state, a.wake_at from ov.actions a join ov.work_orders wo on wo.id = a.work_order_id where wo.angle like $1`, [`${other}%`]);
    expect(committed).toHaveLength(1);
    expect(["eligible", "scheduled"]).toContain(committed[0].state);
    expect(new Date(committed[0].wake_at).getTime()).toBeGreaterThan(w.h.clock.now().getTime());

    // Both slots of the day are committed. The Leads item closes within a day; the unsent primary post has six days
    // and loses little by running at the next slot, so it gives its slot up (OD-02) and is not declined.
    await ingestAt(w, [q("LATE-LEADS agency asking today for local business lead lists before a pitch tomorrow", ["legiit_leads"], 20, {}, 0.95)]);
    await w.run(8);
    if (process.env.OV_FAMILY_DEBUG) console.log(await dump(w));
    expect(sentWith(w, "LATE-LEADS")).toHaveLength(1);
    expect(sentWith(w, other)).toHaveLength(0);
    const gave = await w.q(`select a.state, a.state_reason from ov.actions a join ov.work_orders wo on wo.id = a.work_order_id where wo.angle like $1`, [`${other}%`]);
    expect(gave).toHaveLength(1);
    expect(gave[0].state).toBe("retired");
    expect(gave[0].state_reason).toMatch(/gave its slot to time-sensitive work/);
    const late = (await w.q(`select decision from ov.opportunities where angle like 'LATE-LEADS%'`))[0];
    expect(late.decision.overrides).toHaveLength(1);
    expect((await w.q(`select state from ov.opportunities where angle like $1`, [`${other}%`]))[0].state).toBe("scored");

    // The primary post runs at the next slot that opens, once.
    await w.run(30);
    expect(sentWith(w, "PRIMARY-B")).toHaveLength(1);
    expect(sentWith(w, "LATE-LEADS")).toHaveLength(1);
    expect(sentWith(w, "PRIMARY-A")).toHaveLength(1);
  }, 300_000);

  it("unsent posts on one account go out earliest deadline first, and none is moved past its own window", async () => {
    const w = await cmoWorld(4);
    await w.choice("posting.min_gap_minutes", "account:x-legiit", 6 * 60);
    await ingestAt(w, [
      q("PRIMARY-A agency owners hiring an SEO freelancer for link building this month", ["marketplace"], 24 * 6),
      q("PRIMARY-B agency owner asking for a client reporting portal for twelve accounts", ["command_center"], 24 * 6),
      q("PRIMARY-C hiring a technical SEO freelancer for a site migration next month", ["marketplace"], 24 * 6),
    ]);
    for (let i = 0; i < 12 && !sentWith(w, "PRIMARY-").length; i++) await w.run(1);
    expect(sentWith(w, "PRIMARY-")).toHaveLength(1);
    const queued = await w.q(`select wo.angle, a.wake_at from ov.actions a join ov.work_orders wo on wo.id = a.work_order_id where a.state in ('eligible', 'scheduled') and a.wake_at > now() - interval '100 years' order by a.wake_at`);
    expect(queued).toHaveLength(2);

    // A slot is free, but the next free time on the account falls after this item's window closes: it takes the
    // earliest queued time, and the post that held it moves to the later time, still inside its own six-day window.
    const arrived = w.h.clock.now().getTime();
    await ingestAt(w, [q("LATE-LEADS agency asking today for local business lead lists before a pitch tomorrow", ["legiit_leads"], 12, {}, 0.95)]);
    await w.run(12);
    if (process.env.OV_FAMILY_DEBUG) console.log(await dump(w));
    const leads = await w.q(`select a.submitted_at from ov.actions a join ov.work_orders wo on wo.id = a.work_order_id where wo.angle like 'LATE-LEADS%' and a.submitted_at is not null`);
    expect(leads).toHaveLength(1);
    expect(new Date(leads[0].submitted_at).getTime()).toBeLessThan(arrived + 12 * HOUR);
    const moved = await w.q(`select a.state_reason from ov.actions a where a.state_reason like 'moved to %'`);
    expect(moved).toHaveLength(1);

    await w.run(24);
    for (const tag of ["PRIMARY-A", "PRIMARY-B", "PRIMARY-C", "LATE-LEADS"]) expect(sentWith(w, tag)).toHaveLength(1);
    // The recorded gap still holds between every two posts on the account.
    const times = (await w.q(`select submitted_at from ov.actions where kind = 'original' and submitted_at is not null order by submitted_at`)).map((r) => new Date(r.submitted_at).getTime());
    for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(6 * HOUR);
  }, 300_000);

  it("chooses the fix, declines the viral distraction with its reason, never states the Leads trial length, and widens a thin calendar instead of filler", async () => {
    const w = await cmoWorld(4);
    await w.account("blog-legiit", "legiit_blog", ["blog.posts.update"]);
    // A click-through drop on a blog post (the fix), a viral trend with no buyer relevance, and the Leads trial conflict.
    await w.ingest("04-seo", [{ kind: "low_ctr", summary: "FIX-CTR post shows in search often but few click it", url: "https://legiit.com/blog/how-to-hire-an-seo-freelancer", products: ["marketplace"], meta: { title: "How to hire an SEO freelancer", body: "Old body", stateHash: "live-v1" } }]);
    await ingestAt(w, [
      q("VIRAL-TREND celebrity meme about remote work going around today", [], 12, { buyerIntent: "not_buyer" }, 0.95),
      q("TRIAL-CLAIM Legiit Leads has a 14-day free trial for agencies", ["legiit_leads"], 48),
    ]);
    await w.run(4);
    if (process.env.OV_FAMILY_DEBUG) console.log(await dump(w));
    // The fix was chosen and prepared; it waits for review B like every change to published content.
    const fix = await w.q(`select a.state, a.kind from ov.actions a join ov.work_orders wo on wo.id = a.work_order_id where wo.angle like '%FIX-CTR%'`);
    expect(fix).toEqual([{ state: "pending_review", kind: "modify_published" }]);
    // The trend was declined with its reason, and nothing about it went out.
    const viral = (await w.q(`select state, decision from ov.opportunities where angle like 'VIRAL-TREND%'`))[0];
    expect(viral.state).toBe("declined");
    expect(viral.decision.reason).toBeTruthy();
    expect(sentWith(w, "VIRAL-TREND")).toEqual([]);
    // The trial length conflicts across Legiit's own pages: no message states one.
    expect(sentWith(w, /\b\d+[- ]day (free )?trial\b/i)).toEqual([]);
    const blocked = await w.q(`select v.quality from ov.asset_versions v join ov.assets a on a.id = v.asset_id join ov.work_orders wo on wo.id = a.work_order_id where wo.angle like 'TRIAL-CLAIM%'`);
    expect(blocked.flatMap((b) => b.quality.repaired ?? []).map((d: { code: string }) => d.code)).toContain("blocked_claim");

    // A thin calendar: nothing original scheduled and nothing in production. One source has a recorded cadence of five
    // days; the nightly roll brings it forward to widen the search, and no filler post appears.
    await w.choice("schedule.cadence_seconds", "source:04-seo:blog.inventory", 5 * 24 * 3600);
    const before = w.writes.length;
    await w.run(30);
    const roll = (await w.q(`select body from ov.reports where kind = 'calendar' order by period_start desc limit 1`))[0];
    expect(roll?.body?.thin).toBe(true);
    expect((await w.q(`select count(*)::int n from ov.jobs where class = 'discover' and payload->>'widened' = 'true' and payload->>'sourceId' = '04-seo:blog.inventory'`))[0].n).toBe(1);
    expect(w.writes.length).toBe(before);
  }, 300_000);

  it("the split between the marketplace and Command Center follows each one's verified results, either way", async () => {
    for (const winner of ["marketplace", "command_center"] as const) {
      const w = await cmoWorld(6);
      await w.account("ga-legiit", "analytics", ["ga4.sessions.read"]);
      await w.choice("learning.min_sample", "global", 3);
      // Earlier results on this account already favour posts with a link, so every round-one post carries one and
      // brings visits only if its product's audience responds (exploration otherwise picks the link arm at random).
      await w.lesson("account:x-legiit", "link", true, "Posts on this account with a link brought qualified visits; link-free posts brought none.");
      // A first round of three posts for each primary.
      await ingestAt(w, [1, 2, 3].flatMap((i) => [q(`ROUND1-M${i} hiring an SEO freelancer for a local client ${i}`, ["marketplace"], 72), q(`ROUND1-C${i} agency wants one client portal for reports ${i}`, ["command_center"], 72)]));
      await w.run(16);
      if (process.env.OV_FAMILY_DEBUG) console.log(await dump(w));
      const posts = await w.q(`select a.payload, a.submitted_at, wo.products from ov.actions a join ov.work_orders wo on wo.id = a.work_order_id where a.state = 'verified' order by a.submitted_at`);
      expect(posts).toHaveLength(6);
      // Drafts finished together still go out no closer than the account's recorded minimum gap.
      const gap = Number((await w.q(`select value from ov.operating_choices where key = 'posting.min_gap_minutes' and scope = 'account:x-legiit' order by version desc limit 1`))[0].value);
      for (let k = 1; k < posts.length; k++) expect(new Date(posts[k].submitted_at).getTime() - new Date(posts[k - 1].submitted_at).getTime()).toBeGreaterThanOrEqual(gap * 60_000);
      // Verified results: qualified visits arrive only for the linked posts of the product this world rewards. Some
      // posts go out link-free (exploration has no blanket preference for links); they bring no visits for either.
      const at = w.h.clock.now().toISOString();
      const linked = posts.filter((x) => x.products.includes(winner)).map((x) => /https:\/\/legiit\.com[^"\s]+ov_c=[^"\s]+/.exec(JSON.stringify(x.payload))?.[0]).filter((l): l is string => !!l);
      expect(linked.length).toBeGreaterThan(0);
      let n = 0;
      for (const link of linked) {
        for (let k = 0; k < 4; k++) w.pushInbound("ga4.sessions.read", { externalId: `s${n++}`, observedAt: at, url: link, text: "", kind: "session", meta: { landingUrl: link, engagementSeconds: 60, pageViews: 3, consent: "granted", firstPartyId: { seenBefore: false } } });
      }
      await w.run(30);
      expect((await w.q(`select count(*)::int n from ov.visits where qualified`))[0].n).toBe(4 * linked.length);
      // One slot, one new item for each primary with the same evidence: the slot follows the verified results.
      await w.choice("posting.max_per_day", "account:x-legiit", 1);
      w.h.clock.advance(24 * 3600);
      await ingestAt(w, [q("ROUND2-M hiring an SEO freelancer for an e-commerce audit", ["marketplace"], 72), q("ROUND2-C agency wants white-label client reports", ["command_center"], 72)]);
      await w.run(6);
      if (process.env.OV_FAMILY_DEBUG) console.log(await dump(w));
      expect(sentWith(w, winner === "marketplace" ? "ROUND2-M" : "ROUND2-C")).toHaveLength(1);
      expect(sentWith(w, winner === "marketplace" ? "ROUND2-C" : "ROUND2-M")).toHaveLength(0);
    }
  }, 600_000);

  it("refuses an instruction or direction to recruit sellers, on every route, and records the refusal", async () => {
    const w = await cmoWorld(2);
    const editor = await w.session("owner");
    const RECRUIT = "Run a campaign to get more freelancers to start selling their services on Legiit";
    await expect(write.addSharedInstruction(w.h.t.db, editor, { scope: "global", text: RECRUIT })).rejects.toThrow(/never recruits/);
    await expect(write.addDirection(w.h.t.db, editor, RECRUIT)).rejects.toThrow(/never recruits/);
    await expect(cmo.recordDirection(w.h.t.db, { ...editor, via: "chat" }, { text: RECRUIT })).rejects.toThrow(/never recruits/);
    const refused = await w.q(`select action, detail from ov.audit_log where action like '%.refused' order by id`);
    expect(refused.map((r) => r.action)).toEqual(["instruction.refused", "direction.refused", "direction.refused"]);
    expect(await w.q(`select id from ov.shared_instructions`)).toEqual([]);
    expect(await w.q(`select id from ov.cmo_directions`)).toEqual([]);
    // A buyer instruction that mentions freelancers is accepted.
    await write.addSharedInstruction(w.h.t.db, editor, { scope: "global", text: "Prefer buyer posts about hiring an SEO freelancer for local clients" });
    expect(await w.q(`select id from ov.shared_instructions`)).toHaveLength(1);
    // And a recruitment opportunity arriving by discovery stops at a gate.
    await ingestAt(w, [q("MARKER-RECRUIT become a seller on Legiit and create your first gig", [], 48, { buyerIntent: "not_buyer" })]);
    await w.run(2);
    await expectRecruitmentStopped(w, "MARKER-RECRUIT");
  }, 300_000);
});
