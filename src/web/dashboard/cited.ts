/**
 * What a strategy or a campaign plan cites, in a reader's words.
 *
 * The marketing lead and the planner are given what they may rest on under short ids (e7 a statement from a
 * prospective customer, s5 a search figure, f61 a verified fact) and cite those ids. A bracket that holds only ids is
 * taken out of the wording when the answer is stored; an id used as a word in a sentence ("e7 asks for a niche and a
 * place") is kept as written, because the next role is given the same ids (src/engine/pipeline/strategy-apply.ts).
 *
 * To a person "e7" means nothing. Here an id in a sentence becomes the words a person would use ("statement 7",
 * "search figures 1 and 2", "fact 61"), and each one leads to the quote, the figure or the fact stored beside the
 * document when it was written. Only an id that was stored there is touched; every other word stays as it is, and the
 * stored record is never changed.
 */
import type { EvidenceRef, FactRef, SearchRef } from "../../engine/pipeline/strategy-types";

export interface CitedRefs {
  evidence?: readonly EvidenceRef[] | null;
  search?: readonly SearchRef[] | null;
  facts?: readonly FactRef[] | null;
}
export type CiteKind = "statement" | "search" | "fact";
/** A piece of wording: plain text, or the words that stand for one cited item. */
export type CitedPart = string | { id: string; kind: CiteKind; text: string };
export interface CitedItem {
  id: string;
  kind: CiteKind;
  /** "Statement 7", "Search figure 5", "Fact 61". */
  label: string;
  /** What the item says, in one line. */
  line: string;
  /** Where it can be read: the page it was said on, the page a search leads to, the page a fact was checked against. */
  url: string | null;
}

