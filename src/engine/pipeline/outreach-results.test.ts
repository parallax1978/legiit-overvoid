import { describe, expect, it } from "vitest";
import { DISCLOSURE, distinctiveSentences, placementIn, placementPages } from "./outreach-results";
import type { DiscoveryItem } from "../../providers/types";

const page = (url: string, text: string, links: string[] = []): DiscoveryItem => ({ externalId: url, observedAt: "2027-01-04T12:00:00Z", url, text, kind: "page", meta: { links } });
const URL = "https://news.example/agencies-outsource-seo";
const QUOTE = { title: "Quote on outsourcing SEO audits", body: "Agencies that outsource audits should ask for a sample report before they buy anything. Short answer: yes." };

describe("placement of an outreach item (plan section 3, outreach)", () => {
  it("is found by a link to a Legiit host", () => {
    expect(placementIn([page(URL, "A list of resources.", ["https://legiit.com/categories/seo"])], [URL], null)).toBe(true);
    expect(placementIn([page(URL, "A list of resources.", ["https://www.legiitleads.com/plans"])], [URL], null)).toBe(true);
  });
  it("is found by a sentence of the item as sent, without a link (a quote published link-free)", () => {
    const text = `Experts agree. \u201cAgencies that outsource audits should ask for a sample report before they buy anything,\u201d says the Legiit team.`;
    expect(placementIn([page(URL, text)], [URL], QUOTE)).toBe(true);
  });
  it("is found by the item's title", () => {
    expect(placementIn([page(URL, "Read our guide: Quote on outsourcing SEO audits, updated.")], [URL], QUOTE)).toBe(true);
  });
  it("is not found on a page that only shares short phrases or another host's link", () => {
    expect(placementIn([page(URL, "Short answer: yes. Legiit is a marketplace.", ["https://notlegiit.com/x"])], [URL], QUOTE)).toBe(false);
  });
  it("is unknown when no page could be read, never zero", () => {
    expect(placementIn([], [URL], QUOTE)).toBeNull();
    expect(placementIn([page("https://other.example/", "x")], [URL], QUOTE)).toBeNull();
  });
  it("uses only sentences long enough not to match by coincidence", () => {
    expect(distinctiveSentences(QUOTE.body)).toEqual(["agencies that outsource audits should ask for a sample report before they buy anything"]);
  });
});

describe("disclosure on a creator's placement (family 19)", () => {
  const VIDEO = "https://www.youtube.com/watch?v=abc";
  it("is read only from the pages where the placement was found", () => {
    const disclosed = page(VIDEO, "My checklist. This video is a collaboration with Legiit.", ["https://legiit.com/categories/seo"]);
    const silent = page(VIDEO, "My checklist for hiring help.", ["https://legiit.com/categories/seo"]);
    const found = (p: DiscoveryItem) => placementPages([p], [VIDEO], null)!;
    expect(found(disclosed).some((p) => DISCLOSURE.test(p.text))).toBe(true);
    expect(found(silent)).toHaveLength(1);
    expect(found(silent).some((p) => DISCLOSURE.test(p.text))).toBe(false);
    expect(placementPages([page(VIDEO, "Sponsored by Legiit.")], [VIDEO], null)).toEqual([]);
  });
  it("recognises the usual ways a creator discloses, and not ordinary words", () => {
    for (const t of ["#ad", "#sponsored", "Sponsored by Legiit", "This is a paid partnership", "Includes paid promotion", "In collaboration with Legiit", "Partnered with Legiit", "Affiliate links below"]) expect(DISCLOSURE.test(t)).toBe(true);
    for (const t of ["We collaborate on audits", "my partner reviewed it", "an advert for hiring", "sponsorship rates on request"]) expect(DISCLOSURE.test(t)).toBe(false);
  });
});
