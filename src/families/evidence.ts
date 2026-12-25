/**
 * Whose words a quote from a public page is, what that person wants, and when they said it (D-067). Code, applied to
 * every buyer need read from a web page before it is stored, and again to every need stored before these rules.
 *
 * - **Who is speaking.** The page reader (legiit/page-content.ts) gives each post of a discussion with its writer and
 *   date. A quote is traced to the post it sits in. A quote that sits in no post (the page's navigation, a list of
 *   related topics, a machine summary) is nobody's request and is not kept.
 * - **What they want.** A person who offers their own services is not asking for any. Their post gives no buyer
 *   need, and neither does a thread they opened to advertise, nor a board where people post to be hired or to present
 *   what they have made. A need the asker later says is met is closed.
 * - **When.** Three dates are kept apart and none stands in for another: when the words were written (the post's own
 *   date), the asker's own latest post in the discussion (they still want it), and the date the search engine gave
 *   the page (often only its latest reply). A need is current for CURRENT_DAYS after the asker last wrote; an older
 *   one is an older discussion, usable as a lasting topic and never presented as a current request.
 */
import type { DiscoveryItem } from "../providers/types";

/**
 * The version of these rules a finding was read under. A finding read under an earlier one is read again
 * (evidence-recheck.ts). 2: the page's own content, the speaker, three dates. 3: threads where people present what
 * they have made. 4: what is asked for is matched to what Legiit does as a whole (service-match.ts), each product is
 * held to its own evidence, and a question put to the person asking is not a need. 5: who is speaking. Each reading
 * of a discussion records what its writer is doing (asking to buy, describing a problem, asking a question,
 * advertising a job, selling their own services, signing up partners, and so on), and only the first three can be a
 * customer's demand (qualify.ts). A reading made before that is made again by the reader.
 */
export const EVIDENCE_RULE = 5;

const DAY = 24 * 3600_000;

/**
 * How long after the asker's own last word a need counts as current. A labelled starting assumption (D-067): the demand
 * searches ask for the last month (search-plan.ts), so a need is treated as current for that same month, counted from
 * the asker's date and not from the day Overvoid happened to read the page.
 */
export const CURRENT_DAYS = 30;

interface Span {
  author: string | null;
  at: string | null;
  start: number;
  end: number;
  accepted?: boolean;
}

export interface Speaker {
  name: string | null;
  /** The person who opened the discussion, or somebody who replied in it. */
  role: "opened the discussion" | "replied in it";
  /** When the quoted words were written. */
  saidAt: string | null;
  /** The same person's latest post in the discussion. */
  lastActiveAt: string | null;
}

export interface SourceDates {
  /** When the quoted words were written, from the page. */
  said: string | null;
  /** When the discussion or page was first published, from the page. */
  opened: string | null;
  /** The speaker's own latest post in the discussion: the latest sign from them that the need stands. */
  speakerLastActive: string | null;
  /** The latest post by anyone, and whether it is the speaker's. Other people's replies do not renew a need. */
  lastPost: string | null;
  lastPostBy: "the person quoted" | "somebody else" | null;
  /** The date the search engine gave the page. Not a publication date: it can be the page's latest reply or its last crawl. */
  searchEngine: string | null;
  /** When Overvoid read the page. */
  read: string;
  /** Where the page's own dates were read from; null when the page gives none. */
  from: string | null;
}

export type Freshness = "current" | "older" | "undated" | "closed";

export interface DemandReading {
  speaker: Speaker | null;
  dates: SourceDates;
  freshness: Freshness;
  /** The date the need is aged from: the speaker's latest post, else when the words were written. */
  relevantAt: string | null;
  /** Share of a year since then, 0 to 1; 1 when there is no date. */
  age: number;
  freshUntil: Date | null;
}

// ------------------------------------------------------------------------------------------------
// What a post is: a request, or its writer's own offer

