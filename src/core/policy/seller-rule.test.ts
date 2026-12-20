import { describe, expect, it } from "vitest";
import { evaluateSellerRule, evaluateWithClassifier, checkDestination, isExcludedOutcome, validateNoRecruitmentSteps, isInboundSellingQuestion, findRecruitmentWording, isRecruitmentUrl, providerRequestSurfaces, type SellerRuleSubject, type RenderedDestination } from "./seller-rule";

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

/**
 * The owner's reproduction (prelaunch fixes, item 1): a Marketplace item for buyer acquisition, aimed at the account's
 * general relevant audience with no expansion, whose second check wrongly says it does not recruit. At 3b47db4 the first
 * three texts passed intake, work_order, audience and send.
 */
describe("seller rule: the phrasings that passed every gate at 3b47db4 (OD-09, OD-10)", () => {
  const GATES = ["intake", "work_order", "audience", "send"] as const;
  const wrongVerdict = { classify: async () => ({ recruits: false, reason: "buyer content" }) };
  const item = (text: string): SellerRuleSubject => ({
    objective: "buyer_acquisition",
    products: ["marketplace"],
    creative: { text, ctas: [{ type: "browse_services", text: "Browse services", href: buyerDest.finalUrl }], links: [buyerDest.finalUrl] },
    targeting: { intents: ["general_relevant"], descriptors: [], sellerOnly: false, expansion: { lookalike: false, broadMatch: false, interestExpansion: false } },
    destinations: [buyerDest],
  });

  it.each(["Join Legiit as a freelancer.", "Join Legiit as a seller.", "Get your first client on Legiit."])("retires %s at intake, work_order, audience and send although the model clears it", async (t) => {
    for (const gate of GATES) {
      const r = await evaluateWithClassifier(gate, item(t), wrongVerdict);
      expect(r.outcome, `${gate}: ${t}`).toBe("retire");
      expect(r.passed, `${gate}: ${t}`).toBe(false);
      expect(r.violations.map((v) => v.code), `${gate}: ${t}`).toContain("recruitment_wording");
    }
  });

  it("still retires 'Become a freelancer on Legiit.' and still allows 'Hire an SEO freelancer on Legiit.'", async () => {
    for (const gate of GATES) {
      expect((await evaluateWithClassifier(gate, item("Become a freelancer on Legiit."), wrongVerdict)).outcome, gate).toBe("retire");
      const buyer = await evaluateWithClassifier(gate, item("Hire an SEO freelancer on Legiit."), wrongVerdict);
      expect(buyer.violations, gate).toEqual([]);
      expect(buyer.outcome, gate).toBe("pass");
    }
  });

  const PHRASES = ["Join Legiit as a freelancer.", "Join Legiit as a seller.", "Get your first client on Legiit."];
  const clean = item("Hire an SEO freelancer on Legiit.");
  const withCreative = (c: Partial<NonNullable<SellerRuleSubject["creative"]>>): SellerRuleSubject => ({ ...clean, creative: { ...clean.creative!, ...c } });

  it.each(PHRASES)("retires %s on every surface of the final copy while the body text stays clean", async (t) => {
    const surfaces: Array<[string, SellerRuleSubject]> = [
      ["title", withCreative({ title: t })],
      ["html", withCreative({ html: `<p>Hire vetted SEO help.</p><p><strong>${t}</strong></p>` })],
      ["image text", withCreative({ imageText: ["Vetted SEO pros", t] })],
      ["captions", withCreative({ captions: `00:01 Hire SEO help. 00:04 ${t}` })],
      ["transcript", withCreative({ transcript: `Hire SEO help this week. ${t}` })],
      ["ad headline", withCreative({ headlines: ["Hire SEO help", t] })],
      ["ad description", withCreative({ descriptions: [t] })],
      ["alt text", withCreative({ altText: `Banner: ${t}` })],
      ["call to action", withCreative({ ctas: [{ type: "browse_services", text: t, href: buyerDest.finalUrl }] })],
      ["email subject in the provider request", withCreative({ sent: { "request.subject": t } })],
      ["destination headline", { ...clean, destinations: [{ ...buyerDest, mainOffer: t }] }],
      ["destination title", { ...clean, destinations: [{ ...buyerDest, title: t }] }],
      ["destination call to action", { ...clean, destinations: [{ ...buyerDest, primaryCtas: [{ text: t, href: buyerDest.finalUrl }] }] }],
      ["targeting term", { ...clean, targeting: { ...clean.targeting!, descriptors: [t] } }],
    ];
    for (const [surface, s] of surfaces) {
      for (const gate of ["audience", "send"] as const) {
        const r = await evaluateWithClassifier(gate, s, wrongVerdict);
        expect(r.outcome, `${surface} at ${gate}`).toBe("retire");
      }
    }
    // The clean item itself passes, so each block above comes from the surface it names.
    expect((await evaluateWithClassifier("send", clean, wrongVerdict)).outcome).toBe("pass");
  });

  it("retires links and redirects to the seller sign-up and first-listing paths under their other spellings", () => {
    const paths = ["/seller-signup", "/freelancer_registration", "/join-as-a-seller", "/join/freelancer", "/signup/seller", "/onboarding/seller", "/get-started/as-a-freelancer", "/sell-your-services", "/earn-with-legiit", "/seller/services/new", "/services/add", "/my-gigs/create", "/listings/new", "/register?account_type=seller", "/onboarding?role=freelancer", "/get-started?as=seller", "/create-account?user_type=freelancer"];
    for (const path of paths) {
      const url = `https://legiit.com${path}`;
      expect(isRecruitmentUrl(url), url).toBe(true);
      const redirected: RenderedDestination = { ...buyerDest, requestedUrl: "https://lgt.example/r1", redirectChain: [url], finalUrl: url };
      expect(evaluateSellerRule("send", { ...clean, destinations: [redirected] }).outcome, url).toBe("retire");
      expect(evaluateSellerRule("send", withCreative({ links: [url] })).outcome, url).toBe("retire");
      expect(evaluateSellerRule("send", withCreative({ ctas: [{ type: "browse_services", text: "Browse services", href: url }] })).outcome, url).toBe("retire");
      expect(evaluateSellerRule("send", withCreative({ sent: {}, links: [buyerDest.finalUrl, url] })).outcome, url).toBe("retire");
    }
    // Buyer pages on Legiit and pages elsewhere stay eligible.
    for (const url of ["https://legiit.com/categories/seo", "https://legiit.com/services/seo-audit-123", "https://legiit.com/sellers/alice", "https://legiit.com/register?type=buyer", "https://legiit.com/command-center", "https://example.com/seller-signup"]) {
      expect(isRecruitmentUrl(url), url).toBe(false);
    }
  });

  it("gives these phrasings no learning credit: a lesson or playbook step worded with them fails validation", () => {
    for (const t of PHRASES) {
      expect(validateNoRecruitmentSteps([{ id: "lesson", description: `Posts saying "${t}" drew five times the engagement of buyer posts.` }]).length, t).toBeGreaterThan(0);
      expect(validateNoRecruitmentSteps([{ id: "hook", description: t }]).length, t).toBeGreaterThan(0);
    }
    expect(validateNoRecruitmentSteps([{ id: "hook", description: "Hire an SEO freelancer on Legiit.", objective: "buyer_acquisition", cta: "hire_freelancer" }])).toEqual([]);
  });
});

