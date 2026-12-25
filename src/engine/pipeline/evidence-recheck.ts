/**
 * Re-reading of what was kept from public pages under an earlier evidence rule (D-067; evidence-rule.ts).
 *
 * Each page is fetched again through the public page reader, which costs nothing, and what was kept from it is judged
 * again by code against the page's own content, posts and dates. Where a model made the reading, the reader (the
 * extraction role, one call for the page) is asked what each kept passage is: who is speaking and what they are doing
 * (rule 5). While no qualified reader is available the page waits, and what was kept from it stays held.
 *
 * - A passage whose writer is not a customer (a job advertisement, a provider's own pitch, a partner programme), or
 *   in which the reader no longer finds a statement of anyone's own, is withdrawn with that reason.
 * - A buyer need whose quote is not in the discussion's own posts, whose writer is offering their own services, or
 *   whose page can no longer be read to check, is withdrawn with its reason. One that stands gets the page's own dates
 *   and how current it is.
 * - A reading made by code from the page (an invitation, a mention, a resource list) is made again from the page's
 *   own content; one the page's own content no longer gives is withdrawn.
 * - Every open opportunity resting on those findings is rebuilt from what still stands, by its own family. With
 *   nothing left it is retired with the reason. Where what it says or links to changed, the unsent work made from the
 *   earlier reading is retired and the opportunity is planned again. A private draft written from the earlier reading
 *   is retired too, and the opportunity is planned again, so what a person sees next is what the current rules make
 *   of it. Nothing already sent is touched and nothing is deleted.
 * - When everything has been read again, what was counted up from those findings (demand seen from a country) is
 *   withdrawn with the opportunities resting on it, and counted again from what stands.
 */
import type pg from "pg";
import type { Handler } from "../runner";
import { enqueue, LeaseLost } from "../jobs";
import { all, one } from "../../db/pool";
import { redact } from "../../core/redact";
import { EVIDENCE_RULE, demandRejection, quoteAt } from "../../families/evidence";
import { familyById, sourceKindById } from "../../families/registry";
import { foundPageRelevance } from "../../families/sources";
import type { FamilyContext, FindingDraft, FindingRow, OpportunityDraft, SourceKindDef } from "../../families/types";
import type { DiscoveryItem } from "../../providers/types";
import { wakeStrategyAfterRereading } from "./strategy-wake";
import { OUTDATED_FINDING, PAGE_OPERATION, outdatedCount, pageKinds } from "../evidence-rule";
import { OPEN_OPPORTUNITY_SQL, retireOpportunity, retireUnsentWork, type Open } from "../content-clearance";
import { loadChoices, numOrNull } from "../choices";
import { envClass } from "../deps";
import { RoleRefused, runRole } from "../../roles/harness";
import { familyContext } from "./context";
import { evidenceStrengthOf, extractorInput, findingDraftsFrom, intakeGate, registerDestinations, topicIn, underRule } from "./discover";

/** A page that cannot be read is tried at this many runs before what was kept from it is withdrawn as unverifiable. */
const TRIES = 3;

interface Tally {
  pages: number;
  kept: number;
  withdrawn: number;
  unread: number;
  opportunities: number;
  retired: number;
  workRetired: number;
  /** Pages a model read whose reader could not be asked in this run, and why. */
  waiting?: number;
  waitingFor?: string;
}

/**
 * What the reader's refusal says when it was asked about a page and gave nothing usable: no answer in time, an answer
 * in the wrong form from every tested model, or a request the provider rejected. Each is about that one page. A missing
 * model, a provider that takes no calls and a model served under another name are not: nobody was asked, the page
 * waits and no try is counted.
 */
const READER_GAVE_NOTHING: Record<string, string> = { timeout: "it did not answer in time", schema_invalid: "its answer did not have the form a reading needs", error: "the request was rejected" };
/**
 * After this many such refusals in a row, with no page read in between, the reader itself is in doubt and the rest of
 * the run does not ask it: one bad hour at the provider costs tries on a few pages, never on all of them.
 */
const IN_A_ROW = 3;

