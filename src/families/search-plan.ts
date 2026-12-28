/**
 * What general web search looks for (D-054), with nobody writing a query: buyers asking for help, the places that
 * recommend services and leave Legiit out, pages that name Legiit, and shows, events and partner programmes that
 * invite people in. Every query is built from Legiit's verified categories or from what Legiit itself publishes about
 * a product; staff-added listening queries are searched too. A result is only a lead: the page itself is read
 * (robots.txt honoured) and judged from its own words before anything is made of it.
 */
import { findRecruitmentWording } from "../core/policy/seller-rule";
import { namesExcludedBrand } from "../core/policy/exclusions";

export type SearchLane = "demand" | "international" | "outreach" | "mentions" | "partners" | "podcasts" | "events";

export interface PlannedSearch {
  q: string;
  recency: "month" | "year" | null;
  include?: readonly string[];
  exclude?: readonly string[];
  country?: string;
}

/** The family that searches each lane, and the page reader its results go to. */
export const LANES: Record<SearchLane, { family: string; reader: "web.demand" | "web.prospects" | "podcast.shows" | "events.speaking" }> = {
  demand: { family: "02-research-listening", reader: "web.demand" },
  international: { family: "21-international-experiments", reader: "web.demand" },
  outreach: { family: "15-outreach", reader: "web.prospects" },
  mentions: { family: "16-digital-pr", reader: "web.prospects" },
  partners: { family: "17-partnerships", reader: "web.prospects" },
  podcasts: { family: "10-video-podcasts", reader: "podcast.shows" },
  events: { family: "20-events", reader: "events.speaking" },
};

/**
 * Open communities where business owners and agencies ask for help, whose pages a signed-out reader may read: each
 * answered this project's own crawler with its robots.txt and a thread on 2026-12-22. An unrestricted search for the
 * same questions returns sellers' articles, not buyers (same day, same queries). Communities that refused the crawler
 * (Indie Hackers, HubSpot, Squarespace, SitePoint, Web Hosting Talk) are left out, and networks with their own API
 * terms (Reddit, X) are listened to only through their API with a connected account.
 */
export const OPEN_COMMUNITIES = ["community.shopify.com", "news.ycombinator.com", "warriorforum.com", "localsearchforum.com", "ukbusinessforums.co.uk", "community.webflow.com", "forums.digitalpoint.com", "support.google.com"] as const;

/** Not prospects: Legiit itself, networks read only through their APIs, and marketplaces that sell the same services. */
export const NOT_PROSPECTS = ["legiit.com", "legiitleads.com", "reddit.com", "quora.com", "x.com", "youtube.com", "facebook.com", "linkedin.com", "instagram.com", "pinterest.com", "tiktok.com", "fiverr.com", "upwork.com", "freelancer.com"] as const;

export interface CategoryFact {
  name: string;
  level: string;
}

/**
 * A category's name as somebody would say it, or null when it names no service to ask for: catch-all entries and names
 * that are only an id. No kind of service is left out (OD-21).
 */
export function servicePhrase(name: string): string | null {
  const n = name.toLowerCase().replace(/\b\d{5,}\b/g, "").replace(/\bmisc\d*\b/g, "").replace(/\s+/g, " ").trim();
  if (!n || n.length > 60 || /^(other|by us for us|freelancing|courses)\b/.test(n)) return null;
  return /\bservices?$/.test(n) ? n.replace(/\s+services?$/, "") : n;
}

