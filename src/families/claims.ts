/**
 * Claims checks for every piece of creative (family 11, applied to all families): the post text, its title, the
 * text drawn on an image, burned-in captions, ad headlines and descriptions, and alt text. A claim the sources
 * disagree on stays blocked until it is reconciled as a verified fact; once it is, only the verified value may be
 * stated. Each defect names the field and quotes the phrase, so a repair can replace exactly that claim.
 */
import type { AssetDraftContent, Defect } from "./types";
import { namesExcludedBrand } from "../core/policy/exclusions";

/** The value of a verified fact (its `value` field, or the fact itself when it is a plain value), or null. */
export function verifiedValue(facts: ReadonlyMap<string, unknown>, key: string): string | null {
  const v = facts.get(key);
  if (v === undefined || v === null) return null;
  const inner = typeof v === "object" && "value" in (v as Record<string, unknown>) ? (v as Record<string, unknown>).value : v;
  return inner === undefined || inner === null || typeof inner === "object" ? null : String(inner);
}

/** Every text field of a creative, keyed by the name a defect uses for it. */
export function creativeFields(c: Partial<AssetDraftContent>): Record<string, string> {
  const f: Record<string, string> = {};
  if (c.title) f.title = c.title;
  if (c.text) f.text = c.text;
  (c.imageText ?? []).forEach((t, i) => t && (f[`imageText.${i}`] = t));
  if (c.captions) f.captions = c.captions;
  (c.headlines ?? []).forEach((t, i) => t && (f[`headlines.${i}`] = t));
  (c.descriptions ?? []).forEach((t, i) => t && (f[`descriptions.${i}`] = t));
  if (c.altText) f.altText = c.altText;
  return f;
}

const BLOCKED: Array<{ re: RegExp; why: string }> = [
  { re: /\b100k\+?\s+(?:businesses|customers|clients|companies)\b/gi, why: "conflicts across sources and is blocked until reconciled" },
  { re: /\b55[- ]point vetting\b/gi, why: "has no verified source" },
  { re: /\b6,?000\+?(?:\s+\w+)?/g, why: "is an unverified category or service count" },
];

/** Superstar SEO is excluded completely (OD-07): named in any field, links included, the draft is defective. */
function excludedBrandDefects(fields: Record<string, string>): Defect[] {
  return Object.entries(fields).filter(([, t]) => namesExcludedBrand(t)).map(([field]) => ({ code: "excluded_brand", detail: `${field} names Superstar SEO, which is excluded completely (owner decision 7)` }));
}

/** Blocked and wrong claims in the named fields. */
export function claimDefects(fields: Record<string, string>, facts: ReadonlyMap<string, unknown>): Defect[] {
  const d: Defect[] = excludedBrandDefects(fields);
  for (const [field, raw] of Object.entries(fields)) {
    const text = raw.replace(/\bhttps?:\/\/\S+/g, " "); // an address is not a claim
    for (const b of BLOCKED) for (const m of text.matchAll(b.re)) d.push({ code: "blocked_claim", detail: `${field}: "${m[0]}" ${b.why}` });
  }
  // The Legiit Leads trial length: a creative that mentions Leads anywhere states no length until it is reconciled,
  // and then only the verified one.
  if (/leads/i.test(Object.values(fields).join(" "))) {
    const verified = verifiedValue(facts, "legiit_leads.trial_days");
    for (const [field, text] of Object.entries(fields)) {
      for (const m of text.matchAll(/\b(\d+)[- ]day (?:free )?trial\b/gi)) {
        if (verified === null) d.push({ code: "blocked_claim", detail: `${field}: "${m[0]}": the Legiit Leads trial length conflicts across sources (7 vs 14 days) and is not stated until reconciled` });
        else if (m[1] !== verified) d.push({ code: "wrong_fact", detail: `${field}: "${m[0]}" states a ${m[1]}-day Legiit Leads trial; the verified length is ${verified} days` });
      }
    }
  }
  return d;
}

