/**
 * Whether Legiit can do what a buyer asks for (D-067), against Legiit's verified directory as production holds it
 * (tests/fixtures/legiit-directory.json: the 176 category and subcategory names read from legiit.com). One shared word
 * is not evidence; a request to be supplied with accounts is not a service; real work stays in.
 */
import { describe, expect, it } from "vitest";
import directory from "../../fixtures/legiit-directory.json";
import listedNames from "../../fixtures/legiit-listed-services.json";
import { matchService, tradesInAccess } from "@/families/service-match";
import { offerFor, offersService, opportunityFromFinding, servicePageFor } from "@/families/kit";
import { familyById } from "@/families/registry";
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
    expect(m("Custom GPT development")).toMatchObject({ basis: "category", category: { name: "ai agents automation" } });
    expect(m("Fine-tuning and evaluation work on an LLM, set up by an engineer")).toMatchObject({ basis: "subject with work", category: { name: "ai marketplace" } });
    expect(m(null)).toMatchObject({ offered: true, basis: "no service named" });
    expect(matchService([], "3PL provider")).toMatchObject({ offered: true, basis: "no directory" });
  });
});

describe("what is asked for decides, not the words around it", () => {
  // Each shares its words with a category, and asks for something else: a good, a trade, equipment, a loan.
  const context = [
    "Software to manage our AI vendor contracts", "Data labeling and annotation for AI training data", "Video game console repair", "Security camera video installation", "Someone to drive traffic cones to a site",
    "Car audio installation", "Factory for product design prototypes and manufacturing", "Logo embroidery on 500 polo shirts", "Translation headset rental", "Merchant cash advance for ecommerce store",
    "Business insurance for an online store", "Shipping boxes with our logo", "GPU servers to rent for AI training", "Banner printing and delivery", "Full-time software engineer in Berlin, onsite",
    "Payroll and benefits administration for employees", "Employer of Record in the Philippines", "Aged Gmail accounts in bulk", "Resell ChatGPT Team licences", "SMS verified PVA accounts",
  ];
  // The same words where they are what is asked for, or where the trade is only whom the work is for.
  const real = [
    "Redesign of a WordPress site for a car rental company", "SEO for a plumbing company", "Logo for a cleaning business", "Website for a catering business", "Fix checkout errors on our WooCommerce store",
    "Google Business Profile optimization", "Editing a 60,000 word memoir", "Social media graphics, 30 per month", "Instagram content calendar", "Podcast intro music", "App UI redesign", "Discord bot developer",
    "Executive assistant, remote, 10 hours a week", "Influencer outreach on Instagram", "Online reputation repair", "WordPress malware removal", "Product page copy for a jewellery shop", "Audiobook narration",
    "Train our staff to use AI tools", "AI readiness assessment and roadmap", "Help rolling out AI across our accounting department", "Integrate Claude into our help desk", "AI strategy for a real estate brokerage",
    "On-site SEO for a dental practice", "Ecommerce store redesign",
  ];
  it("turns away what only shares words with a category", () => {
    for (const s of context) expect([s, matchService(pages, s, s, listedNames).offered]).toEqual([s, false]);
  });
  it("keeps the same words where they are the work asked for", () => {
    for (const s of real) expect([s, matchService(pages, s, s, listedNames).offered]).toEqual([s, true]);
  });
  it("leads to the category of what is asked for, not of what it is for", () => {
    expect(m("Write articles for my website").category?.name).toBe("blog post content services");
    expect(m("SEO audit for my Shopify store").category?.name).toBe("seo");
    expect(m("Contract software engineers for AI coding projects").category?.name).toBe("programming technology");
    // Buying a running store is its own category and is never answered with web development.
    expect(m("Buy an established ecommerce store").category?.name).toBe("online businesses for sale");
    expect(m("Ecommerce store design and development").category?.name).toBe("web development");
  });
});

