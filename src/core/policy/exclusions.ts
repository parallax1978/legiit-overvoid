/**
 * Restrictions Chris configures (OD-21): exclusions recorded on an account's standing grant. No category of Legiit
 * service is excluded by default; eligibility comes from each platform's own rules for the operation (the adapters'
 * verified restrictions and preflight checks) and from these exclusions, which only the people granting an account
 * set. Planning leaves an excluded account out of the work, and the send gate refuses an action whose actual content,
 * links, targeting or product an exclusion covers, at dispatch and at every retry.
 *
 * Four kinds, each matched literally (no model decides):
 * - topic: a phrase, matched case-insensitively on word boundaries in the text, title, on-image text and captions;
 * - destination: a URL prefix (scheme and host case-insensitive, query ignored), matched against every link and every
 *   destination as rendered, redirects included, so a category path such as https://legiit.com/categories/x covers it;
 * - country: an ISO 3166-1 alpha-2 code, matched against the action's targeted locations;
 * - product: a product id (marketplace, command_center, legiit_leads, ...), matched against the action's products.
 */
import { z } from "zod";

export const EXCLUSION_KINDS = ["topic", "destination", "country", "product"] as const;
export type ExclusionKind = (typeof EXCLUSION_KINDS)[number];

export const ExclusionZ = z
  .object({ kind: z.enum(EXCLUSION_KINDS), value: z.string().trim().min(1).max(300), note: z.string().max(500).optional() })
  .superRefine((e, ctx) => {
    if (e.kind === "country" && !/^[A-Za-z]{2}$/.test(e.value)) ctx.addIssue({ code: "custom", message: "a country exclusion is an ISO 3166-1 alpha-2 code" });
    if (e.kind === "destination" && !/^https?:\/\/[^\s/]+/i.test(e.value)) ctx.addIssue({ code: "custom", message: "a destination exclusion is an absolute URL prefix" });
  });
export type Exclusion = z.infer<typeof ExclusionZ>;

export interface ExclusionSubject {
  texts: ReadonlyArray<string | null | undefined>;
  urls: ReadonlyArray<string | null | undefined>;
  countries: ReadonlyArray<string | null | undefined>;
  products: ReadonlyArray<string | null | undefined>;
}

export interface ExclusionHit {
  kind: ExclusionKind;
  value: string;
  detail: string;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Normalised for prefix matching: lower-case scheme and host, no query or fragment, no trailing slash. */
function normUrl(u: string): string | null {
  try {
    const x = new URL(u.trim());
    return `${x.protocol}//${x.host.toLowerCase()}${x.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

/**
 * Parses the grant's stored exclusions. An entry that does not parse is kept as a refusal of everything on the account
 * rather than dropped, so a damaged restriction can never quietly widen what the account may do.
 */
export function parseExclusions(raw: unknown): { list: Exclusion[]; invalid: number } {
  const arr = Array.isArray(raw) ? raw : raw == null ? [] : [raw];
  const list: Exclusion[] = [];
  let invalid = 0;
  for (const e of arr) {
    const p = ExclusionZ.safeParse(e);
    if (p.success) list.push(p.data);
    else invalid++;
  }
  return { list, invalid };
}

/**
 * Owner decision 7: Superstar SEO is excluded completely. It is not a setting and not a grant exclusion: no identity,
 * account, campaign or piece of content may name it. Matched on letters and digits only, so spacing, punctuation and a
 * domain name ("superstar-seo", "superstarseo.com") all match.
 */
export function namesExcludedBrand(...values: Array<string | null | undefined>): boolean {
  return values.some((v) => String(v ?? "").toLowerCase().replace(/[^a-z0-9]/g, "").includes("superstarseo"));
}

/** The excluded brand as a hit on an actual action: refused at the send gate, at dispatch and at every retry. */
export function excludedBrandHits(s: Pick<ExclusionSubject, "texts" | "urls">): ExclusionHit[] {
  return namesExcludedBrand(...s.texts, ...s.urls) ? [{ kind: "topic", value: "Superstar SEO", detail: "names Superstar SEO, which is excluded completely (owner decision 7)" }] : [];
}

export function exclusionHits(list: ReadonlyArray<Exclusion>, s: ExclusionSubject): ExclusionHit[] {
  const hits: ExclusionHit[] = [];
  const texts = s.texts.filter((t): t is string => typeof t === "string" && t.length > 0);
  const urls = s.urls.map((u) => (typeof u === "string" ? normUrl(u) : null)).filter((u): u is string => !!u);
  const countries = new Set(s.countries.filter((c): c is string => typeof c === "string").map((c) => c.toUpperCase()));
  const products = new Set(s.products.filter((p): p is string => typeof p === "string"));
  for (const e of list) {
    if (e.kind === "topic") {
      const re = new RegExp(`(^|[^\\p{L}\\p{N}])${escape(e.value.toLowerCase())}($|[^\\p{L}\\p{N}])`, "u");
      if (texts.some((t) => re.test(t.toLowerCase()))) hits.push({ kind: e.kind, value: e.value, detail: `topic "${e.value}" is excluded on this account` });
    } else if (e.kind === "destination") {
      const pre = normUrl(e.value);
      if (pre && urls.some((u) => u === pre || u.startsWith(`${pre}/`))) hits.push({ kind: e.kind, value: e.value, detail: `destination ${e.value} is excluded on this account` });
    } else if (e.kind === "country") {
      if (countries.has(e.value.toUpperCase())) hits.push({ kind: e.kind, value: e.value, detail: `targeting ${e.value.toUpperCase()} is excluded on this account` });
    } else if (products.has(e.value)) hits.push({ kind: e.kind, value: e.value, detail: `product ${e.value} is excluded on this account` });
  }
  return hits;
}

/**
 * The dashboard's text form: one exclusion per line as "kind: value", e.g. "topic: casino", "country: DE",
 * "destination: https://legiit.com/categories/example", "product: legiit_leads". Blank lines are ignored; a line that
 * does not parse is reported, never dropped.
 */
export function parseExclusionLines(text: string): { list: Exclusion[]; errors: string[] } {
  const list: Exclusion[] = [];
  const errors: string[] = [];
  for (const [i, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^([a-z]+)\s*:\s*(.+)$/i.exec(line);
    const p = m ? ExclusionZ.safeParse({ kind: m[1]!.toLowerCase(), value: m[2]!.trim() }) : null;
    if (p?.success) list.push(p.data);
    else errors.push(`line ${i + 1}: "${line}" is not kind: value with kind ${EXCLUSION_KINDS.join(", ")}${p && !p.success ? ` (${p.error.issues[0]?.message})` : ""}`);
  }
  return { list, errors };
}

export const exclusionLine = (e: Exclusion): string => `${e.kind}: ${e.value}`;
