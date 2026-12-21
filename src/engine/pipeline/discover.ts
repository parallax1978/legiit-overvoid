/**
 * Discovery job: one per active source and due time. Reads new items since the cursor (a provider read, a public
 * fetch or Overvoid's own tables), stores signals, turns new items into findings (the tool-less extractor for raw
 * text, code for structured readings), lets the family turn findings into evidence-bearing opportunities, and
 * runs the intake seller gate before anything is scored. A quiet source finishes without a model call.
 */
import { createHash } from "node:crypto";
import type pg from "pg";
import type { Handler, JobCtx } from "../runner";
import { envClass } from "../deps";
import { all, one } from "../../db/pool";
import { loadChoices, numOrNull, valueOrNull } from "../choices";
import { enqueue } from "../jobs";
import { openException } from "../exceptions";
import { runRole, RoleRefused, type RoleRun } from "../../roles/harness";
import { observeLiveState } from "./live-state";
import { cadenceFromRecord, recordRetests } from "./retest";
import { untrusted, type RoleInput, type RoleOutput } from "../../roles/specs";
import { canonicalJson } from "../../core/canonical";
import { evaluateSellerRule } from "../../core/policy/seller-rule";
import { destinationGroup } from "../../core/measurement";
import { familyById, sourceKindById } from "../../families/registry";
import type { FamilyContext, FamilyModule, FindingDraft, FindingRow, OpportunityDraft } from "../../families/types";
import type { DiscoveryItem } from "../../providers/types";
import { familyContext } from "./context";
import { queueFoundPages, readFoundPages } from "./found-pages";
import { evidenceClassOfEnv } from "../../core/types";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export const discoverHandler: Handler = async (ctx) => {
  const { deps } = ctx;
  const now = deps.clock.now();
  const env = envClass(deps);
  const sourceId = String(ctx.job.payload.sourceId);
  const source = await ctx.tx("ov_app", (c) => one(c, `select * from ov.sources where id = $1`, [sourceId]));
  if (!source || !source.active) return { kind: "done", result: { skipped: "inactive" } };
  const kind = sourceKindById(source.kind);
  const family = familyById(source.family);
  if (!kind || !family) return { kind: "dead", error: `unknown source kind ${source.kind} or family ${source.family}` };

  // 1. Read new items.
  let items: DiscoveryItem[] = [];
  let computed: FindingDraft[] = [];
  let cursor = source.cursor ?? {};
  if (kind.compute) {
    computed = await ctx.tx("ov_app", async (c) => {
      const choices = await loadChoices(c);
      return kind.compute!(c, { id: source.id, config: source.config }, now, (key) => valueOrNull(choices, key, [`source:${source.id}`, `source_kind:${source.kind}`, "global"], now, envClass(deps)));
    });
  } else if (kind.operation) {
    const reg = deps.providers.op(kind.operation);
    if (!reg?.adapter.read) return finishSource(ctx, source, now, { error: `no read adapter for ${kind.operation}` });
    let externalAccountId: string | null = null;
    if (kind.needsAccount) {
      const ok = await ctx.tx("ov_app", (c) =>
        one(
          c,
          `select a.external_id from ov.accounts a join ov.grants g on g.account_id = a.id and g.revoked_at is null and $2 = any(g.operations)
            join ov.capability_status s on s.operation = $2 and s.account_id = a.id and s.status not in ('blocked', 'degraded', 'needs_connection', 'unsupported')
           where a.id = $1`,
          [source.account_id, kind.operation],
        ),
      );
      if (!ok) return finishSource(ctx, source, now, { error: `read ${kind.operation} not granted or not usable for ${source.account_id}` });
      externalAccountId = ok.external_id;
    }
    const choices = await ctx.tx("ov_app", (c) => loadChoices(c));
    const maxReads = numOrNull(choices, "listening.max_reads_per_cycle", [`source:${source.id}`], now, env);
    // A page reader's staff list is optional direction: with none it reads only the pages discovery found for it.
    const listed = !kind.readsFoundPages || (Array.isArray(source.config?.urls) && source.config.urls.length > 0);
    if (listed) {
      ctx.usage.providerCalls++;
      try {
        const res = await reg.adapter.read(deps.providerCtx, { operation: kind.operation, accountId: source.account_id, externalAccountId, cursor, params: { ...kind.params?.({ config: source.config, cursor, choice: (key) => numOrNull(choices, key, [`source:${source.id}`, ...(source.account_id ? [`account:${source.account_id}`] : [])], now, env) }), maxItems: maxReads ?? undefined } });
        items = res.items as DiscoveryItem[];
        cursor = res.cursor;
      } catch (e) {
        return finishSource(ctx, source, now, { error: (e as Error).message.slice(0, 500) });
      }
    }
    if (kind.readsFoundPages) {
      const found = await readFoundPages((fn) => ctx.tx("ov_app", fn), reg.adapter.read.bind(reg.adapter), deps.providerCtx, source, kind, choices, now, env);
      if (found.read) ctx.usage.providerCalls++;
      items = [...items, ...found.items];
    }
  }

  // 2. Store signals; only new ones go further.
  const evidenceClass = evidenceClassOfEnv(deps.env.name);
  const fresh: Array<{ id: string; item: DiscoveryItem }> = [];
  await ctx.tx("ov_app", async (c) => {
    for (const it of items) {
      const r = await one(c, `insert into ov.signals (source_id, external_id, observed_at, payload, hash, evidence_class) values ($1,$2,$3,$4,$5,$6) on conflict (source_id, external_id) do nothing returning id`, [source.id, it.externalId, new Date(it.observedAt), it, sha(canonicalJson(it)), evidenceClass]);
      if (r) fresh.push({ id: r.id, item: it });
    }
  });

  // Pages the new readings point to (the pages an answer engine cited, a prospect page inviting guests) are queued
  // for the page readers, each once (found-pages.ts).
  if (kind.pages && fresh.length) await ctx.tx("ov_app", (c) => queueFoundPages(c, { id: source.id, kind }, fresh, now, evidenceClass));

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

  // 3. Findings.
  const findingIds: string[] = [];
  const drafts: Array<FindingDraft & { signalIds: string[] }> = computed.map((f) => ({ ...f, signalIds: [] }));
  if (kind.extraction === "code" && kind.toFindings && fresh.length) {
    for (const f of kind.toFindings(fresh.map((x) => x.item), { id: source.id, config: source.config }, now)) {
      const sig = fresh.find((x) => x.item.url === f.url || f.dedupeKey.includes(x.item.externalId));
      drafts.push({ ...f, signalIds: sig ? [sig.id] : [] });
    }
  } else if (kind.extraction === "model") {
    for (const { id, item } of fresh) {
      try {
        const run = await runRole(deps, "extractor", extractorInput(source.kind, item, now), { purpose: "live", jobId: ctx.job.id, usage: ctx.usage });
        for (const extracted of findingDraftsFrom(run, item, source.id)) {
          const refined = kind.refine ? kind.refine(extracted, item, { id: source.id, config: source.config }) : extracted;
          if (refined) drafts.push({ ...refined, signalIds: [id] });
        }
      } catch (e) {
        if (e instanceof RoleRefused && ["no_model", "no_model_choice", "not_certified", "no_qualified_model"].includes(e.code)) {
          // The extraction capability is not in live use: signals are kept and extracted once it is.
          await ctx.tx("ov_app", (c) => openException(c, { kind: "capability", scope: "capability:extract", summary: `Discovery cannot extract findings: ${e.message}`, tried: [source.id], ifNoAnswer: "Signals keep being stored; findings are extracted once the capability passes its check. Other work continues.", smallestFix: "Configure a model provider; the private model check then runs automatically." }));
          break;
        }
        throw e;
      }
    }
  }

  const ingested = await ctx.tx("ov_app", (c) => ingestFindings(c, family, drafts, source.id, evidenceClass, now));
  findingIds.push(...ingested.findingIds);
  const { opportunities, retired } = ingested;

  if (opportunities) await ctx.tx("ov_app", (c) => enqueue(c, { key: `select:${Math.floor(now.getTime() / 60_000)}`, class: "select", payload: {}, dueAt: now, fairnessKey: "select" }));
  return finishSource(ctx, source, now, { cursor, found: findingIds.length, opportunities, retired });
};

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
    const res = await insertOpportunity(c, o, evidenceClass);
    if (res === "inserted") opportunities++;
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
    out.push({
      kind: f.kind,
      summary: f.topic,
      quote: f.quote,
      url: f.url || item.url,
      observedAt: new Date(item.observedAt),
      products: f.productHint === "unknown" ? [] : [f.productHint],
      evidenceStrength: evidenceStrengthOf(item, timeframe),
      freshUntil: null,
      meta: { buyerIntent: f.buyerIntent, language: f.language, country: f.country, service: f.service, statedTimeframe: timeframe, author: item.author ?? null, itemKind: item.kind, metrics: item.metrics ?? {}, ...item.meta },
      dedupeKey: `${sourceId}:${item.externalId}:${sha(f.quote).slice(0, 12)}`,
    });
  }
  return out;
}

