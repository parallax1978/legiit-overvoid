/**
 * Contact eligibility for cold outreach (plan sections 3 and 15, OD-24).
 *
 * A first message to someone who has not written to Legiit goes only where the rules for the recipient's location
 * were read from official text and their conditions are met by evidence on the page the address was published on.
 * Anything else (an unknown location, a jurisdiction whose rules could not be read, a condition the page does not
 * establish) is not contacted. This module draws no legal conclusion beyond the quoted text; each rule names its
 * sources, dates and what remains uncertain.
 *
 * Rules read 2026-12-19:
 * - United States: 15 U.S.C. 7704 (govinfo.gov, 2023 edition of the US Code) and the FTC's CAN-SPAM compliance
 *   guide. No consent is required; every commercial message must identify itself as an advertisement or
 *   solicitation, carry a clear opt-out notice and a working return mechanism for at least 30 days, and the sender's
 *   valid physical postal address; opt-outs are honoured within 10 business days. 7704(b)(1)(A)(i) makes it an
 *   aggravated violation to use an address obtained by automated means from a site that says it will not give out
 *   addresses: such a page is never used.
 * - United Kingdom: PECR 2003 regulations 2, 22 and 23 (legislation.gov.uk, latest revised). The consent rule for
 *   unsolicited email applies to individual subscribers; individuals include sole traders and unincorporated bodies
 *   (non-Scottish partnerships). A corporate subscriber (a company or other body corporate) can be emailed if the
 *   sender's identity is not concealed and a valid opt-out address is given. Whether a named person's work address is
 *   an individual subscriber is not settled by the text, and UK GDPR was not read: only role addresses of
 *   organisations the page shows to be bodies corporate are eligible.
 * - Australia: Spam Act 2003 (legislation.gov.au, Compilation No. 10 of 10 March 2016, the compilation the "latest"
 *   page linked). Consent is not inferred from publication alone; it is inferred when a work or role address was
 *   conspicuously published with the holder's agreement, without a statement that they do not want unsolicited
 *   commercial messages, and the message is relevant to their work. The message must identify the sender with
 *   details valid for 30 days and carry a functional unsubscribe for 30 days; withdrawal takes effect within 5
 *   business days.
 * - European Union (Directive 2002/58/EC article 13) and Canada (CASL): the official texts could not be loaded on
 *   2026-12-19, so recipients there are not contacted until a person records the rules from official sources.
 */

export const CONTACT_RULES_READ_AT = "2026-12-19";

export type Requirement =
  | "advertisement_identification"
  | "opt_out_notice"
  | "working_reply_opt_out_30_days"
  | "sender_postal_address"
  | "sender_identity"
  | "opt_out_honoured_promptly";

export interface JurisdictionRule {
  id: string;
  countries: string[];
  status: "verified" | "not_verified";
  summary: string;
  sources: Array<{ url: string; title: string; readAt: string; note?: string }>;
  uncertainty: string;
  requirements: Requirement[];
}

const EU = ["AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE"];

