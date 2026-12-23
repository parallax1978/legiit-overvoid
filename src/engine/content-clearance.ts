/**
 * Clearance of existing content (OD-09, OD-10; D-056).
 *
 * Work on a page, a video or an episode that already exists (a refresh, new packaging, a clip) rests on who that
 * content speaks to. Its own title and text are read:
 *
 * - by code, before the opportunity is scored, and again at every later step. Recruiting content is retired there;
 * - by the seller-rule classifier, before anything is produced from it and again before a send when the content or the
 *   classifier's certificate changed. Until that reading exists the work waits.
 *
 * A page found recruiting stays blocked for good, whichever check found it. The original is never touched.
 */
import { createHash } from "node:crypto";
import type pg from "pg";
import { all, one } from "../db/pool";
import type { JobCtx } from "./runner";
import { enqueue } from "./jobs";
import { runRole } from "../roles/harness";
import { untrusted } from "../roles/specs";
import { contentForReading, recruitingContent } from "../core/policy/content-audience";
import { evaluateSellerRule, SELLER_RULE_VERSION, type GateResult } from "../core/policy/seller-rule";
import type { Product } from "../core/types";

export interface ExistingContent {
  page: string;
  title: string | null;
  text: string | null;
  hash: string;
}

export type ContentVerdict =
  | { kind: "recruits"; reason: string; recorded: boolean }
  | { kind: "cleared" }
  /** The classifier has not read this title and text under a certificate that is still valid. */
  | { kind: "unread" };

/** One address per page: no fragment, utm parameters or trailing slash (a video's own parameters stay). */
export function pageKey(url: string): string {
  try {
    const u = new URL(url.trim());
    u.hash = "";
    const tracking = Array.from(u.searchParams.keys()).filter((k) => /^utm_/i.test(k));
    for (const k of tracking) u.searchParams.delete(k);
    return `${u.protocol}//${u.host.toLowerCase().replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "")}${u.search}`;
  } catch {
    return url.trim();
  }
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);

/**
 * The existing content an opportunity changes or reuses, from its record: `liveUrl` with the page as it was found
 * (`before`), or `existing` for a clip. The latest stored reading of the page is preferred, since it is what a reader
 * finds there now. Null when the work rests on no existing content.
 */
export async function existingContentOf(c: pg.PoolClient, meta: Record<string, any> | null | undefined): Promise<ExistingContent | null> {
  const url = str(meta?.liveUrl) ?? str(meta?.existing?.url);
  if (!url) return null;
  const known = { ...meta?.existing, ...meta?.before } as Record<string, unknown>;
  const s = await one(
    c,
    `select payload->>'text' as title, payload->'meta' as meta from ov.signals
      where payload->>'url' = $1 and payload->'meta' ?| array['body', 'description', 'transcript']
      order by observed_at desc, id desc limit 1`,
    [url],
  );
  const from = (s?.meta ?? {}) as Record<string, unknown>;
  const title = str(from.title) ?? str(s?.title) ?? str(known.title);
  const parts = ["body", "description", "transcript", "text"].map((k) => str(from[k]) ?? str(known[k])).filter((x): x is string => !!x);
  const text = parts.length ? parts.join("\n") : null;
  if (!title && !text) return null;
  return { page: pageKey(url), title, text, hash: createHash("sha256").update(`${title ?? ""}\n${text ?? ""}`).digest("hex") };
}

/** What stands for this content now: the recorded verdicts and the code check on exactly this title and text. */
export async function contentVerdict(c: pg.PoolClient, x: ExistingContent): Promise<ContentVerdict> {
  const rows = await all(
    c,
    `select k.recruits, k.reason, k.content_hash, coalesce(m.valid, false) as valid
       from ov.content_clearances k left join ov.model_certificates m on m.cert_hash = k.cert_hash
      where k.page = $1 and (k.recruits or k.content_hash = $2) order by k.recruits desc, k.created_at desc`,
    [x.page, x.hash],
  );
  if (rows[0]?.recruits) return { kind: "recruits", reason: String(rows[0].reason ?? "recruiting content"), recorded: true };
  const code = recruitingContent(x);
  if (code) return { kind: "recruits", reason: code, recorded: false };
  return rows.some((r) => r.valid) ? { kind: "cleared" } : { kind: "unread" };
}

