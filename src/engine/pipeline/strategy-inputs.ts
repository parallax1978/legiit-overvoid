/**
 * What the marketing strategy and a campaign plan are written from, read from records only: the owner's priorities,
 * each product's verified facts and healthy buyer pages, what prospective buyers said in public, search demand measured
 * on Legiit's own site, results so far, where Overvoid may publish, the owner's directions and what people taught.
 *
 * The model sees short ids (e1, f1, s1). What each id stood for is stored beside the strategy or the campaign
 * (strategy-types.ts), so every claim can be followed back to a record.
 *
 * Evidence takes turns across products. Read newest-first without that, the marketplace's volume (one search per
 * category against a handful for Command Center) filled the whole reading and Command Center was never seen.
 */
import { createHash } from "node:crypto";
import type pg from "pg";
import { all, one } from "../../db/pool";
import { canonicalJson } from "../../core/canonical";
import { findRecruitmentWording } from "../../core/policy/seller-rule";
import { INITIAL_PRIORITIES, type PriorityClass, type PriorityRecord } from "../../core/priority";
import { PRODUCTS } from "../../core/types";
import { factStatement, offerExpired } from "../../families/claims";
import { EVIDENCE_RULE, standsSql } from "../../families/evidence";
import { productsFrom } from "../../families/kit";
import { allSourceKinds } from "../../families/registry";
import type { ChannelStateT, RoleInput, StrategyBody } from "../../roles/specs";
import { channelStates } from "../channel-states";
import { OUTDATED_FINDING, pageKinds } from "../evidence-rule";
import { taughtFor, taughtInput } from "./brief-context";
import type { EvidenceRef, FactRef, SearchRef, StrategyInputs } from "./strategy-types";

/** The family the strategy's own work belongs to. */
export const CMO_FAMILY = "01-virtual-cmo";

/** Input limits of the two roles (src/roles/specs.ts). They bound what is sent; they are not targets. */
const LIMITS = { products: 8, facts: 40, destinations: 12, evidence: 60, search: 40, directions: 10, campaigns: 12, themes: 12, plannerEvidence: 30, plannerSearch: 20 } as const;
/** How many qualified findings are read before they are spread across products (newest first). */
const EVIDENCE_READ = 4000;

