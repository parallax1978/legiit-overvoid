import { describe, expect, it } from "vitest";
import { departmentFor } from "../../../src/engine/pipeline/strategy-apply";

// What the marketing lead addressed to the owner in production, and where each belongs.
describe("who a need or a campaign task is for", () => {
  it("sends questions about the products and requests for figures to the marketers", () => {
    for (const what of [
      "More verified facts on Legiit Leads: price, what a search returns, and who uses it.",
      "An answer: what Command Center's customer answers cover, and whether anything may be said about regulated products.",
      "Verified facts on marketplace link and guest post services: how freelancers are vetted, whether buyers can filter by niche.",
      "An answer: does Command Center report traffic from AI platforms, and how does it work for a Shopify store?",
      "Before publication, confirm whether Command Center handles support tickets or AI traffic reports.",
      "Share Command Center trial starts for the period after the pieces go live.",
    ])
      expect(departmentFor("owner", what), what).toBe("marketer");
  });

  it("leaves with the owner what is his alone: a permission, a purchase, a decision, his own word", () => {
    for (const what of [
      "Allow replies to be posted from the connected Legiit forum account.",
      "Allow publishing on the Legiit forum, or reply in the thread personally with a short note and a link.",
      "Give the LinkedIn company page permission to publish posts",
      "Share your decision on the sponsorship budget.",
      "Confirm that you approve the $500 placement fee.",
      "Before publication, confirm whether Command Center handles support tickets, and approve the list of what the page does not claim.",
      "Share whether Legiit will pay for the sponsorship, with figures.",
      "Share the launch video on your own channel.",
      "Share the post with your audience.",
      "Confirm that the forum account may post.",
      "Provide a sign-in for the email provider.",
      "Record a short video in your own voice.",
    ])
      expect(departmentFor("owner", what), what).toBe("owner");
  });

  it("changes nothing for anybody else", () => {
    expect(departmentFor("developer", "Share the catalog feed address.")).toBe("developer");
    expect(departmentFor("writer", "An answer: which article comes first?")).toBe("writer");
    expect(departmentFor("someone", "Share the figures.")).toBe("other");
  });
});