export const CONTACT_RULES: JurisdictionRule[] = [
  {
    id: "us-can-spam", countries: ["US"], status: "verified",
    summary: "No consent required for a commercial email; identification as an advertisement, opt-out notice, a return mechanism working for 30 days and the sender's postal address are required; opt-outs honoured within 10 business days.",
    sources: [
      { url: "https://www.govinfo.gov/content/pkg/USCODE-2023-title15/html/USCODE-2023-title15-chap103-sec7704.htm", title: "15 U.S.C. 7704 (2023 edition)", readAt: CONTACT_RULES_READ_AT },
      { url: "https://www.ftc.gov/business-guidance/resources/can-spam-act-compliance-guide-business", title: "FTC, CAN-SPAM Act: A Compliance Guide for Business", readAt: CONTACT_RULES_READ_AT, note: "\"The law makes no exception for business-to-business email.\"" },
    ],
    uncertainty: "Read from the 2023 edition of the US Code; later amendments and state laws were not read.",
    requirements: ["advertisement_identification", "opt_out_notice", "working_reply_opt_out_30_days", "sender_postal_address", "opt_out_honoured_promptly"],
  },
  {
    id: "uk-pecr", countries: ["GB"], status: "verified",
    summary: "Regulation 22's consent rule covers individual subscribers only; a corporate subscriber may be emailed with the sender identified and a valid opt-out address (regulation 23).",
    sources: [
      { url: "https://www.legislation.gov.uk/uksi/2003/2426/regulation/22", title: "PECR 2003 regulation 22", readAt: CONTACT_RULES_READ_AT },
      { url: "https://www.legislation.gov.uk/uksi/2003/2426/regulation/23", title: "PECR 2003 regulation 23", readAt: CONTACT_RULES_READ_AT },
      { url: "https://www.legislation.gov.uk/uksi/2003/2426/regulation/2", title: "PECR 2003 regulation 2 (individual, corporate subscriber)", readAt: CONTACT_RULES_READ_AT },
    ],
    uncertainty: "Whether a named person's work address is an individual subscriber is not settled by the text; UK GDPR and ICO guidance were not read. Only role addresses of evidenced bodies corporate are used.",
    requirements: ["sender_identity", "opt_out_notice", "opt_out_honoured_promptly"],
  },
  {
    id: "au-spam-act", countries: ["AU"], status: "verified",
    summary: "Consent is inferred from a conspicuously published work or role address only when the publication does not refuse unsolicited messages and the message is relevant to the holder's work; sender identification and a functional unsubscribe are required.",
    sources: [
      { url: "https://www.legislation.gov.au/C2004A01214/latest/text", title: "Spam Act 2003, Schedule 2 clause 4 and 6, sections 16 to 18 (Compilation No. 10, 10 March 2016)", readAt: CONTACT_RULES_READ_AT },
    ],
    uncertainty: "Read from the compilation the legislation register's latest page linked (10 March 2016).",
    requirements: ["sender_identity", "opt_out_notice", "working_reply_opt_out_30_days", "opt_out_honoured_promptly"],
  },
  {
    id: "eu-eprivacy", countries: EU, status: "not_verified",
    summary: "Directive 2002/58/EC article 13 and the member states' rules for legal persons could not be read from official text.",
    sources: [{ url: "https://eur-lex.europa.eu/eli/dir/2002/58/oj/eng", title: "Directive 2002/58/EC (not loaded: empty response)", readAt: CONTACT_RULES_READ_AT }],
    uncertainty: "Not read.", requirements: [],
  },
  {
    id: "ca-casl", countries: ["CA"], status: "not_verified",
    summary: "CASL (S.C. 2010, c. 23) could not be read from official text.",
    sources: [{ url: "https://laws.justice.gc.ca/eng/acts/E-1.6/FullText.html", title: "CASL (not loaded: HTTP 403)", readAt: CONTACT_RULES_READ_AT }],
    uncertainty: "Not read.", requirements: [],
  },
];

const US_STATES = "AL|AK|AZ|AR|CA|CO|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY";
const ADDRESS_PATTERNS: Array<{ country: string; re: RegExp; also?: RegExp }> = [
  { country: "US", re: new RegExp(`\\b[A-Z][A-Za-z .'-]{1,30},\\s*(${US_STATES})\\s+\\d{5}(?:-\\d{4})?\\b`) },
  { country: "GB", re: /\b[A-Z]{1,2}\d[A-Z\d]?\s+\d[A-Z]{2}\b/, also: /\b(United Kingdom|England|Scotland|Wales|Northern Ireland|London)\b/ },
  { country: "AU", re: /\b(NSW|VIC|QLD|WA|SA|TAS|ACT|NT)\s+\d{4}\b/, also: /\bAustralia\b/ },
  { country: "CA", re: /\b[A-Z]\d[A-Z]\s?\d[A-Z]\d\b/, also: /\bCanada\b/ },
];
const CC_TLDS: Record<string, string> = { uk: "GB", au: "AU", ca: "CA", us: "US", ...Object.fromEntries(EU.map((c) => [c.toLowerCase(), c])) };

/**
 * Where the recipient is, from evidence only: a country-code domain, else exactly one country's postal-address form
 * on the page. Several countries, or none, read as unknown.
 */
