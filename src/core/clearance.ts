/**
 * The exact outgoing surface of an action and its hash (D-044).
 *
 * A send carries the seller-rule classifier's and the reviewer's verdicts only for the texts and links the provider
 * will actually receive: every text field of the draft (title, text, on-image text, captions, transcript, ad headlines
 * and descriptions, alt text, call-to-action text) and every text and link of the exact provider request, including
 * fields that exist only there (a subject line, a button label, a caption field a family adds). The hash binds a
 * clearance to that surface, so a message changed after review (in any field, by any route) has no clearance until
 * the two checks have run on exactly what now goes out. Recipients, the live target's hash and provider ids are not
 * copy (seller-rule.ts REQUEST_SKIP_KEYS); approval scopes cover them.
 */
import { createHash } from "node:crypto";
import { providerRequestSurfaces } from "./policy/seller-rule";

export interface OutgoingSurface {
  /** Each distinct text, in a fixed field order (draft fields first, then texts that exist only in the request). */
  texts: string[];
  /** Every link, sorted. */
  links: string[];
}

const stripTags = (t: string) => t.replace(/<[^>]+>/g, " ");

/** The surface of an action payload as dispatch sends it (payload.request is the provider request body). */
export function outgoingSurface(payload: Record<string, any> | null | undefined): OutgoingSurface {
  const p = payload ?? {};
  const texts: string[] = [];
  const links = new Set<string>();
  const add = (v: unknown) => {
    if (typeof v !== "string") return;
    const t = v.trim();
    if (t && !texts.includes(t)) texts.push(t);
  };
  const addEach = (v: unknown) => {
    for (const x of Array.isArray(v) ? v : [v]) {
      if (typeof x === "string") add(x);
      else if (x && typeof x === "object" && typeof (x as { text?: unknown }).text === "string") add((x as { text: string }).text);
    }
  };
  add(p.title);
  add(p.text);
  if (typeof p.html === "string") add(stripTags(p.html));
  addEach(p.imageText);
  addEach(p.captions);
  add(p.transcript);
  addEach(p.ad?.headlines);
  addEach(p.ad?.descriptions);
  add(p.altText);
  for (const cta of Array.isArray(p.ctas) ? p.ctas : []) {
    add(cta?.text);
    if (typeof cta?.href === "string" && cta.href) links.add(cta.href);
  }
  for (const part of [p.request, p.proposal?.spec]) {
    if (!part) continue;
    const s = providerRequestSurfaces(part);
    for (const t of Object.values(s.texts)) add(t);
    for (const l of s.links) links.add(l);
  }
  for (const l of [...(Array.isArray(p.links) ? p.links : []), ...(Array.isArray(p.destinations) ? p.destinations : [])]) if (typeof l === "string" && l) links.add(l);
  for (const t of texts) for (const m of t.matchAll(/https?:\/\/[^\s<>"'()]+/gi)) links.add(m[0].replace(/[.,;:!?]+$/, ""));
  return { texts, links: [...links].sort() };
}

export function surfaceHash(s: OutgoingSurface): string {
  return createHash("sha256").update(JSON.stringify({ texts: s.texts, links: s.links })).digest("hex").slice(0, 32);
}

/** What the seller-rule classifier reads: every outgoing text, in field order, one block per field. */
export function classifierText(s: OutgoingSurface): string {
  return s.texts.join("\n");
}

/**
 * Outgoing texts the reviewer's asset fields do not already hold (a subject line unlike the title, a button label,
 * text on an image, a caption field), so the review covers every text the provider shows.
 */
export function otherSurfaces(s: OutgoingSurface, asset: { title?: string | null; text: string; headlines?: string[]; descriptions?: string[]; altText?: string | null; exclude?: string[] }): string[] {
  // The brief's call-to-action type (a code such as "learn_more") is given to the reviewer as the brief, not as copy.
  const own = new Set([asset.title, asset.text, ...(asset.headlines ?? []), ...(asset.descriptions ?? []), asset.altText, ...(asset.exclude ?? [])].filter((x): x is string => typeof x === "string").map((x) => x.trim()));
  return s.texts.filter((t) => !own.has(t));
}