/** Keep a page's block for good (once per page). */
export async function blockPage(c: pg.PoolClient, x: ExistingContent, reason: string, jobId: string | null = null): Promise<void> {
  await c.query(
    `insert into ov.content_clearances (page, title, content_hash, decided_by, rule_version, recruits, reason, job_id)
     select $1, $2, $3, 'code', $4, true, $5, $6 where not exists (select 1 from ov.content_clearances where page = $1 and recruits)`,
    [x.page, x.title, x.hash, SELLER_RULE_VERSION, reason.slice(0, 1000), jobId],
  );
}

/** The gate's result with recruiting existing content added: retired, with the reason in the record. */
export function withContentBlock(gate: GateResult, reason: string): GateResult {
  return { ...gate, passed: false, outcome: "retire", violations: [...gate.violations, { code: "existing_content_recruits", detail: reason.slice(0, 1000) }] };
}

/**
 * The classifier's reading of the content, made when none stands (before production, before a send). Returns the
 * verdict that then stands. Throws RoleRefused when no qualified model may read it and the provider's error on an
 * outage: the caller's work waits, and nothing is made or sent from the content meanwhile.
 */
export async function readContent(ctx: JobCtx, x: ExistingContent): Promise<ContentVerdict> {
  const standing = await ctx.tx("ov_app", (c) => contentVerdict(c, x));
  if (standing.kind === "cleared") return standing;
  if (standing.kind === "recruits") {
    if (!standing.recorded) await ctx.tx("ov_app", (c) => blockPage(c, x, standing.reason, ctx.job.id));
    return standing;
  }
  const run = await runRole(
    ctx.deps,
    "seller_rule_classifier",
    { creative: untrusted(contentForReading(x), "existing_page"), ctaText: null, destinationTitle: x.title },
    { purpose: "live", jobId: ctx.job.id, usage: ctx.usage, taskKey: `content:${x.page}:${x.hash}` },
  );
  const reason = run.output.reasons.join("; ").slice(0, 1000) || null;
  // A reading without a certificate clears nothing (a test double outside the gate): a block still counts.
  await ctx.tx("ov_app", async (c) => {
    if (run.certHash) {
      await c.query(
        `insert into ov.content_clearances (page, title, content_hash, decided_by, rule_version, recruits, reason, run_id, cert_hash, job_id) values ($1, $2, $3, 'classifier', $4, $5, $6, $7, $8, $9)`,
        [x.page, x.title, x.hash, SELLER_RULE_VERSION, run.output.recruits, reason, run.runId, run.certHash, ctx.job.id],
      );
    } else if (run.output.recruits) await blockPage(c, x, reason ?? "the seller-rule classifier found recruitment", ctx.job.id);
  });
  return run.output.recruits ? { kind: "recruits", reason: `classifier: ${reason ?? "recruitment"}`, recorded: true } : { kind: "cleared" };
}

const UNSENT = ["pending_review", "eligible", "scheduled", "deferred"];
/** Work orders with nothing sent, or possibly sent, from them: these can still be stopped without losing a result. */
const OPEN_WORK_SQL = `w.state in ('queued', 'producing', 'checking', 'repairing', 'eligible', 'scheduled', 'preview', 'blocked')
  and not exists (select 1 from ov.actions a where a.work_order_id = w.id and a.state not in ('pending_review', 'eligible', 'scheduled', 'deferred', 'voided', 'retired', 'declined', 'skipped', 'failed'))`;
/** Opportunities still open, or acted on by work that has not gone out. */
const OPEN_SQL = `(o.state in ('detected', 'scored', 'selected') or (o.state = 'acted' and exists (select 1 from ov.work_orders w where w.opportunity_id = o.id and ${OPEN_WORK_SQL})))`;

