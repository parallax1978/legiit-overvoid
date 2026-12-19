import { describe, expect, it } from "vitest";
import { complianceFooter, countryOf, evaluateContact, firstPartyEligibility, CONTACT_RULES } from "./contact-eligibility";
import { PRESS_REQUESTS, WEB_PROSPECTS } from "../../families/sources";

const US = "Resources for agencies. 1200 Main Street, Austin, TX 78701";
const UK_LTD = "Resources for agencies. Smith Marketing Ltd, registered in England, company number 01234567. 4 High Street, London SW1A 1AA";

describe("where the recipient is", () => {
  it("reads a country-code domain first, then exactly one country's postal address", () => {
    expect(countryOf("https://agency.example.co.uk/x", US).country).toBe("GB");
    expect(countryOf("https://seo.example.de/x", "").country).toBe("DE");
    expect(countryOf("https://blog.example/x", US).country).toBe("US");
    expect(countryOf("https://blog.example/x", "Office: 4 High Street, London SW1A 1AA").country).toBe("GB");
    expect(countryOf("https://blog.example/x", "Level 2, Sydney NSW 2000, Australia").country).toBe("AU");
  });
  it("leaves the location unknown with no evidence or with conflicting evidence", () => {
    expect(countryOf("https://blog.example/x", "We help agencies.").country).toBeNull();
    const both = countryOf("https://blog.example/x", `${US}. London office: 4 High Street, London SW1A 1AA`);
    expect(both.country).toBeNull();
    expect(both.basis).toMatch(/several countries/);
    expect(countryOf("not a url", US).country).toBeNull();
  });
});

describe("whether a first business email may go to a published address", () => {
  it("US: eligible when the message concerns the recipient's own site; carries every CAN-SPAM line", () => {
    const e = evaluateContact({ address: "editor@blog.example", pageUrl: "https://blog.example/r", pageText: US, relevantToRecipientsWork: true });
    expect(e.status).toBe("eligible");
    expect(e.rule).toBe("us-can-spam");
    expect(e.requirements).toEqual(expect.arrayContaining(["advertisement_identification", "opt_out_notice", "sender_postal_address", "working_reply_opt_out_30_days"]));
    expect(e.sources.length).toBeGreaterThan(0);
    expect(evaluateContact({ address: "editor@blog.example", pageUrl: "https://blog.example/r", pageText: US, relevantToRecipientsWork: false }).status).toBe("unknown");
  });
  it("never uses a page that says addresses will not be given out, or one that refuses unsolicited messages", () => {
    expect(evaluateContact({ address: "editor@blog.example", pageUrl: "https://blog.example/r", pageText: `${US}. We will never sell or share your email address.`, relevantToRecipientsWork: true }).status).toBe("ineligible");
    expect(evaluateContact({ address: "editor@blog.example", pageUrl: "https://blog.example/r", pageText: `${US}. No unsolicited pitches, please.`, relevantToRecipientsWork: true }).status).toBe("ineligible");
    expect(evaluateContact({ address: "not-an-address", pageUrl: "https://blog.example/r", pageText: US, relevantToRecipientsWork: true }).status).toBe("ineligible");
  });
  it("UK: only a role address of a body corporate on its own domain", () => {
    const ok = evaluateContact({ address: "hello@smithmarketing.example.co.uk", pageUrl: "https://smithmarketing.example.co.uk/r", pageText: UK_LTD, relevantToRecipientsWork: true });
    expect(ok.status).toBe("eligible");
    expect(ok.requirements).toEqual(expect.arrayContaining(["sender_identity", "opt_out_notice"]));
    expect(ok.requirements).not.toContain("sender_postal_address");
    const named = evaluateContact({ address: "jane@smithmarketing.example.co.uk", pageUrl: "https://smithmarketing.example.co.uk/r", pageText: UK_LTD, relevantToRecipientsWork: true });
    expect(named.status).toBe("unknown");
    const soleTrader = evaluateContact({ address: "hello@smith.example.co.uk", pageUrl: "https://smith.example.co.uk/r", pageText: "Jane Smith, sole trader. London SW1A 1AA", relevantToRecipientsWork: true });
    expect(soleTrader.status).toBe("unknown");
    expect(soleTrader.reasons.join(" ")).toMatch(/body corporate/);
    const freemail = evaluateContact({ address: "hello@gmail.example", pageUrl: "https://smithmarketing.example.co.uk/r", pageText: UK_LTD, relevantToRecipientsWork: true });
    expect(freemail.status).toBe("unknown");
  });
  it("Australia: an address on the holder's own site, for a message relevant to their work", () => {
    const au = "Level 2, Sydney NSW 2000, Australia";
    expect(evaluateContact({ address: "editor@agency.example.com.au", pageUrl: "https://agency.example.com.au/r", pageText: au, relevantToRecipientsWork: true }).status).toBe("eligible");
    expect(evaluateContact({ address: "editor@other.example", pageUrl: "https://agency.example.com.au/r", pageText: au, relevantToRecipientsWork: true }).status).toBe("unknown");
    expect(evaluateContact({ address: "editor@agency.example.com.au", pageUrl: "https://agency.example.com.au/r", pageText: au, relevantToRecipientsWork: false }).status).toBe("unknown");
  });
  it("EU and Canada: rules not read from official text, so nobody there is contacted", () => {
    for (const r of CONTACT_RULES.filter((x) => x.id === "eu-eprivacy" || x.id === "ca-casl")) expect(r.status).toBe("not_verified");
    expect(evaluateContact({ address: "redaktion@seo.example.de", pageUrl: "https://seo.example.de/r", pageText: "", relevantToRecipientsWork: true }).status).toBe("unknown");
    expect(evaluateContact({ address: "editor@agency.example.ca", pageUrl: "https://agency.example.ca/r", pageText: "", relevantToRecipientsWork: true }).status).toBe("unknown");
    expect(evaluateContact({ address: "editor@blog.example", pageUrl: "https://blog.example/r", pageText: "We help agencies.", relevantToRecipientsWork: true }).status).toBe("unknown");
  });
  it("first-party records: eligible only while the record shows the person subscribed, with every verified line", () => {
    const yes = firstPartyEligibility(true, "seller segment");
    expect(yes.status).toBe("eligible");
    expect(yes.requirements).toEqual(expect.arrayContaining(["advertisement_identification", "sender_postal_address", "opt_out_notice", "sender_identity"]));
    expect(firstPartyEligibility(false, "seller segment").status).toBe("unknown");
  });
});

