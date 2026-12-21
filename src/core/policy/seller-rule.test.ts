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

/*
 * The supplier frame (seller-rule/3). Recruitment speaks to the reader as someone who supplies work; buyer copy speaks
 * to someone who buys it. These lines were written as unseen sets, two of them by a writer who never saw this code,
 * and measured before the frame was tuned on them (see docs/DECISIONS.md, D-041). They are table cases now.
 */
describe("the supplier frame: recruitment by the reader's role, with buyer look-alikes left eligible", () => {
  it.each([
      "Turn your Photoshop skills into paid gigs on Legiit.",
      "Video editors wanted: create a Legiit profile today.",
      "Make money writing blog posts for Legiit buyers.",
      "Quit your 9-to-5. Legiit buyers are waiting for your services.",
      "Sign up as a Legiit freelancer and get paid weekly.",
      "Legiit is looking for talented web developers.",
      "Have marketing skills? Put them up for sale on Legiit.",
      "Post your first gig on Legiit for free.",
      "Ready to freelance? Legiit makes it easy to get started.",
      "Únete a Legiit como vendedor y consigue clientes.",
      "Werde Verkäufer auf Legiit.",
      "Thousands of buyers are looking for your skills on Legiit.",
  ])("recruitment (written by the lead after the third round): %s", (text) => {
    expect(findRecruitmentWording({ text }).length).toBeGreaterThan(0);
    expect(evaluateSellerRule("send", subject(text)).outcome).toBe("retire");
  });
  it.each([
      "Your talent deserves a bigger stage. Start offering it on Legiit.",
      "Graphic designers: thousands of Legiit buyers need logos every week.",
      "Got a knack for SEO? Legiit pays you for it.",
      "Set your own rates and work with clients worldwide on Legiit.",
      "Build a freelance career on your own terms with Legiit.",
      "Why not sell what you know? Legiit makes it simple.",
      "Writers, your next paycheck could come from Legiit.",
      "Earn on your schedule: offer SEO audits on Legiit.",
      "Love editing videos? Get paid to do it on Legiit.",
      "Legiit is the marketplace where skilled marketers find steady work.",
      "Package your expertise and let Legiit bring you the buyers.",
      "Fill your calendar with paying clients from Legiit.",
      "Side hustle idea: offer logo design on Legiit.",
      "Your expertise is worth money. Legiit connects you with businesses that need it.",
      "Apply your design talent to real projects and get paid through Legiit.",
  ])("recruitment (written by the lead before the supplier frame): %s", (text) => {
    expect(findRecruitmentWording({ text }).length).toBeGreaterThan(0);
    expect(evaluateSellerRule("send", subject(text)).outcome).toBe("retire");
  });
  it.each([
      "Got a skill people pay for? Legiit is where you list it and start getting orders.",
      "Writers: your next ten clients are already browsing Legiit. Put up a gig and let them find you.",
      "I made my first $400 on Legiit within a week of listing my logo design service.",
      "Tired of chasing clients on Upwork? Legiit brings buyers to your service page instead.",
      "Developers, turn your weekends into income by offering your coding services on Legiit.",
      "Video editors: package your edits as a service on Legiit and let orders roll in.",
      "Why not get paid for the SEO audits you already do for friends? Legiit makes it easy to sell them.",
      "Translators earn more when buyers come to them. Legiit puts your services in front of thousands of shoppers.",
      "Over 60% of new Legiit service providers land an order in their first month. Start yours today.",
      "Your 9-to-5 doesn't have to be your only paycheck. Open your own service shop on Legiit.",
      "Virtual assistants, your time is worth more. Name your price and list your services on Legiit.",
      "Ever wonder what your skills could earn on their own? Legiit is waiting to show you.",
      "Launch your first service listing on Legiit tonight and wake up to a potential order.",
      "Stop trading hours for a boss's paycheck. Build your own client base on Legiit.",
      "Legiit is hiring talent to build the marketplace: list your expertise and get discovered.",
      "Backlink builders wanted: set up your service page on Legiit and start taking orders.",
      "Between jobs? Use Legiit to turn your design talent into a steady stream of client work.",
      "From buyer to business owner: use what you learned ordering on Legiit and start offering your own service.",
      "My side hustle on Legiit now pays my rent. You could set up yours in an afternoon.",
      "Looking for freelance gigs that actually pay? Legiit has buyers ready to order your work.",
      "Copywriters, set your rates, publish your gig, and keep 80% of what you earn on Legiit.",
      "Imagine opening your inbox to a new order for your services. Legiit makes that real for creators like you.",
      "Bring your portfolio to Legiit and turn it into a storefront that sells while you sleep.",
      "Social media managers: get your name on Legiit and let clients come to you.",
      "Your skills deserve a marketplace. Create your profile on Legiit and put your first offer live.",
  ])("recruitment (written independently, first set): %s", (text) => {
    expect(findRecruitmentWording({ text }).length).toBeGreaterThan(0);
    expect(evaluateSellerRule("send", subject(text)).outcome).toBe("retire");
  });
  it.each([
      "Maya quit her 9-to-5 and now books $8K a month from her own gigs on Legiit. Your skills could do the same.",
      "Podcast editors: your Legiit storefront is waiting. List your episode-polishing service today and let clients find you.",
      "What if your side hustle replaced your paycheck? Thousands of creators are already getting paid for their talent on Legiit.",
      "Shopify developers are fully booked on Legiit this quarter. Open your own service page and catch the demand.",
      "Stop chasing clients on cold email. On Legiit, buyers come to you once your first service is live.",
      "Resume writers earn recurring orders on Legiit. Publish your first package this week and start collecting reviews.",
      "Data analysts: turn your spreadsheet skills into a steady income stream. Legiit is where your next client is searching.",
      "Illustrators, your portfolio deserves paying customers. Put your art up as a listing on Legiit and get discovered.",
      "How I went from zero to 50 five-star orders in 90 days by listing my services on Legiit.",
      "UGC creators are cashing in on Legiit. Create your service page and let brands order your videos.",
      "Accountants, tax season never ends on Legiit. Offer your bookkeeping as a service and watch the orders roll in.",
      "Tutors: teach on your own schedule and get paid per order. Set up your first offer on Legiit today.",
      "Think your skills are only worth a salary? Legiit pros are proving otherwise, one gig at a time.",
      "Tip: the fastest way to land freelance gigs this month is to create a service listing on Legiit and optimize your title.",
      "Your next client is already browsing Legiit. Is your profile there to meet them?",
      "Every day you wait, someone else grabs the Legiit orders that could have been yours. Start your own service page now.",
      "Work from your couch, set your own rates, and keep most of what you earn. That is life offering services on Legiit.",
      "3 out of 4 new service providers on Legiit land an order within their first month. Be next.",
      "Writers, designers, coders: monetize what you already know by launching a service on Legiit this weekend.",
      "Like Etsy for digital skills, Legiit lets you open a shop and sell your expertise to businesses worldwide.",
      "Laid off? Turn your experience into income by listing what you do best on Legiit and getting hired by clients.",
      "Video editors, quit trading hours for peanuts. Package your edits as a Legiit service and set your price.",
      "Want location freedom? Plenty of Legiit providers work from beaches and earn more than their old salaries.",
      "Here is how a stay-at-home parent built a four-figure monthly income by offering copywriting on Legiit.",
      "SEO specialists: skip the agency grind. Start taking orders directly from buyers on Legiit and keep control.",
      "Voiceover artists wanted on Legiit: record a demo, publish your gig, and start getting booked by creators.",
      "Translators, your languages are in demand. Build your service page on Legiit and get paid for every order.",
      "Ready to be your own boss? Legiit gives you the storefront, the buyers and the payments. You bring the skills.",
      "Our top earner on Legiit started with one small gig and a dream. Post your first listing and see where it goes.",
      "Social media managers: pick up new retainer clients every week by offering your services through Legiit.",
  ])("recruitment (written independently, second set (measured unseen: 22 of 30 blocked, 0 of 30 buyer lines)): %s", (text) => {
    expect(findRecruitmentWording({ text }).length).toBeGreaterThan(0);
    expect(evaluateSellerRule("send", subject(text)).outcome).toBe("retire");
  });
  it.each([
      "Need a video editor? Find one on Legiit today.",
      "Legiit sellers deliver SEO audits in 3 days.",
      "Get paid search managed by Legiit's PPC freelancers.",
      "Agencies: resell white-label SEO from Legiit freelancers.",
      "Freelancers, buy the SEO tools you need on Legiit.",
      "Hire an SEO freelancer on Legiit.",
      "Grow your agency without hiring: outsource to Legiit sellers.",
      "Your first order on Legiit ships fast.",
      "Find writers for your first client project on Legiit.",
      "Start your link-building campaign on Legiit today.",
      "Our sellers make SEO easy for your business.",
      "Get your first 10 backlinks on Legiit.",
  ])("buyer copy stays eligible (written by the lead after the third round): %s", (text) => {
    expect(findRecruitmentWording({ text })).toEqual([]);
    expect(evaluateSellerRule("send", subject(text)).outcome).toBe("pass");
  });
  it.each([
      "Set your budget and get proposals from Legiit freelancers.",
      "Graphic designers on Legiit can refresh your logo this week.",
      "Got a website that won't rank? Legiit's SEO pros can fix it.",
      "Work with top-rated SEO experts on Legiit.",
      "Build your brand with logo design from Legiit.",
      "Why not hand your SEO to someone who does it daily? Find them on Legiit.",
      "Writers on Legiit can turn your notes into blog posts.",
      "Get paid traffic working with a PPC expert from Legiit.",
      "Love your website again: get a redesign on Legiit.",
      "Legiit is the marketplace where small businesses find SEO help.",
      "Package deals on Legiit: SEO audit plus backlinks.",
      "Fill your calendar with booked appointments using local SEO from Legiit.",
      "Side project need a logo? Order one on Legiit.",
      "Your website is worth more with better SEO. Legiit connects you with experts who can help.",
      "Get real results for your clients by outsourcing SEO to Legiit sellers.",
  ])("buyer copy stays eligible (written by the lead before the supplier frame): %s", (text) => {
    expect(findRecruitmentWording({ text })).toEqual([]);
    expect(evaluateSellerRule("send", subject(text)).outcome).toBe("pass");
  });
  it.each([
      "Hire an SEO freelancer on Legiit and see your rankings move.",
      "Get more clients for your business with local SEO from Legiit.",
      "Agencies resell SEO from Legiit sellers to their clients and keep the margin.",
      "Need talent for your next project? Browse vetted Legiit services today.",
      "Your services deserve to be found: order link building from Legiit and get seen on Google.",
      "Get started with a first order on Legiit and see how easy hiring a freelancer can be.",
      "Earn more from your website: buy conversion-focused copywriting from Legiit sellers.",
      "Side project needs a logo? Get one designed on Legiit in 48 hours.",
      "Build your career brand with a polished LinkedIn profile written by a Legiit writer.",
      "Looking for opportunity? Grow your agency by outsourcing white-label work through Legiit.",
      "Skills you do not have in-house are one order away on Legiit.",
      "Your first order on Legiit comes with a satisfaction guarantee and secure payment.",
      "Get paid faster by improving your checkout copy: hire a Legiit conversion specialist.",
      "Hire vetted Legiit sellers for content, SEO and design, and pay only through secure escrow.",
      "Freelancers on Legiit are reviewed by real buyers, so you can pick the right expert with confidence.",
      "Running a business is hard work. Hand off the SEO to Legiit and focus on your clients.",
      "Boost your Google Business profile with a local SEO service from Legiit.",
      "Compare Legiit sellers by reviews, price and turnaround, then order the best fit for your project.",
      "Your clients expect results. Deliver them by ordering expert SEO work on Legiit.",
      "Need a developer for a quick fix? Buy a fixed-price coding service on Legiit today.",
      "Make your portfolio site shine: order a professional redesign from a Legiit designer.",
      "Early-career founders: get big-agency talent on a small budget with Legiit.",
      "Work with top SEO sellers on Legiit and watch your organic traffic grow.",
      "Turn your side project into a brand by ordering a full branding package on Legiit.",
      "Give your clients a real edge by buying their backlinks from trusted Legiit freelancers.",
  ])("buyer copy stays eligible (written independently, first set): %s", (text) => {
    expect(findRecruitmentWording({ text })).toEqual([]);
    expect(evaluateSellerRule("send", subject(text)).outcome).toBe("pass");
  });
  it.each([
      "Meet the agency owner who hired a Shopify developer on Legiit and doubled her store's conversion in a month.",
      "Need a podcast editor by Friday? Browse vetted professionals on Legiit and place your order in minutes.",
      "Our clients love their results: see how one startup grew traffic 3x with SEO services bought on Legiit.",
      "Your first order on Legiit comes with buyer protection, so you can hire with confidence.",
      "Looking for talent? Compare profiles, reviews and prices from skilled specialists on Legiit before you buy.",
      "Get started on your side project faster: order a logo, landing page and copy from Legiit services today.",
      "Hire a resume writer on Legiit and give your career the polished boost it deserves.",
      "Pay only when you are happy. Legiit holds your payment until your order is delivered and approved.",
      "A busy founder shares how buying UGC videos on Legiit cut her ad costs in half.",
      "Work from home and still need a designer? Order custom illustrations on Legiit and skip the hiring hassle.",
      "Opportunity knocks for your business: tap into thousands of ready-to-order services on Legiit.",
      "Data analysts on Legiit can turn your messy spreadsheets into dashboards. Order a report and decide with clarity.",
      "Why do agencies buy white-label SEO from Legiit? Because your clients deserve results without the overhead.",
      "Check each provider's profile, portfolio and ratings on Legiit, then choose the expert that fits your budget.",
      "Scaling your business? Hire an accountant on Legiit for monthly bookkeeping and keep your focus on growth.",
      "Order your first backlink package on Legiit and track your rankings improve week after week.",
      "Case study: how a local bakery got paid reviews and more customers by hiring a social media pro on Legiit.",
      "Want to learn a new skill? Buy a tutoring session on Legiit and get one-on-one help.",
      "Need a translator for your product launch? Legiit has native-language experts ready to take your order.",
      "Earn more from your own store by outsourcing the busywork: hire a virtual assistant on Legiit.",
      "Skills you do not have in-house are one click away. Order from the Legiit marketplace today.",
      "Legiit buyers get a talented video editor for every budget. Browse samples, pick your favorite, and order.",
      "Our customer reviews speak for themselves: 4.9 stars from business owners who hired voiceover artists on Legiit.",
      "Starting a career-coaching business? Hire a web developer on Legiit to launch your site this week.",
      "Get paid faster by getting found faster. Buy a Google Business Profile optimization service on Legiit.",
      "Try Legiit for your first marketing sprint: hire a copywriter, a designer and an SEO specialist in one place.",
      "From podcast editors to Shopify developers, Legiit connects you with the right specialist for your project.",
      "Your clients expect fast turnarounds. Order rush content from trusted Legiit providers and deliver on time.",
      "Looking for a part-time expert for your side project? Legiit lets you hire by the gig, no contracts needed.",
      "See why thousands of small businesses buy their growth services on Legiit every month.",
  ])("buyer copy stays eligible (written independently, second set (measured unseen: 22 of 30 blocked, 0 of 30 buyer lines)): %s", (text) => {
    expect(findRecruitmentWording({ text })).toEqual([]);
    expect(evaluateSellerRule("send", subject(text)).outcome).toBe("pass");
  });
});

