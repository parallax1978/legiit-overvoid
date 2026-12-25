/**
 * Review holds and approvals (OD-14 to OD-19, OD-27).
 *
 * Every applicable requirement is collected on the actual action and each must be satisfied.
 * Requirements: review A (replies and requested items), review B (changes to published assets),
 * rule C (anything proposing Chris as a guest or speaker), purchase (any financial commitment),
 * and the brief's exceptions. A decision satisfies a requirement only when the decider holds the
 * authority for it and the decision names that exact scope.
 */
import { createHash } from "node:crypto";
import type { ActionKind, ExceptionKind, RequirementKind, ReviewControl, Role, SpendEffect } from "../types";
import { normalizeText } from "./seller-rule";
import { canonicalJson } from "../canonical";
import { complianceFooter, type Requirement, type SenderIdentity } from "./contact-eligibility";

export interface Recipient {
  id: string; // stable contact or handle id
  address: string; // email, handle or profile url
}

export interface LiveTarget {
  assetId: string;
  url: string;
  /** Hash of the live target's current state as last read; a changed live target voids an approval. */
  stateHash: string;
}

export interface ActionForPolicy {
  id: string;
  kind: ActionKind;
  channel: string;
  operation: string;
  spendEffect: SpendEffect | undefined; // undefined = untagged operation: most restricted
  accountId: string;
  contentVersionId: string;
  contentHash: string;
  text: string; // full outgoing text used for detection (subject + body + captions)
  recipients: Recipient[];
  attachments: Array<{ id: string; hash: string }>;
  liveTarget?: LiveTarget;
  /** Set when the outgoing item answers a person or delivers something a person asked for. */
  conversationId?: string;
  /** Handles mentioned in the item. A mention of a handle with an open conversation makes it a reply. */
  mentions?: string[];
  /** Asset ids this item was derived from. Derivation from a held draft makes it a reply (no side door). */
  derivedFrom?: string[];
  /** Structured flag: the item proposes Chris as a podcast guest, speaker or guest. */
  proposesChris?: boolean;
  /** The pitch block, when the item proposes Chris; its hash is the rule C scope. */
  pitch?: string;
  /** The message body the provider is sent, when the action sends one (rule C reads the proposal in it). */
  body?: string;
  /** The subject line the provider is sent with that body, when the operation sends one (rule C reads it too). */
  subject?: string;
  /** The sender display name the provider is sent, when the request sets one (rule C reads it too). */
  fromName?: string;
  /**
   * The recorded sender identity (setting outreach.sender), read from first-party records by whoever evaluates the
   * action, never from the draft: rule C lets the lines Overvoid writes from it stand in a message (verifiedSenderLines).
   */
  sender?: SenderIdentity | null;
  /** Structured financial commitment, e.g. accepting a fee, a sponsorship, a commission. */
  financial?: { commits: boolean; amountMinor?: number; currency?: string; description?: string };
  exceptions?: ExceptionKind[];
}

export interface PolicyContext {
  /** Handles with an open conversation on this channel (a post mentioning them is a reply). */
  openConversationHandles: ReadonlySet<string>;
  /** Asset ids of drafts currently held for review A. */
  heldReplyDraftIds: ReadonlySet<string>;
}

const CHRIS = /\bchris(?:\s+m\.?)?\s+walker\b|\bchris\b/;
const GUEST_CONTEXT = /\b(?:podcast|episode|show|guest|interview|speak(?:er|ing)?|keynote|panel(?:ist)?|summit|conference|webinar|fireside|livestream|live\s+stream|on\s+air|on\s+your\s+(?:show|podcast|channel|stage))\b/;
const PROPOSAL_VERBS = /\b(?:would\s+(?:love|be\s+happy|be\s+glad)\s+to\s+(?:join|come\s+on|appear|speak|talk)|(?:pitch|propose|suggest|recommend|introduce|offer)\w*\s+(?:chris|him|our\s+founder|our\s+ceo)|(?:have|feature|book|invite)\s+(?:chris|him|our\s+founder|our\s+ceo)|chris\s+(?:could|can|would|will)\s+(?:join|come\s+on|appear|speak|talk|share|cover|walk)|available\s+(?:to|for)\s+(?:join|speak|record|an?\s+interview))\b/;