export function countryOf(pageUrl: string, pageText: string): { country: string | null; basis: string } {
  let host = "";
  try {
    host = new URL(pageUrl).hostname.toLowerCase();
  } catch {
    return { country: null, basis: "no valid page URL" };
  }
  const tld = host.split(".").pop() ?? "";
  if (CC_TLDS[tld]) return { country: CC_TLDS[tld]!, basis: `country-code domain .${tld}` };
  const found = ADDRESS_PATTERNS.filter((p) => p.re.test(pageText) && (!p.also || p.also.test(pageText))).map((p) => p.country);
  const unique = [...new Set(found)];
  if (unique.length === 1) return { country: unique[0]!, basis: `a ${unique[0]} postal address on the page` };
  if (unique.length > 1) return { country: null, basis: `postal addresses from several countries on the page (${unique.join(", ")})` };
  return { country: null, basis: "no country-code domain and no postal address on the page" };
}

/** Role addresses: an office or function, not a named person. */
const ROLE_LOCALS = /^(info|hello|hi|contact|enquiries|inquiries|office|team|admin|editor|editors|editorial|press|media|news|newsroom|pr|marketing|partners|partnerships|partner|sales|business|bizdev|advertise|advertising|sponsor|sponsorships|collab|collaborations|submissions|submit|guestpost|guest|writeforus|content|support|help|studio|general|mail)([._+-].*)?$/i;
const BODY_CORPORATE = /\b(Ltd\.?|Limited|PLC|plc|LLP|Company (No\.?|number|registration)|Registered in (England|Scotland|Wales|Northern Ireland))\b/;
const REFUSES_UNSOLICITED = /\b(no|do not|don't|we do not want|not accept)\b[^.]{0,40}\b(unsolicited|cold|marketing|promotional|commercial|sales)\b[^.]{0,30}\b(e-?mails?|messages?|pitches?|solicitations?|enquiries)\b|\bno (unsolicited|solicitations|cold (e-?mails?|pitches))\b/i;
const NO_TRANSFER_NOTICE = /\b(will not|won't|do not|don't|never)\b[^.]{0,30}\b(give|sell|share|transfer|rent|disclose)\b[^.]{0,40}\b(e-?mail )?(address(es)?|contact details)\b/i;

/** The words by which a page refuses unsolicited messages or says its addresses are not given out, or null. */
export const refusalIn = (text: string): string | null => (NO_TRANSFER_NOTICE.exec(text) ?? REFUSES_UNSOLICITED.exec(text))?.[0] ?? null;

export interface ContactEvidence {
  address: string;
  /** The page the address was published on (final URL after redirects). */
  pageUrl: string;
  pageText: string;
  /** The message is about the recipient's own site or work (a resource page, a contribution invitation, a mention). */
  relevantToRecipientsWork: boolean;
  /**
   * A location the recipient declared themselves on the platform that published the address (a YouTube channel's
   * country), with where it was read. Used only when the page shows none (no country-code domain, no postal address).
   */
  declaredCountry?: { country: string; basis: string } | null;
}

export interface ContactEligibility {
  status: "eligible" | "ineligible" | "unknown";
  country: string | null;
  countryBasis: string;
  rule: string | null;
  reasons: string[];
  requirements: Requirement[];
  sources: JurisdictionRule["sources"];
  checkedAt?: string;
}

export function ruleFor(country: string | null): JurisdictionRule | null {
  return country ? CONTACT_RULES.find((r) => r.countries.includes(country)) ?? null : null;
}

/** Whether a first, unsolicited business message may go to this published address, and what it must then carry. */
export function evaluateContact(e: ContactEvidence): ContactEligibility {
  const address = e.address.trim().toLowerCase().replace(/^mailto:/, "");
  const found = countryOf(e.pageUrl, e.pageText);
  const declared = e.declaredCountry && /^[A-Z]{2}$/.test(e.declaredCountry.country) ? e.declaredCountry : null;
  const where = found.country === null && declared && !/several countries/.test(found.basis) ? { country: declared.country, basis: declared.basis } : found;
  const base = { country: where.country, countryBasis: where.basis };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) return { ...base, status: "ineligible", rule: null, reasons: ["not an email address"], requirements: [], sources: [] };
  // A page that says the operator will not give out addresses is never used (15 U.S.C. 7704(b)(1)(A)(i)); a page
  // that refuses unsolicited messages is respected wherever the recipient is.
  if (NO_TRANSFER_NOTICE.test(e.pageText)) return { ...base, status: "ineligible", rule: null, reasons: ["the page says addresses will not be given out"], requirements: [], sources: [] };
  if (REFUSES_UNSOLICITED.test(e.pageText)) return { ...base, status: "ineligible", rule: null, reasons: ["the page refuses unsolicited messages"], requirements: [], sources: [] };
  const rule = ruleFor(where.country);
  if (!rule) return { ...base, status: "unknown", rule: null, reasons: [where.country ? `no rules recorded for ${where.country}` : `recipient location unknown: ${where.basis}`], requirements: [], sources: [] };
  if (rule.status !== "verified") return { ...base, status: "unknown", rule: rule.id, reasons: [`the rules for ${where.country} could not be read from official text`], requirements: [], sources: rule.sources };
  const local = address.split("@")[0]!;
  const domain = address.split("@")[1]!;
  let host = "";
  try {
    host = new URL(e.pageUrl).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    /* handled by the domain check */
  }
  const ownSite = !!host && (domain === host || host.endsWith(`.${domain}`) || domain.endsWith(`.${host}`));
  const reasons: string[] = [];
  if (rule.id === "uk-pecr") {
    if (!ROLE_LOCALS.test(local)) reasons.push("not a role address: whether a named person's address is an individual subscriber is not settled");
    if (!BODY_CORPORATE.test(e.pageText)) reasons.push("the page does not show a body corporate (a sole trader or partnership is an individual subscriber)");
    if (!ownSite) reasons.push("the address is not on the organisation's own domain");
  }
  if (rule.id === "au-spam-act") {
    if (!ownSite) reasons.push("not shown to be published on the holder's own site with their agreement");
    if (!e.relevantToRecipientsWork) reasons.push("the message is not relevant to the holder's work");
  }
  if (rule.id === "us-can-spam" && !e.relevantToRecipientsWork) reasons.push("the message is not about the recipient's own site or work");
  return { ...base, status: reasons.length ? "unknown" : "eligible", rule: rule.id, reasons, requirements: rule.requirements, sources: rule.sources };
}