function evidenceStrengthOf(item: DiscoveryItem, statedTimeframe: string | null = null): number {
  const m = item.metrics ?? {};
  const engagement = Number(m.replies ?? 0) + Number(m.likes ?? 0) + Number(m.views ?? 0) / 100;
  return Math.min(1, 0.5 + Math.min(0.4, engagement / 50) + (item.kind === "query" || item.kind === "page" ? 0.1 : 0) + (statedTimeframe ? 0.1 : 0));
}

/** Intake gate (before scoring), then insert. Recruitment is retired here with its reason and goes no further. */
export function intakeGate(o: Pick<OpportunityDraft, "objective" | "products" | "angle" | "destinationUrl" | "audienceIntents">) {
  return evaluateSellerRule("intake", { objective: o.objective, products: o.products, creative: { text: o.angle, ctas: [], links: o.destinationUrl ? [o.destinationUrl] : [] }, targeting: { intents: o.audienceIntents, descriptors: [], sellerOnly: o.products.some((p) => p === "seller_plus" || p === "seller_advertising"), expansion: { lookalike: false, broadMatch: false, interestExpansion: false } } });
}

export async function insertOpportunity(c: pg.PoolClient, o: OpportunityDraft, evidenceClass: string): Promise<"inserted" | "duplicate" | "retired"> {
  const gate = intakeGate(o);
  const exists = await one(c, `select id from ov.opportunities where dedupe_key = $1`, [o.dedupeKey]);
  if (exists) return "duplicate";
  const g = await one(c, `insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome, violations) values ('intake', 'opportunity', $1, $2, $3, $4, $5, $6) returning id`, [o.dedupeKey, gate.subjectHash, gate.ruleVersion, gate.passed, gate.outcome, JSON.stringify(gate.violations)]);
  const state = gate.outcome === "retire" ? "retired" : gate.outcome === "skip" ? "declined" : "detected";
  // Exact pages the work will link to enter the directory unrendered; the destination check renders them (final URL,
  // offer, recruitment, parameters kept through redirects) before anything can link to them.
  if (state === "detected" && o.registerDestinations?.length) {
    for (const d of o.registerDestinations) {
      const r = await c.query(`insert into ov.destinations (url, destination_class, destination_group, product, status) values ($1, $2, $3, $4, 'unknown') on conflict (url) do nothing`, [d.url, d.destinationClass, destinationGroup(d.url), d.product]);
      if (r.rowCount) await enqueue(c, { key: `destination_check:registered:${o.nextCheckAt.toISOString()}`, class: "destination_check", payload: { via: "registered" }, dueAt: o.nextCheckAt, fairnessKey: "destination_check" });
    }
  }
  await c.query(
    `insert into ov.opportunities (family, origin, finding_ids, products, objective, audience_intents, angle, channel, account_id, destination_url, mention_target, locale, deadline, next_check_at, state, owner_role, intake_gate_id, dedupe_key, evidence_class, work_kind, meta, components, decision)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23) on conflict (dedupe_key) do nothing`,
    [o.family, o.origin, o.findingIds, o.products, o.objective, o.audienceIntents, o.angle.slice(0, 1000), o.channel ?? null, o.accountId ?? null, o.destinationUrl ?? null, o.mentionTarget ?? null, o.locale ?? null, o.deadline ?? null, o.nextCheckAt, state, o.ownerRole, g!.id, o.dedupeKey, evidenceClass, o.workKind, o.meta ?? {}, o.components, gate.passed ? null : { reason: gate.outcome === "retire" ? "seller rule: recruitment" : "seller rule: seller-only audience not verifiable", violations: gate.violations }],
  );
  return gate.outcome === "retire" ? "retired" : "inserted";
}