export const evidenceRecheckHandler: Handler = async (ctx) => {
  const { deps, now } = ctx;
  const reg = deps.providers.op(PAGE_OPERATION);
  if (!reg?.adapter.read) return { kind: "done", result: { rule: EVIDENCE_RULE, skipped: "no public page reader is registered" } };
  const read = reg.adapter.read.bind(reg.adapter);
  const kinds = pageKinds();
  const env = envClass(deps);
  const leaseUntil = ctx.job.lease_until ? new Date(ctx.job.lease_until).getTime() : null;
  const tally: Tally = { pages: 0, kept: 0, withdrawn: 0, unread: 0, opportunities: 0, retired: 0, workRetired: 0 };
  const done: string[] = [];
  let noReader = false;
  let nothingInARow = 0;
  for (;;) {
    // Stop with a third of the lease left; what is left continues in the next run.
    if (leaseUntil !== null && leaseUntil - deps.clock.now().getTime() < (leaseUntil - now.getTime()) / 3) break;
    const next = await ctx.tx("ov_app", (c) =>
      // What has not been tried yet comes first, so a page that keeps failing never holds the others back.
      one(c, `select f.source_id, f.url from ov.findings f join ov.sources s on s.id = f.source_id where ${OUTDATED_FINDING} and not ((f.source_id || ' ' || f.url) = any($3::text[])) order by ((f.meta->'evidenceRecheck'->>'tries') is not null), f.created_at, f.id limit 1`, [EVIDENCE_RULE, kinds, done]),
    );
    if (!next) break;
    done.push(`${next.source_id} ${next.url}`);
    const source = await ctx.tx("ov_app", (c) => one(c, `select * from ov.sources where id = $1`, [next.source_id]));
    const kind = source ? sourceKindById(source.kind) : undefined;
    if (!source || !kind) continue;
    if (noReader && kind.extraction !== "code") {
      const held = await ctx.tx("ov_app", (c) => one(c, `select count(*)::int as n from ov.findings f join ov.sources s on s.id = f.source_id where f.source_id = $3 and f.url = $4 and ${OUTDATED_FINDING}`, [EVIDENCE_RULE, kinds, next.source_id, next.url]));
      tally.unread += Number(held?.n ?? 0);
      tally.waiting = (tally.waiting ?? 0) + 1;
      continue;
    }
    let item: DiscoveryItem | null = null;
    let failure: string | null = null;
    try {
      ctx.usage.providerCalls++;
      const choices = await ctx.tx("ov_app", (c) => loadChoices(c));
      const params = { ...kind.params?.({ config: { ...source.config, urls: [next.url] }, cursor: {}, choice: (key) => numOrNull(choices, key, [`source:${source.id}`], now, env) }), urls: [next.url], maxItems: 1 };
      const res = await read(deps.providerCtx, { operation: PAGE_OPERATION, accountId: source.account_id, externalAccountId: null, cursor: {}, params });
      item = (res.items as DiscoveryItem[]).find((it) => it.url === next.url) ?? null;
      if (!item) {
        const skipped = (Array.isArray(res.cursor?.skipped) ? res.cursor.skipped : []) as Array<{ url: string; reason: string }>;
        const errors = (Array.isArray(res.cursor?.errors) ? res.cursor.errors : []) as Array<{ url: string; failure: string }>;
        failure = String(skipped.find((x) => x.url === next.url)?.reason ?? errors.find((x) => x.url === next.url)?.failure ?? "the page reader returned nothing for it").slice(0, 300);
      }
    } catch (e) {
      failure = redact((e as Error).message).slice(0, 300);
    }
    // Who is speaking in what a model read from this page (rule 5): the reader is asked once for the page. With no
    // qualified reader available the page waits for the next run, and what was kept from it stays held.
    let readings: FindingDraft[] | null = null;
    const page = item;
    // Asked only where code lets a kept passage stand: one it rejects needs no second opinion.
    const kept = page && kind.extraction !== "code" ? await ctx.tx("ov_app", (c) => all<{ quote: string; meta: Record<string, any> | null }>(c, `select f.quote, f.meta from ov.findings f join ov.sources s on s.id = f.source_id where f.source_id = $3 and f.url = $4 and ${OUTDATED_FINDING}`, [EVIDENCE_RULE, kinds, next.source_id, next.url])) : [];
    if (page && kept.some((f) => !f.meta?.signal && quoteAt(page.text, String(f.quote)) >= 0 && !demandRejection(page, String(f.quote)))) {
      try {
        const run = await runRole(deps, "extractor", extractorInput(source.kind, page, now), { purpose: "live", jobId: ctx.job.id, usage: ctx.usage });
        readings = findingDraftsFrom(run, page, source.id);
        nothingInARow = 0;
      } catch (e) {
        if (e instanceof LeaseLost || !(e instanceof RoleRefused)) throw e;
        const gaveNothing = Object.hasOwn(READER_GAVE_NOTHING, e.code);
        if (gaveNothing && ++nothingInARow <= IN_A_ROW) {
          // The reader was asked about this page and gave nothing usable. That is a try, like a page that could not be
          // loaded: it is asked for again at later runs, and after the last try what was kept from it is withdrawn.
          // Without the count a page the reader can never read would stay "not yet tried" for good, and everything
          // that waits for the re-reading (a scheduled strategy among it) would wait with it.
          failure = `the reader could not read the page again: ${READER_GAVE_NOTHING[e.code]}`;
          item = null;
        } else {
          tally.unread += kept.length;
          tally.waiting = (tally.waiting ?? 0) + 1;
          tally.waitingFor = `${e.code}: ${redact(e.message).slice(0, 200)}`;
          // Every other page read by a model would be refused the same way: stop asking in this run.
          if (gaveNothing || ["no_model", "no_model_choice", "not_certified", "no_qualified_model"].includes(e.code)) noReader = true;
          continue;
        }
      }
    }
    const r = await ctx.tx("ov_app", (c) => recheckPage(c, { source, kind, url: String(next.url), item, failure, readings, now }));
    tally.pages++;
    for (const k of ["kept", "withdrawn", "unread", "opportunities", "retired", "workRetired"] as const) tally[k] += r[k];
  }
  const left = await ctx.tx("ov_app", async (c) => {
    const n = await outdatedCount(c);
    // What one run could not finish continues right away; a page that could not be read is tried again at the next hour.
    if (n > tally.unread && tally.pages) await enqueue(c, { key: `evidence_recheck:${EVIDENCE_RULE}:${now.toISOString()}`, class: "evidence_recheck", payload: { rule: EVIDENCE_RULE, continued: true }, dueAt: now, fairnessKey: "evidence_recheck" });
    // With everything read again, what was counted up from those findings is counted again from what stands.
    if (n === 0) {
      const r = await recount(c, now);
      tally.withdrawn += r.withdrawn;
      tally.retired += r.retired;
      tally.workRetired += r.workRetired;
    }
    if (tally.opportunities) await enqueue(c, { key: `select:${Math.floor(now.getTime() / 60_000)}`, class: "select", payload: {}, dueAt: now, fairnessKey: "select" });
    // A strategy run that waited for this reading starts at the next pulse once nothing is left untried.
    await wakeStrategyAfterRereading(c, now);
    return n;
  });
  return { kind: "done", result: { rule: EVIDENCE_RULE, ...tally, left } };
};

