/**
 * Which product a verified fact is about, and the owner's priorities as the marketing lead is told them. The statements
 * here are fixtures, not statements about the real products.
 */
import { describe, expect, it } from "vitest";
import { findRecruitmentWording } from "../../core/policy/seller-rule";
import { prioritiesInWords, productOfFact, SELLER_RULE_IN_WORDS } from "./strategy-inputs";

const claim = (statement: string, product?: string) => ({ statement, excerpt: statement, ...(product ? { product } : {}) });

describe("the product a verified fact is about", () => {
  it("is the one recorded with it, before anything else", () => {
    expect(productOfFact("claim.marketplace", claim("It is free to try for 7 days.", "command_center"), "https://legiit.com/about")).toBe("command_center");
  });

  it("is the one its key names", () => {
    expect(productOfFact("claim.command-center-trial", claim("It is free to try for 7 days."), "https://legiit.com/pricing")).toBe("command_center");
    expect(productOfFact("claim.legiit-leads", claim("It finds local businesses."), null)).toBe("legiit_leads");
    expect(productOfFact("claim.marketplace-ordering", claim("Buyers see the price before they order."), "https://cc.legiit.com/")).toBe("marketplace");
  });

  it("is the one its statement names", () => {
    expect(productOfFact("claim.a1b2", claim("Command Center recommends what to do next."), "https://legiit.com/about")).toBe("command_center");
    expect(productOfFact("claim.a1b2", claim("Legiit Leads finds local businesses."), "https://legiit.com/about")).toBe("legiit_leads");
  });

  it("is the one whose own site it was read on, where the sentence does not name the product", () => {
    expect(productOfFact("claim.a1b2", claim("It is free to try for 7 days."), "https://cc.legiit.com/")).toBe("command_center");
    expect(productOfFact("claim.a1b2", claim("It is free to try for 7 days."), "https://cc.legiit.com/pricing?plan=business")).toBe("command_center");
    expect(productOfFact("claim.a1b2", claim("It is free to try for 7 days."), "https://legiit.com/command-center/start")).toBe("command_center");
    expect(productOfFact("claim.a1b2", claim("It finds local businesses."), "https://legiitleads.com/")).toBe("legiit_leads");
    // A sentence that names another product is about that product, wherever it was read.
    expect(productOfFact("claim.a1b2", claim("Legiit Leads finds local businesses."), "https://cc.legiit.com/")).toBe("legiit_leads");
  });

  it("is the marketplace for the directory and for a claim that points at no other product", () => {
    expect(productOfFact("category:seo", { name: "SEO", level: "category" }, null)).toBe("marketplace");
    expect(productOfFact("claim.a1b2", claim("Buyers see the price before they order."), "https://legiit.com/about")).toBe("marketplace");
    expect(productOfFact("claim.a1b2", claim("Buyers see the price before they order."), null)).toBe("marketplace");
    // Another site whose address only begins like a product's own is not that product's site.
    expect(productOfFact("claim.a1b2", claim("It is free to try for 7 days."), "https://cc.legiit.com.example.org/")).toBe("marketplace");
    expect(productOfFact("claim.a1b2", claim("It is free to try for 7 days."), "https://legiit.com/command-center-reviews")).toBe("marketplace");
  });

  it("is none for an event record", () => {
    expect(productOfFact("event.webinar-2027-01", { statement: "A webinar about Command Center." }, "https://cc.legiit.com/")).toBeNull();
  });
});

describe("the owner's priorities in words", () => {
  const products = [
    { id: "marketplace", name: "Legiit marketplace", priority: "primary" as const },
    { id: "command_center", name: "Legiit Command Center", priority: "primary" as const },
    { id: "legiit_leads", name: "Legiit Leads", priority: "distant_third" as const },
    { id: "courses", name: "Legiit courses", priority: "eligible" as const },
  ];

  it("name the two primary priorities with no preset split, the distant third, and no quota", () => {
    const t = prioritiesInWords(products);
    expect(t).toMatch(/^Legiit marketplace and Legiit Command Center are the primary priorities and come first\. There is no preset split between them/);
    expect(t).toMatch(/Legiit Leads is a distant third, still judged on evidence/);
    expect(t).toMatch(/Legiit courses is eligible when the evidence supports it, with no fixed rank/);
    // The owner's order of 28 December 2026 (D-123): output first, proof afterwards.
    expect(t).toMatch(/Volume and speed come first: every channel has a daily minimum/);
    expect(t).toMatch(/No evidence is needed before acting/);
    expect(t).not.toMatch(/\d/);
  });

  it("end with the seller rule in full and tell the lead to leave the subject out, because a restated rule voids the answer too", () => {
    const t = prioritiesInWords(products);
    expect(t.endsWith(SELLER_RULE_IN_WORDS)).toBe(true);
    expect(t).toMatch(/Legiit never recruits freelancers or sellers/);
    expect(t).toMatch(/also in a sentence that only rules it out\. So leave that subject out of the answer entirely\.$/);
    // Why the lead is told so: the check that voids an answer matches a sentence that only restates the rule.
    expect(findRecruitmentWording({ summary: "Nothing in this strategy recruits sellers." }).length).toBeGreaterThan(0);
  });

  it("never lose the seller rule to the length limit, however many products there are", () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ id: `p${i}`, name: `A product with a very long name that goes on and on and on, number ${"x".repeat(i + 1)} of the long list of eligible products`, priority: "eligible" as const }));
    const t = prioritiesInWords([...products, ...many]);
    expect(t.length).toBeLessThanOrEqual(1500);
    expect(t.endsWith(SELLER_RULE_IN_WORDS)).toBe(true);
  });
});