async function finishSource(ctx: JobCtx, source: any, now: Date, r: { cursor?: Record<string, unknown>; found?: number; opportunities?: number; retired?: number; error?: string }) {
  const env = envClass(ctx.deps);
  return ctx.tx("ov_app", async (c) => {
    const choices = await loadChoices(c);
    const cadence = numOrNull(choices, "schedule.cadence_seconds", [`source:${source.id}`, `source_kind:${source.kind}`], now, env);
    if (cadence === null) {
      await c.query(`update ov.sources set active = false, last_run_at = $2, last_error = $3 where id = $1`, [source.id, now, "no recorded cadence for this source"]);
      // Before the first calibration has run this is expected: calibration sizes the source and reactivates it.
      const calibrated = await one(c, `select 1 from ov.jobs where class = 'calibrate' and state = 'succeeded' limit 1`);
      if (!calibrated) {
        if (source.account_id) await enqueue(c, { key: `calibrate:${source.account_id}:${Math.floor(now.getTime() / 86_400_000)}`, class: "calibrate", payload: { accountId: source.account_id }, dueAt: now, fairnessKey: "calibrate" });
        return { kind: "done" as const, result: { ...r, waiting: "first calibration" } };
      }
      await openException(c, { kind: "configuration", scope: `source:${source.id}`, summary: `Source ${source.id} has no recorded cadence, so it is not scheduled.`, tried: [], ifNoAnswer: "This source stays off; all other sources keep running.", smallestFix: "Record a cadence decision for this source (calibration does this when the source is connected)." });
      return { kind: "done" as const, result: { ...r, disabled: "no cadence" } };
    }
    const next = new Date(now.getTime() + cadence * 1000);
    // A source whose configuration changed while it ran (a list saved, a panel model recorded) ran on the old one: it
    // runs again at the next pulse with the new one instead of waiting a whole cadence.
    await c.query(
      `update ov.sources set cursor = coalesce($2, cursor), last_run_at = $3, last_found_at = case when $4::int > 0 then $3 else last_found_at end,
         next_run_at = case when config is distinct from $7::jsonb then $3 else $5 end, last_error = $6 where id = $1`,
      [source.id, r.cursor ?? null, now, r.found ?? 0, next, r.error ?? null, JSON.stringify(source.config ?? {})],
    );
    await enqueue(c, { key: `discover:${source.id}:${next.toISOString()}`, class: "discover", payload: { sourceId: source.id, family: source.family, channel: source.channel, accountId: source.account_id }, dueAt: next, fairnessKey: `discover:${source.channel ?? source.family}` });
    return { kind: "done" as const, result: r };
  });
}

export type { FamilyContext };
export const _internal = { evidenceStrengthOf, all };
