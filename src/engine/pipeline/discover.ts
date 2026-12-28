/**
 * Discovery job: one per active source and due time. Reads new items since the cursor (a provider read, a public
 * fetch or Overvoid's own tables), stores signals, turns new items into findings (the tool-less extractor for raw
 * text, code for structured readings), lets the family turn findings into evidence-bearing opportunities, and
 * runs the intake seller gate before anything is scored. A quiet source finishes without a model call.
 */
import { createHash } from "node:crypto";
import { qualify } from "../../families/qualify";
import type pg from "pg";
import type { Handler, JobCtx } from "../runner";
import { envClass } from "../deps";
import { all, one } from "../../db/pool";
import { loadChoices, numOrNull, valueOrNull } from "../choices";
import { enqueue } from "../jobs";
import { LeaseLost } from "../jobs";
import { openException, resolveException } from "../exceptions";
import { redact } from "../../core/redact";
import { runRole, RoleRefused, type RoleRun } from "../../roles/harness";
import { observeLiveState } from "./live-state";
import { isBlogPage } from "../../families/blog-pages";
import { joinOpenChange, settlePages } from "./page-changes";
import { blockPage, contentVerdict, existingContentOf, withContentBlock } from "../content-clearance";
import { cadenceFromRecord, recordRetests } from "./retest";
import { untrusted, type RoleInput, type RoleOutput } from "../../roles/specs";
import { canonicalJson } from "../../core/canonical";
import { evaluateSellerRule } from "../../core/policy/seller-rule";
import { destinationGroup } from "../../core/measurement";
import { familyById, sourceKindById } from "../../families/registry";
import type { FamilyContext, FamilyModule, FindingDraft, FindingRow, OpportunityDraft, SourceKindDef } from "../../families/types";
import type { DiscoveryItem } from "../../providers/types";
import { familyContext } from "./context";
import { continueFoundPages, queueFoundPages, readFoundPages, startFoundReaders } from "./found-pages";
import { BUYER_READER, researchUnread, wakeStrategyAfterResearch } from "./strategy-wake";
import { claimSignals, markDone, pendingCount, queuePending, recordRead, release, type ReadOutcome, type SavedSignal } from "./signals";
import { NO_CADENCE, requestSchedules } from "./sources-sync";
import { evidenceClassOfEnv } from "../../core/types";
import { EVIDENCE_RULE } from "../../families/evidence";
import { PAGE_OPERATION } from "../evidence-rule";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export const discoverHandler: Handler = async (ctx) => {
  const { deps } = ctx;
  const now = deps.clock.now();
  const env = envClass(deps);
  const sourceId = String(ctx.job.payload.sourceId);
  const source = await ctx.tx("ov_app", (c) => one(c, `select * from ov.sources where id = $1`, [sourceId]));
  if (!source || !source.active) return { kind: "done", result: { skipped: "inactive" } };
  // A recovery run works off signals saved earlier and reads nothing, so it leaves the source's schedule alone.
  const pendingOnly = ctx.job.payload.pendingOnly === true;
  // A run that only goes on reading the pages found for this reader (found-pages.ts continueFoundPages). Like a
  // recovery run it leaves the source's own reading, its schedule and its cursor alone.
  const foundOnly = ctx.job.payload.foundOnly === true;
  const kind = sourceKindById(source.kind);
  const family = familyById(source.family);
  if (!kind || !family) return { kind: "dead", error: `unknown source kind ${source.kind} or family ${source.family}` };
  // A run of the source's own series is its read for one due time, and every later due time gets its own run (the
  // run that sets it queues one, or the next pulse does). So a series run whose source has since been given a later
  // due time was overtaken: another run read the source in between (a list changed, a question was new, a search was
  // widened, two runs fell into one pulse), and this one ends without reading and queues nothing. Without this every
  // early read left a second series behind, each run queuing its own successor: on 2026-12-25 production's buyers'
  // search ran in three such series, twelve times a day on a recorded interval of six hours.
  const ownSeries = !pendingOnly && !foundOnly && ctx.job.payload.widened !== true && ctx.job.key.startsWith(`discover:${source.id}:`);
  if (ownSeries && source.next_run_at && new Date(source.next_run_at).getTime() - new Date(ctx.job.due_at).getTime() >= 1) {
    return { kind: "done", result: { skipped: "another run read this source since this one was queued", nextRunAt: new Date(source.next_run_at).toISOString() } };
  }

  // 1. Read new items.
  let items: DiscoveryItem[] = [];
  let computed: FindingDraft[] = [];
  let cursor = source.cursor ?? {};
  let held: string | null = null;
  let foundRead = 0;
  let foundLoaded = 0;
  if (pendingOnly) {
    // nothing is read
  } else if (kind.compute) {
    computed = await ctx.tx("ov_app", async (c) => {
      const choices = await loadChoices(c);
      return kind.compute!(c, { id: source.id, config: source.config }, now, (key) => valueOrNull(choices, key, [`source:${source.id}`, `source_kind:${source.kind}`, "global"], now, envClass(deps)));
    });
  } else if (kind.operation) {
    const reg = deps.providers.op(kind.operation);
    if (!reg?.adapter.read) return finishSource(ctx, source, now, { outcome: "failed", error: `no read adapter for ${kind.operation}` });
    let externalAccountId: string | null = null;
    if (kind.needsAccount) {
      const ok = await ctx.tx("ov_app", (c) =>
        one(
          c,
          `select a.external_id from ov.accounts a join ov.grants g on g.account_id = a.id and g.revoked_at is null and (g.expires_at is null or g.expires_at > $3) and ($2 = any(g.operations) or '*' = any(g.operations))
            join ov.capability_status s on s.operation = $2 and s.account_id = a.id and s.status not in ('blocked', 'degraded', 'needs_connection', 'unsupported')
           where a.id = $1`,
          [source.account_id, kind.operation, now],
        ),
      );
      if (!ok) return finishSource(ctx, source, now, { outcome: "held", error: `read ${kind.operation} not granted or not usable for ${source.account_id}` });
      externalAccountId = ok.external_id;
    }
    const choices = await ctx.tx("ov_app", (c) => loadChoices(c));
    const maxReads = numOrNull(choices, "listening.max_reads_per_cycle", [`source:${source.id}`, `source_kind:${source.kind}`], now, env);
    // A page reader's staff list is optional direction: with none it reads only the pages discovery found for it.
    const hasUrls = (Array.isArray(source.config?.urls) && source.config.urls.length > 0) || typeof source.config?.url === "string";
    // Or the pages are worked out now from what waits for them (a published page's current revision).
    const wanted = !foundOnly && kind.pagesToRead ? await ctx.tx("ov_app", (c) => kind.pagesToRead!(c, { id: source.id, cursor }, maxReads ?? 1, now)) : null;
    const listed = !foundOnly && (wanted ? wanted.length > 0 : (!kind.readsFoundPages && !kind.heldWithoutUrls) || hasUrls);
    // With nothing to read, a read would report success and mean nothing: the source says what it waits for instead.
    if (!listed && !foundOnly && kind.heldWithoutUrls) held = kind.heldWithoutUrls;
    if (listed) {
      ctx.usage.providerCalls++;
      try {
        const res = await reg.adapter.read(deps.providerCtx, { operation: kind.operation, accountId: source.account_id, externalAccountId, cursor, params: { ...kind.params?.({ config: source.config, cursor, choice: (key) => numOrNull(choices, key, [`source:${source.id}`, ...(source.account_id ? [`account:${source.account_id}`] : [])], now, env) }), ...(wanted ? { urls: wanted } : {}), maxItems: maxReads ?? undefined } });
        items = res.items as DiscoveryItem[];
        cursor = res.cursor;
        await ctx.tx("ov_app", (c) => resolveException(c, "source_setup", `operation:${kind.operation}`, now));
      } catch (e) {
        const error = redact((e as Error).message).slice(0, 500);
        // The read cannot work until something outside it changes (a setting, a credential, credit, a plan): the source
        // is held, not failing, and one item says what is missing. It is never recorded as a read that found nothing.
        const cls = (e as { failure?: { class?: string } }).failure?.class;
        const needsSetup = cls !== undefined && ["setup_required", "missing_credential", "credits_exhausted", "plan_limit"].includes(cls);
        if (needsSetup) {
          await ctx.tx("ov_app", (c) => openException(c, {
            kind: "source_setup", scope: `operation:${kind.operation}`, summary: `${reg.spec.title} is waiting: ${error}`, tried: [source.id],
            ifNoAnswer: "Only the sources that use this read wait, and each tries again at its next interval; all other sources and work continue.",
            smallestFix: cls === "credits_exhausted" ? "The provider's prepaid credit is used up. Adding credit is the owner's own choice, made with the provider; the source resumes by itself at its next run." : cls === "missing_credential" ? "Connect or correct the account under Connections." : "Add the missing setting named here; the source resumes by itself.",
          }));
        }
        return finishSource(ctx, source, now, { outcome: needsSetup ? "held" : "failed", error });
      }
    }
    if (kind.readsFoundPages) {
      const found = await readFoundPages((fn) => ctx.tx("ov_app", fn), reg.adapter.read.bind(reg.adapter), deps.providerCtx, source, kind, choices, now, env, ctx.job.lease_until ? new Date(ctx.job.lease_until) : null, foundOnly);
      if (found.read) ctx.usage.providerCalls++;
      items = [...items, ...found.items];
      foundRead = found.read;
      foundLoaded = found.read - found.failed;
      // Nothing listed and nothing found to read is a wait with a reason, not a successful empty read.
      if (!listed && !found.read && !foundOnly) held = "no page to read yet: waits for pages web search and the answer panels find, or a page added to its staff list";
    }
  }

  // 2. Store signals; only new ones go further. Each stays pending until its findings are stored.
  const evidenceClass = evidenceClassOfEnv(deps.env.name);
  const fresh: Array<{ id: string; item: DiscoveryItem }> = [];
  await ctx.tx("ov_app", async (c) => {
    for (const it of items) {
      const r = await one(c, `insert into ov.signals (source_id, external_id, observed_at, payload, hash, evidence_class, extraction) values ($1,$2,$3,$4,$5,$6,'pending') on conflict (source_id, external_id) do nothing returning id`, [source.id, it.externalId, new Date(it.observedAt), it, sha(canonicalJson(it)), evidenceClass]);
      if (r) fresh.push({ id: r.id, item: it });
    }
  });

  // Pages the new readings point to (the pages an answer engine cited, a prospect page inviting guests) are queued
  // for the page readers, each once (found-pages.ts).
  // The readers start on them at the next pulse; they do not wait for their own next scheduled look.
  if (kind.pages && fresh.length) {
    await ctx.tx("ov_app", async (c) => {
      if (await queueFoundPages(c, { id: source.id, kind }, fresh, now, evidenceClass)) await startFoundReaders(c, numOrNull(await loadChoices(c), "jobs.max_attempts", ["job_class:discover"], now, env) ?? 1, now);
    });
  }

  // A first-party record the source keeps current (the catalog feed's seller status) is updated from every new
  // reading before any finding is made from it, so the audience and send gates read the record as of this read.
  if (kind.apply && kind.operation) await ctx.tx("ov_app", (c) => kind.apply!(c, fresh.map((x) => x.item), { id: source.id, config: source.config }, now, items));

  // A page read again that differs from the state a waiting change was prepared against voids that change, which is
  // prepared again against the current page (live-state.ts).
  const observed = fresh.filter((x) => x.item.url && typeof x.item.meta?.stateHash === "string" && x.item.meta.stateHash);
  if (observed.length) {
    await ctx.tx("ov_app", async (c) => {
      for (const { item } of observed) await observeLiveState(c, { url: item.url, stateHash: String(item.meta!.stateHash), before: item.meta?.body !== undefined ? { title: item.text, body: item.meta?.body ?? null } : null }, now);
    });
  }

  // The retest record: a source that asks the same thing again sets its own interval from how often the answers
  // actually change (retest.ts).
  if (kind.retest && fresh.length) {
    const decl = kind.retest;
    const rec = await ctx.tx("ov_app", (c) => recordRetests(c, source.id, fresh.map((x) => x.item), decl, evidenceClass, now));
    if (rec.keys.length) {
      await ctx.tx("ov_learning", async (c) => cadenceFromRecord(c, { sourceId: source.id, keys: rec.keys, decl, choices: await loadChoices(c), env: envClass(deps), evidenceClass, now }));
    }
  }

  // 3. Findings, from this run's new signals and from any saved earlier that were never processed. Each batch of
  // signals is marked done in the transaction that stores its findings, so none is processed twice and none is lost.
  const total = { findings: 0, opportunities: 0, retired: 0 };
  const add = (r: { findingIds: string[]; opportunities: number; retired: number }) => {
    total.findings += r.findingIds.length;
    total.opportunities += r.opportunities;
    total.retired += r.retired;
  };
  if (computed.length) add(await ctx.tx("ov_app", (c) => ingestFindings(c, family, computed.map((f) => ({ ...f, signalIds: [] })), source.id, evidenceClass, now)));
  const limits = await ctx.tx("ov_app", (c) => loadChoices(c));
  const perRun = Math.max(fresh.length, numOrNull(limits, "listening.max_reads_per_cycle", [`source:${source.id}`, `source_kind:${source.kind}`], now, env) ?? CATCH_UP);
  const todo = await ctx.tx("ov_app", (c) => claimSignals(c, source.id, ctx.job.id, perRun));
  let waitReason: string | null = null;
  if (todo.length && kind.extraction === "code") {
    add(await ctx.tx("ov_app", async (c) => {
      const drafts = (kind.toFindings?.(todo.map((x) => x.item), { id: source.id, config: source.config }, now) ?? []).map((f) => {
        const sig = todo.find((x) => x.item.url === f.url || f.dedupeKey.includes(x.item.externalId));
        return { ...underRule(kind, f), signalIds: sig ? [sig.id] : [] };
      });
      const r = await ingestFindings(c, family, drafts, source.id, evidenceClass, now);
      // Open proposals for the pages just read follow the page as it stands now (page-changes.ts).
      await settlePages(c, todo.map((x) => x.item).filter((it) => it.kind === "post").map((it) => it.url), now);
      await markDone(c, todo.map((x) => x.id));
      return r;
    }));
  } else if (todo.length) {
    waitReason = await extractSignals(ctx, source, kind, family, todo, evidenceClass, now, add);
  }

  if (total.opportunities) await ctx.tx("ov_app", (c) => enqueue(c, { key: `select:${Math.floor(now.getTime() / 60_000)}`, class: "select", payload: {}, dueAt: now, fairnessKey: "select" }));
  return finishSource(ctx, source, now, {
    outcome: held && !fresh.length ? "held" : fresh.length || total.findings ? "read" : "unchanged",
    detail: waitReason ?? held, cursor, pendingOnly, items: items.length, newItems: fresh.length,
    found: total.findings, opportunities: total.opportunities, retired: total.retired, foundRead, foundLoaded,
  });
};

