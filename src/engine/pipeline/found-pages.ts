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
 *
 * Pages found do not wait for the reader's own schedule (continueFoundPages): the reader starts on them at the next
 * pulse and goes on, one run of that same size after another, until none is left. The reader's interval says how often
 * it looks at its own list; a page already found is work already there. Measured in production on 2026-12-25, before
 * this: one reader was found 175 pages in a day and read 88 (four an hour), 260 were waiting and the number grew, and
 * pages found three days earlier for the questions about what Command Center does had not been read.
 */
import type pg from "pg";
import { all, one } from "../../db/pool";
import { enqueue } from "../jobs";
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
 * Has the reader go on with the pages found for it, at the next pulse: one run that reads nothing but found pages and
 * leaves the source's schedule and cursor alone (discover.ts, payload `foundOnly`). One such run per reader at a time;
 * each run that could load some queues the next while pages that have not been tried are left. A page that could not
 * be loaded is not one of them: it is tried again at the reader's own scheduled look, as before, so its recorded
 * number of tries stays spread over the reader's interval and is not used up pulse after pulse while a site is
 * down or refusing. `jobId` is the run asking, which is not counted as the one already going. Returns how many pages
 * still wait for the reader (unread, with tries left).
 */
export async function continueFoundPages(c: pg.PoolClient, source: { id: string; family: string; channel?: string | null; account_id?: string | null }, jobId: string | null, maxAttempts: number, now: Date): Promise<number> {
  const row = await one<{ n: number; untried: number }>(c, `select count(*)::int as n, (count(*) filter (where attempts = 0))::int as untried from ov.found_pages where source_id = $1 and read_at is null and attempts < $2`, [source.id, maxAttempts]);
  const left = Number(row?.n ?? 0);
  if (!left) return 0;
  if (!Number(row?.untried ?? 0)) return left;
  const going = await one(
    c,
    `select 1 from ov.jobs where class = 'discover' and ($2::uuid is null or id <> $2::uuid) and state in ('queued', 'running', 'deferred') and payload->>'sourceId' = $1 and payload->>'foundOnly' = 'true' limit 1`,
    [source.id, jobId],
  );
  if (!going) {
    await enqueue(c, {
      // After the run that asks, or from this moment: so each run queues its own successor, once.
      key: `discover:${source.id}:found:${jobId ?? now.toISOString()}`, class: "discover", dueAt: now, fairnessKey: `discover:${source.channel ?? source.family}`,
      payload: { sourceId: source.id, family: source.family, channel: source.channel ?? null, accountId: source.account_id ?? null, foundOnly: true },
    });
  }
  return left;
}

/** Starts every active reader that has found pages waiting (after a run queued new ones). Returns how many have. */
export async function startFoundReaders(c: pg.PoolClient, maxAttempts: number, now: Date): Promise<number> {
  const readers = await all<{ id: string; family: string; channel: string | null; account_id: string | null }>(
    c,
    `select s.id, s.family, s.channel, s.account_id from ov.sources s
      where s.active and exists (select 1 from ov.found_pages p where p.source_id = s.id and p.read_at is null and p.attempts < $1) order by s.id`,
    [maxAttempts],
  );
  for (const r of readers) await continueFoundPages(c, r, null, maxAttempts, now);
  return readers.length;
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

/** How long pages stay taken by a caller that has no lease of its own (a tool, a test): no job runs longer. */
const UNLEASED_CLAIM_MS = 15 * 60_000;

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
 *
 * The pages a run is about to read are taken for it in the statement that chooses them (`claimed_until`, until the
 * run's lease ends): two runs of one reader can be under way at once, its scheduled run and one that works through
 * the pages found earlier, and without this both fetched the same pages and paid for reading them twice.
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
  /** When the reading run's lease ends: its pages are free again from then, should it die before marking them. */
  leaseUntil: Date | null = null,
  /** A run that only goes on with found pages takes those not tried yet (continueFoundPages says why). */
  untriedOnly = false,
): Promise<{ items: DiscoveryItem[]; read: number; failed: number }> {
  const perRun = numOrNull(choices, "discovery.max_new_pages_per_run", [`source:${source.id}`, `source_kind:${source.kind}`], now, env);
  if (perRun === null || perRun < 1) return { items: [], read: 0, failed: 0 };
  const maxAttempts = numOrNull(choices, "jobs.max_attempts", ["job_class:discover"], now, env) ?? 1;
  const until = leaseUntil && leaseUntil > now ? leaseUntil : new Date(now.getTime() + UNLEASED_CLAIM_MS);
  const { waiting, topics } = await tx(async (c) => ({
    waiting: await all<Waiting>(
      c,
      `with p as (
         select id, url, via, via_source_id, via_signal_id, context, found_at, title, published_at,
                case when not $4::boolean then 0 when title ~* $6 then 2 when title ~* $5 then 0 else 1 end as rank
           from ov.found_pages where source_id = $1 and read_at is null and attempts < $2 and (claimed_until is null or claimed_until <= $8)
            and ($10::boolean is not true or attempts = 0)
       ), done as (
         select context, count(*) as n from ov.found_pages where source_id = $1 and read_at > $7 group by context
       ), turns as (
         select p.*, coalesce(done.n, 0) + row_number() over (partition by p.context order by p.rank, p.published_at desc nulls last, p.found_at, p.id) as turn
           from p left join done on done.context is not distinct from p.context
       ), pick as (
         select id, row_number() over (order by rank = 2, turn, rank, published_at desc nulls last, found_at, id) as pos from turns order by pos limit $3
       ), taken as (
         -- The condition is repeated on the row itself: a run that waited here for another's claim sees that claim.
         update ov.found_pages f set claimed_until = $9 from pick
          where f.id = pick.id and f.read_at is null and (f.claimed_until is null or f.claimed_until <= $8)
         returning f.id, f.url, f.via, f.via_source_id, f.via_signal_id, f.context, f.found_at, f.title, f.published_at
       )
       select taken.* from taken join pick on pick.id = taken.id order by pick.pos`,
      [source.id, maxAttempts, Math.floor(perRun), kind.asksFirst === true, ASKING_TITLE, OFFERING_TITLE, new Date(now.getTime() - TURN_DAYS * 86_400_000), now, until, untriedOnly],
    ),
    // Legiit's verified top-level categories: what a found page has to be about, in its own words, to be relevant.
    topics: (await all(c, `select value->>'name' as name from ov.facts where key like 'category:%' and status = 'verified' and coalesce(value->>'level', 'category') = 'category' and value->>'name' is not null order by key`)).map((r) => String(r.name)),
  }));
  if (!waiting.length) return { items: [], read: 0, failed: 0 };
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
        await c.query(`update ov.found_pages set attempts = attempts + 1, outcome = $2, claimed_until = null where id = $1`, [w.id, `error: ${String(error.failure).slice(0, 300)}`]);
        continue;
      }
      const skip = skipped.find((s) => s.url === w.url);
      const outcome = out.some((it) => it.url === w.url) ? "read" : skip ? `skipped: ${String(skip.reason).slice(0, 300)}` : "nothing returned";
      await c.query(`update ov.found_pages set read_at = $2, outcome = $3, claimed_until = null where id = $1`, [w.id, now, outcome]);
    }
  });
  // `failed`: pages that could not be loaded this time (they keep a try for a later run).
  return { items: out, read: waiting.length, failed: waiting.filter((w) => errors.some((e) => e.url === w.url)).length };
}