const clean = (t: unknown, max: number): string => String(t ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const orNull = (t: unknown, max: number): string | null => clean(t, max) || null;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** One item from each list in turn, until `max` are taken: no list's size can crowd another list out. */
export function takeTurns<T>(lists: readonly T[][], max: number): T[] {
  const out: T[] = [];
  for (let i = 0; out.length < max && lists.some((l) => i < l.length); i++) {
    for (const l of lists) if (i < l.length && out.length < max) out.push(l[i]!);
  }
  return out;
}

// ---- Products and the owner's priorities ------------------------------------------------------------------------

export interface StrategyProduct {
  id: string;
  name: string;
  priority: PriorityClass;
}

const CLASS_ORDER: readonly PriorityClass[] = ["primary", "distant_third", "eligible", "low"];

/**
 * The products a strategy may work for, primary first, with the owner's priority record. Seller-only products are not
 * among them: work for those goes only to verified existing sellers under their own rules (OD-12), never through a
 * strategy written for buyers.
 */
export async function strategyProducts(c: pg.PoolClient): Promise<{ record: PriorityRecord; products: StrategyProduct[] }> {
  const record = ((await one(c, `select record from ov.priorities order by version desc limit 1`))?.record ?? INITIAL_PRIORITIES) as PriorityRecord;
  const rows = await all<{ id: string; name: string; seller_only: boolean }>(c, `select id, name, seller_only from ov.products`);
  const place = (id: string) => {
    const i = (PRODUCTS as readonly string[]).indexOf(id);
    return i < 0 ? PRODUCTS.length : i;
  };
  const products = rows
    .filter((r) => !r.seller_only)
    .map((r) => ({ id: r.id, name: r.name, priority: (record.classes as Record<string, PriorityClass>)[r.id] ?? "eligible" }))
    .sort((a, b) => CLASS_ORDER.indexOf(a.priority) - CLASS_ORDER.indexOf(b.priority) || place(a.id) - place(b.id));
  return { record, products };
}

const listed = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

/**
 * The seller rule as the marketing lead is told it (OD-09), with how the answer is checked. The check is a word filter
 * (findRecruitmentWording): it cannot tell a sentence that rules recruitment out from one that proposes it, and a match
 * voids the whole answer, which is then paid for and lost. So the lead is told to leave the subject out.
 */
export const SELLER_RULE_IN_WORDS =
  "Legiit never recruits freelancers or sellers: nothing may encourage anyone to become a seller, to find freelance work, or to move from buying to selling. " +
  "People who hire freelancers are buyers, and buyers are who this is for. " +
  "The answer is checked by a word filter that cannot tell a rule from a proposal: wording about recruiting sellers, becoming a seller or looking for freelance work voids the whole answer, also in a sentence that only rules it out. So leave that subject out of the answer entirely.";

const PRIORITIES_MAX = 1500;

/**
 * The owner's priorities in words, from the priority record (OD-01 to OD-03, OD-09). No figure is stated. The seller
 * rule always stands at the end in full: were the text ever too long, the list of products before it is what is cut.
 */
export function prioritiesInWords(products: readonly StrategyProduct[]): string {
  const of = (cls: PriorityClass) => products.filter((p) => p.priority === cls).map((p) => p.name);
  const parts: string[] = [];
  const primary = of("primary");
  if (primary.length > 1) parts.push(`${listed(primary)} are the primary priorities and come first. There is no preset split between them: effort follows the evidence and actual results.`);
  else if (primary.length) parts.push(`${primary[0]} is the primary priority and comes first.`);
  const third = of("distant_third");
  if (third.length) parts.push(`${listed(third)} ${third.length > 1 ? "are" : "is"} a distant third, still judged on evidence, relevance, timing and what primary work would lose by waiting, so a strong, time-sensitive opportunity can run.`);
  const eligible = of("eligible");
  if (eligible.length) parts.push(`${listed(eligible)} ${eligible.length > 1 ? "are" : "is"} eligible when the evidence supports it, with no fixed rank.`);
  const low = of("low");
  if (low.length) parts.push(`${listed(low)} ${low.length > 1 ? "are" : "is"} low priority.`);
  parts.push("Selling more to existing sellers is low priority and is not part of this strategy.");
  parts.push("Volume and speed come first: every channel has a daily minimum of finished work and a day with little produced is a failure. No evidence is needed before acting; results decide what is done more often, not whether to start. Write for people who could buy.");
  return `${parts.join(" ").slice(0, PRIORITIES_MAX - SELLER_RULE_IN_WORDS.length - 1)} ${SELLER_RULE_IN_WORDS}`;
}

// ---- Verified facts, attached to their product ------------------------------------------------------------------

const CLAIM_PRODUCT: ReadonlyArray<[RegExp, string]> = [
  [/^claim\.command-center/, "command_center"],
  [/^claim\.legiit-leads/, "legiit_leads"],
  [/^claim\.courses/, "courses"],
  [/^claim\.marketplace/, "marketplace"],
];

/**
 * A product's own site: what a page there says is about that product, also where the sentence does not name it
 * ("7 days free" on Command Center's page is Command Center's trial). Legiit's general pages name the product they
 * speak of, so they are not listed.
 */
const PRODUCT_SITE: ReadonlyArray<[RegExp, string]> = [
  [/^https?:\/\/cc\.legiit\.com(\/|$)/i, "command_center"],
  [/^https?:\/\/(www\.)?legiit\.com\/command-center(\/|$)/i, "command_center"],
  [/^https?:\/\/(www\.)?legiitleads\.com(\/|$)/i, "legiit_leads"],
];

/**
 * The product a verified fact is about: the one recorded with it (a claim read from a product's own page), the one its
 * key names, the one its statement names, or the one whose own site it was read on. The directory (categories, prices)
 * is the marketplace's. A claim that names no other product is about Legiit as a marketplace. An event record belongs
 * to no product here.
 */
export function productOfFact(key: string, value: any, source: string | null = null): string | null {
  if (key.startsWith("event.")) return null;
  if (typeof value?.product === "string" && value.product) return value.product;
  if (key.startsWith("category:") || key.startsWith("price:")) return "marketplace";
  for (const [re, p] of CLAIM_PRODUCT) if (re.test(key)) return p;
  const s = factStatement(key, value).toLowerCase();
  if (/\bcommand cent(er|re)\b/.test(s)) return "command_center";
  if (/\blegiit leads\b/.test(s)) return "legiit_leads";
  for (const [re, p] of PRODUCT_SITE) if (source && re.test(source)) return p;
  return "marketplace";
}

interface FactRow {
  key: string;
  product: string;
  statement: string;
  source: string | null;
  /** Claims first, then other stated facts, then categories, then subcategories. */
  rank: number;
}

/** Every verified fact that can be stated, with its product (an expired offer is never among them). */
export async function verifiedFacts(c: pg.PoolClient, now: Date): Promise<FactRow[]> {
  const rows = await all<{ key: string; value: any; sources: any }>(c, `select key, value, sources from ov.facts where status = 'verified' order by key`);
  const out: FactRow[] = [];
  for (const r of rows) {
    if (offerExpired(r.value, now)) continue;
    const directory = r.key.startsWith("category:");
    if (directory ? typeof r.value?.name !== "string" : typeof r.value?.statement !== "string") continue;
    const source = typeof r.value?.source === "string" ? r.value.source : typeof r.sources?.[0]?.url === "string" ? r.sources[0].url : null;
    const product = productOfFact(r.key, r.value, source);
    const statement = clean(factStatement(r.key, r.value), 1000);
    if (!product || !statement) continue;
    out.push({ key: r.key, product, statement, source, rank: r.key.startsWith("claim.") ? 0 : !directory ? 1 : r.value?.level === "subcategory" ? 3 : 2 });
  }
  return out.sort((a, b) => a.rank - b.rank || a.key.localeCompare(b.key));
}

/** Healthy buyer pages per product: the product's own page before any category page. */
async function buyerPages(c: pg.PoolClient): Promise<Map<string, string[]>> {
  const rows = await all<{ url: string; product: string; category: boolean }>(
    c,
    `select d.url, d.product, exists (select 1 from ov.facts f where f.key like 'category:%' and f.value->>'url' = d.url) as category
       from ov.destinations d where d.status = 'healthy' and d.destination_class in ('buyer', 'neutral') and d.product is not null
      order by 3, d.url`,
  );
  const by = new Map<string, string[]>();
  for (const r of rows) by.set(r.product, [...(by.get(r.product) ?? []), r.url]);
  return by;
}

// ---- What prospective buyers said ------------------------------------------------------------------------------

export interface Evidence {
  findingId: string;
  product: string;
  signal: string | null;
  speaker: string | null;
  wants: string | null;
  quote: string;
  url: string;
  /** The day the words were written when the source dates them, otherwise the day they were read. */
  observed: string;
  /**
   * When it came on record as a statement that stands: when it was stored, or, for one that had to be read again under
   * a later evidence rule and was left out until then, when that reading kept it.
   */
  arrivedAt: Date;
  strength: number;
}

/**
 * Source kinds whose findings a reader made from somebody's own words: the item went to the extractor, and code then
 * decided from what its writer was doing whether that can be a buyer (families/qualify.ts).
 */
export const readerKinds = (): string[] => allSourceKinds().filter((k) => k.extraction === "model").map((k) => k.id);

/**
 * Qualified evidence, newest first: what a person said, where the reader judged it to be a buyer speaking
 * (meta.buyerIntent), that still stands (not withdrawn, read under the current evidence rule). A finding kept from a
 * public page under an earlier rule waits to be read again (evidence-rule.ts) and is left out until it has been: it
 * may be withdrawn by that reading.
 *
 * Only a finding read from a person's own words counts. A finding Overvoid worked out from its own records (a need
 * several buyers voiced, one of its own posts that did well, a new video of Legiit's, a creator whose audience fits)
 * carries the same mark only to say whom the work is for. It is nobody's statement: counted here it would show the
 * strategist Legiit's own words as a buyer's, repeat a statement already on record, and make new evidence out of none.
 *
 * Each belongs to the first of `eligible` it names, or to "unknown" when it names none: unknown stays unknown, and the
 * strategist may still recognise whose demand it is. The same words found twice count once.
 */
export async function qualifiedEvidence(c: pg.PoolClient, eligible: readonly string[]): Promise<Evidence[]> {
  const rows = await all<Record<string, any>>(
    c,
    `select f.id, f.summary, f.quote, f.url, f.observed_at, f.created_at, f.products, f.evidence_strength,
            f.meta->>'publishedAt' as said, f.meta->>'signal' as signal, f.meta->>'who' as who, f.meta->>'wants' as wants, f.meta->>'rereadAt' as reread
       from ov.findings f
       join ov.sources s on s.id = f.source_id
      where f.meta->>'buyerIntent' = 'buyer' and ${standsSql("f")}
        and s.kind = any($3)
        and not (${OUTDATED_FINDING})
      order by f.observed_at desc, f.id
      limit ${EVIDENCE_READ}`,
    [EVIDENCE_RULE, pageKinds(), readerKinds()],
  );
  const seen = new Set<string>();
  const out: Array<Evidence & { at: number }> = [];
  for (const r of rows) {
    const quote = clean(r.quote, 600);
    const same = quote.toLowerCase();
    if (!quote || seen.has(same)) continue;
    seen.add(same);
    const named = productsFrom({ products: r.products ?? [], quote: String(r.quote ?? ""), summary: String(r.summary ?? "") }) as string[];
    const saidAt = r.said ? Date.parse(String(r.said)) : NaN;
    const at = Number.isFinite(saidAt) ? saidAt : new Date(r.observed_at).getTime();
    const stored = new Date(r.created_at).getTime();
    const reread = r.reread ? Date.parse(String(r.reread)) : NaN;
    out.push({
      findingId: String(r.id), product: eligible.find((p) => named.includes(p)) ?? "unknown", signal: orNull(r.signal, 60), speaker: orNull(r.who, 200), wants: orNull(r.wants, 300), quote, url: String(r.url ?? ""),
      observed: new Date(at).toISOString().slice(0, 10), arrivedAt: new Date(Number.isFinite(reread) ? Math.max(stored, reread) : stored), strength: Number(r.evidence_strength ?? 0), at,
    });
  }
  return out.sort((a, b) => b.at - a.at || a.findingId.localeCompare(b.findingId)).map(({ at: _at, ...e }) => e);
}

const evidenceRef = (e: Evidence, id: string): EvidenceRef => ({ id, findingId: e.findingId, product: e.product, signal: e.signal, speaker: e.speaker, wants: e.wants, quote: e.quote, url: e.url, observed: e.observed });
/** One piece of evidence as a role is given it (the finding behind it stays in the stored record). */
export const evidenceItem = (r: EvidenceRef) => ({ id: r.id, product: r.product, signal: r.signal, speaker: r.speaker, wants: r.wants, quote: r.quote, url: r.url, observed: r.observed });

// ---- Search demand measured on Legiit's own site ---------------------------------------------------------------

export interface SearchRow {
  query: string;
  page: string | null;
  impressions: number | null;
  clicks: number | null;
  position: number | null;
  /** What the model is told: the tool's name. */
  tool: string;
  /** What is stored: the tool and the days the figures cover. */
  source: string;
  product: string;
}

/** Whose demand a search row shows, from the page it landed on or the words searched. */
export function productOfSearch(query: string, page: string | null): string {
  const t = `${query} ${page ?? ""}`.toLowerCase();
  if (/command[\s-]?cent(er|re)|\/\/cc\.legiit\.com/.test(t)) return "command_center";
  if (/legiit\s?leads/.test(t)) return "legiit_leads";
  return "marketplace";
}

const whole = (v: unknown): number | null => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));
const figures = `sum(nullif(g.payload->'metrics'->>'clicks', '')::numeric) as clicks, sum(nullif(g.payload->'metrics'->>'impressions', '')::numeric) as impressions,
  sum(nullif(g.payload->'metrics'->>'position', '')::numeric * nullif(g.payload->'metrics'->>'impressions', '')::numeric) / nullif(sum(nullif(g.payload->'metrics'->>'impressions', '')::numeric) filter (where g.payload->'metrics'->>'position' is not null), 0) as position`;

