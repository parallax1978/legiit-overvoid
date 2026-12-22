/** Which older years in Legiit's titles are out of date (D-057). Every title here is one Legiit published. */
import { describe, expect, it } from "vitest";
import { staleYear } from "../../src/families/blog-titles";

const now = new Date("2026-12-22T00:00:00Z");
describe("a past year in a title", () => {
  it.each([
    "The Ultimate Local SEO Strategy Guide For 2024 And Beyond!",
    "Shopify SEO: A Complete Guide (2024)",
    "Hire an SEO Copywriter: The Ultimate Guide (2022)",
    "TikTok Marketing Trends 2024: using TikTok to grow your business",
    "On-Page SEO Techniques: 2024 Edition",
    "9 Best Etsy SEO Tools of 2024",
  ])("claims to be current: %s", (t) => expect(staleYear(t, now)).toBeLessThan(2026));

  it.each([
    "Legiit Updates 8/28/2018",
    "Legiit Weekly Roundup 3/12/2021 | Legiit | You Are Worth More Than $5",
    "Legiit State Of The Union 2021",
    "Get More Stuff Done Day 2021",
    "Legiit Black Friday Coupons For 2022!",
    "🏆 Top 50 Freelancers of the Year – Legiit 2025",
    "Future-Focused SEO Content: A 2024 Report + The Next Phase in Content Writing",
    "Best Selling SEO Services On Legiit September 2024",
    "How SEO changed from 2024 to 2026",
    "The Best SEO Tools of 2026",
    "How to brief a designer",
  ])("records something, or is current: %s", (t) => expect(staleYear(t, now)).toBeNull());
});
