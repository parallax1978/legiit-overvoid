/**
 * Who an existing page speaks to (OD-09, OD-10; item 5, 2026-12-22).
 *
 * The seller rule's wording checks read what Overvoid is about to say. An article Legiit published years ago says it
 * for Overvoid: refreshing "5 Easy Steps To Jump Start Your Freelancer Career", linking it, clipping it or translating
 * it promotes an invitation to become a seller even when the new wording names nothing of the kind. So existing
 * content is judged by its own title and text before anything about it is scored. Content whose subject is starting
 * out, finding work or earning as a freelancer or seller is retired, and no model, approval, retry or later wording
 * lifts that. Everything else still waits for the seller-rule classifier's reading of the exact text before anything is
 * made from it (src/engine/content-clearance.ts): code alone cannot recognise every indirect invitation.
 *
 * Hiring is the opposite of recruiting: "How to Hire a Freelancer", "Freelancers vs Agencies" and software sold to
 * freelancers speak to buyers, and a word about freelancers alone never blocks a page.
 */
import { findRecruitmentWording, normalizeText } from "./seller-rule";

export const CONTENT_AUDIENCE_VERSION = "content-audience/1";

const FREELANCER = String.raw`freelanc(?:ers?'?|er's|e|ing)`;
/** The reader hires, compares or buys: the freelancer is somebody else. */
const HIRING = new RegExp(
  String.raw`\b(?:hir(?:e|es|ed|ing)|for\s+hire|recruit\w*|outsourc\w*|brief(?:ing)?\s+an?\b|vetted|vetting|work(?:ing)?\s+with\s+(?:an?\s+|your\s+)?(?:[\w-]+\s+){0,3}freelanc|find(?:ing)?\s+(?:an?|the\s+(?:right|best|perfect))\s+(?:[\w-]+\s+){0,3}freelancer|choos(?:e|ing)\s+(?:an?|the|your)\s+(?:[\w-]+\s+){0,3}freelanc|manag(?:e|ing)\s+(?:an?\s+|your\s+|remote\s+)?(?:[\w-]+\s+){0,2}freelanc|leverag\w+|(?:teams?|networks?|rosters?|pool|bench)\s+of\s+(?:[\w-]+\s+){0,2}freelanc\w*|freelance\s+teams?|using\s+(?:an?\s+)?(?:[\w-]+\s+){0,2}freelanc|talent|marketplaces?|for\s+(?:clients?|businesses|companies|buyers)|(?:fiverr|upwork|legiit)\s+competitors?|what\s+businesses|red\s+flags)\b` +
    String.raw`|\b(?:agency|agencies|tools?|no-code|software|ai|employees?|contractors?|in-house)\s+(?:vs\.?|versus|or)\s+(?:an?\s+)?(?:[\w-]+\s+)?freelanc|\bfreelanc\w*\s+(?:[\w-]+\s+)?(?:vs\.?|versus|or)\s+(?:an?\s+)?(?:[\w-]+\s+)?(?:agency|agencies|employees?|in-house|tools?|software|ai)\b`,
);
/** Something freelancers buy: "Accounting Software for Freelancers". */
const BOUGHT_BY = new RegExp(String.raw`\b(?:services?|software|tools?|apps?|plugins?|templates?|crms?|platforms?|systems?)\s+(?:[\w-]+\s+){0,2}for\s+(?:[\w-]+\s*(?:,|&|and)\s*){0,3}(?:[\w-]+\s+)?${FREELANCER}\b`);