/**
 * The real rows Search Console and Bing returned, as discovery stored them (ov.signals of the gsc.pages and
 * bing.queries sources). Search Console: the latest period read, one row per query and page, countries added
 * together. Bing: query rows of the last `periodDays` days it reported (the period recorded for search comparisons;
 * with none recorded, its latest report only). Positions are averages, to a whole place. Nothing stored: no rows.
 */
export async function searchDemand(c: pg.PoolClient, periodDays: number | null): Promise<SearchRow[]> {
  const google = await all<Record<string, any>>(
    c,
    `with latest as (
       select g.source_id, max(g.payload->'meta'->'period'->>'end') as period_end
         from ov.signals g join ov.sources s on s.id = g.source_id where s.kind = 'gsc.pages' group by g.source_id)
     select g.payload->'meta'->>'query' as query, g.payload->>'url' as page, ${figures},
            min(g.payload->'meta'->'period'->>'start') as period_start, max(l.period_end) as period_end
       from ov.signals g join latest l on l.source_id = g.source_id and g.payload->'meta'->'period'->>'end' = l.period_end
      where coalesce(g.payload->'meta'->>'query', '') <> ''
      group by 1, 2 order by impressions desc nulls last, 1, 2 limit 400`,
  );
  const bing = await all<Record<string, any>>(
    c,
    `with latest as (
       select g.source_id, max(g.observed_at) as at
         from ov.signals g join ov.sources s on s.id = g.source_id where s.kind = 'bing.queries' and g.payload->>'kind' = 'query' group by g.source_id)
     select g.payload->>'text' as query, ${figures}, min(g.observed_at) as period_start, max(g.observed_at) as period_end
       from ov.signals g join latest l on l.source_id = g.source_id and g.observed_at > l.at - make_interval(days => $1::int)
      where g.payload->>'kind' = 'query' and coalesce(g.payload->>'text', '') <> ''
      group by 1 order by impressions desc nulls last, 1 limit 400`,
    [Math.max(1, Math.round(periodDays ?? 1))],
  );
  const day = (v: unknown) => (v ? (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : new Date(v as string).toISOString().slice(0, 10)) : null);
  const span = (r: Record<string, any>) => (day(r.period_start) && day(r.period_end) ? `, ${day(r.period_start)} to ${day(r.period_end)}` : "");
  const row = (r: Record<string, any>, tool: string, page: string | null): SearchRow => {
    const query = clean(r.query, 200);
    return { query, page, impressions: whole(r.impressions), clicks: whole(r.clicks), position: whole(r.position), tool, source: `${tool}${span(r)}`, product: productOfSearch(query, page) };
  };
  return [...google.map((r) => row(r, "Google Search Console", r.page ? String(r.page) : null)), ...bing.map((r) => row(r, "Bing Webmaster Tools", null))].filter((r) => r.query);
}

