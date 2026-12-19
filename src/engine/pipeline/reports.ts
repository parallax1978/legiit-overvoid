/**
 * Reports (brief section 8): one brief daily summary, sent only when something material changed, and a weekly
 * strategy review stored every week. Both are built from the database alone: verified deliveries with links,
 * visits split by destination group and by new, returning and unknown visitors, link-free awareness apart from
 * visits, decisions waiting apart from failures and deliveries, learning applied, costs by provider and incidents.
 * Unknown stays unknown.
 */
import type pg from "pg";
import type { Handler } from "../runner";
import { all, one } from "../../db/pool";

const DAY = 86_400_000;

async function visitsBlock(c: pg.PoolClient, start: Date, end: Date): Promise<Record<string, unknown>> {
  const source = await one(c, `select 1 from ov.capability_status where (operation like 'ga4.%' or operation like 'clicky.%' or operation like 'tag.%') and status in ('implemented_unverified', 'tested_in_sandbox', 'verified_live') limit 1`);
  if (!source) return { status: "unknown", reason: "no analytics source connected; visit metrics read unknown and only visit-dependent decisions wait" };
  const rows = await all(c, `select destination_group as g, visitor_status as v, count(*) filter (where filter_reason is null)::int as n, count(*) filter (where filter_reason is null and qualified)::int as q, count(*) filter (where filter_reason is not null)::int as filtered from ov.visits where occurred_at > $1 and occurred_at <= $2 group by 1, 2`, [start, end]);
  const out: Record<string, { new: number; returning: number; unknown: number; qualified: number; filtered: number }> = {};
  for (const g of ["legiit_com", "legiit_leads", "other"]) out[g] = { new: 0, returning: 0, unknown: 0, qualified: 0, filtered: 0 };
  for (const r of rows) {
    const b = out[r.g]!;
    b[r.v as "new" | "returning" | "unknown"] += r.n;
    b.qualified += r.q;
    b.filtered += r.filtered;
  }
  return { status: "measured", byDestination: out };
}

async function common(c: pg.PoolClient, start: Date, end: Date) {
  const findings = (await one(c, `select count(*)::int n from ov.findings where created_at > $1 and created_at <= $2`, [start, end]))!.n;
  const opps = await all(c, `select state, count(*)::int n from ov.opportunities where updated_at > $1 and updated_at <= $2 group by state`, [start, end]);
  const declined = await all(c, `select decision->>'reason' as reason, count(*)::int n from ov.opportunities where state = 'declined' and updated_at > $1 and updated_at <= $2 group by 1 order by 2 desc limit 5`, [start, end]);
  const delivered = await all(c, `select a.channel, a.kind, w.family, a.public_url as url, a.verified_at, w.products from ov.actions a left join ov.work_orders w on w.id = a.work_order_id where a.state in ('verified', 'delivered_not_public') and a.verified_at > $1 and a.verified_at <= $2 order by a.verified_at desc limit 100`, [start, end]);
  const states = await all(c, `select state, count(*)::int n from ov.actions where updated_at > $1 and updated_at <= $2 and state in ('failed', 'unverified', 'delivered_not_public', 'retired', 'expired') group by state`, [start, end]);
  const waiting = await all(c, `select title, count(*)::int n from ov.decision_items where state = 'waiting' group by title`);
  const awareness = (await one(c, `select count(*)::int n from ov.awareness where verified_at > $1 and verified_at <= $2`, [start, end]))!.n;
  const excluded = (await one(c, `select count(*)::int n from ov.outcomes where excluded and occurred_at > $1 and occurred_at <= $2`, [start, end]))!.n;
  const lessons = await all(c, `select status, count(*)::int n from ov.lessons where created_at > $1 and created_at <= $2 group by status`, [start, end]);
  const choices = await all(c, `select key, scope, version, value, status from ov.operating_choices where created_at > $1 and created_at <= $2 and version > 1 order by created_at`, [start, end]);
  const costs = await all(c, `select provider, category, sum(amount_minor)::bigint as amount, count(*) filter (where amount_minor is null)::int as unknown from ov.costs where period_end > $1 and period_end <= $2 group by 1, 2 order by 1`, [start, end]);
  const incidents = await all(c, `select kind, scope, opened_at, closed_at from ov.incidents where (opened_at > $1 and opened_at <= $2) or (closed_at > $1 and closed_at <= $2)`, [start, end]);
  const exceptions = await all(c, `select kind, scope, summary from ov.exceptions where created_at > $1 and created_at <= $2`, [start, end]);
  return {
    period: { start: start.toISOString(), end: end.toISOString() },
    discovery: { findings, opportunities: Object.fromEntries(opps.map((o) => [o.state, o.n])), declinedReasons: declined },
    delivered: { count: delivered.length, items: delivered.map((d) => ({ channel: d.channel, kind: d.kind, family: d.family, url: d.url, verifiedAt: d.verified_at, products: d.products })) },
    notDelivered: Object.fromEntries(states.map((s) => [s.state, s.n])),
    visits: await visitsBlock(c, start, end),
    awareness: { verifiedMentions: awareness, note: "link-free awareness is never counted as visits" },
    excludedOutcomes: { count: excluded, note: "seller registrations, recruitment leads, first listings and unclear registrations earn no credit" },
    decisionsWaiting: { count: waiting.reduce((s, w) => s + w.n, 0), byKind: waiting },
    learning: { lessons: Object.fromEntries(lessons.map((l) => [l.status, l.n])), operatingChoicesChanged: choices },
    costs: costs.map((x) => ({ provider: x.provider, category: x.category, amountMinor: x.amount === null ? null : Number(x.amount), entriesWithUnknownAmount: x.unknown })),
    incidents,
    exceptions,
  };
}

