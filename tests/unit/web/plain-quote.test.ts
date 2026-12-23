import { describe, expect, it } from "vitest";
import { plainQuote } from "../../../src/app/_lib/words";

describe("a quote on the screen holds words, never page code", () => {
  it("keeps a normal quote as it was written", () => {
    for (const q of ["Could you share your CV and Linkedin profile?", "Budget: under $500, 10–30 hours/week", 'They call it "done for you": is it?', "Is 3 < 5 posts a week enough?"]) expect(plainQuote(q)).toBe(q);
  });
  it("cuts the page code that follows the words, and shows nothing when there is only code", () => {
    expect(plainQuote('Want to be a guest on our show? Apply here.\n0\n<header\ndata-test="header"')).toBe("Want to be a guest on our show? Apply here.");
    expect(plainQuote('id":2689,"article_category_id":4,"title":"Announcing the Affiliate Program"')).toBe("");
    expect(plainQuote('Join <astro-island uid="1">')).toBe("");
    expect(plainQuote(null)).toBe("");
  });
});
