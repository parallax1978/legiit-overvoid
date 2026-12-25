/**
 * Recognising Command Center for what it is: the place where a business owner gets a plan and is told what to do next.
 * Its demand is an owner who does not know what to work on, does everything alone, wants a plan without an agency or
 * has too many separate tools. Somebody looking for freelance work is never read as that demand (OD-09).
 */
import { describe, expect, it } from "vitest";
import { productsFrom } from "./kit";
import { productOfNeed, searchesFor } from "./search-plan";
import { demandFinding, needOf } from "./sources";
import { findRecruitmentWording } from "../core/policy/seller-rule";
import type { FindingDraft } from "./types";

const said = (quote: string, summary = "") => productsFrom({ products: [], quote, summary } as never);

describe("Command Center demand", () => {
  it("is recognised in the words an owner uses for the problem", () => {
    for (const q of [
      "I run the business alone and have no idea what marketing to do next.",
      "Small business owner here. What should I work on first to get more customers?",
      "I don't know where to start with marketing my shop.",
      "Honestly not sure what to focus on, my website traffic is flat.",
      "I’m doing all the marketing myself and it is too much.",
      "Wearing all the hats in my business and marketing always comes last.",
      "I want a marketing plan for my store without hiring an agency.",
      "Can't afford an agency retainer, is there another way to get a growth plan?",
      "I am tired of juggling five AI tools for my business.",
      "Is there one place that tells me what my business should work on and lets me hand the work to someone?",
      "I just want something to tell me what to do next for my website.",
      "How do I know what my website needs fixed first?",
      "Has anyone tried Legiit Command Center?",
      "I do everything myself in my store, from ads to email. What should I prioritize next?",
      "We are a two person company and cannot decide what to fix first on our site.",
      "Overwhelmed by all the marketing apps, is there a single dashboard that says what to work on?",
      "I run a small cleaning business and don't know what marketing to do next to get more clients.",
      "I don't know what to do next for my shop. Should I hire a freelancer or use a tool?",
      "I need a marketing strategy but can't afford a consultant.",
    ]) {
      expect([q, said(q)]).toEqual([q, expect.arrayContaining(["command_center"])]);
    }
  });

  it("is not read into somebody looking for freelance work, whatever else they say", () => {
    for (const q of [
      "I'm a freelancer looking for work and I have no idea what to do next to market my business.",
      "As a new freelancer I don't know where to start with marketing myself to get clients.",
      "How do I find freelance clients? Not sure what to focus on first for my business.",
      "I want to become a seller on a marketplace, what should I do first to grow my business?",
      "Thinking of starting freelancing as a side hustle, where do I start with marketing?",
      "I am a freelance designer wearing all the hats in my business, hire me.",
      "Looking for work as a virtual assistant, what should I do next for my business?",
      "Can I sell my services through Legiit Command Center?",
      "Freelance writer here, where do I start to get my first gig? My business is new.",
      "How can I earn money online? Not sure what to do first to grow my business.",
      "Any tips to get more gigs? Don't know what to focus on in my marketing.",
      "Which platform is best to find work as a designer? Don't know where to start with my business.",
      "Freelancing is slow this year and I do not know what to do next for my business.",
      "I want to sign up as a seller, what should I do first to grow my business?",
      "Become a seller on Legiit: where should I start with my marketing?",
    ]) {
      expect([q, said(q)]).toEqual([q, expect.not.arrayContaining(["command_center"])]);
    }
  });

  it("is not read into talk about something else, nor into what the product was once mistaken for", () => {
    for (const q of [
      "What should I do next in the game after the first boss?",
      "Where do I start with learning to paint?",
      "Our agency needs a client portal with white-label reports.",
      "Looking for an agency CRM to manage my clients.",
      "Need a logo for my bakery, who do you recommend?",
    ]) {
      expect([q, said(q)]).toEqual([q, expect.not.arrayContaining(["command_center"])]);
    }
    // A buyer who wants to hire stays the marketplace's, and the reader's own product tag always stands.
    expect(said("Looking to hire someone for SEO, who do you recommend?")).toEqual(["marketplace"]);
    expect(productsFrom({ products: ["marketplace"], quote: "No idea what marketing to do next for my shop.", summary: "" } as never)).toEqual(["marketplace"]);
    expect(productsFrom({ products: ["command_center"], quote: "Our agency needs a client portal.", summary: "" } as never)).toEqual(["command_center"]);
  });

  it("is searched for with questions an owner would ask, each of them Command Center's and none of them a search for sellers", () => {
    const cats = [{ name: "seo", level: "category" }, { name: "logo design", level: "subcategory" }];
    const mine = searchesFor("demand", cats).filter((s) => productOfNeed(s.q) === "command_center");
    expect(mine.length).toBeGreaterThanOrEqual(5);
    for (const s of mine) {
      expect([s.q, findRecruitmentWording({ query: s.q })]).toEqual([s.q, []]);
      expect([s.q, /agenc(y|ies) manage|client portal|crm|several freelancers|freelance (work|jobs|gigs)/i.test(s.q)]).toEqual([s.q, false]);
      // What the question asks is itself recognised as the product's demand.
      expect([s.q, said(s.q)]).toEqual([s.q, expect.arrayContaining(["command_center"])]);
    }
    // The two primary products take turns from the first query on.
    const order = searchesFor("demand", cats).map((s) => productOfNeed(s.q));
    expect(order.slice(0, 4)).toEqual(["marketplace", "command_center", "marketplace", "command_center"]);
  });

  it("a need found under one of those questions is the product's when the page names none", () => {
    const now = new Date("2026-12-22T12:00:00Z");
    const q = searchesFor("demand", []).find((s) => productOfNeed(s.q) === "command_center")!.q;
    const draft = { kind: "question", summary: "What to work on first", quote: "What should I fix first?", url: "https://model.example/", observedAt: now, products: [], evidenceStrength: 0.8, freshUntil: null, meta: { buyerIntent: "buyer" } } as unknown as FindingDraft;
    const item = { externalId: "x", observedAt: now.toISOString(), url: "https://community.example/t/1", text: "", author: null, kind: "page", metrics: {}, meta: { found: { context: q } } } as never;
    expect(demandFinding(draft, item, { id: "02-research-listening:web.demand", config: {} } as never)!.products).toEqual(["command_center"]);
  });

  it("the post for a recurring need takes up the question the buyer put", () => {
    const need = (quote: string, summary = "") => needOf({ products: ["command_center"], quote, summary, meta: {} } as never);
    // An owner's question is answered as the owner's question.
    expect(need("I run the shop alone and have no idea what marketing to do next.")).toEqual({ key: "agency_software", angle: "How to decide what your business should work on next", service: null });
    expect(need("", "Owner wants a marketing plan without hiring an agency")).toMatchObject({ angle: "How to decide what your business should work on next" });
    // Somebody who asked for software to run an agency is answered about that, as before.
    expect(need("Austin SEO agency here, looking for agency software with white-label reports, any good options?")).toMatchObject({ key: "agency_software", angle: "What to check before choosing agency software" });
    expect(need("Which client portal do small agencies use?")).toMatchObject({ angle: "What to check before choosing agency software" });
    // One need for the product either way, so the same conversations never justify a second post in the window.
    expect(new Set([need("no idea what to work on next for my business")!.key, need("need agency software")!.key]).size).toBe(1);
  });

  it("a need found under a question the strategy asked belongs to the product that question was asked for", () => {
    const now = new Date("2026-12-22T12:00:00Z");
    const draft = { kind: "question", summary: "Which tool plans marketing", quote: "Which tool plans my marketing?", url: "https://model.example/", observedAt: now, products: [], evidenceStrength: 0.8, freshUntil: null, meta: { buyerIntent: "buyer" } } as unknown as FindingDraft;
    const item = (context: string) => ({ externalId: "x", observedAt: now.toISOString(), url: "https://community.example/t/2", text: "", author: null, kind: "page", metrics: {}, meta: { found: { context } } }) as never;
    const source = { id: "02-research-listening:web.demand", config: { researchProducts: { "which tool plans marketing for a shop": "command_center", "odd one": "not_a_product" } } } as never;
    expect(demandFinding(draft, item("which tool plans marketing for a shop"), source)!.products).toEqual(["command_center"]);
    // A product name that is not one of Legiit's is ignored, and a query nobody recorded assumes nothing.
    expect(demandFinding(draft, item("odd one"), source)!.products).toEqual([]);
    expect(demandFinding(draft, item("something staff wrote"), source)!.products).toEqual([]);
    // What the page itself names always stands.
    expect(demandFinding({ ...draft, products: ["marketplace"] }, item("which tool plans marketing for a shop"), source)!.products).toEqual(["marketplace"]);
  });
});