/** Search rows to show, each product's rows in turn (`first` before the others), most impressions first inside one. */
export function spreadSearch(rows: readonly SearchRow[], order: readonly string[], max: number): SearchRow[] {
  const by = (p: string) => rows.filter((r) => r.product === p).sort((a, b) => (b.impressions ?? -1) - (a.impressions ?? -1) || a.query.localeCompare(b.query));
  return takeTurns(order.map(by), max);
}

const searchRef = (r: SearchRow, id: string): SearchRef => ({ id, query: r.query, page: r.page, impressions: r.impressions, clicks: r.clicks, position: r.position, source: r.source });

// ---- Results so far, and what can be measured -----------------------------------------------------------------

interface Measured {
  delivered: number;
  visits: number;
  tracked: number;
  outcomes: number;
  emailAccounts: number;
  emailClickReadings: number;
}

/** Counts from the ledgers: verified deliveries, counted visits (and those that followed a tracked link), outcomes. */
async function measured(c: pg.PoolClient): Promise<Measured> {
  const r = (await one<Record<string, any>>(
    c,
    `select (select count(*)::int from ov.actions where state = 'verified' and kind in ('original', 'newsletter', 'return_campaign', 'cold_outreach', 'follow_up', 'reply', 'requested_item', 'modify_published')) as delivered,
            (select count(*)::int from ov.visits where counted and filter_reason is null) as visits,
            (select count(*)::int from ov.visits where counted and filter_reason is null and action_id is not null) as tracked,
            (select count(*)::int from ov.outcomes where not excluded) as outcomes,
            (select count(*)::int from ov.accounts where channel = 'email') as email_accounts,
            (select count(*)::int from ov.action_metrics m join ov.actions a on a.id = m.action_id where a.channel = 'email' and m.metric = 'clicks' and m.value is not null) as email_clicks`,
  ))!;
  return { delivered: Number(r.delivered), visits: Number(r.visits), tracked: Number(r.tracked), outcomes: Number(r.outcomes), emailAccounts: Number(r.email_accounts), emailClickReadings: Number(r.email_clicks) };
}

