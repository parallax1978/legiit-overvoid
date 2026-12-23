/** A buyer question found on an open community page: its product and how much it says about what buyers want now. */
import { describe, expect, it } from "vitest";
import { WEB_DEMAND } from "@/families/sources";
import { productOfNeed, searchesFor } from "@/families/search-plan";
import { offersService, servicePageFor } from "@/families/kit";
import { factStatement } from "@/families/claims";
import { FAMILIES } from "@/families/all";
import { ctaForDestination } from "@/engine/pipeline/produce";
import type { FindingDraft } from "@/families/types";

const NOW = new Date("2026-12-22T12:00:00Z");
const CC = "how do I know what my website needs fixed first, small business owner";
const read = (found: Record<string, unknown>, products: string[] = []) =>
  WEB_DEMAND.refine!(
    { kind: "question", summary: "What to fix first on a store", quote: "What should I fix first?", url: "https://model.example/", observedAt: NOW, products, evidenceStrength: 0.8, freshUntil: null, meta: { buyerIntent: "buyer" } } as unknown as FindingDraft,
    { externalId: "x", observedAt: NOW.toISOString(), url: "https://community.example/t/1", text: "", author: null, kind: "page", metrics: {}, meta: { found } } as never,
    { id: "02-research-listening:web.demand", config: {} } as never,
  )!;

describe("a need found by web search", () => {
  it("belongs to the product whose work was searched for when the page names none, and says so", () => {
    expect(read({ context: CC }).products).toEqual(["command_center"]);
    expect(read({ context: CC }).meta).toMatchObject({ productFrom: "the need it was searched under" });
    expect(read({ context: "looking to hire someone for logo design, who do you recommend" }).products).toEqual(["marketplace"]);
    // What the page itself names stands, and a query staff wrote assumes nothing.
    expect(read({ context: CC }, ["marketplace"]).products).toEqual(["marketplace"]);
    expect(read({ context: "shopify speed help" }).products).toEqual([]);
  });
  it("weighs less the older the page's own date is, down to an undated one; the search engine's date changes nothing", () => {
    // The page's own date for the words (pageDates.published), with a search-engine date that says "last week" each time.
    const w = (published: string | null) =>
      WEB_DEMAND.refine!(
        { kind: "question", summary: "What to fix first on a store", quote: "What should I fix first?", url: "https://model.example/", observedAt: NOW, products: [], evidenceStrength: 0.8, freshUntil: null, meta: { buyerIntent: "buyer" } } as unknown as FindingDraft,
        { externalId: "x", observedAt: NOW.toISOString(), url: "https://community.example/t/1", text: "What should I fix first?", author: null, kind: "page", metrics: {}, meta: { found: { context: CC, publishedAt: "2026-12-18T00:00:00Z" }, pageDates: { published, modified: published, from: published ? "the page's meta tags" : null } } } as never,
        { id: "02-research-listening:web.demand", config: {} } as never,
      )!;
    expect(w("2026-12-20T00:00:00Z").evidenceStrength).toBeCloseTo(0.8, 2);
    expect(w("2026-12-20T00:00:00Z").meta).toMatchObject({ freshness: "current" });
    expect(w("2026-06-22T12:00:00Z").evidenceStrength).toBeCloseTo(0.7, 2);
    expect(w("2026-06-22T12:00:00Z").meta).toMatchObject({ freshness: "older", dates: { said: "2026-06-22T12:00:00.000Z", searchEngine: "2026-12-18T00:00:00.000Z" } });
    expect(w("2025-06-01T00:00:00Z").evidenceStrength).toBeCloseTo(0.6, 5);
    expect(w(null).evidenceStrength).toBeCloseTo(0.6, 5);
    expect(w(null).meta).toMatchObject({ freshness: "undated" });
    expect(w(null).freshUntil).toBeNull();
  });
  it("every planned demand query names its product", () => {
    const cats = [{ name: "seo", level: "category" }, { name: "logo design", level: "subcategory" }];
    for (const s of [...searchesFor("demand", cats), ...searchesFor("international", cats)]) expect([s.q, productOfNeed(s.q)]).toEqual([s.q, expect.any(String)]);
  });
});