/**
 * A finding read from a public page records the evidence rule it was read under (families/evidence.ts), without the
 * page reader's working data (the positions of the page's posts, the text of its other parts), which stays with the
 * saved signal.
 */
export function underRule<T extends FindingDraft>(kind: Pick<SourceKindDef, "operation">, f: T): T {
  if (kind.operation !== PAGE_OPERATION) return f;
  const { posts: _posts, pageRest: _rest, contactPageText: _contact, ...meta } = (f.meta ?? {}) as Record<string, unknown>;
  return { ...f, meta: { ...meta, evidenceRule: EVIDENCE_RULE } };
}

/** Saved signals one run takes where the source has no recorded read limit (it is about to get one). */
const CATCH_UP = 25;

/**
 * Model extraction, one signal at a time, each stored with its findings before the next is asked. Stops when no
 * qualified model may extract (the rest stay pending and one item is raised), when the job's lease is running out
 * (the rest go to a recovery run) or when no model answers (a provider problem: everything goes back uncounted and the
 * job retries later). An item whose own answer keeps failing is set aside after three tries and holds up nothing.
 */
async function extractSignals(ctx: JobCtx, source: any, kind: SourceKindDef, family: FamilyModule, todo: SavedSignal[], evidenceClass: string, now: Date, add: (r: { findingIds: string[]; opportunities: number; retired: number }) => void): Promise<string | null> {
  const { deps } = ctx;
  const leaseUntil = ctx.job.lease_until ? new Date(ctx.job.lease_until).getTime() : null;
  const left = new Map(todo.map((x) => [x.id, x]));
  const failed: Array<{ id: string; error: Error }> = [];
  let outage: Error | null = null;
  let done = 0;
  let reason: string | null = null;
  for (const { id, item } of todo) {
    // Stop with a third of the lease left, so the last extraction and its write always finish inside it.
    if (leaseUntil !== null && leaseUntil - deps.clock.now().getTime() < (leaseUntil - now.getTime()) / 3) {
      reason = "more saved signals than one run can process: the rest continue in the next run";
      break;
    }
    if (kind.skip?.(item)) {
      await ctx.tx("ov_app", (c) => markDone(c, [id]));
      left.delete(id);
      done++;
      continue;
    }
    try {
      const run = await runRole(deps, "extractor", extractorInput(source.kind, item, now), { purpose: "live", jobId: ctx.job.id, usage: ctx.usage });
      const drafts: Array<FindingDraft & { signalIds: string[] }> = [];
      for (const extracted of findingDraftsFrom(run, item, source.id)) {
        const refined = kind.refine ? kind.refine(extracted, item, { id: source.id, config: source.config }) : extracted;
        if (refined) drafts.push({ ...underRule(kind, refined), signalIds: [id] });
      }
      add(await ctx.tx("ov_app", async (c) => {
        const r = await ingestFindings(c, family, drafts, source.id, evidenceClass, now);
        await markDone(c, [id]);
        return r;
      }));
      left.delete(id);
      done++;
    } catch (e) {
      if (e instanceof LeaseLost) throw e;
      if (e instanceof RoleRefused && ["no_model", "no_model_choice", "not_certified", "no_qualified_model"].includes(e.code)) {
        // The extraction capability is not in live use: signals are kept and extracted once it is (queuePending).
        await ctx.tx("ov_app", (c) => openException(c, { kind: "capability", scope: "capability:extract", summary: `Discovery cannot extract findings: ${e.message}`, tried: [source.id], ifNoAnswer: "Signals keep being stored; findings are extracted once the capability passes its check. Other work continues.", smallestFix: "Configure a model provider; the private model check then runs automatically." }));
        reason = "no qualified model may read these yet: saved, and processed once one is";
        break;
      }
      if (!(e instanceof RoleRefused) || e.code === "timeout" || e.code === "unavailable") {
        outage = e as Error;
        break;
      }
      failed.push({ id, error: e });
      left.delete(id);
    }
  }
  await ctx.tx("ov_app", async (c) => {
    await release(c, [...left.keys()], null, false);
    for (const f of failed) await release(c, [f.id], redact(String(f.error.message)), true);
    if (done) await resolveException(c, "capability", "capability:extract", now);
  });
  if (outage) throw outage;
  return reason;
}