/** Findings that are a count of other findings (demand seen from a country), made by code from what was stored. */
const COUNTED_KINDS = ["country_opportunity"];

/**
 * Conclusions counted up under an earlier rule from findings that have now been read again: withdrawn, with the open
 * opportunities resting on them and everything unsent made from those, and counted again at their source's next run
 * from what stands. Nothing is deleted.
 */
async function recount(c: pg.PoolClient, now: Date): Promise<{ withdrawn: number; retired: number; workRetired: number }> {
  const out = { withdrawn: 0, retired: 0, workRetired: 0 };
  const rows = await all<{ id: string; source_id: string | null }>(c, `select f.id, f.source_id from ov.findings f where f.kind = any($2) and coalesce(nullif(f.meta->>'evidenceRule', '')::numeric, 0) < $1 and not (f.meta ? 'withdrawn') order by f.created_at, f.id for update`, [EVIDENCE_RULE, COUNTED_KINDS]);
  if (!rows.length) return out;
  const reason = "the findings it was counted from were read again under the current rules, and it is counted again from what stands";
  const ids = rows.map((r) => r.id);
  await c.query(`update ov.findings set evidence_strength = 0, fresh_until = $2, meta = meta || $3 where id = any($1::uuid[])`, [ids, now, { withdrawn: { reason, at: now.toISOString(), rule: EVIDENCE_RULE }, evidenceRule: EVIDENCE_RULE }]);
  out.withdrawn = ids.length;
  const opps = await all<{ id: string }>(c, `select o.id from ov.opportunities o where o.finding_ids && $1::uuid[] and ${OPEN_OPPORTUNITY_SQL} order by o.created_at, o.id for update`, [ids]);
  for (const o of opps) {
    out.workRetired += await retireForEvidence(c, o, `its evidence did not stand when it was read again: ${reason}`, now);
    out.retired++;
  }
  const sources = [...new Set(rows.map((r) => r.source_id).filter((x): x is string => !!x))];
  if (sources.length) await c.query(`update ov.sources set next_run_at = $2 where id = any($1) and active and (next_run_at is null or next_run_at > $2)`, [sources, now]);
  return out;
}

