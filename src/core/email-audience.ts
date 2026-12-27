/**
 * Who an email issue goes to (family 14; OD-08, OD-12, OD-14; plan section 3 "selects eligible contacts").
 * A push audience is recorded the same way on the account of Legiit's push interface: its lists are Legiit's opted-in
 * push segments (segment:<id>), which Legiit itself defines, so no member is chosen here (docs/contracts/placements-api.md).
 *
 * An audience is one or more of the email provider's lists, recorded on the account's grant by the person granting it:
 * its intents and, where it is one, the first-party Legiit record it is. A list recorded as the existing-seller record
 * makes its members verified existing sellers (the record Seller Plus and seller advertising need); a list recorded as
 * the existing-customer record makes its members existing customers, and, only when the record is declared complete,
 * a verified seller absent from it is known not to buy. Nothing else sets either status: unknown stays unknown.
 *
 * Selection is code, run on the stored membership:
 * - a suppressed address (opt-out, unsubscribe, complaint, bounce, manual, legal: from any channel) never receives it;
 * - one copy per address: the same address on several of the audience's lists is chosen once;
 * - a buyer issue leaves out seller-only contacts (verified existing sellers the customer record shows do not buy);
 *   a seller who also buys, and anyone whose status is unknown, stays eligible;
 * - a seller-only issue (Seller Plus, seller advertising) goes only to verified existing sellers, never wider; with no
 *   verified seller to send to it is skipped (the audience gate records why).
 */
import { z } from "zod";
import { AUDIENCE_INTENTS } from "./policy/seller-rule";

export const AUDIENCE_RECORDS = ["first_party_seller_record", "first_party_customer_record"] as const;
export type AudienceRecord = (typeof AUDIENCE_RECORDS)[number];

const ListRef = z.string().trim().regex(/^(campaign|segment):[A-Za-z0-9_-]{1,64}$/, "a list is written campaign:<list id> (an email list) or segment:<segment id> (a segment)");

/**
 * The kind of list each account channel sends to: an email provider's lists and saved segments (D-115), or Legiit's
 * push segments. An email segment's members are never read here, so it can hold drafts for a person to send and no
 * newsletter of Overvoid's own: selection finds no member on it.
 */
export const LIST_PREFIX_BY_CHANNEL: Record<string, readonly string[]> = { email: ["campaign:", "segment:"], push: ["segment:"] };

export const AudienceDefZ = z
  .object({
    id: z.string().trim().regex(/^[a-z0-9][a-z0-9_-]{0,62}$/, "an audience id is lower-case letters, digits, _ or -"),
    name: z.string().trim().min(1).max(200),
    lists: z.array(ListRef).min(1).max(50),
    intents: z.array(z.enum(AUDIENCE_INTENTS)).min(1).max(10),
    record: z.enum(AUDIENCE_RECORDS).nullable().default(null),
    /** For a customer record: it lists every existing customer, so a verified seller absent from it does not buy. */
    complete: z.boolean().default(false),
  })
  .superRefine((a, ctx) => {
    if (a.record === "first_party_seller_record" && a.intents.some((i) => i !== "existing_sellers")) ctx.addIssue({ code: "custom", message: "the existing-seller record is a seller-only audience: its only intent is existing_sellers" });
    if (a.record !== "first_party_seller_record" && a.intents.includes("existing_sellers")) ctx.addIssue({ code: "custom", message: "an existing_sellers audience must be the first-party existing-seller record" });
    if (a.complete && a.record !== "first_party_customer_record") ctx.addIssue({ code: "custom", message: "only a customer record can be declared complete" });
  });
export type AudienceDef = z.infer<typeof AudienceDefZ>;

/**
 * One audience per line: `<id>: name <name>; lists campaign:<id>, campaign:<id>; intents <intent>, <intent>;
 * record seller|customer|none; complete yes|no`. Lines that do not parse are reported, never stored.
 */
