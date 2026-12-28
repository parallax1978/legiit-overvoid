/**
 * What a grant on one account can include, in words: which operations look for work, which run by themselves, which
 * only draft for a person, and which need an approval of the exact spend each time. The person granting ticks what they
 * want; nothing is granted until they press the button. The suggested ticks are only a starting point, and they never
 * include first emails to strangers, newsletters, imports or anything that spends.
 */
import { ADAPTERS } from "../../providers/registry";
import { needsMembership, type OperationSpec, type ProviderAdapter } from "../../providers/types";

export const GRANT_GROUPS = {
  automatic: "Runs by itself, without asking you",
  review: "Written by itself, sent only after a person approves it",
  purchase: "Prepared by itself; each one needs its own approval of the exact spend",
  read: "Reads: looks for opportunities, replies and results",
} as const;
export type GrantGroup = keyof typeof GRANT_GROUPS;

export interface GrantOption {
  id: string;
  title: string;
  group: GrantGroup;
  /** What the person should know before ticking it. */
  note: string | null;
  suggested: boolean;
}

/** Work left inside the provider for a person to check and send (D-113): Overvoid cannot send it. */
const LEFT_FOR_A_PERSON: ReadonlySet<string> = new Set(["getresponse.drafts.save"]);

/**
 * Reading who is on a list serves only the operations that need it, so it is no choice of its own (D-117): it is
 * allowed with them and goes when they go.
 */
const membershipReads = (operations: string[], adapters: ProviderAdapter[] = ADAPTERS): string[] =>
  adapters.filter((a) => a.operations.some((o) => operations.includes(o.id) && needsMembership(o))).flatMap((a) => a.operations.filter((o) => o.readKind === "contacts").map((o) => o.id));
export const isMembershipRead = (id: string, adapters: ProviderAdapter[] = ADAPTERS): boolean => adapters.some((a) => a.operations.some((o) => o.id === id && o.readKind === "contacts"));
export const withMembershipReads = (operations: string[], adapters: ProviderAdapter[] = ADAPTERS): string[] => [...operations.filter((x) => !isMembershipRead(x, adapters)), ...membershipReads(operations, adapters)];

const has = (o: OperationSpec, ...kinds: string[]) => o.actionKinds.some((k) => kinds.includes(k));

function groupOf(o: OperationSpec): GrantGroup {
  if (o.isRead) return "read";
  if (LEFT_FOR_A_PERSON.has(o.id)) return "review";
  if (o.spendEffect === "may_commit_or_increase" || o.spendEffect === "provider_plan_or_billing") return "purchase";
  // An operation that only carries replies or changes to published work never sends without a review (OD-14, OD-15).
  return o.actionKinds.length > 0 && o.actionKinds.every((k) => k === "reply" || k === "requested_item" || k === "modify_published") ? "review" : "automatic";
}

function noteOf(o: OperationSpec): string | null {
  const notes: string[] = [];
  if (LEFT_FOR_A_PERSON.has(o.id)) notes.push("Overvoid cannot send these. A person opens the draft in GetResponse, checks it and presses send.");
  if (has(o, "cold_outreach")) notes.push("Includes first emails to people who have never written to us, and follow-ups when they do not answer.");
  if (has(o, "newsletter")) notes.push("Goes to the audiences recorded below, and only to people who agreed to receive email.");
  if (needsMembership(o) && membershipReads([o.id]).length) notes.push("Overvoid then keeps a copy of who is on the lists you choose, and of no other list.");
  if (has(o, "paid_reduce", "paid_pause")) notes.push("Only on campaigns Overvoid manages, and only downwards.");
  if (groupOf(o) === "automatic" && has(o, "reply", "requested_item")) notes.push("Replies still wait for a person's approval.");
  if (o.restriction.automated === "not_allowed" || o.restriction.automated === "unverified") {
    notes.push(o.restriction.automated === "not_allowed" ? "The platform does not allow this automatically today." : "Not confirmed to work yet: it stays off until its check passes.");
    if (o.restriction.alternative) notes.push(`Until then: ${o.restriction.alternative}.`);
  }
  return notes.join(" ") || null;
}

/** The operations one account can be granted. An account of a known provider is offered only that provider's. */
export function grantOptions(account: { channel: string; provider: string; identity: string }, adapters: ProviderAdapter[] = ADAPTERS): GrantOption[] {
  const onChannel = adapters.flatMap((a) => a.operations.filter((o) => o.channel === account.channel).map((o) => ({ provider: a.id, o })));
  const own = onChannel.filter((x) => x.provider === account.provider);
  const order = Object.keys(GRANT_GROUPS);
  return (own.length ? own : onChannel)
    .filter(({ o }) => o.readKind !== "contacts")
    .map(({ o }) => {
      const group = groupOf(o);
      const usable = o.restriction.automated === "allowed" || o.restriction.automated === "allowed_with_conditions";
      // Chris's own accounts start with reading only: posting in his name is his to tick.
      const suggested = usable && (group === "read" || (account.identity === "legiit" && (group === "review" || (group === "automatic" && o.actionKinds.every((k) => k === "original")))));
      return { id: o.id, title: o.title, group, note: noteOf(o), suggested };
    })
    .sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group) || a.title.localeCompare(b.title));
}
