/**
 * Discovery sources follow the families' source kinds and the standing grants (OD-24: listening runs wherever an API
 * or public source gives access).
 * - Computed sources (Overvoid's own tables) and public reads exist from install.
 * - Account-backed sources exist while the account's grant includes their read operation and the operation's
 *   capability is usable. A revoked grant deactivates them (cursor kept, nothing deleted).
 * - Search-style listening sources get one source per query. Queries come from Legiit's verified directory (category
 *   facts recorded by the crawler) and from queries staff add to shared settings; none are invented here.
 */
import { clusters } from "./buyer-searches";
import { createHash } from "node:crypto";
import type pg from "pg";
import type { Handler } from "../runner";
import { all, one } from "../../db/pool";
import { allFamilies } from "../../families/registry";
import { USABLE_CAPABILITY } from "./context";
import { findRecruitmentWording } from "../../core/policy/seller-rule";
import { namesExcludedBrand } from "../../core/policy/exclusions";
import { PRODUCTS, SELLER_ONLY_PRODUCTS, type Product } from "../../core/types";
import { buyerAsks, LANES, searchesFor, type SearchLane } from "../../families/search-plan";
import { STAFF_LISTS, staffList, type StaffListKey } from "../../core/staff-lists";
import { ANSWER_SURFACES, PANEL_PATH, recordedPanelModels } from "../../core/setup-settings";
import { openException } from "../exceptions";
import { enqueue } from "../jobs";
import { loadChoices, numOrNull } from "../choices";

const QUERY_KINDS = new Set(["x.search", "bluesky.search", "reddit.search", "youtube.outliers", "youtube.creators"]);

/** A staff list's items (task 19; ov.staff_lists, edited on the dashboard). */
async function listItems(c: pg.PoolClient, key: StaffListKey): Promise<string[]> {
  const r = await all(c, `select items from ov.staff_lists where key = $1`, [key]);
  return Array.isArray(r[0]?.items) ? (r[0]!.items as unknown[]).map(String) : [];
}

/** Buyer-intent listening queries from verified directory categories and staff-added queries. */
export async function listeningQueries(c: pg.PoolClient): Promise<string[]> {
  // Top-level categories only: each query is a listening source per account, and a subcategory's buyers are found
  // through its category's query and through queries staff add (listening.queries).
  const cats = await all(c, `select value from ov.facts where key like 'category:%' and status = 'verified' and coalesce(value->>'level', 'category') = 'category'`);
  const names = cats.map((r) => String(r.value?.name ?? r.value?.statement ?? "").trim()).filter((n) => n && n.length <= 60);
  const added = await listItems(c, "listening_queries");
  // Buyer phrasing only: people looking to hire or buy, never people looking for freelance work (OD-09).
  const derived = names.map(buyerAsks).filter((q): q is string => !!q);
  // A query worded to find people seeking freelance or seller work is never listened for, whoever added it.
  return [...new Set([...added, ...derived])].filter((q) => findRecruitmentWording({ query: q }).length === 0);
}

/**
 * What the marketing strategy in force wants found out: its research questions as searches, each with the product it
 * asked about. Read from the strategy when the search plan is built and never written into the staff's own list. The
 * bounds are the ones a staff listening query is held to (length, number, no excluded brand, no wording that looks for
 * freelance or seller work).
 */
export async function strategyResearch(c: pg.PoolClient): Promise<Array<{ query: string; product: string | null }>> {
  const def = staffList("listening_queries")!;
  const row = (await all(c, `select body->'research' as research from ov.strategies where state = 'approved' order by version desc limit 1`))[0];
  const out: Array<{ query: string; product: string | null }> = [];
  for (const r of Array.isArray(row?.research) ? (row!.research as Array<Record<string, unknown>>) : []) {
    const query = String(r?.query ?? "").replace(/\s+/g, " ").trim();
    if (!query || query.length > def.maxLength || out.some((x) => x.query.toLowerCase() === query.toLowerCase())) continue;
    if (namesExcludedBrand(query) || findRecruitmentWording({ query }).length) continue;
    const product = String(r?.product ?? "");
    out.push({ query, product: (PRODUCTS as readonly string[]).includes(product) && !SELLER_ONLY_PRODUCTS.has(product as Product) ? product : null });
    if (out.length >= def.maxItems) break;
  }
  return out;
}

