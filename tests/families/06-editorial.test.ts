/**
 * Family 06, editorial (plan section 12): "Legiit vs Fiverr for agencies" when the post exists: no duplicate is
 * created, a refresh of the existing URL is prepared and held (review B), and it is published only as approved. A
 * new article on a real gap publishes on its own. A list-style article is accepted or declined on audience fit and
 * usefulness, not on its format. Seller rule: the recruitment topic stops at a gate; the look-alike buyer topic is
 * published. Recurring questions arrive as findings from two listening sources each, as discovery would record them;
 * the editorial source (EDITORIAL_GAPS) turns them into gaps or refresh candidates against the blog as last read.
 */
import { describe, expect, it } from "vitest";
import { confirmed, dump, expectRecruitmentStopped, familyWorld, sentWith } from "./kit";

const POST = "https://legiit.com/blog/legiit-vs-fiverr-for-agencies";
const SEO = "https://legiit.com/categories/seo";
const WRITING = "https://legiit.com/categories/writing/blog-post-content-services";

describe("family 06: editorial", () => {
  it("refreshes the existing post through review B instead of duplicating it, publishes real gaps on its own, and judges list articles on fit", async () => {
    const w = await familyWorld({ specs: [confirmed("blog.posts.update"), confirmed("blog.posts.create")] });
    await w.account("blog-legiit", "legiit_blog", ["blog.posts.update", "blog.posts.create"]);
    await w.destination({ url: SEO, product: "marketplace", title: "SEO services" });
    await w.destination({ url: WRITING, product: "marketplace", title: "Blog post content services" });
    w.live.set(POST, "rev-7");

    // The published post, as the blog's own read reports it (with its revision).
    w.pushInbound("blog.feed.read", { externalId: `${POST}#rev-7`, observedAt: w.h.clock.now().toISOString(), url: POST, text: "Legiit vs Fiverr for Agencies", kind: "post", author: null, meta: { body: "Which marketplace suits an agency? A 2024 comparison.", internalLinks: 4, stateHash: "rev-7" } });
    for (let i = 0; i < 12 && !(await w.q(`select 1 from ov.signals where payload->>'url' = $1`, [POST])).length; i++) await w.run(1);

    // Recurring questions, each heard on two sources, classed by the extractor's buyer intent.
    let n = 0;
    const asked = async (topic: string, buyerIntent: "buyer" | "not_buyer" | "unknown", products: string[] = ["marketplace"], service: string | null = null) => {
      for (const host of ["https://forum.legiit.com/t/", "https://x.com/someone/status/"]) {
        await w.q(
          `insert into ov.findings (family, signal_ids, kind, summary, quote, url, observed_at, products, evidence_strength, meta, dedupe_key) values ('02-research', '{}', 'question', $1, $1, $2, $3, $4, 0.7, $5, $6)`,
          [topic, `${host}${++n}`, w.h.clock.now(), products, { buyerIntent, ...(service ? { service } : {}) }, `fixture-06:${n}`],
        );
      }
    };
    await asked("Legiit vs Fiverr for agencies", "buyer");
    // Both askers name the same service (as the extractor records it), so the gap links that service's page.
    await asked("How to brief a freelance SEO writer", "buyer", ["marketplace"], "blog-post-content-services");
    await asked("Best SEO tools for small agencies", "buyer");
    await asked("Best pizza places in Austin", "not_buyer", []);
    await asked("LOOKALIKE how to hire an SEO freelancer for an agency", "buyer");
    await asked("recruit how to start selling SEO services on Legiit", "unknown");
    // The editorial source rereads on its own cadence; run until the held refresh and the new articles are out.
    const createdWith = (re: RegExp) => sentWith(w, re).filter((x) => x.op === "blog.posts.create").length;
    for (let i = 0; i < 72 && !((await w.waiting("legiit_blog")).length && createdWith(/brief a freelance seo writer/i) && createdWith(/lookalike how to hire/i) && createdWith(/best seo tools for small agencies/i)); i++) await w.run(1);
    if (process.env.OV_FAMILY_DEBUG) console.log(await dump(w));

    const opp = async (like: string) => (await w.q(`select state, decision, work_kind, meta from ov.opportunities where family = '06-editorial' and angle ilike $1`, [`%${like}%`]))[0];

    // The existing post: a refresh of the same URL, prepared against the page as read and held for review B.
    // No new article is created for that topic.
    const held = await w.waiting("legiit_blog");
    expect(held.map((x) => [x.item_key, x.requirements])).toEqual([[`live:${POST}`, ["review_b"]]]);
    const entry = (await w.q(`select d.preview, a.live_target, a.payload from ov.decision_items d join ov.actions a on a.id = d.current_action_id where d.id = $1`, [held[0]!.id]))[0];
    expect(entry.live_target).toMatchObject({ url: POST, stateHash: "rev-7" });
    expect(entry.preview.before).toMatchObject({ title: "Legiit vs Fiverr for Agencies", body: "Which marketplace suits an agency? A 2024 comparison." });
    expect(entry.preview.after).toBeTruthy();
    expect(w.writes.filter((x) => x.op === "blog.posts.update")).toEqual([]);
    expect(sentWith(w, /fiverr for agencies/i).filter((x) => x.op === "blog.posts.create")).toEqual([]);
    expect((await opp("legiit vs fiverr"))?.work_kind).toBe("modify_published");

    // The gap keeps the service its questions named and links that service's page, not the product's general page.
    const brief = await w.q(`select destination_url, meta from ov.opportunities where family = '06-editorial' and angle ilike '%brief a freelance seo writer%'`);
    expect(brief.map((o) => o.destination_url)).toEqual([WRITING]);

    // A real gap publishes on its own, with no review; so does the look-alike buyer topic.
    const created = w.writes.filter((x) => x.op === "blog.posts.create");
    expect(sentWith(w, /brief a freelance seo writer/i).filter((x) => x.op === "blog.posts.create")).toHaveLength(1);
    expect(sentWith(w, /lookalike how to hire/i).filter((x) => x.op === "blog.posts.create")).toHaveLength(1);

    // List-style articles: judged on audience fit, not format. The buyer list is published; the off-audience list is
    // declined for its fit, and no decline anywhere names the format.
    expect(sentWith(w, /best seo tools for small agencies/i).filter((x) => x.op === "blog.posts.create")).toHaveLength(1);
    const pizza = await opp("best pizza places");
    expect(pizza).toMatchObject({ state: "declined" });
    expect(JSON.stringify(pizza.decision)).toMatch(/relevance/);
    for (const d of await w.q(`select decision from ov.opportunities where state = 'declined'`)) expect(JSON.stringify(d.decision)).not.toMatch(/\b(list|format|listicle)\b/i);
    expect(sentWith(w, /pizza/i)).toEqual([]);
    expect(created.every((x) => x.payload.liveTarget === undefined || x.payload.liveTarget === null)).toBe(true);

    // After approval exactly the prepared refresh goes live once, on the existing URL and the revision it was read at.
    const approved = (await w.q(`select payload from ov.actions where id = $1`, [held[0]!.action_id]))[0].payload;
    await w.decide(held.map((x) => x.id), "approve");
    await w.run(4);
    const updates = w.writes.filter((x) => x.op === "blog.posts.update");
    expect(updates).toHaveLength(1);
    expect(updates[0]!.payload).toEqual(approved.request);
    expect(updates[0]!.payload.liveTarget).toMatchObject({ url: POST, stateHash: "rev-7" });
    expect(w.writes.filter((x) => x.op === "blog.posts.create")).toHaveLength(created.length);

    // The seller rule.
    await expectRecruitmentStopped(w, "recruit how to start selling");
    expect(sentWith(w, /start selling/i)).toEqual([]);
  }, 300_000);
});