const SENTENCE = /(?<=[.!?])\s+|\n+/;
const SECOND_PERSON = /\b(?:you|your|yours|you['’]re|u)\b/i;
/** Words that state a need. They count only where nothing before them in the sentence addresses the reader. */
const NEED =
  /\b(?:looking|searching|seeking)\s+(?:for|to (?:find|hire|outsource|work with))\b|\b(?:need|needs|want|wants|require|requires|would like|['’]d like)\s+(?:a|an|to (?:hire|find|outsource|get|have)|some(?:one|body)?|help|assistance|advice|recommendations?|account|accounts)\b|\b(?:can|could) (?:anyone|anybody|someone|somebody)\s+(?:please )?(?:recommend|suggest|help|advise|refer)\b|\bany (?:recommendations?|suggestions?|referrals?)\b|\bwho (?:do|would|did) you (?:use|recommend|hire)\b|\bhas anyone (?:hired|used|worked with)\b|\b(?:hiring|looking to hire|want(?:ed)? to hire)\b|\b(?:seeking|looking for|asking for|appreciate) (?:any |some )?(?:advice|help|recommendations?|suggestions?|feedback|guidance|input)\b|\bshould (?:i|we)\b|\b(?:how|what|where|who) (?:do|can|should|would|could) (?:i|we)\b(?!\s+(?:help|assist|support|serve)\b)|\b(?:do you or )?(?:does |do )?any(?:one|body)(?: in the community| here)? (?:have|know|recommend)\b/i;
/** Words with which a writer offers their own services. Each is first person by construction. */
const OFFER: readonly RegExp[] = [
  /\b(?:i am|i['’]m|we are|we['’]re|this is)(?!\s+(?:\w+\s+){0,2}(?:looking|searching|seeking|hiring|trying|hoping|in need|after|not|unsure|wondering|struggling|having|running|selling|launching|starting|building|planning)\b)\s+(?:an? )?[^.;!?\n]{0,70}?\b(?:developer|designer|agency|studio|freelancer|expert|specialist|consultant|marketer|copywriter|writer|editor|company|firm)\b/i,
  /\b(?:i|we)\s+(?:also )?(?:offer|provide|speciali[sz]e in|deliver)\b/i,
  /\b(?:i|we)\s+(?:can|could|will|would)\s+(?:definitely |gladly |happily |also )?(?:help|assist|design|build|develop|create|fix|optimi[sz]e|set ?up|handle|manage|write|take care of|do (?:this|that|it))\b[^.!?\n]{0,80}\b(?:you|your)\b/i,
  /\b(?:i|we)(?:['’]d| would)\s+(?:be (?:happy|glad|delighted|interested)|love|like)\s+to\s+(?:help|assist|work|collaborate|discuss|take)\b/i,
  /\bmy (?:portfolio|services?|rates?|studio|agency|gig|profile has|work samples?)\b/i,
  /\bour (?:agency|studio|team|company|services?)\b[^.!?\n]{0,50}\b(?:speciali[sz]es?|offers?|provides?|can help|helps?|works?)\b/i,
  /\b(?:starts?|starting|prices?|packages?|plans?)\s+(?:at|from)\s+(?:just |only )?[$€£]\s?\d/i,
  /\b(?:\d+\+?|many|several)\s+years?(?:\s+of)?\s+(?:experience|in\b)/i,
  /\b(?:available|open) (?:for|to) (?:hire|work|new (?:projects?|clients?)|freelance)\b/i,
  /\b(?:hire me|seeking work|book a (?:free )?(?:call|consultation) with (?:me|us))\b/i,
];

/** Whether a sentence states its writer's own need: nothing before the words that state it addresses the reader. */
function ownNeed(sentence: string): boolean {
  const need = NEED.exec(sentence);
  return !!need && !SECOND_PERSON.test(sentence.slice(0, need.index));
}

/** Whether a post is its writer offering their own services, not asking for somebody's. */
export function offersOwnServices(text: string): boolean {
  let needs = 0;
  let offers = 0;
  for (const s of text.split(SENTENCE)) {
    if (ownNeed(s)) needs++;
    if (OFFER.some((re) => re.test(s))) offers++;
  }
  return (offers >= 1 && needs === 0) || (offers >= 2 && offers > needs);
}

/** A board or thread where people post to be hired: everyone speaking there is offering their own work. */
const SELLERS_BOARD = /\bwho wants to be hired\b|\bseeking work\b|\bfor hire\b|\bfreelancers? available\b|\bavailable for (?:hire|work)\b|\bhire me\b|\bjob seekers?\b/i;

/**
 * A board or thread where people present what they have made ("What are you working on?", "Show HN"): the writer
 * is showing their own product, and why they built it is not a request for anybody's services.
 */
const SHOWCASE = /\bwhat are you (?:working on|building)\b|^\s*(?:show|launch) hn\b|\b(?:show(?: off)?|share|promote|post) your (?:own )?(?:side )?(?:projects?|startups?|products?|launch|work|apps?|saas)\b|\bself[- ]promo(?:tion)?\b/i;

/** A later post in which the asker says the need is met. */
const MET =
  /\b(?:found (?:some(?:one|body)|a (?:developer|designer|freelancer|writer|agency|solution)|what (?:i|we) needed)|(?:have|['’]ve) (?:now |already |since )?(?:hired|filled)|already hired|position (?:is |has been )?(?:filled|closed)|no longer (?:need|needed|looking|hiring|required)|(?:problem|issue|this|it)(?: is|['’]s| has been)? (?:now )?(?:solved|resolved|sorted)|all sorted|thanks,? (?:all )?(?:sorted|solved))\b/i;

const spansOf = (item: DiscoveryItem): Span[] => (Array.isArray(item.meta?.posts) ? (item.meta.posts as Span[]).filter((p) => typeof p?.start === "number" && typeof p?.end === "number") : []);
const iso = (x: unknown): string | null => (typeof x === "string" && Number.isFinite(Date.parse(x)) ? new Date(x).toISOString() : null);

/** Why a buyer-need reading of a page is not kept, in words; null when it stands. */
export function demandRejection(item: DiscoveryItem, quote: string): string | null {
  const posts = spansOf(item);
  // The page does not mark its posts: who wrote what cannot be told (the reading says so). The quote itself still
  // shows when it is somebody's own offer.
  if (!posts.length) return offersOwnServices(quote) ? "its writer is offering their own services, not asking for any" : null;
  const at = locate(item, posts, quote);
  if (at < 0) return "the quote is in none of the discussion's own posts (it is not a person's request on this page)";
  const board = (item.meta?.discussion as { board?: string | null } | undefined)?.board ?? null;
  if (board && SELLERS_BOARD.test(board)) return `it was posted in "${board.slice(0, 80)}", where people post to be hired`;
  const title = String((item.meta?.discussion as { title?: string | null } | undefined)?.title ?? "");
  const showcase = [board, title].find((t) => !!t && SHOWCASE.test(t));
  if (showcase) return `it was posted in "${showcase.slice(0, 80)}", where people present what they have made`;
  const text = (p: Span) => item.text.slice(p.start, p.end);
  if (offersOwnServices(`${at === 0 ? `${title}\n` : ""}${text(posts[at]!)}`)) return "its writer is offering their own services, not asking for any";
  // "What role are you hiring for?": somebody else asking the asker about their need, not a need of their own.
  if (at !== 0 && posts[0]!.author !== posts[at]!.author && quote.trim().endsWith("?") && SECOND_PERSON.test(quote) && !ownNeed(quote)) return "a reply putting a question to the person who opened the discussion, not a need of its writer's own";
  if (at !== 0 && posts[0]!.author !== posts[at]!.author && offersOwnServices(`${title}\n${text(posts[0]!)}`)) return "the thread is a seller's advertisement: a reply to it is addressed to that seller";
  return null;
}

/**
 * SQL over a finding `a`: evidence that stands. A withdrawn finding does not, and neither does one read from a public
 * page under an earlier version of this rule until it has been read again (engine/evidence-rule.ts).
 */
export const standsSql = (a: string): string => `(not (${a}.meta ? 'withdrawn') and (${a}.meta->>'itemKind' is distinct from 'page' or coalesce(nullif(${a}.meta->>'evidenceRule', '')::numeric, 0) >= ${EVIDENCE_RULE}))`;

/** SQL over a finding `a`: a need voiced now, as against an older discussion kept as a lasting topic. */
export const currentSql = (a: string): string => `(coalesce(${a}.meta->>'freshness', 'current') = 'current')`;

/** Every place a quote stands in a text, as written or with its spacing and line breaks differing. */
function places(text: string, quote: string): Array<{ at: number; length: number }> {
  const q = quote.trim();
  if (!q) return [];
  const out: Array<{ at: number; length: number }> = [];
  for (let i = text.indexOf(q); i >= 0; i = text.indexOf(q, i + 1)) out.push({ at: i, length: q.length });
  if (out.length) return out;
  const loose = new RegExp(q.split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+"), "g");
  for (const m of text.matchAll(loose)) out.push({ at: m.index, length: m[0].length });
  return out;
}

/** Where a quote first stands in a text (its spacing may differ), or -1. */
export function quoteAt(text: string, quote: string): number {
  return places(text, quote)[0]?.at ?? -1;
}

/** The post a quote sits in (the first that holds all of it; the title is the opener's), or -1. */
function locate(item: DiscoveryItem, posts: Span[], quote: string): number {
  for (const { at, length } of places(item.text, quote)) {
    const k = posts.findIndex((p) => at >= p.start && at + length <= p.end);
    if (k >= 0) return k;
  }
  const title = String((item.meta?.discussion as { title?: string | null } | undefined)?.title ?? "");
  return title && quote.trim() && title.includes(quote.trim()) ? 0 : -1;
}

/**
 * Who said a quote, the dates around it and how current the need is. Call only for a reading demandRejection lets
 * stand. `searchDate` is the search engine's date for the page, kept as that and nothing else.
 */
export function readDemand(item: DiscoveryItem, quote: string, searchDate: string | null | undefined, readAt: Date): DemandReading {
  const posts = spansOf(item);
  const page = (item.meta?.pageDates ?? {}) as { published?: string | null; modified?: string | null; from?: string | null };
  const at = posts.length ? locate(item, posts, quote) : -1;
  const post = at >= 0 ? posts[at]! : null;
  const same = post ? posts.filter((p) => p.author !== null && p.author === post.author) : [];
  const times = (list: Span[]) => list.map((p) => iso(p.at)).filter((x): x is string => !!x).sort();
  const lastOf = (list: Span[]) => times(list).pop() ?? null;
  const speaker: Speaker | null = post ? { name: post.author, role: at === 0 || (posts[0]!.author !== null && posts[0]!.author === post.author) ? "opened the discussion" : "replied in it", saidAt: iso(post.at), lastActiveAt: lastOf(same) ?? iso(post.at) } : null;
  const lastPost = posts.length ? lastOf(posts) : null;
  const latest = lastPost ? posts.find((p) => iso(p.at) === lastPost) : null;
  const dates: SourceDates = {
    said: speaker ? speaker.saidAt : iso(page.published),
    opened: posts.length ? (iso(posts[0]!.at) ?? iso(page.published)) : iso(page.published),
    speakerLastActive: speaker?.lastActiveAt ?? null,
    lastPost: lastPost ?? iso(page.modified),
    lastPostBy: latest && post ? (latest.author !== null && latest.author === post.author ? "the person quoted" : "somebody else") : null,
    searchEngine: iso(searchDate),
    read: readAt.toISOString(),
    from: speaker ? "the post's own date on the page" : (page.from ?? null),
  };
  // The asker's later post that says the need is met closes it; an answer the page marks as accepted does the same.
  const later = post ? same.filter((p) => p.start > post.start).map((p) => item.text.slice(p.start, p.end)) : [];
  const closed = later.some((t) => MET.test(t)) || (at === 0 && posts.some((p) => p.accepted));
  const relevantAt = dates.speakerLastActive ?? dates.said;
  const days = relevantAt ? Math.max(0, (readAt.getTime() - Date.parse(relevantAt)) / DAY) : null;
  const freshness: Freshness = closed ? "closed" : days === null ? "undated" : days <= CURRENT_DAYS ? "current" : "older";
  return {
    speaker, dates, freshness, relevantAt,
    age: days === null ? 1 : Math.min(1, days / 365),
    freshUntil: freshness === "current" && relevantAt ? new Date(Date.parse(relevantAt) + CURRENT_DAYS * DAY) : null,
  };
}

/** The month a date falls in, as a reader says it: "January 2026". */
export const monthOf = (isoDate: string) => new Date(isoDate).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

/** How a need that is not current is described, so nothing made from it reads as a live request. */
export function olderNote(freshness: Freshness, dates: Pick<SourceDates, "said" | "speakerLastActive">): string | null {
  if (freshness === "current") return null;
  const when = dates.speakerLastActive ?? dates.said;
  if (freshness === "closed") return `A lasting topic from a discussion that has an accepted answer or whose asker says the need is met${when ? ` (${monthOf(when)})` : ""}, not a current request`;
  if (freshness === "undated") return "A lasting topic from a page that gives no date, not a current request";
  return `A lasting topic from an older discussion (${monthOf(when!)}), not a current request`;
}