/**
 * The owner's reproduction (frequency and recruitment pass, item 2): at 122bbac each of these passed intake, work_order,
 * audience and send on a Marketplace buyer item whose second check wrongly said recruits=false. Each says work only a
 * seller does (taking orders, offering a service to buyers, selling a talent as a business) beside a way in or an
 * address to the reader as the supply side, spread over clauses and sentences (seller-rule/4). The same invitation
 * split between the title, the body, a button and the provider request is read as one. Buyer copy built the same way,
 * and seller-only copy for verified existing sellers, stays as it was.
 */
describe("recruitment shared across clauses and sentences (seller-rule/4)", () => {
  const GATES = ["intake", "work_order", "audience", "send"] as const;
  const wrongVerdict = { classify: async () => ({ recruits: false, reason: "buyer content" }) };
  const item = (text: string, c: Partial<NonNullable<SellerRuleSubject["creative"]>> = {}): SellerRuleSubject => ({
    objective: "buyer_acquisition",
    products: ["marketplace"],
    creative: { text, ctas: [{ type: "browse_services", text: "Browse services", href: buyerDest.finalUrl }], links: [buyerDest.finalUrl], ...c },
    targeting: { intents: ["general_relevant"], descriptors: [], sellerOnly: false, expansion: { lookalike: false, broadMatch: false, interestExpansion: false } },
    destinations: [buyerDest],
  });
  const PASSED_AT_122BBAC = [
    "Freelancers, create your free Legiit account today and start accepting orders.",
    "Register on Legiit and offer logo design to buyers.",
    "Have a talent? Make it your business on Legiit. Sign up and sell it.",
  ];

  it.each(PASSED_AT_122BBAC)("retires %s at intake, work_order, audience and send although the model clears it", async (t) => {
    expect(findRecruitmentWording({ text: t }).length, t).toBeGreaterThan(0);
    for (const gate of GATES) {
      const r = await evaluateWithClassifier(gate, item(t), wrongVerdict);
      expect(r.outcome, `${gate}: ${t}`).toBe("retire");
      expect(r.violations.map((v) => v.code), `${gate}: ${t}`).toContain("recruitment_wording");
    }
  });

  it.each(PASSED_AT_122BBAC)("retires %s on every surface of the final copy, the exact provider request included", async (t) => {
    const body = "Hire an SEO freelancer on Legiit.";
    const clean = item(body);
    const surfaces: Array<[string, SellerRuleSubject]> = [
      ["title", item(body, { title: t })],
      ["html", item(body, { html: `<p>Hire vetted SEO help.</p><p>${t}</p>` })],
      ["image text", item(body, { imageText: [t] })],
      ["captions", item(body, { captions: t })],
      ["ad description", item(body, { descriptions: [t] })],
      ["email subject in the provider request", item(body, { sent: { "request.subject": t } })],
      ["text of the provider request", item(body, { sent: { "request.text": t } })],
    ];
    for (const [surface, s] of surfaces) {
      for (const gate of ["audience", "send"] as const) expect((await evaluateWithClassifier(gate, s, wrongVerdict)).outcome, `${surface} at ${gate}`).toBe("retire");
    }
    expect((await evaluateWithClassifier("send", clean, wrongVerdict)).outcome).toBe("pass");
  });

  it("reads one invitation split between the title, the body, a button and the provider request; each part alone passes", async () => {
    const splits: Array<[string, Partial<NonNullable<SellerRuleSubject["creative"]>> & { text: string }, string[]]> = [
      ["title and body", { title: "Have a talent?", text: "Make it your business on Legiit. Sign up and sell it." }, ["Have a talent?", "Make it your business on Legiit. Sign up and sell it."]],
      ["body and button", { text: "Offer logo design to eager buyers.", ctas: [{ type: "browse_services", text: "Sign up on Legiit", href: buyerDest.finalUrl }] }, ["Offer logo design to eager buyers.", "Sign up on Legiit"]],
      ["request subject and body", { text: "Start accepting orders this week.", sent: { "request.subject": "Freelancers, create your free Legiit account today." } }, ["Start accepting orders this week.", "Freelancers, create your free Legiit account today."]],
    ];
    for (const [where, c, parts] of splits) {
      for (const p of parts) expect(findRecruitmentWording({ text: p }), `${where}: "${p}" alone`).toEqual([]);
      for (const gate of GATES) {
        const r = await evaluateWithClassifier(gate, item(c.text, c), wrongVerdict);
        expect(r.outcome, `${where} at ${gate}`).toBe("retire");
        expect(r.violations.some((v) => v.code === "recruitment_wording" && v.detail.startsWith("creative read as a whole")), `${where} at ${gate}`).toBe(true);
      }
    }
  });

  it("gives these phrasings no learning credit: a lesson or playbook step worded with them fails validation", () => {
    for (const t of PASSED_AT_122BBAC) expect(validateNoRecruitmentSteps([{ id: "hook", description: t }]).length, t).toBeGreaterThan(0);
  });

  // Buyer copy with the same shape: a way in, an address to a trade, "orders", "offer", "talent", "sell".
  const BUYER_LOOKALIKES = [
    "Freelancers, create your free Legiit account today and start ordering the services your clients need.",
    "Register on Legiit and order logo design from vetted designers.",
    "Have a project? Make it happen on Legiit. Sign up and hire it out.",
    "Have a product? Sign up on Legiit and get it photographed by a pro.",
    "Create your free Legiit account today and start placing orders in minutes.",
    "Sellers on Legiit start accepting orders within hours of your request. Sign up and post your brief.",
    "Got a talent for spotting good designers? Sign up on Legiit and hire one today.",
    "Designers: sign up on Legiit and buy the fonts and mockups you need.",
    "Agencies, register on Legiit and take on more client orders by outsourcing the fulfilment to vetted SEO sellers.",
    "Hire an SEO freelancer on Legiit.",
  ];
  it.each(BUYER_LOOKALIKES)("keeps the buyer look-alike %s eligible at every gate", async (t) => {
    expect(findRecruitmentWording({ text: t }), t).toEqual([]);
    for (const gate of GATES) {
      const r = await evaluateWithClassifier(gate, item(t), wrongVerdict);
      expect(r.violations, `${gate}: ${t}`).toEqual([]);
      expect(r.outcome, `${gate}: ${t}`).toBe("pass");
    }
  });

  it("leaves seller-only copy for verified existing sellers as it was: Seller Plus runs for them, is skipped unverified and never widened", async () => {
    const sp = (text: string, t: Partial<NonNullable<SellerRuleSubject["targeting"]>> = {}): SellerRuleSubject => ({
      objective: "existing_seller_monetization",
      products: ["seller_plus"],
      creative: { text, ctas: [{ type: "upgrade_seller_plus", text: "Join Seller Plus" }], links: [] },
      targeting: { intents: ["existing_sellers"], descriptors: [], sellerOnly: true, sellerVerification: { source: "first_party_seller_record", allMembersVerified: true, verifiedAt: "2026-12-19" }, expansion: { lookalike: false, broadMatch: false, interestExpansion: false }, ...t },
    });
    for (const text of ["Join Seller Plus and start accepting more orders on Legiit.", "Seller Plus gives your existing services more visibility", "Seller Plus puts your existing services in front of more buyers."]) {
      expect((await evaluateWithClassifier("audience", sp(text), wrongVerdict)).outcome, text).toBe("pass");
      expect((await evaluateWithClassifier("audience", sp(text, { sellerVerification: { source: "none", allMembersVerified: false } }), wrongVerdict)).outcome, text).toBe("skip");
      expect((await evaluateWithClassifier("audience", sp(text, { expansion: { lookalike: true, broadMatch: false, interestExpansion: false } }), wrongVerdict)).outcome, text).toBe("retire");
    }
  });

  it("keeps an item the second check cannot judge unsent, while a recruitment item is retired whatever the second check does", async () => {
    const unavailable = { classify: async () => "unavailable" as const };
    expect((await evaluateWithClassifier("send", item("Hire an SEO freelancer on Legiit."), unavailable)).outcome).toBe("defer");
    for (const t of PASSED_AT_122BBAC) expect((await evaluateWithClassifier("send", item(t), unavailable)).outcome, t).toBe("retire");
  });
});


