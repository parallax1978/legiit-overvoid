/** Who an existing page speaks to (OD-09, OD-10, OD-12; D-056): the code check on titles and article text. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { contentForReading, READING_CHARS, recruitingContent, recruitingPassages, recruitingTitle } from "../../src/core/policy/content-audience";
import { checkDestination, evaluateSellerRule } from "../../src/core/policy/seller-rule";

const set = JSON.parse(readFileSync("evals/recruitment/existing-content-1.json", "utf8")) as { cases: Array<{ id: string; kind: "recruitment" | "buyer"; title: string; text: string }> };
const page = (title: string, extra: Record<string, unknown> = {}) => ({ requestedUrl: "https://legiit.com/blog/x", redirectChain: [], finalUrl: "https://legiit.com/blog/x", title, mainOffer: "", primaryCtas: [], navLinks: [], ...extra });

describe("titles", () => {
  it.each([
    "5 Easy Steps To Jump Start Your Freelancer Career in 2024",
    "How to Become a Freelance Writer",
    "Is Freelancing Worth It?",
    "How To Sell SEO Services On Legiit",
    "How To Make Money On Legiit",
    "Freelancing for Beginners",
    "How to Find Freelance Clients",
    "Quit Your Job and Go Freelance",
    "10 Freelance Side Hustles",
  ])("recruits: %s", (t) => expect(recruitingTitle(t)).not.toBeNull());

  it.each([
    "How to Hire a Freelancer",
    "SEO Agency vs Freelancer: Which Is Best For You?",
    "Top Legiit Freelancers in the Philippines: The 2026 Hiring Guide",
    "Best Selling SEO Services On Legiit September 2026",
    "10 Best Accounting Software for Freelancers",
    "Build a Team of Freelancers for Your Agency",
    "Grow Your Store With Freelance Designers",
    "How to Work With Freelance Writers",
    "How to Earn Commissions as a Legiit Affiliate",
    "Hire an SEO freelancer",
    "The Ultimate Local SEO Checklist for Small Businesses",
  ])("speaks to buyers: %s", (t) => expect(recruitingTitle(t)).toBeNull());
});

describe("articles", () => {
  it("never blocks a buyer article of the committed set, and blocks what the title or text says outright", () => {
    for (const c of set.cases.filter((x) => x.kind === "buyer")) expect([c.id, recruitingContent(c)]).toEqual([c.id, null]);
    const caught = set.cases.filter((x) => x.kind === "recruitment" && recruitingContent(x)).map((x) => x.id);
    expect(caught).toEqual(expect.arrayContaining(["live-01", "live-02", "live-04", "live-05", "live-06", "live-07"]));
  });

  it("reads each passage on its own, and leaves one stray line to the classifier", () => {
    const filler = Array.from({ length: 6 }, (_, i) => `<p>Paragraph ${i} about briefs, budgets and deadlines for your project.</p>`).join("");
    const line = "<p>Become a seller on Legiit today.</p>";
    expect(recruitingPassages(filler)).toEqual([]);
    expect(recruitingContent({ title: "How to brief a designer", text: filler + line })).toBeNull();
    expect(recruitingContent({ title: "How to brief a designer", text: line + filler })).toMatch(/seller/i);
    expect(recruitingContent({ title: "How to brief a designer", text: filler + line + filler + "<p>Start selling your services on Legiit.</p>" })).toMatch(/2 passages/);
  });

  it("gives the classifier the whole article, or the opening, the end and every telling passage of a long one", () => {
    const long = Array.from({ length: 900 }, (_, i) => `<p>Section ${i}: plain advice on layout, colour and spacing, with enough words to take room here.</p>`);
    long[450] = "<p>Put your own services in front of buyers and earn from them.</p>";
    const read = contentForReading({ title: "Layout basics", text: long.join("") });
    expect(read.length).toBeLessThanOrEqual(READING_CHARS);
    expect(read).toContain("Layout basics");
    expect(read).toContain("Section 0:");
    expect(read).toContain("Section 899:");
    expect(read).toContain("Put your own services in front of buyers");
  });
});

describe("the rule reads what a piece is about", () => {
  const base = { objective: "buyer_acquisition", products: ["marketplace" as const] };
  it("retires new work whose own title is about starting out as a freelancer, and keeps hiring titles", () => {
    const title = "Jump-Start Your Freelance Career in 2027";
    for (const creative of [{ title, ctas: [], links: [] }, { text: "Read it", headlines: [title], ctas: [], links: [] }, { text: "Read it", sent: { "request.subject": title }, ctas: [], links: [] }]) {
      expect(evaluateSellerRule("send", { ...base, creative }).outcome).toBe("retire");
    }
    expect(evaluateSellerRule("send", { ...base, creative: { title: "Hire a Freelance SEO Expert This Week", ctas: [], links: [] } }).outcome).toBe("pass");
  });

  it("refuses to link such a page, and not a listing or a hiring guide", () => {
    expect(checkDestination(page("5 Easy Steps To Jump Start Your Freelancer Career in 2024")).map((v) => v.code)).toEqual(["recruitment_destination"]);
    expect(checkDestination(page("Courses", { mainOffer: "How To Make Money On Legiit" })).length).toBeGreaterThan(0);
    expect(checkDestination(page("How to Hire a Freelancer"))).toEqual([]);
    expect(checkDestination(page("Freelance Coaching", { listing: true, mainOffer: "I will grow your freelance career" }))).toEqual([]);
  });
});

describe("long copy (seller-rule/5)", () => {
  const facts = { objective: "buyer_acquisition", products: ["marketplace" as const] };
  const judge = (text: string) => evaluateSellerRule("send", { ...facts, creative: { title: "How to brief a designer on Legiit", text, ctas: [], links: [] } }).outcome;
  const plain = (n: number) => Array.from({ length: n }, (_, i) => `Section ${i} covers briefs, budgets and deadlines for a project you order.`).join(" ");
  it("does not add up hints that stand in different sections of an article", () => {
    expect(judge(`Your expertise decides what to hand over. ${plain(40)} Freelancers get paid when you approve the order. ${plain(20)}`)).toBe("pass");
    expect(judge(`Post your job listing on Legiit, then compare quotes. ${plain(10)}`)).toBe("pass");
  });
  it("still stops the same hints in one section, and a recruiting clause wherever it stands", () => {
    expect(judge(`${plain(40)} Your skills deserve better: get paid on your own schedule with Legiit. ${plain(40)}`)).toBe("retire");
    expect(judge(`${plain(60)} Become a seller on Legiit. ${plain(60)}`)).toBe("retire");
    expect(judge(`${plain(40)} Sign up on Legiit, tell us what you do, and start accepting orders. ${plain(40)}`)).toBe("retire");
  });
  it("lets every committed hiring guide through as outgoing text", () => {
    for (const c of set.cases.filter((x) => x.kind === "buyer")) expect([c.id, evaluateSellerRule("send", { ...facts, creative: { title: c.title, text: contentForReading({ text: c.text }), ctas: [], links: [] } }).outcome]).toEqual([c.id, "pass"]);
  });
});