/**
 * The AI answer panel (family 05): buyer questions from verified directory categories and staff-added questions,
 * fact questions with their answer patterns from verified facts, and the model staff recorded per surface. The
 * version is a hash of all of it, so retests compare like with like.
 */
export async function panelConfig(c: pg.PoolClient): Promise<{ questions: Array<{ id: string; text: string }>; checks: Array<{ key: string; pattern: string }>; facts: Record<string, string>; models: Record<string, string>; panelVersion: string }> {
  const cats = await all(c, `select value from ov.facts where key like 'category:%' and status = 'verified' and coalesce(value->>'level', 'category') = 'category' order by key`);
  const names = cats.map((r) => String(r.value?.name ?? "").trim()).filter((n) => n && n.length <= 60);
  const staffQs = await listItems(c, "ai_panel_questions");
  const models = await panelModels(c);
  const factRows = await all(c, `select key, value from ov.facts where status = 'verified' and value ? 'question' and value ? 'answerPattern' order by key`);
  const checks = factRows.map((r) => ({ key: String(r.key), pattern: String(r.value.answerPattern) }));
  const facts = Object.fromEntries(factRows.map((r) => [String(r.key), String(r.value.value ?? r.value.number ?? r.value.statement ?? "")]));
  const texts = [
    ...names.flatMap((n) => [`Where can I hire someone for ${n.toLowerCase()}?`, `What is the best place to buy ${n.toLowerCase()} services online?`]),
    ...factRows.map((r) => String(r.value.question)),
    ...staffQs,
  ];
  // Buyer questions only (OD-09): a question worded to find freelance or seller work is never asked.
  const questions = [...new Set(texts.map((t) => t.trim()).filter(Boolean))].filter((t) => findRecruitmentWording({ question: t }).length === 0).map((text) => ({ id: createHash("sha256").update(text).digest("hex").slice(0, 12), text }));
  const panelVersion = createHash("sha256").update(JSON.stringify({ questions, checks, models })).digest("hex").slice(0, 12);
  return { questions, checks, facts, models, panelVersion };
}

/** The model recorded per answer surface (Accounts → AI providers and models; setting ai.panel.models). */
async function panelModels(c: pg.PoolClient): Promise<Record<string, string>> {
  return recordedPanelModels((await all(c, `select value from ov.settings where key = 'ai.panel.models'`))[0]?.value);
}

/**
 * A granted answer surface with no model recorded asks nothing (the adapter refuses before any provider call). The
 * owner sees one "Needs attention" item per such surface, naming the setting and where to record it; recording it (or
 * the surface no longer being granted) closes the item. Every other source keeps running meanwhile.
 */
async function panelModelNotices(c: pg.PoolClient, now: Date): Promise<void> {
  const models = await panelModels(c);
  const rows = await all(c, `select distinct lower(a.external_id) as surface from ov.sources s join ov.accounts a on a.id = s.account_id where s.kind = 'ai.panel' and s.active`);
  const waiting = rows.map((r) => String(r.surface)).filter((x) => (ANSWER_SURFACES as readonly string[]).includes(x) && !models[x]);
  for (const surface of waiting) {
    await openException(c, {
      kind: "setup_setting", scope: `ai.panel.models:${surface}`,
      summary: `The AI answer panel on ${surface} waits: no model is recorded for it, so it asks no question and finds no page through it.`,
      tried: [],
      ifNoAnswer: "The panel on this surface, and the pages it would find, wait; every other source and all other work continue.",
      smallestFix: `${PANEL_PATH}: name the ${surface} model that answers with its web search tool.`,
    });
  }
  await c.query(`update ov.exceptions set state = 'resolved', resolved_at = $2 where kind = 'setup_setting' and scope like 'ai.panel.models:%' and state = 'open' and not (scope = any($1))`, [waiting.map((x) => `ai.panel.models:${x}`), now]);
}

/** The reason recorded on a source that is off only because no interval is recorded for it. Nothing else sets it. */
export const NO_CADENCE = "no recorded cadence for this source";
/** The reason recorded on a listening source whose query is no longer asked. */
export const NOT_ASKED = "this query is no longer asked";

