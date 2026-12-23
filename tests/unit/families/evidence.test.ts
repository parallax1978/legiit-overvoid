/**
 * Whose words a buyer need is, what that person wants and when they said it (D-067). Every case reads a page through
 * the public page reader discovery uses, then applies the rules discovery applies to what the extractor returned.
 */
import { describe, expect, it } from "vitest";
import { webAdapter } from "@/providers/web";
import { demandFinding, X_SEARCH, REDDIT_SEARCH } from "@/families/sources";
import { CURRENT_DAYS, demandRejection, offersOwnServices, olderNote, quoteAt } from "@/families/evidence";
import { opportunityFromFinding } from "@/families/kit";
import type { DiscoveryItem } from "@/providers/types";
import type { FindingDraft, FindingRow } from "@/families/types";
import { discourseTopic, hackerNewsComment, serving, sitePage, type ForumPost } from "../../support/forum-pages";

const NOW = new Date("2026-12-23T03:00:00Z");
const DAY = 86_400_000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();

async function pageItem(url: string, html: string, found: Record<string, unknown> = {}): Promise<DiscoveryItem> {
  const ctx = { fetch: serving({ [url]: html }).fetch, baseUrl: (k: string) => k, credential: async () => null, now: () => NOW, search: null };
  const res = await webAdapter.read!(ctx as never, { operation: "web.page.fetch", accountId: null, externalAccountId: null, cursor: {}, params: { urls: [url], maxText: 12_000, maxItems: 1 } } as never);
  const item = res.items[0] as DiscoveryItem;
  return { ...item, meta: { ...item.meta, found } };
}
const draft = (quote: string, over: Partial<FindingDraft> = {}, meta: Record<string, unknown> = {}): FindingDraft =>
  ({ kind: "demand", summary: "A buyer asks for help", quote, url: "https://model.example/", observedAt: NOW, products: ["marketplace"], evidenceStrength: 0.7, freshUntil: null, dedupeKey: "d", ...over, meta: { buyerIntent: "buyer", service: "Shopify developer", ...meta } }) as FindingDraft;
const SELLER: ForumPost = { author: "Lumen_Studio", at: ago(7), says: ["Hi everyone, I am Mara from Lumen, a small studio that designs full stores for product brands.", "If you are selling already but your store does not look like your brand, I can design and build the complete store for you.", "Pricing, clearly: a full store design starts at $600, fixed."] };

