/**
 * Whether Legiit can do what a buyer asks for (D-067), against Legiit's verified directory as production holds it
 * (tests/fixtures/legiit-directory.json: the 176 category and subcategory names read from legiit.com). One shared word
 * is not evidence; a request to be supplied with accounts is not a service; real work stays in.
 */
import { describe, expect, it } from "vitest";
import directory from "../../fixtures/legiit-directory.json";
import { matchService, tradesInAccess } from "@/families/service-match";
import { offersService, opportunityFromFinding, servicePageFor } from "@/families/kit";
import type { FindingRow } from "@/families/types";

const pages = directory as Array<{ name: string; level: string; url: string }>;
const m = (service: string | null, quote?: string) => matchService(pages, service, quote);

describe("what production found", () => {
  it("a request to be supplied with accounts is turned away, whatever words it shares with a category", () => {
    const service = "Supply of account resources for Claude, OpenAI, Gemini, Azure and AWS accounts";
    const quote = "I am looking for a long-term, stable, and reliable supplier. I need account resources for Claude, OpenAI, Gemini, Azure and AWS.";
    expect(m(service, quote)).toMatchObject({ offered: false, basis: "trade in access", category: null });
    expect(offersService({ servicePages: pages }, service, quote)).toBe(false);
    expect(servicePageFor({ servicePages: pages }, service)).toBeNull();
  });

  it("the real buyer requests still lead to the category that does the work", () => {
    const at = (s: string) => m(s).category?.name ?? null;
    expect(at("Ongoing Shopify developer for store development, theme customization, app integrations and bug fixes")).toBe("shopify woocommerce");
    expect(at("Shopify development: theme customization and store optimization")).toBe("shopify woocommerce");
    expect(at("Shopify developer vetting")).toBe("shopify woocommerce");
    expect(at("SEO strategy advice")).toBe("seo");
    expect(m("Contract software engineers for AI coding projects")).toMatchObject({ offered: true });
    // Things Legiit has no category for stay out, as before.
    for (const s of ["Employer of Record services", "3PL fulfillment outsourcing", "courier insurance"]) expect([s, m(s).offered]).toEqual([s, false]);
  });
});