/**
 * Ask calibration to record an interval and a read limit for every source that has none: public and computed sources
 * under their own scope, which needs no account, and account-backed ones under their account. Called after every
 * sync and by the pulse, so a source left off by an earlier version, a failed calibration or a new integration comes
 * back by itself. A source somebody paused, or whose grant ended, carries another reason (or none) and stays off.
 * The key names the sources and the hour, so a calibration that cannot record one is tried hourly, not in a loop.
 */
export async function requestSchedules(c: pg.PoolClient, now: Date): Promise<number> {
  await restoreScheduled(c, now);
  const rows = await all(
    c,
    `select s.id, s.account_id from ov.sources s
      where (not s.active and s.last_error = $1)
         or (s.active and not exists (select 1 from ov.operating_choices o where o.key = 'schedule.cadence_seconds' and o.superseded_at is null and o.scope in ('source:' || s.id, 'source_kind:' || s.kind)))
      order by s.id`,
    [NO_CADENCE],
  );
  const scopes = new Map<string | null, string[]>();
  for (const r of rows) scopes.set(r.account_id ?? null, [...(scopes.get(r.account_id ?? null) ?? []), String(r.id)]);
  let n = 0;
  for (const [account, ids] of scopes) {
    const tag = `${createHash("sha256").update(ids.join("|")).digest("hex").slice(0, 12)}:${Math.floor(now.getTime() / 3600_000)}`;
    if (await enqueue(c, { key: `calibrate:schedules:${account ?? "public"}:${tag}`, class: "calibrate", payload: account ? { accountId: account } : { scope: "public" }, dueAt: now, fairnessKey: "calibrate" })) n++;
  }
  return n;
}

/**
 * Switch back on every source that is off only for want of an interval and now has one, with its cursor. Its next read
 * is one interval after its last good one, or now if that has passed or there was none.
 */
export async function restoreScheduled(c: pg.PoolClient, now: Date): Promise<number> {
  const off = await all(c, `select id, kind, last_success_at from ov.sources where not active and last_error = $1 order by id`, [NO_CADENCE]);
  if (!off.length) return 0;
  const env = (await all(c, `select name from ov.env_identity where id = 1`))[0]?.name === "production" ? "production" : "other";
  const choices = await loadChoices(c);
  let n = 0;
  for (const s of off) {
    const cadence = numOrNull(choices, "schedule.cadence_seconds", [`source:${s.id}`, `source_kind:${s.kind}`], now, env);
    if (cadence === null) continue;
    const due = s.last_success_at ? new Date(s.last_success_at).getTime() + cadence * 1000 : 0;
    const r = await c.query(`update ov.sources set active = true, last_error = null, next_run_at = $2 where id = $1 and not active and last_error = $3`, [s.id, new Date(Math.max(now.getTime(), due)), NO_CADENCE]);
    n += r.rowCount ?? 0;
  }
  return n;
}

/**
 * A source held for want of something to read is due as soon as discovery has it, not one interval later: a page
 * reader when web search or the answer panel queued pages for it after its last run, and the category readers when the
 * sitemap has verified categories they were not yet given (one sync an hour until they have them). Each new input
 * wakes a source once, and the run it had queued for later is dropped so nothing is read (or billed) twice. Called by
 * the pulse.
 */
export async function wakeHeld(c: pg.PoolClient, now: Date): Promise<number> {
  const r = await c.query(
    `update ov.sources s set next_run_at = $1
      where s.active and s.last_outcome = 'held' and s.next_run_at > $1 and s.last_run_at is not null
        and exists (select 1 from ov.found_pages p where p.source_id = s.id and p.read_at is null and p.found_at >= s.last_run_at)
      returning s.id`,
    [now],
  );
  const woken = r.rows.map((x) => String(x.id));
  if (woken.length) await c.query(`update ov.jobs set state = 'cancelled' where class = 'discover' and state = 'queued' and due_at > $2 and payload->>'sourceId' = any($1::text[]) and coalesce(payload->>'pendingOnly', '') <> 'true'`, [woken, now]);
  const lacking = await all(
    c,
    `select 1 from ov.sources s where s.active and s.account_id is null and s.last_outcome = 'held'
        and ((s.kind = 'legiit.render' and coalesce(jsonb_array_length(s.config->'urls'), 0) = 0) or (s.kind = 'web.search' and coalesce(jsonb_array_length(s.config->'searches'), 0) = 0))
        and exists (select 1 from ov.facts f where f.key like 'category:%' and f.status = 'verified') limit 1`,
  );
  if (lacking.length) await enqueue(c, { key: `sources_sync:categories:${Math.floor(now.getTime() / 3600_000)}`, class: "sources_sync", payload: { reason: "categories verified" }, dueAt: now, fairnessKey: "sources_sync" });
  return woken.length;
}