/** Who does the work of each of Legiit's service categories, as somebody asking for one would name them. */
const PROVIDERS: Record<string, readonly string[]> = {
  "seo": ["an SEO", "an SEO agency", "an SEO expert"],
  "graphics design": ["a graphic designer", "a logo designer"],
  "internet marketing": ["a marketing agency", "a digital marketer"],
  "video": ["a video editor", "a YouTube editor"],
  "audio services": ["a voice over artist", "a podcast editor"],
  "programming technology": ["a web developer", "a WordPress developer"],
  "virtual assistant": ["a virtual assistant"],
  "writing": ["a copywriter", "a content writer"],
  "ecommerce": ["a Shopify expert", "a Shopify developer"],
  "ai marketplace": ["an AI automation agency", "an AI automation expert"],
  "tiktok marketing": ["a TikTok agency", "a TikTok editor"],
  "linkedin marketing": ["a LinkedIn ghostwriter", "a LinkedIn marketing agency"],
  "consulting": ["a business consultant", "a marketing consultant"],
};

/**
 * A category as the exact phrases people write when they want somebody to do that work (D-110), for searches of posts.
 * "need video" read 197 posts in production, nearly all about something else; "need a video editor" is a buyer.
 * "hire a video editor" read only advertisements and advice, so people "looking for" one are searched instead (D-118).
 * A category with no known name for the person is asked for by its own name; one that names no service is not searched.
 */
export function buyerAsks(category: string): string | null {
  const name = category.toLowerCase().trim();
  const who = PROVIDERS[name];
  if (who) return who.flatMap((w) => [`"need ${w}"`, `"looking for ${w}"`, `"recommend ${w}"`, `"know ${w.replace(/^an? /, "a good ")}"`]).join(" OR ");
  const phrase = servicePhrase(category);
  return phrase ? `"need help with ${phrase}" OR "someone for ${phrase}" OR "hire someone for ${phrase}"` : null;
}

/**
 * The problems Command Center answers, as an owner would put them in a forum. What the product is comes from Legiit's
 * own pages as the brief for this work quotes them (https://cc.legiit.com/): it reads a business's website, gives a
 * plan and the next thing to do, and offers tools or a freelancer to carry it out. It is not an agency's client portal:
 * the two questions about managing freelancers' and clients' work that stood here looked for a different product.
 * Each line is one need the product's own page names; the list is not a share of anything.
 */
const COMMAND_CENTER_NEEDS = [
  "how do I know what my website needs fixed first, small business owner",
  "small business owner, I do not know what marketing to do next",
  "I do all the marketing for my business myself and do not know what to focus on",
  "how do I get a marketing plan for my small business without hiring an agency",
  "too many AI tools for my business, is there one place that tells me what to work on",
  "what should I outsource first in my small business",
  "website traffic dropped and I do not know what to work on next",
  "is there a tool that tells a small business what to do next and helps get it done",
];

/** Work Legiit Leads does (https://legiitleads.com, read 2026-12-22): finding prospects with documented problems. */
const LEADS_NEEDS = ["how do SEO agencies find new clients who need help with their website"];

/**
 * The product whose own work a buyer question was searched under, or null for a query staff wrote. A question found
 * by asking for what Command Center does is Command Center's to answer when the page names no product itself.
 */
export function productOfNeed(query: string): "command_center" | "legiit_leads" | "marketplace" | null {
  if (COMMAND_CENTER_NEEDS.includes(query)) return "command_center";
  if (LEADS_NEEDS.includes(query)) return "legiit_leads";
  return query.startsWith("looking to hire someone for ") || / small business looking for help with .+, recommendations$/.test(query) ? "marketplace" : null;
}

const interleave = (...lists: PlannedSearch[][]): PlannedSearch[] => {
  const out: PlannedSearch[] = [];
  for (let i = 0; i < Math.max(0, ...lists.map((l) => l.length)); i++) for (const l of lists) if (i < l.length) out.push(l[i]!);
  return out;
};

/**
 * The queries of one lane, in the order they take turns. Queries that could look for sellers are never made (OD-09).
 * `research` holds what the marketing strategy in force wants found out (its research questions): they are searched in
 * the demand lane the way staff's own listening queries are, under the same filters, and are never written into the
 * staff's list. `ranking` holds what buyers search most (ov.buyer_searches): the pages it returns are written to.
 */