/** Subjects only a present or future freelancer or seller has: starting out, a career, finding work, earning by it. */
const CAREER: RegExp[] = [
  new RegExp(String.raw`\b(?:becom(?:e|ing)|being|to\s+be)\s+(?:an?\s+)?(?:(?!for\b|with\b|by\b)[\w-]+\s+){0,4}?${FREELANCER}\b`),
  new RegExp(String.raw`\b(?:start(?:ing|ed)?|begin(?:ning)?|kick-?\s?start(?:ing)?|jump-?\s?start(?:ing)?|launch(?:ing)?|grow(?:ing)?|build(?:ing)?|quit(?:ting)?|leav(?:e|ing)|break(?:ing)?\s+into|go(?:ing)?|transition(?:ing)?|switch(?:ing)?)\b(?:\W+(?!for\b|with\b|by\b)[\w'-]+){0,5}?\W+${FREELANCER}\b`),
  new RegExp(String.raw`\b${FREELANCER}\b(?:\W+[\w'-]+){0,6}?\W+(?:get(?:ting)?\s+started|for\s+beginners|with\s+(?:no|zero|little)\s+experience|business\s+ideas|careers?|lifestyle|side\s+hustles?|success\s+stor(?:y|ies))\b`),
  new RegExp(String.raw`\b(?:careers?|life|living|side\s+hustles?|succeed(?:ing)?|success(?:ful)?|thriv(?:e|ing))\s+(?:as|in|with|through)\s+(?:an?\s+)?(?:[\w-]+\s+){0,2}?${FREELANCER}\b`),
  new RegExp(String.raw`\b(?:is|why|benefits\s+of|pros\s+and\s+cons\s+of|disadvantages\s+of|advantages\s+of|types\s+of|course\s+(?:on|in|about)|vs\.?|versus|if|guide\s+to|introduction\s+to|world\s+of|truth\s+about|myths\s+about)\s+freelanc(?:e|ing)\b(?!\s+(?:agency|writers?|developers?|designers?|marketers?|seo|marketplaces?))`),
  new RegExp(String.raw`\b${FREELANCER}\s+(?:for\s+(?:millennials|beginners|college|students|moms?|mothers|dads?|seniors|teens|teachers|retirees)|courses?|jobs?|gigs?|work\b|vs\.?\s+(?:self|full))`),
  new RegExp(String.raw`\b(?:find(?:ing)?|get(?:ting)?|land(?:ing)?|win(?:ning)?)\b(?:\W+[\w'-]+){0,4}?\W+freelanc(?:e|ing)\s+(?:[\w-]+\s+)?(?:jobs?|work|gigs?|clients?|projects?)\b`),
  new RegExp(String.raw`\b(?:clients?|customers?|work|jobs?|gigs?)\s+(?:as|when\s+you're)\s+(?:an?\s+)?(?:[\w-]+\s+){0,2}?freelancer\b`),
  /\b(?:five|six|seven|5|6|7)[\s-]figure\s+(?:[\w-]+\s+)?(?:freelanc|seller)/,
  /(?<!\bbuy\s+(?:and|&|or)\s+|\b(?:best|top|hot)[\s-]+)\bsell(?:ing|s)?\b(?:\W+[\w'-]+){0,5}?\W+(?:on|through)\s+(?:legiit|fiverr|upwork)\b/,
  /\b(?:mak(?:e|ing)|earn(?:ing|ed)?)\s+(?:[\w$,.+-]+\s+){0,4}?(?:on|with|from|through|at)\s+legiit\b/,
  /\b(?:your|more|first|increase|boost|double)\s+(?:sales?|orders?|income|earnings|clients?|customers?|revenue)\b(?:\W+[\w'-]+){0,3}?\W+(?:on|with|from)\s+legiit\b/,
  /\b(?:your|my)\s+legiit\s+(?:income|sales|earnings|revenue|gigs?|services?|listings?|profile|store|seller)\b/,
  /\bcareers?\b(?:\W+[\w'-]+){0,3}?\W+(?:on|with|at)\s+legiit\b/,
  /\b(?:(?:top|new|successful|better|best[\s-]selling)\s+)?legiit\s+(?:seller|freelancer)s?\s+(?:tips?|guide|secrets?|success|strateg\w+|mistakes|handbook)\b/,
];
/** Affiliates send buyers; earning a commission that way is not selling on Legiit (OD-12). */
const AFFILIATE = /\b(?:affiliates?|referrals?|commissions?|partner\s+program(?:me)?)\b/;

/** Why the subject of a page, from its title alone, is freelancing or selling as the reader's own work; or null. */
export function recruitingTitle(title: string): string | null {
  const t = normalizeText(title).trim();
  if (!t) return null;
  const wording = findRecruitmentWording({ title })[0];
  if (wording) return `title: "${wording.match}"`;
  if (HIRING.test(t) || AFFILIATE.test(t)) return null;
  for (const re of CAREER) {
    const m = t.match(re);
    if (m && !BOUGHT_BY.test(t)) return `title about freelancing or selling as the reader's own work: "${m[0].trim()}"`;
  }
  return null;
}

/** Words without which no passage can carry recruitment wording in the languages the rule reads (a fast first pass). */
const PASSAGE_CUE = /legiit|freelanc|sell|seller|gig|vendor|vend|venta|verk|vente|provider|servic|dienst|dienst|client|kund|klant|cliente|earn|income|marketplace/i;

/** The paragraphs of an article, from its HTML or plain text. */
export function passagesOf(body: string): string[] {
  return body
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(?:br|\/(?:p|h[1-6]|li|div|blockquote|td|tr|ul|ol|section|article))\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .split(/\n+/)
    .map((x) => x.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

export interface RecruitingPassage {
  index: number;
  match: string;
  passage: string;
}

/** Passages of an article that carry recruitment wording, each judged on its own: a long text read as one string joins
 * words from unrelated paragraphs into invitations nobody wrote. */
export function recruitingPassages(body: string): RecruitingPassage[] {
  const out: RecruitingPassage[] = [];
  passagesOf(body).forEach((passage, index) => {
    if (!PASSAGE_CUE.test(passage)) return;
    const hit = findRecruitmentWording({ passage })[0];
    if (hit) out.push({ index, match: hit.match, passage });
  });
  return out;
}

/** A hit made of several weak cues ("cue: words; cue: words") counts as evidence only beside others. */
const isWeak = (match: string) => /^[a-z' ]+: .*; [a-z' ]+: /.test(match);
/** The opening of an article: what a reader meets before its first section. */
const OPENING = 3;

/**
 * Why existing content recruits, or null when code finds nothing decisive. The title decides alone. In the text, one
 * recruiting passage in the opening or two anywhere make it the article's subject; a single line further down is left
 * to the classifier's reading (a hiring guide that says "create your job listing" is not recruitment).
 */
export function recruitingContent(c: { title?: string | null; text?: string | null }): string | null {
  const t = c.title ? recruitingTitle(c.title) : null;
  if (t) return t;
  if (!c.text) return null;
  const hits = recruitingPassages(c.text).filter((h) => !isWeak(h.match));
  const decisive = hits.find((h) => h.index < OPENING) ?? (hits.length >= 2 ? hits[0] : undefined);
  return decisive ? `text (${hits.length} ${hits.length === 1 ? "passage" : "passages"}): "${decisive.match}" in "${decisive.passage.slice(0, 160)}"` : null;
}

/** The most of an article one classifier reading takes (characters). */
export const READING_CHARS = 40_000;

/**
 * The text the classifier reads: the title and the whole article, or, for a longer one, its opening, its end and every
 * passage between them that names freelancing, selling, services, clients or earning.
 */
export function contentForReading(c: { title?: string | null; text?: string | null }): string {
  const ps = passagesOf(c.text ?? "");
  const title = (c.title ?? "").trim();
  const whole = [title, ...ps].filter(Boolean).join("\n");
  if (whole.length <= READING_CHARS) return whole;
  const keep = new Set<number>();
  let size = title.length;
  const take = (i: number) => {
    if (i < 0 || i >= ps.length || keep.has(i) || size + ps[i]!.length + 1 > READING_CHARS) return;
    keep.add(i);
    size += ps[i]!.length + 1;
  };
  for (let i = 0; i < 20; i++) take(i);
  for (let i = 0; i < 20; i++) take(ps.length - 1 - i);
  ps.forEach((p, i) => PASSAGE_CUE.test(p) && take(i));
  return [title, ...[...keep].sort((a, b) => a - b).map((i) => ps[i]!)].filter(Boolean).join("\n");
}