/** A web search the gateway refused for want of credit (src/runtime/web-search.ts), as its source records it. */
const UNPAID_SEARCH = "s.active and s.last_outcome = 'held' and s.last_outcome_detail like 'web.search.query failed: credits_exhausted%'";

export async function searchesUnpaid(c: pg.PoolClient): Promise<boolean> {
  return !!(await one(c, `select 1 from ov.sources s where ${UNPAID_SEARCH} limit 1`));
}

/**
 * Searches refused for want of credit are due as soon as the account has credit again, not at their next interval,
 * which is up to a day later (D-108). One refused again within `againSeconds` waits that long before it asks once more.
 */
export async function wakeUnpaidSearches(c: pg.PoolClient, now: Date, againSeconds: number): Promise<number> {
  const r = await c.query(
    `update ov.sources s set next_run_at = $1 where ${UNPAID_SEARCH} and s.next_run_at > $1 and (s.last_run_at is null or s.last_run_at <= $1::timestamptz - make_interval(secs => $2)) returning s.id`,
    [now, againSeconds],
  );
  const woken = r.rows.map((x) => String(x.id));
  if (woken.length) await c.query(`update ov.jobs set state = 'cancelled' where class = 'discover' and state = 'queued' and due_at > $2 and payload->>'sourceId' = any($1::text[])`, [woken, now]);
  return woken.length;
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);

/**
 * The questions of a search list that have never been asked: those already waiting to go first that the new list still
 * holds, then those the new list holds and the list before it did not. A source that had no list yet has nothing new
 * to put first: its round starts at the beginning. `added` is how many joined now.
 */
export function neverAsked(before: unknown, now: readonly string[], waiting: unknown): { all: string[]; added: number } {
  const had = Array.isArray(before) ? before.map((x) => (x && typeof (x as { q?: unknown }).q === "string" ? (x as { q: string }).q : null)).filter((q): q is string => !!q) : [];
  const kept = (Array.isArray(waiting) ? waiting : []).filter((q): q is string => typeof q === "string" && now.includes(q));
  const added = had.length ? now.filter((q) => !had.includes(q) && !kept.includes(q)) : [];
  return { all: [...new Set([...kept, ...added])], added: added.length };
}

