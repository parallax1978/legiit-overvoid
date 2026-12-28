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
import { loadChoices } from "../choices";
import { envClass } from "../deps";
import { dailyNumbers, dailyText } from "./daily-output";
import { moneyText, paidCostPerQualifiedVisit, pctText, periodFunnel, show } from "../../measurement/funnel";
import { sourceTotals } from "../../measurement/visit-sources";

const DAY = 86_400_000;

async function visitsBlock(c: pg.PoolClient, start: Date, end: Date): Promise<Record<string, unknown>> {
  const source = await one(c, `select 1 from ov.capability_status where (operation like 'matomo.%' or operation like 'ga4.%' or operation like 'clicky.%' or operation like 'tag.%') and status in ('implemented_unverified', 'tested_in_sandbox', 'verified_live') limit 1`);
  if (!source) return { status: "unknown", reason: "no analytics source connected; visit metrics read unknown and only visit-dependent decisions wait" };
  // Each real visit once: where two sources report the same site and days, only the counted source's visits.
  const rows = await all(c, `select destination_group as g, visitor_status as v, count(*) filter (where filter_reason is null)::int as n, count(*) filter (where filter_reason is null and qualified)::int as q, count(*) filter (where filter_reason is not null)::int as filtered from ov.visits where occurred_at > $1 and occurred_at <= $2 and counted group by 1, 2`, [start, end]);
  // Qualified visit rate with measurement coverage beside it, overall and per destination group (brief section 7).
  const f = await periodFunnel(c, start, end);
  const out: Record<string, { new: number; returning: number; unknown: number; qualified: number; filtered: number } | { unmeasured: string }> = {};
  const counts: Record<string, { new: number; returning: number; unknown: number; qualified: number; filtered: number }> = {};
  for (const g of ["legiit_com", "legiit_leads", "other"]) counts[g] = { new: 0, returning: 0, unknown: 0, qualified: 0, filtered: 0 };
  for (const r of rows) {
    const b = counts[r.g]!;
    b[r.v as "new" | "returning" | "unknown"] += r.n;
    b.qualified += r.q;
    b.filtered += r.filtered;
  }
  // A destination no source reported reads unknown with the reason, never zero, while another destination is measured.
  for (const [g, b] of Object.entries(counts)) out[g] = f.unmeasured[g as keyof typeof f.unmeasured] ? { unmeasured: f.unmeasured[g as keyof typeof f.unmeasured]! } : b;
  const brief = (x: typeof f.overall) => ({ total: x.total, filtered: x.filtered, eligible: x.eligible, measurable: x.measurable, qualified: x.qualified, coverage: x.coverage, qualifiedVisitRate: x.qualifiedVisitRate });
  // Each source's own totals per site, counted or not, for diagnosis (which source counts where is the precedence).
  const bySource = await sourceTotals(c, start, end);
  return { status: "measured", byDestination: out, funnel: { overall: brief(f.overall), byDestination: Object.fromEntries(Object.entries(f.byDestination).map(([g, x]) => [g, brief(x)])) }, bySource };
}

/** Paid cost per qualified visit per campaign Overvoid launched, and the separate fully loaded figure (to date). */
async function paidBlock(c: pg.PoolClient, start: Date, end: Date) {
  const campaigns = await paidCostPerQualifiedVisit(c, start, end);
  return { campaigns, note: "matched media spend / attributed paid qualified sessions, to date; the fully loaded figure adds AI, creative, placement and other costs and is unknown while any of them is" };
}

/** The period summary shared by the daily report, the weekly review and the dashboard. */
export async function periodSummary(c: pg.PoolClient, start: Date, end: Date) {
  return common(c, start, end);
}

/**
 * How much the system needed people (brief section 8): human decisions, manual steps per delivered campaign, time
 * waiting for a person, work diverted to staff, automatic recovery rate, cost per verified outcome and the recurring
 * reasons for intervention. Purchase and ad approvals are counted apart from reviews and speaking pitches.
 */
