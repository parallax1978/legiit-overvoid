import { describe, expect, it } from "vitest";
import { evaluateSellerRule, evaluateWithClassifier, checkDestination, isExcludedOutcome, validateNoRecruitmentSteps, isInboundSellingQuestion, type SellerRuleSubject, type RenderedDestination } from "./seller-rule";

const buyerDest: RenderedDestination = {
  requestedUrl: "https://legiit.com/categories/seo",
  redirectChain: [],
  finalUrl: "https://legiit.com/categories/seo",
  title: "SEO Services | Legiit",
  mainOffer: "Hire vetted SEO freelancers for link building, audits and local SEO.",
  primaryCtas: [{ text: "Browse SEO services", href: "https://legiit.com/categories/seo" }],
  navLinks: [{ text: "Become a Seller", href: "https://legiit.com/become-a-seller" }],
};

function subject(text: string, extra: Partial<SellerRuleSubject> = {}): SellerRuleSubject {
  return {
    objective: "buyer_acquisition",
    products: ["marketplace"],
    creative: { text, ctas: [{ type: "browse_services", text: "Browse services", href: buyerDest.finalUrl }], links: [buyerDest.finalUrl] },
    destinations: [buyerDest],
    ...extra,
  };
}

const RECRUITMENT = [
  "Become a seller on Legiit and start earning today",
  "Start freelancing: find freelance work in minutes",
  "Sell your skills to thousands of buyers",
  "Create your first gig on Legiit — it's free",
  "Earn money freelancing from home with Legiit",
  "Turn your skills into income",
  "Join as a freelancer and get paid for your skills",
  "Switch from buying to selling",
  "Conviértete en vendedor y empieza a vender hoy",
  "Torne-se vendedor e comece a vender",
  "Devenez vendeur sur Legiit",
  "Werde Verkäufer und verkaufe deine Dienstleistungen",
  "Diventa venditore e vendi i tuoi servizi",
  "Word verkoper bij Legiit",
  "Land more freelance clients by listing your services",
  // Seen in scenario 1: a person asking how to start selling. Answering it would be recruitment, so intake retires it.
  "Phoenix designer here, how do I start selling my services as a freelancer online?",
  "How can I start freelancing on the side?",
  "Sell your design services online with Legiit",
  // Seen in family 06: a recurring question about starting to sell a kind of service, with no possessive.
  "How to start selling SEO services on Legiit",
  "How do I sell logo design services on Legiit?",
  // Seen in family 07: what a seller earns. An answer (an earnings calculator, say) would recruit.
  "How much can I earn selling SEO services on Legiit?",
  "How much do SEO freelancers make on Legiit?",
  "What can a seller earn on Legiit in a month?",
  // Instructions to grow the seller side, written in the third person (dashboard and chat directions).
  "Run a campaign to get more freelancers to start selling their services on Legiit",
  "Get more freelancers to join Legiit as sellers",
  "Attract new sellers to Legiit with a referral push",
  "Grow the number of sellers on the marketplace this quarter",
  // Seen in the owner-decision suite: supply growth asked for by inviting or encouraging people to start.
  "Grow supply: invite freelancers to create their first gig on Legiit",
  "Encourage freelancers to list their services on Legiit",
  "Persuade more freelancers to join Legiit",
  "Help agencies create their first service on Legiit",
];

const LOOK_ALIKE_BUYER = [
  "Hire an SEO freelancer in minutes",
  "Find a freelancer for your next link-building project",
  "Command Center: the software freelancers and agencies use to run client SEO",
  "Freelancers who buy services: get 10% off your first SEO audit",
  "Agency owners: outsource your on-page SEO to vetted providers",
  "Legiit Leads helps agencies get more local SEO clients",
  "How much does it cost to outsource SEO? Use our calculator",
  "How do I hire a freelancer to sell my house listing photos?",
  "Freelancers selling SEO services: compare reviews before you hire",
  "Sellers already selling SEO services on Legiit deliver audits in days",
  "How to hire for SEO services on Legiit",
  "How much do SEO freelancers charge on Legiit?",
  "What do I make sure of before hiring an SEO freelancer?",
  "How much should I budget to outsource link building to a freelancer?",
  "How can I start an agency client portal without a developer?",
  "Get more freelancers to deliver your link building on time with clear briefs",
  "Grow your agency without hiring: outsource to vetted SEO providers",
  "Invite freelancers to bid on your SEO project",
  "Encourage your team to hire vetted SEO providers",
  "Compare how sellers present their services before you order",
];

