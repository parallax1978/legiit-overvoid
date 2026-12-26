/**
 * Where a campaign's piece sends its reader (src/engine/pipeline/planned-page.ts, D-092): the verified page its plan
 * names, and never an address that is not one of the product's healthy buyer pages.
 */
import { describe, expect, it } from "vitest";
import { plannedPage } from "../../../src/engine/pipeline/planned-page";

const SEO = "https://legiit.com/categories/seo";
const FRONT = "https://legiit.com/marketplace";
const START = "https://legiit.com/command-center/start";
const verified = [FRONT, SEO, "https://legiit.com/categories/seo/technical-seo"];
const plan = (x: Record<string, unknown>) => ({ title: "A plan", concept: { idea: "One idea" }, assets: [], ...x });

describe("the page a campaign's plan names for a piece", () => {
  it("is the one the piece's own purpose names, as the directory spells it", () => {
    const p = plan({ assets: [{ key: "landing", angle: "Write your brief, then open SEO services.", purpose: "Convert buyers into visits to https://legiit.com/categories/seo." }, { key: "article", angle: "How to buy one placement", purpose: "Capture search intent." }] });
    expect(plannedPage(verified, p, "landing")).toBe(SEO);
    // A closing slash, capitals or the sentence's full stop do not make it another page.
    expect(plannedPage(verified, plan({ assets: [{ key: "a", purpose: "Send them to HTTPS://Legiit.com/categories/seo/, then stop." }] }), "a")).toBe(SEO);
  });

  it("is the one page the whole plan names when the piece names none: the production plans of 2026-12-26", () => {
    // Marketplace: the landing page's purpose and a task for a marketer name the SEO category; the article names none.
    const marketplace = plan({
      assets: [{ key: "niche-placement-landing", purpose: `Convert buyers who already know what placement they want into visits to ${SEO}.` }, { key: "placement-brief-article", purpose: "Capture link-buying search intent." }],
      people: [{ who: "marketer", task: `Check which listings on ${SEO} match before any piece points to them.` }],
    });
    expect(plannedPage(verified, marketplace, "placement-brief-article")).toBe(SEO);
    // Command Center: named in a channel's role and in the measurement, by no piece.
    const cc = plan({ assets: [{ key: "cc-store-comparison-page", purpose: "Show the short list." }], channels: [{ channel: "overvoid_site", role: `Send readers to ${START}` }], measurement: [{ what: "trial starts", how: `Tracked visits to ${START}.` }] });
    expect(plannedPage([START, "https://legiit.com/command-center"], cc, "cc-store-comparison-page")).toBe(START);
  });

  it("is none when the plan names no verified page, or several and the piece none: the product's own page is then used", () => {
    expect(plannedPage(verified, plan({ assets: [{ key: "a", purpose: "Explain the difference." }] }), "a")).toBeNull();
    // An address the plan made up, another site's page or a page that is not healthy now is never linked.
    expect(plannedPage(verified, plan({ assets: [{ key: "a", purpose: "Send them to https://legiit.com/categories/seo/backlinks or https://example.com/offer." }] }), "a")).toBeNull();
    expect(plannedPage([], plan({ assets: [{ key: "a", purpose: `Send them to ${SEO}.` }] }), "a")).toBeNull();
    const two = plan({ assets: [{ key: "a", purpose: "Explain." }, { key: "b", purpose: `Send them to ${SEO}.` }], people: [{ task: `Check ${FRONT}.` }] });
    expect(plannedPage(verified, two, "a")).toBeNull();
    expect(plannedPage(verified, two, "b")).toBe(SEO);
    expect(plannedPage(verified, null, "a")).toBeNull();
    expect(plannedPage(verified, plan({}), null)).toBeNull();
  });
});
