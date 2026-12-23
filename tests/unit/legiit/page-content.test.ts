/**
 * What a public page itself says (D-067): the discussion's own posts with their writers and dates, and the page's own
 * content without its navigation, side boxes, footer and lists of related or recommended pages.
 */
import { describe, expect, it } from "vitest";
import { pageTime, readPage, renderDiscussion } from "@/legiit/page-content";
import { discourseTopic, hackerNewsComment, sitePage } from "../../support/forum-pages";

const READ = new Date("2026-12-23T03:00:00Z");
const read = (html: string, url: string) => readPage(html, url, { maxText: 12_000, readAt: READ });

describe("a discussion page", () => {
  const advert = discourseTopic({
    id: 900101, title: "Full store design for candle and tea brands, from $600", board: "Ask & Offer",
    summary: ["A small studio is offering complete store design for product brands."],
    posts: [{ author: "Lumen_Studio", at: "2026-12-16T15:43:12Z", says: ["Hi everyone, I am Mara from Lumen, a small studio that designs full stores for product brands.", "Pricing, clearly: a full store design starts at $600, fixed."] }],
    related: [{ title: "Want help with designing a store", board: "Store Design", activity: "December 3, 2025" }, { title: "I would like to have my store checked for correct performance", board: "Technical Q&A", activity: "April 14, 2025" }],
  });

  it("gives the posts with their writers and dates, and none of the page around them", () => {
    const p = read(advert.html, advert.url);
    expect(p.discussion).toMatchObject({ title: "Full store design for candle and tea brands, from $600", board: "Ask & Offer", from: "microdata" });
    expect(p.discussion!.posts.map((x) => [x.author, x.at])).toEqual([["Lumen_Studio", "2026-12-16T15:43:12.000Z"]]);
    // The related topics, the machine summary and the site's menus are on the page, and are not what the page says.
    expect(p.text).toContain("Want help with designing a store");
    expect(p.content).not.toContain("Want help with designing a store");
    expect(p.content).not.toContain("Guidelines");
    expect(p.rest).toContain("Want help with designing a store");
    const shown = renderDiscussion(p.discussion!, 12_000);
    expect(shown.text).toContain("Lumen_Studio wrote on 16 December 2026:");
    expect(shown.text).not.toMatch(/Want help with designing a store|store checked for correct performance|A small studio is offering/);
    // Each post's own words are marked, so a quote can be traced to its writer.
    expect(shown.posts).toHaveLength(1);
    expect(shown.text.slice(shown.posts[0]!.start, shown.posts[0]!.end)).toContain("a full store design starts at $600");
  });

  it("keeps the first post's date apart from the latest reply's", () => {
    const t = discourseTopic({
      id: 900102, title: "Looking to hire a developer for theme work", board: "Ask & Offer", question: true,
      posts: [
        { author: "Tessa_Shop", at: "2026-01-19T19:06:26Z", says: ["Hi everyone! I’m looking for an experienced developer for theme customization and store optimization."] },
        { author: "DevForYou", at: "2026-01-19T19:20:30Z", says: ["Hey, I would be happy to help you out with your store."] },
        { author: "LateSeller", at: "2026-12-14T20:14:23Z", says: ["Hi! I’m a freelance developer working with themes and custom sections."] },
      ],
    });
    const p = read(t.html, t.url);
    expect(p.dates).toMatchObject({ published: "2026-01-19T19:06:26.000Z", modified: "2026-12-14T20:14:23.000Z" });
    expect(p.discussion!.posts.map((x) => x.author)).toEqual(["Tessa_Shop", "DevForYou", "LateSeller"]);
    expect(p.discussion!.board).toBe("Ask & Offer");
  });

  it("reads a comment's own page with the thread it was posted on", () => {
    const c = hackerNewsComment({ id: 70000001, author: "quietfox", at: "2026-12-14T16:21:57Z", says: "I am looking for a long-term supplier. I need account resources for several AI services.", on: { id: 70000000, title: "Ask HN: Who wants to be hired? (December 2026)" } });
    const p = read(c.html, c.url);
    expect(p.discussion).toMatchObject({ from: "hacker news", board: "Ask HN: Who wants to be hired? (December 2026)" });
    expect(p.discussion!.posts).toMatchObject([{ author: "quietfox", at: "2026-12-14T16:21:57.000Z" }]);
    // What discovery is given for a discussion is its posts, each under its writer and date: none of the site's links.
    const shown = renderDiscussion(p.discussion!, 12_000).text;
    expect(shown).toContain("quietfox wrote on 14 December 2026:");
    expect(shown).not.toMatch(/Guidelines|Search:|login|favorite/);
  });
});