type PageCheck = { source: any; kind: SourceKindDef; url: string; item: DiscoveryItem | null; failure: string | null; readings?: FindingDraft[] | null; now: Date };

const words = (t: string): string[] => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").filter(Boolean);
const flat = (t: string): string => words(t).join(" ");

/**
 * The reader's reading of the passage a finding was kept for: the same passage, else one that contains it or lies
 * inside it, else the one sharing most of its words (at least half). When the page holds one kept passage and the
 * reader found one, they are the same statement told in other words. Null when the reader found nothing like it.
 */
export function readingOf(readings: FindingDraft[], f: { quote: string; dedupe_key?: string | null }, alone = false): FindingDraft | null {
  const exact = readings.find((r) => r.dedupeKey && r.dedupeKey === f.dedupe_key) ?? readings.find((r) => flat(r.quote) === flat(f.quote));
  if (exact) return exact;
  const q = flat(f.quote);
  const inside = readings.find((r) => { const x = flat(r.quote); return x.length >= 20 && q.length >= 20 && (x.includes(q) || q.includes(x)); });
  if (inside) return inside;
  const mine = new Set(words(f.quote));
  let best: FindingDraft | null = null;
  let share = 0;
  for (const r of readings) {
    const theirs = new Set(words(r.quote));
    const both = [...mine].filter((w) => theirs.has(w)).length;
    const s = both / Math.max(1, Math.min(mine.size, theirs.size));
    if (s > share) { share = s; best = r; }
  }
  if (best && share >= 0.5) return best;
  return alone && readings.length === 1 ? readings[0]! : null;
}