describe("who is speaking, and what they want", () => {
  it("a seller's advertisement gives no buyer need, and neither do the topics listed beside it", async () => {
    const t = discourseTopic({
      id: 910001, title: "Full store design for candle and tea brands, from $600", board: "Ask & Offer", posts: [SELLER],
      related: [{ title: "Want help with designing a store", board: "Store Design", activity: "December 3, 2025" }, { title: "I would like to have my store checked for correct performance.", board: "Technical Q&A", activity: "April 14, 2025" }],
    });
    const item = await pageItem(t.url, t.html);
    // The two "requests" are titles of other topics. They are not in what the page itself says.
    for (const q of ["Want help with designing a store", "I would like to have my store checked for correct performance."]) {
      expect(quoteAt(item.text, q), q).toBe(-1);
      expect(demandRejection(item, q)).toMatch(/none of the discussion's own posts/);
      expect(demandFinding(draft(q), item)).toBeNull();
    }
    // The seller's own words are an offer, however the extractor classed them.
    const own = "I can design and build the complete store for you";
    expect(demandRejection(item, own)).toMatch(/offering their own services/);
    expect(demandFinding(draft(own), item)).toBeNull();
    expect(item.meta).toMatchObject({ evidenceFrom: "the discussion's own posts", discussion: { board: "Ask & Offer", posts: 1 } });
  });

  it("somebody asking the asker about their need has no need of their own", async () => {
    const t = discourseTopic({
      id: 910011, title: "Hiring support staff abroad", board: "Ask & Offer",
      posts: [
        { author: "Iris_Shop", at: ago(9), says: ["I plan to hire two assistants for customer support. How do you handle this in your own store?"] },
        { author: "Passing_By", at: ago(8), says: ["what role are you hiring for?"] },
        { author: "Same_Boat", at: ago(7), says: ["I am in the same position and need help with support emails. Who do you use for this?"] },
      ],
    });
    const item = await pageItem(t.url, t.html);
    expect(demandRejection(item, "what role are you hiring for?")).toMatch(/question to the person who opened/);
    // The person who opened the discussion may ask everybody, and somebody else there may have the same need.
    expect(demandRejection(item, "How do you handle this in your own store?")).toBeNull();
    expect(demandRejection(item, "Who do you use for this?")).toBeNull();
  });

  it("a reply to a seller's advertisement is addressed to that seller", async () => {
    const t = discourseTopic({ id: 910002, title: "Store design from $600", board: "Ask & Offer", posts: [SELLER, { author: "Olive_Shop", at: ago(5), says: ["I need help with my product pages, can you send your portfolio?"] }] });
    const item = await pageItem(t.url, t.html);
    expect(demandRejection(item, "I need help with my product pages")).toMatch(/seller's advertisement/);
  });

  it("a seller answering a buyer is not the buyer", async () => {
    const t = discourseTopic({
      id: 910003, title: "Looking for someone to fix my theme", board: "Ask & Offer", question: true,
      posts: [{ author: "Rowan_Store", at: ago(4), says: ["We need to hire a developer to fix our theme's product page before the holidays."] }, { author: "FixItFast", at: ago(3), says: ["Hi Rowan, I can help you with your theme. I have 8 years of experience and my portfolio is on my profile."] }],
    });
    const item = await pageItem(t.url, t.html);
    expect(demandRejection(item, "I can help you with your theme")).toMatch(/offering their own services/);
    const kept = demandFinding(draft("We need to hire a developer to fix our theme's product page before the holidays."), item)!;
    expect(kept.meta).toMatchObject({ speaker: { name: "Rowan_Store", role: "opened the discussion" }, freshness: "current" });
  });

  it("a board where people post to be hired gives no buyer need", async () => {
    const c = hackerNewsComment({ id: 70000001, author: "quietfox", at: ago(9), says: "I am looking for a long-term, stable supplier. I need account resources for several AI services.", on: { id: 70000000, title: "Ask HN: Who wants to be hired? (December 2026)" } });
    const item = await pageItem(c.url, c.html);
    expect(demandRejection(item, "I am looking for a long-term, stable supplier.")).toMatch(/where people post to be hired/);
    expect(demandFinding(draft("I am looking for a long-term, stable supplier."), item)).toBeNull();
  });

  it("a thread where people present what they have made gives no buyer need", async () => {
    // The maker says why they built it. That is their pitch, not a request for somebody's services.
    const why = "We built this after the invoicing tool we paid for raised its prices and moved features behind more expensive plans.";
    const pitch = hackerNewsComment({ id: 70000011, author: "tallyworks", at: ago(40), says: `Tallyworks, invoicing for small studios. ${why} We are still looking for feedback on the product.`, on: { id: 70000010, title: "Ask HN: What are you working on? (November 2026)" } });
    const item = await pageItem(pitch.url, pitch.html);
    expect(demandRejection(item, why)).toMatch(/where people present what they have made/);
    expect(demandFinding(draft(why, { kind: "complaint" }, { service: "invoicing software" }), item)).toBeNull();
    // The same words under an ordinary question stay a person's own complaint.
    const asked = hackerNewsComment({ id: 70000013, author: "tallyworks", at: ago(40), says: `${why} What do other small studios use?`, on: { id: 70000012, title: "Ask HN: Which invoicing tool do you use?" } });
    expect(demandRejection(await pageItem(asked.url, asked.html), why)).toBeNull();
  });

  it("tells an offer from a request in the writer's own words", () => {
    const offers = [
      "I am a freelance developer with 6 years of experience. My portfolio is on my profile.",
      "We are a small agency and we offer SEO packages starting at $300.",
      "Hi! I would be happy to help you with your store. I specialize in theme work.",
      "Available for hire: senior designer, remote.",
      "Our team specializes in conversion audits and can help your brand grow.",
    ];
    const requests = [
      "I’m looking for an experienced Shopify developer for theme customization and store optimization.",
      "We are a small bakery looking for someone to redo our logo.",
      "I need an SEO expert with 5 years of experience in ecommerce.",
      "Can anyone recommend a good bookkeeper for a US LLC?",
      "I am a store owner and I need help with my product photos. My website is live already.",
      "We need to hire a developer. Could you share your CV and portfolio?",
      "I need AI implementation and consulting for my accounting firm.",
      // A shop owner describing their own shop is offering nobody anything.
      "Customers place their orders on my website. Should I consider outsourcing the assembly and packaging to another manufacturer instead?",
      "My team is small and we ship from home. Does anyone know a reliable fulfilment partner?",
      "I'm seeking advice on packaging for my small business. How do I find someone to handle it?",
    ];
    for (const s of offers) expect([s, offersOwnServices(s)]).toEqual([s, true]);
    for (const s of requests) expect([s, offersOwnServices(s)]).toEqual([s, false]);
  });

  it("a page that marks no posts is read from its own content, and a quote that is its writer's offer is dropped", async () => {
    const html = sitePage({ title: "Notes from our shop", main: "<p>We are looking for a translator for our Spanish product pages.</p>", aside: `<a href="/x">We need to hire an SEO freelancer</a>` });
    const item = await pageItem("https://shop.example/notes", html);
    expect(item.meta?.evidenceFrom).toBe("the page's own content");
    expect(quoteAt(item.text, "We need to hire an SEO freelancer")).toBe(-1);
    expect(demandRejection(item, "We are looking for a translator for our Spanish product pages.")).toBeNull();
    expect(demandRejection(item, "I offer my services as a translator, my rates start at $20")).toMatch(/offering their own services/);
  });

  it("reads a page's own title with its content, and never an invitation that only its menu or footer names", async () => {
    // The heading sits in the page's banner, outside its main part: it is still what the page says it is.
    const banner = `<html><head><title>Become a Speaker - Growth Summit</title></head><body><header><nav><a href="/">Home</a></nav></header><div class="hero"><img alt=""></div>
<main><p>The summit brings agency owners and marketers together for two days in March. Submit your speaker nomination for 2027 below.</p></main></body></html>`;
    const a = await pageItem("https://summit.example/become-a-speaker", banner);
    expect(a.text.startsWith("Become a Speaker - Growth Summit")).toBe(true);
    expect(a.meta?.acceptsSpeakers).toBe(true);
    // A page about something else, with the same words in its menu and footer only.
    const other = sitePage({ title: "How we choose suppliers", nav: `<a href="/speak">Become a speaker</a> <a href="/write-for-us">Write for us</a>`, main: "<p>We buy packaging from three suppliers and review them at our yearly conference.</p>", footer: "<p>Call for speakers: apply to speak at our summit.</p>" });
    const b = await pageItem("https://blog.example/suppliers", other);
    expect(b.meta?.acceptsSpeakers).toBeFalsy();
    expect(b.meta?.acceptsContributions).toBeFalsy();
    expect(b.text).not.toContain("Write for us");
  });

  it("posts heard on a network are held to the same test", () => {
    const post = (text: string) => ({ externalId: "p", observedAt: NOW.toISOString(), url: "https://x.example/p/1", text, author: "someone", kind: "post", metrics: {}, meta: {} }) as never;
    for (const kind of [X_SEARCH, REDDIT_SEARCH]) {
      const src = { id: "s", config: {} } as never;
      expect(kind.refine!(draft("I am a freelance SEO consultant, available for hire. My rates start at $40."), post("I am a freelance SEO consultant, available for hire. My rates start at $40."), src)).toBeNull();
      expect(kind.refine!(draft("Can anyone recommend an SEO consultant for a dental clinic?"), post("Can anyone recommend an SEO consultant for a dental clinic?"), src)).not.toBeNull();
    }
  });
});

describe("when it was said", () => {
  const ASK = "I’m looking for an experienced developer for theme customization and store optimization.";
  const asker = (days: number): ForumPost => ({ author: "Tessa_Shop", at: ago(days), says: ["Hi everyone!", ASK] });
  const seller = (days: number, name = "DevForYou"): ForumPost => ({ author: name, at: ago(days), says: ["Hi! I’m a freelance developer working with themes. I would be happy to help you."] });
  const topic = (posts: ForumPost[], id = 920001) => discourseTopic({ id, title: "Looking to hire a developer", board: "Ask & Offer", question: true, posts });
  const row = (d: FindingDraft, observedAt = NOW): FindingRow => ({ id: "f1", family: "02-research-listening", kind: d.kind, summary: d.summary, quote: d.quote, url: d.url, observed_at: observedAt, products: d.products, evidence_strength: d.evidenceStrength, fresh_until: d.freshUntil, baseline: {}, meta: d.meta as Record<string, unknown>, source_id: "02-research-listening:web.demand" }) as FindingRow;
  const ctx = { now: NOW, granted: [], destinations: [], directoryProducts: [], servicePages: [], live: {}, prices: [] } as never;
  const opp = (d: FindingDraft) => opportunityFromFinding(ctx, row(d), { family: "02-research-listening", origin: "listening", windowHours: 48 });

  it("an old request with a recent reply from somebody else is an older discussion, whatever date the search engine gave", async () => {
    // Opened eleven months ago; a seller replied nine days ago; the search engine dated the page nine days ago.
    const t = topic([asker(338), seller(338), seller(9, "LateSeller")]);
    const item = await pageItem(t.url, t.html, { publishedAt: ago(9), context: "looking to hire a shopify developer" });
    const d = demandFinding(draft(ASK), item)!;
    expect(d.meta).toMatchObject({
      freshness: "older", publishedAt: ago(338),
      dates: { said: ago(338), opened: ago(338), speakerLastActive: ago(338), lastPost: ago(9), lastPostBy: "somebody else", searchEngine: ago(9), read: NOW.toISOString() },
      speaker: { name: "Tessa_Shop", role: "opened the discussion" },
    });
    expect(d.freshUntil).toBeNull();
    expect(d.evidenceStrength).toBeLessThan(0.55);
    const o = opp(d);
    // No window to act in, and its angle says what it is.
    expect(o.deadline).toBeNull();
    expect(o.angle).toMatch(/^A lasting topic from an older discussion \(January 2026\), not a current request: /);
    expect(o.meta).toMatchObject({ demand: "older", saidAt: ago(338) });
  });

  it("a request its asker came back to is current, from the asker's own last post", async () => {
    const t = topic([asker(202), seller(120), { author: "Tessa_Shop", at: ago(6), says: ["Thanks for reaching out. Could you share your CV?"] }], 920002);
    const item = await pageItem(t.url, t.html, { publishedAt: ago(6) });
    const d = demandFinding(draft(ASK), item)!;
    expect(d.meta).toMatchObject({ freshness: "current", dates: { said: ago(202), speakerLastActive: ago(6), lastPostBy: "the person quoted" } });
    expect(d.freshUntil!.toISOString()).toBe(new Date(Date.parse(ago(6)) + CURRENT_DAYS * DAY).toISOString());
    expect(d.evidenceStrength).toBeCloseTo(0.7 - 0.2 * (6 / 365), 3);
    expect(opp(d).angle).toBe("A buyer asks for help");
    expect(opp(d).deadline!.toISOString()).toBe(d.freshUntil!.toISOString());
  });

  it("a request posted this week is current", async () => {
    const t = topic([asker(3)], 920003);
    const d = demandFinding(draft(ASK), await pageItem(t.url, t.html, { publishedAt: null }))!;
    expect(d.meta).toMatchObject({ freshness: "current", dates: { said: ago(3), searchEngine: null } });
  });

  it("a need its asker says is met is closed", async () => {
    const t = topic([asker(12), seller(11), { author: "Tessa_Shop", at: ago(8), says: ["Thanks all, we found a developer and the work is done."] }], 920004);
    const d = demandFinding(draft(ASK), await pageItem(t.url, t.html))!;
    expect(d.meta).toMatchObject({ freshness: "closed" });
    expect(d.freshUntil).toBeNull();
    expect(opp(d).angle).toMatch(/^A lasting topic from a discussion that has an accepted answer or whose asker says the need is met/);
    expect(opp(d).deadline).toBeNull();
  });

  it("a page that gives no date is undated: the search engine's date alone never makes a need current", async () => {
    const html = sitePage({ title: "Help wanted", main: "<p>We are looking for a translator for our Spanish product pages.</p>" });
    const d = demandFinding(draft("We are looking for a translator for our Spanish product pages.", {}, { service: "translator" }), await pageItem("https://shop.example/help", html, { publishedAt: ago(2) }))!;
    expect(d.meta).toMatchObject({ freshness: "undated", publishedAt: null, dates: { said: null, searchEngine: ago(2), from: null } });
    expect(d.freshUntil).toBeNull();
    expect(d.evidenceStrength).toBeCloseTo(0.5, 5);
    expect(opp(d).deadline).toBeNull();
    expect(olderNote("undated", { said: null, speakerLastActive: null })).toMatch(/gives no date/);
  });

  it("a deadline the asker states runs from the day they wrote, not the day the page was read", async () => {
    const t = topic([{ author: "Tessa_Shop", at: ago(5), says: ["We need to hire a developer this week to fix our checkout."] }], 920005);
    const d = demandFinding(draft("We need to hire a developer this week to fix our checkout.", {}, { statedTimeframe: "this week" }), await pageItem(t.url, t.html))!;
    const o = opp(d);
    // "This week", written five days ago, ends about two days from now: well before the month a current need stays open.
    expect(o.deadline!.getTime()).toBeLessThan(NOW.getTime() + 3 * DAY);
    expect(o.deadline!.getTime()).toBeGreaterThan(Date.parse(ago(5)));
  });
});