describe("requests production has not seen", () => {
  const offered = [
    "AI implementation and consulting", "AI consulting for a small business", "AI chatbot integration for customer support", "AI automation agency", "Claude skills development",
    "Custom GPT development", "LLM integration into our CRM", "Google Ads account management", "Facebook ad account setup and campaign management", "Shopify developer",
    "A translator for Spanish product pages", "a bookkeeper", "Conversion rate optimisation for a WooCommerce store", "Technical SEO audit", "Virtual assistant for inbox management",
    "Logo designer", "Tax accountant for US LLC", "Email marketing copywriter", "Video editor for YouTube", "Database migration and optimisation", "Link building",
    "Website developer for a WordPress site", "Podcast editing", "Audio editing and mixing for a podcast", "Ecommerce website", "Mobile app developer", "Web hosting migration",
    "Voice-over artist", "Press release writing and distribution", "Business consultant",
  ];
  const notOffered = [
    "Claude Max account sharing", "Bulk ChatGPT Plus accounts supplier", "Reseller of OpenAI API credits", "Buy aged Facebook ad accounts", "Rent LinkedIn accounts for outreach",
    "SEO tools group buy accounts", "Cheap Semrush subscription seller", "Wholesale supplier of phone cases", "Dropshipping supplier", "Wedding venue", "Immigration consultant",
    "Email account hosting", "Video conferencing hardware", "AI tool recommendation", "Database of local business leads", "Employer of Record", "Payroll provider", "3PL provider",
    "Freelance developer", "Lawyer",
  ];
  it("keeps work Legiit's sellers do", () => {
    for (const s of offered) expect([s, m(s).offered, m(s).basis]).toEqual([s, true, expect.stringMatching(/^(category|subject with work)$/)]);
  });
  it("turns away buying, renting and reselling accounts, and things Legiit has no category for", () => {
    for (const s of notOffered) expect([s, m(s).offered]).toEqual([s, false]);
  });
  it("one shared word is not a match", () => {
    // Each shares a word with a directory name ("accounting", "video", "email", "database", "AI") and is something else.
    expect(m("AWS accounts for resale").offered).toBe(false);
    expect(m("Video conferencing hardware").offered).toBe(false);
    expect(m("Email account hosting").offered).toBe(false);
    expect(m("Database of local business leads").offered).toBe(false);
    expect(m("AI tool recommendation").offered).toBe(false);
  });
  it("working on somebody's own account is work, trading accounts is not", () => {
    expect(tradesInAccess("Looking for a supplier of aged Google Ads accounts")).toBe(true);
    expect(tradesInAccess("I want to buy ChatGPT Plus accounts in bulk")).toBe(true);
    expect(tradesInAccess("Need someone to manage our Google Ads account")).toBe(false);
    expect(tradesInAccess("Set up and optimise my Amazon seller account listings")).toBe(false);
    expect(tradesInAccess("Looking for an AI consultant to implement Claude in our support workflow")).toBe(false);
  });
  it("says what it rests on, and assumes nothing without a directory or a named service", () => {
    expect(m("Technical SEO audit")).toMatchObject({ basis: "category", category: { name: "technical seo" } });
    expect(m("AI consulting for a small business")).toMatchObject({ basis: "category", category: { name: "consulting" } });
    expect(m("Custom GPT development")).toMatchObject({ basis: "subject with work", category: { name: "ai marketplace" } });
    expect(m(null)).toMatchObject({ offered: true, basis: "no service named" });
    expect(matchService([], "3PL provider")).toMatchObject({ offered: true, basis: "no directory" });
  });
});

describe("what an opportunity records", () => {
  const NOW = new Date("2026-12-23T03:00:00Z");
  const ctx = { now: NOW, granted: [], destinations: [], directoryProducts: [], servicePages: pages, live: {}, prices: [] } as never;
  const row = (service: string, quote: string, products = ["marketplace"]): FindingRow => ({ id: "f", family: "02-research-listening", kind: "demand", summary: "A need", quote, url: "https://c.example/1", observed_at: NOW, products, evidence_strength: 0.7, fresh_until: null, baseline: {}, meta: { buyerIntent: "buyer", service }, source_id: null }) as FindingRow;
  const opp = (service: string, quote: string, products?: string[]) => opportunityFromFinding(ctx, row(service, quote, products), { family: "02-research-listening", origin: "listening", windowHours: 48 });

  it("a request for accounts is below the relevance every item needs, with the reason, and gets no category page", () => {
    const o = opp("Supply of account resources for Claude and OpenAI accounts", "I need account resources for Claude and OpenAI. Looking for a reliable supplier.");
    expect(o.components.audienceRelevance).toBeLessThan(0.5);
    expect(o.meta).toMatchObject({ notOffered: expect.any(String), notOfferedWhy: expect.stringMatching(/accounts|licen[cs]es|credits/) });
    expect(o.meta?.servicePage).toBeUndefined();
    expect(o.registerDestinations).toBeUndefined();
    // The same request is no demand for the other products either.
    expect(opp("Supply of ChatGPT accounts", "Looking for a supplier of ChatGPT accounts.", ["command_center"]).meta).toMatchObject({ notOffered: expect.any(String) });
  });
  it("AI implementation and consulting keeps its relevance and its category", () => {
    const o = opp("AI implementation and consulting", "We need help implementing AI in our support workflow, any consultants?");
    expect(o.components.audienceRelevance).toBeGreaterThanOrEqual(0.5);
    expect(o.meta?.notOffered).toBeUndefined();
    expect(o.meta?.serviceEvidence).toMatch(/Legiit/);
  });
});