/** Everything kept from one page under an earlier rule, judged again, with the opportunities that rest on it. */
async function recheckPage(c: pg.PoolClient, p: PageCheck): Promise<Omit<Tally, "pages">> {
  const out = { kept: 0, withdrawn: 0, unread: 0, opportunities: 0, retired: 0, workRetired: 0 };
  const { source, kind, now } = p;
  const rows = await all<FindingRow & { dedupe_key: string }>(c, `select f.* from ov.findings f join ov.sources s on s.id = f.source_id where f.source_id = $3 and f.url = $4 and ${OUTDATED_FINDING} order by f.created_at, f.id for update of f`, [EVIDENCE_RULE, pageKinds(), source.id, p.url]);
  if (!rows.length) return out;
  const withdraw = async (f: FindingRow, reason: string) => {
    await c.query(`update ov.findings set evidence_strength = 0, fresh_until = $2, meta = meta || $3 where id = $1`, [f.id, now, { withdrawn: { reason, at: now.toISOString(), rule: EVIDENCE_RULE }, evidenceRule: EVIDENCE_RULE }]);
    out.withdrawn++;
  };
  if (!p.item) {
    for (const f of rows) {
      const tries = Number(f.meta?.evidenceRecheck?.tries ?? 0) + 1;
      if (tries >= TRIES) await withdraw(f, `the page could not be read again to check it (${p.failure ?? "no reason given"})`);
      else {
        await c.query(`update ov.findings set meta = meta || $2 where id = $1`, [f.id, { evidenceRecheck: { tries, last: p.failure, at: now.toISOString() } }]);
        out.unread++;
      }
    }
  } else {
    // The page as its reader was given it: with how it was found, and its relevance from its own content.
    const found = rows.map((f) => f.meta?.found).find((x) => x && typeof x === "object") ?? null;
    const topics = found ? (await all(c, `select value->>'name' as name from ov.facts where key like 'category:%' and status = 'verified' and coalesce(value->>'level', 'category') = 'category' and value->>'name' is not null order by key`)).map((r) => String(r.name)) : [];
    const item: DiscoveryItem = found ? { ...p.item, meta: { ...p.item.meta, found, relevance: foundPageRelevance(p.item.text, topics) } } : p.item;
    const again = kind.extraction === "code" ? (kind.toFindings?.([item], { id: source.id, config: source.config ?? {} }, now) ?? []) : [];
    // What the page's own content shows now, matched to what was kept: the same reading, else the same kind. A page
    // whose content shows something else than was kept (a "resource list" that was its menu, on a page that in fact
    // invites articles) keeps its finding as what the page does show, with what it was recorded.
    const same = new Map<string, FindingDraft>();
    const taken = new Set<FindingDraft>();
    for (const f of rows) {
      const d = again.find((x) => !taken.has(x) && x.dedupeKey === f.dedupe_key) ?? again.find((x) => !taken.has(x) && x.kind === f.kind);
      if (d) {
        same.set(f.id, d);
        taken.add(d);
      }
    }
    for (const f of rows) {
      let kept: FindingDraft | null = null;
      let reason = "";
      let was: string | null = null;
      if (kind.extraction === "code") {
        kept = same.get(f.id) ?? null;
        if (!kept) {
          const other = again.find((x) => !taken.has(x) && !!x.dedupeKey);
          if (other && !(await one(c, `select 1 from ov.findings where dedupe_key = $1`, [other.dedupeKey]))) {
            kept = other;
            taken.add(other);
            was = f.kind;
          }
        }
        if (!kept) reason = "the page's own content does not show this: it was read from the page's navigation, a list of related pages or another part that is not its content, or the page has changed";
      } else if (quoteAt(item.text, f.quote) < 0) {
        reason = "the quote is not in the page's own content: it was read from a list of related topics or another part of the page that is not the discussion, or the page has changed";
      } else {
        reason = demandRejection(item, f.quote) ?? "";
        // Who is speaking, as the reader reads the passage now. A reading that already says so is not asked for again.
        let said: Record<string, unknown> = {};
        if (!reason && p.readings && !f.meta?.signal) {
          const r = readingOf(p.readings, f, rows.length === 1);
          const m = (r?.meta ?? {}) as Record<string, unknown>;
          if (!r) reason = "the reader, asked again, finds no statement of a customer's own in this passage";
          else if (typeof m.notDemand === "string") reason = m.notDemand;
          else said = { buyerIntent: m.buyerIntent, ...(m.signal ? { signal: m.signal } : {}), ...(m.who ? { who: m.who } : {}), ...(m.wants ? { wants: m.wants } : {}) };
        }
        if (!reason) {
          const stored: Record<string, any> = { ...f.meta, ...said };
          const draft: FindingDraft = {
            kind: f.kind, summary: f.summary, quote: f.quote, url: f.url, observedAt: now,
            // A product taken from the search it was found under is worked out again from that search.
            products: typeof stored.productFrom === "string" ? [] : f.products,
            evidenceStrength: evidenceStrengthOf(item, typeof stored.statedTimeframe === "string" ? stored.statedTimeframe : null),
            freshUntil: null,
            meta: { buyerIntent: stored.buyerIntent, language: stored.language, country: stored.country, service: stored.service, statedTimeframe: stored.statedTimeframe ?? null, author: item.author ?? null, itemKind: item.kind, metrics: item.metrics ?? {},
              ...(stored.signal ? { signal: stored.signal } : {}), ...(stored.who ? { who: stored.who } : {}), ...(stored.wants ? { wants: stored.wants } : {}), ...item.meta },
            dedupeKey: f.dedupe_key,
          };
          kept = kind.refine ? kind.refine(draft, item, { id: source.id, config: source.config ?? {} }) : draft;
          if (!kept) reason = "it is not a buyer's own request under the current rules";
        }
      }
      if (!kept) {
        await withdraw(f, reason);
        continue;
      }
      const k = underRule(kind, kept);
      await c.query(`update ov.findings set summary = $2, quote = $3, products = $4, evidence_strength = $5, fresh_until = $6, meta = $7, kind = $8, dedupe_key = $9 where id = $1`, [
        f.id, k.summary.slice(0, 500), k.quote.slice(0, 2000), k.products, k.evidenceStrength, k.freshUntil,
        { ...k.meta, rereadAt: now.toISOString(), ...(was ? { reread: { was, why: "the page's own content shows this, not what was first kept from another part of the page" } } : {}) },
        was ? k.kind : f.kind, was ? k.dedupeKey : f.dedupe_key,
      ]);
      out.kept++;
    }
  }

  // The open opportunities resting on these findings, each rebuilt by its own family from what still stands.
  const opps = await all<Open & { family: string; origin: string; state: string; finding_ids: string[]; deadline: string | Date | null }>(c, `select o.* from ov.opportunities o where o.finding_ids && $1::uuid[] and ${OPEN_OPPORTUNITY_SQL} order by o.created_at, o.id for update of o`, [rows.map((f) => f.id)]);
  let fctx: FamilyContext | null = null;
  for (const o of opps) {
    out.opportunities++;
    const fs = await all<FindingRow>(c, `select * from ov.findings where id = any($1::uuid[]) order by created_at, id`, [o.finding_ids]);
    // Its other findings still wait to be read again: it is rebuilt when the last of them has been.
    if ((await one(c, `select 1 from ov.findings f join ov.sources s on s.id = f.source_id where f.id = any($3::uuid[]) and ${OUTDATED_FINDING} limit 1`, [EVIDENCE_RULE, pageKinds(), o.finding_ids]))) continue;
    const stands = fs.filter((f) => !f.meta?.withdrawn);
    const family = familyById(o.family);
    fctx ??= await familyContext(c, now);
    const draft = stands.length && family ? (family.fromFindings(fctx, stands).find((d) => d.origin === o.origin && d.findingIds.some((id) => o.finding_ids.includes(id))) ?? null) : null;
    if (!draft) {
      const why = fs.map((f) => f.meta?.withdrawn?.reason).find((x) => typeof x === "string") ?? "nothing its family acts on is left of its evidence";
      out.workRetired += await retireForEvidence(c, o, `its evidence did not stand when the page was read again: ${why}`, now);
      out.retired++;
      continue;
    }
    const gate = intakeGate({ ...draft, topic: topicIn(draft.meta) });
    if (gate.outcome === "retire") {
      await retireOpportunity(c, o, gate, now);
      out.retired++;
      continue;
    }
    out.workRetired += await rebuild(c, o, draft, gate, now);
  }
  return out;
}

