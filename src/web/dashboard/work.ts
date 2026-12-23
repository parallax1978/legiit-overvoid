/**
 * Pages of work and of what was sent, each with the true number behind it, for Content and Activity. Read only: a long
 * history is paged, never cut off without saying so.
 */
import type pg from "pg";
import { all, one } from "../../db/pool";
import { mediaOf, type MediaView } from "./read";

const iso = (d: unknown): string | null => (d ? new Date(d as string).toISOString() : null);

export type WorkFilter = "previews" | "making" | "approval" | "scheduled" | "sent" | "stopped" | "all";
const LAST = `left join lateral (select a.id, a.state, a.state_reason, a.kind, a.account_id, a.public_url, a.wake_at, a.verified_at, a.decision_item_id from ov.actions a where a.work_order_id = w.id order by a.created_at desc limit 1) a on true`;
const WORK: Record<WorkFilter, string> = {
  previews: `w.preview and w.state = 'preview'`,
  making: `w.state in ('queued', 'producing', 'checking', 'repairing')`,
  approval: `a.state = 'pending_review'`,
  scheduled: `not w.preview and a.state in ('eligible', 'scheduled', 'deferred', 'dispatching')`,
  sent: `a.state in ('submitted', 'uncertain', 'verified', 'delivered_not_public', 'unverified')`,
  stopped: `(w.state in ('blocked', 'retired') or a.state in ('failed', 'declined', 'expired', 'voided', 'retired', 'skipped'))`,
  all: `true`,
};

export interface WorkRow {
  id: string;
  channel: string;
  state: string;
  preview: boolean;
  title: string | null;
  subject: string | null;
  text: string | null;
  angle: string;
  need: string | null;
  products: string[];
  destination: string | null;
  account: string | null;
  madeAt: string;
  reason: string | null;
  action: { state: string; kind: string; reason: string | null; url: string | null; at: string | null } | null;
  media: MediaView[];
}

export async function workCounts(c: pg.PoolClient): Promise<Record<WorkFilter, number>> {
  return (await one<Record<WorkFilter, number>>(c, `select ${(Object.keys(WORK) as WorkFilter[]).map((k) => `count(*) filter (where ${WORK[k]})::int as "${k}"`).join(", ")} from ov.work_orders w ${LAST}`))!;
}

export async function workList(c: pg.PoolClient, filter: WorkFilter, limit: number, offset = 0): Promise<{ total: number; rows: WorkRow[] }> {
  const rows = await all<any>(
    c,
    `select w.id, w.channel, w.state, w.preview, w.angle, w.destination_url, w.created_at, coalesce(w.meta->'blocked'->>'reason', w.meta->>'retired') as reason, o.products, f.summary as need, acc.display_name as account,
            v.content, a.state as a_state, a.kind as a_kind, a.state_reason as a_reason, a.public_url, coalesce(a.verified_at, a.wake_at) as a_at, a.id as a_id
       from ov.work_orders w ${LAST}
       left join ov.accounts acc on acc.id = a.account_id
       left join ov.opportunities o on o.id = w.opportunity_id
       left join lateral (select summary from ov.findings where id = any(o.finding_ids) and not (meta ? 'withdrawn') order by evidence_strength desc limit 1) f on true
       left join lateral (select v.content from ov.asset_versions v join ov.assets s on s.id = v.asset_id where s.work_order_id = w.id order by v.created_at desc limit 1) v on true
      where ${WORK[filter]} order by w.created_at desc, w.id limit $1 offset $2`,
    [limit, offset],
  );
  const media = await mediaOf(c, rows.map((r) => String(r.id)));
  const s = (v: unknown) => (typeof v === "string" && v ? v : null);
  return {
    total: (await workCounts(c))[filter],
    rows: rows.map((r) => ({
      id: r.id, channel: r.channel, state: r.state, preview: r.preview === true, title: s(r.content?.title), subject: s(r.content?.subject), text: s(r.content?.text) ?? s(r.content?.body), angle: r.angle, need: r.need ?? null, products: r.products ?? [],
      destination: r.destination_url ?? null, account: r.account ?? null, madeAt: iso(r.created_at)!, reason: r.reason ?? null,
      action: r.a_id ? { state: r.a_state, kind: r.a_kind, reason: r.a_reason ?? null, url: r.public_url ?? null, at: iso(r.a_at) } : null, media: media.get(String(r.id)) ?? [],
    })),
  };
}

export type ActionFilter = "all" | "delivered" | "upcoming" | "waiting" | "checking" | "failed" | "ended";
const ACTIONS: Record<ActionFilter, string> = {
  all: `true`,
  delivered: `a.state in ('verified', 'delivered_not_public')`,
  upcoming: `a.state in ('scheduled', 'eligible', 'deferred')`,
  waiting: `a.state = 'pending_review'`,
  checking: `a.state in ('submitted', 'uncertain', 'dispatching')`,
  failed: `a.state in ('failed', 'unverified')`,
  ended: `a.state in ('declined', 'expired', 'voided', 'retired', 'skipped')`,
};
const ORDER: Partial<Record<ActionFilter, string>> = { delivered: "a.verified_at desc", upcoming: "a.wake_at nulls last" };

export async function actionCounts(c: pg.PoolClient, since: Date | null): Promise<Record<ActionFilter, number>> {
  // What is still to come, waiting or being checked is current, whatever day it was made.
  const inTime = (k: ActionFilter) => (["upcoming", "waiting", "checking"].includes(k) ? "true" : "($1::timestamptz is null or a.updated_at > $1)");
  return (await one<Record<ActionFilter, number>>(c, `select ${(Object.keys(ACTIONS) as ActionFilter[]).map((k) => `count(*) filter (where ${ACTIONS[k]} and ${inTime(k)})::int as "${k}"`).join(", ")} from ov.actions a`, [since]))!;
}

export async function actionList(c: pg.PoolClient, filter: ActionFilter, since: Date | null, limit: number, offset = 0) {
  const current = ["upcoming", "waiting", "checking"].includes(filter);
  const rows = await all<any>(
    c,
    `select a.id, a.channel, a.kind, a.state, a.state_reason, a.public_url, a.evidence_class, a.verified_at, a.submitted_at, a.wake_at, a.updated_at, (a.payload ? 'followUpOf') as follow_up, a.decision_item_id,
            w.id as work_id, w.angle, acc.display_name as account
       from ov.actions a left join ov.work_orders w on w.id = a.work_order_id left join ov.accounts acc on acc.id = a.account_id
      where ${ACTIONS[filter]} and (${current ? "$1::timestamptz is null or true" : "$1::timestamptz is null or a.updated_at > $1"}) order by ${ORDER[filter] ?? "a.updated_at desc"}, a.id limit $2 offset $3`,
    [since, limit, offset],
  );
  return rows.map((r) => ({
    id: r.id as string, channel: r.channel as string, kind: r.kind as string, state: r.state as string, reason: (r.state_reason as string | null) ?? null, url: (r.public_url as string | null) ?? null, evidenceClass: r.evidence_class as string,
    at: iso(["scheduled", "eligible", "deferred"].includes(r.state) ? r.wake_at : (r.verified_at ?? r.submitted_at ?? r.updated_at)), followUp: r.follow_up === true, workId: (r.work_id as string | null) ?? null, angle: (r.angle as string | null) ?? null, account: (r.account as string | null) ?? null, itemId: (r.decision_item_id as string | null) ?? null,
  }));
}
export type ActionRow = Awaited<ReturnType<typeof actionList>>[number];