/**
 * What a campaign can and cannot be judged by today, from the ledgers. "Not measured" is said where nothing is
 * recorded: an unrecorded figure is unknown, never zero.
 */
export async function measurableToday(c: pg.PoolClient, search: readonly SearchRow[]): Promise<Array<{ metric: string; available: boolean; note: string }>> {
  const m = await measured(c);
  const tools = [...new Set(search.map((r) => r.tool))];
  return [
    m.visits > 0
      ? { metric: "visits through tracked links", available: true, note: `Visits to Legiit's sites are recorded: ${m.visits} counted so far, ${m.tracked} of them through Overvoid's tracked links.` }
      : { metric: "visits through tracked links", available: false, note: "Not measured yet: no visit to Legiit's sites has been recorded, so visits from a piece cannot be counted." },
    tools.length
      ? { metric: "search clicks and impressions", available: true, note: `Read from ${listed(tools)} for Legiit's own pages.` }
      : { metric: "search clicks and impressions", available: false, note: "Not measured: no search console reading is stored." },
    m.emailClickReadings > 0
      ? { metric: "email clicks", available: true, note: "Reported by the email provider for each email that has gone out." }
      : { metric: "email clicks", available: false, note: m.emailAccounts > 0 ? "Not measured yet: the email provider reports clicks for each email after it goes out, and none has gone out." : "Not measured: no email account is connected." },
    m.outcomes > 0
      ? { metric: "sign-ups and orders", available: true, note: `Recorded from Legiit's own events: ${m.outcomes} so far. Seller sign-ups are never counted.` }
      : { metric: "sign-ups and orders", available: false, note: "Not measured: Overvoid receives no sign-up, order or revenue data from Legiit." },
  ];
}