function summaryText(kind: string, b: Awaited<ReturnType<typeof common>>): string {
  const v = b.visits as any;
  const visits = v.status === "measured" ? Object.entries(v.byDestination as Record<string, any>).map(([g, x]) => `${g}: ${x.new} new / ${x.returning} returning / ${x.unknown} unknown (${x.qualified} qualified)`).join("; ") : "visits unknown (no analytics source)";
  return [
    `${kind === "daily" ? "Daily summary" : "Weekly strategy review"} ${b.period.start.slice(0, 10)} to ${b.period.end.slice(0, 10)}`,
    `Found ${b.discovery.findings} findings; delivered and verified ${b.delivered.count}.`,
    `Visits: ${visits}. Awareness mentions: ${b.awareness.verifiedMentions}.`,
    `Decisions waiting: ${b.decisionsWaiting.count}.`,
    b.incidents.length ? `Incidents: ${b.incidents.map((i) => `${i.kind}${i.closed_at ? " (closed)" : ""}`).join(", ")}.` : "",
  ].filter(Boolean).join("\n");
}

async function store(c: pg.PoolClient, kind: "daily" | "weekly", start: Date, end: Date, body: unknown, material: boolean, text: string): Promise<{ id: string; sent: boolean } | null> {
  const row = await one(c, `insert into ov.reports (kind, period_start, period_end, body, material, sent_at) values ($1, $2, $3, $4, $5, $6) on conflict (kind, period_start) do nothing returning id`, [kind, start, end, body, material, material ? end : null]);
  if (!row) return null;
  if (material) await c.query(`insert into ov.alert_outbox (destination, payload, next_attempt_at) select d.id, $1, $2 from ov.alert_destinations d where d.active`, [{ kind: `${kind}_report`, reportId: row.id, text }, end]);
  return { id: row.id, sent: material };
}

export const reportDailyHandler: Handler = async (ctx) => {
  const now = ctx.deps.clock.now();
  return ctx.tx("ov_app", async (c) => {
    const prev = await one(c, `select period_end, body from ov.reports where kind = 'daily' order by period_end desc limit 1`);
    const start = prev ? new Date(prev.period_end) : new Date(now.getTime() - DAY);
    const body = await common(c, start, now);
    const prevWaiting = prev?.body?.decisionsWaiting?.count ?? 0;
    // Material: something was delivered or learned, the waiting count changed, an incident or exception moved.
    const material = body.delivered.count > 0 || Object.keys(body.learning.lessons).length > 0 || body.learning.operatingChoicesChanged.length > 0 || body.decisionsWaiting.count !== prevWaiting || body.incidents.length > 0 || body.exceptions.length > 0;
    const r = await store(c, "daily", start, now, body, material, summaryText("daily", body));
    return { kind: "done" as const, result: { report: r?.id ?? null, material } };
  });
};

export const reportWeeklyHandler: Handler = async (ctx) => {
  const now = ctx.deps.clock.now();
  return ctx.tx("ov_app", async (c) => {
    const start = new Date(now.getTime() - 7 * DAY);
    const body = await common(c, start, now);
    // Allocation follows verified results per unit of effort: effort and results per product and channel.
    const allocation = await all(
      c,
      `select p.product, w.channel, count(distinct w.id)::int as work_orders,
              count(distinct a.id) filter (where a.state in ('verified', 'delivered_not_public'))::int as delivered,
              count(v.*) filter (where v.qualified and v.filter_reason is null)::int as qualified_visits
         from ov.work_orders w cross join lateral unnest(coalesce(w.products, '{}'::text[])) p(product)
         left join ov.actions a on a.work_order_id = w.id
         left join ov.visits v on v.action_id = a.id
        where w.created_at > $1 and w.created_at <= $2
        group by 1, 2 order by 1, 2`,
      [start, now],
    );
    const missed = await all(c, `select stage, count(*)::int n from ov.missed_windows where created_at > $1 and created_at <= $2 group by stage`, [start, now]);
    const active = await all(c, `select id, statement, scope, (select count(*)::int from ov.lesson_applications la where la.lesson_id = l.id) as applied from ov.lessons l where status = 'active' order by created_at desc limit 20`);
    const touches = (await one(c, `select count(*)::int n from ov.approval_decisions where decided_at > $1 and decided_at <= $2`, [start, now]))!.n;
    const next = await all(c, `select family, angle, products, deadline, score from ov.opportunities where state in ('detected', 'scored') order by score desc nulls last limit 10`);
    const review = { ...body, allocation, missedWindows: missed, activeLessons: active, humanTouches: { decisions: touches, perDeliveredCampaign: body.delivered.count ? touches / body.delivered.count : null }, next };
    const r = await store(c, "weekly", start, now, review, true, summaryText("weekly", body));
    return { kind: "done" as const, result: { report: r?.id ?? null } };
  });
};
