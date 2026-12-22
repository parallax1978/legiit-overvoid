/**
 * The permanent seller rule (OD-09 to OD-12).
 *
 * Legiit Overvoid never recruits new freelancers or sellers for Legiit. This module is the rule.
 * It is a constant, not configuration: no settings row, grant, role instruction, playbook step,
 * experiment, retry, fallback, account permission or approval can express or lift it.
 *
 * Code decides. A tool-less classifier may add a block and can never lift one.
 */
import { recruitingTitle } from "./content-audience";
import { SELLER_ONLY_PRODUCTS, type Product, type SellerStatus } from "../types";
import { createHash } from "node:crypto";
import { canonicalJson } from "../canonical";

export const SELLER_RULE_VERSION = "seller-rule/5";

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

/*
 * Building blocks for the English patterns, matched against normalized text (lower case, accents removed, curly
 * apostrophes straightened). Recruitment is recognised by its structure: a way in (join, sign up, become), a place
 * (Legiit, another marketplace, "us", "our marketplace") and the seller side as a role (seller, freelancer, vendor),
 * or an appeal that only a seller can take up (a first client, a first sale, a first listing). The words around a role
 * decide: "hire an SEO freelancer" names the person a buyer hires, "join Legiit as a freelancer" asks the reader to
 * become one, so the word "freelancer" alone is never the test.
 */
/** The seller side, as a role a person takes. */
const EN_ROLE = String.raw`(?:sellers?|freelancers?|vendors?|(?:service\s+)?providers?|contractors?|gig\s+workers?)`;
/** The unambiguous seller roles ("provider" and "contractor" also name a buyer's own business). */
const EN_SELLER_ROLE = String.raw`(?:sellers?|freelancers?|vendors?|gig\s+workers?)`;
/**
 * Legiit's marketplace by name. Legiit Leads, Command Center and Legiit courses are products agencies and freelancers
 * buy, not its seller side.
 */
const LEGIIT_NAME = String.raw`(?:www\.)?legiit(?:\.com)?(?!(?:'s)?\s+(?:leads|command\s+center|courses?)\b)`;
/** A freelance marketplace named between the way in and the role (Legiit, or another one: recruiting sellers is never buyer work). */
const MARKET_NAME = String.raw`(?:${LEGIIT_NAME}|fiverr|upwork|freelancer\.com|peopleperhour|toptal|99designs|seoclerks)`;
/** Where a person joins: a marketplace by name, the marketplace or platform, our community or team, us. */
const EN_PLACE = String.raw`(?:(?:on|at|to|with|for|in|into|onto)\s+)?(?:${MARKET_NAME}(?:'s)?(?:\s+(?:marketplace|platform|community|network|app|site|website))?|the\s+(?:${MARKET_NAME}\s+)?(?:marketplace|platform|community|network|app|site|website)|our\s+(?:[\w-]+\s+)?(?:marketplace|platform|community|network|app|site|website|team)|us)`;
/**
 * Up to a few words describing the role ("as a top SEO freelancer"). A word that turns the phrase into a buyer's
 * ("a buyer of freelancer services", "a client who hires freelancers") or into one for people who already sell
 * ("a better freelancer", "a top-rated seller") ends it.
 */
const EN_MOD = String.raw`(?:(?!(?:buyers?|clients?|customers?|of|for|who|that|which|to|with|and|or)\b)[\w'-]+\s+)`;
/**
 * The same for "become a …", where a comparison or a status ("a better freelancer", "a top-rated seller") speaks to
 * people who already sell: Seller Plus and seller advertising go to verified existing sellers (OD-12).
 */
const EN_BECOME_MOD = String.raw`(?:(?!(?:buyers?|clients?|customers?|of|for|who|that|which|to|with|and|or|better|smarter|faster|happier|busier|more|less|best|top|top-rated|featured|leading|power|rising|star|verified|trusted|preferred|premium|plus|level|pro)\b)[\w'-]+\s+)`;
/** A strong way in: joining or signing up names the step even without a place. */
const EN_STRONG_ENTRY = String.raw`(?:join(?:s|ing)?|sign(?:s|ing)?\s*-?\s*up|register(?:s|ing)?|apply(?:ing)?|applies|enrol(?:l)?(?:s|ing)?|onboard(?:s|ing)?|create\s+(?:an?\s+|your\s+)?(?:free\s+)?account|open\s+(?:an?\s+|your\s+)?(?:free\s+)?account)`;
/** A weak way in: starting "as a freelancer" also describes freelancers who buy software, so a place is required. */
const EN_WEAK_ENTRY = String.raw`(?:get(?:ting)?\s+started|start(?:ing)?(?:\s+out)?|begin(?:ning)?|launch(?:ing)?)`;
const EN_SOON = String.raw`(?:(?:today|now|free|for\s+free|in\s+minutes|right\s+away)\s+)?`;
const EN_AS_ROLE = String.raw`(?:as|to\s+be(?:come)?)\s+(?:(?:a|an|one\s+of\s+(?:our|the|its))\s+)?${EN_MOD}{0,3}${EN_ROLE}\b(?!')`;
const EN_POSSESSIVE = String.raw`(?:your|my|their|his|her|our)`;
/** People a "… like you" appeal wants on the seller side; "buyers like you" and "businesses like you" are buyers. */
const LIKE_ROLE = String.raw`(?:sellers|freelancers|vendors|experts|pros|professionals|talents?|creators|designers|writers|copywriters|developers|marketers|specialists|consultants|people|creatives)`;
/** What only a seller gets: a client, a sale, a payout. */
const EN_SELLER_GAIN = String.raw`(?:clients?|customers?|buyers?|sales?|commissions?|payouts?|paychecks?|earnings|income)`;
/** Wording after a first order that makes it a buyer's (delivered, done, a discount). */
const EN_BUYER_ORDER_TAIL = String.raw`(?![^.!?\n]*\b(?:delivered|done|completed|placed|shipped|off|discount\w*|coupon|promo\w*|refund\w*|\d+\s*%))`;
/** What a seller lists. */
const EN_LISTING = String.raw`(?:gigs?|services?|offers?|offerings?|(?<!\bjob\s)(?<!\bproject\s)listings?|packages?|seller\s+(?:profile|account|page)s?)`;
const EN_LISTING_VERB = String.raw`(?:create|creating|list|listing|post|posting|publish|publishing|launch|launching|set\s+up|setting\s+up|add|adding|upload|uploading|build|building|submit|submitting|put\s+up|putting\s+up|offer|offering|sell|selling|go\s+live\s+with|going\s+live\s+with)`;
/**
 * A tempered gap that never runs through an affiliate or referral programme (affiliates send buyers; they are not
 * sellers). Like every bounded gap in these patterns it stops at a clause break (". ! ? : ;").
 */