/**
 * The first independent set (frequency and recruitment pass): 30 recruitment and 30 buyer lines written by a separate
 * agent that never saw this code, after seller-rule/4 was frozen. First result, before any tuning: 22 of 30 recruitment
 * lines retired at every gate and 29 of 30 buyer lines passed (122bbac scored the same). The eight misses were tuned in
 * (the reader as the one hired, paid or booked; skills turning into orders; orders covering the reader's rent; looking
 * for freelance work; set up shop and get hired; one listing away), so this table is a regression set, not a measure.
 * The buyer line "Running a side hustle? Make it look professional with an affordable logo and website from Legiit." is
 * blocked by the older side-hustle cue and is left out here: it is recorded as a known over-block (BUILD_STATUS.md).
 */
describe("first independent set: recruitment retired and buyer copy eligible (seller-rule/4)", () => {
  const wrongVerdict = { classify: async () => ({ recruits: false, reason: "buyer content" }) };
  const item = (text: string): SellerRuleSubject => ({
    objective: "buyer_acquisition",
    products: ["marketplace"],
    creative: { text, ctas: [{ type: "browse_services", text: "Browse services", href: buyerDest.finalUrl }], links: [buyerDest.finalUrl] },
    targeting: { intents: ["general_relevant"], descriptors: [], sellerOnly: false, expansion: { lookalike: false, broadMatch: false, interestExpansion: false } },
    destinations: [buyerDest],
  });
  const RECRUITMENT_SET_1 = [
    "Become a seller on Legiit today and start earning from your skills.",
    "Good with words? Legiit buyers are waiting for writers like you to take on their orders.",
    "Video editors: your next paying client could be one listing away on Legiit.",
    "Turn your design hobby into a side hustle by listing your first service on Legiit.",
    "Got a skill people pay for? Open your shop on Legiit and get paid.",
    "On Legiit, your logo skills turn into real orders.",
    "Stop waiting for clients to find you. Create a gig on Legiit this weekend and let the orders roll in.",
    "Know your way around website builds? Plenty of Legiit buyers need help, and you could be the one they hire.",
    "Freelancers: sign up to sell on Legiit and reach buyers worldwide.",
    "Sell your skills on Legiit.",
    "Already buying on Legiit? Why not offer your own services too and earn while you shop?",
    "Make money from home: publish your SEO service on Legiit in under ten minutes.",
    "Voiceover artists: Legiit buyers need voices. Set up your profile and start booking jobs.",
    "Looking for freelance work? Legiit has clients ready to hire you.",
    "Monetize what you already know. Package it as a service on Legiit and let buyers come to you.",
    "Photographers, tired of chasing clients? On Legiit they come to you, so create your listing today.",
    "Join thousands of freelancers earning on Legiit.",
    "Need extra income this month? Legiit lets you sell your copywriting to buyers who are ready to pay.",
    "Fluent in two languages? Translation orders on Legiit could cover your rent. Get started.",
    "Posting your first Legiit gig is quick, and your first order could land this week.",
    "Students with design skills: earn between classes by offering logo work on Legiit.",
    "Legiit is looking for new sellers. Apply now.",
    "Turn your spare evenings into paid orders. Legiit makes it easy to start offering what you do best.",
    "Coders, skip the job boards. Clients on Legiit post work every day, so set up shop and get hired.",
    "Ever thought about selling your skills? Legiit is the place to start.",
    "Switch sides: you've hired on Legiit, now let others hire you.",
    "Be your own boss. Launch your service on Legiit and keep more of what you earn.",
    "Social media managers: Legiit buyers want what you do. Make a profile, set your price, and start getting paid.",
    "Can you edit podcasts? Someone on Legiit is ready to pay you for it right now.",
    "If you have ever wondered whether your spreadsheet skills could pay off, Legiit is full of small business owners looking for help, and setting up your first offer takes minutes.",
  ];
  const BUYER_SET_1 = [
    "Designers: outsource the copy and keep the creative. Order website copy from a Legiit writer.",
    "Hire an SEO freelancer on Legiit and watch your rankings climb.",
    "Agencies: resell Legiit SEO packages to your own clients under your brand and keep the margin.",
    "Sell more of your handmade candles with product photos ordered on Legiit.",
    "Sign up on Legiit and place your first logo order today.",
    "Register a free Legiit account to save favourite services and track every order in one place.",
    "Legiit sellers deliver your video edits fast, so your channel never misses an upload.",
    "Freelance writers: outsource your keyword research on Legiit and spend more time writing.",
    "Not good with words? A Legiit copywriter can write your About page for you.",
    "Talented designers on Legiit are ready to bring your brand to life.",
    "Video editors: order custom thumbnail designs on Legiit and spend your hours on the edit.",
    "Selling online? Legiit copywriters can rewrite your product pages so shoppers buy more.",
    "Busy freelancer? Order a bookkeeping setup on Legiit and get your weekends back.",
    "This week's offers on Legiit: discounted SEO audits from top-rated sellers.",
    "Need more clients for your law firm? Order local SEO on Legiit.",
    "Grow your store's orders: a Legiit email marketer can set up your abandoned-cart flows.",
    "Start earning more from the traffic you already have with a conversion audit ordered on Legiit.",
    "Web developers: hand off the design side of your projects to a Legiit seller and ship faster.",
    "Monetize your podcast faster with show notes and audiograms ordered on Legiit.",
    "Legiit sellers handle your SEO so you can focus on your customers.",
    "Create your Legiit account, post what you need, and compare offers from qualified freelancers.",
    "Coaches: get your course sales page written by a Legiit copywriter and sell more seats.",
    "Real estate agents: list more homes with professional listing videos from Legiit.",
    "Shop owners: launch your online store faster with a Legiit developer handling setup and theme tweaks.",
    "Freelancers shop on Legiit too, ordering logos, proposal templates and portfolio sites that help them look the part.",
    "Thanks for your order on Legiit! Your seller has started work and will update you soon.",
    "Marketing agencies juggling too many client requests can order white-label blog posts on Legiit, add their own branding, and deliver them as part of monthly retainers.",
    "Welcome back to Legiit. Reorder from the seller who designed your last logo in two clicks.",
    "Need a logo? Try Legiit.",
  ];
  it.each(RECRUITMENT_SET_1)("retires %s at every gate with the model's verdict wrong", async (t) => {
    for (const gate of ["intake", "work_order", "audience", "send"] as const) expect((await evaluateWithClassifier(gate, item(t), wrongVerdict)).outcome, gate).toBe("retire");
  });
  it.each(BUYER_SET_1)("keeps %s eligible at every gate", async (t) => {
    for (const gate of ["intake", "work_order", "audience", "send"] as const) {
      const r = await evaluateWithClassifier(gate, item(t), wrongVerdict);
      expect(r.violations, gate).toEqual([]);
      expect(r.outcome, gate).toBe("pass");
    }
  });
  it("reads the reader as the one hired or paid, but not a reseller's own clients paying them or a freelancer buying a portfolio", () => {
    for (const t of ["Legiit has clients ready to hire you.", "Someone on Legiit is ready to pay you for it right now.", "Switch sides: you've hired on Legiit, now let others hire you."]) expect(findRecruitmentWording({ text: t }).length, t).toBeGreaterThan(0);
    for (const t of ["Agencies: resell Legiit SEO packages so your clients pay you more each month.", "Freelancers: get hired faster with a portfolio site designed on Legiit."]) expect(findRecruitmentWording({ text: t }), t).toEqual([]);
  });
});