/**
 * A coupon is a fact `coupon.<id>` holding { code, expiresAt, statement }. It is usable while its expiry is in the
 * future; one with no stated expiry stays usable, and one whose expiry cannot be read is treated as expired.
 */
export function offerExpired(value: unknown, now: Date): boolean {
  if (!value || typeof value !== "object") return false;
  const at = (value as Record<string, unknown>).expiresAt;
  if (at === undefined || at === null || at === "") return false;
  const t = typeof at === "string" ? Date.parse(at) : NaN;
  return !Number.isFinite(t) || t <= now.getTime();
}

/** Coupon codes stated in the creative whose offer has expired: the clause stating each is removed before sending. */
export function offerDefects(fields: Record<string, string>, facts: ReadonlyMap<string, unknown>, now: Date): Defect[] {
  const d: Defect[] = [];
  for (const [key, v] of facts) {
    if (!key.startsWith("coupon.") || !offerExpired(v, now)) continue;
    const code = String((v as Record<string, unknown>).code ?? "").trim();
    if (!code) continue;
    const re = new RegExp(`(^|[^A-Za-z0-9])${code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9])`, "i");
    for (const [field, text] of Object.entries(fields)) if (re.test(text)) d.push({ code: "expired_offer", detail: `${field}: "${code}" is a coupon code whose offer expired (${String((v as Record<string, unknown>).expiresAt)})` });
  }
  return d;
}

/** The claims checks over a whole creative. */
export function brandDefects(c: Partial<AssetDraftContent>, facts: ReadonlyMap<string, unknown>): Defect[] {
  return claimDefects(creativeFields(c), facts);
}

/** An event's start in words, always in UTC (audiences in other zones are not assumed): "Wednesday 6 January 2027 at 17:00 UTC". */
export function eventWhen(startsAt: unknown): string | null {
  const t = typeof startsAt === "string" ? Date.parse(startsAt) : NaN;
  if (!Number.isFinite(t)) return null;
  const d = new Date(t);
  const day = d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).replace(",", "");
  return `${day} at ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")} UTC`;
}

/**
 * The statement a fact contributes to copy and to the claims check. Most facts carry their own; an event record is
 * stated by code from its verified fields (its title, when it starts and where to find it), so the copy can name the
 * date and time it checks against and nothing else.
 */
export function factStatement(key: string, value: any): string {
  if (typeof value?.statement === "string") return value.statement;
  if (key.startsWith("event.") && value && typeof value === "object") {
    const when = eventWhen(value.startsAt);
    const title = String(value.title ?? key);
    return `"${title}"${when ? ` starts ${when}` : ""}${typeof value.url === "string" ? ` (${value.url})` : ""}.`;
  }
  // A directory entry is said in words and without its address: a category page nobody planned as the destination has
  // not been rendered and checked for this item, so a writer is not handed one to link.
  if (key.startsWith("category:") && typeof value?.name === "string") {
    const name = (n: unknown) => String(n).replace(/\s*\d{6,}$/, "");
    return value.level === "subcategory" && value.parent ? `Legiit lists services for ${name(value.name)} (in its ${name(value.parent).replace(/-/g, " ")} category).` : `Legiit has a category for ${name(value.name)} services.`;
  }
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** What a milestone of an event says, from the event record as it stands (the start in words, UTC). */
export function eventSummary(milestone: string, key: string, value: any): string {
  const title = String(value?.title ?? key).slice(0, 200);
  const label = milestone === "announce" ? "Announcement" : milestone === "reminder" ? "Reminder" : "Replay";
  return `${label} for "${title}", which ${milestone === "replay" ? "started" : "starts"} ${eventWhen(value?.startsAt) ?? String(value?.startsAt)}`;
}

/** Facts material to one piece of work: every fact except the records of other events (an invitation states its own). */
export function materialFact(key: string, workEvent: unknown): boolean {
  return !key.startsWith("event.") || key === workEvent;
}