/** Code check for rule C: structured flag or wording that proposes Chris for a podcast, speaking engagement or guest appearance. */
export function detectProposesChris(a: Pick<ActionForPolicy, "proposesChris" | "text">): boolean {
  if (a.proposesChris) return true;
  const t = normalizeText(a.text);
  return CHRIS.test(t) && GUEST_CONTEXT.test(t) && PROPOSAL_VERBS.test(t);
}

const DAY_OR_DATE = /(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|next\s+week|the\s+\d{1,2}(?:st|nd|rd|th)?|\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*\s+\d{1,2}|\d{1,2}(?::\d{2})?\s*(?:am|pm)|\d{4}-\d{2}-\d{2})/;
const COMMITS_ATTENDANCE = [
  // accepting, confirming, booking or scheduling him or his appearance
  /\b(?:confirm|accept|book|lock\s+in|schedul|reserv|pencil\s+in)\w*\s+(?:chris|him|his\s+(?:attendance|appearance|slot|spot|place|session|booking|participation))\b/,
  // stating that he is booked or has agreed
  /\bchris\s+(?:is|'s|has\s+been)\s+(?:confirmed|booked|scheduled|locked\s+in|committed|signed\s+up|all\s+set)\b/,
  /\bchris\s+has\s+(?:confirmed|accepted|agreed)\b/,
  // promising he will be there
  /\bchris\s+(?:will|'ll|can\s+definitely|is\s+able\s+to)\s+(?:attend|be\s+there|make\s+it|see\s+you)\b/,
  // accepting the invitation on his behalf, or counting him in
  /\b(?:we(?:'re|\s+are)?|chris(?:'s|\s+is)?)\s+(?:(?:happy|glad|pleased|delighted)\s+to\s+|would\s+(?:love|like)\s+to\s+)?(?:accept|confirm)s?\s+(?:your|the|this)\s+invitation\b/,
  /\bcount\s+(?:chris|him)\s+in\b/,
];
const WILL_APPEAR_ON = /\bchris\s+(?:will|'ll)\s+(?:join|appear|speak|record|present|be\s+on|be\s+at)\b[^.!?]{0,80}?\b(?:on|at|for)\s+/;

/**
 * Rule C's limit (OD-17): nothing ever commits Chris to attend. A message that accepts, confirms, books or schedules
 * his appearance, or promises he will be there at a time, is refused whoever approved it: appearing is his decision,
 * made outside Overvoid. Proposing him (rule C, with his approval) stays possible.
 */
export function detectCommitsChris(text: string): boolean {
  const t = normalizeText(text);
  if (COMMITS_ATTENDANCE.some((re) => re.test(t))) return true;
  const m = WILL_APPEAR_ON.exec(t);
  return !!m && DAY_OR_DATE.test(t.slice(m.index + m[0].length, m.index + m[0].length + 40));
}

const FEE_ACCEPT = /\b(?:we(?:'ll| will| can| are happy to| would be happy to)\s+(?:pay|cover|send)|(?:accept|agree\s+to|ok\s+with|fine\s+with|happy\s+with)\s+(?:the|your|a|that)\s+(?:fee|rate|price|cost|charge|sponsorship)|(?:invoice|bill)\s+us\b|payment\s+(?:will|can)\s+be\s+(?:sent|made)|(?:let'?s|we'?ll)\s+(?:proceed|go\s+ahead)\s+(?:with|at)\s+(?:the\s+)?(?:\$|usd|eur|gbp|£|€)\s?\d)/;

/** Code check for a financial commitment in words. The classifier may add one; nothing removes one. */
export function detectFinancialCommitment(a: Pick<ActionForPolicy, "financial" | "text" | "spendEffect">): boolean {
  if (a.financial?.commits) return true;
  if (a.spendEffect === "may_commit_or_increase" || a.spendEffect === undefined) return true;
  return FEE_ACCEPT.test(normalizeText(a.text));
}

export type ConversationalClass = "not_conversational" | "reply" | "side_door";

/**
 * An outbound item is a reply when it answers a person, mentions a handle with an open conversation,
 * or is derived from a held draft. A held reply can never leave as a post or on another channel.
 */
export function classifyConversational(a: ActionForPolicy, ctx: PolicyContext): ConversationalClass {
  if (a.kind === "reply" || a.kind === "requested_item" || a.conversationId) return "reply";
  const derivedFromHeld = (a.derivedFrom ?? []).some((id) => ctx.heldReplyDraftIds.has(id));
  if (derivedFromHeld) return "side_door";
  // Handles compare without case or a leading "@", however a provider reported the person.
  const handle = (h: string) => h.trim().toLowerCase().replace(/^@/, "");
  const open = new Set([...ctx.openConversationHandles].map(handle));
  if ((a.mentions ?? []).some((h) => open.has(handle(h)))) return "reply";
  return "not_conversational";
}

export function modifiesPublished(a: ActionForPolicy): boolean {
  return a.kind === "modify_published" || a.liveTarget !== undefined;
}

export type Refusal =
  | { code: "provider_billing"; detail: string }
  | { code: "held_reply_side_door"; detail: string }
  | { code: "commits_chris"; detail: string };

export interface RequirementSet {
  refusals: Refusal[];
  requirements: RequirementKind[];
}

export interface ControlState {
  review_a: boolean;
  review_b: boolean;
  /** Approve before publishing: every original piece waits for a person. Off unless the owner turns it on (D-073). */
  review_o?: boolean;
}

/** Kinds that put something Overvoid wrote in front of people on its own initiative. */
const ORIGINAL_KINDS: ReadonlySet<string> = new Set(["original", "newsletter", "return_campaign", "cold_outreach", "follow_up"]);
/**
 * Original work: anything Overvoid wrote that would be published or sent on its own initiative and is neither a reply
 * (review A) nor a change to something already published (review B). With the owner's "approve before publishing"
 * option on, each such piece waits for a person (D-073).
 */
export function publishesOriginal(a: ActionForPolicy, conv: ConversationalClass): boolean {
  return ORIGINAL_KINDS.has(a.kind) && conv === "not_conversational" && !modifiesPublished(a);
}

/**
 * Collect every requirement that applies to the actual action, now.
 * `persisted` holds review requirements attached when the item was created under a control that was on:
 * turning a control off releases none of them (OD-16). The current control state is read too, so turning
 * a control back on holds every affected unsent action at once.
 */
export function collectRequirements(
  a: ActionForPolicy,
  ctx: PolicyContext,
  controls: ControlState,
  persisted: ReadonlyArray<RequirementKind> = [],
  extra: { classifierProposesChris?: boolean; classifierCommitsMoney?: boolean } = {},
): RequirementSet {
  const refusals: Refusal[] = [];
  const req = new Set<RequirementKind>(persisted);
  if (a.spendEffect === "provider_plan_or_billing") {
    refusals.push({ code: "provider_billing", detail: `${a.operation} would change a provider plan, billing or credits: outside Overvoid (OD-26)` });
  }
  const conv = classifyConversational(a, ctx);
  if (conv === "side_door") refusals.push({ code: "held_reply_side_door", detail: "derived from a held reply draft; a held reply is never reissued as a post or moved to another channel (OD-14)" });
  if (conv === "reply" && controls.review_a) req.add("review_a");
  if (modifiesPublished(a) && controls.review_b) req.add("review_b");
  if (controls.review_o && publishesOriginal(a, conv)) req.add("review_o");
  if (detectProposesChris(a) || extra.classifierProposesChris) req.add("rule_c");
  if (a.kind !== "read" && a.kind !== "internal" && detectCommitsChris(`${a.text} ${a.pitch ?? ""}`)) refusals.push({ code: "commits_chris", detail: "would commit Chris to attend; nothing commits him, and appearing is his decision made outside Overvoid (OD-17)" });
  if (a.kind === "paid_launch" || a.kind === "purchase" || detectFinancialCommitment(a) || extra.classifierCommitsMoney) {
    if (a.kind !== "paid_reduce" && a.kind !== "paid_pause" && a.kind !== "read" && a.kind !== "internal") req.add("purchase");
  }
  for (const e of a.exceptions ?? []) req.add(`exception:${e}`);
  return { refusals, requirements: [...req].sort() };
}

/** Which controls a requirement belongs to, if any. Rule C, purchases and exceptions have no switch. */
export function controlFor(r: RequirementKind): ReviewControl | null {
  return r === "review_a" || r === "review_b" || r === "review_o" ? r : null;
}

// ---------------------------------------------------------------------------------------------
// Scope: what an approval is bound to.
// ---------------------------------------------------------------------------------------------

export interface ApprovalScope {
  kind: RequirementKind;
  actionId: string;
  operation: string;
  accountId: string;
  contentHash: string;
  recipients: string[]; // sorted "id|address" pairs: a changed address voids an approval as a changed id does
  attachments: string[]; // sorted attachment hashes
  liveTarget: { assetId: string; stateHash: string } | null;
  /**
   * Rule C: the exact proposal with its subject (ruleCProposal): the approved pitch for a message that holds nothing
   * else but a known neutral reminder, quotation formatting and the verified sender's lines, otherwise the whole
   * outgoing body (with the pitch, when the pitch is no longer in it unchanged). A list approval covers any subset of
   * `recipients` with this proposal.
   */
  pitchHash?: string;
  /** Purchase: the exact amount and currency committed. */
  amount?: { amountMinor: number; currency: string } | null;
}

/** One recipient as an approval covers it: the stable id and the exact address the message goes to. */
export function recipientKey(r: Recipient): string {
  return `${r.id}|${String(r.address ?? "").trim().toLowerCase()}`;
}

export function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

// ---------------------------------------------------------------------------------------------
// Rule C: what Chris's approval binds to.
// ---------------------------------------------------------------------------------------------

/** How a follow-up quotes the approved pitch (produce.ts writes it in code, verbatim, one "> " line per line). */
export function quotedPitchLines(pitch: string): string[] {
  return pitch.split("\n").map((l) => `> ${l}`);
}

/**
 * The known neutral reminders Overvoid writes above a quoted pitch proposing Chris (OD-13, OD-17). They are fixed text,
 * written in code, never by a model: they remind and propose nothing, so a follow-up made of one of them, the unchanged
 * approved pitch and the sender's verified lines stays covered by his approval and goes on its own. A reminder that names
 * the approved format ("about the interview") counts only where the approved pitch itself names that word.
 * Only the reminders without such a word are generated (neutralReminder); the others are read as neutral where they apply.
 */
export const NEUTRAL_REMINDERS: ReadonlyArray<{ text: string; namesApproved?: string }> = [
  { text: "Just checking whether my note below reached you." },
  { text: "Just following up on my note below." },
  { text: "Bumping my note below in case it got buried. Thanks!" },
  { text: "Just following up on my note below about the interview.", namesApproved: "interview" },
];

/** The reminder a follow-up to a pitch proposing Chris carries: known text, by follow-up step (1 is the first). */
export function neutralReminder(step: number): string {
  const generated = NEUTRAL_REMINDERS.filter((r) => !r.namesApproved);
  const n = Math.max(1, Math.floor(Number.isFinite(step) ? step : 1));
  return generated[(n - 1) % generated.length]!.text;
}

/** The known neutral reminders that apply under this approved pitch, as normalized text. */
function remindersFor(pitch: string): Set<string> {
  const p = normalizeText(pitch);
  return new Set(NEUTRAL_REMINDERS.filter((r) => !r.namesApproved || new RegExp(`\\b${r.namesApproved}\\b`).test(p)).map((r) => normalizeText(r.text).trim()));
}

/**
 * Verified sender information (OD-17, OD-18): the lines Overvoid writes in code from the recorded sender identity
 * (contact-eligibility complianceFooter: who sends it, the postal address, the opt-out notice). The identity is read
 * from first-party records by whoever evaluates the action, never from the draft.
 */
export function verifiedSenderLines(s: SenderIdentity | null | undefined): string[] {
  if (!s?.name) return [];
  const out = new Set<string>();
  const sets: Requirement[][] = [["advertisement_identification", "opt_out_notice"], ["sender_identity", "opt_out_notice"], ["sender_postal_address"]];
  for (const reqs of sets) {
    const f = complianceFooter(reqs, s);
    if ("lines" in f) for (const l of f.lines) out.add(l.trim());
  }
  return [...out].filter(Boolean);
}

/**
 * Reply and forward prefixes mail clients put before a subject in a thread, in the languages they commonly use
 * ("Re:", "RE:", "Fwd:", "FW:", "AW:", "WG:", "SV:", "VS:", "Antw:", "Doorst:", "RIF:", "R:", "Réf:", "TR:", "Odp:",
 * "RES:", "ENC:", "RV:", "YNT:"), with an optional count ("Re[2]:", "Re(2):").
 */
const REPLY_PREFIX = /^\s*(?:(?:re|fwd?|aw|wg|sv|vs|antw|doorst|rif|r|ref|réf|tr|odp|res|enc|rv|ynt)\s*(?:\[\d+\]|\(\d+\))?\s*[:：]\s*)+/i;

/** A subject without the reply and forward prefixes a mail client adds to it in a thread. */
export function threadSubject(s: string | undefined | null): string {
  return String(s ?? "").replace(REPLY_PREFIX, "").replace(/\s+/g, " ").trim();
}

// A quotation attribution a mail client writes above a quote ("On Tue, 15 Dec 2026 at 10:02, Legiit <hi@x> wrote:"):
// the date part may hold only date and time words, and the author must be the verified sender.
const DATE_WORD = /^(?:\d{1,4}(?:[:/.-]\d{1,4}){0,3}(?:st|nd|rd|th)?|mon|tue|wed|thu|fri|sat|sun|monday|tuesday|wednesday|thursday|friday|saturday|sunday|jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec|january|february|march|april|june|july|august|september|october|november|december|at|am|pm|a\.m\.|p\.m\.|utc|gmt|[+-]\d{2}:?\d{2})$/i;

function isAttribution(line: string, sender: SenderIdentity | null | undefined): boolean {
  const m = /^On (.+) wrote:$/.exec(line.trim().replace(/\s+/g, " "));
  if (!m || !sender?.name) return false;
  const said = m[1]!.toLowerCase();
  const name = sender.name.trim().toLowerCase().replace(/\s+/g, " ");
  const addr = (sender.replyAddress ?? "").trim().toLowerCase();
  const authors = [name, `"${name}"`, ...(addr ? [addr, `<${addr}>`, `${name} <${addr}>`, `"${name}" <${addr}>`] : [])];
  return authors.some((who) => {
    if (!said.endsWith(` ${who}`)) return false;
    const date = said.slice(0, said.length - who.length - 1).replace(/,\s*$/, "");
    const words = date.split(/[\s,]+/).filter(Boolean);
    return words.length > 0 && words.every((w) => DATE_WORD.test(w));
  });
}

/** What a message that proposes Chris says, read against the pitch he approved (ruleCReading). */
export interface RuleCReading {
  /** The recorded pitch is in the body unchanged: quoted line by line ("> ") or verbatim. */
  pitchUnchanged: boolean;
  /** The subject line without its reply prefixes. */
  subject: string;
  /** The known neutral reminder the message carries, if any. */
  reminder: string | null;
  /**
   * Everything else the message says, line by line: each line is new to his approval and needs his fresh one. Empty
   * when the message holds only the approved pitch, one known neutral reminder, quotation formatting, lines repeated
   * whole from the approved pitch and the verified sender's lines.
   */
  added: string[];
}

/** The body's lines with the approved pitch removed, quoted (single level, "> " or ">") or verbatim. */
function withoutPitch(lines: string[], pitch: string): string[] | null {
  const want = pitch.replace(/^(?:[ \t]*\r?\n)+|(?:\r?\n[ \t]*)+$/g, "").split(/\r?\n/).map((l) => l.trimEnd());
  if (!want.join("").trim()) return null;
  const dequote = (l: string) => (l.startsWith(">") ? l.replace(/^>[ \t]?/, "").trimEnd() : null);
  for (const quoted of [true, false]) {
    for (let i = 0; i + want.length <= lines.length; i++) {
      const hit = want.every((w, j) => (quoted ? dequote(lines[i + j]!) === w : lines[i + j]!.trimEnd() === w));
      if (hit) return [...lines.slice(0, i), ...lines.slice(i + want.length)];
    }
  }
  // A one-line pitch stated inside a longer line (a reply that carries it): the rest of that line stays to be read.
  if (want.length === 1) {
    const at = lines.findIndex((l) => l.includes(want[0]!));
    if (at >= 0) return [...lines.slice(0, at), ...lines[at]!.split(want[0]!), ...lines.slice(at + 1)];
  }
  return null;
}

/**
 * Read a message that proposes Chris against the pitch he approved (OD-17, OD-18), by its structure rather than by
 * wording. A message may hold only: the approved pitch unchanged (quoted as a follow-up quotes it, with an optional
 * attribution line by the verified sender, or verbatim), lines repeated whole from that pitch, at most one known
 * neutral reminder (NEUTRAL_REMINDERS), quotation formatting, and the verified sender's lines (verifiedSenderLines).
 * Anything else, wherever it stands and however it is worded, is new and is listed in `added`. The subject is read
 * without its reply prefixes; a display name the provider is sent counts as new unless it is the verified sender's.
 */
export function ruleCReading(a: Pick<ActionForPolicy, "pitch" | "text" | "body" | "subject" | "sender" | "fromName">): RuleCReading {
  const text = a.body ?? a.text;
  const subject = threadSubject(a.subject);
  const pitch = a.pitch ?? "";
  const lines = text.split(/\r?\n/);
  const rest = pitch.trim() ? withoutPitch(lines, pitch) : null;
  const pitchUnchanged = rest !== null;
  const pitchLines = new Set(pitch.split(/\r?\n/).map((l) => l.trim()).filter(Boolean));
  const senderLines = new Set(verifiedSenderLines(a.sender));
  const reminders = pitchUnchanged ? remindersFor(pitch) : new Set<string>();
  let reminder: string | null = null;
  const added: string[] = [];
  for (const raw of rest ?? lines) {
    const l = raw.trim();
    if (!l || /^(?:>\s*)+$/.test(l)) continue; // blank lines and quotation formatting
    if (pitchUnchanged && (pitchLines.has(l) || senderLines.has(l) || isAttribution(l, a.sender))) continue;
    if (!reminder && reminders.has(normalizeText(l).trim())) {
      reminder = l;
      continue;
    }
    added.push(l);
  }
  const from = String(a.fromName ?? "").trim();
  if (from && from.toLowerCase() !== String(a.sender?.name ?? "").trim().toLowerCase()) added.push(`From: ${from}`);
  return { pitchUnchanged, subject, reminder, added };
}

/**
 * What rule C binds Chris's approval to (the approval's pitchHash), read from the message the provider is sent:
 * - the approved pitch, when the message holds nothing beyond it but the parts ruleCReading lets stand (a known
 *   neutral reminder, quotation formatting, the verified sender's lines): his approval of that pitch and its named
 *   recipients covers it, on the same account with the same attachments and subject;
 * - otherwise the whole body (and, when the recorded pitch is not in it unchanged, the pitch with it): his fresh approval.
 * The subject line is always part of it, read without its reply prefixes: a changed subject needs his fresh approval.
 * It is recomputed on the action as it stands, so it is checked at dispatch and at every retry. No list of words
 * decides it: wording detectors only ever add rule C (detectProposesChris), they never release an approval.
 */
export function ruleCProposal(a: Pick<ActionForPolicy, "pitch" | "text" | "body" | "subject" | "sender" | "fromName">): string {
  const text = a.body ?? a.text;
  const r = ruleCReading(a);
  const bound = !a.pitch?.trim() ? text : !r.pitchUnchanged ? `${a.pitch}\n\n${text}` : r.added.length ? [text, ...r.added.filter((l) => l.startsWith("From: "))].join("\n") : a.pitch;
  return r.subject ? `Subject: ${r.subject}\n\n${bound}` : bound;
}

/** One difference between a message proposing Chris and the message he approved, as the decision shows it. */
export interface RuleCChange {
  part: "body" | "subject" | "pitch" | "recipients" | "account" | "attachments" | "sender name";
  before: string | null;
  after: string;
}

/**
 * What a message proposing Chris changes against the message he approved (the first pitch of its sequence), so the
 * decision shows him the actual proposed changes: new text anywhere in the body, a changed subject, a changed quoted
 * pitch, added recipients, another account or other attachments. With no approved message to compare, every new line.
 */
export function ruleCChanges(approved: ActionForPolicy | null, now: ActionForPolicy): RuleCChange[] {
  const r = ruleCReading(now);
  const out: RuleCChange[] = [];
  const pitch = approved?.pitch ?? now.pitch ?? null;
  if (pitch && now.pitch !== undefined && now.pitch !== pitch) out.push({ part: "pitch", before: pitch, after: now.pitch });
  else if (now.pitch && !r.pitchUnchanged) out.push({ part: "pitch", before: now.pitch, after: "the approved pitch is not in the message unchanged" });
  for (const l of r.added) out.push(l.startsWith("From: ") ? { part: "sender name", before: now.sender?.name ?? null, after: l.slice("From: ".length) } : { part: "body", before: null, after: l });
  if (approved) {
    const was = threadSubject(approved.subject);
    if (was !== r.subject) out.push({ part: "subject", before: was || null, after: r.subject });
    const had = new Set(approved.recipients.map(recipientKey));
    const extra = now.recipients.filter((x) => !had.has(recipientKey(x)));
    if (extra.length) out.push({ part: "recipients", before: approved.recipients.map((x) => x.address).join(", ") || null, after: now.recipients.map((x) => x.address).join(", ") });
    if (approved.accountId !== now.accountId) out.push({ part: "account", before: approved.accountId || null, after: now.accountId });
    const atts = (x: ActionForPolicy) => x.attachments.map((y) => y.hash).sort().join(", ");
    if (atts(approved) !== atts(now)) out.push({ part: "attachments", before: atts(approved) || null, after: atts(now) || "none" });
  }
  return out;
}

export function scopeFor(kind: RequirementKind, a: ActionForPolicy): ApprovalScope {
  const base: ApprovalScope = {
    kind,
    actionId: a.id,
    operation: a.operation,
    accountId: a.accountId,
    contentHash: a.contentHash,
    recipients: a.recipients.map(recipientKey).sort(),
    attachments: a.attachments.map((x) => x.hash).sort(),
    liveTarget: a.liveTarget ? { assetId: a.liveTarget.assetId, stateHash: a.liveTarget.stateHash } : null,
  };
  if (kind === "rule_c") base.pitchHash = sha256(normalizeText(ruleCProposal(a)));
  if (kind === "purchase") base.amount = a.financial?.amountMinor !== undefined ? { amountMinor: a.financial.amountMinor, currency: a.financial.currency ?? "USD" } : null;
  return base;
}

export function scopeHash(s: ApprovalScope): string {
  return sha256(canonicalJson(s));
}

/** Does an approved scope cover the scope the action needs now? */
export function scopeCovers(approved: ApprovalScope, needed: ApprovalScope): boolean {
  if (approved.kind !== needed.kind) return false;
  if (approved.kind === "rule_c") {
    // Chris approves the exact pitch, its subject and the named recipients together. A list approval covers any of
    // those recipients, including follow-ups that keep the pitch and subject unchanged under a known neutral reminder,
    // from the same account with the same attachments. A changed pitch or subject, any new text anywhere in the
    // message, an added recipient, another account or other attachments is not covered.
    return (
      approved.pitchHash === needed.pitchHash &&
      approved.accountId === needed.accountId &&
      needed.recipients.every((r) => approved.recipients.includes(r)) &&
      canonicalJson(approved.attachments) === canonicalJson(needed.attachments)
    );
  }
  return scopeHash(approved) === scopeHash(needed);
}

// ---------------------------------------------------------------------------------------------
// Authority
// ---------------------------------------------------------------------------------------------

export function rolesWithAuthority(r: RequirementKind): ReadonlyArray<Role> {
  switch (r) {
    case "review_a":
    case "review_b":
    case "review_o":
      return ["owner", "reviewer"];
    case "rule_c":
      return ["owner"];
    case "purchase":
      return ["owner", "purchase_approver"];
    case "exception:new_access":
      return ["owner", "operator"];
    default:
      return ["owner"];
  }
}

export function hasAuthority(roles: ReadonlyArray<Role>, r: RequirementKind): boolean {
  const allowed = rolesWithAuthority(r);
  return roles.some((x) => allowed.includes(x));
}

/** A recorded decision. It names each requirement scope it covers explicitly. */
export interface Decision {
  id: string;
  deciderUserId: string;
  verdict: "approve" | "reject";
  covers: ApprovalScope[];
  stepUp: boolean; // second sign-in step completed for this decision
  decidedAt: string;
}

export interface RequirementStatus {
  kind: RequirementKind;
  state: "satisfied" | "open" | "rejected" | "void";
  decisionId?: string;
  reason?: string;
}

/**
 * Evaluate each requirement against recorded decisions, re-checking scope and the decider's current authority.
 * `currentRoles` returns the decider's roles now: a reviewer who has lost the role no longer satisfies anything.
 */
export function evaluateRequirements(
  a: ActionForPolicy,
  requirements: ReadonlyArray<RequirementKind>,
  decisions: ReadonlyArray<Decision>,
  currentRoles: (userId: string) => ReadonlyArray<Role>,
): RequirementStatus[] {
  return requirements.map((kind) => {
    const needed = scopeFor(kind, a);
    let voidReason: string | undefined;
    // Latest decision first. Of two recorded at the same instant, a reject (a refusal or a revocation) counts as the later.
    const sorted = [...decisions].sort((x, y) => (x.decidedAt !== y.decidedAt ? (x.decidedAt < y.decidedAt ? 1 : -1) : Number(y.verdict === "reject") - Number(x.verdict === "reject")));
    for (const d of sorted) {
      const named = d.covers.filter((c) => c.kind === kind);
      if (!named.length) continue;
      const roles = currentRoles(d.deciderUserId);
      if (!hasAuthority(roles, kind)) {
        voidReason ??= "decider lacks authority for this requirement";
        continue;
      }
      const covering = named.find((c) => scopeCovers(c, needed));
      if (!covering) {
        voidReason ??= "approval scope changed (content, account, recipients, attachments or live target)";
        continue;
      }
      if (d.verdict === "reject") return { kind, state: "rejected", decisionId: d.id } satisfies RequirementStatus;
      if (kind === "purchase" && !d.stepUp) {
        voidReason ??= "purchase approval needs the second sign-in step";
        continue;
      }
      return { kind, state: "satisfied", decisionId: d.id } satisfies RequirementStatus;
    }
    return voidReason ? { kind, state: "void", reason: voidReason } : { kind, state: "open" };
  });
}

export function allSatisfied(st: ReadonlyArray<RequirementStatus>): boolean {
  return st.every((s) => s.state === "satisfied");
}

/** Owner-only controls. No timer, learning job, recovery routine, chat tool, staff role or redeploy can change them. */
export function canChangeReviewControl(actor: { roles: ReadonlyArray<Role>; isOwner: boolean; via: "dashboard" | "chat" | "job" | "api" | "deploy" }): boolean {
  return actor.isOwner && actor.roles.includes("owner") && actor.via === "dashboard";
}