// ---- Directions and what people taught --------------------------------------------------------------------------

/** The owner's directions in force, oldest first. One worded as recruitment is never shown to a model (OD-09). */
export async function activeDirections(c: pg.PoolClient): Promise<string[]> {
  const rows = await all<{ text: string }>(c, `select text from ov.cmo_directions where status = 'active' order by created_at desc, id limit 40`);
  return rows
    .map((r) => clean(r.text, 600))
    .filter((t) => t && findRecruitmentWording({ instruction: t }).length === 0)
    .slice(0, LIMITS.directions)
    .toReversed();
}

// ---- The strategy's inputs ---------------------------------------------------------------------------------------

/** What is stored in ov.strategies.inputs: the frozen record, plus the taught guidance in force (compared at the next run). */
export type StoredStrategyInputs = StrategyInputs & { taught: string[]; repairs?: string[] };

export interface CurrentStrategy {
  id: string;
  version: number;
  body: StrategyBody;
  inputs: Partial<StoredStrategyInputs>;
  inputHash: string;
  createdAt: Date;
}

const strategyOf = (r: Record<string, any> | null | undefined): CurrentStrategy | null =>
  r ? { id: String(r.id), version: Number(r.version), body: r.body as StrategyBody, inputs: (r.inputs ?? {}) as Partial<StoredStrategyInputs>, inputHash: String(r.input_hash), createdAt: new Date(r.created_at) } : null;

/** The newest version written, whatever was decided about it: what tells whether the records have changed since. */
export async function latestStrategy(c: pg.PoolClient): Promise<CurrentStrategy | null> {
  return strategyOf(await one<Record<string, any>>(c, `select id, version, body, inputs, input_hash, created_at from ov.strategies order by version desc limit 1`));
}

/** The newest version the owner did not turn down: the one the next plan is told it follows (D-103). */
export async function standingStrategy(c: pg.PoolClient): Promise<CurrentStrategy | null> {
  return strategyOf(await one<Record<string, any>>(c, `select id, version, body, inputs, input_hash, created_at from ov.strategies where state <> 'rejected' order by version desc limit 1`));
}

export interface StrategyRecords {
  /** What the marketing lead is given. */
  input: RoleInput<"cmo">;
  /** What each id stood for, with the directions, channel states and taught guidance in force. */
  inputs: Omit<StoredStrategyInputs, "trigger" | "repairs">;
  /** A hash of everything the strategy rests on (not the date, and not the strategy's own consequences). */
  hash: string;
  /** Qualified evidence on record, across all products. */
  qualified: number;
  /** Qualified evidence that arrived after the current strategy was written. */
  newEvidence: number;
  /** When each piece of qualified evidence arrived (milliseconds). */
  arrived: number[];
  productsWithFacts: string[];
  current: CurrentStrategy | null;
}