/**
 * A contact taken from Legiit's own first-party record (for example the existing-seller segment of Legiit's email
 * list). Its location is not known from a page, so it carries every requirement of every verified rule, and it is
 * eligible only while the record shows the person subscribed; otherwise it stays unknown and is not contacted.
 */
export function firstPartyEligibility(subscribed: boolean, record: string): ContactEligibility {
  const verified = CONTACT_RULES.filter((r) => r.status === "verified");
  const requirements = [...new Set(verified.flatMap((r) => r.requirements))];
  return {
    status: subscribed ? "eligible" : "unknown",
    country: null,
    countryBasis: `first-party record (${record})`,
    rule: "first_party_subscription",
    reasons: subscribed ? [] : ["the first-party record does not show the person subscribed"],
    requirements,
    sources: verified.flatMap((r) => r.sources),
  };
}

export interface SenderIdentity {
  name: string | null;
  postalAddress: string | null;
  replyAddress: string | null;
}

/**
 * The compliance lines a cold message carries for the requirements that apply, in code (never left to the model).
 * Returns the lines, or the requirement that cannot be met with the recorded sender identity.
 */
export function complianceFooter(reqs: Requirement[], s: SenderIdentity): { lines: string[] } | { missing: string } {
  if (!reqs.length) return { lines: [] };
  if (!s.name) return { missing: "the sender's name (outreach.sender.name)" };
  if (reqs.includes("sender_postal_address") && !s.postalAddress) return { missing: "the sender's valid physical postal address (outreach.sender.postalAddress)" };
  const lines: string[] = [];
  lines.push(reqs.includes("advertisement_identification") ? `This is a business solicitation from ${s.name}.` : `Sent by ${s.name}.`);
  if (reqs.includes("sender_postal_address")) lines.push(s.postalAddress!);
  if (reqs.includes("opt_out_notice")) lines.push(`If you would rather not hear from us again, reply "unsubscribe"${s.replyAddress ? ` or write to ${s.replyAddress}` : ""} and we will not email you again.`);
  return { lines };
}