/** Retire an opportunity with everything made from it that has not been sent. The records and their reasons stay. */
export async function retireOpportunity(c: pg.PoolClient, o: { id: string; dedupe_key: string | null }, gate: GateResult, now: Date): Promise<void> {
  const g = await one(
    c,
    `insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome, violations) values ('intake', 'opportunity', $1, $2, $3, $4, $5, $6) returning id`,
    [o.dedupe_key ?? o.id, gate.subjectHash, gate.ruleVersion, gate.passed, gate.outcome, JSON.stringify(gate.violations)],
  );
  const reason = "seller rule: recruitment";
  const work = await all(c, `update ov.work_orders w set state = 'retired', meta = meta || $2, updated_at = $3 where w.opportunity_id = $1 and ${OPEN_WORK_SQL} returning w.id`, [o.id, { retired: reason, gateRecord: g!.id }, now]);
  // An opportunity something already went out for keeps its state (and that result); only its unsent work stops.
  await c.query(
    `update ov.opportunities o set state = 'retired', updated_at = $2, decision = jsonb_strip_nulls(jsonb_build_object('reason', $3::text, 'violations', $4::jsonb, 'gateRecord', $5::text, 'at', $6::text, 'earlier', decision))
      where o.id = $1 and (o.state in ('detected', 'scored', 'selected') or (o.state = 'acted' and not exists (select 1 from ov.work_orders w where w.opportunity_id = o.id and w.state <> 'retired')))`,
    [o.id, now, reason, JSON.stringify(gate.violations), g!.id, now.toISOString()],
  );
  if (!work.length) return;
  const held = await all(c, `update ov.actions set state = 'retired', state_reason = $3 where work_order_id = any($1::uuid[]) and state = any($2) returning decision_item_id`, [work.map((w) => w.id), UNSENT, `${reason}: ${gate.violations.map((v) => v.detail).join("; ")}`.slice(0, 1000)]);
  const items = held.map((a) => a.decision_item_id).filter(Boolean);
  if (items.length) await c.query(`update ov.decision_items set state = 'expired', resolved_at = $2 where id = any($1::uuid[]) and state = 'waiting'`, [items, now]);
}

/**
 * Stop everything made from an opportunity that has not been sent: its open work orders, their unsent actions and the
 * decisions waiting on those. The records and the reason stay; nothing already sent is touched. Returns how many work
 * orders were stopped.
 */
export async function retireUnsentWork(c: pg.PoolClient, opportunityId: string, reason: string, now: Date): Promise<number> {
  const work = await all(c, `update ov.work_orders w set state = 'retired', meta = meta || $2, updated_at = $3 where w.opportunity_id = $1 and ${OPEN_WORK_SQL} returning w.id`, [opportunityId, { retired: reason }, now]);
  if (!work.length) return 0;
  const held = await all(c, `update ov.actions set state = 'retired', state_reason = $3 where work_order_id = any($1::uuid[]) and state = any($2) returning decision_item_id`, [work.map((w) => w.id), UNSENT, reason.slice(0, 1000)]);
  const items = held.map((a) => a.decision_item_id).filter(Boolean);
  if (items.length) await c.query(`update ov.decision_items set state = 'expired', resolved_at = $2 where id = any($1::uuid[]) and state = 'waiting'`, [items, now]);
  return work.length;
}

/** SQL over an opportunity `o`: still open, or acted on by work that has not gone out. */
export const OPEN_OPPORTUNITY_SQL = OPEN_SQL;

export type Open = { id: string; dedupe_key: string | null; objective: string; products: string[]; angle: string; destination_url: string | null; audience_intents: string[]; meta: Record<string, any> | null };

/**
 * Judge an open opportunity again by the rule as it stands: its wording and audience, the existing content it rests
 * on, and the latest version of everything made from it. True when it was retired; otherwise its record now carries
 * the current rule version.
 */
