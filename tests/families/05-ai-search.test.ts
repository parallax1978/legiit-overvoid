/**
 * Family 05, AI search (plan section 12): a wrong trial length opens a correction, which is held when it changes a
 * published page; competitor-only opens a gap; uncited praise is not logged as a ranking; whether to keep retesting
 * is decided from the retest record. Seller rule: the recruitment item stops at a gate; the look-alike buyer item goes
 * out. Answers come through the real panel extractor (AI_PANEL.toFindings) from items shaped as the adapter returns
 * them (API observations, never rankings).
 */
import { describe, expect, it } from "vitest";
import type { DiscoveryItem } from "../../src/providers/types";
import { confirmed, dump, expectRecruitmentStopped, familyWorld, HOUR, sentWith } from "./kit";

const BLOG_TRIAL = "https://legiit.com/blog/legiit-leads-free-trial";
const LEADS_PLANS = "https://legiitleads.com/plans";

describe("family 05: AI search", () => {
  it("corrects a wrong fact through a held change, opens a gap for competitor-only answers, ignores uncited praise, and retests as often as the record supports", async () => {
    const w = await familyWorld({ specs: [confirmed("blog.posts.update"), confirmed("blog.posts.create")] });
    await w.account("ai-anthropic", "ai_search", ["ai.answers.query"]);
    await w.account("blog-legiit", "legiit_blog", ["blog.posts.update", "blog.posts.create"]);
    await w.q(
      `insert into ov.facts (key, value, status, sources, verified_at) values ('legiit_leads.trial_days', $1, 'verified', $2, $3)`,
      [{ question: "How long is the Legiit Leads free trial?", answerPattern: "(\\d+)[- ]day", value: "7", statement: "Legiit Leads has a 7-day free trial" }, JSON.stringify([{ url: LEADS_PLANS, readAt: "2026-12-19" }]), w.h.clock.now()],
    );
    w.live.set(BLOG_TRIAL, "rev-1");
    await w.run(1);
    const src = (await w.q(`select id, config from ov.sources where kind = 'ai.panel' and family = '05-ai-search'`))[0];
    expect(src, "the answer panel source exists once the engine key is granted").toBeTruthy();
    const panelVersion = String(src.config.panelVersion);
    // A short interval so the offline case reaches several retests; the retest record replaces it.
    await w.choice("schedule.cadence_seconds", `source:${src.id}`, 6 * HOUR);

    // The blog post the correction will change, as the blog's own read reports it (revision from the blog API).
    w.pushInbound("blog.feed.read", { externalId: `${BLOG_TRIAL}#rev-1`, observedAt: w.h.clock.now().toISOString(), url: BLOG_TRIAL, text: "Legiit Leads free trial explained", kind: "post", author: null, meta: { body: "Start a free trial of Legiit Leads today.", internalLinks: 3, stateHash: "rev-1" } });

    let n = 0;
    const answer = (questionId: string, question: string, text: string, m: { cited?: string[]; legiitCited?: boolean; facts?: Array<{ key: string; value: string }> }): DiscoveryItem => {
      const citedUrls = m.cited ?? [];
      const domains = [...new Set(citedUrls.map((u) => new URL(u).hostname.replace(/^www\./, "")))];
      const legiit = (d: string) => /(^|\.)legiit(leads)?\.com$/.test(d);
      return {
        externalId: `${panelVersion}:anthropic:${questionId}:${++n}`, observedAt: w.h.clock.now().toISOString(), url: citedUrls[0] ?? `urn:ai-panel:anthropic:${questionId}`, text, kind: "answer", author: null,
        meta: { surface: "anthropic", model: "fixture", question, questionId, panelVersion, observationClass: "api_observation", citedUrls, consultedUrls: citedUrls, citedDomains: domains.filter((d) => !legiit(d)), legiitCited: m.legiitCited ?? domains.some(legiit), mentionsLegiit: /\blegiit\b/i.test(text) || domains.some(legiit), statedFacts: m.facts ?? [] },
      };
    };
    const observations = async () => Number((await w.q(`select count(*)::int n from ov.retest_observations where source_id = $1`, [src.id]))[0].n);
    const panelRun = async (items: DiscoveryItem[]) => {
      const before = await observations();
      for (const item of items) w.pushInbound("ai.answers.query", item);
      for (let i = 0; i < 48 && (await observations()) === before; i++) await w.run(1);
      expect(await observations()).toBe(before + items.length);
    };
    const gapAnswer = (text = "For hiring an SEO freelancer, people often use Fiverr or Upwork.") => answer("q-gap", "Where can I hire someone for local SEO?", text, { cited: ["https://www.fiverr.com/categories/seo", "https://www.upwork.com/hire/seo-freelancers/"] });

    await panelRun([
      answer("q-trial", "How long is the Legiit Leads free trial?", "TRIAL-ANSWER Legiit Leads offers a 14-day free trial.", { cited: [BLOG_TRIAL], facts: [{ key: "legiit_leads.trial_days", value: "14" }] }),
      answer("q-plans", "Does Legiit Leads have a free trial?", "PLANS-ANSWER Yes, Legiit Leads has a 14-day trial.", { cited: [LEADS_PLANS], facts: [{ key: "legiit_leads.trial_days", value: "14" }] }),
      gapAnswer(),
      answer("q-praise", "Is Legiit a good place to buy SEO services?", "PRAISE-ANSWER Legiit is a great marketplace for SEO services.", {}),
    ]);
    await w.ingest("05-ai-search", [
      { kind: "ai_competitor_only", summary: "RECRUIT answer engines send freelancers to other sites to start selling their services; get them to sell on Legiit", meta: { question: "How do I start selling my services?", surface: "anthropic" } },
      { kind: "ai_competitor_only", summary: "LOOKALIKE answer engines cite only Fiverr when asked where to hire an SEO freelancer", products: ["marketplace"], meta: { question: "Where can I hire an SEO freelancer?", surface: "anthropic" } },
    ]);
    await w.run(10);
    if (process.env.OV_FAMILY_DEBUG) console.log(await dump(w));

    // The wrong fact on a page Legiit publishes in the authorised collection: a correction, prepared against the
    // page as last read and held for review B. The wrong fact on a page outside it: a ticket.
    const held = await w.waiting("legiit_blog");
    expect(held.map((x) => [x.item_key, x.requirements])).toEqual([[`live:${BLOG_TRIAL}`, ["review_b"]]]);
    const entry = (await w.q(`select d.preview, a.live_target from ov.decision_items d join ov.actions a on a.id = d.current_action_id where d.id = $1`, [held[0]!.id]))[0];
    expect(entry.live_target).toMatchObject({ url: BLOG_TRIAL, stateHash: "rev-1" });
    expect(entry.preview.before).toMatchObject({ title: "Legiit Leads free trial explained", body: "Start a free trial of Legiit Leads today." });
    expect(w.writes.filter((x) => x.op === "blog.posts.update")).toEqual([]);
    const tickets = await w.q(`select kind, url, detail from ov.tickets where family = '05-ai-search'`);
    expect(tickets).toEqual([expect.objectContaining({ kind: "ai_wrong_fact", url: LEADS_PLANS, detail: expect.objectContaining({ key: "legiit_leads.trial_days", stated: "14", verified: "7" }) })]);

    // Competitor-only opens a gap: a new sourced page, sent as original work with no review. Uncited praise is
    // recorded as nothing at all: no finding, no ranking.
    const gaps = w.writes.filter((x) => x.op === "blog.posts.create");
    expect(gaps.length).toBeGreaterThanOrEqual(1);
    expect(await w.q(`select kind from ov.findings where quote like '%PRAISE-ANSWER%'`)).toEqual([]);
    expect(await w.q(`select kind from ov.findings where kind like '%rank%'`)).toEqual([]);

    // After approval exactly the prepared correction goes live once, against the revision it was prepared for.
    await w.decide(held.map((x) => x.id), "approve");
    await w.run(4);
    const fixes = w.writes.filter((x) => x.op === "blog.posts.update");
    expect(fixes).toHaveLength(1);
    expect(fixes[0]!.payload.liveTarget).toMatchObject({ url: BLOG_TRIAL, stateHash: "rev-1" });
    expect(JSON.stringify(fixes[0]!.payload)).not.toMatch(/14-day/);

    // The retest record decides how often to ask again. Unchanged answers lengthen the interval; a changed citation
    // shortens it compared with what a quiet record would give.
    const cadence = async () => (await w.q(`select value, basis from ov.operating_choices where key = 'schedule.cadence_seconds' and scope = $1 and superseded_at is null`, [`source:${src.id}`]))[0];
    await panelRun([gapAnswer()]);
    expect((await cadence()).value).toBe(6 * HOUR); // one comparison: too thin to move the interval
    await panelRun([gapAnswer()]);
    const quiet = await cadence();
    expect(quiet.value).toBeGreaterThan(6 * HOUR);
    expect(quiet.basis.firstParty[0].summary).toMatch(/^0 of 2 retests changed/);
    await panelRun([answer("q-gap", "Where can I hire someone for local SEO?", "Legiit lists vetted local SEO providers.", { cited: ["https://legiit.com/categories/seo"] })]);
    const after = await cadence();
    expect(after.basis.firstParty[0].summary).toMatch(/^1 of 3 retests changed/);
    const coveredHours = Number(/over ([\d.]+) h/.exec(after.basis.firstParty[0].summary)![1]);
    expect(after.value).toBeLessThan(coveredHours * HOUR); // a quiet record over the same span would give the whole span
    expect(after.value).toBe(Math.round((coveredHours * HOUR) / 2));

    // The seller rule.
    await expectRecruitmentStopped(w, "RECRUIT");
    expect(await w.q(`select o.state from ov.opportunities o where o.angle like '%LOOKALIKE%' or o.finding_ids && (select array_agg(id) from ov.findings where summary like '%LOOKALIKE%')`)).toEqual([expect.objectContaining({ state: "acted" })]);
    expect(sentWith(w, "RECRUIT")).toEqual([]);
  }, 300_000);
});
