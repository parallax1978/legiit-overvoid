/**
 * What a post on X is (D-118), told by code before anything is stored or a model is paid to read it: whether it is
 * said to Legiit, and whether its writer is asking for somebody's work. X's own "mentions" list holds every post with
 * the account's name in it, which includes people talking to each other in a thread Legiit was once tagged in.
 */

/** Legiit's own people on X, in lower case. What they write is never an outsider's reply and never a buyer's request. */
export const LEGIIT_ON_X: ReadonlySet<string> = new Set(["cmwalker", "legiitcom"]);

export const isLegiitOnX = (handle: unknown): boolean => LEGIIT_ON_X.has(String(handle ?? "").trim().replace(/^@/, "").toLowerCase());

/** The names a reply opens with. X puts them there itself; they say who is in the thread, not who is spoken to. */
const OPENING_NAMES = /^(?:\s*@\w{1,15}[\s,:]*)+/;
const LINKS = /https?:\/\/\S+/g;

/** A thank-you, or no words at all: nothing in it waits for an answer. */
function justThanks(text: string): boolean {
  const said = text.replace(OPENING_NAMES, "").replace(/@\w{1,15}/g, "").replace(LINKS, "").trim();
  const words = said.match(/[\p{L}\p{N}'’]+/gu) ?? [];
  return !words.length || (words.length <= 10 && !said.includes("?") && /\b(?:thanks|thank you|thx|cheers|appreciate(?:d)?|much love|well said|congrats|congratulations)\b/i.test(said));
}

/**
 * Whether a post in the account's mentions is said to the account and waits for an answer: a reply to one of its own
 * posts, or a question that names it. A post answering somebody else, one that only tags the account, a thank-you and
 * anything Legiit's own people write are not.
 */
export function saidToAccount(p: { text: string; author: string | null; authorId: string | null; inReplyToUserId: string | null }, account: { id: string; handle: string | null }): boolean {
  if (p.authorId === account.id || isLegiitOnX(p.author) || justThanks(p.text)) return false;
  if (p.inReplyToUserId === account.id) return true;
  const said = p.inReplyToUserId ? p.text.replace(OPENING_NAMES, "") : p.text;
  const named = account.handle ? new RegExp(`@${account.handle}\\b`, "i") : null;
  if (!named?.test(said)) return false;
  // The question has to be put to Legiit: in the sentence that names it, or in one that says "you".
  return said.replace(LINKS, "").split(/(?<=[.!?])\s+|\n+/).some((s) => s.includes("?") && (named.test(s) || /\b(?:you|your|you['’]re)\b/i.test(s)));
}

/** The trades people advertise and ask for, each with the words that show somebody practises it. */
const TRADES: ReadonlyArray<{ asked: RegExp; practised: RegExp }> = [
  { asked: /\beditors?\b/i, practised: /edit|vfx|motion/i },
  { asked: /\bdesigners?\b/i, practised: /design|gfx|graphic/i },
  { asked: /\b(?:developers?|programmers?|coders?)\b/i, practised: /develop|\bdev\b|coder|programmer|wordpress|shopify/i },
  { asked: /\b(?:copywriters?|writers?|ghostwriters?)\b/i, practised: /writer|copywrit|\bcopy\b/i },
  { asked: /\b(?:virtual assistants?|va)\b/i, practised: /virtual assistant|\bva\b/i },
  { asked: /\b(?:seo|marketers?)\b/i, practised: /\bseo\b|marketer|marketing/i },
];
/** A business with clients of its own does buy the work it sells, so its bio is no sign of an advertisement. */
const BUSINESS = /\b(?:agency|founder|co-?founder|ceo|owner|studio|company|we)\b/i;

/** "Need a video editor?": a question put to the reader, the way an advertisement opens. */
const HOOK = /(?:^|[.!?\n:]\s*|[^\p{L}\p{N}\s,'’]\s*)(?:(?:do|are) you (?:still )?|if you )?(?:need(?:ing)?|want|wanting|looking for|searching for|in need of|tired of)\b[^.!?\n]{0,70}\?/iu;
/** The writer's own door: where to reach them, what they made, what they charge. */
const DOOR = /\b(?:dms?|inbox|commissions?)\b[^.!?\n]{0,20}\bopen\b|\b(?:dm|message|contact|hire|text|whatsapp) (?:me|us)\b|\bdm (?:let|for|now|to)\b|\bmy (?:work|portfolio|website|site|services|page)\b|\blet['’]?s (?:create|build|talk|discuss|work)\b|\bi (?:can|will|['’]ll) (?:help|build|create|design|edit|write|make)\b|\bi['’]?m (?:free|available)\b|https?:\/\//i;
/** The writer's own need, in the first person: it stands even where the post also speaks to whoever may take it on. */
const OWN_NEED = /\b(?:i|we|i am|we are|i['’]?m|we['’]?re|my \w+|our \w+)\s+(?:\w+ ){0,3}(?:needs?|looking for|searching for|seeking|hiring|wants?|requires?)\b/i;
const TO_THE_READER = /\b(?:do|are|if) (?:you|u) (?:\w+ )?(?:need|want|looking|searching)\b/i;
/** The writer wants work to do: "need an SEO project", "looking for a virtual assistant job". */
const WANTS_WORK = /\b(?:need|needs|want|looking for|searching for|seeking)\s+(?:(?!for\b|on\b|to\b|with\b|my\b|our\b|who\b|that\b|this\b|the\b|and\b|in\b)[\w'’-]+\s+){0,5}(?:projects?|gigs?|jobs?)\b(?!\s+(?:managers?|management|posts?|posting|ads?|descriptions?|boards?|coordinators?|listings?|scope|plan))/i;
/** The same words posted from several accounts: strangers are asked to leave their email address in the replies. */
const COLLECTS_EMAILS = /\b(?:leave|drop|comment|post|put|share|write)\b[^.!?\n]{0,30}\be-?mails?(?: address(?:es)?)?\b[^.!?\n]{0,30}\b(?:comments?|replies|below|and i will)\b/i;

export interface HeardPost {
  text: string;
  author: string | null;
  /** The writer's own name and description of themselves, where the reading brought them. */
  about?: string | null;
  inReplyTo?: string | null;
}

/** Why a post is not somebody asking for work to be done, in words; null when it may be. */
export function notAsking(p: HeardPost): string | null {
  if (isLegiitOnX(p.author)) return "written by Legiit's own people";
  if (/^\s*RT @\w/.test(p.text)) return "a repost of somebody else's words";
  if (p.inReplyTo || /^\s*@\w{1,15}\b/.test(p.text)) return "said to somebody else in a conversation";
  if (COLLECTS_EMAILS.test(p.text)) return "asks strangers to post their email addresses";
  if (WANTS_WORK.test(p.text)) return "its writer is looking for work, not for somebody to do it";
  if (!OWN_NEED.test(p.text) && (TO_THE_READER.test(p.text) || (HOOK.test(p.text) && DOOR.test(p.text)))) return "an advertisement: it asks the reader whether they need the service";
  const who = `${p.author ?? ""} ${p.about ?? ""}`.replace(/_/g, " ");
  if (/\bdms?\b[^.!?\n]{0,20}\bopen\b/i.test(p.text) && !BUSINESS.test(p.about ?? "") && TRADES.some((t) => t.asked.test(p.text) && t.practised.test(who))) return "an advertisement: its writer does this work themselves";
  return null;
}

/** Whoever wrote the post at an address: one person's posts on X count as that one person; any other page counts as itself. */
export function writerOf(url: string): string {
  const m = /^https?:\/\/(?:www\.)?(?:x|twitter)\.com\/(\w{1,15})\/status\//i.exec(url);
  return m && m[1]!.toLowerCase() !== "i" ? `x:${m[1]!.toLowerCase()}` : url;
}
