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

const NUMBERS = String.raw`(\d{1,4}(?:(?:\s*,\s*(?:and\s+|or\s+)?|\s+(?:and|or|to|through)\s+|\s*&\s*|\s*\u2013\s*)\d{1,4})*)`;
const WORDS: ReadonlyArray<readonly [CiteKind, RegExp]> = [
  ["statement", new RegExp(String.raw`\bstatements?\s+${NUMBERS}`, "gi")],
  ["search", new RegExp(String.raw`\bsearch figures?\s+${NUMBERS}`, "gi")],
  ["fact", new RegExp(String.raw`\bfacts?\s+${NUMBERS}`, "gi")],
];

/**
 * The other way round, for wording a person typed while reading a reader's words: "statement 7" becomes e7 again and
 * "search figures 1 and 2" s1 and s2, so the sentence still leads to what it cites. Only a number that stands for an
 * item stored beside the document is touched; any other wording stays as typed.
 */
export function uncite(text: string | null | undefined, refs: CitedRefs): string {
  const t = text ?? "";
  const c = known(refs);
  if (!c.ids.size || !t) return t;
  const idOf = new Map([...c.ids.values()].map((k) => [`${k.kind}:${k.n}`, k.id]));
  let out = t;
  for (const [kind, re] of WORDS) {
    out = out.replace(re, (whole: string, numbers: string) => {
      const ids = numbers.replace(/\d{1,4}/g, (n) => idOf.get(`${kind}:${Number(n)}`) ?? n);
      return ids === numbers ? whole : ids;
    });
  }
  return out;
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

/** Every piece of wording in a stored document, changed by `f`. Ids, keys, addresses and searches are left as they are. */
export function mapWording<T>(v: T, f: (text: string) => string): T {
  if (typeof v === "string") return f(v) as unknown as T;
  if (Array.isArray(v)) return v.map((x) => mapWording(x, f)) as unknown as T;
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, NOT_WORDING.has(k) ? x : mapWording(x, f)])) as T;
  return v;
}

/** Every piece of wording in a stored document, in a reader's words. Ids, keys, addresses and searches are left as they are. */
export const citedWording = <T>(v: T, refs: CitedRefs): T => mapWording(v, (text) => citedText(text, refs));

/** Every string in a stored document, for finding what it cites. */
export function wordingOf(v: unknown, out: string[] = []): string[] {
  if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) for (const x of v) wordingOf(x, out);
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) if (!NOT_WORDING.has(k)) wordingOf(x, out);
  return out;
}

/**
 * The id the same item has in another document's list, or null when that list does not hold it: a statement by the
 * finding it was read from, a search figure by its query and page, a fact by its key (else its statement).
 */
function counterpart(k: Known, from: CitedRefs, to: CitedRefs): string | null {
  if (k.kind === "statement") {
    const e = (from.evidence ?? []).find((x) => x.id === k.id);
    return (e?.findingId ? (to.evidence ?? []).find((x) => x.findingId === e.findingId)?.id : null) ?? null;
  }
  if (k.kind === "search") {
    const s = (from.search ?? []).find((x) => x.id === k.id);
    return (s ? (to.search ?? []).find((x) => x.query === s.query && (x.page ?? null) === (s.page ?? null))?.id : null) ?? null;
  }
  const f = (from.facts ?? []).find((x) => x.id === k.id);
  return (f ? (to.facts ?? []).find((x) => (f.key ? x.key === f.key : x.statement === f.statement))?.id : null) ?? null;
}

/** Where an item is numbered when a text names it outside its own document. */
export const IN_STRATEGY = "in the strategy";

/**
 * A wording written against one document's list, carried over to another's.
 *
 * A strategy and each campaign plan are given their own lists, numbered on their own: the forum request the strategy
 * knows as e7 is e1 to the planner. Text that moves from one to the other (the strategy's reason for a campaign, shown
 * on the campaign's page or handed to the planner and the writers) keeps its ids, and read against the other list "e7"
 * is another statement altogether. Here each id is replaced by the id the same item has in the other list, so the text
 * can be read with that list. An item the other list does not hold is named in words with where it is numbered
 * ("statement 7 in the strategy"), so it can never be taken for the other list's item of that number. A range
 * ("e13 to e16") is written out, because its items need not follow one another in the other list.
 */
