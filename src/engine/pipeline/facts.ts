/**
 * The facts ledger, staff-recorded part (brief, "Persistent data": "Prefer first-party records and approved facts over
 * model memory. Keep source URL or record ID, supporting excerpt, date, permissions, freshness and claim scope";
 * "Changed facts invalidate dependent outputs").
 *
 * Authorized staff (the owner and instruction editors, on the dashboard) record a claim or an event with the public
 * page it comes from and an excerpt they copied from that page. The record starts unverified and nothing uses it:
 * the copywriter, the claims checks and the events source read verified facts only, so a statement or an event rumour
 * the page does not confirm triggers nothing. The `fact_verify` job reads the page through the provider registry's
 * public page read (robots.txt and public-address rules honoured) and marks the fact verified only when the excerpt,
 * and for an event its title as well, appears on the page. It reads the page again after the recorded re-verification
 * interval (`facts.reverify_hours`); a readable page that no longer shows it makes the fact unverified at once, and
 * dispatch then holds every unsent action whose copy cites it (asset_versions.claims, rechecked at every dispatch and
 * retry). A page that cannot be read now is a transient failure: the status stays as it is and the read is retried
 * through the job's normal backoff.
 *
 * Only staff-recorded facts (a source entry with `recordedBy`) are read by this job; every other fact row is left
 * alone. Staff never mark a fact verified: the database refuses it for the web role (migration 0022).
 */
import type pg from "pg";
import { z } from "zod";
import type { Handler, JobCtx } from "../runner";
import { envClass } from "../deps";
import { all, one } from "../../db/pool";
import { loadChoices, numOrNull } from "../choices";
import { enqueue } from "../jobs";
import { PRODUCTS } from "../../core/types";
import { canonicalJson } from "../../core/canonical";
import { isLegiitUrl, urlRefusal } from "../../legiit/crawl";
import type { DiscoveryItem } from "../../providers/types";

export const FACT_VERIFY = "fact_verify";
export const PAGE_READ = "web.page.fetch";
/** Legiit's own pages as a signed-out visitor sees them: most are filled in by the browser (plan section 2). */
export const PAGE_RENDER = "legiit.pages.render";
const HOUR = 3_600_000;
const AUDIT_ACTOR = `job:${FACT_VERIFY}`;

// ---------------------------------------------------------------------------------------------
// Recording
// ---------------------------------------------------------------------------------------------

export class InvalidFactInput extends Error {}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const FACT_KEY = /^(claim|event)\.[a-z0-9]+(?:-[a-z0-9]+)*$/;

const SourceUrl = z
  .string()
  .trim()
  .max(2000)
  .superRefine((u, ctx) => {
    const why = urlRefusal(u);
    if (why) ctx.addIssue({ code: "custom", message: `the source must be a public web page address (${why})` });
  });
const Excerpt = z.string().trim().min(1, "copy an excerpt from the source page").max(2000);
const Key = z.string().trim().max(120).optional();

export const FactInputZ = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("claim"), key: Key, statement: z.string().trim().min(1, "state the claim").max(1000), sourceUrl: SourceUrl, excerpt: Excerpt }),
  z.object({
    kind: z.literal("event"),
    key: Key,
    title: z.string().trim().min(1, "give the event's title as the page shows it").max(300),
    // ISO 8601 with its offset or Z: the start is a moment, never a local time whose zone is guessed.
    startsAt: z.string().trim().pipe(z.iso.datetime({ offset: true, message: "write the start as ISO 8601 with its offset or Z, for example 2027-03-04T17:00:00Z" })),
    sourceUrl: SourceUrl,
    excerpt: Excerpt,
    products: z.array(z.enum(PRODUCTS)).max(PRODUCTS.length).default([]),
    speakerChris: z.boolean().default(false),
    // The email audience the invitations go to, named by the person recording it; without one the event is only posted.
    audience: z.string().trim().regex(/^[a-z0-9][a-z0-9_-]{0,62}$/, "an audience id is lower-case letters, digits, _ or -").optional(),
  }),
]);
export type FactInput = z.output<typeof FactInputZ>;

/** A key from text: lower-case letters and digits joined by hyphens, at most 60 characters, cut at a word. */
export function slugify(text: string): string {
  let s = text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (s.length > 60) {
    const cut = s.slice(0, 61);
    s = cut.includes("-") ? cut.slice(0, cut.lastIndexOf("-")) : s.slice(0, 60);
  }
  return s;
}