export async function recheckOpportunity(c: pg.PoolClient, o: Open, gateOf: (o: Open) => GateResult, now: Date): Promise<boolean> {
  let gate = gateOf(o);
  if (gate.outcome !== "retire") {
    const page = await existingContentOf(c, o.meta);
    const v = page ? await contentVerdict(c, page) : null;
    if (page && v?.kind === "recruits") {
      if (!v.recorded) await blockPage(c, page, v.reason);
      gate = withContentBlock(gate, v.reason);
    }
  }
  if (gate.outcome !== "retire") {
    const made = await all(
      c,
      `select distinct on (w.id) w.objective, w.products, w.audience, v.content from ov.work_orders w join ov.assets a on a.work_order_id = w.id join ov.asset_versions v on v.asset_id = a.id
        where w.opportunity_id = $1 and ${OPEN_WORK_SQL} order by w.id, v.created_at desc`,
      [o.id],
    );
    for (const m of made) {
      const k = (m.content ?? {}) as Record<string, any>;
      const list = (x: unknown): string[] => (Array.isArray(x) ? x.map(String) : []);
      const r = evaluateSellerRule("intake", {
        objective: m.objective ?? o.objective,
        products: (m.products ?? o.products) as Product[],
        targeting: { intents: m.audience?.intents ?? [], descriptors: list(m.audience?.descriptors), sellerOnly: !!m.audience?.sellerOnly, expansion: { lookalike: false, broadMatch: false, interestExpansion: false } },
        creative: { title: k.title ?? undefined, text: k.text ?? undefined, imageText: list(k.imageText), headlines: list(k.headlines), descriptions: list(k.descriptions), altText: k.altText ?? undefined, ctas: [], links: [] },
      });
      if (r.outcome === "retire") {
        gate = r;
        break;
      }
    }
  }
  if (gate.outcome === "retire") {
    await retireOpportunity(c, o, gate, now);
    return true;
  }
  const g = await one(
    c,
    `insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome, violations) values ('intake', 'opportunity', $1, $2, $3, $4, $5, $6) returning id`,
    [o.dedupe_key ?? o.id, gate.subjectHash, gate.ruleVersion, gate.passed, gate.outcome, JSON.stringify(gate.violations)],
  );
  await c.query(`update ov.opportunities set intake_gate_id = $2 where id = $1`, [o.id, g!.id]);
  return false;
}

/** Open work whose intake was judged by an earlier version of the rule ($1 is the current one). */
const OUTDATED_SQL = `exists (select 1 from ov.seller_gate_records g where g.id = o.intake_gate_id and g.rule_version <> $1) and ${OPEN_SQL}`;

/** Queue the recheck of open work judged by an earlier version of the rule (at most once an hour while any is left). */
export async function requestRecheck(c: pg.PoolClient, now: Date): Promise<void> {
  if (!(await one(c, `select 1 from ov.opportunities o where ${OUTDATED_SQL} limit 1`, [SELLER_RULE_VERSION]))) return;
  await enqueue(c, { key: `rule_recheck:${SELLER_RULE_VERSION}:${now.toISOString().slice(0, 13)}`, class: "rule_recheck", payload: { version: SELLER_RULE_VERSION }, dueAt: now, fairnessKey: "rule_recheck" });
}

/** The next open opportunities judged by an earlier version of the rule, locked for this recheck. */
export const outdated = (c: pg.PoolClient, limit: number): Promise<Open[]> =>
  all<Open>(c, `select o.* from ov.opportunities o where ${OUTDATED_SQL} order by o.created_at limit $2 for update of o skip locked`, [SELLER_RULE_VERSION, limit]);

/** Retire every other open opportunity that rests on a page just found recruiting. */
export async function retirePage(c: pg.PoolClient, page: string, reason: string, now: Date): Promise<number> {
  const open = await all<Open>(c, `select o.* from ov.opportunities o where coalesce(o.meta->>'liveUrl', o.meta->'existing'->>'url') is not null and ${OPEN_SQL} for update of o`);
  let n = 0;
  for (const o of open) {
    if (pageKey(String(o.meta?.liveUrl ?? o.meta?.existing?.url)) !== page) continue;
    await retireOpportunity(c, o, withContentBlock(evaluateSellerRule("intake", { objective: o.objective, products: o.products as Product[] }), reason), now);
    n++;
  }
  return n;
}
