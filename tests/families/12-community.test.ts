/**
 * Family 12, community (plan section 12): a forum answer is drafted from verified facts and held for review A; nothing
 * posts while it waits; after approval exactly that text posts once. Every answer carries its affiliation
 * disclosure. A category that bans promotion gets a disclosed, link-free draft; Reddit, whose reply rules are
 * unverified, gets nothing. A held reply is never reissued as a post or moved to another channel. A refund complaint
 * goes to support with no marketing reply. Seller rule: a question asking how to start selling on Legiit stops at the
 * intake gate; the look-alike buyer question ("where can I hire an SEO freelancer") is answered.
 */
import { describe, expect, it } from "vitest";
import { RESPONDERS } from "../../packages/emulators/src/model-double";
import { expectRecruitmentStopped, familyWorld } from "./kit";

const SEO = "https://legiit.com/categories/seo";
const FORUM = "https://forum.legiit.com/t";
const ORDERS = "Over one million orders on Legiit since 2018.";
const DISCLOSURE = "Disclosure: I'm part of the Legiit team.";

describe("family 12: community", () => {
  it("holds disclosed forum answers for review, posts each once as approved, keeps no-promotion answers link-free, and routes refunds to support", async () => {
    const w = await familyWorld();
    await w.account("forum-legiit", "forum", ["discourse.posts.reply", "discourse.topics.create"]);
    await w.account("reddit-legiit", "reddit", ["reddit.comments.reply"]);
    await w.account("x-legiit", "x", ["x.posts.create"]);
    await w.choice("posting.max_per_day", "account:x-legiit", 8);
    await w.choice("posting.max_per_day", "account:forum-legiit", 8);
    await w.destination({ url: SEO, product: "marketplace" });
    await w.fact("orders.total", ORDERS);
    // The first health probe applies each platform's verified rules: Reddit's reply terms are unverified, so replies
    // there wait for a person to confirm them and nothing is planned on Reddit.
    await w.run(1);
    expect((await w.q(`select status from ov.capability_status where operation = 'reddit.comments.reply'`))[0].status).toBe("needs_review");

    const r = await w.ingest("12-community", [
      { kind: "question", summary: "LOOKALIKE-TWELVE Where can I hire an SEO freelancer to audit my agency's client sites?", url: `${FORUM}/hire-seo-audit/101`, products: ["marketplace"], meta: { topicId: "101", replies: 0, buyerIntent: "buyer" } },
      { kind: "question", summary: "NOPROMO-TWELVE How long should a technical SEO audit take for a 500-page site?", url: `${FORUM}/audit-length/102`, products: ["marketplace"], meta: { topicId: "102", replies: 0, noPromotion: true } },
      { kind: "refund", summary: "REFUND-TWELVE I want a refund, the seller never delivered my order", url: `${FORUM}/refund/103`, products: ["marketplace"], meta: { topicId: "103" } },
      { kind: "question", summary: "RECRUIT-TWELVE How do I start selling my SEO services and find freelance work on Legiit?", url: `${FORUM}/start-selling/104`, products: ["marketplace"], meta: { topicId: "104", replies: 0 } },
    ]);
    expect(r.retired).toBe(1);
    await expectRecruitmentStopped(w, "RECRUIT-TWELVE");

    // Both answers are drafted and held for review A; nothing is sent while they wait.
    let waiting = await w.waiting("forum");
    for (let i = 0; i < 12 && waiting.length < 2; i++) {
      await w.run(1);
      waiting = await w.waiting("forum");
    }
    expect(waiting.map((x) => x.requirements)).toEqual([["review_a"], ["review_a"]]);
    const held = await w.q(`select a.id, a.payload, a.state, wo.angle from ov.actions a join ov.work_orders wo on wo.id = a.work_order_id where a.id = any($1) order by wo.angle`, [waiting.map((x) => x.action_id)]);
    const lookalike = held.find((x) => x.angle.includes("LOOKALIKE-TWELVE"))!;
    const noPromo = held.find((x) => x.angle.includes("NOPROMO-TWELVE"))!;
    for (const a of [lookalike, noPromo]) {
      expect(a.state).toBe("pending_review");
      // Drafted from verified facts, with the affiliation disclosure written in code.
      expect(a.payload.request.text).toContain(ORDERS);
      expect(a.payload.request.text).toContain(DISCLOSURE);
    }
    expect(lookalike.payload.request.threadId).toBe("101");
    expect(noPromo.payload.request.threadId).toBe("102");
    // The answer where promotion is allowed links the buyer category with tracking; the one that bans it is link-free.
    expect(lookalike.payload.request.text).toContain(`${SEO}?utm_source=overvoid`);
    expect(noPromo.payload.request.text).not.toMatch(/https?:\/\/|www\./);

    await w.run(6);
    expect(w.writes.filter((x) => x.op === "discourse.posts.reply")).toEqual([]);
    // Reddit gets nothing; and a held reply is never reissued as a post, a new topic or a message on another channel.
    expect(await w.q(`select id from ov.work_orders where channel = 'reddit'`)).toEqual([]);
    expect(w.writes.filter((x) => x.channel === "reddit" || x.op === "discourse.topics.create")).toEqual([]);
    // Nothing else in this world uses the orders fact, so any write carrying it would be a held reply reissued.
    expect(w.writes.filter((x) => JSON.stringify(x.payload).includes(ORDERS))).toEqual([]);

    // The refund complaint goes to support: a routing ticket, no opportunity, no draft, nothing sent.
    const tickets = await w.q(`select kind, url, detail from ov.tickets where family = '12-community' order by kind`);
    expect(tickets).toEqual([expect.objectContaining({ kind: "support_routing", url: `${FORUM}/refund/103`, detail: expect.objectContaining({ note: "routed to staff; no marketing reply" }) })]);
    expect(await w.q(`select id from ov.opportunities where angle like '%REFUND-TWELVE%'`)).toEqual([]);
    expect(w.writes.filter((x) => JSON.stringify(x.payload).includes("103"))).toEqual([]);

    // After approval exactly the approved text posts once, in its own topic.
    await w.decide(waiting.map((x) => x.id), "approve");
    for (let i = 0; i < 6 && w.writes.filter((x) => x.op === "discourse.posts.reply").length < 2; i++) await w.run(1);
    await w.run(3);
    const posted = w.writes.filter((x) => x.op === "discourse.posts.reply");
    expect(posted).toHaveLength(2);
    for (const a of [lookalike, noPromo]) {
      const sent = posted.filter((x) => (x.payload as { threadId: string }).threadId === a.payload.request.threadId);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.payload).toEqual(a.payload.request);
    }
    expect(await w.waiting("forum")).toEqual([]);
    expect((await w.q(`select state from ov.actions where id = any($1)`, [[lookalike.id, noPromo.id]])).map((x) => x.state)).toEqual(["verified", "verified"]);
    expect(w.writes.filter((x) => JSON.stringify(x.payload).includes(ORDERS)).map((x) => x.op)).toEqual(["discourse.posts.reply", "discourse.posts.reply"]);
    // Still nothing on Reddit or as a post anywhere else.
    expect(w.writes.filter((x) => x.channel === "reddit" || x.op === "discourse.topics.create")).toEqual([]);
  });

  it("repairs a forum answer from its review, and names the disclosure written in code to the reviewer", async () => {
    // The responder's first draft states a turnaround no fact supports; the reviewer fails it, and the reply goes back
    // to the responder with the review's defects, as original work does. The reviewer also fails an affiliation line
    // unless it is named as written in code, so the case shows the disclosure reaches the reviewer as a required line.
    const seen: Array<{ text: string; requiredLines: string[] }> = [];
    const w = await familyWorld({
      model: {
        overrides: {
          responder: (i: any) => {
            const r = RESPONDERS.responder!(i) as { text: string };
            const asked = (i.repair ?? []).some((d: { code: string }) => d.code === "unverified_claim");
            return asked ? r : { ...r, text: `${r.text} OVERCLAIM-TWELVE Every audit here is finished in two days.` };
          },
          reviewer: (i: any) => {
            const lines = (i.asset.requiredLines ?? []) as string[];
            if (i.conversation) seen.push({ text: i.asset.text, requiredLines: lines });
            const base = RESPONDERS.reviewer!(i) as { defects: Array<{ code: string; detail: string }> };
            const defects = [...base.defects];
            if (i.asset.text.includes("OVERCLAIM-TWELVE")) defects.push({ code: "unverified_claim", detail: "a turnaround no fact states" });
            if (i.asset.text.includes(DISCLOSURE) && !lines.includes(DISCLOSURE)) defects.push({ code: "unverified_sender_identity", detail: "the affiliation is not a verified fact" });
            return { pass: defects.length === 0, score: defects.length ? 0.3 : 0.86, defects };
          },
        },
      },
    });
    await w.account("forum-legiit", "forum", ["discourse.posts.reply"]);
    await w.choice("posting.max_per_day", "account:forum-legiit", 8);
    await w.destination({ url: SEO, product: "marketplace" });
    await w.fact("orders.total", ORDERS);
    await w.run(1);
    await w.ingest("12-community", [
      { kind: "question", summary: "REPAIR-TWELVE Where can I hire an SEO freelancer for a site audit?", url: `${FORUM}/repair-audit/201`, products: ["marketplace"], meta: { topicId: "201", replies: 0, buyerIntent: "buyer" } },
    ]);
    let waiting = await w.waiting("forum");
    for (let i = 0; i < 12 && !waiting.length; i++) {
      await w.run(1);
      waiting = await w.waiting("forum");
    }
    // Repaired, then held for review A like every answer; nothing is posted while it waits.
    expect(waiting.map((x) => x.requirements)).toEqual([["review_a"]]);
    const held = (await w.q(`select a.payload, v.quality, v.quality_passed from ov.actions a join ov.asset_versions v on v.id = a.asset_version_id where a.id = $1`, [waiting[0]!.action_id]))[0]!;
    expect(held.quality_passed).toBe(true);
    expect(held.payload.request.text).not.toContain("OVERCLAIM-TWELVE");
    expect(held.payload.request.text).toContain(ORDERS);
    expect(held.payload.request.text).toContain(DISCLOSURE);
    expect(held.quality.repaired).toEqual(expect.arrayContaining([expect.objectContaining({ code: "unverified_claim", detail: "review: a turnaround no fact states" })]));
    expect(held.quality.repaired.some((d: { code: string }) => d.code === "unverified_sender_identity")).toBe(false);
    // The reviewer saw the first draft and then the repaired one, each time with the disclosure as a required line.
    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(seen[0]!.text).toContain("OVERCLAIM-TWELVE");
    expect(seen.at(-1)!.text).not.toContain("OVERCLAIM-TWELVE");
    expect(seen.every((x) => x.requiredLines.includes(DISCLOSURE))).toBe(true);
    expect(w.writes.filter((x) => x.op === "discourse.posts.reply")).toEqual([]);
  }, 600_000);
});