export function parseAudienceLines(text: string): { list: AudienceDef[]; errors: string[] } {
  const list: AudienceDef[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const [n, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^([^:\s]+)\s*:\s*(.+)$/.exec(line);
    if (!m) {
      errors.push(`line ${n + 1}: write "<id>: name ...; lists ...; intents ...; record ..."`);
      continue;
    }
    const fields: Record<string, string> = {};
    for (const part of m[2]!.split(";")) {
      const kv = /^\s*(name|lists|intents|record|complete)\s+(.+?)\s*$/i.exec(part);
      if (kv) fields[kv[1]!.toLowerCase()] = kv[2]!;
      else if (part.trim()) errors.push(`line ${n + 1}: "${part.trim().slice(0, 40)}" is not one of name, lists, intents, record, complete`);
    }
    const rec = (fields.record ?? "none").toLowerCase();
    const parsed = AudienceDefZ.safeParse({
      id: m[1],
      name: fields.name ?? m[1],
      lists: (fields.lists ?? "").split(/[,\s]+/).filter(Boolean),
      intents: (fields.intents ?? "").split(/[,\s]+/).filter(Boolean),
      record: rec === "seller" ? "first_party_seller_record" : rec === "customer" ? "first_party_customer_record" : rec === "none" ? null : rec,
      complete: /^(yes|true)$/i.test(fields.complete ?? "no"),
    });
    if (!parsed.success) errors.push(`line ${n + 1}: ${parsed.error.issues.map((i) => i.message).join("; ")}`);
    else if (seen.has(parsed.data.id)) errors.push(`line ${n + 1}: audience ${parsed.data.id} is listed twice`);
    else {
      seen.add(parsed.data.id);
      list.push(parsed.data);
    }
  }
  return { list, errors };
}

export function audienceLine(a: AudienceDef): string {
  const rec = a.record === "first_party_seller_record" ? "seller" : a.record === "first_party_customer_record" ? "customer" : "none";
  return `${a.id}: name ${a.name}; lists ${a.lists.join(", ")}; intents ${a.intents.join(", ")}; record ${rec}${a.complete ? "; complete yes" : ""}`;
}

/** What a person says about one of the account's own lists when choosing it by name (D-108). */
export const LIST_USES = { customers: "Past customers", prospects: "Interested, but not customers yet", sellers: "Only people who already sell on Legiit" } as const;
export type ListUse = keyof typeof LIST_USES;

/** One audience for each list a person chose, known by the list's own id at the provider. */
export function audienceOfList(list: { id: string; name: string }, use: ListUse): AudienceDef {
  return AudienceDefZ.parse({
    id: `list-${list.id.toLowerCase()}`,
    name: list.name.replace(/[;\s]+/g, " ").trim().slice(0, 200) || list.id,
    lists: [`campaign:${list.id}`],
    intents: [use === "customers" ? "existing_customers" : use === "sellers" ? "existing_sellers" : "buyers_of_services"],
    record: use === "customers" ? "first_party_customer_record" : use === "sellers" ? "first_party_seller_record" : null,
  });
}

/** The provider's own segment of past or lapsed customers a person chose by name (D-115). */
export function audienceOfSegment(seg: { id: string; name: string }): AudienceDef {
  return AudienceDefZ.parse({ id: `segment-${seg.id.toLowerCase()}`.slice(0, 63), name: seg.name.replace(/[;\s]+/g, " ").trim().slice(0, 200) || seg.id, lists: [`segment:${seg.id}`], intents: ["existing_customers"], record: null });
}

const segmentIdOf = (a: AudienceDef): string | null => {
  const id = a.lists.length === 1 && a.lists[0]!.startsWith("segment:") ? a.lists[0]!.slice("segment:".length) : null;
  return id && audienceLine(audienceOfSegment({ id, name: a.name })) === audienceLine(a) ? id : null;
};

/** The segment recorded that way, to show the same choice again; null when none is. */
export function segmentOfLines(lines: readonly string[]): { id: string; name: string } | null {
  for (const a of parseAudienceLines(lines.join("\n")).list) {
    const id = segmentIdOf(a);
    if (id) return { id, name: a.name };
  }
  return null;
}

/** What each list was last chosen for; null when a recorded audience is more than a choice by name can say. */
export function usesOfLists(lines: readonly string[]): Map<string, ListUse> | null {
  const out = new Map<string, ListUse>();
  const recorded = parseAudienceLines(lines.join("\n"));
  if (recorded.errors.length) return null;
  const segments = recorded.list.filter((a) => segmentIdOf(a) !== null);
  if (segments.length > 1) return null;
  for (const a of recorded.list) {
    if (segments.includes(a)) continue;
    const id = a.lists.length === 1 && a.lists[0]!.startsWith("campaign:") ? a.lists[0]!.slice("campaign:".length) : null;
    const use = (Object.keys(LIST_USES) as ListUse[]).find((u) => id && audienceLine({ ...audienceOfList({ id, name: a.name }, u), id: a.id }) === audienceLine(a));
    if (!id || !use) return null;
    out.set(id, use);
  }
  return out;
}

export const normEmail = (s: string) => s.trim().toLowerCase();

export interface Member {
  externalId: string;
  listRef: string;
  emailNorm: string;
}
export type SellerStatus = "verified_existing_seller" | "not_seller" | "unknown";
export type CustomerStatus = "existing_customer" | "not_customer" | "unknown";
export interface Recipient {
  contactId: string;
  address: string;
  sellerStatus: SellerStatus;
  customerStatus: CustomerStatus;
}
export interface Selection {
  recipients: Recipient[];
  excluded: { suppressed: number; duplicates: number; sellerOnly: number; notVerifiedSeller: number };
}

/** A verified existing seller whom the first-party customer record shows not to buy. Unknown buying is not seller-only. */
export const isSellerOnlyContact = (s: { sellerStatus: SellerStatus; customerStatus: CustomerStatus }) => s.sellerStatus === "verified_existing_seller" && s.customerStatus === "not_customer";

/**
 * The issue's recipients from the audience's current list members, in the audience's list order (then join order),
 * so the same membership always yields the same choice.
 */
export function selectRecipients(input: { lists: ReadonlyArray<string>; members: ReadonlyArray<Member & { joinedAt?: Date | null }>; suppressed: ReadonlySet<string>; status: ReadonlyMap<string, { sellerStatus: SellerStatus; customerStatus: CustomerStatus }>; sellerOnly: boolean }): Selection {
  const order = new Map(input.lists.map((l, i) => [l, i] as const));
  const members = [...input.members].filter((m) => order.has(m.listRef)).sort((a, b) => order.get(a.listRef)! - order.get(b.listRef)! || (a.joinedAt?.getTime() ?? 0) - (b.joinedAt?.getTime() ?? 0) || a.externalId.localeCompare(b.externalId));
  const excluded = { suppressed: 0, duplicates: 0, sellerOnly: 0, notVerifiedSeller: 0 };
  // Each address is counted once, under the first reason it was left out (or chosen).
  const seen = new Set<string>();
  const out: Recipient[] = [];
  for (const m of members) {
    const address = normEmail(m.emailNorm);
    if (seen.has(address)) {
      excluded.duplicates++;
      continue;
    }
    seen.add(address);
    if (input.suppressed.has(address)) {
      excluded.suppressed++;
      continue;
    }
    const st = input.status.get(address) ?? { sellerStatus: "unknown" as const, customerStatus: "unknown" as const };
    if (input.sellerOnly && st.sellerStatus !== "verified_existing_seller") {
      excluded.notVerifiedSeller++;
      continue;
    }
    if (!input.sellerOnly && isSellerOnlyContact(st)) {
      excluded.sellerOnly++;
      continue;
    }
    out.push({ contactId: m.externalId, address, sellerStatus: st.sellerStatus, customerStatus: st.customerStatus });
  }
  return { recipients: out, excluded };
}

/**
 * Seller and customer status from the account's first-party records, for every current member address. Statuses set
 * by another first-party source are left alone; only a list record sets or clears a list-derived status.
 */
export function statusFromRecords(input: { audiences: ReadonlyArray<Pick<AudienceDef, "lists" | "record" | "complete">>; members: ReadonlyArray<Member> }): Map<string, { sellerStatus: SellerStatus; customerStatus: CustomerStatus; sellerSource: string | null; customerSource: string | null }> {
  const sellerLists = new Set(input.audiences.filter((a) => a.record === "first_party_seller_record").flatMap((a) => a.lists));
  const customerLists = new Set(input.audiences.filter((a) => a.record === "first_party_customer_record").flatMap((a) => a.lists));
  const completeCustomer = input.audiences.some((a) => a.record === "first_party_customer_record" && a.complete);
  const byEmail = new Map<string, Set<string>>();
  for (const m of input.members) byEmail.set(m.emailNorm, (byEmail.get(m.emailNorm) ?? new Set()).add(m.listRef));
  const out = new Map<string, { sellerStatus: SellerStatus; customerStatus: CustomerStatus; sellerSource: string | null; customerSource: string | null }>();
  for (const [email, lists] of byEmail) {
    const sellerList = [...lists].find((l) => sellerLists.has(l)) ?? null;
    const customerList = [...lists].find((l) => customerLists.has(l)) ?? null;
    out.set(email, {
      sellerStatus: sellerList ? "verified_existing_seller" : "unknown",
      customerStatus: customerList ? "existing_customer" : completeCustomer ? "not_customer" : "unknown",
      sellerSource: sellerList,
      customerSource: customerList ?? (completeCustomer ? "complete customer record" : null),
    });
  }
  return out;
}