/** One product as a role is given it, and the records behind its fact ids. Ids continue from `from`. */
function knowledge(p: StrategyProduct, facts: readonly FactRow[], pages: Map<string, string[]>, from: number): { product: RoleInput<"cmo">["products"][number]; refs: FactRef[] } {
  const refs = facts.filter((f) => f.product === p.id).slice(0, LIMITS.facts).map((f, i): FactRef => ({ id: `f${from + i + 1}`, key: f.key, product: p.id, statement: f.statement, source: f.source }));
  // The page a fact was verified on is kept in the record and not shown to the model: an address it is shown ends up
  // in copy, where the link check refuses it.
  return { product: { id: p.id, name: p.name, priority: p.priority, facts: refs.map((r) => ({ id: r.id, statement: r.statement })), destinations: (pages.get(p.id) ?? []).slice(0, LIMITS.destinations) }, refs };
}

/** Everything a strategy is written from, as the records stand at `now`. Reads only. */
export async function gatherStrategy(c: pg.PoolClient, now: Date, periodDays: number | null): Promise<StrategyRecords> {
  const current = await latestStrategy(c);
  const standing = await standingStrategy(c);
  const { products: eligible } = await strategyProducts(c);
  const facts = await verifiedFacts(c, now);
  const pages = await buyerPages(c);
  const evidence = await qualifiedEvidence(c, eligible.map((p) => p.id));
  // Primary and distant-third products are always in view; another product joins when something is on record for it.
  const products = eligible.filter((p) => p.priority === "primary" || p.priority === "distant_third" || facts.some((f) => f.product === p.id) || evidence.some((e) => e.product === p.id)).slice(0, LIMITS.products);
  const order = [...products.map((p) => p.id), "unknown"];
  const groups = order.map((p) => evidence.filter((e) => e.product === p));
  const chosen = new Set(takeTurns(groups, LIMITS.evidence).map((e) => e.findingId));
  // Shown product by product (primary first), newest first inside each.
  const evidenceRefs = groups.flatMap((g) => g.filter((e) => chosen.has(e.findingId))).map((e, i) => evidenceRef(e, `e${i + 1}`));
  const evidenceAvailable = Object.fromEntries(order.map((p, i) => [p, groups[i]!.length]).filter(([, n]) => Number(n) > 0)) as Record<string, number>;

  const factRefs: FactRef[] = [];
  const productInputs = products.map((p) => {
    const k = knowledge(p, facts, pages, factRefs.length);
    factRefs.push(...k.refs);
    return k.product;
  });

  const searchRows = spreadSearch(await searchDemand(c, periodDays), products.map((p) => p.id), LIMITS.search);
  const searchRefs = searchRows.map((r, i) => searchRef(r, `s${i + 1}`));

  const m = await measured(c);
  const name = (id: string) => products.find((p) => p.id === id)?.name ?? "no named product";
  const counts = Object.entries(evidenceAvailable).map(([p, n]) => `${name(p)} ${n}`).join(", ");
  const note = [
    m.visits > 0 ? `${m.visits} visits to Legiit's sites are recorded, ${m.tracked} of them through Overvoid's tracked links.` : "Visits are not measured yet: none has been recorded.",
    m.outcomes > 0 ? `${m.outcomes} sign-ups or orders are recorded.` : "Sign-ups, orders and revenue are not measured.",
    counts ? `Buyer statements on record: ${counts}.` : "",
  ].filter(Boolean).join(" ").slice(0, 400);

  const channels = await channelStates(c, now);
  const directions = await activeDirections(c);
  const taught = await taughtFor(c, { family: CMO_FAMILY, channel: "", form: "", meta: null });
  const campaigns = await all<{ key: string; title: string; product: string; state: string }>(c, `select key, title, product, state from ov.campaigns order by (state in ('proposed', 'ready', 'approved')) desc, created_at desc, key limit ${LIMITS.campaigns}`);

  const input: RoleInput<"cmo"> = {
    today: now.toISOString().slice(0, 10),
    priorities: prioritiesInWords(products),
    products: productInputs,
    evidence: evidenceRefs.map(evidenceItem),
    search: searchRows.map((r, i) => ({ id: `s${i + 1}`, query: r.query, page: r.page, impressions: r.impressions, clicks: r.clicks, position: r.position, source: r.tool })),
    results: { published: m.delivered, attributedVisits: m.visits > 0 ? m.tracked : null, note },
    channels,
    directions,
    ...(taughtInput(taught) ? { taught: taughtInput(taught) } : {}),
    previous: standing ? { version: standing.version, summary: clean(standing.body.summary, 1200), themes: (standing.body.themes ?? []).slice(0, LIMITS.themes).map((t) => ({ id: t.id, title: t.title, product: t.product, status: t.status })) } : null,
    campaigns: campaigns.map((k) => ({ key: k.key, title: k.title, product: k.product, state: k.state })),
  };
  const had = new Set((current?.inputs.evidence ?? []).map((e) => e.findingId));
  const hash = sha(
    canonicalJson({
      priorities: input.priorities, products: productInputs, evidence: evidence.map((e) => e.findingId).sort(), search: input.search.map(({ id: _id, ...r }) => r), results: input.results,
      channels: channels.map((x) => [x.channel, x.state]), directions, taught: taughtInput(taught) ?? null,
    }),
  );
  return {
    input, hash, current,
    inputs: { evidence: evidenceRefs, facts: factRefs, search: searchRefs, channels, directions, evidenceAvailable, taught: taught.guidance },
    qualified: evidence.length,
    // New since the current strategy: it came to stand after that was written, and that strategy was not given it.
    newEvidence: current ? evidence.filter((e) => e.arrivedAt.getTime() > current.createdAt.getTime() && !had.has(e.findingId)).length : evidence.length,
    arrived: evidence.map((e) => e.arrivedAt.getTime()),
    productsWithFacts: [...new Set(facts.map((f) => f.product))].filter((p) => products.some((x) => x.id === p)),
  };
}

