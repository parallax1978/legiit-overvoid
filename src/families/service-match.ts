/**
 * Whether Legiit's verified directory shows it can do the service a buyer asks for (D-067).
 *
 * One shared word is not evidence: "Claude accounts" shares a word with the category "Claude skills" and asks for
 * something else entirely. A request counts as something Legiit offers only on one of these:
 *
 * 1. **A whole category.** Every word of a verified category's name, or of another name the same service is known
 *    by (recorded below), is in the request. "Shopify developer" is the Shopify category; "technical SEO audit" is
 *    technical SEO.
 * 2. **A broad subject with a kind of work.** A few top categories are subjects, not services (AI, video, audio,
 *    e-commerce, databases). Naming the subject is not enough; naming it with work Legiit's sellers do on it is:
 *    "AI implementation and consulting", "video production". "An AI tool" or "AI accounts" is not.
 *
 * 3. **Services listed now.** The names of the individual services legiit.com lists (its public services sitemap): one of
 *    them offers all of what is asked for, as its own subject and not as whom it is for ("a website for electricians"
 *    is no electrician).
 *
 * What is asked for decides, not which words appear in the text. The words of a name must stand together ("AI
 * vendor contracts" and "software" elsewhere in the sentence are not "AI software"); a thing named only as what the
 * request is for ("a cash advance for my online store") is context; and a request whose own object is a physical good
 * or trade ("logo embroidery", "car audio installation") is not the digital service that shares its words.
 *
 * Before either, a request to buy, rent, resell or be supplied with accounts, logins, licences, credits and the like
 * is turned away: that is trade in access, which no Legiit category sells, whatever product names it mentions.
 * Work on an account (managing a Google Ads account, setting one up) is work and is not turned away by this.
 *
 * With no directory, or no service named, nothing is known to be missing and the request is not turned away.
 */

export interface ServicePage {
  name: string;
  url: string;
  level: string;
}

export interface ServiceMatch {
  offered: boolean;
  basis: "no directory" | "no service named" | "category" | "subject with work" | "services listed" | "trade in access" | "not a digital service" | "no category";
  /** The verified category the match rests on. */
  category: ServicePage | null;
  /** In words, for the record and the dashboard. */
  reason: string;
}

// ------------------------------------------------------------------------------------------------
// Words

/** Words that say nothing about which service is meant. */
const GENERIC = new Set([
  "service", "services", "help", "expert", "experts", "freelancer", "freelancers", "freelance", "freelancing", "agency", "agencies", "and", "or", "for", "the", "a", "an", "of", "to", "in", "on", "with", "my", "our",
  "other", "work", "someone", "somebody", "specialist", "specialists", "professional", "professionals", "provider", "providers", "need", "needed", "looking", "hire", "hiring", "wanted", "good", "best", "reliable",
]);
/** Words in a directory name that are the directory's own packaging, not part of the service. */
const CONTAINER = new Set(["marketplace", "online", "legiit", "misc", "misc1", "misc2", "by", "us"]);

/** Spellings joined or split differently by different writers, brought to one form before words are taken. */
const SPELLING: Array<[RegExp, string]> = [
  [/\be[- ]commerce\b/g, "ecommerce"],
  [/\bweb ?sites?\b/g, "web site"],
  [/\bvoice[- ]?overs?\b/g, "voiceover"],
  [/\bword ?press\b/g, "wordpress"],
  [/\bwoo ?commerce\b/g, "woocommerce"],
  [/\bt[- ]?shirts?\b/g, "tshirt"],
  [/\bon[- ]page\b/g, "onpage"],
  [/\bchat ?bots?\b/g, "chatbot"],
  [/\bbook[- ]keep/g, "bookkeep"],
  [/\bpay[- ]per[- ]click\b/g, "ppc"],
  [/\bweb ?3(?:\.0)?\b/g, "web3"],
  [/\bweb 30\b/g, "web3"],
  [/\ba\.i\.?(?=\s|$)/g, "ai"],
  [/\bartificial intelligence\b/g, "ai"],
  [/\bu\.?i\.?\s*\/\s*u\.?x\.?\b/g, "ui ux"],
  [/\bre-?(?=(?:design|build|built|writ|brand)\w*\b)/g, ""],
  [/\b(sales|web|site|email|newsletter|ad|ads|landing page|product page|sales page|marketing|product|brand) copy\b/g, "$1 copywriting"],
  [/\bgoogle my business\b|\bgmb\b|\bgbp\b/g, "google business profile"],
];