export async function humanTouch(c: pg.PoolClient, start: Date, end: Date) {
  const byKind = await all(
    c,
    `select x.kind, count(distinct d.id)::int n from ov.approval_decisions d cross join lateral jsonb_array_elements(d.covers) e cross join lateral (select e->>'kind' as kind) x
      where d.decided_at > $1 and d.decided_at <= $2 group by 1`,
    [start, end],
  );
  const decisions = (await one(c, `select count(*)::int n from ov.approval_decisions where decided_at > $1 and decided_at <= $2`, [start, end]))!.n;
  const kinds = Object.fromEntries(byKind.map((r) => [r.kind, r.n])) as Record<string, number>;
  const waits = (await one(
    c,
    `select count(*)::int n, percentile_cont(0.5) within group (order by extract(epoch from resolved_at - requested_at)) as median_s,
            max(extract(epoch from resolved_at - requested_at)) as max_s
       from ov.decision_items where resolved_at > $1 and resolved_at <= $2 and state in ('approved', 'rejected', 'sent')`,
    [start, end],
  ))!;
  const oldest = await one(c, `select extract(epoch from ($1::timestamptz - min(requested_at)))::float as s, count(*)::int n from ov.decision_items where state = 'waiting'`, [end]);
  const delivered = (await one(c, `select count(*)::int n from ov.actions where state in ('verified', 'delivered_not_public') and verified_at > $1 and verified_at <= $2`, [start, end]))!.n;
  const assisted = (await one(c, `select count(*)::int n from ov.actions where evidence_class = 'assisted' and updated_at > $1 and updated_at <= $2`, [start, end]))!.n;
  const diverted = (await one(c, `select count(*)::int n from ov.conversations where routed_to is not null and coalesce(last_inbound_at, created_at) > $1 and coalesce(last_inbound_at, created_at) <= $2`, [start, end]))?.n ?? 0;
  const jobs = (await one(
    c,
    `select count(*) filter (where attempts > 1 and state = 'succeeded')::int recovered,
            count(*) filter (where attempts > 1 or state = 'failed')::int troubled,
            count(*) filter (where state = 'failed')::int failed
       from ov.jobs where updated_at > $1 and updated_at <= $2`,
    [start, end],
  ))!;
  const cost = (await one(
    c,
    // Ongoing work only: the private qualification runs are one-off and are reported on their own line.
    `select sum(coalesce((usage->>'usd')::numeric * 100, amount_minor)) filter (where category <> 'ad_spend') as known, count(*) filter (where amount_minor is null and category <> 'ad_spend')::int unknown
       from ov.costs where period_end > $1 and period_end <= $2 and coalesce(usage->>'purpose', 'live') = 'live'`,
    [start, end],
  ))!;
  const reasons = await all(c, `select kind, count(*)::int n from ov.exceptions where created_at > $1 and created_at <= $2 group by kind order by 2 desc limit 5`, [start, end]);
  const known = cost.known === null ? null : Number(cost.known);
  return {
    decisions: {
      total: decisions,
      reviews: (kinds.review_a ?? 0) + (kinds.review_b ?? 0) + (kinds.review_o ?? 0),
      speakingPitches: kinds.rule_c ?? 0,
      purchasesAndAds: kinds.purchase ?? 0,
      other: Object.entries(kinds).filter(([k]) => k.startsWith("exception:")).reduce((s, [, n]) => s + n, 0),
    },
    manualStepsPerDeliveredCampaign: delivered ? (decisions + assisted) / delivered : null,
    assistedSteps: assisted,
    waitingForAPerson: { resolved: waits.n, medianSeconds: waits.median_s === null ? null : Number(waits.median_s), maxSeconds: waits.max_s === null ? null : Number(waits.max_s), waitingNow: oldest?.n ?? 0, oldestWaitingSeconds: oldest?.s ?? null },
    divertedToStaff: diverted,
    automaticRecovery: { recovered: jobs.recovered, troubled: jobs.troubled, failed: jobs.failed, rate: jobs.troubled ? jobs.recovered / jobs.troubled : null },
    costPerVerifiedOutcome: { amountMinor: delivered && known !== null ? Math.round(known / delivered) : null, verifiedOutcomes: delivered, entriesWithUnknownAmount: cost.unknown, note: "operating cost only; ad spend is reported apart" },
    recurringReasons: reasons,
  };
}

