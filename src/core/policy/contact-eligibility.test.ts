import { describe, expect, it } from "vitest";
import { complianceFooter, countryOf, evaluateContact, firstPartyEligibility, CONTACT_RULES } from "./contact-eligibility";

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