/** Words whose ending is part of the word, or whose shortened form would read as another word. */
const WHOLE = new Set([
  "marketing", "accounting", "poster", "banner", "flyer", "cover", "letter", "paper", "order", "offer", "server", "number", "twitter", "career", "partner", "master", "center", "filter", "folder", "header", "footer",
  "newsletter", "browser", "computer", "customer", "user", "color", "error", "monitor", "factor", "sector", "doctor", "tutor", "building", "wedding", "spring", "string", "thing", "something", "anything", "nothing",
  "during", "morning", "evening", "ceiling", "clothing", "pricing", "shipping", "plumbing", "roofing", "flooring", "housing", "banking", "nursing", "ring", "king", "wing", "sing", "bring", "press", "business",
  "seed", "feed", "need", "speed", "embed", "bed", "red", "led", "shed", "hundred", "news", "series", "species", "lens", "bus", "gas", "canvas", "atlas", "bias", "virus", "status", "focus", "bonus", "campus",
]);
/** Words that belong to one service under several forms the ending rules do not join. */
const FORM: Record<string, string> = {
  ads: "ad", advert: "ad", adverts: "ad", advertising: "ad", advertisement: "ad", advertisements: "ad",
  marketer: "marketing", marketers: "marketing",
  accountant: "accounting", accountants: "accounting",
  written: "writ", wrote: "writ",
  consultation: "consult", consultations: "consult", consultancy: "consult", consultancies: "consult",
  transcribe: "transcript", transcribing: "transcript", transcriber: "transcript", transcribers: "transcript", transcription: "transcript", transcriptions: "transcript", transcriptionist: "transcript", transcripts: "transcript",
  production: "produc", productions: "produc",
  cv: "resume", cvs: "resume", "résumé": "resume", "résumés": "resume",
  apps: "app", vas: "va",
  graphics: "graphic", logos: "logo", seo: "seo", ppc: "ppc", ai: "ai",
  builder: "build", builders: "build", built: "build", building: "build",
  coder: "cod", coders: "cod", coding: "cod", code: "cod", codes: "cod",
  translation: "translat", translations: "translat",
  implementation: "implement", implementations: "implement",
  vocalist: "singer", vocalists: "singer", singer: "singer", singers: "singer",
  subtitles: "caption", subtitle: "caption", subtitling: "caption",
};

/** One pass of the ending rules. */
function step(w: string): string {
  if (w.length <= 3 || /\d/.test(w) || WHOLE.has(w)) return w;
  if (w.endsWith("ies") && w.length > 4) w = `${w.slice(0, -3)}y`;
  else if (w.endsWith("s") && !/(?:ss|us|is)$/.test(w)) w = w.slice(0, -1);
  const form = FORM[w];
  if (form && form !== w) return form;
  if (w.length <= 3 || WHOLE.has(w)) return w;
  w = w.replace(/is(e|ed|er|ing|ation)$/, "iz$1");
  const cut = /^(.{3,}?)(?:ization|ment|ancy|ant|ing|ion|er|or|ed)$/.exec(w);
  if (cut) {
    w = w.endsWith("ization") ? `${cut[1]}iz` : cut[1]!;
    // A consonant doubled before the ending is single in the word itself (programming, program).
    if (/([b-df-hj-np-tv-z])\1$/.test(w) && !/(?:ll|ss|ff|zz)$/.test(w)) w = w.slice(0, -1);
  }
  if (w.endsWith("graphy")) w = w.slice(0, -1);
  if (w.length > 3 && w.endsWith("e")) w = w.slice(0, -1);
  return w;
}

/** A word in the one form its service is matched under (developer, developing and development are one word). */
function stem(raw: string): string {
  let w = FORM[raw] ?? raw;
  for (let i = 0; i < 4; i++) {
    const next = step(w);
    if (next === w) break;
    w = next;
  }
  return w;
}

