/**
 * Family 04, SEO (plan section 12): app shell, soft 404, malformed feed and relative og:url are ticketed, exactly
 * those. A refresh of a published page is prepared as an exact before-and-after and held (review B); nothing changes
 * while it waits; after approval exactly that version goes live; if the live page changed meanwhile, the approval is
 * void and the change is prepared again against the current page, returning to "Decisions waiting" once. No edit
 * outside the authorised collection. Seller rule: the recruitment item stops at a gate; the look-alike buyer item is
 * held like any other refresh and goes live once approved.
 */
import { describe, expect, it } from "vitest";
import { pageIssues } from "../../src/providers/legiit/adapter";
import { BLOG_INVENTORY, LEGIIT_RENDER } from "../../src/families/sources";
import type { RenderResult } from "../../src/legiit/render";
import type { DiscoveryItem } from "../../src/providers/types";
import { confirmed, dump, expectRecruitmentStopped, familyWorld, sentWith } from "./kit";

const BLOG_A = "https://legiit.com/blog/legiit-vs-fiverr-for-agencies";
const BLOG_B = "https://legiit.com/blog/how-to-hire-an-seo-freelancer";
const BLOG_C = "https://legiit.com/blog/local-seo-checklist";
const BLOG_R = "https://legiit.com/blog/getting-started-on-legiit";
const CATEGORY = "https://legiit.com/categories/seo";

const page = (url: string, p: Partial<RenderResult>): DiscoveryItem => {
  const r: RenderResult = { finalUrl: url, redirectChain: [], status: 200, html: "<html></html>", title: "Legiit", mainOffer: "SEO services", mainText: "SEO services", primaryCtas: [], navLinks: [], inventory: { count: 24, empty: false }, soft404: false, loginGated: false, appShellEmpty: false, ogUrl: url, canonical: url, ...p };
  const issues = pageIssues(r);
  return { externalId: `${url}#render`, observedAt: "2027-01-04T12:00:00Z", url, text: r.title, kind: "page", author: null, meta: { issues: issues.map((i) => i.issue), evidence: issues.map((i) => `${i.issue}: ${i.evidence}`).join("; ") } };
};

const decisionFor = (w: Awaited<ReturnType<typeof familyWorld>>, url: string) =>
  w.q(`select d.id, d.state, d.request_count, d.preview, d.current_action_id, a.live_target, a.state as action_state from ov.decision_items d join ov.actions a on a.id = d.current_action_id where d.item_key = $1 order by d.requested_at`, [`live:${url}`]);

