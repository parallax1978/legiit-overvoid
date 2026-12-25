/**
 * Which stored findings were read from a public page under an earlier evidence rule (D-067), and what waits for them.
 *
 * The evidence rule (families/evidence.ts) says what on a page counts as evidence: the page's own content, a person's
 * own words, the page's own dates. When it changes, everything kept from public pages under an earlier version is read
 * again (pipeline/evidence-recheck.ts). Until a finding has been read again, nothing new is planned on it and nothing
 * made from it is sent; everything else carries on.
 */
import type pg from "pg";
import { all, one } from "../db/pool";
import { enqueue } from "./jobs";
import { EVIDENCE_RULE } from "../families/evidence";
import { allSourceKinds } from "../families/registry";

export const PAGE_OPERATION = "web.page.fetch";

/** Source kinds that read public pages. */
export const pageKinds = (): string[] => allSourceKinds().filter((k) => k.operation === PAGE_OPERATION).map((k) => k.id);

/**
 * SQL over a finding `f` and its source `s`: read from a public page under an earlier rule, and not withdrawn.
 * Parameters: $1 the current rule, $2 the page-reading source kinds.
 */
export const OUTDATED_FINDING = `s.kind = any($2) and f.url is not null and coalesce(nullif(f.meta->>'evidenceRule', '')::numeric, 0) < $1 and not (f.meta ? 'withdrawn')`;

/** How many findings still wait to be read again. */
export async function outdatedCount(c: pg.PoolClient): Promise<number> {
  return Number((await one(c, `select count(*)::int as n from ov.findings f join ov.sources s on s.id = f.source_id where ${OUTDATED_FINDING}`, [EVIDENCE_RULE, pageKinds()]))?.n ?? 0);
}

/**
 * Queue the re-reading of what was kept under an earlier evidence rule: at most once an hour while any is left, and
 * once more for an event that lets waiting pages be read (`tag`: the reader has just been qualified).
 */
export async function requestEvidenceRecheck(c: pg.PoolClient, now: Date, tag?: string): Promise<void> {
  if (!(await one(c, `select 1 from ov.findings f join ov.sources s on s.id = f.source_id where ${OUTDATED_FINDING} limit 1`, [EVIDENCE_RULE, pageKinds()]))) return;
  await enqueue(c, { key: `evidence_recheck:${EVIDENCE_RULE}:${tag ?? now.toISOString().slice(0, 13)}`, class: "evidence_recheck", payload: { rule: EVIDENCE_RULE }, dueAt: now, fairnessKey: "evidence_recheck" });
}

/** Of these opportunities, the ones resting on a finding that still waits to be read again. */
export async function awaitingEvidence(c: pg.PoolClient, opportunityIds: string[]): Promise<Set<string>> {
  if (!opportunityIds.length) return new Set();
  const rows = await all(
    c,
    `select distinct o.id from ov.opportunities o join ov.findings f on f.id = any(o.finding_ids) join ov.sources s on s.id = f.source_id where o.id = any($3::uuid[]) and ${OUTDATED_FINDING}`,
    [EVIDENCE_RULE, pageKinds(), opportunityIds],
  );
  return new Set(rows.map((r) => String(r.id)));
}

/** Whether a work order rests on a finding that still waits to be read again. */
export async function workAwaitsEvidence(c: pg.PoolClient, workOrderId: string | null): Promise<boolean> {
  if (!workOrderId) return false;
  return !!(await one(
    c,
    `select 1 from ov.work_orders w join ov.opportunities o on o.id = w.opportunity_id join ov.findings f on f.id = any(o.finding_ids) join ov.sources s on s.id = f.source_id where w.id = $3 and ${OUTDATED_FINDING} limit 1`,
    [EVIDENCE_RULE, pageKinds(), workOrderId],
  ));
}