describe("the lines a cold message carries", () => {
  const sender = { name: "Legiit", postalAddress: "100 Example Avenue, Springfield, IL 62701, USA", replyAddress: "optout@legiit.example" };
  it("writes exactly the lines the rule requires", () => {
    const us = complianceFooter(["advertisement_identification", "opt_out_notice", "sender_postal_address"], sender);
    expect("lines" in us && us.lines).toEqual([
      "This is a business solicitation from Legiit.",
      "100 Example Avenue, Springfield, IL 62701, USA",
      'If you would rather not hear from us again, reply "unsubscribe" or write to optout@legiit.example and we will not email you again.',
    ]);
    const uk = complianceFooter(["sender_identity", "opt_out_notice"], sender);
    expect("lines" in uk && uk.lines[0]).toBe("Sent by Legiit.");
    expect("lines" in uk && uk.lines.some((l) => l.includes("Springfield"))).toBe(false);
    expect(complianceFooter([], sender)).toEqual({ lines: [] });
  });
  it("names what is missing instead of sending without it", () => {
    expect(complianceFooter(["sender_identity"], { name: null, postalAddress: null, replyAddress: null })).toEqual({ missing: "the sender's name (outreach.sender.name)" });
    const r = complianceFooter(["sender_postal_address", "advertisement_identification"], { ...sender, postalAddress: null });
    expect("missing" in r && r.missing).toMatch(/postal address/);
  });
});

describe("prospect findings carry their evaluation", () => {
  const item = (url: string, text: string, meta: Record<string, unknown>) => ({ externalId: url, observedAt: "2026-12-19T00:00:00Z", url, text, kind: "page", meta: { isResourceList: true, listExcerpt: "Places to hire", links: [], ...meta } });
  it("only published email addresses are evaluated; a contact page is not a recipient", () => {
    const fs = WEB_PROSPECTS.toFindings!([item("https://blog.example/r", US, { contact: "mailto:Editor@blog.example", contactType: "email" }), item("https://site.example/r", US, { contact: "https://site.example/contact", contactType: "contact_page" })], { id: "s", config: {} }, new Date());
    expect(fs).toHaveLength(2);
    expect(fs[0]!.meta).toMatchObject({ contact: "Editor@blog.example", contactBasis: "eligible", country: "US" });
    expect(fs[1]!.meta).toMatchObject({ contact: null, contactBasis: null });
  });
});

describe("press requests", () => {
  const observedAt = new Date("2026-12-19T09:00:00Z");
  const draft = (quote: string) => ({ kind: "request", summary: "Journalist wants agency outsourcing tips", quote, url: "gmail:thread/t1", observedAt, products: [], evidenceStrength: 0.7, freshUntil: null, meta: { buyerIntent: "unknown" }, dedupeKey: "k" });
  const item = (text: string) => ({ externalId: "t1", observedAt: observedAt.toISOString(), url: "gmail:thread/t1", text, kind: "message" });
  const cfg = { label: "press", replyDomains: ["pressplatform.example"], platform: { name: "Press Platform", aiPitchesAllowed: true, source: "https://pressplatform.example/rules", readAt: "2026-12-19" } };
  const refine = PRESS_REQUESTS.refine!;
  it("takes the reply address only from an allowlisted platform domain, and the deadline the request states", () => {
    const q = "Looking for agency owners on outsourcing SEO. Email: query-123@pressplatform.example Deadline: 2026-12-22T17:00:00Z";
    const r = refine(draft(q), item(q), { id: "src", config: cfg })!;
    expect(r.kind).toBe("press_request");
    expect(r.meta).toMatchObject({ contact: "query-123@pressplatform.example", contactBasis: "requested", aiPitches: "allowed" });
    expect(r.freshUntil?.toISOString()).toBe("2026-12-22T17:00:00.000Z");
  });
  it("an address outside the allowlist, or more than one candidate, gives no recipient", () => {
    const q = "Send tips to reporter@gmail.example";
    expect(refine(draft(q), item(q), { id: "src", config: cfg })!.meta).toMatchObject({ contact: null, contactBasis: null });
    const two = "Email a@pressplatform.example or b@pressplatform.example";
    expect(refine(draft(two), item(two), { id: "src", config: cfg })!.meta).toMatchObject({ contact: null });
  });
  it("a platform whose AI-pitch rule is not recorded as allowing them is marked so", () => {
    const q = "Email: query-9@pressplatform.example";
    expect(refine(draft(q), item(q), { id: "src", config: { ...cfg, platform: { name: "P", aiPitchesAllowed: false } } })!.meta?.aiPitches).toBe("banned");
    expect(refine(draft(q), item(q), { id: "src", config: { ...cfg, platform: undefined } })!.meta?.aiPitches).toBe("unverified");
  });
  it("other extracted kinds pass through unchanged", () => {
    const d = { ...draft("A question"), kind: "question" };
    expect(refine(d, item("A question"), { id: "src", config: cfg })).toBe(d);
  });
});