/**
 * Findings in: stored once by their dedupe key, then the family's tickets, then its opportunities through the intake
 * seller gate. The discovery handler and the family acceptance cases both enter here, so a case exercises exactly
 * what discovery does with what it found.
 */
export async function ingestFindings(c: pg.PoolClient, family: FamilyModule, drafts: Array<FindingDraft & { signalIds: string[] }>, sourceId: string, evidenceClass: string, now: Date): Promise<{ findingIds: string[]; opportunities: number; retired: number }> {
  const fctx = await familyContext(c, now);
  const rows: FindingRow[] = [];
  for (const d of drafts) {
    const r = await one<FindingRow>(
      c,
      `insert into ov.findings (family, signal_ids, kind, summary, quote, url, observed_at, baseline, products, evidence_strength, fresh_until, meta, source_id, dedupe_key)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) on conflict (dedupe_key) do nothing returning *`,
      [family.id, d.signalIds, d.kind, d.summary.slice(0, 500), d.quote.slice(0, 2000), d.url, d.observedAt, d.baseline ?? {}, d.products, d.evidenceStrength, d.freshUntil, d.meta ?? {}, sourceId, d.dedupeKey],
    );
    if (r) rows.push(r);
  }
  let opportunities = 0;
  let retired = 0;
  if (!rows.length) return { findingIds: [], opportunities, retired };
  for (const t of family.tickets?.(fctx, rows) ?? []) {
    await c.query(`insert into ov.tickets (family, url, kind, detail, dedupe_key) values ($1,$2,$3,$4,$5) on conflict (dedupe_key) do nothing`, [family.id, t.url, t.kind, t.detail, t.dedupeKey]);
  }
  for (const o of family.fromFindings(fctx, rows)) {
    const res = await insertOpportunity(c, o, evidenceClass, now);
    if (res === "inserted") opportunities++;
    // A page that now waits for its current revision is read at the next pulse, not at the source's next interval.
    if (res === "inserted" && o.workKind === "modify_published" && isBlogPage(String(o.meta?.liveUrl ?? ""))) {
      await c.query(`update ov.sources set next_run_at = $1 where kind = 'blog.revisions' and active and next_run_at > $1`, [now]);
    }
    if (res === "retired") retired++;
  }
  return { findingIds: rows.map((r) => r.id), opportunities, retired };
}

