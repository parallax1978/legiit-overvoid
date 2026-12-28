/**
 * The first three big campaigns (28 December 2026, D-123), as they were put to the owner. He picks one and all of it
 * is built; without an answer in 24 hours the biggest is built (big-campaigns.ts). The figures are Ahrefs readings of
 * that day; every best case assumes the first place on every search it names.
 *
 * `groups` are the buyer searches that belong to the campaign: each gets its own page, article and post, which is
 * where most of the campaign's pieces come from. `pieces` are the ones no search asks for by name.
 */
export interface CampaignPiece {
  key: string;
  form: "article" | "landing_page" | "newsletter" | "post" | "topic";
  channel: "legiit_blog" | "overvoid_site" | "email" | "linkedin" | "x" | "forum";
  angle: string;
  approach?: "proof" | "concept" | "personality" | "insider" | "teach" | "plain";
  register?: "serious" | "dry" | "playful";
  sell?: "none" | "soft" | "direct";
  /** Every price read on Legiit goes into this piece, not only its own page's. */
  prices?: boolean;
}

export interface BigCampaignSpec {
  key: string;
  title: string;
  /** One paragraph for the owner. */
  pitch: string;
  /** The five questions every campaign has to answer. */
  answers: { who: string; care: string; why_legiit: string; spreads: string; six_months: string };
  /** People a month, and in six months, if everything works. */
  reachMonth: number;
  reach: number;
  /** Whole groups of searches (price, switch, ai), or single ones by their key. */
  groups: string[];
  /** What this week's posts and emails to other sites point to. */
  push: { post: string; pitch: string };
  pieces: CampaignPiece[];
}

const mail = (key: string, angle: string, sell: CampaignPiece["sell"] = "soft"): CampaignPiece => ({ key, form: "newsletter", channel: "email", angle, approach: "proof", sell });
const linkedin = (key: string, angle: string, approach: CampaignPiece["approach"] = "insider"): CampaignPiece => ({ key, form: "post", channel: "linkedin", angle, approach, register: "dry", sell: "soft" });
const article = (key: string, angle: string, more: Partial<CampaignPiece> = {}): CampaignPiece => ({ key, form: "article", channel: "legiit_blog", angle, approach: "teach", sell: "soft", ...more });
const page = (key: string, angle: string, more: Partial<CampaignPiece> = {}): CampaignPiece => ({ key, form: "landing_page", channel: "overvoid_site", angle, approach: "proof", sell: "direct", ...more });

/** For the customers who stopped buying, whichever campaign runs. Drafts only: a person picks the list and sends. */
export const LAPSED_EMAILS: readonly CampaignPiece[] = [
  mail("lapsed-1", "To customers who have not ordered for a while: one job people put off that can be ordered today, and a link to pick somebody for it", "direct"),
  mail("lapsed-2", "To customers who have not ordered for a while: how to restart a piece of marketing that stalled, in three small orders", "soft"),
  mail("lapsed-3", "To customers who have not ordered for a while: what Command Center does for somebody who does their own marketing, and how to try it", "direct"),
  mail("lapsed-4", "To customers who have not ordered for a while: a short brief they can copy, fill in and send with their next order", "soft"),
  mail("lapsed-5", "To customers who have not ordered for a while: ask them what stopped them, in a short personal note that invites a reply", "none"),
];