/** The fact's key: the one given (`claim.x`, `event.x` or the bare slug), or one made from its text (an event's with its date). */
export function factKey(v: FactInput): string {
  if (v.key) {
    const k = v.key.toLowerCase();
    const m = /^(claim|event)\.(.*)$/.exec(k);
    if (m && m[1] !== v.kind) throw new InvalidFactInput(`key: a ${v.kind} is recorded under ${v.kind}.<name>, not ${m[1]}.<name>`);
    const slug = m ? m[2]! : k;
    if (!SLUG.test(slug) || slug.length > 100) throw new InvalidFactInput("key: lower-case letters and digits joined by hyphens, for example claim.orders-since-2018");
    return `${v.kind}.${slug}`;
  }
  const slug = v.kind === "claim" ? slugify(v.statement) : [slugify(v.title), v.startsAt.slice(0, 10)].filter(Boolean).join("-");
  if (!slug || (v.kind === "event" && !slugify(v.title))) throw new InvalidFactInput("key: the text has no letters or digits to make a key from; give one");
  return `${v.kind}.${slug}`;
}

export function parseFactInput(input: unknown): FactInput {
  const r = FactInputZ.safeParse(input);
  if (!r.success) throw new InvalidFactInput(r.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; "));
  return r.data;
}

/** What the fact says, as readers find it (the copywriter reads `statement` and `source`; the events source the rest). */
export function factValue(v: FactInput): Record<string, unknown> {
  if (v.kind === "claim") return { statement: v.statement, excerpt: v.excerpt, source: v.sourceUrl };
  // No stored statement: writers get one made in code from the title, the start in words (UTC) and the page
  // (claims.ts factStatement), so no ISO digits reach copy.
  return { title: v.title, startsAt: v.startsAt, url: v.sourceUrl, products: [...new Set(v.products)], speakerChris: v.speakerChris, excerpt: v.excerpt, source: v.sourceUrl, ...(v.audience ? { audience: v.audience } : {}) };
}

export interface FactSource {
  url: string;
  excerpt: string;
  recordedBy: string;
  recordedAt: string;
  /** When the current value was first recorded (unchanged when the same value is recorded again). */
  valueSince?: string;
  /** Last time the page answered (read, or answered that it has no such page). */
  readAt?: string;
  finalUrl?: string;
}

const sourceOf = (row: { sources?: unknown }): FactSource | null => {
  const s = Array.isArray(row.sources) ? row.sources[0] : null;
  return s && typeof s === "object" && typeof (s as FactSource).recordedBy === "string" && typeof (s as FactSource).url === "string" ? (s as FactSource) : null;
};

/**
 * Record a claim or an event as unverified and queue its verification. Recording an existing key again replaces its
 * value and sends it back to unverified. A fact that came from another source (no `recordedBy`) is not recorded over.
 * Under the web role the database stamps who recorded it and when, whatever the caller sent.
 */
export async function recordFact(c: pg.PoolClient, input: unknown, by: { recordedBy: string; now: Date }): Promise<{ key: string; status: "unverified"; replaced: boolean }> {
  const v = parseFactInput(input);
  if (v.kind === "event" && v.audience && !(await one(c, `select 1 from ov.audiences where id = $1 and cardinality(lists) > 0`, [v.audience]))) {
    throw new InvalidFactInput(`audience: ${v.audience} is not an email audience named in an account's grant`);
  }
  const key = factKey(v);
  const value = factValue(v);
  const existing = await one(c, `select key, value, sources from ov.facts where key = $1 for update`, [key]);
  const prior = existing ? sourceOf(existing) : null;
  if (existing && !prior) throw new InvalidFactInput(`${key} comes from another source and is not recorded over from the dashboard`);
  const at = by.now.toISOString();
  const sameValue = !!existing && canonicalJson(existing.value) === canonicalJson(value);
  const source: FactSource = { url: v.sourceUrl, excerpt: v.excerpt, recordedBy: by.recordedBy, recordedAt: at, valueSince: sameValue ? (prior!.valueSince ?? prior!.recordedAt) : at };
  const note = "Recorded; its source page has not been read yet. Nothing uses it until the page shows the excerpt.";
  const row = existing
    ? await one(c, `update ov.facts set value = $2, status = 'unverified', sources = $3, verified_at = null, note = $4 where key = $1 returning sources`, [key, JSON.stringify(value), JSON.stringify([source]), note])
    : await one(c, `insert into ov.facts (key, value, status, sources, verified_at, note) values ($1, $2, 'unverified', $3, null, $4) returning sources`, [key, JSON.stringify(value), JSON.stringify([source]), note]);
  const recordedAt = sourceOf(row!)?.recordedAt ?? at;
  await enqueue(c, { key: `${FACT_VERIFY}:record:${key}:${recordedAt}`, class: FACT_VERIFY, payload: { key, via: "recorded" }, dueAt: by.now, fairnessKey: FACT_VERIFY });
  return { key, status: "unverified", replaced: !!existing };
}

// ---------------------------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------------------------

const REPLACEMENTS: Array<[RegExp, string]> = [
  [/[\u2018\u2019\u201A\u201B\u2032\u02BC]/g, "'"],
  [/[\u201C\u201D\u201E\u201F\u2033\u00AB\u00BB]/g, '"'],
  [/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212\uFE58\uFE63\uFF0D]/g, "-"],
  [/\u00AD|\u200B|\u200C|\u200D|\u2060|\uFEFF/g, ""], // soft hyphen and zero-width characters
];

