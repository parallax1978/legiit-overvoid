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
  return r === "review_a" || r === "review_b" ? r : null;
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
  /** Rule C: the exact pitch. A list approval covers any subset of `recipients` with this pitch. */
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
  if (kind === "rule_c") base.pitchHash = sha256(normalizeText(a.pitch ?? a.text));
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
    // Chris approves the exact pitch and the named recipients together. A list approval covers any of those
    // recipients, including follow-ups that keep the pitch unchanged, from the same account. A changed pitch or an
    // added recipient is not covered.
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