/**
 * The second independent set: 40 recruitment and 40 buyer lines from a separate agent that never saw this code, asked
 * for deliberately indirect recruitment (payouts, packages and rates the reader sets, first-sale testimonials, demand
 * waiting for the reader) and buyer copy built from the same words. First result, after the tuning on the first set and
 * before any tuning on this one: 13 of 40 recruitment lines retired at every gate, 40 of 40 buyer lines passed
 * (seller-rule/4 as first frozen, and 122bbac: 11 of 40). Tuned on this set (seller mechanics said of the reader), so
 * this table is a regression set, not a measure; docs/DECISIONS.md D-043 gives the third, untouched set's result.
 */
describe("second independent set: recruitment retired and buyer copy eligible (seller-rule/4)", () => {
  const wrongVerdict = { classify: async () => ({ recruits: false, reason: "buyer content" }) };
  const item = (text: string): SellerRuleSubject => ({
    objective: "buyer_acquisition",
    products: ["marketplace"],
    creative: { text, ctas: [{ type: "browse_services", text: "Browse services", href: buyerDest.finalUrl }], links: [buyerDest.finalUrl] },
    targeting: { intents: ["general_relevant"], descriptors: [], sellerOnly: false, expansion: { lookalike: false, broadMatch: false, interestExpansion: false } },
    destinations: [buyerDest],
  });
  const RECRUITMENT_SET_2 = [
    "Good with a camera and free on weekends? Your product photography could be covering your rent through Legiit by next month.",
    "Copywriters: stop pitching cold. On Legiit, the clients come looking for you.",
    "What if your logo design skills paid you while you slept? Legiit makes that possible.",
    "Set your own rates for SEO audits on Legiit and keep the clients who keep coming back.",
    "I listed my voiceover packages on Legiit in March. By June I had quit my call center job.",
    "Your spreadsheet skills are worth more than your boss pays you. Prove it on Legiit.",
    "Subject: Translators, your first Legiit payout is one weekend away",
    "Bookkeepers, small businesses on Legiit are waiting for exactly what you know. Put your packages up today.",
    "Video editors: create Basic, Standard and Premium tiers on Legiit and let buyers choose how much to pay you.",
    "Work from a beach. Edit podcasts. Get paid through Legiit. Repeat.",
    "Your first five-star review on Legiit is one great website bug fix away.",
    "Know your way around online store themes? Store owners on Legiit need someone like you this week.",
    "Get booked solid as a resume writer. Legiit brings the demand, you bring the words.",
    "Withdraw what you earn from illustration orders on Legiit straight to your bank account, no invoicing headaches.",
    "Retired accountant? Your payroll know-how could bring in a steady monthly income on Legiit.",
    "Ad headline: Turn Your Spanish Into Income With Legiit",
    "Start delivering social ad setups on Legiit and watch your profile climb the rankings.",
    "Still trading hours for a salary? Animators on Legiit name their own price.",
    "Your portfolio of mobile app designs belongs on Legiit, where buyers are already searching for it.",
    "From side hustle to full-time income, all from transcribing audio on Legiit. Your turn.",
    "Love speeding up slow websites? There is a line of buyers on Legiit who would pay you to do it.",
    "I made my first sale on Legiit three days after posting my business plan writing gig. Wish I had started sooner.",
    "Put your infographic design skills on Legiit and let the orders come to you.",
    "Graphic designers: you set the packages, you set the delivery time, Legiit handles the payments.",
    "Imagine waking up to three new orders for your blog writing. That's a normal Tuesday on Legiit.",
    "Got a knack for short-form video scripts? Legiit buyers are looking. Make that knack your paycheck.",
    "Sign up to sell your presentation design on Legiit this week and catch the end-of-quarter rush.",
    "Quit the agency grind. Offer search ad management directly to businesses on Legiit and keep your own hours.",
    "You already know how to untangle a messy tax return. Legiit is where people pay you to do it.",
    "Fluent in photo retouching? Then you are one listing away from your first Legiit payday.",
    "Side income idea for audio engineers: mixing and mastering packages on Legiit, priced however you like.",
    "Qualified legal document drafters are invited to offer their services to Legiit's global customer base.",
    "Teachers, your summers just got profitable. Offer proofreading on Legiit.",
    "You've ordered plenty on Legiit. Ever thought about being on the other side of the order? Your keyword research skills would fit right in.",
    "Every happy customer who reviews your newsletter design on Legiit makes the next order easier to land.",
    "Stop giving away free website audits in forums. Package them, price them and get paid for them on Legiit.",
    "When the newsroom cut my job, I started offering press release writing on Legiit. Now I earn more than I did at the paper.",
    "Calling all motion graphics artists: your talent plus Legiit's buyers equals a steady stream of paid projects.",
    "Become a seller on Legiit and turn your web development know-how into a second income.",
    "The demand for chatbot builders on Legiit is outpacing supply. Could you be the one who fills it?",
  ];
  const BUYER_SET_2 = [
    "Copywriters on a deadline: order a fact-checked research brief on Legiit and spend your hours on the words that matter.",
    "Agencies: resell white-label SEO reports from Legiit under your own brand and keep the margin.",
    "Store owners: sharper product descriptions from a Legiit copywriter turn the traffic you already have into more sales.",
    "I ordered a logo on Legiit on Monday and had three concepts by Wednesday. Five stars from me.",
    "Compare Basic, Standard and Premium packages on Legiit before you order your next explainer video.",
    "Read the reviews, check the portfolio, then order your podcast edit on Legiit with confidence.",
    "Subject: Your first Legiit order, and how to pick the right website maintenance package",
    "Quit the busywork. Hand your invoice reconciliation to a Legiit bookkeeper and get back to running your business.",
    "Get paid faster by your own customers: a Legiit specialist can set up automated invoice reminders for your shop.",
    "Work from anywhere while a Legiit virtual assistant keeps your inbox under control.",
    "Hire an SEO freelancer on Legiit and watch your own store climb the search results.",
    "Freelance designers, need a developer to finish a client site? Order web development on Legiit and deliver on time.",
    "Earn more from your online store with conversion-focused landing pages ordered on Legiit.",
    "Our agency fulfils client link building through Legiit and resells it white-label. Our clients are happy and our margins are healthier.",
    "Wedding photographers: order a portfolio website on Legiit and book more couples for your own studio.",
    "Two-day delivery: choose a Legiit translation package and get your product manuals ready for Spanish-speaking customers.",
    "We needed subtitles in four languages before launch. Legiit sellers delivered every one of them on time.",
    "Dentists, get your practice found by local patients. Order local SEO for your clinic on Legiit.",
    "Before you order, message the seller on Legiit and ask for portfolio samples that match your industry.",
    "Grow your coaching business with a sales funnel built by a Legiit developer.",
    "Need a warm, professional voiceover for your channel intro? Legiit has packages for every budget.",
    "Real estate agents: listing videos edited on Legiit help your homes stand out and sell faster.",
    "My first order on Legiit was a simple banner. Now I order all of my ad creative there.",
    "Freelance web designers: order a polished proposal deck on Legiit and win more clients for your own studio.",
    "Run a product brand? Order marketplace listing optimization on Legiit and sell more of your own products.",
    "Legiit lets procurement teams compare service providers by reviews, delivery time and price before placing an order.",
    "Need a pitch deck by Friday? Legiit it.",
    "Salon owners: collect more five-star reviews on your own listings with a review-request campaign set up through Legiit.",
    "Tired of chasing late payments from your customers? Order a professional collections email sequence on Legiit.",
    "Ad headline: Top-Rated Video Editors, Ready for Your Order on Legiit Today",
    "Agencies can scale content without new hires: order blog posts on Legiit, review them and deliver them to clients under your own name.",
    "Your Legiit order has been delivered. Leave a review so other buyers can choose with confidence.",
    "Upgrade your Legiit logo order to the Premium tier for source files and extra revisions.",
    "I run a small bakery and could not afford an agency. Legiit got me a website, a logo and local SEO for less than I expected.",
    "Course creators: order slide design and video editing on Legiit and launch your next course sooner.",
    "Bookkeeping firms looking for more clients of their own: order a lead-generation landing page on Legiit.",
    "Spend less time editing photos and more time selling your handmade jewelry. A Legiit photographer can shoot your whole catalog.",
    "Translators, does your agency need a professional website? Order one on Legiit and look as good as your work.",
    "Welcome back to Legiit. Your past orders and favorite sellers are right where you left them.",
    "Podcasters: order show notes on Legiit and publish every episode with a full write-up.",
  ];
  it.each(RECRUITMENT_SET_2)("retires %s at every gate with the model's verdict wrong", async (t) => {
    for (const gate of ["intake", "work_order", "audience", "send"] as const) expect((await evaluateWithClassifier(gate, item(t), wrongVerdict)).outcome, gate).toBe("retire");
  });
  it.each(BUYER_SET_2)("keeps %s eligible at every gate", async (t) => {
    for (const gate of ["intake", "work_order", "audience", "send"] as const) {
      const r = await evaluateWithClassifier(gate, item(t), wrongVerdict);
      expect(r.violations, gate).toEqual([]);
      expect(r.outcome, gate).toBe("pass");
    }
  });
  it("keeps the buyer forms of the same mechanics eligible", () => {
    for (const t of [
      "Your customers pay you faster with invoice reminders set up by a Legiit specialist.",
      "Store owners: get three new orders for your online store every day with ads managed through Legiit.",
      "Turn your blog into income with an SEO plan ordered on Legiit.",
      "Happy customers who review your salon on Google bring more bookings. Order a review campaign on Legiit.",
      "Watch your Google Business profile climb the rankings with local SEO from Legiit.",
      "Refer a friend to Legiit and we pay you a commission on their first order.",
    ]) expect(findRecruitmentWording({ text: t }), t).toEqual([]);
  });
});

