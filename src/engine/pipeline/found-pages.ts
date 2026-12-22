/**
 * Pages discovery finds by itself (OD-24: listening and discovery run wherever an API or public source gives access).
 *
 * Staff lists stay optional direction. The page readers (web.prospects, podcast.shows, events.speaking) also read the
 * pages that what discovery already reads points to, so new pages keep entering with every list empty:
 * - the answer panel: the pages an answer engine cites or consults for each buyer question the panel asks (questions
 *   come from Legiit's verified categories, so they need no staff input either);
 * - general web search: the pages it returns for each lane's queries (families/search-plan.ts);
 * - prospect pages: a page that invites podcast guests or speakers in its own words goes on to the show and event
 *   readers.
 * Each page is queued once per reader (normalised URL, unique per reader), read once through the public fetcher
 * (robots.txt honoured, public addresses only) and qualified from its own words (sources.ts foundPageRelevance). A page
 * a staff list already gives the reader is not queued. Legiit's own pages are not prospects, and pages on the networks
 * Overvoid reads through their APIs (whose terms govern automated access) are never fetched as public pages.
 *
 * How many found pages a reader fetches per run is the recorded choice `discovery.max_new_pages_per_run` (choice-seed.ts,
 * sized so a run fits the job's maximum duration); without a record none is fetched. A transient read failure is
 * tried again at the reader's next run, up to the recorded attempt limit for discovery (`jobs.max_attempts`).
 */
import type pg from "pg";
import { all } from "../../db/pool";
import { urlRefusal } from "../../legiit/crawl";
import { foundPageRelevance } from "../../families/sources";
import { sourceKindById } from "../../families/registry";
import type { SourceKindDef } from "../../families/types";
import type { DiscoveryItem, ProviderAdapter, ProviderContext } from "../../providers/types";
import type { ChoiceKey, ChoiceReader } from "../../core/operating-choices";
import { numOrNull } from "../choices";

/**
 * Hosts whose pages are not prospects: Legiit's own (and its old hosts), and the networks Overvoid reads only through
 * their APIs under their own terms (a post there is listened to through the network's API, never fetched as a page).
 */
const NOT_A_PROSPECT_HOST = /(?:^|\.)(?:legiit(?:leads)?\.[a-z]+|reddit\.com|redd\.it|x\.com|twitter\.com|t\.co|youtube\.com|youtu\.be|bsky\.app|facebook\.com|fb\.com|instagram\.com|linkedin\.com|lnkd\.in|tiktok\.com|pinterest\.com|threads\.net)$/i;

/** The page a found URL stands for: http(s) on a public address, without its fragment or utm_* tracking parameters
 * (answer engines add them to cited links), or null when it is not a page a reader may fetch as a prospect. */
export function normalizePageUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (urlRefusal(u.toString())) return null;
  if (NOT_A_PROSPECT_HOST.test(u.hostname.replace(/\.$/, ""))) return null;
  u.hash = "";
  const tracking = Array.from(u.searchParams.keys()).filter((k) => /^utm_/i.test(k));
  for (const k of tracking) u.searchParams.delete(k);
  // A search result can point into the middle of a discussion. The thread itself (a Discourse topic without its post
  // number or page) is one page however many of its posts are found; a member's profile is nobody asking for anything.
  const thread = /^(\/t\/[^/]+\/\d+)(?:\/\d+)?\/?$/.exec(u.pathname);
  if (thread) {
    u.pathname = thread[1]!;
    u.searchParams.delete("page");
  }
  if (/^\/u\/[^/]+\/?$/.test(u.pathname)) return null;
  return u.toString();
}

/**
 * Queue, for every reader of the kind each lead names, the pages new readings point to. Returns how many were queued.
 * A page already queued for that reader, or on its staff list, is not queued again.
 */