/** Text as compared: compatibility forms folded, curly quotes and dashes made plain, lower case, whitespace collapsed. */
export function normalizeForMatch(s: string): string {
  let t = s.normalize("NFKC");
  for (const [re, to] of REPLACEMENTS) t = t.replace(re, to);
  return t.toLowerCase().replace(/\s+/g, " ").trim();
}

const WORD = /[\p{L}\p{N}]/u;

/**
 * Whether the page shows the excerpt, after normalizing both. The match must start and end at word boundaries, so a
 * shorter name or number inside a longer one ("Chris Burr" in "Chris Burroughs", "10:00" in "110:00") is not a match.
 */
export function pageShows(pageText: string, excerpt: string): boolean {
  const p = normalizeForMatch(pageText);
  const e = normalizeForMatch(excerpt);
  if (!e) return false;
  const edgeStart = WORD.test(e[0]!);
  const edgeEnd = WORD.test(e[e.length - 1]!);
  for (let i = p.indexOf(e); i >= 0; i = p.indexOf(e, i + 1)) {
    const before = i > 0 ? p[i - 1]! : "";
    const after = p[i + e.length] ?? "";
    if ((!edgeStart || !WORD.test(before)) && (!edgeEnd || !WORD.test(after))) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------------------------
// Verification job
// ---------------------------------------------------------------------------------------------

export type PageRead =
  | { kind: "page"; finalUrl: string; text: string; title: string; truncated: boolean }
  /** The site answered, and there is nothing to check the excerpt against (no such page, or not a web page). */
  | { kind: "no_page"; why: string }
  /** Nothing could be read now (network, server error, rate limit, robots.txt, refused address): transient. */
  | { kind: "unreadable"; why: string };

/** A page the public fetcher skipped: a definite answer only when the site says the page does not exist or is not HTML. */
export function skippedRead(reason: string): PageRead {
  if (/^HTTP (404|410)\b/.test(reason)) return { kind: "no_page", why: `the source page answered ${reason}: there is no such page` };
  if (/^not an HTML page\b/.test(reason)) return { kind: "no_page", why: `the source is ${reason}, so the excerpt cannot be found on it` };
  return { kind: "unreadable", why: reason };
}

type ReadOp = NonNullable<ReturnType<JobCtx["deps"]["providers"]["op"]>>;

async function readPage(ctx: JobCtx, op: ReadOp, url: string): Promise<PageRead> {
  ctx.usage.providerCalls++;
  let res: Awaited<ReturnType<NonNullable<ReadOp["adapter"]["read"]>>>;
  try {
    res = await op.adapter.read!(ctx.deps.providerCtx, { operation: PAGE_READ, accountId: null, externalAccountId: null, cursor: {}, params: { urls: [url] } });
  } catch (e) {
    return { kind: "unreadable", why: (e as Error).message.slice(0, 300) };
  }
  const item = (res.items as DiscoveryItem[]).find((i) => i.url === url);
  if (item) {
    const m = item.meta ?? {};
    return { kind: "page", finalUrl: typeof m.finalUrl === "string" ? m.finalUrl : url, text: String(item.text ?? ""), title: typeof m.title === "string" ? m.title : "", truncated: m.truncated === true };
  }
  const skipped = (Array.isArray(res.cursor?.skipped) ? res.cursor.skipped : []) as Array<{ url: string; reason: string }>;
  const s = skipped.find((x) => x.url === url);
  if (s) return skippedRead(String(s.reason));
  const errors = (Array.isArray(res.cursor?.errors) ? res.cursor.errors : []) as Array<{ url: string; failure: string }>;
  const e = errors.find((x) => x.url === url);
  return { kind: "unreadable", why: e ? String(e.failure) : "the page read returned nothing for this address" };
}

/** Legiit's own page read in a browser, for a fact its plain HTML does not show. Null when this read cannot be made. */
async function renderPage(ctx: JobCtx, url: string): Promise<PageRead | null> {
  if (!isLegiitUrl(url)) return null;
  const op = ctx.deps.providers.op(PAGE_RENDER);
  if (!op?.adapter.read) return null;
  ctx.usage.providerCalls++;
  try {
    const res = await op.adapter.read(ctx.deps.providerCtx, { operation: PAGE_RENDER, accountId: null, externalAccountId: null, cursor: {}, params: { urls: [url] } });
    const item = (res.items as DiscoveryItem[]).find((i) => i.url === url);
    const m = (item?.meta ?? {}) as Record<string, unknown>;
    const text = [m.mainOffer, m.mainText].filter((x): x is string => typeof x === "string").join("\n");
    if (!item || !text.trim()) return { kind: "unreadable", why: "the page could not be rendered" };
    if (m.soft404 === true) return { kind: "no_page", why: "the source page is Legiit's not-found page" };
    return { kind: "page", finalUrl: typeof m.finalUrl === "string" ? m.finalUrl : url, text, title: typeof m.title === "string" ? m.title : "", truncated: String(m.mainText ?? "").length >= 2000 };
  } catch (e) {
    return { kind: "unreadable", why: (e as Error).message.slice(0, 300) };
  }
}

export type Judgement = { status: "verified" | "unverified"; note: string; finalUrl: string | null } | { status: null; note: string };

/** What a reading of the source page says about one fact. */
export function judge(fact: { key: string; value: any; status: string }, src: Pick<FactSource, "url" | "excerpt">, read: PageRead, now: Date): Judgement {
  const at = now.toISOString();
  if (read.kind === "unreadable") return { status: null, note: `The source page could not be read at ${at} (${read.why}); the status stays ${fact.status} and the read is retried.` };
  if (read.kind === "no_page") return { status: "unverified", note: `Not confirmed at ${at}: ${read.why}.`, finalUrl: null };
  const isEvent = fact.key.startsWith("event.");
  const title = isEvent ? String(fact.value?.title ?? "") : "";
  const missing: string[] = [];
  if (!pageShows(read.text, src.excerpt)) missing.push("the excerpt");
  if (isEvent && !(title && (pageShows(read.text, title) || pageShows(read.title, title)))) missing.push(`the event title "${title}"`);
  const where = read.finalUrl === src.url ? read.finalUrl : `${read.finalUrl} (redirected from ${src.url})`;
  if (!missing.length) return { status: "verified", note: `Confirmed at ${at}: ${isEvent ? "the excerpt and the event title appear" : "the excerpt appears"} on ${where}.`, finalUrl: read.finalUrl };
  const cut = read.truncated ? " in the part that was read (the page is larger than the read limit)" : "";
  return { status: "unverified", note: `Not confirmed at ${at}: ${where} does not show ${missing.join(" or ")}${cut}.`, finalUrl: read.finalUrl };
}

const STAFF_FACTS = `select key, value, status, sources, verified_at, note from ov.facts where status in ('unverified', 'verified') and sources->0 ? 'recordedBy' order by key`;

const hostOf = (u: string): string => {
  try {
    return new URL(u).hostname.toLowerCase();
  } catch {
    return "";
  }
};

/**
 * Reads the source page of every staff-recorded fact that is due: never read since it was recorded, or last read
 * longer ago than its recorded re-verification interval (`facts.reverify_hours`, per source host or global). With no
 * interval recorded, a fact is read once when it is recorded and never again on an assumed schedule. The job then
 * queues itself for the next fact that falls due, so no fixed sweep cadence is needed.
 */
export const factVerifyHandler: Handler = async (ctx) => {
  const { deps } = ctx;
  const now = deps.clock.now();
  const env = envClass(deps);
  const { rows, choices } = await ctx.tx("ov_app", async (c) => ({ rows: await all(c, STAFF_FACTS), choices: await loadChoices(c) }));
  const intervalHours = (url: string) => numOrNull(choices, "facts.reverify_hours", [`host:${hostOf(url)}`], now, env);
  const due = rows.filter((r) => {
    const s = sourceOf(r)!;
    if (!s.readAt) return true;
    const h = intervalHours(s.url);
    return h !== null && Date.parse(s.readAt) + h * HOUR <= now.getTime();
  });
  const op = deps.providers.op(PAGE_READ);
  if (due.length && !op?.adapter.read) return { kind: "done", result: { skipped: `${PAGE_READ} not registered`, due: due.length } };

  const reads = new Map<string, PageRead>();
  for (const r of due) {
    const url = sourceOf(r)!.url;
    if (!reads.has(url)) reads.set(url, await readPage(ctx, op!, url));
  }
  const rendered = new Map<string, PageRead | null>();
  const unreadable = new Map<string, string>();
  const changed: Array<{ key: string; from: string; to: string }> = [];
  for (const r of due) {
    const src = sourceOf(r)!;
    let read = reads.get(src.url)!;
    let j = judge(r, src, read, now);
    // A page of Legiit's whose plain HTML does not show the excerpt is read as a visitor sees it before that counts.
    if (j.status === "unverified" && read.kind === "page") {
      if (!rendered.has(src.url)) rendered.set(src.url, await renderPage(ctx, src.url));
      const seen = rendered.get(src.url);
      if (seen) j = judge(r, src, (read = seen), now);
    }
    await ctx.tx("ov_app", async (c) => {
      const cur = await one(c, `select status, sources from ov.facts where key = $1 for update`, [r.key]);
      // Recorded again since this run read it: the new record has its own verification.
      if (!cur || sourceOf(cur)?.recordedAt !== src.recordedAt) return;
      if (j.status === null) {
        unreadable.set(r.key, `${src.url}: ${read.kind === "unreadable" ? read.why : ""}`);
        await c.query(`update ov.facts set note = $2 where key = $1`, [r.key, j.note]);
        return;
      }
      const readings = { readAt: now.toISOString(), ...(j.finalUrl ? { finalUrl: j.finalUrl } : {}) };
      if (j.status === "verified") {
        await c.query(`update ov.facts set status = 'verified', verified_at = $2, note = $3, sources = jsonb_set(sources, '{0}', (sources->0) || $4::jsonb) where key = $1`, [r.key, now, j.note, JSON.stringify(readings)]);
      } else {
        // The last verification time stays as it was: it says when the page last confirmed the fact.
        await c.query(`update ov.facts set status = 'unverified', note = $2, sources = jsonb_set(sources, '{0}', (sources->0) - 'finalUrl' || $3::jsonb) where key = $1`, [r.key, j.note, JSON.stringify(readings)]);
      }
      if (cur.status !== j.status) {
        changed.push({ key: r.key, from: cur.status, to: j.status });
        await c.query(`insert into ov.audit_log (actor, action, subject, detail) values ($1, $2, $3, $4)`, [AUDIT_ACTOR, `fact.${j.status}`, r.key, { from: cur.status, to: j.status, url: src.url, finalUrl: j.finalUrl, note: j.note, job: ctx.job.key }]);
      }
    });
  }

  // The next run: when the next staff-recorded fact falls due. A fact whose page could not be read is retried by this
  // job's backoff; should every retry fail, it is read again one interval from now.
  const next = await ctx.tx("ov_app", async (c) => {
    let at: number | null = null;
    for (const r of await all(c, STAFF_FACTS)) {
      const s = sourceOf(r)!;
      const h = intervalHours(s.url);
      if (h === null) continue;
      const from = unreadable.has(r.key) ? now.getTime() : s.readAt ? Date.parse(s.readAt) : null;
      if (from === null) continue; // never read: its own record queued its first read
      const t = from + h * HOUR;
      if (t > now.getTime() && (at === null || t < at)) at = t;
    }
    if (at === null) return null;
    const dueAt = new Date(at);
    await enqueue(c, { key: `${FACT_VERIFY}:${dueAt.toISOString()}`, class: FACT_VERIFY, payload: { via: "due" }, dueAt, fairnessKey: FACT_VERIFY });
    return dueAt.toISOString();
  });

  if (unreadable.size) throw new Error(`source page could not be read: ${[...unreadable.values()].join("; ")}`.slice(0, 1500));
  return { kind: "done", result: { due: due.length, pagesRead: reads.size, changed, next } };
};