// ---- A campaign's inputs -----------------------------------------------------------------------------------------

export interface CampaignRecords {
  product: RoleInput<"planner">["product"];
  facts: FactRef[];
  evidence: EvidenceRef[];
  /** Strength of each finding behind the evidence, by finding id. */
  strength: Record<string, number>;
  search: SearchRef[];
  searchInput: RoleInput<"planner">["search"];
  channels: ChannelStateT[];
  measurable: Array<{ metric: string; available: boolean; note: string }>;
  directions: string[];
  taught: ReturnType<typeof taughtInput>;
}

/**
 * What one campaign is planned from: the product's verified facts and pages, the evidence its theme cited first (where
 * it still stands) and then the product's other evidence, the search rows its theme cited and then the product's, and
 * today's channel states, measurements, directions and guidance.
 */
export async function gatherCampaign(c: pg.PoolClient, now: Date, periodDays: number | null, product: string, theme: { evidenceIds: string[] }, strategyInputs: Partial<StrategyInputs>): Promise<CampaignRecords | null> {
  const { products } = await strategyProducts(c);
  const p = products.find((x) => x.id === product);
  if (!p) return null;
  const k = knowledge(p, await verifiedFacts(c, now), await buyerPages(c), 0);
  const standing = await qualifiedEvidence(c, products.map((x) => x.id));
  const cited = (strategyInputs.evidence ?? []).filter((e) => theme.evidenceIds.includes(e.id)).map((e) => e.findingId);
  const first = cited.map((id) => standing.find((e) => e.findingId === id)).filter((e): e is Evidence => !!e);
  const rest = standing.filter((e) => e.product === product && !cited.includes(e.findingId));
  const evidence = [...first, ...rest].slice(0, LIMITS.plannerEvidence);

  const rows = await searchDemand(c, periodDays);
  const citedSearch = (strategyInputs.search ?? []).filter((s) => theme.evidenceIds.includes(s.id));
  const same = (a: { query: string; page: string | null }, b: { query: string; page: string | null }) => a.query === b.query && a.page === b.page;
  const current = spreadSearch(rows, [product], LIMITS.plannerSearch).filter((r) => !citedSearch.some((s) => same(s, r)));
  const tool = (source: string) => source.split(",")[0]!;
  const search: SearchRef[] = [...citedSearch.map((s) => ({ ...s })), ...current.map((r) => searchRef(r, ""))].slice(0, LIMITS.plannerSearch).map((s, i) => ({ ...s, id: `s${i + 1}` }));

  const taught = await taughtFor(c, { family: CMO_FAMILY, channel: "", form: "", meta: null });
  return {
    product: k.product, facts: k.refs,
    evidence: evidence.map((e, i) => evidenceRef(e, `e${i + 1}`)),
    strength: Object.fromEntries(evidence.map((e) => [e.findingId, e.strength])),
    search,
    searchInput: search.map((s) => ({ id: s.id, query: s.query, page: s.page, impressions: s.impressions, clicks: s.clicks, position: s.position, source: tool(s.source) })),
    channels: await channelStates(c, now),
    measurable: await measurableToday(c, rows),
    directions: await activeDirections(c),
    taught: taughtInput(taught),
  };
}
