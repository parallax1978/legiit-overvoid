/**
 * The permanent seller rule (OD-09 to OD-12).
 *
 * Legiit Overvoid never recruits new freelancers or sellers for Legiit. This module is the rule.
 * It is a constant, not configuration: no settings row, grant, role instruction, playbook step,
 * experiment, retry, fallback, account permission or approval can express or lift it.
 *
 * Code decides. A tool-less classifier may add a block and can never lift one.
 */
import { SELLER_ONLY_PRODUCTS, type Product, type SellerStatus } from "../types";
import { createHash } from "node:crypto";
import { canonicalJson } from "../canonical";

export const SELLER_RULE_VERSION = "seller-rule/1";

/** Closed list of objectives. There is no seller-acquisition member, so none can be selected. */
export const OBJECTIVES = [
  "buyer_acquisition",
  "buyer_return",
  "awareness",
  "product_education",
  "community_help",
  "buyer_distribution_by_existing_sellers",
  "buyer_distribution_by_affiliates",
  "existing_seller_monetization", // seller-only; verified existing sellers only
] as const;
export type Objective = (typeof OBJECTIVES)[number];

/** Closed list of call-to-action types. No member asks anyone to sell, find freelance work or list a first service. */
export const CTA_TYPES = [
  "browse_services",
  "hire_freelancer",
  "view_service",
  "view_category",
  "start_trial",
  "book_demo",
  "buy_software",
  "read_article",
  "use_tool",
  "subscribe",
  "watch_video",
  "join_event",
  "learn_more",
  "reply",
  "visit_page",
  "share_service", // existing sellers / affiliates sending buyers to existing services
  "upgrade_seller_plus", // seller-only
  "promote_existing_service", // seller-only (seller advertising)
  "none",
] as const;
export type CtaType = (typeof CTA_TYPES)[number];
const SELLER_ONLY_CTAS: ReadonlySet<CtaType> = new Set(["upgrade_seller_plus", "promote_existing_service"]);

/** Destination classes. `seller_recruitment` is always blocked; `seller_only` only for verified existing sellers. */
export type DestinationClass = "buyer" | "seller_only" | "seller_recruitment" | "neutral" | "unknown";

/** Audience intents an item may target. Closed list: job seekers and aspiring sellers are not members. */
export const AUDIENCE_INTENTS = [
  "buyers_of_services",
  "agency_owners",
  "small_business_owners",
  "marketers",
  "existing_customers",
  "software_buyers", // includes freelancers who buy software: they are customers
  "existing_sellers", // seller-only; verified first-party record required
  "affiliates",
  "partners",
  "publishers",
  "journalists",
  "creators",
  "community_members",
  "general_relevant", // an account's own relevant audience when the evidence names no narrower group
  "conversation_participants", // a reply to a person who wrote first
] as const;
export type AudienceIntent = (typeof AUDIENCE_INTENTS)[number];

/**
 * Wording that recruits sellers, in each language the system writes in.
 * Matching is accent- and case-insensitive. These patterns are code, not data.
 */