/** Retire an opportunity whose evidence did not stand, with everything unsent made from it. */
async function retireForEvidence(c: pg.PoolClient, o: { id: string }, reason: string, now: Date): Promise<number> {
  const n = await retireUnsentWork(c, o.id, reason, now);
  await c.query(
    `update ov.opportunities o set state = 'retired', updated_at = $2, decision = jsonb_strip_nulls(jsonb_build_object('reason', $3::text, 'at', $4::text, 'evidenceRule', $5::int, 'earlier', decision))
      where o.id = $1 and (o.state in ('detected', 'scored', 'selected') or (o.state = 'acted' and not exists (select 1 from ov.work_orders w where w.opportunity_id = o.id and w.state <> 'retired')))`,
    [o.id, now, reason, now.toISOString(), EVIDENCE_RULE],
  );
  return n;
}

/** Keys an opportunity's record takes from its evidence: replaced by what the evidence says now. */
const FROM_EVIDENCE = ["notOffered", "notOfferedWhy", "servicePage", "serviceEvidence", "demand", "saidAt", "speakerLastActive", "evidenceRule", "awaitingDestination"];

/**
 * Bring an open opportunity in line with its evidence as it stands now. Where what it says, whom it is for or where
 * it links changed, the unsent work made from the earlier reading is retired and the opportunity is planned again from
 * the start; otherwise its work stays. Returns the work orders retired.
 */
