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
 * Before either, a request to buy, rent, resell or be supplied with accounts, logins, licences, credits and the like
 * is turned away: that is trade in access, which no Legiit category sells, whatever product names it mentions.
 * Work on an account (managing a Google Ads account, setting one up) is work and is not turned away by this.
 *
 * With no directory, or no service named, nothing is known to be missing and the request is not turned away.
 * The match rests on the names of verified categories, which is what the directory holds; it cannot see the
 * individual services listed in a category.
 */

export interface ServicePage {
  name: string;
  url: string;
  level: string;
}

export interface ServiceMatch {
  offered: boolean;
  basis: "no directory" | "no service named" | "category" | "subject with work" | "trade in access" | "no category";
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
    .filter((w) => w && !drop.has(w) && !/^\d{4,}$/.test(w))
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
  "editing proofreading": ["proofreading", "copy editing", "book editing", "manuscript editing"],
  "resumes cover letters": ["resume", "cover letter"],
  "producers composers": ["music producer", "composer"],
  "session musicians singers": ["musician", "singer"],
  "cartoons characters": ["cartoon", "character design"],
  "mixing and mastering": ["mixing", "mastering"],
  "ai agents automation": ["ai agent", "ai automation", "ai workflow"],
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
  "general virtual assistant": ["virtual assistant"],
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
  "press release distribution": ["press release"],
  "product photo editing": ["product photo", "photo editing", "photo retouching"],
  "image editing": ["image editing", "photo editing", "retouching", "background removal"],
  "qa testing": ["qa", "software testing", "app testing", "site testing"],
  "surfer seo content": ["surfer seo"],
  "tiktok ads manager": ["tiktok ad"],
  "tiktok shop creator": ["tiktok shop"],
  "ugc videos": ["ugc"],
  "video captioning": ["video caption", "caption"],
  "video spokesperson services": ["spokesperson"],
  "voice overs": ["voiceover", "voice actor", "voice talent"],
  "web 30 development": ["web3", "blockchain development", "smart contract"],
  "web development": ["web development", "full stack", "frontend development", "backend development", "ecommerce site", "ecommerce store", "online store"],
  "web mobile design": ["ui design", "ux design", "app design", "ui ux"],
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
  /\b(?:develop\w*|design\w*|build\w*|built|creat\w*|writ\w*|edit\w*|produc(?:e|er|ers|tion|ing)|manag\w*|market(?:ing|er|ers)|optimi[sz]\w*|consult\w*|implement\w*|integrat\w*|automat\w*|set(?:ting)?[- ]?up|install\w*|configur\w*|migrat\w*|customi[sz]\w*|cod(?:e|ing|er|ers)|program(?:ming|mer|mers)|engineer\w*|training|audit\w*|strateg\w*|advice|advis\w*|maintenance|maintain\w*|fix\w*|troubleshoot\w*|animat\w*|record(?:ing)?|mix(?:ing)?|master(?:ing)?|transcri\w*|translat\w*|caption\w*|campaigns?|script\w*|administrat\w*)\b/i;

/**
 * "Consulting" is work on some subject. It is evidence only for a subject the directory also lists, or for business
 * in general (what the consulting category is for); "immigration consulting" is not something the directory shows.
 */
const BUSINESS = new Set(["business", "startup", "strategy", "strategic", "growth", "small", "digital", "company", "entrepreneur", "sales", "operations", "coaching", "management", "advice", "advisor", "planning"].map(stem));

// ------------------------------------------------------------------------------------------------
// Trade in access

const ACCESS = /\b(?:accounts?|logins?|credentials?|api keys?|licen[cs]es?(?: keys?)?|subscriptions?|seats?|credits?|prox(?:y|ies)|gift cards?|invite codes?|vouchers?)\b/i;
const TRADE = /\b(?:suppl(?:y|ier|iers|ies|ying)|re-?sell\w*|wholesale\w*|buy(?:ing|er|ers)?|purchas\w*|sell(?:ing|er|ers)?|for sale|in stock|rent(?:al|ing)?|leas(?:e|ing)|shar(?:e|ed|ing)|cheap\w*|aged|vendors?|dealers?|distribut\w*|account resources?|group[- ]buy\w*)\b/i;
const WORK_ON_IT = /\b(?:manag\w*|set(?:ting)?[- ]?up|audit\w*|integrat\w*|implement\w*|consult\w*|build\w*|develop\w*|automat\w*|optimi[sz]\w*|configur\w*|migrat\w*|recover\w*|secur\w*|clean\w*|reconcil\w*|bookkeep\w*|design\w*|run(?:ning)?|handl\w*|campaigns?|restructur\w*|fix\w*|troubleshoot\w*)\b/i;

/** Whether a request is to be supplied with access (accounts, logins, licences, credits), not to have work done. */
export function tradesInAccess(text: string): boolean {
  return text.split(/(?<=[.!?])\s+|\n+/).some((s) => ACCESS.test(s) && TRADE.test(s) && !WORK_ON_IT.test(s));
}

// ------------------------------------------------------------------------------------------------

const covers = (asked: ReadonlySet<string>, phrase: string, drop: ReadonlySet<string>) => {
  const w = [...new Set(serviceWords(phrase, drop))];
  return w.length && w.every((x) => asked.has(x)) ? w.length : 0;
};
const NAME_DROP = new Set([...GENERIC, ...CONTAINER]);

/**
 * What the verified directory shows for a requested service. `quote` is the request in its writer's own words, read
 * for trade in access when no service is named.
 */
export function matchService(pages: ReadonlyArray<ServicePage> | null | undefined, service: string | null | undefined, quote?: string | null): ServiceMatch {
  const named = String(service ?? "").trim();
  if (!pages?.length) return { offered: true, basis: "no directory", category: null, reason: "no verified directory to compare with" };
  if (tradesInAccess(named || String(quote ?? ""))) return { offered: false, basis: "trade in access", category: null, reason: "a request to be supplied with accounts, logins, licences or credits, which no Legiit category sells" };
  const asked = new Set(serviceWords(named));
  if (!asked.size) return { offered: true, basis: "no service named", category: null, reason: "the request names no service to compare" };

  // 1. A whole verified category, by its own name or another name for the same service.
  let best: { page: ServicePage; n: number; top: boolean } | null = null;
  for (const p of pages) {
    const key = p.name.toLowerCase();
    if (SUBJECTS[key]) continue;
    const names = ALSO_KNOWN_AS[key] ?? [];
    let n = Math.max(0, ...names.map((x) => covers(asked, x, GENERIC)));
    // The directory's own name, unless other names are recorded for a one-word name too broad to stand alone.
    const own = [...new Set(serviceWords(p.name, NAME_DROP))];
    if (!(own.length <= 1 && names.length && !names.some((x) => serviceWords(x).join(" ") === own.join(" ")))) n = Math.max(n, covers(asked, p.name, NAME_DROP));
    if (!n) continue;
    if (own.length === 1 && own[0] === "consult" && !consultingSubject(asked, pages)) continue;
    const top = p.level === "category";
    if (!best || n > best.n || (n === best.n && top && !best.top)) best = { page: p, n, top };
  }
  if (best) return { offered: true, basis: "category", category: best.page, reason: `Legiit's verified category "${best.page.name}"` };

  // 2. A subject Legiit has a top category for, named with work on it.
  if (WORK.test(normalise(named))) {
    const subject = pages.find((p) => SUBJECTS[p.name.toLowerCase()]?.some((s) => asked.has(stem(s))));
    if (subject) return { offered: true, basis: "subject with work", category: subject, reason: `work on a subject Legiit has a verified category for ("${subject.name}")` };
  }
  return { offered: false, basis: "no category", category: null, reason: `no verified Legiit category is this service ("${named.slice(0, 120)}")` };
}

/** Consulting on a subject the directory lists, or on business in general. */
function consultingSubject(asked: ReadonlySet<string>, pages: ReadonlyArray<ServicePage>): boolean {
  const rest = [...asked].filter((w) => w !== "consult");
  if (rest.every((w) => BUSINESS.has(w))) return true;
  const listed = new Set(pages.flatMap((p) => [...serviceWords(p.name, NAME_DROP), ...(SUBJECTS[p.name.toLowerCase()] ?? []).map(stem)]));
  listed.delete("consult");
  return rest.some((w) => listed.has(w) && !BUSINESS.has(w));
}