describe("an ordinary page", () => {
  it("leaves out menus, side boxes, the footer and lists of related or recommended pages", () => {
    const html = sitePage({
      title: "How we choose suppliers",
      nav: `<a href="/">Home</a> <a href="/write-for-us">Write for us</a> <a href="/partners">Become a partner</a>`,
      main: `<p>We buy packaging from three suppliers and review them every spring.</p>`,
      aside: `<h3>Popular posts</h3><ul><li><a href="/a">We are looking for a logo designer</a></li></ul>`,
      below: `<section class="related-posts"><h2>You might also like</h2><a href="/b">Need help with SEO? Hire an expert</a></section><div class="newsletter-signup"><form><input name="email"></form></div>`,
      footer: `<p>Call for speakers: apply to speak at our summit.</p>`,
    });
    const p = read(html, "https://blog.example/suppliers");
    expect(p.content).toContain("We buy packaging from three suppliers");
    for (const not of ["Write for us", "Become a partner", "looking for a logo designer", "Need help with SEO", "Call for speakers", "Popular posts"]) expect(p.content, not).not.toContain(not);
    expect(p.rest).toContain("Call for speakers");
    expect(p.discussion).toBeNull();
  });

  it("never throws the page away: content inside something named like a side box stays", () => {
    const html = `<html><head><title>T</title></head><body><div class="with-sidebar"><main><h1>T</h1><p>The whole article is here, with all of its words in one place.</p></main></div></body></html>`;
    expect(read(html, "https://x.example/t").content).toContain("The whole article is here");
    const bare = `<html><head><title>B</title></head><body><div class="related"><p>The only text on this page sits in a box whose name says related.</p></div></body></html>`;
    expect(read(bare, "https://x.example/b").content).toContain("The only text on this page");
  });

  it("does not take a list of frequently asked questions for a discussion", () => {
    const faq = { "@context": "https://schema.org", "@type": "FAQPage", mainEntity: [{ "@type": "Question", name: "Who can speak?", acceptedAnswer: { "@type": "Answer", text: "Anyone with a case study to share." } }, { "@type": "Question", name: "Is there a fee?", acceptedAnswer: { "@type": "Answer", text: "No." } }] };
    const html = sitePage({ title: "Growth Summit 2027", head: `<script type="application/ld+json">${JSON.stringify(faq)}</script>`, main: `<p>Call for speakers: we are looking for speakers who run agencies.</p><h2>Questions</h2><p>Who can speak? Anyone with a case study to share.</p>` });
    const p = read(html, "https://summit.example/");
    expect(p.discussion).toBeNull();
    expect(p.content).toContain("Call for speakers: we are looking for speakers who run agencies.");
    // The same holds where the page marks its questions in the page itself.
    const marked = `<html><head><title>Help</title></head><body><main itemscope itemtype="https://schema.org/FAQPage"><h1>Help</h1><p>Become a partner of our agency network.</p>
<div itemprop="mainEntity" itemscope itemtype="https://schema.org/Question"><h3 itemprop="name">How do I join?</h3><div itemprop="acceptedAnswer" itemscope itemtype="https://schema.org/Answer"><div itemprop="text">Fill in the form.</div></div></div>
<div itemprop="mainEntity" itemscope itemtype="https://schema.org/Question"><h3 itemprop="name">What does it cost?</h3><div itemprop="acceptedAnswer" itemscope itemtype="https://schema.org/Answer"><div itemprop="text">Nothing.</div></div></div></main></body></html>`;
    const m = read(marked, "https://help.example/");
    expect(m.discussion).toBeNull();
    expect(m.content).toContain("Become a partner of our agency network.");
  });

  it("takes a question somebody signed and dated, with its answers, for a discussion", () => {
    const qa = { "@context": "https://schema.org", "@type": "QAPage", mainEntity: { "@type": "Question", name: "Who can redo our logo?", text: "We are a small bakery looking for someone to redo our logo.", author: { "@type": "Person", name: "RyeAndCo" }, datePublished: "2026-12-10T09:00:00Z", suggestedAnswer: [{ "@type": "Answer", text: "I can help, my portfolio is on my profile.", author: { "@type": "Person", name: "InkWorks" }, datePublished: "2026-12-11T09:00:00Z" }] } };
    const p = read(sitePage({ title: "Who can redo our logo?", head: `<script type="application/ld+json">${JSON.stringify(qa)}</script>`, main: `<p>We are a small bakery looking for someone to redo our logo.</p>` }), "https://answers.example/q/1");
    expect(p.discussion).toMatchObject({ from: "structured data" });
    expect(p.discussion!.posts.map((x) => [x.author, x.at])).toEqual([["RyeAndCo", "2026-12-10T09:00:00.000Z"], ["InkWorks", "2026-12-11T09:00:00.000Z"]]);
  });

  it("keeps the title and opening words a page puts in its header, and drops only the menu beside them", () => {
    const html = `<html><head><title>Call For Speakers</title></head><body>
<header class="page-header"><nav><a href="/">Home</a> <a href="/tickets">Buy tickets</a></nav><h1>Call For Speakers</h1><p>Interested in speaking at the summit? Tell us about your session.</p></header>
<main><p>Sessions run for forty minutes. We read every proposal and answer within two weeks.</p></main><footer><p>© Summit</p></footer></body></html>`;
    const p = read(html, "https://summit.example/speakers");
    expect(p.content).toContain("Call For Speakers");
    expect(p.content).toContain("Interested in speaking at the summit?");
    expect(p.content).not.toContain("Buy tickets");
    expect(p.rest).toContain("Buy tickets");
  });

  it("reads a page whose builder calls every block of content a widget, a section or a sidebar", () => {
    // Page builders name the content itself with words that elsewhere name side boxes.
    const block = (text: string) => `<div class="elementor-widget elementor-widget-text-editor"><div class="elementor-widget-container">${text}</div></div>`;
    const page = (boxed: number) => `<html><head><title>The Agency Hour</title></head><body><nav><a href="/">Home</a> <a href="/shop">Shop</a></nav>
<div class="elementor-section">${block("<h2>Guest applications</h2><p>Want to be a guest on the podcast? We are booking guests who run marketing agencies.</p>")}${block("<p>New episodes every Tuesday, forty minutes each, about running a small agency well.</p>")}</div>
<div class="sidebar-layout"><div class="sidebar promo">${"<p>Every episode is recorded in one take and published with a full transcript for readers.</p>".repeat(boxed)}</div></div>
<footer><p>© The Agency Hour</p></footer></body></html>`;
    const small = read(page(1), "https://agencyhour.example/podcast");
    expect(small.content).toContain("Want to be a guest on the podcast?");
    expect(small.content).toContain("New episodes every Tuesday");
    // A small box named as a side box is left out.
    expect(small.content).not.toContain("recorded in one take");
    // Where going by names would leave under a third of the page, the names are how this site marks its content, and
    // only what an element is decides: the menu and the footer still go.
    const most = read(page(3), "https://agencyhour.example/podcast");
    expect(most.content).toContain("recorded in one take");
    expect(most.content).toContain("Want to be a guest on the podcast?");
    for (const p of [small, most]) {
      expect(p.content).not.toContain("Shop");
      expect(p.rest).toContain("Shop");
    }
  });

  it("takes its dates from the page and gives none when the page has none", () => {
    const dated = sitePage({ title: "Dated", main: "<p>Words.</p>", head: `<script type="application/ld+json">{"@type":"Article","datePublished":"2026-03-02T08:00:00+00:00","dateModified":"2026-11-30T10:00:00Z"}</script>` });
    expect(read(dated, "https://x.example/d").dates).toMatchObject({ published: "2026-03-02T08:00:00.000Z", modified: "2026-11-30T10:00:00.000Z" });
    const meta = sitePage({ title: "Meta", main: "<p>Words.</p>", head: `<meta property="article:published_time" content="2026-05-06T07:08:09Z">` });
    expect(read(meta, "https://x.example/m").dates.published).toBe("2026-05-06T07:08:09.000Z");
    expect(read(sitePage({ title: "None", main: "<p>Words.</p>" }), "https://x.example/n").dates).toMatchObject({ published: null, modified: null, from: null });
  });
});

describe("a date on a page", () => {
  it("is read as written, a time with no zone as UTC, and refused when it cannot be the page's", () => {
    expect(pageTime("2026-12-14T16:21:57", READ)).toBe("2026-12-14T16:21:57.000Z");
    expect(pageTime("2026-01-19T19:06:26+00:00", READ)).toBe("2026-01-19T19:06:26.000Z");
    expect(pageTime("2027-06-01T00:00:00Z", READ)).toBeNull(); // after the page was read
    expect(pageTime("1970-01-01T00:00:00Z", READ)).toBeNull();
    expect(pageTime("soon", READ)).toBeNull();
    expect(pageTime(null, READ)).toBeNull();
  });
});