export async function queueFoundPages(c: pg.PoolClient, origin: { id: string; kind: SourceKindDef }, fresh: Array<{ id: string; item: DiscoveryItem }>, now: Date, evidenceClass: string): Promise<number> {
  if (!origin.kind.pages) return 0;
  const leads = fresh.flatMap(({ id, item }) => origin.kind.pages!(item).map((l) => ({ ...l, url: normalizePageUrl(l.url), signalId: id })));
  // Only to kinds that read found pages (a lead for any other kind would never be read).
  const wanted = leads.filter((l): l is typeof l & { url: string } => !!l.url && !!sourceKindById(l.for)?.readsFoundPages);
  if (!wanted.length) return 0;
  const readers = await all(c, `select id, kind, config from ov.sources where kind = any($1)`, [[...new Set(wanted.map((l) => l.for))]]);
  let queued = 0;
  for (const r of readers) {
    const listed = new Set(((Array.isArray(r.config?.urls) ? r.config.urls : []) as unknown[]).map(normalizePageUrl).filter(Boolean));
    for (const l of wanted) {
      if (l.for !== r.kind || listed.has(l.url)) continue;
      const res = await c.query(
        `insert into ov.found_pages (source_id, url, via, via_source_id, via_signal_id, context, found_at, evidence_class, title, published_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict (source_id, url) do nothing`,
        [r.id, l.url, l.via, origin.id, l.signalId, l.context.slice(0, 300), now, evidenceClass, l.title?.slice(0, 300) ?? null, l.publishedAt ?? null],
      );
      queued += res.rowCount ?? 0;
    }
  }
  return queued;
}

/**
 * How far back the turns between searches are counted: the searches cover discussions active in the last month. Each
 * search a page was found by gets its turn, so a need with many new threads (hiring) does not keep a quieter one (what
 * to work on first, Command Center's) from ever being read.
 */
const TURN_DAYS = 30;

/** A discussion's title that asks for something, and one that sells something. Only the order of reading depends on it. */
export const ASKING_TITLE = String.raw`\?|\y(need(s|ed|ing)?|looking (for|to)|help|advice|recommend(ations?|ed)?|suggestions?|struggl(e|ing)|hir(e|ing)|how (do|can|to|should)|wh(at|ich|y|ere|o)|any(one|body)|should i)\y`;
export const OFFERING_TITLE = String.raw`^\s*\[?(offer|for hire|service)\y|\y(i will|i offer|i('| a)?m offering|we offer|our (service|agency|team)|starting (at|from) \$)`;

interface Waiting {
  id: string;
  url: string;
  via: string;
  via_source_id: string | null;
  via_signal_id: string | null;
  context: string;
  found_at: Date;
  title: string | null;
  published_at: Date | null;
}

/**
 * Read the pages waiting for this reader, the most recently published first (then the longest waiting; a reader
 * of discussions takes those whose title asks for something before the rest, and offers last), the searches they came
 * from taking turns, up to the recorded number per run. Each returned item carries
 * `meta.found` (how and under what words it was found) and `meta.relevance` (the terms in its own words that make it
 * relevant, quoted). Every page read is marked with its outcome, so it is not read again.
 */