/**
 * Direct first-party or primary-source evidence scores higher than second-hand mentions. Attention to the item adds
 * up to 0.4. A need the writer dates in their own words ("we need B2B leads today") is direct evidence that the need
 * is real and current, which attention alone does not show: it adds 0.1 (a labelled starting weight, DECISIONS D-026).
 */
/** What the extractor is given for one source item (the private gate builds its extraction cases the same way). */
export function extractorInput(sourceKind: string, item: DiscoveryItem, now: Date): RoleInput<"extractor"> {
  return { source: { kind: sourceKind, url: item.url, fetchedAt: now.toISOString() }, item: untrusted(item.text, sourceKind), hints: { products: ["marketplace", "command_center", "legiit_leads"], audiences: ["buyers_of_services", "agency_owners"] } };
}

/**
 * What discovery keeps from one extraction: each finding whose quote is in the source, with the time frame only where
 * the quote states it in those words (the model cannot add urgency). The private gate scores extractions through this
 * same function, so a gate case judges what discovery would actually do with the model's output.
 */
export function findingDraftsFrom(run: Pick<RoleRun<RoleOutput<"extractor">>, "output" | "defects">, item: DiscoveryItem, sourceId: string): FindingDraft[] {
  const out: FindingDraft[] = [];
  for (const f of run.output.findings) {
    if (run.defects.some((d) => d.detail === f.quote.slice(0, 80))) continue; // a quote not found in the source is dropped
    const timeframe = f.statedTimeframe && f.statedTimeframe.trim().length >= 3 && f.quote.toLowerCase().includes(f.statedTimeframe.trim().toLowerCase()) ? f.statedTimeframe.trim() : null;
    // Who is speaking decides whether this can be a buyer at all (qualify.ts): a job advertisement, a provider's own
    // pitch and a partner programme never are, whatever they mention.
    const q = qualify(f.signal ?? null, f.buyerIntent);
    out.push({
      kind: f.kind,
      summary: f.topic,
      quote: f.quote,
      url: f.url || item.url,
      observedAt: new Date(item.observedAt),
      products: f.productHint === "unknown" ? [] : [f.productHint],
      evidenceStrength: evidenceStrengthOf(item, timeframe),
      freshUntil: null,
      meta: {
        buyerIntent: q.buyerIntent, language: f.language, country: f.country, service: f.service, statedTimeframe: timeframe, author: item.author ?? null, itemKind: item.kind, metrics: item.metrics ?? {},
        // What the writer is doing, who they say they are and what they want, as read from the text (the brief is written from these).
        ...(f.signal ? { signal: f.signal } : {}), ...(f.speaker ? { who: f.speaker.slice(0, 200) } : {}), ...(f.wants ? { wants: f.wants.slice(0, 300) } : {}), ...(q.notDemand ? { notDemand: q.notDemand } : {}),
        ...item.meta,
      },
      dedupeKey: `${sourceId}:${item.externalId}:${sha(f.quote).slice(0, 12)}`,
    });
  }
  return out;
}

