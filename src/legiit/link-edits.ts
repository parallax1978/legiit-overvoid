/**
 * Ready-made links for a published article that links to no Legiit page (D-122): the sentence, the words to turn into a
 * link and the service page they should open. Worked out from the article's own text, with no model: a phrase that
 * names something people order is linked to the page that sells it. Nothing in the wording changes.
 *
 * A page is offered only while the directory holds it as a healthy page for buyers. Headings, existing links, code and
 * very short lines are left alone, and each page is linked once.
 */
export interface LinkEdit {
  sentence: string;
  words: string;
  url: string;
}

const BASE = "https://legiit.com/categories/";
/** Phrases that name what a service page sells, the most specific pages first. */
const PHRASES: ReadonlyArray<readonly [path: string, words: string]> = [
  ["seo/press-release-distribution", "press release distribution|press releases?"],
  ["seo/guest-posts", "guest post(?:ing|s)? services?|guest post(?:ing|s)?|guest blog(?:ging| posts?)"],
  ["seo/keyword-research", "keyword research"],
  ["seo/local-seo", "local seo|local citations?|google (?:my )?business profiles?|google my business"],
  ["seo/technical-seo", "technical seo|seo audits?"],
  ["seo/video-seo", "video seo|youtube seo"],
  ["seo/managed-seo-services", "managed seo|seo agenc(?:y|ies)|outsourc(?:e|ing) (?:your )?seo"],
  ["seo/backlinks", "(?:high[- ]quality |quality )?backlinks?|link[- ]building"],
  ["ecommerce/product-descriptions", "product descriptions?"],
  ["ecommerce/product-research", "product research"],
  ["ecommerce/shopify-woocommerce", "shopify(?: stores?)?|woocommerce"],
  ["graphics-design/logo-design", "logo design(?:ers?)?|(?:professional|custom|new) logos?"],
  ["graphics-design/banner-ads-design", "banner ads?|display ads?"],
  ["graphics-design/illustration", "illustrations?|illustrators?"],
  ["graphics-design", "graphic design(?:ers?)?"],
  ["internet-marketing/facebook-ads", "facebook ads?|facebook advertising|meta ads"],
  ["internet-marketing/ppc", "google ads|ppc(?: campaigns?| advertising)?|pay[- ]per[- ]click"],
  ["programming-technology/wordpress", "wordpress (?:developers?|development|themes?|plugins?|sites?|websites?)"],
  ["programming-technology/web-development", "web develop(?:ment|ers?)|website develop(?:ment|ers?)"],
  ["ai-marketplace/ai-agents-automation", "ai agents?|ai automation"],
  ["ai-marketplace/ai-application-development", "ai app(?:lication)?s?(?: development)?"],
  ["video/video-editing", "video edit(?:ing|ors?)"],
  ["video", "explainer videos?|video production|promotional videos?"],
  ["writing/resumes-cover-letters", "resumes?|cover letters?"],
  ["writing/copywriting", "copywrit(?:ing|ers?)|sales copy"],
  ["writing/blog-post-content-services", "blog (?:post )?writ(?:ing|ers?)|content writ(?:ing|ers?)|article writ(?:ing|ers?)"],
  ["virtual-assistant", "virtual assistants?"],
  ["seo", "seo services?|seo experts?|seo freelancers?|seo strateg(?:y|ies)|search engine optimi[sz]ation|on[- ]page seo|off[- ]page seo"],
];
const RULES = PHRASES.map(([path, words]) => ({ url: `${BASE}${path}`, re: new RegExp(`(?<![\\w-])(?:${words})(?![\\w-])`, "i") }));

/** More than this in one article reads as stuffing, not as help. */
const PER_ARTICLE = 3;
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", ndash: "–", mdash: "—", hellip: "…" };
const plain = (html: string): string =>
  html
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&#(x?)([0-9a-f]+);/gi, (_m, hex: string, n: string) => String.fromCodePoint(Math.min(0x10ffff, parseInt(n, hex ? 16 : 10) || 32)))
    .replace(/&([a-z]+);/gi, (m, n: string) => ENTITIES[n.toLowerCase()] ?? m)
    .replace(/\s+/g, " ")
    .trim();

/** Paragraphs and list items as their own text, an existing link's words blanked so they are never linked twice. */
function blocks(html: string): string[] {
  const body = html.replace(/<(script|style|pre|code|table|figure|blockquote)\b[\s\S]*?<\/\1>/gi, " ");
  return [...body.matchAll(/<(p|li)\b[^>]*>([\s\S]*?)<\/\1>/gi)].map((m) => plain(m[2]!.replace(/<a\b[\s\S]*?<\/a>/gi, " \u0000 ")));
}

/** Lines that speak to people who sell, or that warn against the thing named: no service is offered beside them. */
const NOT_HERE = /\b(?:become a (?:freelancer|seller)|sell your (?:services?|skills?)|start freelancing|find (?:freelance )?(?:work|clients)|spam(?:my)?|penal(?:ty|ties|i[sz]ed?)|black[- ]hat|scams?|avoid|never|don['’]t|stop)\b/i;

export function linkEdits(html: string, healthy: ReadonlySet<string>): LinkEdit[] {
  const found: Array<LinkEdit & { rank: number; at: number }> = [];
  const lines = blocks(html).flatMap((b) => b.split(/(?<=[.!?…:])\s+(?=[A-Z“"'‘0-9])/));
  RULES.forEach((r, rank) => {
    if (!healthy.has(r.url)) return;
    for (const [at, sentence] of lines.entries()) {
      if (sentence.includes("\u0000") || sentence.length < 40 || sentence.length > 400 || NOT_HERE.test(sentence)) continue;
      const m = r.re.exec(sentence);
      if (!m || found.some((f) => f.sentence === sentence)) continue;
      found.push({ sentence, words: m[0], url: r.url, rank, at });
      break;
    }
  });
  return found
    .sort((a, b) => a.rank - b.rank)
    .slice(0, PER_ARTICLE)
    .sort((a, b) => a.at - b.at)
    .map(({ sentence, words, url }) => ({ sentence, words, url }));
}
