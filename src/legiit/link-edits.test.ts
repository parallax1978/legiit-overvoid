import { describe, expect, it } from "vitest";
import { linkEdits } from "./link-edits";

const page = (p: string) => `https://legiit.com/categories/${p}`;
const healthy = new Set(["seo", "seo/backlinks", "seo/local-seo", "seo/guest-posts", "graphics-design/logo-design"].map(page));

describe("ready-made links (D-122)", () => {
  it("names the sentence, the words and the page, once per page, in reading order, at most three", () => {
    const html = `<h2>Local SEO</h2><p>Local SEO brings nearby customers to your shop every week. Good backlinks still move a page up the results.</p>
      <p>More backlinks help a page that already answers the question.</p><ul><li>Guest posts put your name in front of new readers &amp; buyers.</li></ul><p>Search engine optimization takes a few months to show results.</p>`;
    expect(linkEdits(html, healthy)).toEqual([
      { sentence: "Local SEO brings nearby customers to your shop every week.", words: "Local SEO", url: page("seo/local-seo") },
      { sentence: "Good backlinks still move a page up the results.", words: "backlinks", url: page("seo/backlinks") },
      { sentence: "Guest posts put your name in front of new readers & buyers.", words: "Guest posts", url: page("seo/guest-posts") },
    ]);
  });
  it("leaves existing links, headings, warnings and lines for sellers alone, and offers no page that is not healthy", () => {
    expect(linkEdits(`<h2>Backlinks for your website and mine</h2><p>We wrote about <a href="https://x.test">backlinks</a> in an earlier article last year.</p>
      <p>Never buy spammy backlinks from a stranger who emails you.</p><p>Become a freelancer and sell your services in local SEO today.</p><p>A press release tells the local papers what is new.</p>`, healthy)).toEqual([]);
    expect(linkEdits("<p>Good backlinks still move a page up the results.</p>", new Set())).toEqual([]);
  });
});