export function carriedCites(text: string | null | undefined, from: CitedRefs, to: CitedRefs, where: string = IN_STRATEGY): string {
  const c = known(from);
  const given = text ?? "";
  if (!c.token || !given) return given;
  const t = c.hyphen ? given.replace(c.hyphen, "$1\u2013") : given;
  const capital = (s: string) => `${s[0]!.toUpperCase()}${s.slice(1)}`;
  let out = "";
  let at = 0;
  for (const r of runsOf(t, c)) {
    const kind = r.hits[0]!.k.kind;
    const start = r.hits[0]!.at;
    const ranged = r.gaps.some((g) => RANGE.test(g));
    // Every item the run cites, in order; the items inside a range are written out.
    const items: Known[] = [];
    r.hits.forEach((h, i) => {
      items.push(h.k);
      const next = r.hits[i + 1];
      if (!next || !RANGE.test(r.gaps[i]!)) return;
      const [lo, hi] = [Math.min(h.k.n, next.k.n), Math.max(h.k.n, next.k.n)];
      items.push(...[...c.ids.values()].filter((k) => k.kind === kind && k.n > lo && k.n < hi).sort((a, b) => a.n - b.n));
    });
    const there = items.map((k) => counterpart(k, from, to));
    // Where words take the id's place, the role's own word for the item right before it is dropped, as on the screens.
    const own = there[0] === null ? OWN_WORD[kind]?.exec(t.slice(at, start)) : null;
    out += t.slice(at, own ? start - own[0].length : start);
    const named = (n: string, plural: boolean) => {
      const noun = NAMED[kind].test(out) ? "" : NOUN[kind][plural ? 1 : 0];
      return `${noun ? `${startsSentence(out) ? capital(noun) : noun} ` : ""}${n} ${where}`;
    };
    if (there.every((x) => x === null)) {
      // None of them is in the other list: the run is named once, as written, with where it is numbered.
      out += named(r.hits.map((h, i) => `${i > 0 ? r.gaps[i - 1]! : ""}${h.k.n}`).join(""), r.hits.length > 1);
    } else {
      items.forEach((k, i) => {
        if (i > 0) out += ranged ? (i === items.length - 1 ? " and " : ", ") : r.gaps[i - 1]!;
        out += there[i] ?? named(String(k.n), false);
      });
    }
    at = r.hits[r.hits.length - 1]!.end;
  }
  return out + t.slice(at);
}

/** The ids a stored plan lists as what a part of it rests on (evidenceIds, factIds), anywhere in it. */
function listedIds(v: unknown, out: Set<string> = new Set()): Set<string> {
  if (Array.isArray(v)) for (const x of v) listedIds(x, out);
  else if (v && typeof v === "object") {
    for (const [k, x] of Object.entries(v)) {
      if ((k === "evidenceIds" || k === "factIds") && Array.isArray(x)) for (const id of x) out.add(String(id).toLowerCase());
      else listedIds(x, out);
    }
  }
  return out;
}

/** Why the strategy proposed a campaign: as the planner was given it, or as the strategy wrote it with what the strategy cited. */
export interface CampaignReason {
  /** The reason in the plan's own numbering, stored beside the plan when it was written. Absent on plans written before 2026-12-26. */
  given?: string | null;
  /** The strategy's own sentence, citing the strategy's list. */
  raw?: string | null;
  /** What that strategy was given to cite. */
  refs?: CitedRefs | null;
}

/**
 * A campaign's plan and the reason its strategy gave for it, read on one page under one numbering: the plan's.
 *
 * With no plan there is nothing to collide with, and the reason is read as the strategy wrote it. With a plan, the
 * reason is read in the plan's numbering: as the planner was given it where that is on record, otherwise carried over
 * here, so the forum request reads "statement 1" in the reason as it does in the plan.
 *
 * Until 2026-12-26 the planner was handed the reason with the strategy's ids in it, and such a plan may name one of
 * them ("the strategy text cites the forum request as e7"). That id is the strategy's, not the plan's own e7: it is one
 * the reason uses, that stands for another item in the plan's list, and that the plan's own lists of what it rests on
 * never use. It is shown as the strategy's ("statement 7 in the strategy") and is not listed among what the plan
 * cites. A plan has no such list for search figures, so a search id in a plan is always read as the plan's own. A plan
 * whose planner was given the reason in its own numbering never saw a foreign id, and every id in it is its own.
 */
export function campaignWording<T>(plan: T | null, planRefs: CitedRefs, reason: CampaignReason, where: string = IN_STRATEGY): { plan: T | null; cited: CitedItem[]; reason: string } {
  const from = reason.refs ?? {};
  if (!plan) return { plan: null, cited: [], reason: citedText(reason.raw, from) };
  if (typeof reason.given === "string") return { plan: citedWording(plan, planRefs), cited: citedItems(wordingOf(plan), planRefs), reason: citedText(reason.given, planRefs) };
  const mine = known(planRefs);
  const listed = listedIds(plan);
  const quoted = citedIds([reason.raw], from).filter((id) => {
    const k = known(from).ids.get(id.toLowerCase())!;
    const own = mine.ids.get(id.toLowerCase());
    return k.kind !== "search" && !!own && counterpart(k, from, planRefs) !== own.id && !listed.has(id.toLowerCase());
  });
  const theirs: CitedRefs = { evidence: (from.evidence ?? []).filter((x) => quoted.includes(x.id)), facts: (from.facts ?? []).filter((x) => quoted.includes(x.id)) };
  const read = quoted.length ? mapWording(plan, (text) => carriedCites(text, theirs, {}, where)) : plan;
  return { plan: citedWording(read, planRefs), cited: citedItems(wordingOf(read), planRefs), reason: citedText(carriedCites(reason.raw, from, planRefs, where), planRefs) };
}
