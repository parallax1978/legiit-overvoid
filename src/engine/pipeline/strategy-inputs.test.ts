/**
 * Which product a verified fact is about. The statements here are fixtures, not statements about the real products.
 */
import { describe, expect, it } from "vitest";
import { productOfFact } from "./strategy-inputs";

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
