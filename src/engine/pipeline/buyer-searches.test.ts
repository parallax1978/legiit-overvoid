/** The searches the day's pages and articles come from (D-123): read, grouped, sized and put in order. */
import { describe, expect, it } from "vitest";
import { bestCase, clusters, onBlogAlready, pageFor, piecesFor, readSearch, sayAngle, serviceSaid } from "./buyer-searches";
import { priceStatement } from "./price-facts";
import { FIRST_CAMPAIGNS, LAPSED_EMAILS } from "./first-campaigns";
import { CAMPAIGN_FORMS } from "../../families/campaign-forms";
import { findRecruitmentWording } from "../../core/policy/seller-rule";

const ROWS = [
  { search: "seo services pricing", monthly: 15000 }, { search: "how much does seo cost", monthly: 6000 }, { search: "link building services", monthly: 18000 }, { search: "fiverr alternatives", monthly: 4000 },
  { search: "upwork vs fiverr", monthly: 3000 }, { search: "generative engine optimization", monthly: 26000 }, { search: "logo design cost", monthly: 900 }, { search: "saas ppc agency", monthly: 100 },
];

describe("what buyers search for", () => {
  it("leaves out people who want to earn, learn or see an example", () => {
    for (const s of ["how to become an seo expert", "sites like fiverr to make money", "digital marketing course cost", "digital marketing agency portfolio", "buy pbn backlinks"]) expect(readSearch(s, 5000), s).toBeNull();
    expect(readSearch("seo freelancer", 13000)).toMatchObject({ group: "hire", intent: "hire", name: "SEO services" });
    expect(readSearch("is upwork legit", 4300)).toMatchObject({ group: "switch", intent: "reviews", name: "Upwork" });
    expect(readSearch("ecommerce seo packages", 500)?.name).toBe("ecommerce SEO");
  });
  it("puts searches one page can answer together, the biggest first, and drops what could not reach a thousand people", () => {
    const list = clusters(ROWS);
    expect(list.map((k) => k.key)).toEqual(["ai.hire.getting-recommended-by-ai-search", "price.price.seo-services", "hire.hire.link-building", "switch.alternatives.fiverr", "switch.versus.fiverr-and-upwork", "price.price.logo-design"]);
    expect(list[1]).toMatchObject({ monthly: 21000, reach: bestCase(21000), searches: ["seo services pricing", "how much does seo cost"] });
    expect(bestCase(21000)).toBe(37800);
  });
  it("writes the campaign's own searches first and in full, then the rest by size", () => {
    const got = [...piecesFor("overvoid_site", clusters(ROWS), new Set(["price"]))].map((p) => `${p.campaign ? "campaign " : ""}${p.cluster.key} ${p.angle.key}`);
    expect(got.slice(0, 5)).toEqual(["campaign price.price.seo-services price", "campaign price.price.logo-design price", "campaign price.price.seo-services quotes", "campaign price.price.logo-design quotes", "ai.hire.getting-recommended-by-ai-search hire"]);
    expect(new Set(got).size).toBe(got.length);
  });
  it("sends readers to the closest healthy page", () => {
    const healthy = [{ url: "https://legiit.com/categories/seo", product: "marketplace" }, { url: "https://legiit.com/marketplace", product: "marketplace" }, { url: "https://legiit.com/command-center/start", product: "command_center" }];
    expect(pageFor({ path: "seo/backlinks", product: "marketplace" }, healthy)).toBe("https://legiit.com/categories/seo");
    expect(pageFor({ path: "", product: "marketplace" }, healthy)).toBe("https://legiit.com/marketplace");
    expect(pageFor({ path: "command-center", product: "command_center" }, healthy)).toBe("https://legiit.com/command-center/start");
    expect(pageFor({ path: "seo", product: "marketplace" }, [])).toBeNull();
  });
  it("does not write an article the blog already has", () => {
    const [seo] = clusters([{ search: "seo services pricing", monthly: 15000 }]);
    const angle = [...piecesFor("legiit_blog", [seo!])][0]!.angle;
    expect(onBlogAlready(["how-much-seo-should-cost"], seo!.name, angle)).toBe(true);
    expect(onBlogAlready(["how-to-brief-seo-work"], seo!.name, angle)).toBe(false);
  });
  it("says nothing that invites anybody to sell", () => {
    for (const line of ["overvoid_site", "legiit_blog", "x"] as const) for (const p of piecesFor(line, clusters(ROWS))) expect(findRecruitmentWording({ angle: sayAngle(p.angle, p.cluster.name) }), sayAngle(p.angle, p.cluster.name)).toEqual([]);
  });
});

describe("the first campaigns", () => {
  it("each answer the five questions, reach ten thousand buyers or more, and use forms Overvoid writes", () => {
    expect(FIRST_CAMPAIGNS).toHaveLength(3);
    for (const k of FIRST_CAMPAIGNS) {
      expect(Object.values(k.answers).filter((x) => x.length > 20)).toHaveLength(5);
      expect(k.reach).toBeGreaterThan(10_000);
      expect(new Set(k.pieces.map((p) => p.key)).size).toBe(k.pieces.length);
      for (const p of [...k.pieces, ...LAPSED_EMAILS]) {
        expect(CAMPAIGN_FORMS.some((f) => f.form === p.form && f.channel === p.channel), p.key).toBe(true);
        expect(findRecruitmentWording({ angle: p.angle }), p.angle).toEqual([]);
      }
    }
  });
});

describe("starting prices read on Legiit", () => {
  it("are said with the day, the number of listings and the middle price, and not at all from a few", () => {
    expect(serviceSaid("https://legiit.com/categories/graphics-design/logo-design")).toBe("logo design");
    expect(priceStatement("logo design", [10, 20, 75, 5, 15, 30, 25, 100, 250], new Date("2026-12-28T10:00:00Z"))).toBe("On 28 December 2026, the first 9 logo design listings shown on Legiit started at $5 to $250, and half of them started at $25 or less.");
    expect(priceStatement("logo design", [10, 20], new Date())).toBeNull();
  });
});