async function common(c: pg.PoolClient, start: Date, end: Date) {
  const findings = (await one(c, `select count(*)::int n from ov.findings where created_at > $1 and created_at <= $2 and not (meta ? 'withdrawn')`, [start, end]))!.n;
  const opps = await all(c, `select state, count(*)::int n from ov.opportunities where updated_at > $1 and updated_at <= $2 group by state`, [start, end]);
  const declined = await all(c, `select decision->>'reason' as reason, count(*)::int n from ov.opportunities where state = 'declined' and updated_at > $1 and updated_at <= $2 group by 1 order by 2 desc limit 5`, [start, end]);
  const delivered = await all(c, `select a.channel, a.kind, w.family, a.public_url as url, a.verified_at, w.products from ov.actions a left join ov.work_orders w on w.id = a.work_order_id where a.state in ('verified', 'delivered_not_public') and a.verified_at > $1 and a.verified_at <= $2 order by a.verified_at desc limit 100`, [start, end]);
  const states = await all(c, `select state, count(*)::int n from ov.actions where updated_at > $1 and updated_at <= $2 and state in ('failed', 'unverified', 'delivered_not_public', 'retired', 'expired') group by state`, [start, end]);
  const waiting = await all(c, `select title, count(*)::int n from ov.decision_items where state = 'waiting' group by title`);
  const aware = await all(c, `select kind, coalesce(locale, 'unknown') as locale, count(*)::int n from ov.awareness where verified_at > $1 and verified_at <= $2 group by 1, 2 order by 1, 2`, [start, end]);
  const awareness = aware.reduce((s, r) => s + r.n, 0);
  const tally = (k: "kind" | "locale") => aware.reduce<Record<string, number>>((m, r) => ({ ...m, [r[k]]: (m[r[k]] ?? 0) + r.n }), {});
  const excluded = (await one(c, `select count(*)::int n from ov.outcomes where excluded and occurred_at > $1 and occurred_at <= $2`, [start, end]))!.n;
  const lessons = await all(c, `select status, count(*)::int n from ov.lessons where created_at > $1 and created_at <= $2 group by status`, [start, end]);
  // Changes in what earlier lessons concluded (D-047): rollbacks, withdrawals, replacements, reversals and cleared fits,
  // each with its reason in the lesson's history. Re-evaluations that left a lesson unchanged are not changes.
  const changed = await all(c, `select kind, count(*)::int n from ov.lesson_events where at > $1 and at <= $2 and kind in ('promoted', 'rolled_back', 'withdrawn', 'replaced', 'reversed', 'fit_cleared', 'reinstated') group by kind`, [start, end]);
  const choices = await all(c, `select key, scope, version, value, status from ov.operating_choices where created_at > $1 and created_at <= $2 and version > 1 order by created_at`, [start, end]);
  const costs = await all(c, `select provider, category, coalesce(usage->>'purpose', 'live') as purpose, sum(coalesce((usage->>'usd')::numeric * 100, amount_minor)) as amount, count(*) filter (where amount_minor is null)::int as unknown from ov.costs where period_end > $1 and period_end <= $2 group by 1, 2, 3 order by 1, 3`, [start, end]);
  const incidents = await all(c, `select kind, scope, opened_at, closed_at from ov.incidents where (opened_at > $1 and opened_at <= $2) or (closed_at > $1 and closed_at <= $2)`, [start, end]);
  const exceptions = await all(c, `select kind, scope, summary from ov.exceptions where created_at > $1 and created_at <= $2`, [start, end]);
  return {
    period: { start: start.toISOString(), end: end.toISOString() },
    discovery: { findings, opportunities: Object.fromEntries(opps.map((o) => [o.state, o.n])), declinedReasons: declined },
    delivered: { count: delivered.length, items: delivered.map((d) => ({ channel: d.channel, kind: d.kind, family: d.family, url: d.url, verifiedAt: d.verified_at, products: d.products })) },
    notDelivered: Object.fromEntries(states.map((s) => [s.state, s.n])),
    visits: await visitsBlock(c, start, end),
    paid: await paidBlock(c, start, end),
    awareness: { verifiedMentions: awareness, byKind: tally("kind"), byLocale: tally("locale"), note: "link-free awareness (our verified link-free posts and placements without a link) is never counted as visits" },
    excludedOutcomes: { count: excluded, note: "seller registrations, recruitment leads, first listings and unclear registrations earn no credit" },
    decisionsWaiting: { count: waiting.reduce((s, w) => s + w.n, 0), byKind: waiting },
    learning: { lessons: Object.fromEntries(lessons.map((l) => [l.status, l.n])), lessonChanges: Object.fromEntries(changed.map((l) => [l.kind, l.n])), operatingChoicesChanged: choices },
    costs: costs.map((x) => ({ provider: x.provider, category: x.category, amountMinor: x.amount === null ? null : Number(x.amount), entriesWithUnknownAmount: x.unknown })),
    incidents,
    exceptions,
  };
}