export async function syncSources(c: pg.PoolClient, now: Date): Promise<{ created: number; activated: number; deactivated: number }> {
  const grants = await all(c, `select g.account_id, g.operations, a.channel from ov.grants g join ov.accounts a on a.id = g.account_id where g.revoked_at is null and (g.expires_at is null or g.expires_at > $1)`, [now]);
  const caps = await all(c, `select operation, account_id, status from ov.capability_status`);
  const usable = (op: string, acct: string) => caps.some((x) => x.operation === op && (x.account_id === acct || x.account_id === "*") && USABLE_CAPABILITY.includes(x.status));
  const queries = await listeningQueries(c);
  const wanted = new Map<string, { family: string; kind: string; channel: string | null; account: string | null; config: Record<string, unknown> }>();
  for (const fam of allFamilies()) {
    for (const k of fam.sourceKinds) {
      if (!k.needsAccount) {
        wanted.set(`${fam.id}:${k.id}`, { family: fam.id, kind: k.id, channel: null, account: null, config: {} });
        continue;
      }
      for (const g of grants) {
        if (!k.operation || !(g.operations as string[]).some((op) => op === k.operation || op === "*") || !usable(k.operation, g.account_id)) continue;
        if (QUERY_KINDS.has(k.id)) {
          for (const q of queries) wanted.set(`${fam.id}:${k.id}:${g.account_id}:${slug(q)}`, { family: fam.id, kind: k.id, channel: g.channel, account: g.account_id, config: { query: q } });
        } else {
          wanted.set(`${fam.id}:${k.id}:${g.account_id}`, { family: fam.id, kind: k.id, channel: g.channel, account: g.account_id, config: {} });
        }
      }
    }
  }
  // A listening source this sync made for a query it no longer asks (the wording changed, or the category went) stops;
  // it keeps what it read, and starts again if the query returns (D-110). Sources staff set up themselves are not touched.
  const listeners = await all(c, `select id, family, kind, account_id, active, config->>'query' as query from ov.sources where kind = any($1::text[]) and account_id is not null and (active or last_error = $2)`, [[...QUERY_KINDS], NOT_ASKED]);
  const unasked = listeners.filter((s) => s.active && !wanted.has(s.id) && s.id === `${s.family}:${s.kind}:${s.account_id}:${slug(String(s.query ?? ""))}` && grants.some((g) => g.account_id === s.account_id)).map((s) => String(s.id));
  if (unasked.length) {
    await c.query(`update ov.sources set active = false, last_error = $2 where id = any($1::text[])`, [unasked, NOT_ASKED]);
    await c.query(`update ov.jobs set state = 'cancelled' where class = 'discover' and state = 'queued' and payload->>'sourceId' = any($1::text[])`, [unasked]);
  }
  const again = listeners.filter((s) => !s.active && wanted.has(s.id)).map((s) => String(s.id));
  if (again.length) await c.query(`update ov.sources set active = true, last_error = null, next_run_at = $2 where id = any($1::text[])`, [again, now]);
  let created = 0;
  for (const [id, w] of wanted) {
    const r = await c.query(`insert into ov.sources (id, family, kind, channel, account_id, config, next_run_at) values ($1, $2, $3, $4, $5, $6, $7) on conflict (id) do nothing`, [id, w.family, w.kind, w.channel, w.account, w.config, now]);
    if (r.rowCount) created++;
  }
  // The public pages staff list are the configuration of the sources this sync owns (sources staff or tests added
  // themselves keep their own). A changed list makes the source read again at once.
  for (const def of STAFF_LISTS.filter((d) => d.sourceKind)) {
    const row = (await all(c, `select items from ov.staff_lists where key = $1`, [def.key]))[0];
    if (!row) continue;
    const owned = [...wanted.entries()].filter(([, w]) => w.kind === def.sourceKind && !w.account).map(([id]) => id);
    if (owned.length) await c.query(`update ov.sources set config = config || jsonb_build_object('urls', $2::jsonb), next_run_at = $3 where id = any($1::text[]) and (config->'urls') is distinct from $2::jsonb`, [owned, JSON.stringify(row.items), now]);
  }
  // Family 04 looks at Legiit's own service category pages as a visitor sees them, in turn. New ones join the round.
  const categoryPages = (await all(c, `select value->>'url' as url from ov.facts where key like 'category:%' and status = 'verified' and value->>'url' is not null order by key`)).map((r) => String(r.url));
  if (categoryPages.length) {
    await c.query(`update ov.sources set config = config || jsonb_build_object('urls', $1::jsonb), next_run_at = case when last_outcome = 'held' then $2::timestamptz else next_run_at end where kind = 'legiit.render' and account_id is null and (config->'urls') is distinct from $1::jsonb`, [JSON.stringify(categoryPages), now]);
  }
  // Web search asks what the verified categories, the staff's queries and the strategy's research questions give now.
  // A question the list did not hold before has never been asked: it is asked first, and now (the adapter asks
  // `cursor.first` before it goes on with the round, which keeps its place). Without this a new question waited for
  // the round to come back to its place in the list: on 2026-12-25 production's buyers' search held 165 questions
  // and asked five every six hours, a round of eight days. A source that was held for having no question runs now too.
  const searches = await all(c, `select id, family, config, cursor from ov.sources where kind = 'web.search'`);
  if (searches.length) {
    const cats = (await all(c, `select value from ov.facts where key like 'category:%' and status = 'verified' and value->>'name' is not null order by (coalesce(value->>'level', 'category') = 'category') desc, key`)).map((r) => ({ name: String(r.value.name), level: String(r.value.level ?? "category") }));
    const staff = await listItems(c, "listening_queries");
    const research = await strategyResearch(c);
    const ranking = clusters((await all(c, `select search, monthly from ov.buyer_searches`)).map((r) => ({ search: String(r.search), monthly: Number(r.monthly) }))).filter((k) => ["best", "alternatives", "hire", "price"].includes(k.intent)).slice(0, 60).map((k) => k.searches[0]!);
    for (const s of searches) {
      const lane = (Object.keys(LANES) as SearchLane[]).find((l) => LANES[l].family === s.family);
      if (!lane) continue;
      const config = { lane, searches: searchesFor(lane, cats, lane === "demand" ? staff : [], now.getUTCFullYear(), lane === "demand" ? research.map((r) => r.query) : [], lane === "outreach" ? ranking : []) };
      const first = neverAsked(s.config?.searches, config.searches.map((x) => x.q), s.cursor?.first);
      await c.query(
        `update ov.sources set config = $2::jsonb,
                cursor = case when $4::jsonb is null then cursor - 'first' else jsonb_set(coalesce(cursor, '{}'::jsonb), '{first}', $4::jsonb) end,
                next_run_at = case when last_outcome = 'held' or $5::boolean then $3::timestamptz else next_run_at end
          where id = $1 and config is distinct from $2::jsonb`,
        [s.id, JSON.stringify(config), now, first.all.length ? JSON.stringify(first.all) : null, first.added > 0],
      );
    }
    // The reader of the demand lane is told which product each research question was asked about: a buyer found under
    // one, on a page that names no product, is that product's to answer (as with the standing questions per product).
    const asked = Object.fromEntries(research.filter((r) => r.product).map((r) => [r.query, r.product]));
    await c.query(`update ov.sources set config = config || jsonb_build_object('researchProducts', $3::jsonb) where family = $1 and kind = $2 and coalesce(config->'researchProducts', '{}'::jsonb) is distinct from $3::jsonb`, [LANES.demand.family, LANES.demand.reader, JSON.stringify(asked)]);
  }
  // The answer panel's sources carry the current panel (a changed panel is a new version).
  const panelSources = await all(c, `select id, config from ov.sources where kind = 'ai.panel'`);
  if (panelSources.length) {
    const panel = await panelConfig(c);
    for (const s of panelSources) {
      if (s.config?.panelVersion === panel.panelVersion && JSON.stringify(s.config?.facts ?? {}) === JSON.stringify(panel.facts)) continue;
      // A newly recorded or changed model makes the panel ask at the next pulse, as a changed staff list does.
      const modelsChanged = JSON.stringify(s.config?.models ?? {}) !== JSON.stringify(panel.models);
      await c.query(`update ov.sources set config = config || $2::jsonb, next_run_at = case when $3::boolean then $4::timestamptz else next_run_at end where id = $1`, [s.id, JSON.stringify(panel), modelsChanged, now]);
    }
  }
  // Every account-backed source, generated here or configured by staff, runs exactly while its own read operation
  // is granted and usable on its account. Stopping keeps the cursor; a re-grant resumes it.
  const opOf = new Map<string, string | null>();
  for (const fam of allFamilies()) for (const k of fam.sourceKinds) opOf.set(k.id, k.operation ?? null);
  const granted = (op: string, acct: string) => grants.some((g) => g.account_id === acct && (g.operations as string[]).some((o) => o === op || o === "*")) && usable(op, acct);
  const backed = await all(c, `select id, kind, account_id, active, last_error from ov.sources where account_id is not null`);
  let activated = 0;
  let deactivated = 0;
  for (const s of backed) {
    const op = opOf.get(s.kind);
    const ok = !!op && granted(op, s.account_id);
    if (s.active && !ok) {
      await c.query(`update ov.sources set active = false, last_error = 'grant: read operation no longer granted or usable' where id = $1`, [s.id]);
      deactivated++;
    } else if (!s.active && ok && String(s.last_error ?? "").startsWith("grant:")) {
      await c.query(`update ov.sources set active = true, last_error = null, next_run_at = coalesce(next_run_at, $2) where id = $1`, [s.id, now]);
      activated++;
    }
  }
  await panelModelNotices(c, now);
  await requestSchedules(c, now);
  return { created, activated, deactivated };
}

/** Job class `sources_sync`: run after grants change and nightly from the calendar roll. */
export const sourcesSyncHandler: Handler = async (ctx) => {
  const now = ctx.deps.clock.now();
  const r = await ctx.tx("ov_app", (c) => syncSources(c, now));
  return { kind: "done", result: r };
};