export function evidenceStrengthOf(item: DiscoveryItem, statedTimeframe: string | null = null): number {
  const m = item.metrics ?? {};
  const engagement = Number(m.replies ?? 0) + Number(m.likes ?? 0) + Number(m.views ?? 0) / 100;
  return Math.min(1, 0.5 + Math.min(0.4, engagement / 50) + (item.kind === "query" || item.kind === "page" ? 0.1 : 0) + (statedTimeframe ? 0.1 : 0));
}

/** Intake gate (before scoring), then insert. Recruitment is retired here with its reason and goes no further. */
export function intakeGate(o: Pick<OpportunityDraft, "objective" | "products" | "angle" | "destinationUrl" | "audienceIntents"> & { topic?: string | null }) {
  return evaluateSellerRule("intake", { objective: o.objective, products: o.products, creative: { text: o.angle, ...(o.topic ? { title: o.topic } : {}), ctas: [], links: o.destinationUrl ? [o.destinationUrl] : [] }, targeting: { intents: o.audienceIntents, descriptors: [], sellerOnly: o.products.some((p) => p === "seller_plus" || p === "seller_advertising"), expansion: { lookalike: false, broadMatch: false, interestExpansion: false } } });
}

/** What a planned article is about, where the opportunity records it. */
export const topicIn = (meta: Record<string, unknown> | null | undefined): string | null => (typeof meta?.topic === "string" && meta.topic.trim() ? meta.topic : null);