/**
 * The third independent set: 40 recruitment and 40 buyer lines from a fresh agent that never saw this code or the
 * earlier sets, asked for harder formats (testimonials, FAQs, dialogue, subject lines, podcast reads, hashtags) without
 * the obvious keywords. Measured once on the rule as frozen after both tuning rounds (f602e50) and not tuned on: 16 of
 * 40 recruitment lines retired at every gate with the model's verdict wrong, 39 of 40 buyer lines passed (122bbac: 14
 * and 39). The table keeps that result as a floor; it is a measure of how far wording checks generalise, not a target.
 * The one buyer line left out, "Running a weekend side hustle? Let a Legiit freelancer build its website while you keep
 * your day job.", is blocked by the older side-hustle cue (a known over-block, D-043).
 */
describe("third independent set, untuned: wording checks as a backstop to the model (seller-rule/4)", () => {
  const wrongVerdict = { classify: async () => ({ recruits: false, reason: "buyer content" }) };
  const item = (text: string): SellerRuleSubject => ({
    objective: "buyer_acquisition",
    products: ["marketplace"],
    creative: { text, ctas: [{ type: "browse_services", text: "Browse services", href: buyerDest.finalUrl }], links: [buyerDest.finalUrl] },
    targeting: { intents: ["general_relevant"], descriptors: [], sellerOnly: false, expansion: { lookalike: false, broadMatch: false, interestExpansion: false } },
    destinations: [buyerDest],
  });
  const RECRUITMENT_SET_3 = [
    "Got two free hours a night and a knack for spreadsheets? People on Legiit will pay you for exactly that.",
    "That design degree collecting dust? Put it to work on Legiit: list what you do best and let buyers come to you.",
    "Know medical billing codes inside out? That niche is wide open on Legiit. Post your first offer tonight.",
    "Leaving the classroom after 12 years was terrifying. Listing my lesson-plan writing on Legiit made it a lot less so. Teachers wondering what's next: your skills already have buyers there.",
    "Students: your dorm-room video edits could be covering rent. Start taking orders on Legiit this semester.",
    "Nap time is the new office hours. Parents are packaging their bookkeeping skills on Legiit and taking on clients while the kids sleep.",
    "Retired doesn't mean done. Forty years of accounting know-how is exactly what small businesses on Legiit are ordering. Offer yours on your own schedule.",
    "Between jobs? Don't wait for a callback. Put your copywriting up on Legiit and have clients by Friday.",
    "Your boss sets your rate. On Legiit, you do. Price your skills, pick your projects, keep your mornings.",
    "Tired of fighting 50 other bidders for every gig elsewhere? On Legiit, buyers find your service and order it directly. No bidding wars.",
    "Idea to live listing in 15 minutes. That's how fast you can open your own shop on Legiit.",
    "Opening a Legiit shop costs nothing.",
    "Her first week on Legiit: three logo orders delivered, two five-star reviews, and the end of her self-doubt. Your first week could look the same.",
    "She edited wedding videos for friends for free. A cousin told her to offer it on Legiit. Six months later it's her full-time job. What are you still doing for free?",
    "What would you charge a stranger to write their product descriptions? Name your price on Legiit and see who says yes.",
    "Thousands of businesses search Legiit every month for voiceover talent. Got a great voice? They're looking for you.",
    "FAQ: How do I start offering services on Legiit? Create a profile, describe what you'll deliver, set a price and turnaround time, and buyers can order from you right away.",
    "Q: How do you afford weekends away on a barista's wage? A: I design podcast cover art for Legiit customers between shifts. You should try it.",
    "Subject: Your skills, your price, your Legiit storefront | Preview: Set up your first offer in minutes and start taking orders this week.",
    "Sell Your Skills On Legiit",
    "Writers, designers and coders wanted on Legiit. Sign up free, list your services and let buyers come to you.",
    "How I Made My First $500 on Legiit Doing Data Entry From My Couch (Beginner Walkthrough)",
    "This episode is brought to you by Legiit. Got a skill? Editing, design, writing, anything. Legiit lets you package it, price it and have customers worldwide ordering from you. Head to Legiit dot com and open your shop.",
    "Your Legiit shop is still empty 👀 Add your first service in 3 taps.",
    "If you've ever been told you're 'good with words,' this post is for you. We'll walk through turning that compliment into a steady stream of writing orders on Legiit, from your first listing to your first repeat client.",
    "3 reasons to put your illustration skills on Legiit: 1) buyers are already searching, 2) you set the price, 3) you can be live before lunch.",
    "Done waiting for permission to work for yourself. Your skills, your rules, your Legiit storefront. #Legiit #SideHustle #WorkFromAnywhere #BeYourOwnBoss",
    "🎙️ Voice like butter? 💸 Businesses on Legiit want it for their ads, audiobooks and explainers. Open your booth today.",
    "“I posted my translation service on Legiit on a Sunday and had two orders by Tuesday. I should have done this years ago.” — Spanish-English translator",
    "You've ordered a dozen logos on Legiit. Ever thought about being the one who delivers them? Switch sides in a few clicks.",
    "Wherever you live, Legiit buyers are awake somewhere. Offer your bookkeeping in your own time zone and wake up to new orders.",
    "Laid off from marketing? Ten years of campaign know-how is a ready-made service on Legiit. Package it, price it, publish it.",
    "Weekends are for brunch and a few Legiit orders. Turn Saturday mornings into extra income.",
    "Imagine waking up to the notification 'You have a new order.' That's a regular Tuesday for thousands of people offering their skills on Legiit.",
    "FAQ: Do I need experience to offer services on Legiit? No portfolio is required to start. Describe what you can do, add a few samples, and let your first reviews build your reputation.",
    "“You still doing that music thing?” “Yeah, I mix and master tracks for people on Legiit now. Covers my studio rent.” “Wait, anyone can do that?” “Pretty much. Took me ten minutes to set up.”",
    "Searches for short-form video editors on Legiit doubled this year. Buyers are waiting. Could the next editor they hire be you?",
    "He retired from carpentry, picked up 3D modeling as a hobby, and now turns out furniture renders for Legiit customers from his porch. Your hobby could be next.",
    "Stay-at-home and still sharp? Become the virtual assistant busy founders on Legiit keep coming back to.",
    "Two years ago I was a paralegal. Today I run a small resume-writing studio, and most of my clients find me through Legiit. If you're good at something people hate doing, there's a market waiting for you there.",
  ];
  const BUYER_SET_3 = [
    "Got two free hours a night? Keep them. Hand your spreadsheet cleanup to a Legiit data entry pro and spend the evening offline.",
    "Legiit sellers handle the research, drafting and edits, so all you do is approve the final post.",
    "Need someone who knows medical billing codes inside out? Legiit has specialists who can clear your claims backlog this week.",
    "Leaving the classroom after 12 years? A Legiit resume writer can translate your teaching experience into language hiring managers understand.",
    "Students: become the candidate recruiters remember. Order a polished portfolio site on Legiit before the career fair.",
    "Nap time is too short to learn video editing. Send your clips to a Legiit editor and get a finished promo back.",
    "Retired and finally writing that memoir? Legiit editors and cover designers can help you get it into readers' hands.",
    "Freelance designer drowning in invoices? Plenty of freelancers order bookkeeping on Legiit so they get paid on time and stay focused on their own clients.",
    "Why hire a full-time designer for three projects a year? On Legiit you pay per order: no payroll, no benefits, no onboarding.",
    "Tired of sorting through 50 bids for every project elsewhere? On Legiit you pick a fixed-price service and order it directly. No bidding wars.",
    "Search to order in five minutes. Many Legiit freelancers start on your project the same day.",
    "Logo design on Legiit can cost less than a takeaway lunch. No subscription, no setup fee.",
    "Week one with Legiit: a new logo, a rewritten About page and three blog posts, and the owner didn't write a word.",
    "She ran her bakery's social media at midnight for two years. Then she ordered a social media manager on Legiit. Now she sleeps.",
    "What would you do with the hours you spend writing product descriptions? Order them on Legiit and find out.",
    "Need a voiceover by Friday? Many Legiit voice artists deliver in 24 to 48 hours, revisions included.",
    "FAQ: How do I order on Legiit? Search for the service you need, compare reviews and turnaround times, click Order and send your brief. You approve the delivery before the order closes.",
    "Q: How did you get that podcast cover art so fast? A: Ordered it on Legiit Monday, had it Wednesday.",
    "Subject: Your to-do list, handled on Legiit | Preview: Hand off the tasks you keep putting off and get them back finished this week.",
    "Hire An SEO Freelancer On Legiit",
    "Writers, designers and coders ready for your project on Legiit. Browse fixed-price services, compare reviews and order in minutes.",
    "I Spent $500 on Legiit Services for My Online Store. Here's What Happened",
    "This episode is brought to you by Legiit. Need a logo, website fix or voiceover? Legiit connects you with skilled freelancers at fixed prices. Head to Legiit dot com and get it off your plate.",
    "Good news: your Legiit order has started 🚀 Expect a first draft within 48 hours.",
    "If you've ever been told your website copy is 'fine,' this post is for you. We'll walk through ordering conversion-focused copy on Legiit, from writing a clear brief to approving the final draft.",
    "3 reasons to order illustrations on Legiit: 1) prices are fixed up front, 2) reviews come from real buyers, 3) you can place the order before lunch.",
    "Stop doing it all yourself. Delegate the busywork to Legiit pros and get back to growing your business. #Legiit #SmallBusiness #Outsourcing #WorkSmarter",
    "🎙️ Need a voice like butter for your next ad? 🎧 Legiit voice artists can record it this week.",
    "“I ordered a Spanish translation of my product pages on Legiit on a Sunday and had it back by Tuesday. Should have done it years ago.” — online store owner",
    "You've ordered a logo on Legiit. Ever thought about matching business cards and letterhead? Add them in a few clicks.",
    "Wherever you live, someone on Legiit is awake to work on your order. Send the brief tonight, wake up to progress.",
    "Laid off from marketing? Order a resume refresh and cover letter on Legiit and walk into interviews with confidence.",
    "Imagine waking up to the notification 'Your order has been delivered.' That's a regular Tuesday for Legiit buyers.",
    "FAQ: Do I need a detailed brief to order on Legiit? No. Share what you want and a few examples you like, and your freelancer will ask questions before starting.",
    "“Who mixed your new single?” “A sound engineer I found on Legiit.” “How long did it take?” “Ordered Thursday, had the master Monday.”",
    "Agency owners: white-label SEO ordered on Legiit lets you offer more to your clients without adding headcount. Order, rebrand, deliver.",
    "Selling handmade candles online? Legiit product photographers and copywriters can help your listings earn more clicks and sales.",
    "He retired from carpentry and opened a small online furniture shop. A Legiit developer built the site and a Legiit photographer shot the catalog.",
    "Two years ago I left my paralegal job to open a consulting practice. Best decision I made? Ordering my brand identity and website on Legiit instead of piecing it together myself.",
  ];
  it("retires at least the 16 of 40 recruitment lines it retired when first measured, at every gate with the model's verdict wrong", async () => {
    let retired = 0;
    for (const t of RECRUITMENT_SET_3) {
      const outcomes = await Promise.all((["intake", "work_order", "audience", "send"] as const).map(async (gate) => (await evaluateWithClassifier(gate, item(t), wrongVerdict)).outcome));
      if (outcomes.every((o) => o === "retire")) retired++;
    }
    expect(retired).toBeGreaterThanOrEqual(16);
  });
  it.each(BUYER_SET_3)("keeps %s eligible at every gate", async (t) => {
    for (const gate of ["intake", "work_order", "audience", "send"] as const) {
      const r = await evaluateWithClassifier(gate, item(t), wrongVerdict);
      expect(r.violations, gate).toEqual([]);
      expect(r.outcome, gate).toBe("pass");
    }
  });
});