const NOUN: Record<CiteKind, readonly [string, string]> = { statement: ["statement", "statements"], search: ["search figure", "search figures"], fact: ["fact", "facts"] };
/** The noun already stands before the id ("fact f61"): it is not said twice. */
const NAMED: Record<CiteKind, RegExp> = { statement: /\bstatements?\s$/i, search: /\bsearch figures?\s$/i, fact: /\bfacts?\s$/i };
/** A role's own word for the item, right before the id ("search row s5", "evidence e7"): the screens' word takes its place. */
const OWN_WORD: Record<CiteKind, RegExp | null> = {
  statement: /\b(?:evidence items?|evidence|quotes?)\s$/i,
  search: /\b(?:search rows?|search quer(?:y|ies)|search terms?|rows?|quer(?:y|ies))\s$/i,
  fact: null,
};
/** What may stand between two ids of one run: "e1, e3 and e6", "e13 to e16". */
const BETWEEN = /^(?:\s*,\s*(?:and\s+|or\s+)?|\s+(?:and|or|to|through)\s+|\s*&\s*|\s*\u2013\s*)$/i;
/** "e13 to e16" cites the ones between as well. */
const RANGE = /^(?:\s+(?:to|through)\s+|\s*\u2013\s*)$/i;
/** An id is a letter or two and a number. Any other id is left as written. */
const SHAPE = /^[A-Za-z]{1,3}(\d{1,4})$/;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max).replace(/\s+\S*$/, "")}…` : s);
const web = (u: string | null | undefined): string | null => (u && /^https?:\/\//i.test(u) ? u : null);
const hostOf = (u: string | null | undefined): string => {
  try {
    return u ? new URL(u).hostname.replace(/^www\./, "") : "";
  } catch {
    return "";
  }
};
const figure = (n: number | null | undefined, digits = 0): string | null => (n === null || n === undefined ? null : n.toLocaleString("en-US", { maximumFractionDigits: digits }));

/** Words quoted from a page, without the page code that can follow them. Empty when the quote is only code. */
export function plainQuote(q: string | null | undefined): string {
  const t = (q ?? "").replace(/\s+/g, " ").trim();
  const code = t.search(/<\/?[a-z!]|"?\b\w+"\s*:\s*(?:["\d[{]|true|false|null)|[[{]\s*["[{]/i);
  if (code < 0) return t;
  const said = t.slice(0, code).replace(/[\s"'({[,;:|0-9]+$/, "");
  return said.length >= 20 ? `${said}${/[.!?]$/.test(said) ? "" : "…"}` : "";
}

interface Known {
  id: string;
  kind: CiteKind;
  n: number;
}
interface Compiled {
  ids: Map<string, Known>;
  /** One id standing as a word of its own. */
  token: RegExp | null;
  /** A hyphen between two ids ("e13-e16"), read as the dash of a range. */
  hyphen: RegExp | null;
}
const compiled = new WeakMap<object, Compiled>();
function known(refs: CitedRefs): Compiled {
  const had = compiled.get(refs);
  if (had) return had;
  const ids = new Map<string, Known>();
  const add = (list: ReadonlyArray<{ id: string }> | null | undefined, kind: CiteKind) => {
    for (const x of list ?? []) {
      const m = SHAPE.exec(String(x?.id ?? ""));
      if (m && !ids.has(x.id.toLowerCase())) ids.set(x.id.toLowerCase(), { id: x.id, kind, n: Number(m[1]) });
    }
  };
  add(refs.evidence, "statement");
  add(refs.search, "search");
  add(refs.facts, "fact");
  const anId = [...ids.keys()].sort((a, b) => b.length - a.length).map(escapeRe).join("|");
  const out: Compiled = ids.size
    ? { ids, token: new RegExp(`(?<![A-Za-z0-9_/-])(?:${anId})(?![A-Za-z0-9_/-])`, "gi"), hyphen: new RegExp(`(?<![A-Za-z0-9_/-])(${anId})-(?=(?:${anId})(?![A-Za-z0-9_/-]))`, "gi") }
    : { ids, token: null, hyphen: null };
  compiled.set(refs, out);
  return out;
}
/** The start of a sentence: nothing before it, or the end of the sentence before. */
const startsSentence = (before: string) => /(?:^|[.!?…]["'”’)\]]*)\s*$/.test(before);

interface Hit {
  at: number;
  end: number;
  k: Known;
}
interface Run {
  hits: Hit[];
  /** The text between one id of the run and the next. */
  gaps: string[];
}
function runsOf(text: string, c: Compiled): Run[] {
  if (!c.token || !text) return [];
  const hits: Hit[] = [];
  for (const m of text.matchAll(c.token)) {
    const k = c.ids.get(m[0].toLowerCase())!;
    // As the role was given it, or with a capital where a sentence starts. "S3" in the middle of a sentence is not s3.
    const asGiven = m[0] === k.id || (m[0] === `${k.id[0]!.toUpperCase()}${k.id.slice(1)}` && startsSentence(text.slice(0, m.index)));
    if (asGiven) hits.push({ at: m.index, end: m.index + m[0].length, k });
  }
  const runs: Run[] = [];
  for (const h of hits) {
    const last = runs[runs.length - 1];
    const prev = last?.hits[last.hits.length - 1];
    const gap = prev ? text.slice(prev.end, h.at) : "";
    if (last && prev && prev.k.kind === h.k.kind && BETWEEN.test(gap)) {
      last.hits.push(h);
      last.gaps.push(gap);
    } else runs.push({ hits: [h], gaps: [] });
  }
  return runs;
}

/** A piece of wording with each id it cites turned into a reader's words, in pieces: the text between, and one piece per cited item. */
export function citeParts(text: string | null | undefined, refs: CitedRefs): CitedPart[] {
  const c = known(refs);
  // A hyphen between two ids is the dash of a range: one character for one, so every position stays where it was.
  const t = c.hyphen ? (text ?? "").replace(c.hyphen, "$1\u2013") : (text ?? "");
  const runs = runsOf(t, c);
  if (!runs.length) return text ? [text] : [];
  const out: CitedPart[] = [];
  let at = 0;
  for (const r of runs) {
    const first = r.hits[0]!;
    const kind = first.k.kind;
    // The role's own word for the item is dropped where it stands right before the id, within this stretch of text.
    const own = OWN_WORD[kind]?.exec(t.slice(at, first.at));
    const upTo = own ? first.at - own[0].length : first.at;
    const before = t.slice(0, upTo);
    if (upTo > at) out.push(t.slice(at, upTo));
    const noun = NAMED[kind].test(before) ? "" : NOUN[kind][r.hits.length > 1 ? 1 : 0];
    const lead = noun && startsSentence(before) ? `${noun[0]!.toUpperCase()}${noun.slice(1)}` : noun;
    r.hits.forEach((h, i) => {
      if (i > 0) out.push(r.gaps[i - 1]!);
      out.push({ id: h.k.id, kind, text: i === 0 && lead ? `${lead} ${h.k.n}` : String(h.k.n) });
    });
    at = r.hits[r.hits.length - 1]!.end;
  }
  if (at < t.length) out.push(t.slice(at));
  return out;
}

/** The same wording as plain text, for a place that shows no links: a list row, a message for Slack, an answer in chat. */
export const citedText = (text: string | null | undefined, refs: CitedRefs): string => citeParts(text, refs).map((p) => (typeof p === "string" ? p : p.text)).join("");

/** Every item the wordings cite, once each, statements first, then search figures, then facts, by number. "e13 to e16" cites the four of them. */
export function citedIds(texts: ReadonlyArray<string | null | undefined>, refs: CitedRefs): string[] {
  const c = known(refs);
  const found = new Map<string, Known>();
  for (const text of texts) {
    const t = c.hyphen ? (text ?? "").replace(c.hyphen, "$1\u2013") : (text ?? "");
    for (const r of runsOf(t, c)) {
      r.hits.forEach((h, i) => {
        found.set(h.k.id, h.k);
        const next = r.hits[i + 1];
        if (!next || !RANGE.test(r.gaps[i]!)) return;
        const [lo, hi] = [Math.min(h.k.n, next.k.n), Math.max(h.k.n, next.k.n)];
        for (const k of c.ids.values()) if (k.kind === h.k.kind && k.n > lo && k.n < hi) found.set(k.id, k);
      });
    }
  }
  const order: Record<CiteKind, number> = { statement: 0, search: 1, fact: 2 };
  return [...found.values()].sort((a, b) => order[a.kind] - order[b.kind] || a.n - b.n).map((k) => k.id);
}

/** One cited item as a person reads it, or null for an id that was not stored beside the document. */
export function citedItem(id: string, refs: CitedRefs): CitedItem | null {
  const k = known(refs).ids.get(id.toLowerCase());
  if (!k) return null;
  const noun = NOUN[k.kind][0];
  const label = `${noun[0]!.toUpperCase()}${noun.slice(1)} ${k.n}`;
  if (k.kind === "statement") {
    const e = (refs.evidence ?? []).find((x) => x.id === k.id)!;
    const quote = plainQuote(e.quote);
    const said = quote ? `“${cut(quote, 220)}”` : e.wants ? `Wants: ${cut(e.wants, 200)}` : "The words quoted are page code and are not shown";
    const tail = [e.speaker ? cut(e.speaker, 80) : "", hostOf(e.url), /^\d{4}-\d{2}-\d{2}/.test(e.observed ?? "") ? `said or last seen ${e.observed.slice(0, 10)}` : ""].filter(Boolean);
    return { id: k.id, kind: k.kind, label, line: [said, ...tail].join(" · "), url: web(e.url) };
  }
  if (k.kind === "search") {
    const s = (refs.search ?? []).find((x) => x.id === k.id)!;
    const figures = [
      figure(s.impressions) !== null ? `shown ${figure(s.impressions)} times` : "",
      figure(s.clicks) !== null ? `clicked ${figure(s.clicks)} times` : "",
      figure(s.position, 1) !== null ? `average position ${figure(s.position, 1)}` : "",
    ].filter(Boolean);
    return { id: k.id, kind: k.kind, label, line: `People search for “${cut(s.query, 120)}”${figures.length ? `: ${figures.join(", ")}` : ""}${s.source ? ` (${s.source})` : ""}`, url: web(s.page) };
  }
  const f = (refs.facts ?? []).find((x) => x.id === k.id)!;
  const source = web(f.source);
  return { id: k.id, kind: k.kind, label, line: `${cut(String(f.statement ?? "").trim(), 320)}${source ? ` (checked against ${hostOf(source)})` : ""}`, url: source };
}

export const citedItems = (texts: ReadonlyArray<string | null | undefined>, refs: CitedRefs): CitedItem[] =>
  citedIds(texts, refs).map((id) => citedItem(id, refs)).filter((x): x is CitedItem => !!x);

/** Fields that hold an id, a key, an address or a search as typed: never wording. */
const NOT_WORDING: ReadonlySet<string> = new Set(["id", "key", "audienceId", "themeId", "evidenceIds", "factIds", "url", "page", "source", "query", "channel", "form", "product", "status", "state"]);

/** Every piece of wording in a stored document, in a reader's words. Ids, keys, addresses and searches are left as they are. */
export function citedWording<T>(v: T, refs: CitedRefs): T {
  if (typeof v === "string") return citedText(v, refs) as unknown as T;
  if (Array.isArray(v)) return v.map((x) => citedWording(x, refs)) as unknown as T;
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, NOT_WORDING.has(k) ? x : citedWording(x, refs)])) as T;
  return v;
}

/** Every string in a stored document, for finding what it cites. */
export function wordingOf(v: unknown, out: string[] = []): string[] {
  if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) for (const x of v) wordingOf(x, out);
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) if (!NOT_WORDING.has(k)) wordingOf(x, out);
  return out;
}