async function rebuild(c: pg.PoolClient, o: Open & { state: string; deadline: string | Date | null }, d: OpportunityDraft, gate: ReturnType<typeof intakeGate>, now: Date): Promise<number> {
  const before = o.meta ?? {};
  const meta: Record<string, unknown> = Object.fromEntries(Object.entries(before).filter(([k]) => !FROM_EVIDENCE.includes(k)));
  Object.assign(meta, d.meta ?? {});
  // What work made from it would say, link to or be aimed at: its angle (an older discussion's says so), its page, its
  // products, whether Legiit has the service at all, and whether it is a request somebody is making now.
  const lasting = (x: unknown) => typeof x === "string" && x !== "current";
  const changed = d.angle !== o.angle || (d.destinationUrl ?? null) !== (o.destination_url ?? null) || (meta.servicePage ?? null) !== (before.servicePage ?? null) || d.products.join() !== (o.products ?? []).join() || !!meta.notOffered !== !!before.notOffered || lasting(meta.demand) !== lasting(before.demand);
  let retired = 0;
  let gateId: string | null = null;
  // A private draft was written from the earlier reading. It is never sent, so it is ended and the opportunity is
  // planned again from the current one: what a person sees next is what the current rules make of it (another draft,
  // or the reason there is none), with the earlier draft kept on record.
  const drafted = !changed && !!(await one(c, `select 1 from ov.work_orders w where w.opportunity_id = $1 and w.preview and w.state <> 'retired' limit 1`, [o.id]));
  if (drafted) retired = await retireUnsentWork(c, o.id, "evidence read again: this draft was written from an earlier reading of its source, and the opportunity is planned again from the current one", now);
  if (changed) {
    retired = await retireUnsentWork(c, o.id, "evidence read again: the opportunity changed and is planned again from its current evidence", now);
    gateId = (await one(c, `insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome, violations) values ('intake', 'opportunity', $1, $2, $3, $4, $5, $6) returning id`, [o.dedupe_key ?? o.id, gate.subjectHash, gate.ruleVersion, gate.passed, gate.outcome, JSON.stringify(gate.violations)]))!.id;
    await registerDestinations(c, d, now);
  }
  // Planned again where it changed and nothing made from it remains; an opportunity with work still standing keeps its state.
  const replan = (changed || drafted) && !(await one(c, `select 1 from ov.work_orders w where w.opportunity_id = $1 and w.state <> 'retired' limit 1`, [o.id]));
  await c.query(
    `update ov.opportunities set finding_ids = $2, products = $3, objective = $4, audience_intents = $5, angle = $6, destination_url = $7, locale = $8, deadline = $9, components = $10, meta = $11,
            intake_gate_id = coalesce($12, intake_gate_id), next_check_at = case when state in ('detected', 'scored') or $13 then $14 else next_check_at end,
            state = case when $13 then 'detected' else state end, updated_at = $15
      where id = $1`,
    [o.id, d.findingIds, d.products, d.objective, d.audienceIntents, d.angle, d.destinationUrl ?? null, d.locale ?? null, d.deadline ?? null, d.components, meta, gateId, replan, d.nextCheckAt > now ? d.nextCheckAt : now, now],
  );
  return retired;
}