const normalise = (s: string) => SPELLING.reduce((t, [re, to]) => t.replace(re, to), s.toLowerCase().replace(/[’']/g, ""));

/** The words of a phrase that say which service it is, each in one form. */
export function serviceWords(s: string, drop: ReadonlySet<string> = GENERIC): string[] {
  return normalise(s)
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .split(" ")
    .filter((w) => w && !drop.has(w) && !/^\d+$/.test(w))
    .map(stem);
}

// ------------------------------------------------------------------------------------------------
// The directory's names

/**
 * Other names for a directory category: a directory name that joins two services ("shopify woocommerce"), one that
 * says more than the service's usual name ("blog post content services"), or a service widely known by another name
 * (PPC and Google Ads). Each entry is a full name: all its words must be in the request. Recorded from the directory's
 * names as read on 2026-12-22 and ordinary trade usage; a name that leaves the directory leaves this list without
 * effect. Nothing here claims what a category currently lists.
 */
const ALSO_KNOWN_AS: Record<string, readonly string[]> = {
  "shopify woocommerce": ["shopify", "woocommerce"],
  "editing proofreading": ["proofreading", "copy editing", "book editing", "manuscript editing", "novel editing", "memoir editing", "essay editing"],
  "resumes cover letters": ["resume", "cover letter"],
  "producers composers": ["music producer", "composer", "intro music", "theme music", "background music", "podcast music"],
  "session musicians singers": ["musician", "singer"],
  "cartoons characters": ["cartoon", "character design"],
  "mixing and mastering": ["mixing", "mastering"],
  "ai agents automation": ["ai agent", "ai automation", "ai workflow", "custom gpt", "zapier", "n8n"],
  "ai art": ["ai art", "ai image", "ai generated image"],
  "graphics design": ["graphic design", "cover design", "cover art"],
  "online businesses for sale": ["online business", "business for sale", "established store", "established site"],
  "programming technology": ["programming", "programmer", "python", "javascript", "php", "web scraping", "api integration", "software development", "software developer", "software engineer", "software engineering"],
  "ai application development": ["ai application", "ai app", "ai development", "ai integration", "ai implementation", "ai software"],
  "ai content creation": ["ai content"],
  "chatgpt prompt engineering": ["prompt engineering", "chatgpt prompt"],
  "accounting and bookkeeping virtual assistant": ["bookkeeping", "accounting"],
  "audio transcription": ["transcription"],
  "blog post content services": ["blog post", "blog content", "blog writing", "article writing"],
  "book covers ebook covers": ["book cover", "ebook cover"],
  "brand style guides": ["brand guide", "style guide", "brand guidelines", "brand identity"],
  "conversion optimization": ["conversion optimization", "conversion rate"],
  "email marketplace": ["email marketing", "email campaign", "email copywriting", "email newsletter"],
  "facebook ads": ["facebook ad", "meta ad", "instagram ad"],
  "film tv screenplays": ["screenplay", "screenwriting"],
  "general virtual assistant": ["virtual assistant", "executive assistant", "administrative assistant", "admin assistant", "remote assistant"],
  "local seo": ["local seo", "google business profile"],
  "flyer design": ["flyer"],
  "influencer marketing": ["influencer marketing", "influencer outreach", "influencer campaign"],
  "reputation management": ["reputation management", "online reputation"],
  "social media design": ["social media design", "social media graphic", "social media banner", "instagram graphic"],
  "social media management": ["social media management", "content calendar", "instagram management", "social media posting", "community management"],
  "video editing": ["video editing", "reel editing", "short editing", "podcast video editing", "footage editing"],
  "web design": ["web design", "web site"],
  chatbots: ["chatbot", "discord bot", "telegram bot", "slack bot", "whatsapp bot"],
  "generative engine optimization": ["generative engine optimization", "answer engine optimization", "ai search optimization"],
  "infographics design services": ["infographic"],
  "internet marketing": ["internet marketing", "digital marketing", "online marketing"],
  "intros animated logos": ["logo animation", "animated logo", "video intro"],
  "jingles drops": ["jingle"],
  "landing page design": ["landing page"],
  "legal virtual assistant": ["legal virtual assistant", "legal assistant", "paralegal"],
  "linkedin ad campaigns": ["linkedin ad", "linkedin campaign"],
  "linkedin content services": ["linkedin content", "linkedin post", "linkedin ghostwriting"],
  "linkedin profile optimization": ["linkedin profile"],
  "logo design": ["logo"],
  "mobile apps": ["mobile app", "ios app", "android app"],
  "nft design services": ["nft"],
  "on page seo service": ["onpage seo"],
  "packaging label design": ["packaging design", "label design"],
  "page speed optimization": ["page speed", "site speed", "speed optimization"],
  "pbn links": ["pbn"],
  "podcast cover art": ["podcast cover", "podcast art"],
  ppc: ["ppc", "google ad", "paid search", "adwords", "search ad"],
  "press release distribution": ["press release", "press coverage", "media coverage"],
  "product photo editing": ["product photo", "photo editing", "photo retouching"],
  "image editing": ["image editing", "photo editing", "retouching", "background removal"],
  "qa testing": ["qa", "software testing", "app testing", "site testing"],
  "surfer seo content": ["surfer seo"],
  "tiktok ads manager": ["tiktok ad"],
  "tiktok shop creator": ["tiktok shop"],
  "ugc videos": ["ugc"],
  "video captioning": ["video caption", "caption"],
  "video spokesperson services": ["spokesperson"],
  "voice overs": ["voiceover", "voice actor", "voice talent", "narration", "narrator"],
  "explainer videos": ["explainer video", "explainer"],
  "web 30 development": ["web3", "blockchain development", "smart contract"],
  "web development": ["web development", "full stack", "frontend development", "backend development", "ecommerce site", "ecommerce store", "online store"],
  "web mobile design": ["ui design", "ux design", "app design", "ui ux", "wireframe"],
  "white label services": ["white label"],
  "whiteboard videos": ["whiteboard video", "whiteboard animation"],
  "youtube scriptwriting": ["youtube scriptwriting", "youtube script"],
  "youtube thumbnail design": ["youtube thumbnail", "thumbnail design"],
  "3d models product design": ["3d model", "3d design", "3d rendering", "product design"],
  "animated videos": ["animated video", "animation", "motion graphic"],
  "banner ads design": ["banner design", "banner ad", "display ad"],
  "desktop applications": ["desktop application", "desktop app"],
  "graphics for streamers": ["stream overlay", "twitch overlay", "stream graphic"],
  "guest posts": ["guest post", "guest blogging"],
  "haro links": ["haro"],
  hosting: ["web hosting", "site hosting", "wordpress hosting", "server hosting"],
  traffic: ["web traffic", "site traffic", "organic traffic", "targeted traffic"],
  courses: ["online course"],
  plugins: ["wordpress plugin", "plugin development", "custom plugin"],
  backlinks: ["backlink", "link building"],
  presentations: ["presentation", "pitch deck", "slide deck", "powerpoint"],
};

/**
 * Top categories that are a subject, not a service. Their own name never matches alone: the request must name the
 * subject together with work on it (below). "lifestyle" names no service at all and never matches.
 */
const SUBJECTS: Record<string, readonly string[]> = {
  "ai marketplace": ["ai", "llm", "gpt", "chatgpt", "openai", "claude", "genai"],
  "audio services": ["audio", "podcast"],
  "other audio services": ["audio", "podcast"],
  video: ["video"],
  ecommerce: ["ecommerce"],
  database: ["database"],
  lifestyle: [],
};

/** Work Legiit's sellers do on a subject: making, changing, running or advising on it. */
const WORK =
  /\b(?:develop\w*|design\w*|build\w*|built|creat\w*|writ\w*|edit\w*|produc(?:e|er|ers|tion|ing)|manag\w*|market(?:ing|er|ers)|optimi[sz]\w*|consult\w*|implement\w*|integrat\w*|automat\w*|set(?:ting)?[- ]?up|install\w*|configur\w*|migrat\w*|customi[sz]\w*|cod(?:e|ing|er|ers)|program(?:ming|mer|mers)|engineer\w*|train(?:ing|er|ers|s)?(?! (?:data|set|example)s?\b)|assess\w*|roadmap\w*|audit\w*|strateg\w*|advice|advis\w*|maintenance|maintain\w*|fix\w*|troubleshoot\w*|animat\w*|record(?:ing)?|mix(?:ing)?|master(?:ing)?|transcri\w*|translat\w*|caption\w*|campaigns?|script\w*|administrat\w*)\b/i;

/**
 * "Consulting" is work on some subject. It is evidence only for a subject the directory also lists, or for business
 * in general (what the consulting category is for); "immigration consulting" is not something the directory shows.
 */
const BUSINESS = new Set(["business", "startup", "strategy", "strategic", "growth", "small", "digital", "company", "entrepreneur", "sales", "operations", "coaching", "management", "advice", "advisor", "planning"].map(stem));

// ------------------------------------------------------------------------------------------------
// Trade in access

const ACCESS = /\b(?:accounts?|logins?|credentials?|api keys?|licen[cs]es?(?: keys?)?|subscriptions?|seats?|credits?|prox(?:y|ies)|gift cards?|invite codes?|vouchers?|gpus?|compute)\b/i;
const TRADE = /\b(?:suppl(?:y|ier|iers|ies|ying)|re-?sell\w*|wholesale\w*|buy(?:ing|er|ers)?|purchas\w*|sell(?:ing|er|ers)?|for sale|in stock|rent(?:al|ing)?|leas(?:e|ing)|shar(?:e|ed|ing)|cheap\w*|aged|vendors?|dealers?|distribut\w*|account resources?|group[- ]buy\w*)\b/i;
const WORK_ON_IT = /\b(?:manag\w*|set(?:ting)?[- ]?up|audit\w*|integrat\w*|implement\w*|consult\w*|build\w*|develop\w*|automat\w*|optimi[sz]\w*|configur\w*|migrat\w*|recover\w*|secur\w*|clean\w*|reconcil\w*|bookkeep\w*|design\w*|run(?:ning)?|handl\w*|campaigns?|restructur\w*|fix\w*|troubleshoot\w*)\b/i;

/** Whether a request is to be supplied with access (accounts, logins, licences, credits), not to have work done. */
export function tradesInAccess(text: string): boolean {
  return text.split(/(?<=[.!?])\s+|\n+/).some((s) => ACCESS.test(s) && TRADE.test(s) && !WORK_ON_IT.test(s));
}

// ------------------------------------------------------------------------------------------------

/**
 * What Legiit's software products do, in the words their own pages use: Command Center is where a business manages
 * the work it buys and sees problems such as weak SEO flagged (legiit.com/about, read 2026-12-23), and it is an
 * owner's tool for the rest of what its own page names (below); Legiit Leads finds local businesses to sell SEO and
 * related services to (legiitleads.com, read 2026-12-23). A buyer who names something else is not asking for these
 * products, whatever product the reading suggested.
 */
const MANAGES_BOUGHT_WORK =
  /\b(?:seo|search rankings?|audits?|site health|analytics|reports?|reporting|dashboards?|portals?|white[- ]label|approvals?|workflows?|operations|projects?|tasks?|(?:manag\w*|coordinat\w*|oversee\w*|organi[sz]\w*)\b[^.]{0,60}\b(?:freelanc\w*|contractors?|vendors?|agenc\w*|clients?|stores?|sites?|websites?|teams?|work|orders?|deliverables?|outsourc\w*)|(?:freelanc\w*|contractors?|vendors?|agency|client|store|website|work|marketing|business) (?:management|operating system|software|platform))\b/i;
/**
 * Command Center in the words of its own page (cc.legiit.com, read 2026-12-25, D-084): help deciding what comes next,
 * a plan and a direction, being found on Google and in AI answers (SEO, GEO and AEO tools, keyword and question
 * research), article drafts, briefs, captions, brand guides and images, handing work to a freelancer, and all of it
 * in one place. Before this, a business owner who asked for a marketing plan or for what to do next was told that
 * nothing on the product's pages says it does this, and the need was never taken up.
 */
const OWNERS_TOOL =
  /\b(?:next steps?|what comes next|what (?:\w+ ){0,2}(?:to|should (?:i|we)) (?:do|work on|focus on|fix|prioriti[sz]e)\b[^.]{0,20}?\b(?:next|first)|priorit(?:ies|i[sz]\w+)|(?:marketing|growth|business|content|seo|search|digital|brand|go[- ]to[- ]market|launch) (?:plan\w*|strateg\w*|roadmaps?|direction|guidance|advice|priorit\w*|recommendations?)|(?:plan|strategy|roadmap)s? (?:for|to grow) (?:my|our|the|a|an) (?:small |local |online |new )?(?:business|company|shop|store|site|website|brand|startup|practice|agency|marketing)|(?:geo|aeo)(?![- ]?(?:fenc|target|locat|tag|graph))|(?:generative|answer) engine optimi[sz]ation|ai (?:tools?|assistants?|advisors?|search|answers?|overviews?|visibility|focus groups?)|keywords? research|customer questions|content (?:ideas?|starters?|drafts?|briefs?|tools?|creation)|article drafts?|(?:writer'?s?|creative) briefs?|landing[- ]page starters?|social (?:media )?captions?|brand (?:guides?|voice)|image (?:creation|generation)|delegat\w*|all[- ]in[- ]one|(?:one|a single) (?:place|tool|dashboard|platform|app))\b/i;
const either = (...r: RegExp[]) => new RegExp(r.map((x) => `(?:${x.source})`).join("|"), "i");
const PRODUCT_DOES: Record<string, RegExp> = {
  command_center: either(MANAGES_BOUGHT_WORK, OWNERS_TOOL),
  legiit_leads: /\b(?:leads?|prospect\w*|cold (?:email|outreach|calling)|outreach|find(?:ing)? (?:new )?(?:clients?|customers?)|client acquisition)\b/i,
};

/** The words that ask, directly before what they ask for: "any good …", "looking for …", "need …". */
const ASKS = /\b(?:any(?:one|body)?|looking for|searching for|need(?:s|ed|ing)?|want(?:s|ed|ing)?|recommend\w*|suggest\w*|best|good|find(?:ing)?|get(?:ting)?|buy(?:ing)?)\b/gi;
/** How near to them it has to stand: room for "a tool to" or "some B2B", not for the rest of a sentence. */
const ASK_REACH = 24;

/**
 * Whether a software product does what a buyer asks for: by the service named, or by what their own words ask for. The
 * name alone does not settle it, because it can be the asker's own trade ("SEO agency here, any good lead lists?" was
 * read as "seo"). True where nothing is named or the product has no record here.
 */
export function productDoes(product: string, service: string | null | undefined, quote?: string | null): boolean {
  const named = String(service ?? "").trim();
  const does = PRODUCT_DOES[product];
  if (!named || !does || does.test(named)) return true;
  const said = String(quote ?? "");
  return [...said.matchAll(ASKS)].some((m) => {
    const after = said.slice(m.index + m[0].length);
    const what = does.exec(after);
    return !!what && what.index <= ASK_REACH && !/[.!?;]/.test(after.slice(0, what.index));
  });
}

// ------------------------------------------------------------------------------------------------
// What the request is for

/** Words after which a request says what the service is for, from whom, or with what: the asked-for thing stands before. */
const LINK = new Set(["for", "from", "to", "with", "on", "in", "into", "at", "about", "that", "which", "who", "because", "so", "of"]);
/** The links that turn "X for Y" into "Y X": a cover for an ebook is an ebook cover. */
const JOINS = new Set(["for", "of", "on"]);
/** Words that ask without naming a thing: "a quote for a logo" asks for a logo. */
const NEUTRAL = new Set([
  "quote", "quotes", "price", "prices", "cost", "costs", "budget", "recommendation", "recommendations", "suggestion", "suggestions", "referral", "referrals", "advice", "project", "projects", "idea", "ideas", "contractor",
  "contractors", "contract", "company", "firm", "studio", "team", "person", "people", "partner", "vendor", "talent", "candidate", "candidates", "monthly", "weekly", "ongoing", "affordable", "new", "simple", "custom", "urgent", "small", "outsourced", "remote",
].map(stem));
/** Things a service makes or works on. Named only after "for", they are what the request serves, not what it asks. */
const THINGS = new Set(["store", "site", "app", "page", "shopify", "woocommerce", "wordpress", "plugin", "logo", "banner", "video", "game", "chatbot", "book", "presentation", "resume", "business", "brochure", "newsletter", "podcast"].map(stem));
/** Goods, trades and hire of equipment. They decide only as the thing asked for: "SEO for a car rental firm" asks for SEO. */
const PHYSICAL = /^(?:repairs?|repairing|rentals?|embroider\w*|manufactur\w*|factory|factories|warehous\w*|fulfill?ment|freight|shipping|delivery|printing|printed|prints|install\w*|equipment|hardware|prototypes?|samples|supplier|suppliers|wholesale\w*|catering|cleaning|movers|parts)$/i;
/** Work that has to be done at the buyer's place. "On-site SEO" is a kind of SEO. */
const IN_PERSON = /\bin[- ]person\b|\bin[- ]office\b|\bon[- ]?site\b(?!\s+(?:seo|optimi[sz]|search|content|audit))/i;
/** What makes work named by such a word digital after all: a WordPress repair, a theme installation. */
const DIGITAL = /\b(?:web|sites?|websites?|wordpress|shopify|woocommerce|stores?|pages?|plugins?|themes?|apps?|software|code|scripts?|databases?|servers?|pixels?|tags?|analytics|emails?|data|listings?|accounts?|crm|api|seo|ssl|files?|chatbots?|links?|reputation)\b/i;
/** Asking for a finished product to use. Having one made is work. */
const PRODUCT = /^(?:software|tools?|platforms?|saas)$/i;
const MADE = /\b(?:build\w*|built|develop\w*|custom\w*|creat\w*|cod(?:e|ing|er|ers)|program\w*|engineer\w*|integrat\w*|design\w*)\b/i;
/** Buying a running business or site, which is its own category and not web development. */
const ACQUIRE = /\b(?:buy|buying|purchas(?:e|ing)|acquir(?:e|ing))\b(?:\s+[\w-]+){0,4}?\s+(?:stores?|shops?|sites?|business(?:es)?|blogs?|saas)\b(?!\s+(?:design|develop\w*|build\w*|audit\w*|redesign\w*|maintenance|traffic|content|hosting))/i;

interface Word {
  stem: string;
  raw: string;
  /** Which part of the request it stands in: 0 before the first link word that follows a named thing. */
  part: number;
  /** The link word directly after it, if any. */
  link: string | null;
}

/** The request's words in order, without the generic ones, each with the part of the request it stands in. */
function wordsOf(text: string): Word[] {
  const out: Word[] = [];
  let part = 0;
  for (const raw of normalise(text).replace(/[^\p{L}\p{N}]+/gu, " ").split(" ")) {
    if (!raw) continue;
    if (LINK.has(raw)) {
      const last = out.at(-1);
      if (last) {
        last.link ??= raw;
        part++;
      }
      continue;
    }
    if (GENERIC.has(raw) || /^\d+$/.test(raw)) continue;
    out.push({ stem: stem(raw), raw, part, link: null });
  }
  return out;
}

/** The part of the request that says what is asked for: the first one naming something. */
function askedFor(words: Word[]): Word[] {
  for (const part of new Set(words.map((w) => w.part))) {
    const here = words.filter((w) => w.part === part && !NEUTRAL.has(w.stem));
    if (here.length) return here;
  }
  return [];
}

/** Where all the words of a name stand together in the request, in its order or as "X for Y"; null when they do not. */
function together(words: Word[], phrase: string, drop: ReadonlySet<string>): Word[] | null {
  const name = [...new Set(serviceWords(phrase, drop))];
  if (!name.length) return null;
  for (let i = 0; i < words.length; i++) {
    if (!name.includes(words[i]!.stem)) continue;
    const span = words.slice(i, i + name.length + 2);
    const at = name.map((n) => span.findIndex((w) => w.stem === n));
    if (at.some((x) => x < 0)) continue;
    const found = span.slice(0, Math.max(...at) + 1);
    if (at.every((x, k) => k === 0 || x > at[k - 1]!)) return found;
    // The other way round it holds for work done on the thing ("edit my videos") and for "a cover for my ebook".
    const first = found[0]!;
    if (WORK.test(first.raw) || (first.link && JOINS.has(first.link))) return found;
  }
  return null;
}

/** Whether what stands together is only what the request serves: a thing named after "for", with nothing done to it. */
function isContext(words: Word[], found: Word[], asked: Word[]): boolean {
  if (!asked.length || found.some((w) => asked.includes(w))) return false;
  return THINGS.has(found.at(-1)!.stem) && !words.some((w) => WORK.test(w.raw));
}

// ------------------------------------------------------------------------------------------------
// The individual services legiit.com lists

/** The word a part of a request or a listing is about: its last word that is neither work nor filler. */
const subjectOf = (part: Word[]): Word | null => part.filter((w) => !WORK.test(w.raw) && !NEUTRAL.has(w.stem)).at(-1) ?? null;

/**
 * The listed services that do what is asked for. Every word of it has to be in what one listing offers (what stands
 * before "for", "to", "with"), about the same subject or with the same work done on it, so a listing that only serves
 * the people named, or only mentions the word, is not counted. The kind of work may be worded differently where the
 * thing worked on has two words or more ("manage our product listings", "product listing optimization"). One word on
 * its own ("mannequins") is no evidence: another word of the request has to be in the same listing. Having an account
 * or a licence is not work on one.
 */
function listedFor(words: Word[], asked: Word[], services: ReadonlyArray<string>): string[] {
  const subject = subjectOf(asked);
  const work = asked.filter((w) => WORK.test(w.raw)).map((w) => w.stem);
  if (!subject || (!work.length && ACCESS.test(subject.raw))) return [];
  const things = [...new Set(asked.filter((w) => !WORK.test(w.raw) && !NEUTRAL.has(w.stem)).map((w) => w.stem))];
  const need = things.length >= 2 ? things : [...new Set(asked.map((w) => w.stem))];
  const rest = need.length === 1 ? words.filter((w) => !asked.includes(w) && !NEUTRAL.has(w.stem)).map((w) => w.stem) : null;
  // A cheap pass on the start of each word first: twenty thousand names are parsed only where they could match.
  const starts = need.map((w) => w.slice(0, 4));
  const out: string[] = [];
  for (const name of services) {
    if (!starts.every((x) => name.includes(x))) continue;
    const all = wordsOf(name);
    const offers = askedFor(all);
    if (!need.every((w) => offers.some((o) => o.stem === w))) continue;
    if (rest && !rest.some((w) => all.some((o) => o.stem === w))) continue;
    if (subjectOf(offers)?.stem === subject.stem || work.some((w) => offers.some((o) => o.stem === w))) out.push(name);
  }
  return out;
}

const NAME_DROP = new Set([...GENERIC, ...CONTAINER]);
/** More than any name has words, so a name in what is asked for always ranks above one in the rest of the request. */
const ASKED_FIRST = 100;

/**
 * What the verified directory shows for a requested service. `quote` is the request in its writer's own words, read
 * for trade in access when no service is named.
 */
export function matchService(pages: ReadonlyArray<ServicePage> | null | undefined, service: string | null | undefined, quote?: string | null, listed?: ReadonlyArray<string> | null): ServiceMatch {
  const named = String(service ?? "").trim();
  if (!pages?.length) return { offered: true, basis: "no directory", category: null, reason: "no verified directory to compare with" };
  if (tradesInAccess(named || String(quote ?? ""))) return { offered: false, basis: "trade in access", category: null, reason: "a request to be supplied with accounts, logins, licences or credits, which no Legiit category sells" };
  const words = wordsOf(named);
  const all = new Set(words.map((w) => w.stem));
  if (!all.size) return { offered: true, basis: "no service named", category: null, reason: "the request names no service to compare" };
  const asked = askedFor(words);
  const object = asked.at(-1);
  if (IN_PERSON.test(named) || (object && PHYSICAL.test(object.raw) && !DIGITAL.test(asked.map((w) => w.raw).join(" ")))) {
    return { offered: false, basis: "not a digital service", category: null, reason: `a physical good, trade, hire or work done in person, not a digital service ("${named.slice(0, 120)}")` };
  }
  const acquiring = ACQUIRE.test(normalise(named));

  // 1. A whole verified category, by its own name or another name for the same service.
  let best: { page: ServicePage; n: number; top: boolean } | null = null;
  for (const p of pages) {
    const key = p.name.toLowerCase();
    if (SUBJECTS[key]) continue;
    if (acquiring) {
      if (key === "online businesses for sale") best = { page: p, n: 1, top: p.level === "category" };
      continue;
    }
    // What the request asks for outranks what it is for: "write articles for my website" is writing, not web design.
    const names = ALSO_KNOWN_AS[key] ?? [];
    const size = (phrase: string, drop: ReadonlySet<string>) => {
      const found = together(words, phrase, drop);
      if (!found || isContext(words, found, asked)) return 0;
      return new Set(serviceWords(phrase, drop)).size + (found.some((w) => asked.includes(w)) ? ASKED_FIRST : 0);
    };
    let n = Math.max(0, ...names.map((x) => size(x, GENERIC)));
    // The directory's own name, unless other names are recorded for a one-word name too broad to stand alone.
    const own = [...new Set(serviceWords(p.name, NAME_DROP))];
    if (!(own.length <= 1 && names.length && !names.some((x) => serviceWords(x).join(" ") === own.join(" ")))) n = Math.max(n, size(p.name, NAME_DROP));
    if (!n) continue;
    if (own.length === 1 && own[0] === "consult" && !consultingSubject(all, pages)) continue;
    const top = p.level === "category";
    if (!best || n > best.n || (n === best.n && top && !best.top)) best = { page: p, n, top };
  }
  if (best) return { offered: true, basis: "category", category: best.page, reason: `Legiit's verified category "${best.page.name}"` };

  // 2. A subject Legiit has a top category for, named with work on it. Asking for a finished tool is not work.
  const product = !!object && PRODUCT.test(object.raw) && !MADE.test(named);
  if (!acquiring && !product && WORK.test(normalise(named))) {
    const subject = pages.find((p) => SUBJECTS[p.name.toLowerCase()]?.some((x) => all.has(stem(x))));
    if (subject) return { offered: true, basis: "subject with work", category: subject, reason: `work on a subject Legiit has a verified category for ("${subject.name}")` };
  }

  // 3. Services listed on legiit.com now, by their own names.
  if (listed?.length && asked.length && !acquiring && !product) {
    const found = listedFor(words, asked, listed);
    if (found.length) return { offered: true, basis: "services listed", category: null, reason: `${found.length === 1 ? "a service" : `${found.length} services`} listed on legiit.com, such as "${found[0]!.slice(0, 100)}"` };
  }
  return { offered: false, basis: "no category", category: null, reason: `no verified Legiit category${listed?.length ? " or listed service" : ""} is this service ("${named.slice(0, 120)}")` };
}

/** Consulting on a subject the directory lists, or on business in general. */
function consultingSubject(asked: ReadonlySet<string>, pages: ReadonlyArray<ServicePage>): boolean {
  const rest = [...asked].filter((w) => w !== "consult");
  if (rest.every((w) => BUSINESS.has(w))) return true;
  const listed = new Set(pages.flatMap((p) => [...serviceWords(p.name, NAME_DROP), ...(SUBJECTS[p.name.toLowerCase()] ?? []).map(stem)]));
  listed.delete("consult");
  return rest.some((w) => listed.has(w) && !BUSINESS.has(w));
}
