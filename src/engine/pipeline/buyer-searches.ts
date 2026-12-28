/**
 * What people type when they are ready to buy, sorted into the pages and articles that answer it (the owner's second
 * order of 28 December 2026, D-123). The searches and how many people make them each month are measured data
 * (ov.buyer_searches, from Ahrefs); this file reads one search, puts the ones a single page can answer together, and
 * works out how many people that page could reach. The biggest group is always first and a group that could not reach a
 * thousand people is left out. Nothing here states a fact about Legiit or anybody else. Pure.
 */

/** What a group of searches is about. A big campaign names the groups that belong to it. */
export type SearchGroup = "price" | "switch" | "ai" | "hire" | "tools";
export type Intent = "price" | "hire" | "best" | "choose" | "alternatives" | "reviews" | "versus" | "template" | "software";

export interface ReadSearch {
  search: string;
  monthly: number;
  group: SearchGroup;
  intent: Intent;
  /** The service, the rival marketplaces or the tool, as it reads inside a sentence. */
  name: string;
  /** One page answers every search with the same key. */
  key: string;
  /** Legiit's own page for it, as a path; the nearest page above it is used when that one is not healthy. */
  path: string;
  product: "marketplace" | "command_center";
}

/** A page keeps being found for about this long before it has to be renewed: the time a best case counts. */
export const REACH_MONTHS = 6;
/** The share of people searching who open the first result, the best any page can do. */
export const TOP_RESULT_SHARE = 0.3;
/** Nothing is started whose best case is smaller than this, except an answer to somebody asking to buy now. */
export const MIN_REACH = 1000;
export const bestCase = (monthly: number): number => Math.round(monthly * TOP_RESULT_SHARE) * REACH_MONTHS;

const RIVALS: Array<[RegExp, string]> = [
  [/\bfiverr\b/, "Fiverr"], [/\bupwork\b/, "Upwork"], [/\btoptal\b/, "Toptal"], [/\b99designs\b/, "99designs"], [/\bpeopleperhour\b/, "PeoplePerHour"],
  [/\bdesignrush\b/, "DesignRush"], [/\bdesign ?pickle\b/, "Design Pickle"], [/\bfatjoe\b/, "FATJOE"], [/\bthe ?hoth\b/, "The HOTH"], [/\bfreelancer$|\bfreelancer\.com\b/, "Freelancer.com"], [/\bdesigncrowd\b/, "DesignCrowd"],
];
/** Searches by people who want to earn, learn or see an example, or for something Legiit does not offer. */
const NOT_BUYING =
  /\b(how to (become|start|qualify|get clients)|to make money|for sellers|jobs?|salary|courses?|name ideas|portfolio|case studies|casino|igaming|buy (fiverr|google) reviews|meaning|advice|jesus|pbn|edu|includes|partnerships|agency (websites?|blog|ads|logo)|website template|chatbot for|chatbot software|services website|freelancer website|plugin for)\b/;