/** The exact pages an opportunity's work will link to enter the directory unrendered and are rendered right away. */
export async function registerDestinations(c: pg.PoolClient, o: Pick<OpportunityDraft, "registerDestinations">, now: Date): Promise<void> {
  for (const d of o.registerDestinations ?? []) {
    const r = await c.query(`insert into ov.destinations (url, destination_class, destination_group, product, status) values ($1, $2, $3, $4, 'unknown') on conflict (url) do nothing`, [d.url, d.destinationClass, destinationGroup(d.url), d.product]);
    // Rendered right away and alone: the six-hourly sweep keeps the whole directory current.
    if (r.rowCount) await enqueue(c, { key: `destination_check:registered:${d.url}`, class: "destination_check", payload: { via: "registered", urls: [d.url] }, dueAt: now, fairnessKey: "destination_check" });
  }
}

export async function insertOpportunity(c: pg.PoolClient, o: OpportunityDraft, evidenceClass: string, now: Date = o.nextCheckAt): Promise<"inserted" | "duplicate" | "retired" | "merged"> {
  const exists = await one(c, `select id from ov.opportunities where dedupe_key = $1`, [o.dedupeKey]);
  if (exists) return "duplicate";
  let gate = intakeGate({ ...o, topic: topicIn(o.meta) });
  // Work on a page, video or episode that already exists is judged by who that content speaks to, before it is scored
  // (content-clearance.ts). A page once found recruiting is never taken up again.
  const page = gate.outcome === "retire" ? null : await existingContentOf(c, o.meta);
  const verdict = page ? await contentVerdict(c, page) : null;
  if (page && verdict?.kind === "recruits") {
    if (!verdict.recorded) await blockPage(c, page, verdict.reason);
    gate = withContentBlock(gate, verdict.reason);
  }
  // One proposal per page: a new reason to change a page joins the one already open for it (page-changes.ts).
  if (gate.outcome === "pass" && (await joinOpenChange(c, o, now))) return "merged";
  const g = await one(c, `insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome, violations) values ('intake', 'opportunity', $1, $2, $3, $4, $5, $6) returning id`, [o.dedupeKey, gate.subjectHash, gate.ruleVersion, gate.passed, gate.outcome, JSON.stringify(gate.violations)]);
  const state = gate.outcome === "retire" ? "retired" : gate.outcome === "skip" ? "declined" : "detected";
  // Exact pages the work will link to enter the directory unrendered; the destination check renders them (final URL,
  // offer, recruitment, parameters kept through redirects) before anything can link to them.
  if (state === "detected") await registerDestinations(c, o, now);
  await c.query(
    `insert into ov.opportunities (family, origin, finding_ids, products, objective, audience_intents, angle, channel, account_id, destination_url, mention_target, locale, deadline, next_check_at, state, owner_role, intake_gate_id, dedupe_key, evidence_class, work_kind, meta, components, decision)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23) on conflict (dedupe_key) do nothing`,
    [o.family, o.origin, o.findingIds, o.products, o.objective, o.audienceIntents, o.angle.slice(0, 1000), o.channel ?? null, o.accountId ?? null, o.destinationUrl ?? null, o.mentionTarget ?? null, o.locale ?? null, o.deadline ?? null, o.nextCheckAt, state, o.ownerRole, g!.id, o.dedupeKey, evidenceClass, o.workKind, o.meta ?? {}, o.components, gate.passed ? null : { reason: gate.outcome === "retire" ? "seller rule: recruitment" : "seller rule: seller-only audience not verifiable", violations: gate.violations }],
  );
  return gate.outcome === "retire" ? "retired" : "inserted";
}