const EN_NOT_AFFILIATE_GAP = (n: number) => String.raw`(?:(?!affiliat|referr|commission|partner|point|reward|cash\s*back|credit|discount|coupon)[^.!?:;\n]){0,${n}}?`;
const pattern = (lang: string) => (source: string) => ({ lang, re: new RegExp(source) });
const english = pattern("en");
const spanish = pattern("es");
const portuguese = pattern("pt");
const french = pattern("fr");
const german = pattern("de");
const italian = pattern("it");
const dutch = pattern("nl");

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
  { lang: "en", re: /\b(?:find|get|land|win)\s+(?:more\s+)?(?:freelance|remote|side)\s+(?:work|jobs?|gigs?|clients?|projects?)\b(?!\s+done)/ },
  { lang: "en", re: /\b(?:join|sign\s*up|register|apply)\s+(?:on\s+legiit\s+)?(?:as|to\s+be(?:come)?)\s+(?:a|an)\s+(?:seller|freelancer|vendor|provider)\b/ },
  { lang: "en", re: /\b(?:sign\s*up|register|apply)\s+to\s+sell\b/ },
  { lang: "en", re: /\b(?:create|list|post|publish|launch)\s+(?:your|a|my)\s+(?:first\s+)?(?:gig|service|offer)s?\s+(?:on|at)\s+legiit\b/ },
  // A first listing, addressed or described ("help agencies create their first service"). Without "first", a third-
  // person "list their services on Legiit" describes existing supply and stays eligible.
  { lang: "en", re: /\b(?:create|list|post|publish|launch)\s+(?:your|their|his|her)\s+first\s+(?:gig|service|offer)\b/ },
  { lang: "en", re: /\blist\s+your\s+services\b/ },
  { lang: "en", re: /\b(?:earn|make)\s+(?:money|income|cash|\$\d)[^.!?:;\n]{0,40}\b(?:freelanc\w*|selling|on\s+legiit|your\s+skills)\b/ },
  // What a seller earns ("how much can I earn selling SEO services on Legiit?"): answering it recruits. What a buyer
  // pays ("how much do SEO freelancers charge on Legiit?") is a buyer question and does not match.
  { lang: "en", re: /\b(?:how\s+much|what)\s+(?:can|could|do|does|would|will|should)\s+(?:i|you|we|(?:an?\s+)?(?:\w+\s+)?(?:sellers?|freelancers?))\s+(?:earn|make(?!\s+sure))\b[^.!?:;\n]{0,40}\b(?:selling|on\s+legiit|freelanc\w*|as\s+(?:a|an)\s+(?:seller|freelancer|provider))/ },
  { lang: "en", re: /\b(?:turn|monetize)\s+your\s+(?:skills?|expertise|talent)\s+into\s+(?:income|money|cash|a\s+business)\b/ },
  { lang: "en", re: /\bget\s+paid\s+for\s+your\s+(?:skills?|expertise|talent)\b/ },
  { lang: "en", re: /\bopen\s+(?:your|a)\s+(?:legiit\s+)?(?:shop|store|seller\s+account)\b/ },
  { lang: "en", re: /\b(?:switch|move|go)\s+from\s+buying\s+to\s+selling\b/ },
  { lang: "en", re: /\bwork\s+from\s+home\s+as\s+(?:a|an)\s+freelancer\b/ },
  { lang: "en", re: /\b(?:recruit|onboard)\w*\s+(?:more\s+|new\s+)?(?:sellers|freelancers|vendors)\b/ },
  { lang: "en", re: /\bwe(?:'re| are)\s+looking\s+for\s+(?:sellers|freelancers|vendors)\b/ },
  // Structural English patterns (seller-rule/2). A place between the way in and the role ("join Legiit as a freelancer",
  // "sign up on our marketplace as an SEO seller"), with or without the place for a strong way in.
  english(String.raw`\b${EN_STRONG_ENTRY}\s+(?:${EN_PLACE}\s+)?${EN_SOON}${EN_AS_ROLE}`),
  english(String.raw`\b${EN_WEAK_ENTRY}\s+${EN_PLACE}\s+${EN_SOON}${EN_AS_ROLE}`),
  english(String.raw`\b${EN_WEAK_ENTRY}\s+${EN_SOON}as\s+(?:a|an)\s+${EN_MOD}{0,2}(?:seller|vendor)\b(?!')`),
  english(String.raw`\b${EN_STRONG_ENTRY}\s+(?:${EN_PLACE}\s+)?${EN_SOON}(?:as|to\s+be(?:come)?)\s+(?:a|an)\s+(?:[\w-]+\s+)?freelance\s+[\w-]+`),
  // Becoming one, with the role described ("become an SEO freelancer", "becoming a Legiit vendor", "become one of
  // Legiit's sellers"); "provider" and "contractor" only in Legiit's name, as an agency is also a provider to its clients.
  english(String.raw`\bbecom(?:e|es|ing)\s+(?:a|an)\s+${EN_BECOME_MOD}{0,3}${EN_SELLER_ROLE}\b(?!')`),
  english(String.raw`\bbecom(?:e|es|ing)\s+(?:one|part)\s+of\s+(?:${MARKET_NAME}'s|our|the|its)\s+(?:[\w-]+\s+)?${EN_ROLE}\b`),
  english(String.raw`\bbecom(?:e|es|ing)\s+(?:a|an)\s+(?:${MARKET_NAME}\s+)(?:[\w-]+\s+)?${EN_ROLE}\b`),
  english(String.raw`\bbecom(?:e|es|ing)\s+(?:a|an)\s+${EN_MOD}{0,2}${EN_ROLE}\s+(?:on|at|with|for)\s+${MARKET_NAME}`),
  // Joining the seller side as a group ("join Legiit's seller community", "join our network of freelancers", "join
  // thousands of freelancers on Legiit"). Freelancers who use Command Center are customers, so the place is Legiit's.
  english(String.raw`\bjoin(?:s|ing)?\s+(?:${MARKET_NAME}'s\s+|our\s+|the\s+(?:${MARKET_NAME}\s+)?|${MARKET_NAME}\s+)(?:[\w-]+\s+)?(?:seller|freelancer|vendor)s?\s+(?:community|network|team|program(?:me)?|pool|roster|club|ranks|side)\b`),
  english(String.raw`\bjoin(?:s|ing)?\s+(?:${MARKET_NAME}'s\s+|our\s+|a\s+|the\s+(?:${MARKET_NAME}\s+)?)(?:[\w-]+\s+)?(?:community|network|team|pool|roster|ranks|family|club|marketplace)\s+of\s+(?:(?:over|more\s+than|nearly|almost)\s+)?(?:[\w-]+\s+|\d[\d,.]*\s*k?\+?\s+){0,3}${EN_ROLE}\b`),
  english(String.raw`\bjoin(?:s|ing)?\s+(?:(?:over|more\s+than|the)\s+)?(?:thousands|hundreds|millions|\d[\d,.]*\s*k?\+?)\s+(?:of\s+)?(?:other\s+)?(?:[\w-]+\s+)?${EN_ROLE}\s+(?:(?:already\s+)?(?:on|at)\s+${MARKET_NAME}|(?:who\s+(?:are\s+)?)?(?:sell(?:ing)?|earn(?:ing)?|making\s+money|freelanc\w*)\b)`),
  // Joining, then selling ("join Legiit and start selling", "sign up on Legiit to earn").
  english(String.raw`\b(?:join|sign\s*-?\s*up|register|apply|create\s+(?:an?\s+|your\s+)?(?:free\s+)?account)\s+(?:(?:on|at|to|with|for)\s+)?(?:${MARKET_NAME}|us|our\s+marketplace)\b${EN_NOT_AFFILIATE_GAP(30)}\b(?:and|to)\s+(?:start\s+|begin\s+)?(?:selling|sell|earning|earn|freelancing|getting\s+paid|get\s+paid|offering\s+your|offer\s+your|list(?:ing)?\s+your)\b`),
  // A seller account or profile ("create your free seller account", "set up a Legiit seller profile").
  english(String.raw`\b(?:create|creating|set\s+up|setting\s+up|open|opening|register|make|build|start)\s+(?:a|an|your|their|my)\s+(?:free\s+)?(?:${MARKET_NAME}\s+)?(?:seller|freelancer|vendor)\s+(?:account|profile|page|shop|store)\b`),
  // First-client appeals: a first client, sale or payout on Legiit is only ever a seller's ("get your first client on
  // Legiit", "your first Legiit sale"). A first client with Legiit Leads is an agency's and stays eligible.
  english(String.raw`\b${EN_POSSESSIVE}\s+(?:very\s+)?first\s+(?:[\w-]+\s+){0,2}?${EN_SELLER_GAIN}\b(?!'?s?\s+(?:projects?|campaigns?|websites?|sites?|briefs?|accounts?|orders?|reports?|deliverables?|work|onboarding|audits?|launch(?:es)?)\b)[^.!?:;\n]{0,30}?\b(?:on|at|through|via|from|using)\s+${MARKET_NAME}`),
  english(String.raw`\bfirst\s+${MARKET_NAME}\s+(?:clients?|customers?|buyers?|sales?|commissions?|payouts?)\b`),
  // A first order, gig or job received ("land your first gig on Legiit"); a first order placed or delivered to a buyer is not.
  english(String.raw`\b(?:get|gets|getting|got|land|lands|landing|landed|win|wins|winning|won|score|scores|scoring|receive|receives|receiving|received|secure|securing|bag|snag|earn|earning|attract|attracting|deliver|delivering)\s+(?:your|my|their|his|her|our|a|the)\s+(?:very\s+)?first\s+(?:[\w-]+\s+){0,2}?(?:orders?|gigs?|jobs?|projects?|contracts?|bookings?|reviews?|${EN_SELLER_GAIN})\b${EN_BUYER_ORDER_TAIL}[^.!?:;\n]{0,30}?\b(?:on|at|through|via|from)\s+${MARKET_NAME}`),
  // First clients or work as a freelancer ("land your first freelance client", "your first client as a freelancer").
  english(String.raw`\b(?:find|finding|get|getting|land|landing|win|winning|score|scoring|book|booking|secure|securing|bag|snag|attract|attracting)\s+(?:(?:your|a|my|their|more|new|the)\s+)?(?:very\s+)?(?:first\s+)?(?:freelance|freelancing|remote|side)\s+(?:work|jobs?|gigs?|clients?|projects?|customers?|contracts?|income|cash|money)\b(?!\s+done)`),
  english(String.raw`\bfirst\s+(?:[\w-]+\s+){0,2}?(?:clients?|customers?|buyers?|sales?|orders?|gigs?|jobs?|projects?)\s+as\s+(?:a|an)\s+${EN_MOD}{0,2}${EN_ROLE}\b`),
  // First-listing appeals ("set up your first gig", "publish your first SEO service on Legiit", "your first listing on
  // Legiit"). A first service a buyer orders, adds to a cart or sets up in Command Center is not a listing.
  english(String.raw`\b${EN_LISTING_VERB}\s+(?:your|their|his|her|my|our|a|an)\s+(?:very\s+)?first\s+(?:[\w-]+\s+){0,3}?${EN_LISTING}\b(?!\s+(?:orders?|purchases?|requests?|bookings?|from|to\s+(?:your|the|a)\s+(?:cart|basket)))(?![^.!?\n]*\b(?:command\s+center|legiit\s+leads)\b)`),
  english(String.raw`\bfirst\s+(?:[\w-]+\s+){0,2}?(?:listings?|gig\s+listings?|service\s+listings?)\b[^.!?:;\n]{0,30}?\b(?:on|at)\s+${MARKET_NAME}`),
  english(String.raw`\bfirst\s+${MARKET_NAME}\s+(?:listings?|service\s+listings?|seller\s+profile|shop|store|storefront)\b`),
  // Paraphrases: offering, showcasing or selling one's own services or skills on Legiit ("offer your SEO services on
  // Legiit"). "Your clients" or "your existing services" are an agency's or an existing seller's, not a new seller's.
  english(String.raw`\b(?:offer|offering|provide|providing|list|listing|showcase|showcasing|sell|selling|post|posting|publish|publishing|monetize|monetise|monetizing|monetising)\s+(?:your|my)\s+(?:own\s+)?(?:(?!(?:clients?|customers?|team|buyers?|existing|current|live)\b)[\w-]+\s+){0,3}?(?:services?|skills?|expertise|talents?|gigs?|work|offers?)\b[^.!?:;\n]{0,25}?\b(?:on|at|through|via|with)\s+${MARKET_NAME}`),
  english(String.raw`\b(?:offer|sell|pitch|showcase)\s+(?:your|my)\s+(?:[\w-]+\s+){0,3}?(?:services?|skills?|expertise|talents?|gigs?|work)\s+to\s+(?:thousands|millions|hundreds)\s+of\s+(?:[\w-]+\s+)?(?:buyers|clients|customers)\b`),
  // Earning, working or freelancing as a seller on Legiit ("earn as a freelancer on Legiit", "freelance on Legiit").
  english(String.raw`\b(?:earn|earning|work|working|freelance|freelancing|sell|selling|make\s+money|making\s+money|get\s+paid|getting\s+paid|make\s+a\s+living|making\s+a\s+living|start|starting|launch|launching)\b(?:\s+[\w'-]+){0,3}?\s+as\s+(?:a|an)\s+${EN_MOD}{0,2}${EN_ROLE}\s+(?:on|at|through|via|with|for)\s+${MARKET_NAME}`),
  english(String.raw`\bfreelanc(?:e|ing)\s+(?:(?:full-time|part-time|full\s+time|part\s+time|from\s+home|remotely|online|today|now)\s+)?(?:on|at|with|through|via|for)\s+${MARKET_NAME}`),
  english(String.raw`\b(?:earn|earning|make|making|generate|generating)\s+(?:(?:extra|more|real|good|some|side|passive|steady|full-time|part-time)\s+)*(?:money|income|cash|a\s+living|a\s+salary)\b[^.!?:;\n]{0,30}?\b(?:on|at|through|via|with|from|selling\s+on)\s+${MARKET_NAME}`),
  english(String.raw`\b(?:earn|earning)\s+(?:on|at|through|via)\s+${MARKET_NAME}`),
  english(String.raw`\b(?:get|getting)\s+paid\b${EN_NOT_AFFILIATE_GAP(30)}\b(?:on|at|through|via)\s+${MARKET_NAME}`),
  english(String.raw`\b(?:get|getting)\s+paid\s+(?:to|for)\s+(?:freelanc\w*|sell\w*)\b`),
  english(String.raw`\b(?:make|making)\s+money\s+(?:as\s+(?:a|an)\s+${EN_MOD}{0,2}${EN_ROLE}|(?:by\s+)?(?:selling|freelancing)\b)`),
  english(String.raw`\b(?:monetize|monetise|monetizing|cash\s+in\s+on)\s+your\s+(?:[\w-]+\s+){0,2}?(?:skills?|talents?|expertise|hobby|passion)\b[^.!?:;\n]{0,25}?\b(?:on|at|through|via|with)\s+${MARKET_NAME}`),
  // Selling there, said as an invitation ("sell on Legiit", "why sell on Legiit?", "you can sell it on Legiit").
  // A description of existing supply ("sellers who sell on Legiit") is not one.
  english(String.raw`(?:^|[.!?:;,\n]\s*|\b(?:to|can|could|why|and|or|now|today|then|should|start|begin|also)\s+)sell\s+(?:[\w'-]+\s+){0,3}?(?:on|at|through|via|with)\s+${MARKET_NAME}`),
  english(String.raw`\b(?:start|begin|starting|beginning)\s+(?:[\w-]+\s+){0,2}?selling\b(?:\s+[\w'-]+){0,4}?\s+(?:on|at|with|through|via)\s+${MARKET_NAME}`),
  // Moving from buying to selling, in other words ("from buyer to seller", "buyers can also start selling").
  english(String.raw`\bfrom\s+(?:a\s+)?(?:buyer|customer|client)\s+(?:to|into)\s+(?:a\s+)?(?:seller|freelancer|vendor)\b`),
  english(String.raw`\b(?:buyers?|customers?)\s+(?:can|could|should|may)\s+(?:also\s+)?(?:become\s+(?:a\s+)?(?:sellers?|freelancers?)|start\s+selling|sell\b)`),
  // Legiit asking for sellers ("Legiit is looking for SEO freelancers", "now accepting new sellers").
  english(String.raw`\b${LEGIIT_NAME}\s+(?:is\s+|are\s+)?(?:looking\s+for|seeking|hiring|recruiting|wants|needs)\s+(?:new\s+|more\s+)?(?:[\w-]+\s+)?(?:sellers|freelancers|vendors|providers)\b`),
  english(String.raw`\b(?:now|currently|is|are|we're|we\s+are)\s+(?:accepting|onboarding|welcoming)\s+(?:new\s+|more\s+)?(?:sellers|freelancers|vendors|seller\s+applications)\b(?!')`),
  // Legiit hiring or recruiting its seller side ("Legiit is hiring", "recruiting SEO freelancers for Legiit",
  // "freelancers wanted on Legiit", "Legiit wants you as a seller"). A buyer's own job post ("SEO freelancer wanted",
  // "freelancers wanted? find them on Legiit") recruits nobody for Legiit and stays eligible.
  english(String.raw`\b${LEGIIT_NAME}\s+(?:is|are)\s+(?:now\s+|currently\s+|actively\s+|also\s+|still\s+)?(?:hiring|recruiting|onboarding)\b`),
  english(String.raw`\b(?:recruit|recruits|recruiting|recruited|onboard|onboards|onboarding|enlist|enlists|enlisting|sign(?:s|ing)?\s+up)\s+(?:new\s+|more\s+)?${EN_MOD}{0,2}${EN_ROLE}\s+(?:for|to|onto|into)\s+${MARKET_NAME}`),
  english(String.raw`\b(?:sellers|freelancers|vendors|gig\s+workers)\s+(?:are\s+)?(?:now\s+)?(?:wanted|needed)\s+(?:on|at|for|by)\s+${MARKET_NAME}`),
  english(String.raw`\b${MARKET_NAME}\s*(?:[:|-]\s*|\s+)(?:[\w-]+\s+)?(?:sellers|freelancers|vendors)\s+wanted\b(?!\s+by\b)`),
  english(String.raw`\b(?:${MARKET_NAME}|we)\s+(?:wants?|needs?)\s+you\s+(?:to\s+(?:sell\b|become\s+(?:a|an)\s+${EN_BECOME_MOD}{0,2}${EN_SELLER_ROLE}\b)|(?:on\s+(?:its|our|the)\s+(?:[\w-]+\s+)?(?:team|roster|side)\s+)?as\s+(?:a|an|one\s+of\s+(?:its|our))\s+${EN_MOD}{0,2}(?:${MARKET_NAME}\s+)?${EN_ROLE}\b)`),
  // The reader working or earning as a Legiit seller ("work from home as a Legiit freelancer", "want to work as a
  // freelancer?"). Doing more of it ("sell more as a Legiit seller") speaks to people who already sell (OD-12).
  english(String.raw`\b(?:work|works|working|earn|earning|freelance|freelancing|sell|selling|make\s+money|making\s+money|get\s+paid|getting\s+paid|make\s+a\s+living|making\s+a\s+living|thrive|succeed|start|starting|launch|launching|join|joining)\b(?!\s+(?:more|better|faster|smarter|bigger|higher)\b)(?:\s+[\w'-]+){0,4}?\s+as\s+(?:a|an)\s+${EN_MOD}{0,2}${MARKET_NAME}\s+(?:[\w-]+\s+)?${EN_ROLE}\b(?!')`),
  english(String.raw`\b(?:want|wants|wanna|wish|ready|looking|hoping|dreaming|planning|time|how)\s+to\s+(?:work|earn|freelance|make\s+money|make\s+a\s+living|get\s+paid|start\s+(?:working|earning|freelancing))\b(?:\s+[\w'-]+){0,3}?\s+as\s+(?:a|an)\s+${EN_MOD}{0,2}${EN_SELLER_ROLE}\b(?!')`),
  // Clients found on Legiit for the reader ("get clients on Legiit", "your next client is waiting on Legiit"). Clients
  // won with what a business buys on Legiit ("get more clients with local SEO from Legiit freelancers"), clients found
  // with Legiit Leads and a buyer's project delivered on Legiit are not.
  english(String.raw`\b(?:get|gets|getting|find|finding|land|landing|win|winning|score|scoring|book|booking|attract|attracting|meet|meeting|reach|reaching|connect\s+with|connecting\s+with)\s+(?:(?:your|more|new|paying|real|quality|high-paying|high-value|steady|regular|repeat|global|international|direct|first|ideal|dream)\s+){0,3}(?:[\w-]+\s+)?(?:clients|customers|buyers|jobs|projects|freelance\s+work)\s+(?:directly\s+)?(?:on|at|through|via|using)\s+${MARKET_NAME}\b(?![^.!?\n]*\b(?:done|delivered|completed|finished)\b)`),
  english(String.raw`\b${EN_POSSESSIVE}\s+(?:next|new|future|ideal|dream|perfect|first)\s+(?:[\w-]+\s+)?${EN_SELLER_GAIN}(?:\s+(?:is|are|could\s+be|might\s+be|may\s+be|will\s+be|can\s+be))?(?:\s+(?:already|right|just|all))?(?:\s+(?:waiting|searching|looking|browsing|shopping|hiring))?(?:\s+for\s+you)?\s+(?:on|at|via|through|in)\s+${MARKET_NAME}\b${EN_BUYER_ORDER_TAIL}`),
  english(String.raw`\byour\s+(?:[\w-]+\s+)?(?:clients|customers|buyers)\s+(?:are|could\s+be|might\s+be|will\s+be|can\s+be)\s+(?:(?:already|right|all|just)\s+)?(?:(?:waiting|searching|looking|browsing|shopping|hiring)\s+(?:for\s+you\s+)?)?(?:on|at|via|through)\s+${MARKET_NAME}\b`),
  // Clients finding the reader there ("let them find you on Legiit" after "clients", "clients find you on Legiit",
  // "Legiit, where clients find you"). A buyer's brief that freelancers answer is not.
  english(String.raw`\b(?:clients|customers|buyers)\b[^!?\n]{0,40}?\blet\s+them\s+(?:find|discover|reach|hire|book|come\s+to)\s+you\s+(?:directly\s+)?(?:on|at|via|through)\s+${MARKET_NAME}`),
  english(String.raw`\b(?:let\s+)?(?:(?:the\s+)?(?:right|new|more|paying|real)\s+)?(?:clients|customers|buyers)\s+(?:will\s+|can\s+)?(?:find|discover|reach|hire|book|come\s+to)\s+you\s+(?:directly\s+)?(?:on|at|via|through)\s+${MARKET_NAME}`),
  english(String.raw`\b${MARKET_NAME}\b[^.!?:;\n]{0,25}?\bwhere\s+(?:the\s+)?(?:clients|customers|buyers)\s+(?:find|discover|hire|book|pay|come\s+to)\s+(?:you|freelancers\s+like\s+you)\b`),
  // Wanting more people like the reader on the seller side ("Legiit needs more SEO experts like you", "buyers are
  // waiting for sellers like you on Legiit"). "Buyers like you" and "businesses like you" are buyers.
  english(String.raw`\b${MARKET_NAME}\b[^.!?:;\n]{0,40}?\b(?:needs?|wants?|is\s+looking\s+for|are\s+looking\s+for|is\s+searching\s+for|could\s+use|welcomes?|waiting\s+for)\s+(?:more\s+)?(?:[\w-]+\s+){0,2}?${LIKE_ROLE}\s+like\s+you\b`),
  english(String.raw`\b(?:needs?|wants?|looking\s+for|searching\s+for|waiting\s+for|could\s+use|welcomes?)\s+(?:more\s+)?(?:[\w-]+\s+){0,2}?${LIKE_ROLE}\s+like\s+you\b[^.!?:;\n]{0,30}?\b(?:on|at|to)\s+${MARKET_NAME}`),
  english(String.raw`\b${LIKE_ROLE}\s+like\s+you\s+(?:are\s+)?(?:already\s+)?(?:on|at|join(?:ing)?|selling\s+on|earning\s+on|thriving\s+on|succeed(?:ing)?\s+on)\s+${MARKET_NAME}`),
  // Skills turned into income there ("turn your design skills into income on Legiit", "put your SEO skills to work for
  // Legiit buyers", "your skills deserve buyers: find them on Legiit"). A buyer's website or budget is not a skill.
  english(String.raw`\b(?:turn|turning|convert|converting)\s+your\s+(?:[\w-]+\s+){0,2}?(?:skills?|talents?|expertise|hobby|passion|know-how|craft)\s+into\s+(?:(?:real|extra|steady|a\s+steady|a\s+full-time|full-time|side)\s+)?(?:income|money|cash|a\s+business|a\s+living|a\s+career|paychecks?|profit|sales|clients)\b[^.!?:;\n]{0,25}?\b(?:on|at|with|via|through)\s+${MARKET_NAME}`),
  english(String.raw`\bput\s+your\s+(?:[\w-]+\s+){0,2}?(?:skills?|talents?|expertise|experience|know-how|craft)\s+to\s+work\b[^.!?:;\n]{0,30}?\b(?:${MARKET_NAME}|for\s+(?:real\s+|paying\s+)?(?:buyers|clients|customers))\b`),
  english(String.raw`\byour\s+(?:[\w-]+\s+){0,2}?(?:skills?|talents?|expertise|craft|services|gigs?)\s+(?:deserves?|needs?|could\s+use)\s+(?:more\s+|real\s+|paying\s+|new\s+)?(?:buyers|clients|customers)\b(?:\s+(?:on|at)\s+${MARKET_NAME}|[.!?:;,]?\s+(?:find|meet|reach|get)\s+them\s+(?:on|at|via|through)\s+${MARKET_NAME})`),
  // Starting to earn there ("start earning from your writing on Legiit"). Earning more from a buyer's own website or
  // budget is not selling.
  english(String.raw`\b(?:start|begin|starting|beginning)\s+(?:earning|selling|freelancing|making\s+money|getting\s+paid)\s+(?:(?:today|now|online|from\s+home|right\s+away)\s+)?(?:from\s+your\s+(?:own\s+)?(?:[\w-]+\s+)?(?:skills?|writing|designs?|talents?|expertise|craft|work|services|art|photos|photography|videos|code|knowledge)\s+)?(?:on|at|via|through|with)\s+${MARKET_NAME}`),
  // A marketplace offered as the place to sell or to start freelancing ("Legiit is the best place to launch your
  // freelance career"). The best place to find a freelancer is a buyer's.
  english(String.raw`\b${MARKET_NAME}\s+(?:is|'s)\s+(?:the\s+|a\s+)?(?:best|perfect|right|easiest|ideal|fastest|smartest|simplest|great|good)\s+(?:place|way|platform|marketplace|spot|site)\s+to\s+(?:sell\b|earn\b|freelance\b|get\s+paid|make\s+money|(?:find|get|land|win)\s+(?:new\s+|more\s+|your\s+(?:first\s+)?)?(?:clients|buyers|customers|gigs|freelance\s+work)\b|(?:launch|start|grow|build|kickstart|begin)\s+(?:your|a)\s+(?:own\s+)?(?:new\s+)?(?:freelance|freelancing|gig|side|solo|selling)\b)`),
  // Going freelance ("ready to go freelance?").
  english(String.raw`\b(?:go|goes|going|gone|went)\s+(?:full-time\s+|fully\s+)?freelance\b(?!\s+(?:writers?|designers?|copywriters?|developers?|marketers?|talent|experts?|pros?|help|support|services?)\b)`),
  // Growing a freelance business by joining Legiit, or on it. An agency growing by what it buys on Legiit, or a
  // freelancer growing with software Legiit sells, is a customer.
  english(String.raw`\b(?:grow|grows|growing|build|building|scale|scaling|start|starting|launch|launching|boost|boosting|expand|expanding|kickstart|kick-start|jumpstart|jump-start)\s+(?:your|a|my|their)\s+(?:own\s+)?(?:new\s+)?(?:freelance|freelancing|freelancer|gig|side|solo|one-person)(?:\s+[\w-]+)?\s+(?:business|career|hustle|income|practice|brand)\b[^.!?:;\n]{0,30}?\b(?:on|by\s+(?:joining|selling\s+on|listing\s+on|freelancing\s+on|signing\s+up\s+(?:on|with|for|at))|(?:and|to)\s+join|joining)\s+${MARKET_NAME}`),
  // Being one's own boss by selling there ("be your own boss on Legiit", "... as a Legiit freelancer"). "Be your own boss
  // with Legiit" alone is also said to people starting a business who buy their logo or website, and is left eligible.
  english(String.raw`\bbe\s+your\s+own\s+boss\s+(?:(?:today|now|again|at\s+last)\s+)?(?:on\s+${MARKET_NAME}|as\s+(?:a|an)\s+${EN_MOD}{0,2}(?:${MARKET_NAME}\s+)?${EN_SELLER_ROLE}\b|(?:by\s+)?(?:selling|freelancing)\b|and\s+(?:sell|freelance|start\s+selling)\b)`),
  // Spanish
  { lang: "es", re: /\b(?:conviertete|hazte)\s+(?:en\s+)?(?:un\s+)?(?:vendedor|freelancer|proveedor)\b/ },
  { lang: "es", re: /\b(?:empieza|comienza)\s+a\s+vender\b/ },
  { lang: "es", re: /\bvende\s+tus\s+servicios\b/ },
  { lang: "es", re: /\b(?:encuentra|consigue)\s+(?:trabajo|empleos?|clientes)\s+(?:freelance|como\s+freelancer)\b/ },
  { lang: "es", re: /\bgana\s+dinero\s+(?:como\s+freelancer|vendiendo)\b/ },
  // Spanish, structural (seller-rule/2): a way in with the place and the role, becoming one, first clients, sales and
  // listings, and the paraphrases ("únete a Legiit como freelancer", "consigue tu primer cliente en Legiit").
  spanish(String.raw`\b(?:unete|unanse|registrate|registrese|inscribete|inscribase|apuntate|date\s+de\s+alta|empieza|comienza|empiece|comience)\s+(?:(?:a|en|con)\s+)?(?:${MARKET_NAME}|nosotros|nuestra\s+(?:plataforma|comunidad|red))?\s*(?:hoy\s+|ya\s+|gratis\s+)?como\s+(?:un[ao]?\s+)?(?:[\w-]+\s+)?(?:vendedor(?:a|es)?|freelancers?|freelance|proveedor(?:a|es)?|profesional(?:es)?\s+independientes?|trabajador(?:a)?\s+independiente)\b`),
  spanish(String.raw`\b(?:conviertete|conviertase|hazte|hagase|vuelvete)\s+(?:en\s+)?(?:un[ao]?\s+)?(?:(?!mejor|top)[\w-]+\s+)?(?:vendedor(?:a)?|freelancer|freelance|proveedor(?:a)?)\b`),
  spanish(String.raw`\b(?:unete|unanse)\s+a\s+(?:la|nuestra)\s+(?:comunidad|red|equipo)\s+de\s+(?:[\w-]+\s+)?(?:vendedores|freelancers|proveedores)\b`),
  spanish(String.raw`\b(?:tu|tus|su|sus)\s+(?:primer|primeros|primera|primeras)\s+(?:[\w-]+\s+)?(?:clientes?|ventas?|comprador(?:es)?|ingresos)\b[^.!?:;\n]{0,30}?\b(?:en|a\s+traves\s+de|con|desde)\s+${MARKET_NAME}`),
  spanish(String.raw`\b(?:consigue|consiga|obten|obtenga|gana|recibe|reciba|logra|logre|cierra|cierre|encuentra|encuentre)\s+(?:tu|tus|su|sus)\s+(?:primer|primeros|primera|primeras)\s+(?:[\w-]+\s+)?(?:clientes?|ventas?|pedidos?|encargos?|comprador(?:es)?|trabajos?|proyectos?|gigs?)\b(?![^.!?\n]*\b(?:descuento|cupon|entregad[oa]s?|\d+\s*%))[^.!?:;\n]{0,30}?\b(?:en|a\s+traves\s+de|desde)\s+${MARKET_NAME}`),
  spanish(String.raw`\b(?:consigue|consiga|encuentra|encuentre|gana|obten|obtenga)\s+(?:(?:tu|tus|su|sus)\s+)?(?:(?:primer|primeros|primera|primeras)\s+)?(?:clientes?|trabajos?|proyectos?|encargos?)\s+(?:como\s+freelancer|freelance)\b`),
  spanish(String.raw`\b(?:crea|cree|crear|publica|publique|publicar|lanza|lance|sube|suba|anade|anada|configura|configure|ofrece|ofrezca|vende|venda)\s+(?:tu|su|tus|sus)\s+(?:primer|primera|primeros|primeras)\s+(?:[\w-]+\s+){0,2}?(?:servicios?|gigs?|anuncios?|ofertas?|perfil(?:\s+de\s+vendedor)?|paquetes?)\b`),
  spanish(String.raw`\b(?:ofrece|ofrezca|ofrecer|vende|venda|vender|publica|publique|muestra|muestre)\s+(?:tus|sus)\s+(?:propios\s+)?(?:[\w-]+\s+)?(?:servicios|habilidades|conocimientos|talentos?|gigs)\b[^.!?:;\n]{0,25}?\b(?:en|a\s+traves\s+de)\s+${MARKET_NAME}`),
  spanish(String.raw`\b(?:gana|gane|ganar|genera|genere|generar)\s+(?:(?:mas|un|algo\s+de|tu)\s+)?(?:dinero|ingresos|plata|un\s+sueldo|la\s+vida)\b[^.!?:;\n]{0,30}?\b(?:en\s+${MARKET_NAME}|como\s+(?:[\w-]+\s+)?(?:freelancer|vendedor|proveedor)|vendiendo)`),
  spanish(String.raw`\b(?:vende|venda|vender)\s+(?:[\w-]+\s+){0,2}?en\s+${MARKET_NAME}`),
  spanish(String.raw`\b(?:trabaja|trabaje|trabajar)\s+como\s+(?:un[ao]?\s+)?(?:[\w-]+\s+)?(?:freelancer|freelance|vendedor|proveedor)\s+(?:en|con|para)\s+${MARKET_NAME}`),
  spanish(String.raw`\b${MARKET_NAME}\s+(?:busca|esta\s+buscando|necesita|recluta)\s+(?:nuevos\s+|mas\s+)?(?:vendedores|freelancers|proveedores)\b`),
  spanish(String.raw`\b(?:consigue|consiga|encuentra|encuentre|gana|gane|obten|obtenga|atrae|atraiga|conecta\s+con)\s+(?:(?:tus|sus|mas|nuevos|tus\s+primeros)\s+)?(?:[\w-]+\s+)?(?:clientes|compradores|proyectos|trabajos)\s+(?:en|a\s+traves\s+de)\s+${MARKET_NAME}`),
  spanish(String.raw`\b${MARKET_NAME}\s+(?:esta\s+)?(?:contratando|reclutando)\b|\bse\s+buscan\s+(?:[\w-]+\s+)?(?:vendedores|freelancers|proveedores)\s+(?:en|para)\s+${MARKET_NAME}`),
  spanish(String.raw`\b(?:trabaja|trabaje|gana|gane|vende|venda)\b(?:\s+[\w-]+){0,3}?\s+como\s+(?:un[ao]?\s+)?(?:[\w-]+\s+)?(?:freelancer|vendedor|proveedor)\s+de\s+${MARKET_NAME}`),
  // Portuguese
  { lang: "pt", re: /\b(?:torne-se|seja)\s+(?:um\s+)?(?:vendedor|freelancer|fornecedor)\b/ },
  { lang: "pt", re: /\bcomece\s+a\s+vender\b/ },
  { lang: "pt", re: /\bvenda\s+seus\s+servicos\b/ },
  { lang: "pt", re: /\b(?:encontre|consiga)\s+(?:trabalhos?|clientes)\s+(?:freelance|como\s+freelancer)\b/ },
  // Portuguese, structural (seller-rule/2) ("junte-se ao Legiit como freelancer", "conquiste seu primeiro cliente no Legiit").
  portuguese(String.raw`\b(?:junte-se|juntem-se|cadastre-se|cadastrem-se|inscreva-se|registre-se|entre|participe|comece)\s+(?:(?:a|ao|na|no|em)\s+)?(?:${MARKET_NAME}|nos|nossa\s+(?:plataforma|comunidade|rede))?\s*(?:hoje\s+|ja\s+|gratis\s+)?como\s+(?:um[a]?\s+)?(?:[\w-]+\s+)?(?:vendedor(?:a|es)?|freelancers?|fornecedor(?:a|es)?|prestador(?:a)?(?:\s+de\s+servicos)?|profissional\s+autonomo)\b`),
  portuguese(String.raw`\b(?:torne-se|tornar-se|seja|ser|vire|virar)\s+(?:um[a]?\s+)?(?:(?!melhor|top)[\w-]+\s+)?(?:vendedor(?:a)?|freelancer|fornecedor(?:a)?)\s+(?:no|na|do|da|em)\s+${MARKET_NAME}`),
  portuguese(String.raw`\b(?:torne-se|vire)\s+(?:um[a]?\s+)?(?:(?!melhor|top)[\w-]+\s+)?(?:vendedor(?:a)?|freelancer|fornecedor(?:a)?)\b`),
  portuguese(String.raw`\b(?:seu|seus|sua|suas|teu|tua)\s+(?:primeiro|primeiros|primeira|primeiras)\s+(?:[\w-]+\s+)?(?:clientes?|vendas?|comprador(?:es)?)\b[^.!?:;\n]{0,30}?\b(?:no|na|em|pelo|pela|com|atraves\s+do)\s+${MARKET_NAME}`),
  portuguese(String.raw`\b(?:conquiste|consiga|ganhe|receba|obtenha|feche|encontre)\s+(?:seu|seus|sua|suas)\s+(?:primeiro|primeiros|primeira|primeiras)\s+(?:[\w-]+\s+)?(?:clientes?|vendas?|pedidos?|trabalhos?|projetos?|comprador(?:es)?|gigs?)\b(?![^.!?\n]*\b(?:desconto|cupom|entregues?|\d+\s*%))[^.!?:;\n]{0,30}?\b(?:no|na|em|pelo|pela)\s+${MARKET_NAME}`),
  portuguese(String.raw`\b(?:conquiste|consiga|ganhe|encontre)\s+(?:(?:seu|seus|sua|suas)\s+)?(?:(?:primeiro|primeiros|primeira|primeiras)\s+)?(?:clientes?|trabalhos?|projetos?)\s+(?:como\s+freelancer|freelance)\b`),
  portuguese(String.raw`\b(?:crie|criar|publique|publicar|lance|lancar|cadastre|cadastrar|anuncie|anunciar|ofereca|oferecer|venda|vender)\s+(?:seu|sua|seus|suas)\s+(?:primeiro|primeira|primeiros|primeiras)\s+(?:[\w-]+\s+){0,2}?(?:servicos?|gigs?|anuncios?|ofertas?|perfil(?:\s+de\s+vendedor)?|pacotes?)\b`),
  portuguese(String.raw`\b(?:ofereca|oferecer|venda|vender|anuncie|anunciar|mostre|publique)\s+(?:seus|suas)\s+(?:proprios\s+|proprias\s+)?(?:[\w-]+\s+)?(?:servicos|habilidades|talentos?|gigs)\b[^.!?:;\n]{0,25}?\b(?:no|na|em|pelo|pela)\s+${MARKET_NAME}`),
  portuguese(String.raw`\b(?:ganhe|ganhar|fature|faturar|gere|gerar)\s+(?:(?:mais|um|uma)\s+)?(?:dinheiro|renda(?:\s+extra)?)\b[^.!?:;\n]{0,30}?\b(?:(?:no|na|em|pelo)\s+${MARKET_NAME}|como\s+(?:[\w-]+\s+)?(?:freelancer|vendedor|fornecedor)|vendendo)`),
  portuguese(String.raw`\b(?:venda|vender)\s+(?:[\w-]+\s+){0,2}?(?:no|na|pelo)\s+${MARKET_NAME}`),
  portuguese(String.raw`\btrabalhe\s+como\s+(?:um[a]?\s+)?(?:[\w-]+\s+)?(?:freelancer|vendedor|fornecedor)\b`),
  portuguese(String.raw`\b${MARKET_NAME}\s+(?:procura|busca|esta\s+procurando|precisa\s+de|recruta)\s+(?:novos\s+|mais\s+)?(?:vendedores|freelancers|fornecedores)\b`),
  portuguese(String.raw`\b(?:consiga|encontre|conquiste|ganhe|atraia)\s+(?:(?:seus|mais|novos)\s+)?(?:[\w-]+\s+)?(?:clientes|compradores|projetos|trabalhos)\s+(?:no|na|pelo|pela|em)\s+${MARKET_NAME}`),
  portuguese(String.raw`\b${MARKET_NAME}\s+(?:esta\s+)?(?:contratando|recrutando)\b`),
  portuguese(String.raw`\b(?:trabalhe|ganhe|venda)\b(?:\s+[\w-]+){0,3}?\s+como\s+(?:um[a]?\s+)?(?:[\w-]+\s+)?(?:freelancer|vendedor|fornecedor)\s+(?:do|da)\s+${MARKET_NAME}`),
  // French
  { lang: "fr", re: /\bdevene[zr]\s+(?:un\s+)?(?:vendeur|freelance|prestataire)\b/ },
  { lang: "fr", re: /\bcommence[zr]\s+a\s+vendre\b/ },
  { lang: "fr", re: /\bvende[zr]\s+vos\s+services\b/ },
  { lang: "fr", re: /\btrouve[zr]\s+des\s+missions\s+(?:freelance|en\s+freelance)\b/ },
  // French, structural (seller-rule/2) ("rejoignez Legiit en tant que freelance", "trouvez votre premier client sur Legiit").
  french(String.raw`\b(?:rejoigne[zr]|rejoins|inscrive[zr]-vous|inscris-toi|enregistrez-vous|commence[zr]|lance[zr]-vous|lance-toi)\s+(?:(?:sur|a|chez)\s+)?(?:${MARKET_NAME}|nous|notre\s+(?:plateforme|communaute|reseau|marketplace|place\s+de\s+marche))?\s*(?:des\s+aujourd'hui\s+|aujourd'hui\s+|gratuitement\s+)?(?:en\s+tant\s+que|comme)\s+(?:un[e]?\s+)?(?:[\w-]+\s+)?(?:vendeur|vendeuse|freelances?|prestataires?|independant(?:e)?s?|auto-entrepreneur)\b`),
  french(String.raw`\b(?:devene[zr]|deviens|devenir)\s+(?:un[e]?\s+)?(?:(?!meilleur|top|plus)[\w-]+\s+)?(?:vendeur|vendeuse|freelances?|prestataire|independant(?:e)?)\b`),
  french(String.raw`\b(?:votre|vos|ton|tes)\s+(?:premier|premiers|premiere|premieres)\s+(?:[\w-]+\s+)?(?:clients?|ventes?|acheteurs?|revenus)\b[^.!?:;\n]{0,30}?\b(?:sur|via|grace\s+a|avec)\s+${MARKET_NAME}`),
  french(String.raw`\b(?:recevez|recois|obtenez|obtiens|decrochez|decroche|trouvez|trouve|gagnez|gagne|signez|signe|remportez|remporte|realisez|realise)\s+(?:votre|vos|ton|tes)\s+(?:premier|premiers|premiere|premieres)\s+(?:[\w-]+\s+)?(?:clients?|ventes?|commandes?|missions?|contrats?|projets?|acheteurs?|gigs?)\b(?![^.!?\n]*\b(?:remise|reduction|livree?s?|\d+\s*%))[^.!?:;\n]{0,30}?\b(?:sur|via|grace\s+a)\s+${MARKET_NAME}`),
  french(String.raw`\b(?:trouvez|trouve|decrochez|decroche|obtenez|gagnez)\s+(?:(?:votre|vos|ton|tes|des)\s+)?(?:(?:premier|premiers|premiere|premieres)\s+)?(?:clients?|missions?|contrats?|projets?)\s+(?:en\s+(?:tant\s+que\s+)?freelance|freelance|comme\s+freelance|en\s+independant)\b`),
  french(String.raw`\b(?:creez|cree|creer|publiez|publie|publier|lancez|lance|lancer|mettez\s+en\s+ligne|mets\s+en\s+ligne|proposez|propose|proposer|ajoutez|ajoute|vendez|vends)\s+(?:votre|ton|vos|tes)\s+(?:premier|premiere|premiers|premieres)\s+(?:[\w-]+\s+){0,2}?(?:services?|gigs?|annonces?|offres?|prestations?|profil(?:\s+de)?\s+vendeur|boutiques?)\b`),
  french(String.raw`\b(?:proposez|propose|offrez|offre|vendez|vends|publiez|montrez)\s+(?:vos|tes)\s+(?:propres\s+)?(?:[\w-]+\s+)?(?:services|competences|talents?|prestations)\b[^.!?:;\n]{0,25}?\b(?:sur|via)\s+${MARKET_NAME}`),
  french(String.raw`\b(?:gagnez|gagne|gagner)\s+(?:de\s+l'argent|des\s+revenus|un\s+revenu|votre\s+vie|ta\s+vie|un\s+complement\s+de\s+revenu)\b[^.!?:;\n]{0,30}?\b(?:sur\s+${MARKET_NAME}|en\s+(?:tant\s+que\s+)?(?:freelance|vendeur|independant)|comme\s+(?:freelance|vendeur)|en\s+vendant)`),
  french(String.raw`\b(?:vendez|vends|vendre)\s+(?:[\w-]+\s+){0,2}?sur\s+${MARKET_NAME}`),
  french(String.raw`\btravaille[zr]?\s+(?:en\s+(?:tant\s+que\s+)?|comme\s+)(?:freelance|independant|vendeur)\s+(?:sur|avec|via)\s+${MARKET_NAME}`),
  french(String.raw`\b${MARKET_NAME}\s+(?:recrute|cherche|recherche)\s+(?:de\s+nouveaux\s+|des\s+|plus\s+de\s+)?(?:vendeurs|freelances|prestataires)\b`),
  french(String.raw`\b(?:trouvez|trouve|decrochez|decroche|obtenez|gagnez|attirez|attire)\s+(?:(?:vos|tes|des|plus\s+de|de\s+nouveaux)\s+)?(?:[\w-]+\s+)?(?:clients|acheteurs|missions|projets|contrats)\s+(?:sur|via|grace\s+a)\s+${MARKET_NAME}`),
  french(String.raw`\b${MARKET_NAME}\s+(?:recrute|embauche)\b`),
  french(String.raw`\b(?:travaillez|travaille|gagnez|vendez)\b(?:\s+[\w'-]+){0,3}?\s+(?:en\s+tant\s+que|comme)\s+(?:[\w-]+\s+)?(?:freelance|vendeur|prestataire)\s+(?:de|sur|chez)\s+${MARKET_NAME}`),
  // German
  // "Anbieter werden verglichen" is the passive, said of providers a buyer compares, not an invitation.
  { lang: "de", re: /\bwerden?\s+(?:sie\s+)?(?:verkaufer|freelancer|anbieter)\b(?!\s+(?:verglichen|gepruft|bewertet|beauftragt|bezahlt|ausgewahlt|vorgestellt|gelistet|empfohlen)\b)/ },
  { lang: "de", re: /\bverkaufe[n]?\s+(?:sie\s+)?(?:deine|ihre)\s+dienstleistungen\b/ },
  { lang: "de", re: /\b(?:freelance|freiberufliche)[- ]?(?:auftrage|jobs|projekte)\s+finden\b/ },
  { lang: "de", re: /\bjetzt\s+(?:als\s+(?:verkaufer|freelancer)\s+)?(?:verkaufen|anmelden)\b/ },
  // German, structural (seller-rule/2) ("tritt Legiit als Freelancer bei", "gewinne deinen ersten Kunden auf Legiit").
  // Only the imperative "werde" or "werden Sie": "werden" alone is also the passive ("Anbieter werden verglichen").
  german(String.raw`\b(?:werde|werden\s+sie)\s+(?:jetzt\s+|heute\s+|auch\s+)?(?:ein(?:e|en)?\s+)?(?:(?!besser|top|erfolgreich)[\w-]+[- ])?(?:verkaufer(?:in)?|freelancer(?:in)?|anbieter(?:in)?|dienstleister(?:in)?|selbststandig)\b`),
  german(String.raw`\bwie\s+werde\s+ich\s+(?:ein(?:e)?\s+)?(?:[\w-]+[- ])?(?:verkaufer(?:in)?|freelancer(?:in)?|anbieter(?:in)?)\b`),
  german(String.raw`\b(?:registriere\s+dich|registrieren\s+sie\s+sich|melde\s+dich|melden\s+sie\s+sich|tritt|treten\s+sie|starte|starten\s+sie)\s+(?:(?:jetzt|heute|kostenlos|gratis)\s+)*(?:(?:bei|auf)\s+)?(?:${MARKET_NAME}\s+|uns\s+)?(?:(?:jetzt|heute|kostenlos)\s+)*als\s+(?:[\w-]+[- ])?(?:verkaufer(?:in)?|freelancer(?:in)?|anbieter(?:in)?|dienstleister(?:in)?)\b`),
  german(String.raw`\bals\s+(?:[\w-]+[- ])?(?:verkaufer(?:in)?|freelancer(?:in)?|anbieter(?:in)?)\s+(?:bei|auf)\s+${MARKET_NAME}\s+(?:anmelden|registrieren|starten|beitreten|loslegen|durchstarten|verkaufen|geld\s+verdienen|arbeiten|mitmachen)\b`),
  german(String.raw`\b(?:dein(?:en|e)?|ihr(?:en|e)?)\s+erst(?:en|e|er)\s+(?:[\w-]+\s+)?(?:kunden|kundin|verkauf|verkaufe|kaufer|auftraggeber)\b[^.!?:;\n]{0,30}?\b(?:auf|bei|uber|mit)\s+${MARKET_NAME}`),
  german(String.raw`\b(?:gewinne|gewinnen\s+sie|finde|finden\s+sie|erhalte|erhalten\s+sie|bekomme|bekommen\s+sie|hole\s+dir|holen\s+sie\s+sich|sichere\s+dir|sichern\s+sie\s+sich|lande|landen\s+sie)\s+(?:dein(?:en|e)?|ihr(?:en|e)?)\s+erst(?:en|e|er)\s+(?:[\w-]+\s+)?(?:kunden|auftrag|auftrage|verkauf|kaufer|job|projekt|gig)\b(?![^.!?\n]*\b(?:rabatt|gutschein|geliefert|\d+\s*%))[^.!?:;\n]{0,30}?\b(?:auf|bei|uber)\s+${MARKET_NAME}`),
  german(String.raw`\b(?:finde|finden\s+sie|gewinne|gewinnen\s+sie|erhalte)\s+(?:(?:dein(?:en|e)?|ihr(?:en|e)?)\s+(?:erst(?:en|e|er)\s+)?)?(?:freelance|freelancer|freiberufliche)[- ]?(?:kunden|auftrage|auftrag|jobs|projekte)\b`),
  german(String.raw`\b(?:erstelle|erstellen\s+sie|veroffentliche|veroffentlichen\s+sie|stelle|stellen\s+sie|lege|legen\s+sie|biete|bieten\s+sie|richte|richten\s+sie)\s+(?:dein(?:en|e|es)?|ihr(?:en|e|es)?)\s+erst(?:en|e|es)\s+(?:[\w-]+[- ]){0,2}?(?:angebot|gig|service|dienstleistung|inserat|verkauferprofil|anbieterprofil|shop)\b`),
  german(String.raw`\b(?:biete|bieten\s+sie|verkaufe|verkaufen\s+sie|prasentiere|prasentieren\s+sie)\s+(?:deine|ihre)\s+(?:eigenen\s+)?(?:[\w-]+[- ])?(?:dienstleistungen|leistungen|services|fahigkeiten|skills)\b[^.!?:;\n]{0,25}?\b(?:auf|bei|uber)\s+${MARKET_NAME}`),
  german(String.raw`\b(?:verdiene|verdienen\s+sie)\s+(?:[\w-]+\s+){0,2}?(?:geld|einkommen)\b[^.!?:;\n]{0,30}?\b(?:(?:auf|bei|uber)\s+${MARKET_NAME}|als\s+(?:[\w-]+[- ])?(?:freelancer|verkaufer|anbieter)|mit\s+(?:deinen|ihren)\s+(?:fahigkeiten|skills))`),
  german(String.raw`\b(?:verkaufe|verkaufen\s+sie)\s+(?:[\w-]+\s+){0,2}?(?:auf|bei|uber)\s+${MARKET_NAME}`),
  german(String.raw`\b(?:arbeite|arbeiten\s+sie)\s+als\s+(?:[\w-]+[- ])?(?:freelancer(?:in)?|verkaufer(?:in)?|anbieter(?:in)?)\s+(?:auf|bei|uber)\s+${MARKET_NAME}`),
  german(String.raw`\b${MARKET_NAME}\s+(?:sucht|rekrutiert)\s+(?:neue\s+|mehr\s+)?(?:verkaufer|freelancer|anbieter)\b`),
  german(String.raw`\b(?:finde|finden\s+sie|gewinne|gewinnen\s+sie|bekomme|bekommen\s+sie|erhalte|erhalten\s+sie|hole\s+dir)\s+(?:(?:neue|mehr|deine|ihre)\s+)?(?:[\w-]+\s+)?(?:kunden|kaufer|auftrage|auftraggeber|projekte)\s+(?:auf|bei|uber)\s+${MARKET_NAME}`),
  german(String.raw`\b${MARKET_NAME}\s+(?:stellt\s+ein|rekrutiert|sucht\s+(?:dich|sie)\b)`),
  german(String.raw`\b(?:arbeite|arbeiten\s+sie|verdiene|verdienen\s+sie|verkaufe|verkaufen\s+sie)\b(?:\s+[\w-]+){0,3}?\s+als\s+(?:[\w-]+[- ])?${MARKET_NAME}[- ](?:freelancer|verkaufer|anbieter)`),
  // Italian
  { lang: "it", re: /\bdiventa\s+(?:un\s+)?(?:venditore|freelancer|fornitore)\b/ },
  { lang: "it", re: /\binizia\s+a\s+vendere\b/ },
  { lang: "it", re: /\bvendi\s+i\s+tuoi\s+servizi\b/ },
  // Italian, structural (seller-rule/2) ("unisciti a Legiit come freelancer", "trova il tuo primo cliente su Legiit").
  italian(String.raw`\b(?:unisciti|unitevi|iscriviti|iscrivetevi|registrati|registratevi|entra|entrate|inizia|iniziate)\s+(?:(?:a|su|in)\s+)?(?:${MARKET_NAME}|noi|alla\s+nostra\s+(?:piattaforma|community|comunita|rete))?\s*(?:oggi\s+|subito\s+|gratis\s+)?come\s+(?:un[a']?\s*)?(?:[\w-]+\s+)?(?:venditore|venditrice|venditori|freelancer|freelance|fornitore|fornitori|libero\s+professionista)\b`),
  italian(String.raw`\b(?:diventa|diventate|diventare)\s+(?:un[a']?\s*)?(?:(?!miglior|top)[\w-]+\s+)?(?:venditore|venditrice|venditori|freelancer|freelance|fornitore|libero\s+professionista)\b`),
  italian(String.raw`\b(?:il\s+tuo|i\s+tuoi|la\s+tua|le\s+tue|il\s+suo|i\s+suoi|la\s+sua|le\s+sue)\s+prim[oaie]\s+(?:[\w-]+\s+)?(?:client[ei]|vendit[ae]|acquirent[ei]|guadagni)\b[^.!?:;\n]{0,30}?\b(?:su|tramite|con)\s+${MARKET_NAME}`),
  italian(String.raw`\b(?:trova|trovi|ottieni|ottenga|ricevi|riceva|conquista|conquisti|acquisisci|vinci|chiudi)\s+(?:il\s+tuo|i\s+tuoi|la\s+tua|le\s+tue|il\s+suo|la\s+sua)\s+prim[oaie]\s+(?:[\w-]+\s+)?(?:client[ei]|vendit[ae]|ordin[ei]|commess[ae]|incarichi|incarico|progett[oi]|lavor[oi]|gig)\b(?![^.!?\n]*\b(?:sconto|coupon|consegnat[oaie]|\d+\s*%))[^.!?:;\n]{0,30}?\b(?:su|tramite)\s+${MARKET_NAME}`),
  italian(String.raw`\b(?:trova|trovare|ottieni|conquista)\s+(?:(?:il\s+tuo|i\s+tuoi|la\s+tua|le\s+tue)\s+(?:prim[oaie]\s+)?)?(?:lavoro|lavori|client[ei]|incarichi|progetti)\s+(?:come\s+freelancer|freelance|da\s+freelance)\b`),
  italian(String.raw`\b(?:crea|crei|creare|pubblica|pubblichi|pubblicare|lancia|lanci|aggiungi|aggiunga|metti\s+online|offri|offra|vendi|venda)\s+(?:il\s+tuo|la\s+tua|i\s+tuoi|le\s+tue|il\s+suo|la\s+sua)\s+prim[oaie]\s+(?:[\w-]+\s+){0,2}?(?:servizi[o]?|gig|annunci[o]?|offert[ae]|profilo(?:\s+da)?\s+venditore|pacchett[oi])\b`),
  italian(String.raw`\b(?:offri|offra|proponi|vendi|venda|mostra|pubblica)\s+(?:i\s+tuoi|le\s+tue|i\s+suoi|le\s+sue)\s+(?:[\w-]+\s+)?(?:servizi|competenze|abilita|talenti|lavori)\b[^.!?:;\n]{0,25}?\b(?:su|tramite)\s+${MARKET_NAME}`),
  italian(String.raw`\bguadagna(?:re)?\s+(?:(?:soldi|denaro|un\s+reddito|reddito|da\s+vivere)\s+)?(?:[\w-]+\s+){0,2}?(?:su\s+${MARKET_NAME}|come\s+(?:[\w-]+\s+)?(?:freelancer|venditore|fornitore)|vendendo)`),
  italian(String.raw`\b(?:vendi|vendere|venda)\s+(?:[\w-]+\s+){0,2}?su\s+${MARKET_NAME}`),
  italian(String.raw`\b(?:lavora|lavorare|lavori)\s+come\s+(?:[\w-]+\s+)?(?:freelancer|venditore|libero\s+professionista)\s+(?:su|con|tramite)\s+${MARKET_NAME}`),
  italian(String.raw`\b${MARKET_NAME}\s+(?:cerca|sta\s+cercando|recluta)\s+(?:nuovi\s+|piu\s+)?(?:venditori|freelancer|fornitori)\b`),
  italian(String.raw`\b(?:trova|trovi|ottieni|conquista|acquisisci|attira|trovare)\s+(?:(?:i\s+tuoi|nuovi|piu)\s+)?(?:[\w-]+\s+)?(?:clienti|acquirenti|progetti|commesse|lavori)\s+(?:su|tramite)\s+${MARKET_NAME}`),
  italian(String.raw`\b${MARKET_NAME}\s+(?:sta\s+)?(?:assumendo|reclutando|assume)\b`),
  italian(String.raw`\b(?:lavora|guadagna|vendi)\b(?:\s+[\w-]+){0,3}?\s+come\s+(?:[\w-]+\s+)?(?:freelancer|venditore|fornitore)\s+(?:di|su)\s+${MARKET_NAME}`),
  // Dutch
  { lang: "nl", re: /\bword\s+(?:een\s+)?(?:verkoper|freelancer|aanbieder)\b/ },
  { lang: "nl", re: /\bbegin\s+met\s+verkopen\b/ },
  // Dutch, structural (seller-rule/2) ("word lid van Legiit als freelancer", "vind je eerste klant op Legiit").
  dutch(String.raw`\bword\s+(?:nu\s+|vandaag\s+|ook\s+)?(?:een\s+)?(?:(?!betere|top|lid)[\w-]+[- ])?(?:verkoper|freelancer|aanbieder|zzp'?er|zelfstandige|dienstverlener)\b`),
  dutch(String.raw`\b(?:word\s+lid\s+van|sluit\s+je\s+aan\s+bij|sluit\s+u\s+aan\s+bij|meld\s+je\s+(?:nu\s+|gratis\s+)?aan(?:\s+bij)?|registreer\s+je|registreer|schrijf\s+je\s+in|begin|start)\s+(?:(?:bij|op|van)\s+)?(?:${MARKET_NAME}|ons(?:\s+platform)?)?\s*(?:vandaag\s+|nu\s+|gratis\s+)?als\s+(?:[\w-]+[- ])?(?:verkoper|freelancer|aanbieder|zzp'?er|dienstverlener)\b`),
  dutch(String.raw`\bmeld\s+je\s+(?:[\w-]+\s+){0,3}?aan\s+als\s+(?:[\w-]+[- ])?(?:verkoper|freelancer|aanbieder|zzp'?er|dienstverlener)\b`),
  dutch(String.raw`\b(?:je|jouw|uw)\s+eerste\s+(?:[\w-]+\s+)?(?:klant|klanten|verkoop|verkopen|koper|kopers)\b[^.!?:;\n]{0,30}?\b(?:op|via|bij|met)\s+${MARKET_NAME}`),
  dutch(String.raw`\b(?:vind|krijg|win|haal|ontvang|scoor|land)\s+(?:je|jouw|uw)\s+eerste\s+(?:[\w-]+\s+)?(?:klanten?|opdracht(?:en)?|verkoop|verkopen|bestelling(?:en)?|kopers?|project(?:en)?|klus(?:sen)?|gigs?)\b(?![^.!?\n]*\b(?:korting|kortingscode|geleverd|\d+\s*%))[^.!?:;\n]{0,30}?\b(?:op|via|bij)\s+${MARKET_NAME}`),
  dutch(String.raw`\b(?:vind|krijg|win|haal)\s+(?:(?:je|jouw|uw)\s+(?:eerste\s+)?)?freelance[- ]?(?:opdrachten|opdracht|klanten|klussen|werk)\b`),
  dutch(String.raw`\b(?:maak|publiceer|plaats|lanceer|zet|bied)\s+(?:je|jouw|uw)\s+eerste\s+(?:[\w-]+[- ]){0,2}?(?:dienst|diensten|gig|gigs|aanbod|advertentie|listing|verkopersprofiel|pakket)\b`),
  dutch(String.raw`\b(?:bied|biedt|verkoop|toon)\s+(?:je|jouw|uw)\s+(?:eigen\s+)?(?:[\w-]+[- ])?(?:diensten|vaardigheden|skills|talenten?)\b[^.!?:;\n]{0,25}?\b(?:op|via)\s+${MARKET_NAME}`),
  dutch(String.raw`\bverdien\s+(?:(?:geld|inkomen|extra|bij)\s+){0,2}(?:(?:op|via|bij)\s+${MARKET_NAME}|als\s+(?:[\w-]+[- ])?(?:freelancer|verkoper|zzp'?er)|met\s+(?:je|jouw)\s+(?:vaardigheden|skills))`),
  dutch(String.raw`(?:^|[.!?:;,\n]\s*)verkoop\s+(?:[\w-]+\s+){0,2}?(?:op|via)\s+${MARKET_NAME}`),
  dutch(String.raw`\b(?:te|om\s+te|kun\s+je|kan\s+je|wil\s+je|hoe)\s+(?:[\w-]+\s+){0,2}?verkopen\s+(?:op|via)\s+${MARKET_NAME}`),
  dutch(String.raw`\bwerk\s+als\s+(?:[\w-]+[- ])?(?:freelancer|zzp'?er|verkoper)\s+(?:op|via|bij)\s+${MARKET_NAME}`),
  dutch(String.raw`\b${MARKET_NAME}\s+(?:zoekt|werft)\s+(?:nieuwe\s+|meer\s+)?(?:verkopers|freelancers|aanbieders)\b`),
  dutch(String.raw`\b(?:vind|krijg|win|haal|bereik|scoor)\s+(?:(?:je|jouw|uw|nieuwe|meer)\s+)?(?:[\w-]+\s+)?(?:klanten|kopers|opdrachten|projecten|klussen)\s+(?:op|via|bij)\s+${MARKET_NAME}`),
  dutch(String.raw`\b${MARKET_NAME}\s+(?:werft|neemt\s+(?:\w+\s+)?aan|zoekt\s+(?:jou|u)\b)`),
  dutch(String.raw`\b(?:werk|verdien|verkoop)\b(?:\s+[\w-]+){0,3}?\s+als\s+(?:[\w-]+[- ])?${MARKET_NAME}[- ](?:freelancer|verkoper|aanbieder|zzp'?er)`),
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
  // seller-rule/2: the same steps under other spellings ("/seller-signup", "/join-as-a-freelancer", "/onboarding/seller",
  // "/services/add", "/seller/services/new").
  /^\/(?:seller|freelancer|vendor|provider)s?[-_](?:register|registration|signup|sign-up|join|apply|application|onboarding)\b/i,
  /^\/(?:join|signup|sign-up|register|apply|onboarding|get-started)[-_/](?:as[-_])?(?:an?[-_])?(?:seller|freelancer|vendor|provider)s?\b/i,
  /^\/onboarding\/(?:seller|freelancer|vendor|provider)s?\b/i,
  /^\/(?:become-an?-(?:vendor|provider|legiit-seller|legiit-freelancer)|sell-your-(?:services|skills)|sell-services|earn-(?:with|on)-legiit|freelance-(?:with|on)-legiit|work-as-a-freelancer)\b/i,
  /^\/(?:seller|freelancer|vendor)s?\/(?:dashboard\/)?(?:services|gigs?|listings?)\/(?:create|new|add)\b/i,
  /^\/(?:my-)?(?:services|gigs?|listings?)\/(?:create|new|add)\b/i,
  /^\/dashboard\/(?:services|gigs?|listings?)\/add\b/i,
];
const RECRUITMENT_QUERY = /(?:^|[?&])(?:type|role|as|account_type|accounttype|user_type|usertype|intent|mode|signup_type|join_as)=(?:seller|freelancer|vendor|provider)\b/i;
const SIGNUP_PATH = /\/(?:register|registration|signup|sign-up|join|onboarding|get-started|apply|create-account|account\/(?:new|create))\b/i;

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

/**
 * Text as a reader sees it, for the recruitment patterns: entities decoded, invisible characters and markdown emphasis
 * removed, emoji read as spaces, hyphen look-alikes straightened. "Join **Legiit** as a seller", "Join&nbsp;Legiit as
 * a seller" and "Join Legiit 🚀 as a seller" read the same as the plain sentence.
 */
function readableText(raw: string): string {
  const decoded = raw
    .replace(/&(?:nbsp|#160|#xa0);/gi, " ")
    .replace(/&(?:apos|rsquo|lsquo|#39|#x27|#8217|#x2019);/gi, "'")
    .replace(/&(?:quot|ldquo|rdquo|#34|#x22);/gi, '"')
    .replace(/&(?:amp|#38|#x26);/gi, "&")
    .replace(/&#(\d{1,6});/g, (_m, d: string) => String.fromCodePoint(Math.min(Number(d), 0x10ffff)))
    .replace(/&#x([0-9a-f]{1,6});/gi, (_m, h: string) => String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff)))
    .replace(/[\u00ad\u200b-\u200d\u2060\ufeff]/g, "")
    .replace(/[\u2010\u2011]/g, "-")
    .replace(/\p{Extended_Pictographic}/gu, " ")
    .replace(/[*`~]+|(?<![\w/])_+|_+(?![\w/])/g, "");
  return normalizeText(decoded).trim();
}

export function findRecruitmentWording(fields: Record<string, string | undefined | null>): PatternHit[] {
  const hits: PatternHit[] = [];
  for (const [field, raw] of Object.entries(fields)) {
    if (!raw) continue;
    const text = readableText(raw);
    for (const p of RECRUITMENT_PATTERNS) {
      const m = text.match(p.re);
      if (m) hits.push({ lang: p.lang, match: m[0], field });
    }
    const frame = supplierFrame(text);
    if (frame) hits.push({ lang: "en", match: frame, field });
  }
  return hits;
}

/*
 * The supplier frame (seller-rule/3). The phrase patterns above name recruitment by its wording, and new wording slips
 * past them. This check reads the role the copy gives its reader instead: recruitment speaks to the reader as someone
 * who supplies work (their skills earn, buyers wait for their services, Legiit is looking for people like them),
 * while buyer copy speaks to someone who buys it. It applies only where the copy names the Legiit marketplace (not
 * Legiit Leads, Command Center or courses). One strong cue blocks; weaker cues, each also common in buyer copy, block
 * only together. Like every check here it can only add a block, and it never replaces the classifier.
 */
const FRAME_LEGIIT = new RegExp(String.raw`\b${LEGIIT_NAME}`);
const FRAME_OCCUPATIONS = String.raw`(?:sellers|freelancers|vendors|designers|developers|writers|copywriters|editors|marketers|experts|pros|professionals|specialists|consultants|creators|creatives|talents?|translators|illustrators|videographers|photographers|animators|coders|programmers|virtual\s+assistants|vas|seos|strategists|bookkeepers|accountants|voice\s+actors|transcribers|(?:[\w-]+\s+)?artists|(?:[\w-]+\s+)?engineers|drafters|proofreaders|(?:[\w-]+\s+)?managers|(?:[\w-]+\s+)?builders|coaches|analysts)`;
const FRAME_SUPPLY = String.raw`(?:services?|skills?|gigs?|talents?|expertise|work|offers?|offerings?|craft|know-?how)`;
const FRAME_NOT_AFFILIATE = String.raw`(?![^.!?:;\n]*\b(?:affiliat\w*|referr\w*|refer|commissions?)\b)`;
const FRAME_STRONG: ReadonlyArray<RegExp> = [
  // A skill, talent or pastime turned into income or work ("turn your Photoshop skills into paid gigs"). Turned into a
  // business is also said to people starting one, who buy their logo or site, and stays out.
  new RegExp(String.raw`\bturn(?:s|ing|ed)?\s+(?:your|my|their)\s+(?:[\w'-]+\s+){0,3}?(?:skills?|talents?|expertise|hobby|hobbies|passions?|know-?how|craft|gift|knack|weekends?|evenings?|nights|spare\s+time|free\s+time|downtime)\s+into\s+(?:[\w'-]+\s+){0,4}?(?:paid\b|paying\b|income|money|cash|earnings|paychecks?|gigs?|clients?|client\s+work|(?:freelance\s+)?careers?|side\s+(?:income|hustles?|cash)|revenue|profits?|living|sales|orders)`),
  // Orders and buyers coming to the reader ("start getting orders", "let orders roll in", "Legiit brings buyers to your
  // service page", "buyers ready to order your work", "a new order for your services"). A buyer places orders: "your
  // first order on Legiit", "order a redesign" and an order delivered to them are not these.
  new RegExp(String.raw`\b(?:start(?:s|ing)?\s+(?:getting|taking|receiving|landing)|get(?:ting)?\s+(?:more\s+|new\s+|steady\s+)?|tak(?:e|es|ing)\s+(?:more\s+|new\s+)?|receiv(?:e|es|ing)\s+(?:more\s+|new\s+)?|wake\s+up\s+to\s+(?:a\s+)?(?:new\s+|potential\s+)?)orders?\b(?!\s+(?:delivered|done|completed|placed|shipped|confirmed|tracked|online))${EN_BUYER_ORDER_TAIL}`),
  new RegExp(String.raw`\b(?:let\s+(?:the\s+)?orders?\s+(?:roll|pour|flow|come)\s+in|orders?\s+(?:roll|pour|flow|start\s+coming|keep\s+coming)\s+in)\b`),
  new RegExp(String.raw`\b(?:brings?|bringing|sends?|sending|drives?|driving)\s+(?:[\w'-]+\s+){0,2}?buyers\s+(?:straight\s+|right\s+|directly\s+)?to\s+(?:you\b(?!r)|your\b)`),
  new RegExp(String.raw`\b(?:buyers|orders|work)\s+(?:will\s+|can\s+|that\s+)?(?:come|comes|coming)\s+(?:straight\s+|right\s+|directly\s+)?to\s+(?:you|them)\b`),
  new RegExp(String.raw`\blet\s+(?:the\s+)?(?:buyers|orders|work)\s+(?:come\s+to|find)\s+you\b(?!\s+(?:more|new|the))`),
  new RegExp(String.raw`\bbuyers\s+(?:who\s+are\s+|are\s+)?(?:ready|waiting|eager|happy|lining\s+up)\s+to\s+(?:order|buy|pay\s+for|hire|book)\s+(?:you\b(?!r)|your\b)`),
  new RegExp(String.raw`\b(?:an?\s+|new\s+|more\s+)?orders?\s+for\s+your\s+(?:own\s+)?(?:[\w'-]+\s+){0,2}?(?:services?|gigs?|offers?|listings?|skills?|talents?|expertise)\b`),
  // The reader's own listing or shop ("your service page", "open your own service shop on Legiit", "put your first offer
  // live", "put up a gig", "publish your gig", "start offering your own service", "a storefront that sells").
  new RegExp(String.raw`\byour\s+(?:own\s+)?(?:new\s+)?(?:service|gig|seller|freelance|freelancer)\s+(?:page|listing|shop|store|storefront|profile)s?\b`),
  new RegExp(String.raw`\b(?:open|opening|build|building|start|starting|launch|launching|set\s+up|setting\s+up|create|creating|run|running)\s+(?:your|a|an)\s+(?:own\s+)?(?:[\w'-]+\s+)?(?:service\s+|gig\s+)(?:shop|store|storefront|business|page|listing)\b`),
  new RegExp(String.raw`\b(?:put|get|go|going|take|taking)\s+(?:your\s+)?(?:first\s+)?(?:new\s+)?(?:offer|gig|service|listing|shop|store)s?\s+live\b`),
  new RegExp(String.raw`\b(?:put(?:ting)?\s+up|post(?:ing)?|publish(?:ing)?|list(?:ing)?|creat(?:e|ing)|launch(?:ing)?|add(?:ing)?|upload(?:ing)?)\s+(?:a|an|your)\s+(?:own\s+)?(?:first\s+|new\s+)?(?:[\w'-]+\s+){0,2}?(?<!\b(?:job|project)\s)(?:gigs?|listings?|storefront)\b(?!\s+(?:to|in)\s+(?:your\s+)?(?:cart|basket|order))`),
  new RegExp(String.raw`\b(?:publish(?:ing)?|list(?:ing)?|post(?:ing)?|upload(?:ing)?)\s+your\s+(?:own\s+)?(?:first\s+|new\s+)?(?:[\w'-]+\s+){0,2}?(?:services?|offers?|offerings?|packages?|skills?|expertise)\b`),
  new RegExp(String.raw`\b(?:start(?:ing)?\s+)?offer(?:ing)?\s+your\s+own\s+(?:[\w'-]+\s+){0,2}?(?:services?|gigs?|offers?)\b`),
  new RegExp(String.raw`\bpackag(?:e|es|ing)\s+(?:your|it|them|what\s+you)\b[^.!?:;\n]{0,25}?\bas\s+(?:a|an)\s+(?:[\w'-]+\s+)?(?:service|gig|offer|package)\b`),
  new RegExp(String.raw`\bstorefront\s+that\s+sells\b|\bclient\s+base\s+(?:on|at)\s+${LEGIIT_NAME}`),
  new RegExp(String.raw`\bside\s+(?:hustle|gig|business)\s+(?:on|at|with)\s+${LEGIIT_NAME}`),
  new RegExp(String.raw`\bfrom\s+(?:a\s+)?(?:buyer|customer|client)\s+to\s+(?:a\s+)?(?:seller|business\s+owner|freelancer|provider|vendor|earner|creator)\b`),
  new RegExp(String.raw`\bbring\s+your\s+(?:[\w'-]+\s+){0,2}?(?:portfolio|skills?|talents?|expertise|services?|gigs?)\s+to\s+${LEGIIT_NAME}`),
  // People of a trade finding work there, or the reader's clients coming from Legiit ("the marketplace where skilled
  // marketers find steady work", "paying clients from Legiit", "Legiit connects you with businesses that need it").
  // Clients found with Legiit Leads are an agency's and stay out (the name excludes Leads).
  new RegExp(String.raw`\b${FRAME_OCCUPATIONS}\s+(?:can\s+|will\s+|who\s+)?(?:find|get|land|win)\s+(?:steady\s+|paid\s+|regular\s+|more\s+|new\s+|real\s+)?(?:work|gigs|jobs|clients|orders|income)\b`),
  new RegExp(String.raw`\b(?:paying\s+|new\s+|more\s+)?(?:clients|customers)\s+(?:from|through|via)\s+${LEGIIT_NAME}`),
  new RegExp(String.raw`\bconnect(?:s|ing)?\s+you\s+(?:with|to)\s+(?:[\w'-]+\s+){0,2}?(?:businesses|clients|customers|buyers|brands|companies|people)\s+(?:that|who)\s+(?:need|want|will\s+pay\s+for|pay\s+for)\s+(?:it|you\b|your|them|what\s+you)`),
  // Offering a service there, said to the reader ("offer logo design on Legiit", "start offering it on Legiit", "build
  // a freelance career with Legiit"). Sellers described in the third person ("Legiit sellers offer logo design") are not.
  new RegExp(String.raw`(?:^|[.!?:;]\s+|\b(?:and|to|you\s+can|you\s+could|why\s+not|just)\s+)(?:start(?:ing)?\s+)?offer(?:ing)?\s+(?:it|them|(?:[\w'-]+\s+){1,3}?)(?:on|at|through)\s+${LEGIIT_NAME}`),
  new RegExp(String.raw`\b(?:build|building|start|starting|launch|launching|kick-?start|begin|grow|growing)\s+(?:a|your)\s+(?:new\s+)?freelance\s+career\b`),
  new RegExp(String.raw`\bget(?:s|ting)?\s+paid\s+(?:through|on|via|with|by)\s+${LEGIIT_NAME}${FRAME_NOT_AFFILIATE}`),
  new RegExp(String.raw`\byour\s+(?:[\w'-]+\s+){0,2}?(?:skills?|talents?|expertise|craft|know-?how)\s+(?:is|are)\s+(?:only\s+|really\s+|actually\s+)?worth\s+(?:money|paying\s+for|something|good\s+money|more|a\s+salary|\$)`),
  // More of the same, from the second independent set: launching or offering a service there as the reader's means
  // ("by offering copywriting on Legiit", "launching a service on Legiit"), listing what the reader does, the
  // marketplace handing the reader buyers or a storefront, the reader's next client browsing Legiit, and earning more
  // than a salary there.
  new RegExp(String.raw`\b(?:by|while|from|life|start|started|starting)\s+(?:offering|selling|launching|listing)\s+(?:(?:a|your|my|their)\s+)?(?:[\w'-]+\s+){0,2}?(?:on|at|through)\s+${LEGIIT_NAME}`),
  new RegExp(String.raw`\blaunch(?:es|ing)?\s+(?:a|your|my)\s+(?:first\s+|new\s+)?(?:service|gig|offer|listing)\s+(?:on|at)\s+${LEGIIT_NAME}`),
  new RegExp(String.raw`\blist(?:s|ing)?\s+what\s+you\s+(?:do|know|offer|make|create)\b`),
  new RegExp(String.raw`\b(?:gives?|giving|hands?|handing)\s+you\s+(?:the\s+|a\s+)?(?:storefront|shop|store|buyers|clients|customers|orders)\b`),
  new RegExp(String.raw`\byour\s+next\s+(?:(?:\d+|two|three|five|ten|few)\s+)?(?:clients?|customers?|buyers?|orders?|gigs?)\s+(?:is|are)\s+(?:already\s+)?(?:browsing|on|searching|waiting|shopping|looking)\b[^.!?:;\n]{0,20}?${LEGIIT_NAME}`),
  new RegExp(String.raw`\bearn(?:s|ing)?\s+more\s+than\s+(?:their|your|my|his|her)\s+(?:old\s+|former\s+|last\s+)?(?:salar(?:y|ies)|jobs?|paychecks?|wages?|day\s+jobs?)\b`),
  // A first income or order earned there ("I made my first $400 on Legiit", "new sellers land an order in their first
  // month"). A first order a buyer places, or money off it, is not.
  new RegExp(String.raw`\b(?:my|your|their|our)\s+(?:very\s+)?first\s+\$[\d,.]+k?\b(?!\s*(?:orders?|purchases?|spend|off|discount|credit|budget|of\s+ad))[^.!?:;\n]{0,30}?\b(?:on|at|through|via|from|with)\s+${LEGIIT_NAME}`),
  new RegExp(String.raw`\bland(?:s|ing|ed)?\s+(?:an?|their|your|my)\s+(?:first\s+)?(?:new\s+)?order\b`),
  // What the reader's skills or work could earn ("what your skills could earn", "keep 80% of what you earn on Legiit").
  new RegExp(String.raw`\byour\s+(?:[\w'-]+\s+){0,2}?(?:skills?|talents?|expertise|work|services?|gigs?|time)\s+(?:could|can|will|would|might)\s+(?:earn|make|pay|bring\s+in)\b|\bwhat\s+you\s+(?:earn|make)\s+(?:on|at|through|with)\s+${LEGIIT_NAME}`),
  // Freelancing as something the reader does ("ready to freelance?", "freelance full-time").
  new RegExp(String.raw`\b(?:ready|want|wants|time|how|decide|decided|able|chance|free|plan|planning|hoping|dream|dreaming|thinking\s+about|thought\s+about)\s+(?:of\s+|to\s+)?freelanc(?:e|ing)\b(?!\s+(?:writers?|designers?|developers?|editors?|marketers?|experts?|pros?|professionals?|talent|teams?|help|services?|workers?|seo|copywriters?|platforms?|marketplaces?|support|resources?))`),
  new RegExp(String.raw`\bfreelanc(?:e|ing)\s+(?:full|part)[\s-]?time\b`),
  // Buyers on the marketplace waiting for the reader ("buyers are looking for your skills on Legiit"). The clients of a
  // business looking for it count only on Legiit: "your customers are searching for you" is an SEO buyer's pitch.
  new RegExp(String.raw`\b(?:legiit(?:'s)?\s+|our\s+)?buyers\s+(?:on\s+legiit\s+)?(?:are\s+|is\s+)?(?:already\s+|actively\s+|now\s+|always\s+)?(?:waiting|looking|searching|hunting|asking|lining\s+up|ready\s+to\s+pay|paying|happy\s+to\s+pay)\s+(?:for\s+)?(?:you\b(?!r)|your\s+(?:[\w'-]+\s+){0,2}?${FRAME_SUPPLY}\b|people\s+like\s+you|someone\s+like\s+you)`),
  new RegExp(String.raw`\b(?:clients?|customers?|businesses|companies|brands)\s+(?:are\s+|is\s+)?(?:already\s+|actively\s+|now\s+)?(?:waiting|looking|searching|hunting|asking|lining\s+up)\s+(?:for\s+)?(?:you\b(?!r)|your\s+(?:[\w'-]+\s+){0,2}?${FRAME_SUPPLY}\b)[^.!?:;\n]{0,20}?\b(?:on|at)\s+${LEGIIT_NAME}`),
  // Legiit (or "we") looking for people of a trade ("Legiit is looking for talented web developers").
  new RegExp(String.raw`\b(?:legiit|we|we're|we\s+are|our\s+(?:marketplace|platform|team|community))\s+(?:is\s+|are\s+)?(?:now\s+|always\s+|currently\s+)?(?:looking\s+for|seeking|searching\s+for|recruiting|hiring|accepting|welcoming|inviting|onboarding|in\s+need\s+of|needs?)\s+(?:(?:new|more|talented|skilled|experienced|top|great|freelance|independent|creative|reliable|passionate)\s+|[\w-]+\s+){0,3}?${FRAME_OCCUPATIONS}\b`),
  // Putting one's skills on sale ("put them up for sale on Legiit", "sell what you know", "monetize your expertise").
  new RegExp(String.raw`\bup\s+for\s+sale\b`),
  new RegExp(String.raw`\b(?:sell|selling|monetize|monetise|monetizing|monetising|package|packaging|productize|productise|cash\s+in\s+on)\s+(?:what\s+you\s+(?:already\s+)?(?:know|do|love|can\s+do|do\s+best)|your\s+(?:[\w'-]+\s+){0,2}?(?:know-?how|knowledge|skills?|talents?|expertise|time|craft|hobby|passion))\b`),
  // Leaving a job to work through the marketplace ("quit your 9-to-5", "fire your boss").
  new RegExp(String.raw`\b(?:quit|leave|ditch|escape|fire|skip)\s+(?:your|the)\s+(?:9\s*(?:-\s*)?(?:to\s*-?\s*)?5|nine[\s-]+to[\s-]+five|day\s+job|boss|office\s+job|cubicle|commute|rat\s+race|(?:agency|corporate|daily|office)\s+grind)\b`),
  // The marketplace paying the reader ("Legiit pays you for it", "get paid to do it on Legiit"). Affiliates are paid
  // for referrals, not for work, and stay eligible.
  new RegExp(String.raw`\blegiit\s+(?:pays|will\s+pay|can\s+pay|could\s+pay)\s+you\b${FRAME_NOT_AFFILIATE}`),
  new RegExp(String.raw`\bget(?:s|ting)?\s+paid\s+(?:to\s+(?:do|write|design|edit|create|build|code|teach|translate|draw|film|shoot|record|work)|for\s+(?:what\s+you|your\s+(?:[\w'-]+\s+){0,2}?(?:skills?|talents?|expertise|work|craft|know-?how|knowledge|time)|doing|(?:the\s+)?(?:[\w'-]+\s+){0,3}?you\s+(?:already\s+)?(?:do|make|create|write|know)))\b${FRAME_NOT_AFFILIATE}`),
];
const FRAME_WEAK: ReadonlyArray<{ cue: string; re: RegExp }> = [
  { cue: "the reader's skills", re: new RegExp(String.raw`\byour\s+(?:own\s+)?(?:[\w'-]+\s+){0,2}?(?:skills?|talents?|expertise|gigs?|portfolio(?!\s+(?:site|website|page|shoot))|craft|know-?how)\b`) },
  { cue: "the reader earning", re: new RegExp(String.raw`\b(?:get(?:s|ting)?\s+paid(?!\s+(?:search|social|ads?|media|traffic|advertising|campaigns?|placements?|promotions?|listings?|reach|clicks?|channels?))|make\s+(?:\$[\d,.]+k?|money|extra\s+money|real\s+money|cash|a\s+living|an?\s+income|a\s+full-?time\s+income)|earn(?:s|ing)?\s+(?:\$[\d,.]+k?|money|cash|a\s+living|an?\s+income|extra|side|more\s+money|real\s+money|on\s+your|from\s+your\s+(?:skills?|talents?|expertise|work|writing|designs?|craft))|side\s+(?:income|hustles?|cash|money)|extra\s+(?:income|cash|money)|passive\s+income|paychecks?|paid\s+gigs?|keep\s+(?:most|all|more|\d+\s*%)\s+of\s+what\s+you\s+(?:earn|make))\b${FRAME_NOT_AFFILIATE}`) },
  { cue: "a profile or storefront to set up", re: new RegExp(String.raw`\b(?:create|creating|set\s+up|setting\s+up|build|building|start|starting|launch|launching|open|opening|make)\s+(?:a|an|your)\s+(?:free\s+)?(?:${LEGIIT_NAME}\s+)?(?:profile|portfolio(?!\s+(?:site|website|page|shoot))|storefront|store|shop)\b`) },
  { cue: "a trade called on", re: new RegExp(String.raw`(?:^|[.!?]\s+)(?!pros\s*:)(?:hey\s+|calling\s+all\s+|attention\s+)?(?:[\w-]+\s+){0,2}?${FRAME_OCCUPATIONS}\s*(?:wanted\b|[,:]\s)|\b${FRAME_OCCUPATIONS}\s+wanted\b`) },
  { cue: "buyers as the reader's market", re: new RegExp(String.raw`\b(?:to|for|with|reach|reaching|meet|serve|serving|win|winning|attract|attracting|land|landing|get|getting|connect(?:s|ing)?\s+you\s+(?:with|to))\s+(?:(?:thousands|hundreds|millions)\s+of\s+|\d[\d,.]*\s*k?\+?\s+|new\s+|more\s+|real\s+|eager\s+|ready\s+)?(?:legiit(?:'s)?\s+)?buyers\b`) },
  { cue: "clients coming to the reader", re: new RegExp(String.raw`\blet\s+(?:the\s+)?(?:clients|customers|them)\s+(?:come\s+to|find)\s+you\b(?!\s+(?:more|new|the))|\b(?:clients|customers|buyers|orders)\s+(?:will\s+)?come\s+(?:looking\s+for\s+|straight\s+to\s+|right\s+to\s+|to\s+)you\b`) },
  { cue: "buyers' demand", re: new RegExp(String.raw`\b(?:legiit(?:'s)?\s+)?buyers\s+(?:need|want|are\s+asking\s+for|order|buy|are\s+buying|are\s+ordering|are\s+(?:already\s+)?(?:searching|looking)\s+for)\b`) },
  { cue: "the reader working for clients", re: new RegExp(String.raw`\bwork(?:ing)?\s+(?:with|for)\s+(?:new\s+|more\s+|paying\s+|real\s+)?clients\b`) },
  { cue: "a side hustle", re: new RegExp(String.raw`\bside\s+(?:hustles?|gigs?|income)\b`) },
  { cue: "a job to leave", re: new RegExp(String.raw`\b(?:9\s*-?\s*(?:to\s*-?\s*)?5|nine[\s-]+to[\s-]+five|day\s+job|a\s+boss|boss's|between\s+jobs|only\s+paycheck|trading\s+(?:hours|time)\s+for|your\s+boss|(?<!\b(?:locked|tied|committed)\s+(?:in)?to\s)(?<!\bpay(?:ing)?\s)a\s+salary|your\s+salary)\b`) },
  { cue: "work on the reader's terms", re: new RegExp(String.raw`\b(?:on\s+your\s+(?:own\s+)?(?:schedule|terms|time|hours)|set\s+your\s+own\s+(?:rates|prices|pricing|hours|schedule)|keep\s+your\s+own\s+hours|name\s+(?:your|their)\s+own\s+(?:price|prices|rates)|work\s+from\s+(?:home|anywhere)|be\s+your\s+own\s+boss|your\s+own\s+boss)\b`) },
  { cue: "the reader delivering the work", re: /\b(?:start|begin)\s+(?:delivering|selling|offering|providing)\b/ },
  { cue: "the reader's profile ranking", re: /\byour\s+(?:seller\s+)?(?:profile|gig|listing)\s+(?:climb|climbs|rise|rises|rank|ranks|move\s+up|moves\s+up)\b/ },
  { cue: "work for the reader to find", re: new RegExp(String.raw`\b(?:find|finding|get|getting|land|landing|steady|regular|paid|paying)\s+(?:steady\s+|regular\s+|paid\s+|paying\s+|remote\s+|more\s+)?(?:work|gigs?|jobs?|projects\s+to\s+work\s+on)\b(?!\s+done)`) },
];

/*
 * Recruitment spread across clauses and sentences (seller-rule/4). The patterns and cues above read one clause at a
 * time, so copy that splits the invitation passed them all: "Freelancers, create your free Legiit account today and
 * start accepting orders"; "Register on Legiit and offer logo design to buyers"; "Have a talent? Make it your business
 * on Legiit. Sign up and sell it." This check reads the copy as a whole. It looks for work only a seller does, said to
 * the reader (taking orders, offering a service to buyers, selling or making a living from a talent the reader has),
 * together anywhere in the same copy with a way in (signing up, registering, joining, creating an account) or with the
 * reader addressed as the supply side (a trade called on, a talent or skill the reader has). Each part alone is common
 * in buyer copy: buyers sign up too, freelancers who buy are customers, and businesses sell their own products. A
 * seller's work said of others ("sellers on Legiit start accepting orders within hours") describes supply and does not
 * count. Like the frame, it applies only where the copy names the Legiit marketplace, and it can only add a block.
 */
/** Where words are said to the reader: the start of a clause, or after "and", "to", "you can" and the like. */
const INTENT_TO_READER = String.raw`(?:^|[.!?:;,]\s*|\b(?:and|to|then|now|today|just|also|you\s+can|you\s+could|you'll|you\s+will|why\s+not)\s+)`;
const INTENT_SELLER_WORK: ReadonlyArray<RegExp> = [
  // Taking orders ("start accepting orders", "and take new orders"). A reseller taking orders from their own clients is not.
  new RegExp(String.raw`${INTENT_TO_READER}(?:start(?:ing)?\s+|begin(?:ning)?\s+)?(?:accept|accepting|take|taking|receive|receiving|fulfil|fulfill|fulfilling|fulfiling|handle|handling)\s+(?:(?:new|more|paid|paying|incoming|your\s+first|first)\s+)?orders\b(?!\s+(?:from|for)\s+your\s+(?:own\s+)?(?:clients|customers))`),
  // Offering a service to Legiit's buyers ("and offer logo design to buyers"). A store selling its own products to its
  // buyers is a business that buys on Legiit, and stays out.
  new RegExp(String.raw`${INTENT_TO_READER}(?:start(?:ing)?\s+)?(?:offer|offering|sell|selling|provide|providing|pitch|pitching)\s+(?:(?!(?:more|products?|goods|items|merch\w*|inventory|stock|houses?|homes?|cars?|propert\w*|tickets?|books?)\b)[\w'&-]+\s+){1,4}?to\s+(?:legiit(?:'s)?\s+|our\s+|the\s+)?(?:(?:thousands|hundreds|millions)\s+of\s+|\d[\d,.]*\s*k?\+?\s+)?(?:new\s+|more\s+|eager\s+|real\s+|ready\s+)?buyers\b(?!\s+(?:on|at|in|through|via)\s+(?:amazon|etsy|ebay|shopify|your))`),
];
/** A talent or skill the reader has ("Have a talent?", "got skills", "your expertise"): the reader as the supply side. */
const INTENT_SUPPLY_HELD = /\b(?:have|has|got|with|own|your)\s+(?:(?:a|an|some|the|real|special|rare|creative|hidden|natural|unique)\s+){0,2}(?:[\w'-]+\s+)?(?:talents?|skills?|skillset|gifts?|knack|craft|hobby|hobbies|passions?|expertise|know-?how)\b/;
/** Selling or making a living from it, after the reader's talent is named ("make it your business", "sell it"). */
const INTENT_SUPPLY_WORK = /\b(?:sell|sells|selling|monetize|monetise|monetizing|monetising|list|listing|offer|offering)\s+(?:it|them|that)\b(?!\s+(?:out|off|for\s+you))|\bmak(?:e|es|ing)\s+(?:it|them|(?:that|this)(?:\s+[\w'-]+)?)\s+(?:into\s+)?(?:your|a|an)\s+(?:(?:own|real|full-time|part-time|paying|side|small|new|little)\s+)?(?:business|living|income|career|job|paycheck|side\s+hustle|side\s+income|shop|store)\b|\bmak(?:e|es|ing)\s+(?:it|them|that)\s+pay\b|\bturn(?:s|ing)?\s+(?:it|them|that)\s+into\s+(?:(?:a|an|your|real|steady|extra|side|full-time)\s+)*(?:business|income|money|cash|living|career|paychecks?|side\s+(?:hustle|income)|gigs?|orders|sales|clients)\b|\bget(?:ting)?\s+paid\s+for\s+(?:it|them|that)\b|\b(?:earn|earning|make\s+money|making\s+money|profit|profiting|cash\s+in)\s+(?:from|with|off|on)\s+(?:it|them|that)\b/;
/**
 * A way in: buyers take these steps too, so one counts only beside a seller's work. Joining or signing up for Seller
 * Plus or seller advertising is an existing seller's upgrade, for work limited to verified existing sellers (OD-12).
 */
const INTENT_ENTRY = new RegExp(String.raw`\b(?:sign(?:s|ing|ed)?\s*-?\s*up|register(?:s|ing|ed)?|join(?:s|ing)?|enrol(?:l)?(?:s|ing)?|apply|applying|applies|onboard(?:s|ing)?|(?:create|open|set\s+up|make)\s+(?:an?\s+|your\s+)?(?:free\s+)?(?:${LEGIIT_NAME}\s+)?account)\b(?!\s+(?:(?:for|to|with)\s+)?(?:(?:legiit(?:'s)?|the)\s+)?(?:seller\s+plus|plus\b|seller\s+advertising|seller\s+ads|promoted\s+(?:listings|services)))`);
/**
 * The reader addressed as a trade ("Freelancers, …", "Designers: …", "Video editors wanted"). Existing, current or
 * Legiit sellers addressed by seller-only work are people who already sell (OD-12), not a trade called on.
 */
const INTENT_TRADE_ADDRESSED = new RegExp(String.raw`(?:^|[.!?]\s+)(?:hey\s+|calling\s+all\s+|attention\s+)?(?:(?!(?:existing|current|verified|active|our|legiit(?:'s)?|plus)\b)[\w-]+\s+){0,2}?(?<!(?:existing|current|verified|active|our|legiit|legiit's)\s)${FRAME_OCCUPATIONS}\s*(?:wanted\b|[,:]\s)|\b${FRAME_OCCUPATIONS}\s+wanted\b`);

/**
 * The reader as the one who is hired, paid or booked, or who earns from orders: said of the reader, each of these is
 * the seller's side of a sale wherever the copy names the Legiit marketplace (tuned on the first independent set, see
 * docs/DECISIONS.md D-043). A buyer is the one who hires and pays; a reseller's own clients paying them stay out.
 */
const INTENT_READER_EARNS: ReadonlyArray<RegExp> = [
  // "Legiit has clients ready to hire you", "someone on Legiit is ready to pay you", "let others hire you".
  /(?<!\byour\s)(?<!\byour\s+own\s)\b(?:clients?|buyers?|customers?|someone|somebody|people|others|businesses|brands|employers)\b(?:\s+(?:on|at|in|from)\s+legiit)?(?:\s+(?:are|is|will|would|can|could|keep|who|that|want|wants|need|needs)){0,2}(?:\s+(?:ready|waiting|eager|happy|looking|lining\s+up|willing|already))?(?:\s+to)?\s+(?:hire|hires|hiring|pay|pays|paying|book|books|booking)\s+you\b(?!\s+back)/,
  /\bthe\s+one\s+(?:they|clients|buyers|people|businesses)\s+(?:hire|book|pay|choose)\b|\blet\s+(?:others|them|clients|buyers|people|businesses)\s+(?:hire|book|pay)\s+you\b/,
  // "your logo skills turn into real orders".
  /\byour\s+(?:[\w'-]+\s+){0,2}(?:talents?|skills?|skillset|gifts?|craft|hobby|hobbies|passions?|expertise|know-?how)\s+(?:(?:can|could|will|would|now)\s+)?(?:turn|turns|become|becomes|pay|pays)\s+(?:into\s+)?(?:(?:a|an|real|steady|extra|paid|paying|new)\s+)*(?:business|income|money|cash|living|career|paychecks?|orders|sales|clients|customers|gigs)\b/,
  // "translation orders on Legiit could cover your rent".
  /\b(?:orders?|clients?|gigs?|work|jobs?|projects?|buyers?)\b[^.!?]{0,40}?\b(?:could|can|will|would|might)\s+(?:help\s+)?(?:cover|pay)\s+(?:your|the)\s+(?:rent|bills|mortgage|tuition|groceries)\b/,
  // "Looking for freelance work?", said to the reader.
  /\b(?:looking|searching|hunting|hoping)\s+for\s+(?:(?:more|new|some|extra|steady|paid|remote|online)\s+)*(?:freelance\s+(?:work|jobs?|gigs?|clients|projects)|gigs|side\s+(?:gigs|work|income)|paid\s+work|work\s+(?:from\s+home|online))\b/,
  // "your next paying client could be one listing away".
  /\b(?:one|a|single)\s+(?:listing|gig|service\s+listing)\s+away\b/,
  // Tuned on the second independent set (D-043). Marketplace mechanics only a seller has, said of the reader.
  // Payouts and earnings withdrawn: "your first Legiit payout", "withdraw what you earn".
  /\b(?:withdraw|cash\s+out)\s+(?:what\s+you\s+(?:earn|make|made|earned)|your\s+(?:earnings|income|balance|payouts?|revenue))\b|\byour\s+(?:first\s+|next\s+|weekly\s+|monthly\s+)?(?:legiit\s+)?(?:payouts?|payday|withdrawals?)\b/,
  // Paying the reader for the reader's work: "let buyers choose how much to pay you", "your skills paid you while you
  // slept". A reseller's own clients paying them, a refund paid back, and affiliate or referral pay stay out.
  /(?<!\byour\s+(?:own\s+)?(?:clients|customers|patients|members|students|buyers)\s+(?:[\w'-]+\s+){0,2})\b(?:pay|pays|paying|paid)\s+you\b(?!\s+back)(?![^]*\b(?:affiliat\w*|referr\w*|refer|commissions?)\b)/,
  // The reader setting a seller's terms: "you set the packages", "create Basic, Standard and Premium tiers", "put your
  // packages up", "set your own rates for SEO audits on Legiit".
  /\byou\s+set\s+(?:the|your)\s+(?:packages?|tiers?|prices?|pricing|rates?|delivery\s+times?)\b|\b(?:create|set\s+up|put\s+up|publish|add|price)\s+(?:your\s+)?(?:own\s+)?(?:(?:basic|standard|premium|pricing|service|first|new),?\s+(?:and\s+)?){0,4}(?:packages|tiers|gigs?)\b|\bput\s+(?:your|the)\s+(?:packages|gigs|services)\s+up\b|\bset\s+your\s+own\s+(?:rates|prices|pricing)\b[^.!?]{0,60}\bon\s+legiit\b|\bon\s+legiit\b[^.!?]{0,60}\bset\s+your\s+own\s+(?:rates|prices|pricing)\b/,
  // The reader's first sale, a review of the reader's work, the reader landing orders.
  /\byour\s+first\s+(?:[\w-]+\s+)?(?:sale|five-star\s+review|5-star\s+review)\b|\b(?:customers?|clients?|buyers?)\s+(?:who\s+)?(?:review|reviews|rate|rates)\s+your\s+(?!(?:own\s+)?(?:products?|store|shop|business|brand|listings?|restaurant|salon|clinic|practice|app|site|website)\b)|\b(?:new|more|incoming|\d+|two|three|four|five|ten)\s+(?:new\s+)?orders\s+for\s+your\s+(?!(?:own\s+)?(?:store|shop|products?|business|brand|restaurant|bakery|app|site|website|online\s+store|clients)\b)/,
  // First-person accounts of starting to sell: "I listed my voiceover packages on Legiit", "I made my first sale".
  /\b(?:i|we)\s+(?:listed|started\s+(?:offering|selling|listing)|began\s+(?:offering|selling))\s+(?:my|our)?\s*(?![^.!?]*\bto\s+(?:my|our)\s+(?:own\s+)?(?:clients|customers)\b)|\b(?:i|we)\s+(?:made|landed|got)\s+(?:my|our)\s+first\s+(?:sale|client|customer|payout)\b/,
  // The supply side of the marketplace: "the other side of the order", "offer their services to Legiit's customers",
  // "offer search ad management directly to businesses on Legiit", "could you be the one who fills it?".
  /\b(?:other|selling)\s+side\s+of\s+(?:the\s+)?(?:order|marketplace|counter|table)\b|\b(?:offer|sell|provide|pitch)\s+(?:their|your)\s+(?:own\s+)?(?:services|skills|work|expertise)\s+to\s+(?:legiit(?:'s)?|our)\b|(?:^|[.!?:;,]\s*|\b(?:and|to|then|now|today|just|also)\s+)(?:start\s+)?(?:offer|offering|sell|selling|provide|providing)\s+(?:[\w'&-]+\s+){1,5}?(?:directly\s+)?to\s+(?:(?:small\s+)?businesses|clients|customers|buyers|brands)\s+on\s+legiit\b|\bcould\s+you\s+be\s+the\s+one\s+(?:who|to)\b/,
  // Someone on Legiit waiting for the reader: "store owners on Legiit need someone like you", "small businesses on
  // Legiit are waiting for exactly what you know".
  /\b(?:need|needs|want|wants|looking\s+for|searching\s+for|waiting\s+for)\s+(?:someone|people|a\s+pro|an\s+expert)\s+like\s+you\b|\bwaiting\s+for\s+(?:exactly\s+)?what\s+you\s+(?:know|do|offer|make|create)\b|\bget(?:ting)?\s+booked\s+(?:solid\s+)?as\s+an?\b/,
  // The reader's skills becoming income: "your payroll know-how could bring in a steady monthly income", "turn your
  // Spanish into income". A business turning its own site, store or traffic into sales is a buyer, and stays out.
  /\byour\s+(?:[\w'-]+\s+){0,2}(?:skills?|talents?|know-?how|expertise|craft|hobby|hobbies|passions?|photography|writing|design|designs)\s+(?:(?:could|can|will|would|might)\s+)?(?:be\s+)?(?:bring(?:ing)?\s+in|earn(?:ing)?|mak(?:e|ing)|generat(?:e|ing)|paid|pay)\s+(?:you\s+)?(?:a\s+)?(?:(?:steady|monthly|extra|second|side|real|full-time|part-time)\s+)*(?:income|money|cash|living|paycheck|salary|you)\b|\bturn\s+your\s+(?!(?:own\s+)?(?:blog|site|website|store|shop|traffic|channel|podcast|audience|list|content|products?|brand|business|app|newsletter|following|followers|leads|visitors)\b)(?:[\w'-]+\s+){1,3}?into\s+(?:a\s+)?(?:(?:steady|monthly|extra|second|side|real|full-time)\s+)*(?:income|money|cash|living|paycheck|payday|salary)\b|\b(?:could|can|will|would|might)\s+(?:be\s+)?(?:help(?:ing)?\s+)?(?:cover|covering|pay|paying)\s+(?:your|the)\s+(?:rent|bills|mortgage|tuition|groceries)\b/,
];
/** Getting hired or booked, beside a way in ("set up shop and get hired"); a freelancer buying a portfolio is not. */
const INTENT_GET_HIRED = new RegExp(String.raw`${INTENT_TO_READER}(?:start\s+)?(?:get|getting)\s+(?:hired|booked)\b(?!\s+help)`);
const INTENT_SET_UP_SHOP = /\bset(?:ting)?\s+up\s+(?:your\s+|a\s+)?(?:shop|store\s+on|profile\s+on)\b/;

/** Recruitment intent shared across the clauses and sentences of readable text, or null (see above). */
function sharedIntent(text: string): string | null {
  if (!FRAME_LEGIIT.test(text)) return null;
  for (const re of INTENT_READER_EARNS) {
    const m = text.match(re);
    if (m) return m[0].trim();
  }
  for (const part of stretches(text)) {
    const found = intentTogether(part);
    if (found) return found;
  }
  return null;
}

/** A seller's work together with a way in, a trade addressed or a talent held, within one stretch of copy. */
function intentTogether(text: string): string | null {
  const hired = text.match(INTENT_GET_HIRED);
  if (hired) {
    const way = text.match(INTENT_SET_UP_SHOP) ?? text.match(INTENT_ENTRY);
    if (way) return `${hired[0].replace(/^[\s.!?:;,]+/, "").trim()} … ${way[0].trim()}`;
  }
  const held = text.match(INTENT_SUPPLY_HELD);
  if (held && held.index !== undefined) {
    const after = text.slice(held.index + held[0].length).match(INTENT_SUPPLY_WORK);
    if (after) return `${held[0].trim()} … ${after[0].trim()}`;
  }
  for (const re of INTENT_SELLER_WORK) {
    const work = text.match(re);
    if (!work) continue;
    const with_ = text.match(INTENT_ENTRY) ?? text.match(INTENT_TRADE_ADDRESSED) ?? held;
    if (with_) return `${work[0].replace(/^[\s.!?:;,]+/, "").trim()} … ${with_[0].replace(/^[\s.!?:;,]+/, "").trim()}`;
  }
  return null;
}

/** Fields a reader meets first: titles, subject lines and headlines come before the body they introduce. */
const READ_FIRST = /(?:^|\.)(?:title|subject|headline\d*)$/i;

/**
 * The supplier frame and the shared intent found in copy read as a whole: every text field of one item joined in the
 * order a reader meets them (title, subject line and headlines before the body), so an invitation split between a
 * title, a body, a caption and a button is read as one (checkCreative).
 */
export function findRecruitmentAcrossFields(fields: Record<string, string | undefined | null>): PatternHit | null {
  const entries = Object.entries(fields).filter((e): e is [string, string] => !!e[1]);
  const ordered = [...entries.filter(([k]) => READ_FIRST.test(k)), ...entries.filter(([k]) => !READ_FIRST.test(k))];
  const whole = readableText(ordered.map(([, v]) => v).join(".\n"));
  const m = supplierFrame(whole);
  return m ? { lang: "en", match: m, field: "creative read as a whole" } : null;
}

/**
 * Cues that mean something only together count together where a reader meets them together. A message, an ad or a post
 * is one such place. An article is not: over ten thousand characters, "your expertise" in one section and "get paid" in
 * another say nothing about each other, and read as one text they stopped a quarter of Legiit's genuine hiring guides
 * (2026-12-22, seller-rule/5). So longer text is read in overlapping stretches of about a section each. Wording that
 * recruits in one clause still counts wherever it stands, and the classifier and the reviewer read the whole text.
 */
const SECTION = 1000;
const ONE_PLACE = 1500;
function stretches(text: string): string[] {
  if (text.length <= ONE_PLACE) return [text];
  const out: string[] = [];
  for (let i = 0; i < text.length; i += SECTION / 2) {
    out.push(text.slice(i, i + SECTION));
    if (i + SECTION >= text.length) break;
  }
  return out;
}

/** The supplier frame found in readable text, or null (see above). */
function supplierFrame(text: string): string | null {
  if (!FRAME_LEGIIT.test(text)) return null;
  for (const re of FRAME_STRONG) {
    const m = text.match(re);
    if (m) return m[0];
  }
  const shared = sharedIntent(text);
  if (shared) return shared;
  for (const part of stretches(text)) {
    const weak = FRAME_WEAK.flatMap((w) => {
      const m = part.match(w.re);
      return m ? [`${w.cue}: ${m[0].trim()}`] : [];
    });
    if (weak.length >= 2) return weak.join("; ");
  }
  return null;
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
  if (RECRUITMENT_QUERY.test(u.search) && SIGNUP_PATH.test(u.pathname)) return true;
  return false;
}

/** A rendered destination as the verifier saw it (final URL after redirects, main offer, CTAs). */
export interface RenderedDestination {
  requestedUrl: string;
  redirectChain: string[]; // every hop, in order, ending with finalUrl
  finalUrl: string;
  title: string;
  mainOffer: string; // headline + primary copy of the main content region
  /** The beginning of the main region as a visitor reads it, where the renderer recorded it. */
  mainText?: string;
  /** The page lists services: its text is other people's listing titles, judged by their own pages. */
  listing?: boolean;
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
    | "existing_content_recruits"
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
  // A title about freelancing or selling as the reader's own work says who the page is for, whatever its wording
  // (seller-rule/5). A listing's title names services, and a seller-only page has its own rule (OD-12).
  if (!offerHits.length && !d.listing && d.directoryClass !== "seller_only") {
    const about = recruitingTitle(d.title) ?? recruitingTitle(d.mainOffer.split(/[\n.!?|]/)[0] ?? "");
    if (about) v.push({ code: "recruitment_destination", detail: about });
  }
  // A page can open with recruitment below a neutral title (Legiit's course list opens with "How To Make Money On
  // Legiit", 2026-12-22). A seller-only page speaks to existing sellers and has its own rule (OD-12).
  if (!offerHits.length && d.mainText && !d.listing && d.directoryClass !== "seller_only") {
    const h = findRecruitmentWording({ mainText: d.mainText })[0];
    if (h) v.push({ code: "recruitment_destination", detail: `${h.field}: "${h.match}"` });
  }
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
  /**
   * Text the provider receives beyond the draft's own fields, by its place in the exact request (an email's subject
   * line, a request text that differs from the drafted one, a media caption): the send gate reads the copy as it will
   * go out (providerRequestSurfaces).
   */
  sent?: Record<string, string>;
  ctas: Cta[];
  links: string[];
}

/** Keys of a provider request that carry text an audience sees. */
const REQUEST_TEXT_KEYS = new Set(["text", "title", "subject", "description", "descriptions", "headline", "headlines", "message", "body", "html", "altText", "alt_text", "caption", "captions", "imageText", "transcript", "content", "commentary", "ctaText", "buttonText"]);
/** Keys of a provider request that carry a link. */
const REQUEST_LINK_KEYS = new Set(["link", "links", "url", "href", "destination", "finalUrl", "landingPage", "website"]);
/**
 * Parts of a request that are not copy (who receives it, the live target's hash, provider ids) or that the provider
 * checks itself before publishing (a site page's document, src/site/document.ts).
 */
const REQUEST_SKIP_KEYS = new Set(["site", "recipients", "liveTarget", "contactIds", "campaignIds", "segmentIds", "members", "managedCampaignIds", "requiredChoices"]);

/**
 * Every text and link in the exact request a provider will receive, so the send gate reads what goes out and not only
 * the draft it came from. Links inside text (and inside HTML attributes) are links too.
 */
export function providerRequestSurfaces(request: unknown): { texts: Record<string, string>; links: string[] } {
  const texts: Record<string, string> = {};
  const links = new Set<string>();
  const urlsIn = (t: string) => {
    for (const m of t.matchAll(/https?:\/\/[^\s<>"'()]+/gi)) links.add(m[0].replace(/[.,;:!?]+$/, ""));
  };
  const walk = (v: unknown, path: string, key: string | null, depth: number) => {
    if (depth > 8 || v == null) return;
    if (typeof v === "string") {
      if (!v.trim()) return;
      if (key !== null && REQUEST_LINK_KEYS.has(key) && /^https?:\/\//i.test(v.trim())) links.add(v.trim());
      else if (key !== null && REQUEST_TEXT_KEYS.has(key)) texts[path] = v.replace(/<[^>]+>/g, " ");
      urlsIn(v);
      return;
    }
    if (Array.isArray(v)) {
      v.forEach((x, i) => walk(x, `${path}[${i}]`, key, depth + 1));
      return;
    }
    if (typeof v === "object") {
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
        if (REQUEST_SKIP_KEYS.has(k)) continue;
        walk(x, path ? `${path}.${k}` : k, k, depth + 1);
      }
    }
  };
  walk(request, "request", null, 0);
  return { texts, links: [...links] };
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

/** Fields that name what a piece is about: a title, a subject line, a headline. */
const SUBJECT_FIELD = /(?:^|\.|\b)(?:title|subject|headline)s?(?:\d+|\[\d+\])?$/i;

function checkCreative(c: Creative | undefined, v: Violation[], sellerOnly = false) {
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
  for (const [path, t] of Object.entries(c.sent ?? {})) fields[path] = t;
  const hits = findRecruitmentWording(fields);
  for (const h of hits) v.push({ code: "recruitment_wording", detail: `${h.field} [${h.lang}]: "${h.match}"` });
  // The same copy read as one: an invitation split between the title, the body, a caption and a button (seller-rule/4).
  const whole = hits.length ? null : findRecruitmentAcrossFields({ ...fields, ...Object.fromEntries(c.ctas.map((x, i) => [`cta${i}`, x.text])) });
  if (whole) v.push({ code: "recruitment_wording", detail: `${whole.field} [${whole.lang}]: "${whole.match}"` });
  // What the piece is about, by its own title: starting out, finding work or earning as a freelancer or seller is a
  // subject only a present or future seller has (seller-rule/5). Work limited to verified existing sellers is exempt.
  if (!hits.length && !whole && !sellerOnly) {
    for (const [field, t] of Object.entries(fields)) {
      const about = t && SUBJECT_FIELD.test(field) ? recruitingTitle(t) : null;
      if (about) {
        v.push({ code: "recruitment_wording", detail: `${field}: ${about}` });
        break;
      }
    }
  }
  for (const cta of c.ctas) {
    if (!(CTA_TYPES as readonly string[]).includes(cta.type)) v.push({ code: "unknown_cta", detail: String(cta.type) });
    if (findRecruitmentWording({ cta: cta.text }).length || (cta.href && isRecruitmentUrl(cta.href))) {
      v.push({ code: "recruitment_cta", detail: `${cta.text} -> ${cta.href ?? ""}` });
    }
  }
  for (const l of c.links) if (isRecruitmentUrl(l)) v.push({ code: "recruitment_destination", detail: l });
}

/**
 * Targeting terms (interests, keywords, community names) that pick people who want to sell or find freelance work.
 * Freelancers as such are not among them: freelancers who buy services and software are customers (OD-12).
 */
const RECRUITMENT_AUDIENCE: ReadonlyArray<RegExp> = [
  /\b(?:aspiring|wannabe|would-be|future|prospective|potential)\s+(?:[\w-]+\s+)?(?:freelancers?|sellers?|vendors?)\b/,
  /\b(?:job\s*seekers?|job\s+hunters?|gig\s+seekers?|freelance\s+jobs?|remote\s+jobs?|side\s+hustles?|work\s+from\s+home\s+jobs?|make\s+money\s+online|gig\s+economy\s+workers?)\b/,
  /\b(?:people|those|users|freelancers?|creators?|designers?|writers?|marketers?)\s+(?:who\s+(?:are\s+)?)?(?:want(?:s|ing)?|looking|hoping|planning|trying)\s+to\s+(?:sell|freelance|become\s+(?:a\s+)?(?:seller|freelancer|vendor)|start\s+(?:selling|freelancing)|earn|make\s+money|find\s+(?:freelance\s+)?(?:work|clients|gigs))\b/,
  /\b(?:freelancers?|sellers?)\s+(?:looking|searching|hunting)\s+for\s+(?:(?:more|new|their\s+first)\s+)?(?:work|clients|gigs|jobs|projects|buyers)\b/,
  // The same audiences in the other languages the system writes in.
  /\b(?:futuros?|aspirantes?\s+a)\s+(?:vendedores|freelancers?)\b|\bbuscadores\s+de\s+empleo\b|\bempleos?\s+freelance\b/,
  /\b(?:futuros?|aspirantes?\s+a)\s+(?:vendedores|freelancers?)\b|\bvagas?\s+freelance\b/,
  /\b(?:futurs?|aspirants?)\s+(?:vendeurs|freelances?)\b|\bchercheurs\s+d'emploi\b|\bmissions?\s+freelance\b/,
  /\b(?:angehende|kunftige)\s+(?:verkaufer|freelancer)\b|\bjobsuchende\b|\bfreelance[- ]?jobs\b/,
  /\b(?:aspiranti|futuri)\s+(?:venditori|freelancer)\b|\bin\s+cerca\s+di\s+lavoro\b|\blavori?\s+freelance\b/,
  /\b(?:aspirant|toekomstige)[- ]?(?:verkopers|freelancers)\b|\bwerkzoekenden\b|\bfreelance\s+opdrachten\b/,
];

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
    if (RECRUITMENT_AUDIENCE.some((re) => re.test(readableText(d)))) {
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
  checkCreative(s.creative, v, isSellerOnly(s));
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
