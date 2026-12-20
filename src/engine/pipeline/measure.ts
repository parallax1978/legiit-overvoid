/**
 * Measurement of one verified action in rounds: a fast check at verification, then readings at ages set by the
 * recorded measurement period for its channel and account, and one late reading that reopens decisions when late
 * data arrives. Readings come from the provider (platform metrics) and are recorded by the reconciler role, which
 * owns delivery and result evidence. A metric the provider does not report is stored as unknown, never zero.
 */
import type { Handler } from "../runner";
import { envClass } from "../deps";
import { one } from "../../db/pool";
import { loadChoices, numOrNull } from "../choices";
import { enqueue } from "../jobs";
import { outreachReadings } from "./outreach-results";
import { recordAwareness } from "../../measurement/awareness";
import { reportedAt } from "../../measurement/reported-at";

const HOUR = 3600_000;

/** Ages (hours after verification) at which a verified action is read, from its recorded measurement period. */
export function measurementAges(evaluateAfterHours: number, fastCheckMinutes: number | null): number[] {
  const ages = [0];
  if (fastCheckMinutes !== null) ages.push(fastCheckMinutes / 60);
  ages.push(evaluateAfterHours / 4, evaluateAfterHours / 2, evaluateAfterHours, evaluateAfterHours * 2);
  return [...new Set(ages.map((a) => Math.round(a * 100) / 100))].sort((a, b) => a - b);
}

export const measureHandler: Handler = async (ctx) => {
  const { deps } = ctx;
  const now = deps.clock.now();
  const env = envClass(deps);
  const actionId = String(ctx.job.payload.actionId);
  const round = Number(ctx.job.payload.round ?? 0);
  const a = await ctx.tx("ov_reconciler", (c) => one(c, `select a.*, w.measurement, w.family, w.id as wo_id, w.meta as wo_meta, acc.external_id as ext_account, av.inputs->'attachments'->0 as item from ov.actions a left join ov.work_orders w on w.id = a.work_order_id left join ov.accounts acc on acc.id = a.account_id left join ov.asset_versions av on av.id = a.asset_version_id where a.id = $1`, [actionId]));
  if (!a || a.state !== "verified") return { kind: "done", result: { skip: a?.state ?? "missing" } };
  const verifiedAt = new Date(a.verified_at ?? now);
  const ageHours = (now.getTime() - verifiedAt.getTime()) / HOUR;

  const reg = deps.providers.op(a.operation);
  let read = 0;
  let unknown = 0;
  if (reg?.adapter.metrics && a.external_id) {
    ctx.usage.providerCalls++;
    try {
      const res = await reg.adapter.metrics(deps.providerCtx, { operation: a.operation, accountId: a.account_id, externalAccountId: a.ext_account ?? "", externalIds: [a.external_id] });
      await ctx.tx("ov_reconciler", async (c) => {
        for (const m of res.items) {
          if (m.externalId !== a.external_id) continue;
          // Stored at the provider's report time: a replayed report changes nothing, and a late report of an earlier
          // moment never reads as the latest.
          const at = reportedAt(m.observedAt, now);
          await c.query(`insert into ov.action_metrics (action_id, metric, observed_at, age_hours, value, source, evidence_class) values ($1,$2,$3,$4,$5,$6,$7) on conflict do nothing`, [a.id, m.metric, at, Math.max(0, (at.getTime() - verifiedAt.getTime()) / HOUR), m.value, a.operation, a.evidence_class]);
          if (m.value === null) unknown++;
          else read++;
        }
      });
    } catch (e) {
      deps.log("measure_read_failed", { action: a.id, error: (e as Error).message });
    }
  }

  // Outreach outcomes: replies to this touch and whether the placement is live (outreach-results.ts).
  const own = await outreachReadings(ctx, a);
  if (own.length) {
    await ctx.tx("ov_reconciler", async (c) => {
      for (const m of own) {
        await c.query(`insert into ov.action_metrics (action_id, metric, observed_at, age_hours, value, source, evidence_class) values ($1,$2,$3,$4,$5,$6,$7) on conflict do nothing`, [a.id, m.metric, now, ageHours, m.value, m.source, a.evidence_class]);
        if (m.value === null) unknown++;
        else read++;
        // A placement that shows our item without a link is awareness, never a visit.
        for (const p of m.awareness ?? []) await recordAwareness(c, { actionId: a.id, kind: "placement", url: p.url, outlet: p.outlet, now });
      }
    });
  }

  return ctx.tx("ov_reconciler", async (c) => {
    const choices = await loadChoices(c);
    const scopes = [`account:${a.account_id}`, `channel:${a.channel}`];
    const evaluate = numOrNull(choices, "measurement.evaluate_after_hours", scopes, now, env);
    const fast = numOrNull(choices, "measurement.fast_check_minutes", scopes, now, env);
    if (evaluate === null) return { kind: "done" as const, result: { read, unknown, stopped: "no recorded measurement period" } };
    const ages = measurementAges(evaluate, fast);
    const nextAge = ages.find((x) => x > ageHours + 1e-6);
    // A reading prompted by a reply (inbound.ts) is extra: the scheduled rounds carry on as they were.
    if (ctx.job.payload.trigger) return { kind: "done" as const, result: { read, unknown, ageHours: Math.round(ageHours * 10) / 10, trigger: String(ctx.job.payload.trigger) } };
    if (nextAge !== undefined) {
      const due = new Date(verifiedAt.getTime() + nextAge * HOUR);
      await enqueue(c, { key: `measure:${a.id}:${round + 1}`, class: "measure", payload: { actionId: a.id, channel: a.channel, accountId: a.account_id, round: round + 1 }, dueAt: due, fairnessKey: `measure:${a.channel}` });
    }
    return { kind: "done" as const, result: { read, unknown, ageHours: Math.round(ageHours * 10) / 10, next: nextAge ?? null, evaluated: ageHours >= evaluate } };
  });
};