interface SourceRun {
  outcome: ReadOutcome;
  detail?: string | null;
  error?: string;
  cursor?: Record<string, unknown>;
  pendingOnly?: boolean;
  items?: number;
  newItems?: number;
  found?: number;
  opportunities?: number;
  retired?: number;
  /** How many of the pages found for this reader the run read. */
  foundRead?: number;
  /** How many of those could be loaded. */
  foundLoaded?: number;
}

/** Records what the run did and when the source runs next. Every path through a discovery run ends here. */
async function finishSource(ctx: JobCtx, source: any, now: Date, r: SourceRun) {
  const env = envClass(ctx.deps);
  return ctx.tx("ov_app", async (c) => {
    const choices = await loadChoices(c);
    const waiting = await pendingCount(c, source.id);
    // What one run could not finish continues at the next pulse, in the same bounded size, without a new read.
    if (waiting && r.outcome !== "failed" && r.detail?.startsWith("more saved signals")) await queuePending(c, now, now.toISOString(), source.id);
    const record = (outcome: ReadOutcome, detail: string | null, nextRunAt: Date | null) => recordRead(c, { sourceId: source.id, jobId: ctx.job.id, at: now, outcome, detail, items: r.items, newItems: r.newItems, findings: r.found, opportunities: r.opportunities, waiting, nextRunAt });
    // Pages found for this reader that one run could not read are read at the next pulse, in the same bounded size,
    // and no longer wait for the source's next scheduled look (found-pages.ts). A run that loaded none starts
    // nothing: with nothing to read there is nothing to go on with, and when no page could be loaded (the pages are
    // gone, or fetching is down) trying again every pulse would only use up the pages' tries. A page that could not
    // be loaded is tried again at the reader's own scheduled look, as before: the runs that go on take untried pages.
    const kind = sourceKindById(source.kind);
    const maxAttempts = numOrNull(choices, "jobs.max_attempts", ["job_class:discover"], now, env) ?? 1;
    const stillFound = kind?.readsFoundPages && (r.foundLoaded ?? 0) > 0 ? await continueFoundPages(c, source, ctx.job.id, maxAttempts, now) : 0;
    const foundOnly = ctx.job.payload.foundOnly === true;
    // A strategy run that waits for the buyers' research goes on once nothing of it is left: no page to read and no
    // statement to take out, whichever run finished the last of it (another run may hold the rest; strategy-wake.ts).
    const researchDone = async () => {
      if (source.kind === BUYER_READER && !(await researchUnread(c))) await wakeStrategyAfterResearch(c, now);
    };
    if (r.pendingOnly || foundOnly) {
      const detail = foundOnly ? `read ${r.foundRead ?? 0} of the pages found earlier${stillFound ? `; ${stillFound} still to read` : ""}` : `processed signals saved earlier${waiting ? `; ${waiting} still waiting` : ""}`;
      await record(r.outcome, r.error ?? r.detail ?? detail, source.next_run_at ? new Date(source.next_run_at) : null);
      if (r.found) await c.query(`update ov.sources set last_found_at = $2 where id = $1`, [source.id, now]);
      await researchDone();
      return { kind: "done" as const, result: { ...r, waiting, ...(foundOnly ? { stillFound } : {}) } };
    }
    const cadence = numOrNull(choices, "schedule.cadence_seconds", [`source:${source.id}`, `source_kind:${source.kind}`], now, env);
    // Questions that have never been asked (cursor.first: sources-sync.ts writes it, the web search adapter asks them
    // before its round) are read from the source as it stands now, not as it stood when this run began: a list that
    // gained questions while the run was under way keeps them. What this run asked is taken off.
    const firstBefore: string[] = r.cursor ? (((await one(c, `select cursor from ov.sources where id = $1 for update`, [source.id]))?.cursor?.first as unknown[] | undefined) ?? []).filter((q): q is string => typeof q === "string") : [];
    const askedNow = new Set((Array.isArray(r.cursor?.ran) ? (r.cursor.ran as Array<{ q?: unknown }>) : []).map((x) => x?.q));
    const firstLeft = firstBefore.filter((q) => !askedNow.has(q));
    const cursor = r.cursor ? { ...r.cursor, first: firstLeft.length ? firstLeft : undefined } : null;
    if (cadence === null) {
      // No interval is recorded yet. The cursor is kept and calibration, which needs no account for a public or
      // computed source, records one and switches the source back on. A calibration that cannot raises the item.
      await c.query(`update ov.sources set active = false, cursor = coalesce($2, cursor), last_run_at = $3, last_found_at = case when $4::int > 0 then $3 else last_found_at end, last_error = $5 where id = $1`, [source.id, cursor, now, r.found ?? 0, NO_CADENCE]);
      await record(r.outcome === "read" ? "read" : "held", `${r.error ? `${r.error}; ` : ""}waits for its schedule to be recorded`, null);
      await requestSchedules(c, now); // or, where one was recorded while this ran, on again at once
      return { kind: "done" as const, result: { ...r, waiting: "schedule" } };
    }
    // They are not left for the next interval either: while a run that asked some leaves others, the source runs again
    // at the next pulse. A run that asked none of them (the search failed) waits its interval like any other.
    const askedFirst = firstLeft.length > 0 && firstLeft.length < firstBefore.length;
    const next = askedFirst ? now : new Date(now.getTime() + cadence * 1000);
    // A source whose configuration changed while it ran (a list saved, a panel model recorded) ran on the old one: it
    // runs again at the next pulse with the new one instead of waiting a whole cadence.
    await c.query(
      `update ov.sources set cursor = coalesce($2, cursor), last_run_at = $3, last_found_at = case when $4::int > 0 then $3 else last_found_at end,
         next_run_at = case when config is distinct from $7::jsonb then $3 else $5 end, last_error = $6 where id = $1`,
      [source.id, cursor, now, r.found ?? 0, next, r.error ?? null, JSON.stringify(source.config ?? {})],
    );
    const failures = await record(r.outcome, r.error ?? r.detail ?? null, next);
    await noteFailures(c, source, r.outcome, failures, r.error ?? null, numOrNull(choices, "jobs.max_attempts", ["job_class:discover"], now, env), next, now);
    await researchDone();
    await enqueue(c, { key: `discover:${source.id}:${next.toISOString()}`, class: "discover", payload: { sourceId: source.id, family: source.family, channel: source.channel, accountId: source.account_id }, dueAt: next, fairnessKey: `discover:${source.channel ?? source.family}` });
    return { kind: "done" as const, result: { ...r, savedForLater: waiting } };
  });
}