export function searchesFor(lane: SearchLane, categories: readonly CategoryFact[], staffQueries: readonly string[] = [], year = new Date().getUTCFullYear(), research: readonly string[] = [], ranking: readonly string[] = []): PlannedSearch[] {
  const phrases = (level: "category" | "subcategory") => [...new Set(categories.filter((c) => (c.level === "category") === (level === "category")).map((c) => servicePhrase(c.name)).filter((p): p is string => !!p))];
  const top = phrases("category");
  const subs = phrases("subcategory").filter((p) => !top.includes(p));
  const web = { exclude: NOT_PROSPECTS };
  const open = { include: OPEN_COMMUNITIES };
  const lists: Record<SearchLane, PlannedSearch[]> = {
    demand: [
      ...staffQueries.map((q) => ({ q, recency: "month" as const, ...open })),
      ...research.map((q) => ({ q, recency: "month" as const, ...open })),
      // The two primary products take turns; each category is asked for before any subcategory is.
      ...interleave(
        [...top, ...subs].map((s) => ({ q: `looking to hire someone for ${s}, who do you recommend`, recency: "month" as const, ...open })),
        COMMAND_CENTER_NEEDS.map((q) => ({ q, recency: "year" as const, ...open })),
      ),
      ...LEADS_NEEDS.map((q) => ({ q, recency: "year" as const, ...open })),
    ],
    international: [["GB", "UK"], ["AU", "Australia"], ["CA", "Canada"]].flatMap(([country, place]) => top.map((s) => ({ q: `${place} small business looking for help with ${s}, recommendations`, recency: "month" as const, country: country!, ...open }))),
    // The pages people find when they are ready to buy come first (D-123): their readers are the ones to reach.
    outreach: [...ranking.map((q) => ({ q, recency: null, ...web })), ...interleave(
      top.map((s) => ({ q: `best places to hire ${s} freelancers list`, recency: "year" as const, ...web })),
      top.map((s) => ({ q: `${s} blog "write for us" guest post guidelines`, recency: null, ...web })),
      [{ q: "alternatives to Fiverr for agencies buying SEO services", recency: "year" as const, ...web }, { q: "useful resources for digital marketing agency owners", recency: "year" as const, ...web }],
    )],
    mentions: [
      { q: "Legiit marketplace review", recency: "year", ...web },
      { q: "Legiit freelance marketplace SEO services", recency: "year", ...web },
      { q: "\"Chris M. Walker\" Legiit", recency: "year", ...web },
      { q: "Legiit Command Center", recency: "year", ...web },
    ],
    partners: [
      { q: "marketing agency software \"partner program\" apply agencies", recency: "year", ...web },
      { q: "small business software become a partner co-marketing programme", recency: "year", ...web },
      { q: "agency community partnerships sponsors and partners apply", recency: "year", ...web },
      { q: "web design tool affiliate and referral partner program for agencies", recency: "year", ...web },
    ],
    podcasts: [
      { q: "podcast for digital marketing agency owners \"be a guest\" apply", recency: null, ...web },
      { q: "small business podcast guest application form", recency: null, ...web },
      { q: "SEO podcast looking for guests", recency: "year", ...web },
      { q: "entrepreneur podcast accepting guest pitches", recency: "year", ...web },
      { q: "ecommerce podcast \"be our guest\" apply", recency: null, ...web },
    ],
    events: [
      { q: `digital marketing conference ${year + 1} call for speakers`, recency: null, ...web },
      { q: `SEO conference ${year + 1} speaker application`, recency: null, ...web },
      { q: `small business summit ${year + 1} apply to speak`, recency: null, ...web },
      { q: `agency owners event ${year + 1} call for speakers`, recency: null, ...web },
    ],
  };
  const seen = new Set<string>();
  return lists[lane].filter((p) => {
    if (seen.has(p.q) || namesExcludedBrand(p.q) || findRecruitmentWording({ query: p.q }).length) return false;
    seen.add(p.q);
    return true;
  });
}