export function summaryText(kind: string, b: Awaited<ReturnType<typeof common>>): string {
  const v = b.visits as any;
  const visits = v.status === "measured" ? Object.entries(v.byDestination as Record<string, any>).map(([g, x]) => (typeof x.unmeasured === "string" ? `${g}: unknown (${x.unmeasured})` : `${g}: ${x.new} new / ${x.returning} returning / ${x.unknown} unknown (${x.qualified} qualified)`)).join("; ") : "visits unknown (no analytics source)";
  const rate = v.status === "measured" ? `Qualified visit rate ${show(v.funnel.overall.qualifiedVisitRate, pctText)}, measurement coverage ${show(v.funnel.overall.coverage, pctText)}.` : "";
  const paid = b.paid.campaigns.map((p) => `Paid ${p.platform} ${p.externalCampaignId}: ${show(p.costPerQualifiedVisit, moneyText(p.currency))} per qualified visit (${p.sessions.qualified} qualified); fully loaded ${show(p.fullyLoaded.costPerQualifiedVisit, moneyText(p.currency))}.`).join("\n");
  return [
    `${kind === "daily" ? "Daily summary" : "Weekly strategy review"} ${b.period.start.slice(0, 10)} to ${b.period.end.slice(0, 10)}`,
    `Found ${b.discovery.findings} findings; delivered and verified ${b.delivered.count}.`,
    `Visits: ${visits}.${rate ? ` ${rate}` : ""} Link-free awareness (not visits): ${b.awareness.verifiedMentions}${b.awareness.verifiedMentions ? ` (by locale: ${Object.entries(b.awareness.byLocale).map(([l, n]) => `${l} ${n}`).join(", ")})` : ""}.`,
    paid,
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
    const material = body.delivered.count > 0 || Object.keys(body.learning.lessons).length > 0 || Object.keys(body.learning.lessonChanges).length > 0 || body.learning.operatingChoicesChanged.length > 0 || body.decisionsWaiting.count !== prevWaiting || body.incidents.length > 0 || body.exceptions.length > 0;
    // The owner's daily report (D-123): each channel's numbers against its minimum, every day, whatever happened.
    const choices = await loadChoices(c);
    const numbers = await dailyNumbers(c, start, now, choices, envClass(ctx.deps));
    const counted = numbers.lines.some((l) => l.minimum > 0);
    const recover = (await one(c, `select value from ov.settings where key = 'recovery_url'`))?.value;
    const base = typeof recover === "string" && recover.startsWith("https://") ? new URL(recover).origin : null;
    const text = counted ? [`Daily numbers, ${start.toISOString().slice(0, 10)} to ${now.toISOString().slice(0, 10)}`, ...dailyText(numbers, base)].join("\n") : summaryText("daily", body);
    const r = await store(c, "daily", start, now, counted ? { ...body, output: numbers } : body, material || counted, text);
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
         left join ov.visits v on v.action_id = a.id and v.counted
        where w.created_at > $1 and w.created_at <= $2 and not w.preview
        group by 1, 2 order by 1, 2`,
      [start, now],
    );
    const missed = await all(c, `select stage, count(*)::int n from ov.missed_windows where created_at > $1 and created_at <= $2 group by stage`, [start, now]);
    // Lessons in force, however old, with what the latest re-evaluation found (D-047).
    const active = await all(c, `select id, statement, scope, created_at, review->>'outcome' as last_review, reviewed_at, (select count(*)::int from ov.lesson_applications la where la.lesson_id = l.id) as applied from ov.lessons l where status = 'active' order by created_at desc limit 20`);
    const next = await all(c, `select family, angle, products, deadline, score from ov.opportunities where state in ('detected', 'scored') order by score desc nulls last limit 10`);
    const review = { ...body, allocation, missedWindows: missed, activeLessons: active, humanTouches: await humanTouch(c, start, now), next };
    const r = await store(c, "weekly", start, now, review, true, summaryText("weekly", body));
    return { kind: "done" as const, result: { report: r?.id ?? null } };
  });
};
