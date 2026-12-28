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

/**
 * SQL over a finding `a`: evidence that stands. A withdrawn finding does not, and neither does one read from a public
 * page under an earlier version of this rule until it has been read again (engine/evidence-rule.ts).
 */
export const standsSql = (a: string): string => `(not (${a}.meta ? 'withdrawn') and (${a}.meta->>'itemKind' is distinct from 'page' or coalesce(nullif(${a}.meta->>'evidenceRule', '')::numeric, 0) >= ${EVIDENCE_RULE}))`;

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