const TOOLS: Array<[RegExp, string, Intent]> = [
  [/marketing plan template/, "marketing plan", "template"],
  [/seo proposal template/, "SEO proposal", "template"],
  [/marketing budget calculator/, "marketing budget", "template"],
  [/seo roi calculator/, "SEO return", "template"],
  [/(seo|marketing).*(software|tools?|platform|dashboard)|(software|tools?|platform|dashboard).*(agency|marketing)|crm for/, "agency marketing software", "software"],
];
/** First match wins, so the narrow ones stand before the wide ones. */
const SERVICES: Array<[RegExp, string, string, SearchGroup?]> = [
  [/generative engine|ai overview|llm seo|\bai seo\b|chatgpt|ai visibility|ai search/, "getting recommended by AI search", "seo/generative-engine-optimization", "ai"],
  [/chatbot/, "chatbot development", "programming-technology/chatbots", "ai"],
  [/ai app/, "AI app development", "ai-marketplace/ai-application-development", "ai"],
  [/\bai (automation|agents?|developer|agency)|hire ai/, "AI automation", "ai-marketplace/ai-agents-automation", "ai"],
  [/seo audit/, "an SEO audit", "seo/technical-seo"],
  [/white label|reseller|private label|resell/, "white-label marketing work", "seo/managed-seo-services"],
  [/guest post/, "guest posting", "seo/guest-posts"],
  [/link|backlink/, "link building", "seo/backlinks"],
  [/local seo/, "local SEO", "seo/local-seo"],
  [/on page seo/, "on-page SEO", "seo/on-page-seo-service"],
  [/ecommerce seo|shopify seo/, "ecommerce SEO", "ecommerce/ecommerce-seo"],
  [/saas seo|seo agency for saas/, "SEO for software companies", "seo/managed-seo-services"],
  [/enterprise seo/, "enterprise SEO", "seo/managed-seo-services"],
  [/reputation management|\borm\b/, "online reputation management", "seo/reputation-management"],
  [/press release/, "press release writing", "writing/press-releases"],
  [/seo copywriting|copywriting/, "copywriting", "writing/copywriting"],
  [/content writing|blog writing|article writing|content for seo/, "content writing", "writing/blog-post-content-services"],
  [/wordpress/, "WordPress development", "programming-technology/wordpress"],
  [/shopify/, "Shopify work", "ecommerce/shopify-woocommerce"],
  [/app development/, "app development", "programming-technology/mobile-apps"],
  [/web development/, "web development", "programming-technology/web-development"],
  [/landing page/, "landing page design", "graphics-design/landing-page-design"],
  [/web design|website design|website cost|a website/, "website design", "programming-technology/web-designer-marketplace"],
  [/logo/, "logo design", "graphics-design/logo-design"],
  [/graphic design/, "graphic design", "graphics-design"],
  [/video editing/, "video editing", "video/video-editing"],
  [/virtual assistant/, "a virtual assistant", "virtual-assistant/general-virtual-assistant"],
  [/lead generation/, "lead generation", "virtual-assistant/lead-generation"],
  [/email marketing/, "email marketing", "internet-marketing/email-marketplace"],
  [/social media/, "social media management", "internet-marketing/social-media-management"],
  [/ppc|google ads/, "PPC management", "internet-marketing/ppc"],
  [/seo/, "SEO services", "seo"],
  [/marketing|\bagency\b/, "digital marketing", "internet-marketing"],
];
const TRADES: Array<[RegExp, string]> = [
  [/financial services|financial seo/, "financial services"], [/travel agency/, "travel agencies"], [/insurance agency/, "insurance agencies"], [/estate agency|real estate/, "real estate"], [/law firms?|lawyers/, "law firms"],
  [/home services/, "home services"], [/dental/, "dentists"], [/healthcare|telemedicine|fitness/, "health businesses"], [/professional services|it services/, "professional services"], [/small business(es)?/, "small businesses"], [/ecommerce/, "online shops"], [/\bb2b\b/, "B2B companies"], [/\bsaas\b/, "software companies"],
];
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** What one search asks for, or null when the person is not buying anything Legiit sells. */
export function readSearch(raw: string, monthly: number): ReadSearch | null {
  const s = raw.toLowerCase().trim();
  if (!s || NOT_BUYING.test(s)) return null;
  const rivals = RIVALS.filter(([re]) => re.test(s)).map(([, n]) => n);
  if (rivals.length && !(rivals.length === 1 && rivals[0] === "Freelancer.com")) {
    const versus = /\bvs\b/.test(s) && rivals.length > 1;
    // A search that names Legiit itself belongs to the comparison with the marketplace it names.
    const intent: Intent = versus ? "versus" : /review|legit|scam|safe|refund|fees/.test(s) ? "reviews" : "alternatives";
    const name = versus ? rivals.toSorted().join(" and ") : rivals[0]!;
    return { search: s, monthly, group: "switch", intent, name, key: `switch.${intent}.${slug(name)}`, path: "", product: "marketplace" };
  }
  for (const [re, name, intent] of TOOLS) if (re.test(s)) return { search: s, monthly, group: "tools", intent, name, key: `tools.${slug(name)}`, path: "command-center", product: "command_center" };
  const hit = SERVICES.find(([re]) => re.test(s));
  if (!hit) return null;
  const [, base, path, own] = hit;
  // The trade is said once: "ecommerce SEO" is already for online shops.
  const trade = TRADES.find(([re, t]) => re.test(s) && !(t === "online shops" && /ecommerce|shopify/i.test(base)) && !(t === "software companies" && /software/i.test(base)))?.[1] ?? null;
  const name = trade ? `${base} for ${trade}` : base;
  const price = /\b(cost|costs|pricing|prices?|rates?|fees|packages?|how much|calculator|cheap|affordable|low cost|cost effective)\b/.test(s);
  const intent: Intent = price ? "price" : /\b(how to|choosing|what (is|are|does)|why|in house|questions)\b/.test(s) ? "choose" : /\b(best|top|reviews?|list|award winning|find)\b/.test(s) ? "best" : "hire";
  return { search: s, monthly, group: own ?? (price ? "price" : "hire"), intent, name, key: `${own ?? (price ? "price" : "hire")}.${intent}.${slug(name)}`, path, product: "marketplace" };
}