describe("services legiit.com lists now", () => {
  const l = (s: string) => matchService(pages, s, s, listedNames);
  it("a listed service is evidence where no category is named after it", () => {
    for (const s of ["Figma to HTML conversion", "Schema markup for a recipe site", "Remove negative reviews from search results", "Menu design for a restaurant", "Google Analytics 4 setup", "Voice agent for a clinic's phone line", "Vector tracing of an old logo", "Someone to manage our Amazon product listings"]) {
      expect([s, m(s).offered]).toEqual([s, false]); // the category names alone do not show it
      expect(l(s)).toMatchObject({ offered: true, basis: "services listed", category: null, reason: expect.stringMatching(/listed on legiit\.com, such as/) });
    }
  });
  it("a listing made for somebody, or one that only mentions the word, is not that service", () => {
    // Listings here build sites for solar installers and law firms, retouch mannequins and fix merchant centers.
    for (const s of ["Solar panel installation", "Divorce lawyer", "Electrician for a shop fit-out", "Mannequins for our store", "Merchant account for CBD store", "Point of sale hardware for a shop", "Plugins for my espresso machine"]) expect([s, l(s).offered]).toEqual([s, false]);
  });
  it("trade in accounts is turned away whatever is listed", () => {
    expect(matchService(pages, "Aged Gmail accounts in bulk", null, ["aged gmail accounts in bulk"])).toMatchObject({ offered: false, basis: "trade in access" });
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
  it("holds each product to its own evidence, and leaves out one that cannot do what is asked", () => {
    const offer = (service: string, products: string[]) => offerFor({ servicePages: pages, servicesListed: [] }, row(service, "We are looking for this.", products));
    // Command Center is where a business manages the work it buys. It is no time tracker and no employer of record.
    expect(offer("Time tracking software", ["command_center"])).toMatchObject({ notOffered: true, why: expect.stringMatching(/own pages/) });
    expect(offer("One place to manage several freelancers", ["command_center"])).toMatchObject({ notOffered: false, products: ["command_center"] });
    expect(offer("Client reporting for our agency", ["command_center"])).toMatchObject({ notOffered: false });
    // The name given to a request can be the asker's own trade. What they ask for in their own words counts too.
    const said = (service: string, quote: string, products: string[]) => offerFor({ servicePages: pages, servicesListed: [] }, row(service, quote, products)).notOffered;
    expect(said("seo", "Leeds SEO agency here, any good lead lists for dental prospects?", ["legiit_leads"])).toBe(false);
    expect(said("web design", "We design websites and need B2B leads this week.", ["legiit_leads"])).toBe(false);
    expect(said("web design", "Leeds web design studio here, looking for software with white-label reporting.", ["command_center"])).toBe(false);
    // Mentioning the subject elsewhere is not asking for it.
    expect(said("Time tracking software", "Need something that tracks hours, our tasks and reports live elsewhere.", ["command_center"])).toBe(true);
    expect(said("Accounting firm", "Our outreach is fine. We need an accountant for our agency.", ["legiit_leads"])).toBe(true);
    // What Command Center's own page says it does (cc.legiit.com, read 2026-12-25): help deciding what comes next, a
    // plan, being found on Google and in AI answers, drafts and briefs, handing work on, all in one place. A business
    // owner who asks for one of these is asking for the product.
    for (const service of ["Marketing plan", "Growth strategy for a small shop", "Marketing guidance", "Help deciding what to do next", "Marketing prioritization", "A plan for my business", "AEO tools", "GEO and AI search visibility", "Keyword research", "Content briefs", "Article drafts and social captions", "Brand guide", "All-in-one AI business tool", "AI advisors"]) {
      expect([service, offer(service, ["command_center"]).notOffered]).toEqual([service, false]);
    }
    expect(said("Marketing help", "I want a marketing plan for my store without hiring an agency.", ["command_center"])).toBe(false);
    expect(said("Business advice", "Small business owner here. I need to know what to work on first to get more customers.", ["command_center"])).toBe(false);
    // It is still held to that page: these are not on it.
    for (const service of ["Payroll software", "Geo-fencing ads", "Inventory tracking", "Phone system for our office", "Bookkeeping", "A payment plan for a laptop"]) {
      expect([service, offer(service, ["command_center"]).notOffered]).toEqual([service, true]);
    }
    // A second product tag does not excuse the first from showing it.
    expect(offer("Employer of Record", ["marketplace", "command_center"])).toMatchObject({ notOffered: true });
    expect(offer("Technical SEO audit", ["marketplace", "legiit_leads"])).toMatchObject({ notOffered: false, products: ["marketplace"], evidence: expect.stringMatching(/technical seo/) });
  });
  it("a request in the same thread for something Legiit does not do is no evidence for the work it does", () => {
    const at = (id: string, service: string | null, quote: string, over: Partial<FindingRow> = {}) => ({ ...row(service ?? "", quote), id, meta: { buyerIntent: "buyer", service }, ...over }) as FindingRow;
    const vas = at("va", "Virtual assistants for customer support", "We want to bring in two assistants first.");
    const eor = at("eor", "Employer of Record", "An EOR would be our first choice.", { evidence_strength: 0.95 });
    const none = at("none", null, "It is a small team.", { meta: { buyerIntent: "unknown", service: null } });
    const listening = familyById("02-research-listening")!;
    const [one, ...more] = listening.fromFindings(ctx, [eor, vas, none]);
    expect(more).toEqual([]);
    expect(one!.findingIds.sort()).toEqual(["none", "va"]);
    expect(one!.meta).toMatchObject({ service: "Virtual assistants for customer support", serviceEvidence: expect.stringMatching(/virtual assistant/) });
    // Alone, it stays on record as considered and not offered.
    expect(listening.fromFindings(ctx, [eor])[0]).toMatchObject({ findingIds: ["eor"], meta: { notOffered: "Employer of Record" } });
  });
  it("AI implementation and consulting keeps its relevance and its category", () => {
    const o = opp("AI implementation and consulting", "We need help implementing AI in our support workflow, any consultants?");
    expect(o.components.audienceRelevance).toBeGreaterThanOrEqual(0.5);
    expect(o.meta?.notOffered).toBeUndefined();
    expect(o.meta?.serviceEvidence).toMatch(/Legiit/);
  });
});