describe("family 04: SEO", () => {
  it("tickets exactly the site defects, holds every refresh of a published post, re-prepares on a live change, and sends only what was approved", async () => {
    // As if Legiit had implemented the blog contract and its rules were confirmed: the shipped declaration keeps blog
    // writes out of live use until then (automation unverified).
    const w = await familyWorld({ specs: [confirmed("blog.posts.update"), confirmed("blog.posts.create")] });
    await w.account("blog-legiit", "legiit_blog", ["blog.posts.update", "blog.posts.create"]);
    for (const [url, rev] of [[BLOG_A, "live-v1"], [BLOG_B, "live-b1"], [BLOG_C, "live-c1"], [BLOG_R, "live-r1"]] as const) w.live.set(url, rev);
    const now = w.h.clock.now();

    // Site defects, read through the real issue detector and the real source extractors.
    const rendered = [
      page("https://legiit.com/categories/web-design", { appShellEmpty: true, title: "" }),
      page("https://legiit.com/services/old-gig", { soft404: true, finalUrl: "https://legiit.com/404", title: "Page not found" }),
      page("https://legiit.com/categories/content-writing", { ogUrl: "/categories/content-writing" }),
      page("https://legiit.com/categories/link-building", {}), // healthy: nothing to ticket
    ];
    const feed: DiscoveryItem = { externalId: "https://legiit.com/blog/feed#defects#abc", observedAt: now.toISOString(), url: "https://legiit.com/blog/feed", text: "Feed defects in https://legiit.com/blog/feed", kind: "feed_issue", author: null, meta: { feedUrl: "https://legiit.com/blog/feed", issues: ["item 12 has no <link>", "channel <lastBuildDate> is not a date"] } };
    const defects = [...LEGIIT_RENDER.toFindings!(rendered, { id: "04-seo:legiit.render", config: {} }, now), ...BLOG_INVENTORY.toFindings!([feed], { id: "04-seo:blog.inventory", config: {} }, now)];
    expect(defects.map((d) => d.kind).sort()).toEqual(["site_issue:app_shell_empty", "site_issue:malformed_feed", "site_issue:relative_og_url", "site_issue:soft_404"]);

    const r = await w.ingest("04-seo", [
      ...defects,
      { kind: "low_ctr", summary: "REFRESH-A high impressions, low click-through for agency comparison queries", url: BLOG_A, meta: { title: "Legiit vs Fiverr for agencies", body: "Original body A", stateHash: "live-v1" } },
      { kind: "low_ctr", summary: "OUTSIDE high impressions, low click-through on the SEO category page", url: CATEGORY, meta: { title: "SEO services" } },
      { kind: "dated_title", summary: "RECRUIT refresh to tell readers how to start selling their services on Legiit", url: BLOG_R, meta: { title: "Getting started on Legiit 2025", body: "Original body R", stateHash: "live-r1" } },
      { kind: "page_losing_clicks", summary: "LOOKALIKE the guide to hire an SEO freelancer is losing clicks", url: BLOG_B, meta: { title: "How to hire an SEO freelancer", body: "Original body B", stateHash: "live-b1" } },
    ]);
    expect(r.retired).toBe(1);

    // Exactly the four defects are ticketed, plus the refresh outside the blog collection (a ticket, never an edit).
    const tickets = await w.q(`select kind, url from ov.tickets where family = '04-seo' order by kind`);
    expect(tickets.map((t) => t.kind)).toEqual(["app_shell_empty", "malformed_feed", "relative_og_url", "seo_low_ctr", "soft_404"]);
    expect(tickets.find((t) => t.kind === "seo_low_ctr")!.url).toBe(CATEGORY);
    expect(await w.q(`select id from ov.opportunities where angle like '%OUTSIDE%'`)).toEqual([]);

    // Each refresh is prepared with the exact before and after, and held; nothing is written while it waits.
    await w.run(4);
    if (process.env.OV_FAMILY_DEBUG) console.log(await dump(w));
    const held = await w.waiting("legiit_blog");
    expect(held.map((x) => x.item_key).sort()).toEqual([`live:${BLOG_B}`, `live:${BLOG_A}`]);
    for (const x of held) expect(x.requirements).toEqual(["review_b"]);
    const [a1] = await decisionFor(w, BLOG_A);
    expect(a1.preview.before).toMatchObject({ title: "Legiit vs Fiverr for agencies", body: "Original body A" });
    expect(a1.preview.after).toBeTruthy();
    expect(a1.live_target).toMatchObject({ url: BLOG_A, stateHash: "live-v1" });
    await w.run(6);
    expect(w.writes).toEqual([]);

    // The live post changes while the refresh waits: the draft is voided and prepared again against the current page,
    // in the same entry (no second request), with the current page as its "before".
    w.live.set(BLOG_A, "live-v2");
    w.pushInbound("blog.feed.read", { externalId: `${BLOG_A}#live-v2`, observedAt: w.h.clock.now().toISOString(), url: BLOG_A, text: "Legiit vs Fiverr for agencies", kind: "post", author: null, meta: { stateHash: "live-v2", body: "Edited body A", internalLinks: 4 } });
    for (let i = 0; i < 48 && (await decisionFor(w, BLOG_A))[0].live_target.stateHash !== "live-v2"; i++) await w.run(1);
    const reprepared = await decisionFor(w, BLOG_A);
    expect(reprepared).toHaveLength(1);
    expect(reprepared[0]).toMatchObject({ state: "waiting", request_count: 1, action_state: "pending_review", live_target: { url: BLOG_A, stateHash: "live-v2" } });
    expect(reprepared[0].preview.before).toMatchObject({ body: "Edited body A" });
    expect(reprepared[0].current_action_id).not.toBe(a1.current_action_id);
    expect((await w.q(`select state, state_reason from ov.actions where id = $1`, [a1.current_action_id]))[0]).toMatchObject({ state: "voided", state_reason: expect.stringMatching(/live page changed/) });
    expect(w.writes).toEqual([]);

    // Approved: exactly the approved version goes live, once, carrying the revision it was prepared against.
    const approved = await w.q(`select a.id, a.payload from ov.actions a where a.id = any($1)`, [(await w.waiting("legiit_blog")).map((x) => x.action_id)]);
    await w.decide((await w.waiting("legiit_blog")).map((x) => x.id), "approve");
    await w.run(4);
    const updates = w.writes.filter((x) => x.op === "blog.posts.update");
    expect(updates).toHaveLength(2);
    const toA = updates.find((x) => x.payload.liveTarget.url === BLOG_A)!;
    expect(toA.payload.liveTarget.stateHash).toBe("live-v2");
    for (const u of updates) expect(u.payload).toEqual(approved.find((a) => a.payload.request.liveTarget.url === u.payload.liveTarget.url)?.payload.request);
    expect(sentWith(w, "LOOKALIKE").length + updates.filter((u) => u.payload.liveTarget.url === BLOG_B).length).toBeGreaterThan(0);

    // The race at send time: approved, then the live post moves on before the change is sent. The provider refuses
    // (nothing written); the approval is void and the change returns to "Decisions waiting" once, prepared again.
    await w.ingest("04-seo", [{ kind: "no_internal_links", summary: "RACE-C the local SEO checklist has no internal links", url: BLOG_C, meta: { title: "Local SEO checklist", body: "Original body C", stateHash: "live-c1" } }]);
    for (let i = 0; i < 12 && !(await w.waiting("legiit_blog")).length; i++) await w.run(1);
    const c1 = await w.waiting("legiit_blog");
    expect(c1.map((x) => x.item_key)).toEqual([`live:${BLOG_C}`]);
    await w.decide(c1.map((x) => x.id), "approve");
    w.live.set(BLOG_C, "live-c2");
    for (let i = 0; i < 12 && (await decisionFor(w, BLOG_C))[0]?.live_target.stateHash !== "live-c2"; i++) await w.run(1);
    expect(w.refused.map((x) => x.reason)).toEqual(["live live-c2, approved live-c1"]);
    const c2 = await w.waiting("legiit_blog");
    expect(c2).toHaveLength(1);
    const c2entry = await decisionFor(w, BLOG_C);
    expect(c2entry).toHaveLength(1);
    expect(c2entry[0]).toMatchObject({ state: "waiting", request_count: 2, action_state: "pending_review", live_target: { stateHash: "live-c2" } });
    expect(w.writes.filter((x) => x.payload.liveTarget?.url === BLOG_C)).toEqual([]);
    await w.decide(c2.map((x) => x.id), "approve");
    await w.run(4);
    const toC = w.writes.filter((x) => x.payload.liveTarget?.url === BLOG_C);
    expect(toC).toHaveLength(1);
    expect(toC[0]!.payload.liveTarget.stateHash).toBe("live-c2");

    // No edit outside the authorised collection.
    for (const u of w.writes.filter((x) => x.op === "blog.posts.update")) expect(u.payload.liveTarget.url).toMatch(/^https:\/\/legiit\.com\/blog\//);
    expect(w.writes.filter((x) => x.op !== "blog.posts.update")).toEqual([]);

    // The seller rule.
    await expectRecruitmentStopped(w, "RECRUIT");
    expect(w.writes.filter((x) => x.payload.liveTarget?.url === BLOG_R)).toEqual([]);
  }, 300_000);
});