const RECRUITMENT_PATTERNS: ReadonlyArray<{ lang: string; re: RegExp }> = [
  // English
  { lang: "en", re: /\bbecome\s+(?:a|an)\s+(?:legiit\s+)?(?:seller|freelancer|vendor|provider)\b/ },
  { lang: "en", re: /\b(?:start|begin)\s+freelancing\b/ },
  { lang: "en", re: /\b(?:start|begin)\s+selling\s+(?:on\s+legiit|your\s+(?:skills?|gigs?|talents?))\b/ },
  // A question or offer about starting to sell one's own services (an opportunity to answer it is recruitment).
  { lang: "en", re: /\b(?:start|begin)\s+selling\s+(?:my|your|our|their|his|her)\s+(?:\w+\s+){0,2}(?:services?|skills?|gigs?|designs?|work)\b/ },
  // Starting to sell a kind of service on Legiit, with or without a possessive ("how to start selling SEO services on
  // Legiit"). A description of existing supply ("freelancers selling SEO services on Legiit") is not a start.
  { lang: "en", re: /\b(?:start|begin)\s+selling\s+(?:\w+\s+){0,3}(?:services?|gigs?|skills?|work)\s+(?:on|at|through|via)\s+legiit\b/ },
  { lang: "en", re: /\bhow\s+(?:to|do\s+i|can\s+i|do\s+you|should\s+i)\s+sell\s+(?:\w+\s+){0,3}(?:services?|gigs?|skills?)\s+(?:on|at|through|via)\s+legiit\b/ },
  { lang: "en", re: /\bsell(?:ing)?\s+(?:my|your)\s+(?:\w+\s+)?services?\s+(?:as\s+(?:a|an)\s+freelancer|online)\b/ },
  { lang: "en", re: /\bhow\s+(?:do|can|should|would)\s+i\s+(?:start\s+|begin\s+)?(?:freelancing|sell(?:ing)?\s+(?:my|on\s+legiit))\b/ },
  { lang: "en", re: /\bsell\s+(?:your|my)\s+(?:skills?|gigs?|talents?)\b/ },
  { lang: "en", re: /\bsell(?:ing)?\s+(?:your|my|their|his|her)\s+(?:\w+\s+)?services?\s+(?:on|at|through|via)\s+legiit\b/ },
  // Third-person instructions to grow the seller side ("get more freelancers to sell on Legiit").
  { lang: "en", re: /\b(?:get|attract|bring\s+in|grow|acquire|win)\s+(?:more\s+|new\s+)?(?:sellers|freelancers|vendors|providers)\s+(?:to\s+(?:join|sell|list|sign|register|start)|(?:on|to|onto|for)\s+legiit)\b/ },
  // Asking others to bring sellers in ("invite freelancers to create their first gig", "persuade freelancers to join
  // Legiit"). The object of the verb has to be a seller step, so "invite freelancers to bid on your project" and
  // "invite freelancers on Legiit to quote" stay buyer work.
  { lang: "en", re: /\b(?:invite|encourage|persuade|convince|urge)\s+(?:more\s+|new\s+|other\s+)?(?:sellers|freelancers|vendors|providers)\s+to\s+(?:join\s+(?:legiit|us|our\s+(?:platform|marketplace))|sell\b|list\s+(?:their|your)\b|start\s+selling|become\s+(?:a\s+)?(?:seller|vendor|provider)|create\s+(?:a|an|their|your)\s+(?:first\s+)?(?:gig|service|offer|seller\s+profile|shop|store|seller\s+account)|open\s+(?:a|an|their|your)\s+(?:legiit\s+)?(?:shop|store|seller\s+account))/ },
  { lang: "en", re: /\b(?:grow|increase|expand)\s+(?:the\s+|our\s+|legiit'?s\s+)?(?:number\s+of\s+)?(?:sellers|seller\s+base|freelancer\s+base|supply\s+side)\b/ },
  { lang: "en", re: /\b(?:find|get|land|win)\s+(?:more\s+)?(?:freelance|remote|side)\s+(?:work|jobs?|gigs?|clients?|projects?)\b/ },
  { lang: "en", re: /\b(?:join|sign\s*up|register|apply)\s+(?:on\s+legiit\s+)?(?:as|to\s+be(?:come)?)\s+(?:a|an)\s+(?:seller|freelancer|vendor|provider)\b/ },
  { lang: "en", re: /\b(?:sign\s*up|register|apply)\s+to\s+sell\b/ },
  { lang: "en", re: /\b(?:create|list|post|publish|launch)\s+(?:your|a|my)\s+(?:first\s+)?(?:gig|service|offer)s?\s+(?:on|at)\s+legiit\b/ },
  // A first listing, addressed or described ("help agencies create their first service"). Without "first", a third-
  // person "list their services on Legiit" describes existing supply and stays eligible.
  { lang: "en", re: /\b(?:create|list|post|publish|launch)\s+(?:your|their|his|her)\s+first\s+(?:gig|service|offer)\b/ },
  { lang: "en", re: /\blist\s+your\s+services\b/ },
  { lang: "en", re: /\b(?:earn|make)\s+(?:money|income|cash|\$\d)[^.!?\n]{0,40}\b(?:freelanc\w*|selling|on\s+legiit|your\s+skills)\b/ },
  // What a seller earns ("how much can I earn selling SEO services on Legiit?"): answering it recruits. What a buyer
  // pays ("how much do SEO freelancers charge on Legiit?") is a buyer question and does not match.
  { lang: "en", re: /\b(?:how\s+much|what)\s+(?:can|could|do|does|would|will|should)\s+(?:i|you|we|(?:an?\s+)?(?:\w+\s+)?(?:sellers?|freelancers?))\s+(?:earn|make(?!\s+sure))\b[^.!?\n]{0,40}\b(?:selling|on\s+legiit|freelanc\w*|as\s+(?:a|an)\s+(?:seller|freelancer|provider))/ },
  { lang: "en", re: /\b(?:turn|monetize)\s+your\s+(?:skills?|expertise|talent)\s+into\s+(?:income|money|cash|a\s+business)\b/ },
  { lang: "en", re: /\bget\s+paid\s+for\s+your\s+(?:skills?|expertise|talent)\b/ },
  { lang: "en", re: /\bopen\s+(?:your|a)\s+(?:legiit\s+)?(?:shop|store|seller\s+account)\b/ },
  { lang: "en", re: /\b(?:switch|move|go)\s+from\s+buying\s+to\s+selling\b/ },
  { lang: "en", re: /\bwork\s+from\s+home\s+as\s+(?:a|an)\s+freelancer\b/ },
  { lang: "en", re: /\b(?:recruit|onboard)\w*\s+(?:more\s+|new\s+)?(?:sellers|freelancers|vendors)\b/ },
  { lang: "en", re: /\bwe(?:'re| are)\s+looking\s+for\s+(?:sellers|freelancers|vendors)\b/ },
  // Spanish
  { lang: "es", re: /\b(?:conviertete|hazte)\s+(?:en\s+)?(?:un\s+)?(?:vendedor|freelancer|proveedor)\b/ },
  { lang: "es", re: /\b(?:empieza|comienza)\s+a\s+vender\b/ },
  { lang: "es", re: /\bvende\s+tus\s+servicios\b/ },
  { lang: "es", re: /\b(?:encuentra|consigue)\s+(?:trabajo|empleos?|clientes)\s+(?:freelance|como\s+freelancer)\b/ },
  { lang: "es", re: /\bgana\s+dinero\s+(?:como\s+freelancer|vendiendo)\b/ },
  // Portuguese
  { lang: "pt", re: /\b(?:torne-se|seja)\s+(?:um\s+)?(?:vendedor|freelancer|fornecedor)\b/ },
  { lang: "pt", re: /\bcomece\s+a\s+vender\b/ },
  { lang: "pt", re: /\bvenda\s+seus\s+servicos\b/ },
  { lang: "pt", re: /\b(?:encontre|consiga)\s+(?:trabalhos?|clientes)\s+(?:freelance|como\s+freelancer)\b/ },
  // French
  { lang: "fr", re: /\bdevene[zr]\s+(?:un\s+)?(?:vendeur|freelance|prestataire)\b/ },
  { lang: "fr", re: /\bcommence[zr]\s+a\s+vendre\b/ },
  { lang: "fr", re: /\bvende[zr]\s+vos\s+services\b/ },
  { lang: "fr", re: /\btrouve[zr]\s+des\s+missions\s+(?:freelance|en\s+freelance)\b/ },
  // German
  { lang: "de", re: /\bwerden?\s+(?:sie\s+)?(?:verkaufer|freelancer|anbieter)\b/ },
  { lang: "de", re: /\bverkaufe[n]?\s+(?:sie\s+)?(?:deine|ihre)\s+dienstleistungen\b/ },
  { lang: "de", re: /\b(?:freelance|freiberufliche)[- ]?(?:auftrage|jobs|projekte)\s+finden\b/ },
  { lang: "de", re: /\bjetzt\s+(?:als\s+(?:verkaufer|freelancer)\s+)?(?:verkaufen|anmelden)\b/ },
  // Italian
  { lang: "it", re: /\bdiventa\s+(?:un\s+)?(?:venditore|freelancer|fornitore)\b/ },
  { lang: "it", re: /\binizia\s+a\s+vendere\b/ },
  { lang: "it", re: /\bvendi\s+i\s+tuoi\s+servizi\b/ },
  // Dutch
  { lang: "nl", re: /\bword\s+(?:een\s+)?(?:verkoper|freelancer|aanbieder)\b/ },
  { lang: "nl", re: /\bbegin\s+met\s+verkopen\b/ },
];

/**
 * Paths on Legiit domains that lead to seller sign-up or first-service creation.
 * The directory may mark more destinations as seller_recruitment (add-only); none can be removed.
 */
const RECRUITMENT_PATH_PATTERNS: ReadonlyArray<RegExp> = [
  /^\/(?:become-a-)?seller(?:s)?\/(?:register|signup|sign-up|join|apply|onboarding)\b/i,
  /^\/become-a-(?:seller|freelancer)\b/i,
  /^\/(?:start-selling|sell-on-legiit|sell|selling)\/?$/i,
  /^\/(?:register|signup|sign-up|join)\/?(?:seller|freelancer)\b/i,
  /^\/(?:services|gigs?)\/(?:create|new)\b/i,
  /^\/(?:create|new)-(?:service|gig)\b/i,
  /^\/dashboard\/(?:services|gigs)\/(?:create|new)\b/i,
];
const RECRUITMENT_QUERY = /(?:^|[?&])(?:type|role|as|account_type|intent)=(?:seller|freelancer|vendor)\b/i;

export function normalizeText(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, " ");
}

export interface PatternHit {
  lang: string;
  match: string;
  field: string;
}

export function findRecruitmentWording(fields: Record<string, string | undefined | null>): PatternHit[] {
  const hits: PatternHit[] = [];
  for (const [field, raw] of Object.entries(fields)) {
    if (!raw) continue;
    const text = normalizeText(raw);
    for (const p of RECRUITMENT_PATTERNS) {
      const m = text.match(p.re);
      if (m) hits.push({ lang: p.lang, match: m[0], field });
    }
  }
  return hits;
}

const LEGIIT_HOSTS = /(?:^|\.)legiit\.com$/i;

export function isRecruitmentUrl(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (!LEGIIT_HOSTS.test(u.hostname)) return false;
  if (RECRUITMENT_PATH_PATTERNS.some((re) => re.test(u.pathname))) return true;
  if (RECRUITMENT_QUERY.test(u.search) && /\/(?:register|signup|sign-up|join)\b/i.test(u.pathname)) return true;
  return false;
}

/** A rendered destination as the verifier saw it (final URL after redirects, main offer, CTAs). */
export interface RenderedDestination {
  requestedUrl: string;
  redirectChain: string[]; // every hop, in order, ending with finalUrl
  finalUrl: string;
  title: string;
  mainOffer: string; // headline + primary copy of the main content region
  primaryCtas: Array<{ text: string; href: string }>; // CTAs inside the main content region
  navLinks: Array<{ text: string; href: string }>; // sitewide navigation (header/footer); ignored by the rule
  directoryClass?: DestinationClass; // class recorded in the Legiit directory, if any
}

export interface Violation {
  code:
    | "recruitment_wording"
    | "recruitment_cta"
    | "recruitment_destination"
    | "recruitment_redirect"
    | "recruitment_objective"
    | "recruitment_targeting"
    | "seller_only_unverified_audience"
    | "seller_only_audience_expanded"
    | "seller_only_to_non_sellers"
    | "classifier_block"
    | "classifier_unavailable"
    | "unknown_objective"
    | "unknown_cta"
    | "unknown_audience_intent";
  detail: string;
}

/** Destination check, following redirects to the final rendered page. Sitewide navigation alone never blocks. */
export function checkDestination(d: RenderedDestination): Violation[] {
  const v: Violation[] = [];
  const hops = [d.requestedUrl, ...d.redirectChain, d.finalUrl];
  for (const h of hops) {
    if (isRecruitmentUrl(h)) {
      v.push({ code: h === d.requestedUrl ? "recruitment_destination" : "recruitment_redirect", detail: h });
      break;
    }
  }
  if (d.directoryClass === "seller_recruitment") v.push({ code: "recruitment_destination", detail: `directory: ${d.finalUrl}` });
  const offerHits = findRecruitmentWording({ title: d.title, mainOffer: d.mainOffer });
  for (const h of offerHits) v.push({ code: "recruitment_destination", detail: `${h.field}: "${h.match}"` });
  for (const c of d.primaryCtas) {
    if (isRecruitmentUrl(c.href) || findRecruitmentWording({ cta: c.text }).length > 0) {
      v.push({ code: "recruitment_cta", detail: `main-content CTA "${c.text}" -> ${c.href}` });
    }
  }
  // d.navLinks are deliberately not inspected: a generic sitewide navigation link does not disqualify a buyer page (OD-10).
  return v;
}

export interface Cta {
  type: CtaType | string;
  text: string;
  href?: string;
}

/** The creative as it will be sent: every text surface, including on-image text, captions and transcripts. */
export interface Creative {
  text?: string;
  title?: string;
  html?: string;
  imageText?: string[];
  captions?: string;
  transcript?: string;
  /** Platform creative carried beside the text: a search ad's headlines and descriptions. */
  headlines?: string[];
  descriptions?: string[];
  /** Image alt text is creative too: screen readers and some platforms show it. */
  altText?: string;
  ctas: Cta[];
  links: string[];
}

export interface Targeting {
  intents: Array<AudienceIntent | string>;
  descriptors: string[]; // free-text targeting terms (interests, keywords, community names)
  sellerOnly: boolean;
  /** For seller-only work: the audience must come from a first-party Legiit record of verified existing sellers. */
  sellerVerification?: {
    source: "first_party_seller_record" | "none";
    verifiedAt?: string;
    allMembersVerified: boolean;
  };
  expansion: { lookalike: boolean; broadMatch: boolean; interestExpansion: boolean; advantagePlus?: boolean };
}

export interface SellerRuleSubject {
  objective: Objective | string;
  products: Product[];
  creative?: Creative;
  targeting?: Targeting;
  destinations?: RenderedDestination[];
  recipients?: Array<{ id: string; sellerStatus: SellerStatus }>;
}

export type Gate = "intake" | "work_order" | "audience" | "send";

export interface GateResult {
  gate: Gate;
  ruleVersion: string;
  passed: boolean;
  /** `skip` = seller-only work whose audience cannot be verified: skipped, other work continues. `retire` = recruitment. `defer` = second check unavailable. */
  outcome: "pass" | "retire" | "skip" | "defer";
  violations: Violation[];
  subjectHash: string;
}

function isSellerOnly(s: SellerRuleSubject): boolean {
  return (
    s.objective === "existing_seller_monetization" ||
    s.products.some((p) => SELLER_ONLY_PRODUCTS.has(p)) ||
    (s.creative?.ctas ?? []).some((c) => SELLER_ONLY_CTAS.has(c.type as CtaType)) ||
    s.targeting?.sellerOnly === true
  );
}

export function subjectHash(s: SellerRuleSubject): string {
  return createHash("sha256").update(canonicalJson(s)).digest("hex");
}

function checkObjective(s: SellerRuleSubject, v: Violation[]) {
  if (!(OBJECTIVES as readonly string[]).includes(s.objective)) {
    v.push({ code: "unknown_objective", detail: String(s.objective) });
    if (findRecruitmentWording({ objective: String(s.objective).replace(/_/g, " ") }).length) {
      v.push({ code: "recruitment_objective", detail: String(s.objective) });
    }
  }
}

function checkCreative(c: Creative | undefined, v: Violation[]) {
  if (!c) return;
  const fields: Record<string, string | undefined> = {
    text: c.text,
    title: c.title,
    html: c.html?.replace(/<[^>]+>/g, " "),
    captions: c.captions,
    transcript: c.transcript,
    altText: c.altText,
  };
  (c.imageText ?? []).forEach((t, i) => (fields[`imageText${i}`] = t));
  (c.headlines ?? []).forEach((t, i) => (fields[`headline${i}`] = t));
  (c.descriptions ?? []).forEach((t, i) => (fields[`description${i}`] = t));
  for (const h of findRecruitmentWording(fields)) v.push({ code: "recruitment_wording", detail: `${h.field} [${h.lang}]: "${h.match}"` });
  for (const cta of c.ctas) {
    if (!(CTA_TYPES as readonly string[]).includes(cta.type)) v.push({ code: "unknown_cta", detail: String(cta.type) });
    if (findRecruitmentWording({ cta: cta.text }).length || (cta.href && isRecruitmentUrl(cta.href))) {
      v.push({ code: "recruitment_cta", detail: `${cta.text} -> ${cta.href ?? ""}` });
    }
  }
  for (const l of c.links) if (isRecruitmentUrl(l)) v.push({ code: "recruitment_destination", detail: l });
}

function checkTargeting(s: SellerRuleSubject, v: Violation[], gate: Gate): "ok" | "skip" {
  const t = s.targeting;
  if (!t) return isSellerOnly(s) ? "skip" : "ok";
  for (const i of t.intents) {
    if (!(AUDIENCE_INTENTS as readonly string[]).includes(i)) v.push({ code: "unknown_audience_intent", detail: String(i) });
  }
  for (const h of findRecruitmentWording(Object.fromEntries(t.descriptors.map((d, i) => [`descriptor${i}`, d])))) {
    v.push({ code: "recruitment_targeting", detail: h.match });
  }
  for (const d of t.descriptors) {
    if (/\b(?:aspiring|wannabe|would-be|future)\s+(?:freelancers?|sellers?)\b|\b(?:job\s*seekers?|freelance\s+jobs?|remote\s+jobs?|side\s+hustle)\b/i.test(normalizeText(d))) {
      v.push({ code: "recruitment_targeting", detail: d });
    }
  }
  if (isSellerOnly(s)) {
    const ver = t.sellerVerification;
    // Whether every member is a verified existing seller is known once the audience is chosen: it is judged at the
    // audience and send gates. A work order is planned before that, so only widening is judged there.
    if (gate !== "work_order" && (!ver || ver.source !== "first_party_seller_record" || !ver.allMembersVerified)) {
      v.push({ code: "seller_only_unverified_audience", detail: "seller status cannot be verified from a first-party Legiit record" });
      return "skip";
    }
    if (t.expansion.lookalike || t.expansion.broadMatch || t.expansion.interestExpansion || t.expansion.advantagePlus) {
      v.push({ code: "seller_only_audience_expanded", detail: "seller-only audience may never be widened" });
    }
    if (t.intents.some((i) => i !== "existing_sellers")) {
      v.push({ code: "seller_only_audience_expanded", detail: `non-seller intents: ${t.intents.filter((i) => i !== "existing_sellers").join(",")}` });
    }
  }
  return "ok";
}

function checkRecipients(s: SellerRuleSubject, v: Violation[]): "ok" | "skip" {
  if (!isSellerOnly(s) || !s.recipients) return "ok";
  const unverified = s.recipients.filter((r) => r.sellerStatus !== "verified_existing_seller");
  if (unverified.length) {
    v.push({ code: "seller_only_to_non_sellers", detail: `${unverified.length} recipient(s) are not verified existing sellers` });
    return "skip";
  }
  return "ok";
}

/**
 * Run the rule at one gate. Every gate checks everything available at that point:
 * intake (objective, products, wording of the opportunity), work_order (objective, planned CTAs, destinations),
 * audience (targeting, recipients), send (final creative, CTAs, destinations through redirects, targeting, recipients).
 */
export function evaluateSellerRule(gate: Gate, s: SellerRuleSubject): GateResult {
  const v: Violation[] = [];
  checkObjective(s, v);
  checkCreative(s.creative, v);
  for (const d of s.destinations ?? []) {
    const dv = checkDestination(d);
    v.push(...dv);
    if (d.directoryClass === "seller_only" && !isSellerOnly(s)) {
      // A seller-only destination may only be used by seller-only work aimed at verified existing sellers.
      v.push({ code: "seller_only_to_non_sellers", detail: `seller-only destination ${d.finalUrl} in work not limited to verified existing sellers` });
    }
  }
  let skip = false;
  if (gate === "audience" || gate === "send" || gate === "work_order") {
    if (checkTargeting(s, v, gate) === "skip") skip = true;
    if (checkRecipients(s, v) === "skip") skip = true;
  }
  const recruitment = v.some((x) =>
    ["recruitment_wording", "recruitment_cta", "recruitment_destination", "recruitment_redirect", "recruitment_objective", "recruitment_targeting", "unknown_objective", "unknown_cta", "unknown_audience_intent", "seller_only_audience_expanded"].includes(x.code),
  );
  const outcome: GateResult["outcome"] = recruitment ? "retire" : skip || v.length ? "skip" : "pass";
  return { gate, ruleVersion: SELLER_RULE_VERSION, passed: outcome === "pass", outcome, violations: v, subjectHash: subjectHash(s) };
}

/** Second check: a tool-less classifier reads the item. It may add a block; it can never lift one. */
export interface SellerRuleClassifier {
  classify(input: { text: string; destinations: string[] }): Promise<{ recruits: boolean; reason: string } | "unavailable">;
}

export async function evaluateWithClassifier(gate: Gate, s: SellerRuleSubject, classifier: SellerRuleClassifier | null): Promise<GateResult> {
  const base = evaluateSellerRule(gate, s);
  if (!base.passed) return base; // code already decided; the classifier cannot lift a block
  if (!classifier || !s.creative) return base;
  const c = s.creative;
  const text = [c.title, c.text, c.html?.replace(/<[^>]+>/g, " "), ...(c.imageText ?? []), c.captions, c.transcript, ...(c.headlines ?? []), ...(c.descriptions ?? []), c.altText, ...c.ctas.map((x) => x.text)]
    .filter(Boolean)
    .join("\n");
  const r = await classifier.classify({ text, destinations: (s.destinations ?? []).map((d) => d.finalUrl) });
  if (r === "unavailable") {
    // An item that either check cannot clear is not sent (OD-10). It waits for the second check rather than being retired.
    return { ...base, passed: false, outcome: "defer", violations: [{ code: "classifier_unavailable", detail: "second check unavailable" }] };
  }
  if (r.recruits) return { ...base, passed: false, outcome: "retire", violations: [{ code: "classifier_block", detail: r.reason }] };
  return base;
}

/**
 * Outcomes that never count as results and earn no learning credit (OD-11).
 */
export type RegistrationType = "buyer" | "seller" | "unknown";
export type OutcomeEventType =
  | "registration"
  | "first_service_listing"
  | "seller_recruitment_lead"
  | "visit"
  | "trial_start"
  | "demo_booked"
  | "purchase"
  | "subscription"
  | "reply"
  | "placement"
  | "mention"
  | "click"
  | "engagement";

export function isExcludedOutcome(e: { type: OutcomeEventType; registrationType?: RegistrationType }): boolean {
  if (e.type === "first_service_listing" || e.type === "seller_recruitment_lead") return true;
  if (e.type === "registration") return e.registrationType !== "buyer";
  return false;
}

/** A playbook or priority-model version that contains a seller-acquisition step fails validation. */
export function validateNoRecruitmentSteps(steps: Array<{ id: string; description: string; objective?: string; cta?: string }>): Violation[] {
  const v: Violation[] = [];
  for (const s of steps) {
    for (const h of findRecruitmentWording({ [s.id]: s.description })) v.push({ code: "recruitment_wording", detail: `${s.id}: ${h.match}` });
    if (s.objective && !(OBJECTIVES as readonly string[]).includes(s.objective)) v.push({ code: "unknown_objective", detail: `${s.id}: ${s.objective}` });
    if (s.cta && !(CTA_TYPES as readonly string[]).includes(s.cta)) v.push({ code: "unknown_cta", detail: `${s.id}: ${s.cta}` });
  }
  return v;
}

/** Inbound questions about selling on Legiit get no marketing reply: they go to staff like a support request. */
export function isInboundSellingQuestion(text: string): boolean {
  const t = normalizeText(text);
  return /\b(?:how\s+(?:do|can)\s+i\s+(?:sell|become\s+a\s+seller|start\s+selling|list\s+my\s+services?|create\s+a\s+(?:gig|service)))\b|\b(?:can\s+i\s+sell\s+on\s+legiit)\b|\b(?:become\s+a\s+seller)\b/.test(t);
}