describe("what Legiit has for a need", () => {
  const page = (name: string, level = "subcategory", slug = name.replace(/ /g, "-")) => ({ name, level, url: `https://legiit.com/categories/x/${slug}` });
  const servicePages = [page("ecommerce", "category"), page("shopify woocommerce"), page("translation services"), page("accounting and bookkeeping virtual assistant"), page("conversion optimization"), page("photography"), page("3d models product design")];
  it("a need the directory has nothing for is not demand for the marketplace", () => {
    for (const s of ["3PL fulfillment outsourcing", "3PL provider", "courier insurance"]) expect([s, offersService({ servicePages }, s)]).toEqual([s, false]);
    for (const s of ["Shopify developer hiring", "a translator", "a bookkeeper", "Paid ad targeting and conversion optimization advice", "", null]) expect([s, offersService({ servicePages }, s)]).toEqual([s, true]);
    // Without a directory nothing is known to be missing.
    expect(offersService({ servicePages: [] }, "3PL provider")).toBe(true);
  });
  it("either half of a joined directory name leads to its page, and nothing else does", () => {
    const at = (s: string) => servicePageFor({ servicePages }, s)?.split("/").at(-1) ?? null;
    expect(at("Shopify developer hiring")).toBe("shopify-woocommerce");
    expect(at("WooCommerce store fixes")).toBe("shopify-woocommerce");
    expect(at("Model photography or AI model imagery")).toBe("photography");
    expect(at("custom software")).toBeNull();
  });
  it("one thread opens one piece of work, led by what a buyer asks there, with everything found in it as evidence", () => {
    const row = (id: string, url: string, buyerIntent: string, service: string | null, evidence_strength = 0.6) => ({ id, kind: "question", summary: `Need ${id}`, quote: "?", url, products: ["marketplace"], evidence_strength, observed_at: NOW, fresh_until: null, baseline: null, meta: { buyerIntent, service } }) as never;
    const f02 = FAMILIES.find((m) => m.id === "02-research-listening")!;
    const ctx = { now: NOW, granted: [], destinations: [], directoryProducts: [], servicePages, live: {}, prices: [] } as never;
    const out = f02.fromFindings!(ctx, [row("a", "https://c.example/1", "unknown", "Shopify"), row("b", "https://c.example/1", "buyer", "Shopify"), row("c", "https://c.example/2", "buyer", "3PL provider")]);
    expect(out.map((o) => [o.angle, o.findingIds])).toEqual([["Need b", ["b", "a"]], ["Need c", ["c"]]]);
    expect(out[0]!.components!.audienceRelevance).toBe(0.8);
    expect(out[1]!.components!.audienceRelevance).toBeLessThan(0.5);
    expect(out[1]!.meta).toMatchObject({ notOffered: "3PL provider" });
  });
});

describe("what a writer is told about the link", () => {
  it("the call to action fits the page the link opens", () => {
    expect(ctaForDestination("view_category", "https://legiit.com/marketplace")).toBe("browse_services");
    expect(ctaForDestination("view_category", null)).toBe("browse_services");
    expect(ctaForDestination("view_category", "https://legiit.com/categories/seo")).toBe("view_category");
    expect(ctaForDestination("view_service", "https://legiit.com/categories/seo")).toBe("browse_services");
    expect(ctaForDestination("view_service", "https://legiit.com/someone/a-service/12")).toBe("view_service");
    expect(ctaForDestination("start_trial", "https://legiit.com/command-center/start")).toBe("start_trial");
  });
  it("a directory entry is stated in words, without an address nobody checked for this item", () => {
    expect(factStatement("category:ecommerce", { name: "ecommerce", level: "category", parent: null, url: "https://legiit.com/categories/ecommerce" })).toBe("Legiit has a category for ecommerce services.");
    expect(factStatement("category:ecommerce/market-research-1593185350", { name: "market research 1593185350", level: "subcategory", parent: "ecommerce", url: "https://legiit.com/x" })).toBe("Legiit lists services for market research (in its ecommerce category).");
  });
});