/** One "Needs attention" item once a source has failed as many runs in a row as a job may be tried; closed by a good read. */
async function noteFailures(c: pg.PoolClient, source: { id: string }, outcome: ReadOutcome, failures: number, error: string | null, max: number | null, next: Date, now: Date): Promise<void> {
  if (outcome === "read" || outcome === "unchanged") return resolveException(c, "source_failing", `source:${source.id}`, now);
  if (outcome !== "failed" || max === null || failures < max) return;
  await openException(c, { kind: "source_failing", scope: `source:${source.id}`, summary: `Discovery source ${source.id} has failed ${failures} times in a row: ${error ?? "no detail"}`, tried: [`${failures} scheduled reads`], ifNoAnswer: `It keeps trying on its schedule (next ${next.toISOString()}); every other source keeps running.`, smallestFix: "Check the address or the connection this source reads." });
}

/**
 * A discovery run that ran out of attempts is a failed read, and the source goes on to its next one. Without this the
 * source kept the due time whose job had died, and no later pulse could queue it again.
 */
discoverHandler.onDead = async (c, job, error, now, env) => {
  const source = await one(c, `select * from ov.sources where id = $1`, [String(job.payload.sourceId ?? "")]);
  if (!source) return;
  // A run that only worked off what was saved or found earlier never owned the source's schedule.
  if (job.payload.pendingOnly === true || job.payload.foundOnly === true) {
    await recordRead(c, { sourceId: source.id, jobId: job.id, at: now, outcome: "failed", detail: error, waiting: await pendingCount(c, source.id), nextRunAt: source.next_run_at });
    return;
  }
  const choices = await loadChoices(c);
  const cadence = numOrNull(choices, "schedule.cadence_seconds", [`source:${source.id}`, `source_kind:${source.kind}`], now, env) ?? 3600;
  const next = new Date(now.getTime() + cadence * 1000);
  await c.query(`update ov.sources set last_run_at = $2, next_run_at = $3, last_error = $4 where id = $1`, [source.id, now, next, error.slice(0, 500)]);
  const failures = await recordRead(c, { sourceId: source.id, jobId: job.id, at: now, outcome: "failed", detail: error, waiting: await pendingCount(c, source.id), nextRunAt: next });
  await noteFailures(c, source, "failed", failures, error, numOrNull(choices, "jobs.max_attempts", ["job_class:discover"], now, env), next, now);
};

export type { FamilyContext };
export const _internal = { evidenceStrengthOf, all };
