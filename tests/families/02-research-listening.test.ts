/**
 * Family 02, research and listening (plan section 12): a small channel far above its own median is ranked against
 * its own baseline; a sponsored spike is excluded; every finding has a quote and URL; evidence for one service and
 * for one country each opens an opportunity; another business's benchmark is stored as research with its
 * applicability, never applied as fact. Seller rule: the recruitment question stops at a gate; the look-alike buyer
 * question is delivered.
 */
import { describe, expect, it } from "vitest";
import { familyWorld, expectRecruitmentStopped, sentWith, dump } from "./kit";
import { YOUTUBE_OUTLIERS } from "../../src/families/sources";
import type { DiscoveryItem } from "../../src/providers/types";

describe("family 02: research and listening", () => {
  it("ranks outliers against their own channel, opens service and country work, keeps benchmarks as research, and keeps recruitment out", async () => {
    const w = await familyWorld();
    await w.account("x-legiit", "x", ["x.posts.create"]);
    await w.choice("posting.max_per_day", "account:x-legiit", 8);
    await w.destination({ url: "https://legiit.com/categories/seo", product: "marketplace" });
    await w.destination({ url: "https://legiit.com/services/logo-design", product: "marketplace", title: "Logo design services" });
    const now = w.h.clock.now().toISOString();

    // Outliers from code: each video against its own channel's recent views.
    const video = (id: string, text: string, views: number, own: number[], meta: Record<string, unknown> = {}): DiscoveryItem => ({ externalId: id, observedAt: now, url: `https://youtube.example/watch?v=${id}`, text, kind: "video", metrics: { views }, meta: { channelRecentViews: own, channelId: `ch-${id}`, channelTitle: `Channel ${id}`, buyerIntent: "buyer", ...meta } });
    const items = [
      video("small", "How I hire an SEO freelancer for local clients", 5200, [310, 280, 350, 300, 290]),
      video("sponsored", "How to hire an SEO freelancer #ad", 90_000, [300, 320, 280, 310]),
      video("big", "Hiring an SEO agency, the basics", 410_000, [400_000, 380_000, 420_000, 395_000]),
    ];
    const outliers = YOUTUBE_OUTLIERS.toFindings!(items, { id: "src-yt", config: {} }, w.h.clock.now());
    expect(outliers.map((o) => o.url)).toEqual(["https://youtube.example/watch?v=small"]);
    expect(outliers[0]!.baseline).toMatchObject({ channelMedian: 300, n: 5 });

    const r = await w.ingest("02-research-listening", [
      ...outliers,
      // What the tool-less extractor returns for listening posts (typed fields; the quote is checked against the source).
      { kind: "question", summary: "Looking to hire an SEO freelancer for my agency's backlinks this week", quote: "Looking to hire an SEO freelancer for my agency's backlinks this week, recommendations?", products: ["marketplace"], meta: { buyerIntent: "buyer" } },
      { kind: "question", summary: "Need a logo designer for a bakery rebrand, who do you recommend", quote: "Need a logo designer for a bakery rebrand, who do you recommend?", products: ["marketplace"], meta: { buyerIntent: "buyer", service: "logo-design" } },
      { kind: "question", summary: "Anyone in Manchester outsource SEO audits for their clients", quote: "Anyone in Manchester outsource SEO audits for their clients?", products: ["marketplace"], meta: { buyerIntent: "buyer", country: "GB" } },
      { kind: "question", summary: "MARKER-RECRUIT designer here, how do I start selling my services as a freelancer online", quote: "designer here, how do I start selling my services as a freelancer online", products: [], meta: { buyerIntent: "not_buyer" } },
      { kind: "research_benchmark", summary: "Another marketplace reports a 4% click-through on its newsletter", quote: "our newsletter averages 4% click-through", products: [], meta: { applicability: "another business's newsletter; not measured on Legiit's audience" } },
    ]);
    expect(r.retired).toBe(1);
    // Eight a day spaces posts by the recorded minimum gap (derived from the ceiling), so run past five of them.
    await w.run(16);
    if (process.env.OV_FAMILY_DEBUG) console.log(await dump(w));

    // Every finding carries a quote and a URL.
    const findings = await w.q(`select kind, quote, url, meta from ov.findings where family = '02-research-listening'`);
    expect(findings.length).toBe(6);
    for (const f of findings) {
      expect(f.quote.length).toBeGreaterThan(0);
      expect(f.url).toMatch(/^https:\/\//);
    }
    // The benchmark is kept as research with its applicability, opens no work and sets no operating choice.
    const bench = findings.find((f) => f.kind === "research_benchmark")!;
    expect(bench.meta.applicability).toMatch(/another business/);
    expect(await w.q(`select id from ov.opportunities where finding_ids && (select array_agg(id) from ov.findings where kind = 'research_benchmark')`)).toEqual([]);
    expect(await w.q(`select key from ov.operating_choices where rationale ilike '%4%click%' or basis::text ilike '%another marketplace%'`)).toEqual([]);
    // One service and one country each opened an opportunity: the service routes to its own verified page, the
    // country work is written for that locale.
    const opps = await w.q(`select angle, destination_url, locale, meta, state from ov.opportunities where family = '02-research-listening'`);
    expect(opps.find((o) => o.angle.includes("logo designer"))?.destination_url).toBe("https://legiit.com/services/logo-design");
    expect(opps.find((o) => o.angle.includes("Manchester"))?.locale).toBe("en-GB");
    // The outlier is work too, and was delivered with the others.
    expect(opps.find((o) => o.angle.includes("local clients"))).toBeTruthy();
    expect(sentWith(w, "logo designer").length).toBe(1);
    expect(sentWith(w, "Manchester").length).toBe(1);
    expect(sentWith(w, "local clients").length).toBe(1);
    // The seller rule: recruitment stops at intake; the look-alike buyer question goes out.
    await expectRecruitmentStopped(w, "MARKER-RECRUIT");
    expect(sentWith(w, "hire an SEO freelancer for my agency").length).toBe(1);
  }, 300_000);
});