export interface SearchCluster extends Omit<ReadSearch, "search" | "monthly"> {
  /** The searches it answers, the most frequent first. */
  searches: string[];
  monthly: number;
  /** People it could reach before it has to be renewed, if it takes the first place for all of them. */
  reach: number;
}

/** Every group of searches one page can answer, the biggest first, without the ones too small to start. */
export function clusters(rows: ReadonlyArray<{ search: string; monthly: number }>): SearchCluster[] {
  const by = new Map<string, ReadSearch[]>();
  for (const r of rows) {
    const x = readSearch(r.search, r.monthly);
    if (x) by.set(x.key, [...(by.get(x.key) ?? []), x]);
  }
  return [...by.values()]
    .map((list): SearchCluster => {
      const sorted = list.toSorted((p, q) => q.monthly - p.monthly);
      const { search: _s, monthly: _m, ...first } = sorted[0]!;
      const monthly = sorted.reduce((n, x) => n + x.monthly, 0);
      return { ...first, searches: sorted.map((x) => x.search), monthly, reach: bestCase(monthly) };
    })
    .filter((x) => x.reach >= MIN_REACH)
    .toSorted((p, q) => q.monthly - p.monthly || (p.key < q.key ? -1 : 1));
}

export interface PieceAngle {
  key: string;
  text: string;
  approach: "proof" | "concept" | "personality" | "insider" | "teach" | "plain";
  register: "serious" | "dry" | "playful";
  sell: "none" | "soft" | "direct";
}
const a = (key: string, text: string, sell: PieceAngle["sell"] = "direct", approach: PieceAngle["approach"] = "teach", register: PieceAngle["register"] = "serious"): PieceAngle => ({ key, text, approach, register, sell });

/** {n} is the subject inside a sentence and {N} the subject opening one. The first angle of every group is written first. */
const PAGE: Record<Intent, PieceAngle[]> = {
  price: [a("price", "What {n} costs: what a fair price includes, what moves it up or down, and how to order at a price you see first"), a("quotes", "{N} prices compared: freelancer, agency and in-house, side by side")],
  hire: [a("hire", "{N}: what you get, how ordering works on Legiit and how to pick the right person", "direct", "proof"), a("compare", "{N}: freelancer, agency or in-house, a side-by-side comparison")],
  best: [a("best", "How to find the best {n} for your budget: what to compare before you choose")],
  choose: [a("choose", "Choosing {n}: the questions that decide it, answered")],
  alternatives: [a("alternatives", "{N} alternatives for businesses that buy: what to compare, and how Legiit works"), a("switch", "Moving from {n} to Legiit: what to take with you and how to start with one order")],
  reviews: [a("reviews", "Is {n} right for what you need? What to check before you order there or anywhere else")],
  versus: [a("versus", "{N}: how a buyer can decide between them, and when to look at a third option")],
  template: [a("template", "A {n} template you can fill in today, and where Legiit Command Center does it for you")],
  software: [a("software", "Agency marketing software: what to look for, and what Legiit Command Center does")],
};
const ARTICLE: Record<Intent, PieceAngle[]> = {
  price: [a("budget", "How much to budget for {n}, what to pay for first and what can wait", "soft"), a("quote", "Two quotes for {n} at very different prices: how to read them line by line", "soft", "insider", "dry")],
  hire: [a("choose", "How to choose someone for {n}: what to check before you pay", "soft"), a("brief", "How to write a brief for {n} so the first version is usable", "soft")],
  best: [a("questions", "What to ask before you order {n}, and the answers that should worry you", "soft", "insider")],
  choose: [a("explain", "{N} explained for the person paying for it", "soft")],
  alternatives: [a("leave", "Leaving {n}: how to move your projects without losing files, time or money", "soft")],
  reviews: [a("protect", "Ordering on {n} or any marketplace: how to protect your money before, during and after", "soft", "insider")],
  versus: [a("same", "The same job on {n}: how to compare what you would really get", "soft")],
  template: [a("fill", "How to fill in a {n} template, section by section, with an example", "soft")],
  software: [a("stack", "Which tools an agency needs to run client marketing, and which it can drop", "soft", "insider", "dry")],
};
const POST: Record<Intent, PieceAngle[]> = {
  price: [a("post-price", "What the price of {n} should buy you, in one line a buyer can use today", "soft", "insider", "dry"), a("post-quote", "The question that shows whether a quote for {n} is fair", "soft")],
  hire: [a("post-check", "One check before you pay anyone for {n}", "soft"), a("post-brief", "The line most buyers leave out of a brief for {n}", "soft", "insider", "dry")],
  best: [a("post-best", "What the best offers for {n} say that the weak ones leave out", "soft", "insider", "dry")],
  choose: [a("post-choose", "The one question that decides whether you need {n} now", "soft")],
  alternatives: [a("post-switch", "What to check before you move your work from {n} to somewhere else", "soft")],
  reviews: [a("post-protect", "How to protect your money on any freelance marketplace, in one line", "soft", "insider", "dry")],
  versus: [a("post-versus", "Comparing marketplaces by the thing that matters when a job goes wrong", "soft", "insider", "dry")],
  template: [a("post-template", "The part of a {n} most people leave empty", "soft", "insider", "dry")],
  software: [a("post-software", "The marketing tool an agency pays for twice", "soft", "insider", "dry")],
};
export const ANGLES = { overvoid_site: PAGE, legiit_blog: ARTICLE, x: POST } as const;