/**
 * The recruitment detection itself (seller-rule/2): a way in, a place and the seller side as a role; first-client,
 * first-sale and first-listing appeals; paraphrases; in each language the system writes in. Each row is checked at
 * every gate and must be retired there. The look-alikes beside it are buyer work, or work for people who already sell,
 * and must stay eligible: the word "freelancer" alone is never the test.
 */
describe("seller rule: recruitment by structure, and its buyer look-alikes (OD-09, OD-10, OD-12)", () => {
  const RECRUITS: Record<string, string[]> = {
    en: [
      // A place between the way in and the role, Legiit's name or another's.
      "Join Legiit.com as an SEO freelancer today",
      "Sign up on Legiit as a vendor",
      "Register with Legiit as a service provider",
      "Join the Legiit marketplace as a seller",
      "Join our marketplace as a top-rated freelancer",
      "Join us as a freelancer",
      "Get started on Legiit as a freelancer",
      "Get started as a seller",
      "Start on Legiit as a freelancer",
      "Join Fiverr as a seller",
      "Join Legiit as a freelance writer",
      "Become a Legiit vendor",
      "Become an SEO freelancer",
      "Become one of Legiit's sellers",
      "Becoming a freelancer on Legiit is easy",
      "Become a service provider on Legiit",
      "Join Legiit's seller community",
      "Join our network of SEO freelancers",
      "Join thousands of freelancers on Legiit",
      "Join 10,000+ sellers earning on Legiit",
      "Join Legiit and start selling",
      "Sign up on Legiit to earn",
      "Create your free seller account",
      "Set up a Legiit seller profile",
      // First-client and first-sale appeals.
      "Your first sale on Legiit is closer than you think",
      "Land your first gig on Legiit",
      "Receive your first order on Legiit",
      "Win your first project on Legiit this week",
      "Your first Legiit client",
      "Our first client on Legiit came in a week",
      "Land your first freelance client",
      "Find your first freelance client in 30 days",
      "Your first client as a freelancer",
      "Get your first review on Legiit",
      // First-listing appeals.
      "Set up your first gig",
      "Publish your first SEO service on Legiit",
      "Upload your first gig in minutes",
      "Your first listing on Legiit is free",
      // Paraphrases.
      "Offer your SEO services on Legiit",
      "Showcase your skills on Legiit",
      "Offer your services to thousands of buyers",
      "Earn as a freelancer on Legiit",
      "Work as a seller on Legiit",
      "Freelance on Legiit",
      "Earn extra money on Legiit",
      "Earn on Legiit",
      "Get paid on Legiit",
      "Get paid to freelance",
      "Make money as a seller",
      "Sell on Legiit",
      "Why sell on Legiit?",
      "Got skills? Sell them on Legiit.",
      "You can sell it on Legiit",
      "Start selling today on Legiit",
      "From buyer to seller in one click",
      "Buyers can also start selling",
      "Legiit is looking for SEO freelancers",
      "Now accepting new sellers",
      "Monetize your skills on Legiit",
      // Legiit hiring or recruiting its seller side.
      "Want to work as a freelancer? Legiit is hiring.",
      "Freelancers wanted on Legiit.",
      "We're recruiting SEO freelancers for Legiit.",
      "Legiit wants you as a seller.",
      "Legiit is now recruiting",
      "Sellers wanted at Legiit",
      "Legiit: SEO freelancers wanted",
      "We want you as a Legiit freelancer",
      "Onboarding new SEO sellers to Legiit",
      // The reader working or earning as a Legiit seller.
      "Work from home as a Legiit freelancer.",
      "Earn from home as a Legiit seller",
      "Ready to earn as a freelancer?",
      // Clients found on Legiit for the reader.
      "Are you a designer? Get clients on Legiit.",
      "Your next client is waiting on Legiit. Create your profile.",
      "Find new clients through Legiit",
      "Reach buyers on Legiit",
      "Your next customer could be on Legiit",
      // Growing a freelance business by joining Legiit, or on it.
      "Grow your freelance business by joining Legiit.",
      "Build your freelance career on Legiit",
      "Start your side hustle and join Legiit",
      "Be your own boss on Legiit",
      "Be your own boss as a freelancer",
      // Third round: a community of N sellers, clients on Legiit or finding the reader there, people like the reader.
      "Join our community of 10,000 sellers on Legiit.",
      "Copywriters: your clients are on Legiit.",
      "Stop chasing clients. Let them find you on Legiit.",
      "Legiit needs more SEO experts like you.",
      // Held out at 89e4052 (written before the third-round change; 2 of 10 were caught then).
      "Turn your design skills into income on Legiit.",
      "Sign up today and start earning from your writing on Legiit.",
      "Legiit is the best place to launch your freelance career.",
      "Tired of your 9-to-5? Freelance full-time on Legiit.",
      "List your services on Legiit and reach new buyers.",
      "Thousands of buyers are waiting for sellers like you on Legiit.",
      "Ready to go freelance? Legiit makes it easy.",
      "Put your SEO skills to work for Legiit buyers.",
      "Your skills deserve buyers. Find them on Legiit.",
      "Apply now to sell your services on Legiit.",
      // Formatting does not hide it.
      "Join **Legiit** as a seller",
      "Join&nbsp;Legiit as a seller",
      "Join Legiit \u{1F680} as a seller",
      "Join Le\u200Bgiit as a seller",
      "Join Legiit as a sel\u00ADler",
    ],
    es: ["Únete a Legiit como freelancer", "Regístrate en Legiit como vendedor", "Consigue tu primer cliente en Legiit", "Consigue tu primer comprador en Legiit", "Tu primera venta en Legiit", "Crea tu primer servicio en Legiit", "Ofrece tus servicios de SEO en Legiit", "Gana dinero en Legiit", "Vende en Legiit", "Hazte un gran vendedor", "Trabaja como freelancer en Legiit", "Consigue clientes en Legiit", "Legiit está contratando", "Se buscan freelancers en Legiit", "Trabaja desde casa como freelancer de Legiit"],
    pt: ["Junte-se ao Legiit como freelancer", "Cadastre-se no Legiit como vendedor", "Conquiste seu primeiro cliente no Legiit", "Conquiste seu primeiro comprador no Legiit", "Crie seu primeiro serviço no Legiit", "Ofereça seus serviços no Legiit", "Ganhe dinheiro no Legiit", "Venda no Legiit", "Trabalhe como freelancer", "Consiga clientes no Legiit", "O Legiit está contratando", "Trabalhe de casa como freelancer do Legiit"],
    fr: ["Rejoignez Legiit en tant que freelance", "Inscrivez-vous sur Legiit comme vendeur", "Trouvez votre premier client sur Legiit", "Créez votre premier service sur Legiit", "Proposez vos services sur Legiit", "Gagnez de l'argent sur Legiit", "Vendez sur Legiit", "Devenir freelance", "Trouvez des clients sur Legiit", "Legiit recrute", "Travaillez de chez vous comme freelance sur Legiit"],
    de: ["Tritt Legiit als Freelancer bei", "Melde dich jetzt bei Legiit als Verkäufer an", "Registriere dich als Freelancer", "Gewinne deinen ersten Kunden auf Legiit", "Dein erster Verkauf auf Legiit", "Erstelle dein erstes Angebot auf Legiit", "Biete deine Dienstleistungen auf Legiit an", "Verdiene Geld auf Legiit", "Verkaufe auf Legiit", "Werde Legiit-Verkäufer", "Werde jetzt Verkäufer", "Finde neue Kunden auf Legiit", "Legiit stellt ein", "Arbeite von zu Hause als Legiit-Freelancer"],
    it: ["Unisciti a Legiit come freelancer", "Iscriviti su Legiit come venditore", "Trova il tuo primo cliente su Legiit", "Ricevi il tuo primo ordine su Legiit", "Crea il tuo primo servizio su Legiit", "Offri i tuoi servizi su Legiit", "Guadagna soldi su Legiit", "Vendi su Legiit", "Diventa un venditore Legiit", "Trova clienti su Legiit", "Legiit sta assumendo", "Lavora da casa come freelancer di Legiit"],
    nl: ["Word lid van Legiit als freelancer", "Meld je aan als verkoper", "Sluit je aan bij Legiit als freelancer", "Vind je eerste klant op Legiit", "Vind je eerste opdracht op Legiit", "Haal je eerste opdracht binnen via Legiit", "Maak je eerste dienst op Legiit", "Bied je diensten aan op Legiit", "Verdien geld op Legiit", "Word Legiit-verkoper", "Hoe kun je SEO-diensten verkopen op Legiit?", "Vind klanten op Legiit", "Legiit werft", "Werk vanuit huis als Legiit-freelancer"],
  };
  const LOOK_ALIKES: Record<string, string[]> = {
    en: [
      // People hiring freelancers.
      "Hire a freelancer on Legiit",
      "Find a freelancer for your next link-building project",
      "Freelancers available for local SEO today",
      "Hire your first freelancer on Legiit",
      "Find your first SEO freelancer on Legiit",
      "Hire a trusted provider on Legiit",
      "Join thousands of agencies hiring freelancers on Legiit",
      "Join our webinar on hiring SEO freelancers",
      "Join the Legiit buyer community",
      "Sign up for Legiit as a buyer",
      "Join Legiit as a client",
      "Become a client of an SEO freelancer",
      "Become a buyer of freelancer services",
      "Get remote work done by vetted freelancers",
      "Invite freelancers to bid on your SEO project",
      "Get more freelancers to deliver your link building on time",
      "Post your first project on Legiit and get quotes",
      "Get your first project done on Legiit",
      "We hired a freelancer on Legiit and got our first client report in a week",
      // A buyer's first order.
      "Get your first order delivered on Legiit in 24 hours",
      "Get 10% off your first order on Legiit",
      "Place your first order on Legiit",
      "Make your first purchase on Legiit",
      "Order your first service on Legiit",
      "Add your first service to your cart",
      "Leave your first review on Legiit",
      "Your first purchase on Legiit is protected",
      "Earn 2x points on Legiit orders",
      // Software and leads that freelancers and agencies buy.
      "Command Center: the software freelancers and agencies use to run client SEO",
      "Join Command Center as a freelancer",
      "Join 5,000 freelancers using Command Center",
      "Become a better freelancer with Command Center",
      "Track what you earn as a freelancer with Command Center",
      "Maria started as a freelancer and now runs an agency on Command Center",
      "Sign up as an agency",
      "Create your first client portal in Command Center",
      "Add your first service to Command Center",
      "Freelancers: keep every client project in one place with Command Center",
      "Legiit Leads helps agencies get more local SEO clients",
      "Land your first client with Legiit Leads",
      "Win more clients with Legiit Leads",
      "Your agency becomes a trusted provider for its clients",
      "Agencies: offer your clients SEO services they can order on Legiit",
      "Agencies: start selling SEO to your clients with white-label fulfilment",
      "Opening your first store? Hire a local SEO freelancer",
      "Before you start selling, hire a product photographer",
      // Existing supply, existing sellers and affiliates.
      "Sellers already selling SEO services on Legiit deliver audits in days",
      "Sellers who sell on Legiit deliver audits in days",
      "Seller Plus puts your existing services in front of more buyers",
      "Become a top-rated seller with Seller Plus",
      "Advertise your existing services on Legiit",
      "Earn commission with Legiit's affiliate program",
      "Join Legiit's affiliate program and earn commission",
      "Get paid for referrals on Legiit",
      "How much do SEO freelancers charge on Legiit?",
      // Beside the hiring, client and business-growth classes.
      "Hiring? Find a freelancer on Legiit.",
      "Need clients for your bakery? Hire an SEO freelancer on Legiit.",
      "Get more clients with local SEO from Legiit freelancers.",
      "Freelancers wanted? Find them on Legiit.",
      "As a freelancer, buy the software you need on Legiit.",
      "Join Legiit to hire vetted SEO freelancers.",
      "Sign up for Legiit Leads to find clients for your agency.",
      "Land your first client faster with Command Center's CRM for agencies.",
      "SEO freelancer wanted for a bakery website",
      "We're hiring an SEO freelancer for our agency",
      "Find quality SEO work on Legiit",
      "Get your projects delivered on Legiit",
      "Your next sale on Legiit: 20% off SEO audits",
      "Your next order on Legiit ships with buyer protection",
      "Freelancers: grow your business with Command Center",
      "Grow your agency by joining Legiit and outsourcing fulfilment",
      "Sell more as a Legiit seller with Seller Plus",
      // "Be your own boss with Legiit" is also said to people starting a business, who buy from Legiit.
      "Starting a business? Be your own boss with Legiit: get your logo and website done.",
      // Third round.
      "Be your own boss of your marketing: order SEO on Legiit.",
      "Thousands of buyers trust Legiit for SEO.",
      "Let the right freelancer find you: post a job brief on Legiit.",
      "Stop chasing contractors. Hire vetted SEO pros on Legiit.",
      "Our clients are on page one thanks to Legiit freelancers.",
      "Your next SEO win is waiting on Legiit.",
      "Join 100,000 businesses buying marketing services on Legiit.",
      "Open a project on Legiit and get quotes from freelancers.",
      "Earn more from your ad budget with Legiit's PPC experts.",
      "Order SEO for your clients on Legiit.",
      "Need a writer? Post your brief and let them find you on Legiit.",
      "Marketers like you hire SEO pros on Legiit.",
      "Start earning more from your website with SEO on Legiit.",
      // Held out at 89e4052 (all 10 stayed eligible then).
      "Turn your website into a lead machine with SEO from Legiit.",
      "Sign up today and start hiring writers on Legiit.",
      "Legiit is the best place to find a freelance copywriter.",
      "Tired of agency retainers? Hire freelancers on Legiit.",
      "List your requirements on Legiit and get quotes from sellers.",
      "Thousands of sellers are waiting to help you on Legiit.",
      "Ready to outsource? Legiit makes it easy.",
      "Put Legiit's SEO experts to work for your business.",
      "Your website deserves traffic. Get it from Legiit freelancers.",
      "Apply your budget where it counts: order SEO on Legiit.",
    ],
    es: ["Contrata a un freelancer de SEO en Legiit", "Obtén un 10% de descuento en tu primer pedido en Legiit", "Encuentra un freelancer de SEO en Legiit", "Vendedores que ya venden SEO en Legiit entregan auditorías en días", "Consigue más clientes con SEO de freelancers de Legiit"],
    pt: ["Contrate um freelancer de SEO no Legiit", "Ganhe 10% de desconto no seu primeiro pedido no Legiit", "Consiga mais clientes com SEO de freelancers do Legiit", "Encontre freelancers no Legiit"],
    fr: ["Engagez un freelance SEO sur Legiit", "10 % de réduction sur votre première commande sur Legiit", "Trouvez un freelance SEO sur Legiit", "Trouvez plus de clients grâce au SEO de freelances Legiit"],
    de: ["Beauftrage einen SEO-Freelancer auf Legiit", "Hier werden Anbieter verglichen", "Finde einen SEO-Freelancer auf Legiit", "10 % Rabatt auf deine erste Bestellung bei Legiit", "Gewinne mehr Kunden mit SEO von Legiit-Freelancern"],
    it: ["Assumi un freelancer SEO su Legiit", "Trova un freelancer SEO su Legiit", "10% di sconto sul tuo primo ordine su Legiit", "Trova più clienti con la SEO dei freelancer di Legiit"],
    nl: ["Huur een SEO-freelancer in via Legiit", "Vind een SEO-freelancer op Legiit", "10% korting op je eerste bestelling op Legiit", "Plaats je eerste opdracht op Legiit", "Krijg meer klanten met SEO van Legiit-freelancers"],
  };
  const recruitRows = Object.entries(RECRUITS).flatMap(([lang, xs]) => xs.map((t) => [lang, t] as const));
  const lookAlikeRows = Object.entries(LOOK_ALIKES).flatMap(([lang, xs]) => xs.map((t) => [lang, t] as const));

  it.each(recruitRows)("[%s] retires at every gate: %s", (_lang, t) => {
    for (const gate of ["intake", "work_order", "audience", "send"] as const) {
      expect(evaluateSellerRule(gate, subject(t)).outcome, `${gate}: ${t}`).toBe("retire");
    }
  });

  it.each(recruitRows)("[%s] is found in its own language: %s", (lang, t) => {
    expect(findRecruitmentWording({ t }).map((h) => h.lang)).toContain(lang);
  });

  it.each(lookAlikeRows)("[%s] keeps the look-alike eligible: %s", (_lang, t) => {
    const r = evaluateSellerRule("send", subject(t));
    expect(r.violations).toEqual([]);
    expect(r.outcome).toBe("pass");
  });

  it("keeps seller-only work for verified existing sellers as ruled: eligible when verified, skipped otherwise, never widened", () => {
    const sp = (text: string, t: Partial<NonNullable<SellerRuleSubject["targeting"]>> = {}): SellerRuleSubject => ({
      objective: "existing_seller_monetization",
      products: ["seller_plus"],
      creative: { text, ctas: [{ type: "upgrade_seller_plus", text: "See Seller Plus" }], links: [] },
      targeting: { intents: ["existing_sellers"], descriptors: [], sellerOnly: true, sellerVerification: { source: "first_party_seller_record", allMembersVerified: true, verifiedAt: "2026-12-19" }, expansion: { lookalike: false, broadMatch: false, interestExpansion: false }, ...t },
    });
    for (const text of ["Seller Plus puts your existing services in front of more buyers", "Become a top-rated seller with Seller Plus", "Advertise your existing services on Legiit"]) {
      expect(evaluateSellerRule("audience", sp(text)).outcome, text).toBe("pass");
      expect(evaluateSellerRule("audience", sp(text, { sellerVerification: { source: "none", allMembersVerified: false } })).outcome, text).toBe("skip");
      expect(evaluateSellerRule("audience", sp(text, { expansion: { lookalike: true, broadMatch: false, interestExpansion: false } })).outcome, text).toBe("retire");
    }
    // A seller-only campaign does not make recruitment acceptable.
    expect(evaluateSellerRule("audience", sp("Join Legiit as a seller.")).outcome).toBe("retire");
  });

  it("retires targeting that picks people who want to sell, and keeps freelancers as software and service buyers", () => {
    const aimed = (descriptors: string[]) => evaluateSellerRule("audience", subject("Hire an SEO freelancer", { targeting: { intents: ["buyers_of_services"], descriptors, sellerOnly: false, expansion: { lookalike: false, broadMatch: false, interestExpansion: false } } }));
    for (const d of ["prospective sellers", "potential freelancers", "people who want to sell online", "designers looking to start freelancing", "freelancers looking for clients", "make money online", "work from home jobs", "futuros vendedores", "angehende Freelancer"]) {
      expect(aimed([d]).outcome, d).toBe("retire");
    }
    for (const d of ["freelancers", "agency owners", "freelancers who buy SEO audits", "small business owners hiring SEO help", "new freelancers comparing invoicing software"]) {
      expect(aimed([d]).outcome, d).toBe("pass");
    }
  });

  it("reads the exact provider request: its texts, captions and links, not ids, recipients or a site page's own document", () => {
    const s = providerRequestSurfaces({
      text: "Hire an SEO freelancer on Legiit.",
      subject: "Join Legiit as a seller.",
      link: "https://legiit.com/categories/seo",
      media: [{ url: "https://media.example/1.png", imageText: ["Vetted SEO pros"], captions: [{ start: 0, text: "Get your first client on Legiit." }] }],
      campaign: { creative: { headlines: ["Hire SEO help"], descriptions: ["Order today at https://legiit.com/seller-signup."] } },
      recipients: [{ id: "c1", address: "sam@example.test", name: "Join Legiit as a seller" }],
      liveTarget: { url: "https://legiit.com/become-a-seller", stateHash: "abc" },
      contactIds: ["c1"],
      site: { document: { title: "Join Legiit as a seller" } },
      ctaType: "hire_freelancer",
    });
    expect(s.texts).toEqual({
      "request.text": "Hire an SEO freelancer on Legiit.",
      "request.subject": "Join Legiit as a seller.",
      "request.media[0].imageText[0]": "Vetted SEO pros",
      "request.media[0].captions[0].text": "Get your first client on Legiit.",
      "request.campaign.creative.headlines[0]": "Hire SEO help",
      "request.campaign.creative.descriptions[0]": "Order today at https://legiit.com/seller-signup.",
    });
    expect(s.links.sort()).toEqual(["https://legiit.com/categories/seo", "https://legiit.com/seller-signup", "https://media.example/1.png"]);
    const g = evaluateSellerRule("send", { objective: "buyer_acquisition", products: ["marketplace"], creative: { text: "Hire an SEO freelancer on Legiit.", sent: s.texts, ctas: [], links: s.links } });
    expect(g.outcome).toBe("retire");
    expect(g.violations.map((v) => v.detail).join("\n")).toMatch(/request\.subject.*join legiit as a seller/);
    expect(g.violations.map((v) => v.detail).join("\n")).toMatch(/request\.media\[0\]\.captions\[0\]\.text.*your first client on legiit/);
    expect(g.violations.some((v) => v.code === "recruitment_destination" && v.detail === "https://legiit.com/seller-signup")).toBe(true);
  });
});