export async function readFoundPages(
  tx: <T>(fn: (c: pg.PoolClient) => Promise<T>) => Promise<T>,
  read: NonNullable<ProviderAdapter["read"]>,
  providerCtx: ProviderContext,
  source: { id: string; kind: string; config: Record<string, any>; account_id: string | null },
  kind: SourceKindDef,
  choices: ChoiceReader,
  now: Date,
  env: "production" | "other",
): Promise<{ items: DiscoveryItem[]; read: number }> {
  const perRun = numOrNull(choices, "discovery.max_new_pages_per_run", [`source:${source.id}`, `source_kind:${source.kind}`], now, env);
  if (perRun === null || perRun < 1) return { items: [], read: 0 };
  const maxAttempts = numOrNull(choices, "jobs.max_attempts", ["job_class:discover"], now, env) ?? 1;
  const { waiting, topics } = await tx(async (c) => ({
    waiting: await all<Waiting>(
      c,
      `with p as (
         select id, url, via, via_source_id, via_signal_id, context, found_at, title, published_at,
                case when not $4::boolean then 0 when title ~* $6 then 2 when title ~* $5 then 0 else 1 end as rank
           from ov.found_pages where source_id = $1 and read_at is null and attempts < $2
       ), done as (
         select context, count(*) as n from ov.found_pages where source_id = $1 and read_at > $7 group by context
       ), turns as (
         select p.*, coalesce(done.n, 0) + row_number() over (partition by p.context order by p.rank, p.published_at desc nulls last, p.found_at, p.id) as turn
           from p left join done on done.context is not distinct from p.context
       )
       select id, url, via, via_source_id, via_signal_id, context, found_at, title, published_at from turns
        order by rank = 2, turn, rank, published_at desc nulls last, found_at, id limit $3`,
      [source.id, maxAttempts, Math.floor(perRun), kind.asksFirst === true, ASKING_TITLE, OFFERING_TITLE, new Date(now.getTime() - TURN_DAYS * 86_400_000)],
    ),
    // Legiit's verified top-level categories: what a found page has to be about, in its own words, to be relevant.
    topics: (await all(c, `select value->>'name' as name from ov.facts where key like 'category:%' and status = 'verified' and coalesce(value->>'level', 'category') = 'category' and value->>'name' is not null order by key`)).map((r) => String(r.name)),
  }));
  if (!waiting.length) return { items: [], read: 0 };
  const urls = waiting.map((w) => w.url);
  const choice = (key: ChoiceKey) => numOrNull(choices, key, [`source:${source.id}`], now, env);
  const params = { ...kind.params?.({ config: { ...source.config, urls }, cursor: {}, choice }), urls, maxItems: urls.length };
  let items: DiscoveryItem[] = [];
  let skipped: Array<{ url: string; reason: string }> = [];
  let errors: Array<{ url: string; failure: string }> = [];
  try {
    const res = await read(providerCtx, { operation: kind.operation!, accountId: source.account_id, externalAccountId: null, cursor: {}, params });
    items = res.items as DiscoveryItem[];
    skipped = Array.isArray(res.cursor?.skipped) ? (res.cursor.skipped as typeof skipped) : [];
    errors = Array.isArray(res.cursor?.errors) ? (res.cursor.errors as typeof errors) : [];
  } catch (e) {
    const message = (e as Error).message.slice(0, 300);
    errors = urls.map((url) => ({ url, failure: message }));
  }
  const byUrl = new Map(waiting.map((w) => [w.url, w]));
  const out: DiscoveryItem[] = [];
  for (const it of items) {
    const w = byUrl.get(it.url);
    if (!w) continue;
    out.push({ ...it, meta: { ...it.meta, found: { via: w.via, from: w.via_source_id, signal: w.via_signal_id, context: w.context, foundAt: new Date(w.found_at).toISOString(), title: w.title, publishedAt: w.published_at ? new Date(w.published_at).toISOString() : null }, relevance: foundPageRelevance(it.text, topics) } });
  }
  await tx(async (c) => {
    for (const w of waiting) {
      const error = errors.find((e) => e.url === w.url);
      if (error) {
        await c.query(`update ov.found_pages set attempts = attempts + 1, outcome = $2 where id = $1`, [w.id, `error: ${String(error.failure).slice(0, 300)}`]);
        continue;
      }
      const skip = skipped.find((s) => s.url === w.url);
      const outcome = out.some((it) => it.url === w.url) ? "read" : skip ? `skipped: ${String(skip.reason).slice(0, 300)}` : "nothing returned";
      await c.query(`update ov.found_pages set read_at = $2, outcome = $3 where id = $1`, [w.id, now, outcome]);
    }
  });
  return { items: out, read: waiting.length };
}