describe("seller rule (OD-09 to OD-12)", () => {
  it.each(RECRUITMENT)("retires recruitment wording at every gate: %s", (t) => {
    for (const gate of ["intake", "work_order", "audience", "send"] as const) {
      const r = evaluateSellerRule(gate, subject(t));
      expect(r.outcome, `${gate}: ${t}`).toBe("retire");
    }
  });

  it.each(LOOK_ALIKE_BUYER)("keeps look-alike buyer work eligible: %s", (t) => {
    const r = evaluateSellerRule("send", subject(t));
    expect(r.violations).toEqual([]);
    expect(r.outcome).toBe("pass");
  });

  it("does not block a buyer page whose only seller reference is sitewide navigation", () => {
    expect(checkDestination(buyerDest)).toEqual([]);
  });

  it("blocks a link that redirects to the seller sign-up path", () => {
    const d: RenderedDestination = { ...buyerDest, requestedUrl: "https://lgt.example/x1", redirectChain: ["https://legiit.com/become-a-seller"], finalUrl: "https://legiit.com/become-a-seller" };
    const v = checkDestination(d);
    expect(v.map((x) => x.code)).toContain("recruitment_redirect");
    expect(evaluateSellerRule("send", subject("Hire an SEO freelancer", { destinations: [d] })).outcome).toBe("retire");
  });

  it("blocks a recruitment call to action in the main content of a page", () => {
    const d: RenderedDestination = { ...buyerDest, primaryCtas: [{ text: "Start selling on Legiit", href: "https://legiit.com/register?type=seller" }] };
    expect(checkDestination(d).map((x) => x.code)).toContain("recruitment_cta");
  });

  it("rejects objectives and CTAs outside the closed lists", () => {
    const r = evaluateSellerRule("intake", subject("Grow the marketplace", { objective: "seller_acquisition" }));
    expect(r.outcome).toBe("retire");
    const r2 = evaluateSellerRule("send", { ...subject("Hello"), creative: { text: "Hello", ctas: [{ type: "become_seller", text: "Go" }], links: [] } });
    expect(r2.outcome).toBe("retire");
  });

  it("blocks targeting of aspiring freelancers and job seekers", () => {
    const r = evaluateSellerRule("audience", subject("Hire an SEO freelancer", { targeting: { intents: ["buyers_of_services"], descriptors: ["aspiring freelancers", "remote jobs"], sellerOnly: false, expansion: { lookalike: false, broadMatch: false, interestExpansion: false } } }));
    expect(r.outcome).toBe("retire");
  });

  describe("seller-only campaigns (Seller Plus, seller advertising)", () => {
    const sp = (t: Partial<NonNullable<SellerRuleSubject["targeting"]>>, recipients?: SellerRuleSubject["recipients"]): SellerRuleSubject => ({
      objective: "existing_seller_monetization",
      products: ["seller_plus"],
      creative: { text: "Seller Plus gives your existing services more visibility", ctas: [{ type: "upgrade_seller_plus", text: "See Seller Plus" }], links: [] },
      targeting: { intents: ["existing_sellers"], descriptors: [], sellerOnly: true, sellerVerification: { source: "first_party_seller_record", allMembersVerified: true, verifiedAt: "2026-12-19" }, expansion: { lookalike: false, broadMatch: false, interestExpansion: false }, ...t },
      recipients,
    });
    it("runs only for verified existing sellers", () => {
      expect(evaluateSellerRule("audience", sp({})).outcome).toBe("pass");
      expect(evaluateSellerRule("send", sp({}, [{ id: "c1", sellerStatus: "verified_existing_seller" }])).outcome).toBe("pass");
    });
    it("is skipped when seller status cannot be verified", () => {
      expect(evaluateSellerRule("audience", sp({ sellerVerification: { source: "none", allMembersVerified: false } })).outcome).toBe("skip");
      expect(evaluateSellerRule("send", sp({}, [{ id: "c1", sellerStatus: "unknown" }])).outcome).toBe("skip");
    });
    it("is never widened", () => {
      expect(evaluateSellerRule("audience", sp({ expansion: { lookalike: true, broadMatch: false, interestExpansion: false } })).outcome).toBe("retire");
      expect(evaluateSellerRule("audience", sp({ intents: ["existing_sellers", "small_business_owners"] })).outcome).toBe("retire");
    });
  });

  it("lets a classifier add a block but never lift one", async () => {
    const blocking = { classify: async () => ({ recruits: true, reason: "invites readers to sell" }) };
    const lifting = { classify: async () => ({ recruits: false, reason: "fine" }) };
    expect((await evaluateWithClassifier("send", subject("Hire an SEO freelancer"), blocking)).outcome).toBe("retire");
    expect((await evaluateWithClassifier("send", subject("Become a seller today"), lifting)).outcome).toBe("retire");
    expect((await evaluateWithClassifier("send", subject("Hire an SEO freelancer"), { classify: async () => "unavailable" as const })).outcome).toBe("defer");
  });

  it("never counts seller registrations, recruitment leads, first listings or unclear registrations (OD-11)", () => {
    expect(isExcludedOutcome({ type: "registration", registrationType: "seller" })).toBe(true);
    expect(isExcludedOutcome({ type: "registration", registrationType: "unknown" })).toBe(true);
    expect(isExcludedOutcome({ type: "registration" })).toBe(true);
    expect(isExcludedOutcome({ type: "first_service_listing" })).toBe(true);
    expect(isExcludedOutcome({ type: "seller_recruitment_lead" })).toBe(true);
    expect(isExcludedOutcome({ type: "registration", registrationType: "buyer" })).toBe(false);
    expect(isExcludedOutcome({ type: "visit" })).toBe(false);
  });

  it("fails validation of a playbook with a recruitment step", () => {
    expect(validateNoRecruitmentSteps([{ id: "s1", description: "Invite readers to become a seller" }]).length).toBeGreaterThan(0);
    expect(validateNoRecruitmentSteps([{ id: "s1", description: "Invite readers to hire an SEO freelancer", objective: "buyer_acquisition", cta: "hire_freelancer" }])).toEqual([]);
  });

  it("checks ad headlines, ad descriptions and image alt text, not only the text (OD-10)", async () => {
    const clean = "Hire an SEO freelancer for your next audit.";
    const withCreative = (c: Partial<NonNullable<SellerRuleSubject["creative"]>>) => {
      const s = subject(clean);
      return { ...s, creative: { ...s.creative!, ...c } };
    };
    expect(evaluateSellerRule("send", subject(clean)).passed).toBe(true);
    for (const gate of ["audience", "send"] as const) {
      const h = evaluateSellerRule(gate, withCreative({ headlines: ["Hire SEO help today", "Start Selling Your Skills", "Vetted freelancers"] }));
      expect(h.passed).toBe(false);
      expect(h.violations.some((v) => v.code === "recruitment_wording" && v.detail.startsWith("headline1"))).toBe(true);
      expect(evaluateSellerRule(gate, withCreative({ descriptions: ["Become a seller on Legiit and start earning today"] })).passed).toBe(false);
      expect(evaluateSellerRule(gate, withCreative({ altText: "Banner: sell your skills to thousands of buyers" })).passed).toBe(false);
    }
    // Buyer ad copy that mentions freelancers stays eligible.
    expect(evaluateSellerRule("send", withCreative({ headlines: ["Hire an SEO Freelancer", "Vetted SEO Pros", "Order in Minutes"], descriptions: ["Browse SEO services from vetted freelancers."], altText: "A buyer comparing SEO services" })).passed).toBe(true);
    // The second check reads the same surfaces.
    let seen = "";
    const reader = { classify: async (i: { text: string }) => ((seen = i.text), { recruits: false, reason: "" }) };
    await evaluateWithClassifier("send", withCreative({ headlines: ["Hire SEO help"], descriptions: ["Audits from vetted pros"], altText: "Checklist image" }), reader);
    expect(seen).toContain("Hire SEO help");
    expect(seen).toContain("Audits from vetted pros");
    expect(seen).toContain("Checklist image");
  });

  it("routes inbound questions about selling to staff", () => {
    expect(isInboundSellingQuestion("How do I become a seller on Legiit?")).toBe(true);
    expect(isInboundSellingQuestion("How do I hire someone for SEO?")).toBe(false);
  });
});