export const sayAngle = (angle: PieceAngle, name: string): string => angle.text.replaceAll("{n}", name).replaceAll("{N}", name.charAt(0).toUpperCase() + name.slice(1));

/**
 * What a channel writes next: the week's campaign first and in full, then everything else by size. Inside each, every
 * search group gets its first piece before any gets its second. After the last piece the list is done: new searches
 * bring new pieces.
 */
export function* piecesFor(line: keyof typeof ANGLES, list: readonly SearchCluster[], first: ReadonlySet<string> = new Set()): Generator<{ cluster: SearchCluster; angle: PieceAngle; campaign: boolean }> {
  for (const campaign of [true, false]) {
    const part = list.filter((x) => (first.has(x.group) || first.has(x.key)) === campaign);
    for (let round = 0; round < 2; round++) {
      for (const cluster of part) {
        const angle = ANGLES[line][cluster.intent][round];
        if (angle) yield { cluster, angle, campaign };
      }
    }
  }
}

/** The healthy Legiit page a piece sends people to: its own, then the category above it, then the marketplace. */
export function pageFor(cluster: Pick<SearchCluster, "path" | "product">, healthy: ReadonlyArray<{ url: string; product: string | null }>): string | null {
  if (cluster.product === "command_center") return healthy.find((d) => d.product === "command_center")?.url ?? null;
  const at = (p: string) => healthy.find((d) => d.product === "marketplace" && new URL(d.url).pathname.replace(/\/$/, "") === p)?.url ?? null;
  const parts = cluster.path ? cluster.path.split("/") : [];
  for (let n = parts.length; n > 0; n--) {
    const url = at(`/categories/${parts.slice(0, n).join("/")}`);
    if (url) return url;
  }
  return at("/marketplace") ?? at("/categories") ?? healthy.find((d) => d.product === "marketplace")?.url ?? null;
}

/** Whether the Legiit blog already has an article on the same question, read from its address. */
export function onBlogAlready(slugs: readonly string[], name: string, angle: PieceAngle): boolean {
  const covered: Record<string, RegExp> = { budget: /cost|pric|budget/, choose: /choos|hire|hiring|select/, brief: /brief/, questions: /question/, leave: /alternativ/, versus: /-vs-/ };
  const re = covered[angle.key];
  const words = name.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !["and", "work", "services", "management", "for", "the"].includes(w)).map((w) => w.replace(/s$/, ""));
  return !!re && words.length > 0 && slugs.some((s) => words.every((w) => s.includes(w)) && re.test(s));
}

const UPPER: Record<string, string> = { seo: "SEO", ppc: "PPC", ai: "AI", gbp: "GBP", ui: "UI", ux: "UX", wordpress: "WordPress", shopify: "Shopify", woocommerce: "WooCommerce", facebook: "Facebook", google: "Google", youtube: "YouTube", linkedin: "LinkedIn", instagram: "Instagram", tiktok: "TikTok" };
/** Directory names that read badly inside a sentence, said the way a buyer would. */
const SAID: Record<string, string> = {
  "shopify-woocommerce": "Shopify and WooCommerce", "content-creating": "SEO content writing", "graphics-design": "graphic design", "programming-technology": "programming", "ai-marketplace": "AI", "guest-posts": "guest posting", backlinks: "backlink", "managed-seo-services": "managed SEO",
};

/** The service a category page sells, from its address. */
export function serviceSaid(url: string): string | null {
  let parts: string[] = [];
  try {
    parts = new URL(url).pathname.split("/").filter(Boolean);
  } catch {
    return null;
  }
  if (parts[0] !== "categories" || parts.length < 2) return null;
  const last = parts.at(-1)!.toLowerCase();
  return SAID[last] ?? last.split("-").map((w) => UPPER[w] ?? w).join(" ");
}