export const FIRST_CAMPAIGNS: readonly BigCampaignSpec[] = [
  {
    key: "real-price-list",
    title: "The Real Price List",
    pitch:
      "About 197,000 times a month somebody searches what SEO, a website, a logo, an app or a virtual assistant costs. Clutch's price guides are its most-linked pages (1,150 sites link to the one on web design), and AgencyAnalytics gets hundreds of links every year from one benchmark report. Those cover agencies. Ours shows what the work really sells for on Legiit, service by service: a price page for each one, guides to reading a quote, a price report in January, and emails, posts and pitches that all point to it. Anybody about to hire wants it whoever publishes it, newsletters, podcasts and accountants would quote it, and price pages keep being found for months. Best case: about 59,000 visits a month, 350,000 in six months.",
    answers: {
      who: "People who search what a service costs, 197,000 searches a month, most of them about to hire",
      care: "They need a fair price before they talk to anybody, whoever tells them",
      why_legiit: "The prices are on Legiit's own pages, from people selling the work today",
      spreads: "Newsletters for business owners, podcasts, accountants and the sites that already link to price guides",
      six_months: "Price pages keep being found in search, and the report can be done again every quarter",
    },
    reachMonth: 59_000,
    reach: 350_000,
    groups: ["price"],
    push: { post: "real prices for marketing and web work", pitch: "a free, current price list of what marketing and web work really sells for, service by service, that they can quote" },
    pieces: [
      page("hub", "The Real Price List: what marketing and web work costs on Legiit, service by service", { prices: true }),
      page("small", "What a small business should expect to pay for its first year of marketing, service by service", { prices: true }),
      page("agencies", "The Real Price List for agencies: what outsourced work costs before you add your margin", { prices: true }),
      article("report", "What marketing and web work costs right now: what the prices on Legiit show, service by service", { approach: "proof", prices: true }),
      article("why", "Why the same marketing job is quoted at such different prices, and what the difference should buy", { approach: "insider", register: "dry" }),
      article("quote", "How to read a quote for marketing work: every line that should be there, and the ones that hide the cost"),
      article("budget", "A marketing budget for a small business, built from real prices", { prices: true }),
      article("package", "Monthly package or one job at a time: how to work out which costs you less"),
      article("cheap", "What the cheapest offer usually leaves out, by type of work", { approach: "insider", register: "dry" }),
      mail("price-lapsed", "To customers who have not ordered for a while: see what the work you were putting off costs today", "direct"),
      mail("price-buyers", "To customers who bought before: the price list for everything else on your list, and where to start"),
      mail("price-agencies", "To agencies who bought before: what client work costs when you order it one job at a time"),
      mail("price-command", "To people who do their own marketing: plan the month in Command Center, then order only what needs a person"),
      linkedin("li-1", "The question every business owner asks last and should ask first: what should this cost"),
      linkedin("li-2", "Two quotes for the same job at very different prices, and how to tell which one is honest"),
      linkedin("li-3", "What an agency owner learns from looking at prices for outsourced work", "concept"),
      linkedin("li-4", "Why a price on the page changes the conversation between a buyer and a provider", "concept"),
      linkedin("li-5", "The cost of a job done twice, and how to avoid it"),
      { key: "forum", form: "topic", channel: "forum", angle: "What did you pay for your last piece of marketing work, and was it worth it? Compare notes with other buyers", approach: "plain", sell: "none" },
    ],
  },
  {
    key: "second-opinion",
    title: "Did You Get What You Paid For?",
    pitch:
      "Only 30% of small businesses would recommend their SEO company (a Backlinko survey), and Fiverr's reviews are full of refunds refused and AI work sold as hand-made. So we give buyers a free second opinion: simple checks for work they already bought, one for every service, and pages for people leaving Fiverr, Upwork or their agency (58,000 searches a month). Buyers want the check whoever makes it. Legiit fits because you order one job at a time from vetted freelancers. Small business groups and newsletters would share it. Best case: about 17,000 people a month, 105,000 in six months.",
    answers: {
      who: "Business owners unhappy with work they bought, and people looking for another marketplace, 58,000 searches a month",
      care: "They want to know whether they were short-changed, whoever tells them",
      why_legiit: "On Legiit a buyer orders one job at a time from vetted freelancers",
      spreads: "Small business groups, newsletters and forums where buyers warn each other",
      six_months: "The checks and the pages about other marketplaces keep being found in search",
    },
    reachMonth: 17_000,
    reach: 105_000,
    groups: ["switch"],
    push: { post: "checking work you already paid for", pitch: "a free set of checks their readers can use on marketing work they already paid for" },
    pieces: [
      page("hub", "Did you get what you paid for? Free checks for marketing and web work you already bought"),
      ...(["SEO work", "backlinks", "a website", "a logo", "website copy", "blog articles", "social media management", "a paid ads account", "a WordPress site", "video editing", "a virtual assistant's work"] as const).map((s, i) => page(`check-${i + 1}`, `Check ${s} you paid for: what to look at, what good looks like and what to do if it is not right`, { approach: "teach" })),
      article("ai", "How to tell whether the work you bought was written by a person or by a machine, and when it matters", { approach: "insider" }),
      article("refund", "The work is not what you ordered: what to send, what to ask for and how to order it again properly"),
      article("fire", "How to leave an agency without losing your website, your accounts or your files"),
      article("second", "When to pay for a second opinion on your marketing, and what to ask for"),
      mail("check-lapsed", "To customers who have not ordered for a while: a free check for the last piece of marketing work you paid for"),
      mail("check-buyers", "To customers who bought before: how to check your next delivery before you accept it"),
      mail("check-agencies", "To agencies who bought before: the checks to run on outsourced work before a client sees it"),
      linkedin("li-1", "The quiet reason business owners stop trusting marketers"),
      linkedin("li-2", "Three things to check in work you already paid for"),
      linkedin("li-3", "What a second opinion on your marketing should tell you", "teach"),
      linkedin("li-4", "Buying one job at a time instead of a retainer, and what it changes", "concept"),
    ],
  },
  {
    key: "who-does-ai-recommend",
    title: "Who Does AI Recommend?",
    pitch:
      "We ask ChatGPT, Gemini and others for the best plumber, dentist and lawyer in 25 cities and publish who gets named and who never does. Owners look themselves up, local news gets a story for each city, and the ones left out need help Legiit sells (118,000 searches a month for it). None of the five competitors studied does this. Repeat it every quarter and it stays news. Best case: about 35,000 people a month, 210,000 in six months, local news not counted.",
    answers: {
      who: "Owners of local businesses, and people searching for help with AI search, 118,000 searches a month",
      care: "Everybody wants to know whether AI names them or the shop next door",
      why_legiit: "Legiit sells the work that gets a business named",
      spreads: "Local news in each city, trade associations and the businesses that are named",
      six_months: "The lists are searched for by city and trade, and every new round is news again",
    },
    reachMonth: 35_000,
    reach: 210_000,
    groups: ["ai"],
    push: { post: "which businesses AI recommends, and why", pitch: "the results for their own city or trade: which businesses AI assistants recommend and which they never name" },
    pieces: [
      page("hub", "Who does AI recommend? How a local business gets named by AI assistants, and who can help"),
      ...(["dentists", "law firms", "plumbers", "roofers", "real estate agents", "restaurants", "accountants", "clinics"] as const).map((s, i) => page(`trade-${i + 1}`, `AI search for ${s}: what makes an assistant name one business and not another, and what to order first`, { approach: "teach" })),
      article("self", "How to check whether AI assistants recommend your business, in ten minutes"),
      article("first", "What to fix first when AI assistants never mention your business"),
      article("agency", "How an agency can add AI search to what it sells without hiring anybody", { approach: "insider" }),
      mail("ai-lapsed", "To customers who have not ordered for a while: check whether AI assistants name your business, and what to do if they do not"),
      mail("ai-buyers", "To customers who bought before: the next thing to order now that people ask AI instead of searching"),
      mail("ai-agencies", "To agencies who bought before: the question every client will ask this year, and an answer you can sell"),
      linkedin("li-1", "Ask an AI assistant for the best business of your kind in your city, then look at who is missing"),
      linkedin("li-2", "Being first on Google and unknown to AI: how that happens", "teach"),
      linkedin("li-3", "What an AI assistant reads before it recommends somebody", "teach"),
    ],
  },
];
