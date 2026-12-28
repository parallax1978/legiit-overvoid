/** Work orders: created through the work-order seller gate, and closed when the work's own deadline has passed. */
import type pg from "pg";
import { all, one } from "../../db/pool";
import { enqueue } from "../jobs";
import { evaluateSellerRule, type RenderedDestination } from "../../core/policy/seller-rule";
import type { Product } from "../../core/types";
import type { OpportunityRow, WorkOrderDraft } from "../../families/types";

/**
 * Opportunities past their deadline expire. A viable one that expired while capacity and permission existed is a
 * missed window with the stage where it stalled, a defect and a regression case. One that expired while waiting
 * for a person is recorded as expired in review, not as a defect (handled where review items expire).
 */
export async function expireOpportunities(c: pg.PoolClient, now: Date): Promise<number> {
  const expired = await all(c, `update ov.opportunities set state = 'expired', updated_at = $1 where state in ('detected', 'scored') and deadline is not null and deadline < $1 returning id, qualifies, decision`, [now]);
  for (const e of expired) {
    if (!e.qualifies) continue;
    // Capacity was full with higher-ranked qualifying work: not a missed window (no slot existed); learning reads
    // these as capacity-limited days when it reviews the posting ceiling.
    if (e.decision?.pool) continue;
    const notReady = String(e.decision?.reason ?? "").startsWith("not ready");
    const stage = notReady ? "readiness" : "selection";
    await c.query(`insert into ov.missed_windows (opportunity_id, stage, reason) values ($1, $2, $3)`, [e.id, stage, e.decision?.reason ?? "qualified but not selected before its deadline"]);
    await c.query(`insert into ov.defects (kind, subject, detail, regression_case) values ('missed_window', $1, $2, $3)`, [e.id, { stage }, `missed-window:${e.id}`]);
  }
  return expired.length;
}

/** Work orders through the work-order seller gate, before any content is generated. */
export async function createWorkOrders(c: pg.PoolClient, o: OpportunityRow, drafts: WorkOrderDraft[], trial: boolean, now: Date, preview = false): Promise<number> {
  let n = 0;
  for (const d of drafts) {
    const dests = d.destinationUrl ? await all(c, `select * from ov.destinations where url = $1`, [d.destinationUrl]) : [];
    const gate = evaluateSellerRule("work_order", {
      objective: o.objective,
      products: o.products as Product[],
      creative: { text: o.angle, ctas: [], links: d.destinationUrl ? [d.destinationUrl] : [] },
      targeting: { intents: d.audience.intents, descriptors: d.audience.descriptors, sellerOnly: d.audience.sellerOnly, expansion: { lookalike: false, broadMatch: false, interestExpansion: false } },
      destinations: dests.map((x): RenderedDestination => ({ requestedUrl: x.url, redirectChain: x.redirect_chain ?? [], finalUrl: x.final_url ?? x.url, title: x.title ?? "", mainOffer: x.main_offer ?? "", primaryCtas: x.primary_ctas ?? [], navLinks: [], directoryClass: x.destination_class })),
    });
    const g = await one(c, `insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome, violations) values ('work_order', 'opportunity', $1, $2, $3, $4, $5, $6) returning id`, [o.id, gate.subjectHash, gate.ruleVersion, gate.passed, gate.outcome, JSON.stringify(gate.violations)]);
    const state = gate.outcome === "pass" ? "queued" : "retired";
    const wo = await one(
      c,
      `insert into ov.work_orders (opportunity_id, family, channel, account_id, kind, audience, evidence, angle, destination_url, mention_target, measurement, role, next_decision_at, state, work_order_gate_id, is_trial, evidence_class, operation, form, action_kind, variant, meta, products, objective, preview)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25) returning id`,
      [o.id, o.family, d.channel, d.accountId, o.work_kind, d.audience, { findingIds: o.finding_ids }, o.angle, d.destinationUrl, d.mentionTarget, d.measurement, d.role, now, state, g!.id, trial, o.evidence_class, d.operation, d.form, d.actionKind, d.variant ?? {}, { ...d.meta, recipients: d.recipients ?? [], conversationId: d.conversationId ?? null, liveTarget: d.liveTarget ?? null, locale: o.locale }, o.products, o.objective, preview],
    );
    if (state === "queued") {
      await enqueue(c, { key: `produce:${wo!.id}`, class: "produce", payload: { workOrderId: wo!.id, channel: d.channel, accountId: d.accountId, family: o.family }, dueAt: now, fairnessKey: `produce:${d.channel}` });
      n++;
    }
  }
  return n;
}
