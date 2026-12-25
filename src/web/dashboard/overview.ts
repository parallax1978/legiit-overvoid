/**
 * Bounded, read-only figures for the dashboard's frame and Overview: the operating state, the headline numbers and
 * the time series behind the charts. Totals come from counts over the stated window, never from a list of recent
 * rows, and a figure that cannot be measured is null with its reason, never zero.
 */
import type pg from "pg";
import { all, one } from "../../db/pool";
import type { WebSession } from "../session";
import { publishingAccounts, type IntegrationView } from "./integrations";
import { activationProof, exceptions, proposalsNeedingValues, runningAds, status } from "./read";
import { IN_WINDOW, VISIT_ROWS, visitSourceName, visitWindow } from "./visit-window";

export const PERIODS = { "24h": { label: "Last 24 hours", hours: 24, step: "hour" }, "7d": { label: "Last 7 days", hours: 168, step: "day" }, "30d": { label: "Last 30 days", hours: 720, step: "day" } } as const;
export type Period = keyof typeof PERIODS;
export const periodOf = (v: string | undefined): Period => (v === "7d" || v === "30d" ? v : "24h");
export const startOf = (p: Period, now: Date) => new Date(now.getTime() - PERIODS[p].hours * 3_600_000);

export type Tone = "good" | "warn" | "bad" | "idle";
export interface ShellState {
  discovery: { label: string; tone: Tone; href: string; why: string };
  publishing: { label: string; tone: Tone; href: string; why: string };
  paused: boolean;
  lastPulseAt: string | null;
  decisions: number;
  attention: number;
  runningAds: number;
}

export { VISIT_SOURCE_NAMES, visitSourceName } from "./visit-window";

export async function trackingOn(c: pg.PoolClient): Promise<boolean> {
  return !!(await one(c, `select 1 from ov.capability_status where (operation like 'matomo.%' or operation like 'ga4.%' or operation like 'clicky.%' or operation like 'tag.%') and status in ('implemented_unverified', 'tested_in_sandbox', 'verified_live') limit 1`));
}

/** The frame's facts: the same ones on every screen, each from the live records. */
export async function shellState(c: pg.PoolClient, _s: WebSession, now: Date, views: IntegrationView[]): Promise<ShellState> {
  const st = await status(c, now);
  const src = await one<{ working: number; failing: number; active: number }>(c, `select count(*) filter (where active and last_outcome in ('read', 'unchanged'))::int as working, count(*) filter (where active and last_outcome = 'failed')::int as failing, count(*) filter (where active)::int as active from ov.sources`);
  const decisions = (await one<{ n: number }>(c, `select count(*)::int as n from ov.decision_items where state = 'waiting'`))!.n;
  const values = (await proposalsNeedingValues(c)).length;
  const open = (await exceptions(c)).length + st.openIncidents.length;
  const ads = (await runningAds(c)).length;
  const proof = await activationProof(c, now);
  const accounts = publishingAccounts(views);
  const pulseOk = !!st.pulse.last && st.pulse.last.ageSeconds < Math.max(900, (st.pulse.intervalSeconds ?? 300) * 4);

  const discovery: ShellState["discovery"] = st.orgPaused
    ? { label: "Everything paused", tone: "warn", href: "/settings/controls", why: "You paused all work. Approved ads already running are not stopped by a pause." }
    : !st.pulse.last
      ? { label: "Discovery not started", tone: "idle", href: "/settings/diagnostics", why: "The scheduler has not run yet." }
      : !pulseOk
        ? { label: "Discovery stopped", tone: "bad", href: "/settings/diagnostics", why: "The scheduler has not run when it should have." }
        : src!.working
          ? { label: "Discovery active", tone: "good", href: "/opportunities?view=sources", why: `${src!.working} of ${src!.active} sources are working.` }
          : { label: "Discovery waiting", tone: "warn", href: "/opportunities?view=sources", why: "No source has answered yet." };
  const publishing: ShellState["publishing"] = st.orgPaused
    ? { label: "Publishing paused", tone: "warn", href: "/settings/controls", why: "Resume when you want work to go out again." }
    : !accounts.allowed
      ? { label: "Publishing off", tone: "idle", href: "/accounts?show=publishing", why: "Overvoid has no account it may post from." }
      : proof.done
        ? { label: "Publishing on", tone: "good", href: "/accounts?show=publishing", why: "Allowed work goes out by itself, after your reviews." }
        : { label: "Publishing getting ready", tone: "warn", href: "/accounts?show=publishing", why: `Waiting for ${proof.waitingOn ?? "the last checks"}.` };
  const setup = (accounts.allowed ? 0 : 1) + ((await trackingOn(c)) ? 0 : 1);
  return { discovery, publishing, paused: st.orgPaused, lastPulseAt: st.pulse.last?.at ?? null, decisions, attention: decisions + values + open + setup, runningAds: ads };
}

/** A count that is null with its reason when it cannot be measured, and names where and over which time it was measured. */
export interface VisitFigure {
  value: number | null;
  qualified: number | null;
  why: string | null;
  /** The analytics sources the counted visits came from, in words; null when nothing was counted. */
  source: string | null;
  /**
   * The time the figure covers, in words. It is the chosen period, except where the counted source reports whole days
   * (Matomo, Google Analytics): then it is the calendar days the period stands for, and `note` says which and why.
   */
  period: string;
  note: string | null;
}

export interface Figures {
  /**
   * Every counted visit to Legiit's sites in the exact period, whoever brought it. Kept unchanged for existing
   * callers: it is site traffic, not a result of Overvoid's work. `siteTraffic` and `overvoidVisits` say which is
   * which, and read whole days where the counted source reports by day (see VisitFigure.period).
   */
  visits: { value: number | null; qualified: number | null; why: string | null };
  /** All measured traffic to Legiit's sites: existing business activity, most of it nothing to do with Overvoid. */
  siteTraffic: VisitFigure;
  /** Only the visits through a link Overvoid placed (the landing address carried its marker), credited to a delivered piece. */
  overvoidVisits: VisitFigure;
  /** Every opportunity recorded in the period, the ones that are a buyer asking now, and the updates to Legiit's own pages. */
  opportunities: number;
  buyers: number;
  pages: number;
  findings: number;
  reads: number;
  verified: number;
  drafts: number;
  /** Provider-reported charges, and estimates kept apart from them, in USD cents. */
  charged: number | null;
  estimate: number | null;
  adSpend: Array<{ currency: string; minor: number }>;
}

export async function figures(c: pg.PoolClient, now: Date, p: Period): Promise<Figures> {
  const start = startOf(p, now);
  const on = await trackingOn(c);
  const v = on ? await one<{ n: number; q: number }>(c, `select count(*)::int as n, count(*) filter (where qualified)::int as q from ov.visits where counted and filter_reason is null and occurred_at > $1 and occurred_at <= $2`, [start, now]) : null;
  // The two figures that say whose traffic it is, over whole days where the counted source reports by day.
  const win = on ? await visitWindow(c, now, p, PERIODS[p]) : null;
  const split = win
    ? await one<{ n: number; q: number; ours: number; ours_q: number; sources: string[] | null }>(
        c,
        `select count(*)::int as n, count(*) filter (where v.qualified)::int as q, count(*) filter (where v.action_id is not null)::int as ours, count(*) filter (where v.action_id is not null and v.qualified)::int as ours_q,
                array_agg(distinct e.source) as sources
           from ${VISIT_ROWS} where v.counted and ${IN_WINDOW}`,
        win.params,
      )
    : null;
  const source = split?.sources?.length ? [...split.sources].sort().map(visitSourceName).join(", ") : null;
  const off: VisitFigure = { value: null, qualified: null, why: "Tracking off", source: null, period: PERIODS[p].label, note: null };
  const during = win ? { period: win.label, note: win.note } : { period: PERIODS[p].label, note: null };
  const r = await one<{ reads: number; findings: number }>(c, `select count(*) filter (where outcome in ('read', 'unchanged'))::int as reads, coalesce(sum(findings), 0)::int as findings from ov.source_reads where at > $1 and at <= $2`, [start, now]);
  const o = await one<{ n: number; buyers: number; pages: number }>(
    c,
    `select count(*)::int as n, count(*) filter (where o.work_kind = 'modify_published')::int as pages,
            count(*) filter (where exists (select 1 from ov.findings x where x.id = any(o.finding_ids) and not (x.meta ? 'withdrawn') and x.meta->>'freshness' = 'current'))::int as buyers
       from ov.opportunities o where o.created_at > $1 and o.created_at <= $2`,
    [start, now],
  );
  const d = await one<{ n: number }>(c, `select count(*)::int as n from ov.actions where state in ('verified', 'delivered_not_public') and verified_at > $1 and verified_at <= $2`, [start, now]);
  const w = await one<{ n: number }>(c, `select count(*)::int as n from ov.work_orders where preview and state = 'preview'`);
  const costs = await all<{ ad: boolean; basis: string; currency: string; amount: string | null }>(
    c,
    `select category = 'ad_spend' as ad, basis, currency, sum(coalesce((usage->>'usd')::numeric * 100, amount_minor)) as amount from ov.costs where period_end > $1 and coalesce(usage->>'purpose', 'live') = 'live' group by 1, 2, 3`,
    [start],
  );
  const sum = (basis: string) => {
    const xs = costs.filter((x) => !x.ad && x.basis === basis && x.currency === "USD" && x.amount !== null);
    return xs.length ? xs.reduce((a, x) => a + Number(x.amount), 0) : null;
  };
  return {
    visits: v ? { value: v.n, qualified: v.q, why: null } : { value: null, qualified: null, why: "Tracking off" },
    siteTraffic: split ? { value: split.n, qualified: split.q, why: null, source, ...during } : off,
    overvoidVisits: split ? { value: split.ours, qualified: split.ours_q, why: null, source, ...during } : off,
    opportunities: o!.n, buyers: o!.buyers, pages: o!.pages, findings: r!.findings, reads: r!.reads, verified: d!.n, drafts: w!.n,
    charged: sum("provider_report"), estimate: sum("estimate") ?? (await usageEstimate(c, start)),
    adSpend: costs.filter((x) => x.ad && x.amount !== null).map((x) => ({ currency: x.currency, minor: Number(x.amount) })),
  };
}

/** What live model calls cost at the recorded prices, before the daily cost record exists. Null when no price is known. */
async function usageEstimate(c: pg.PoolClient, start: Date): Promise<number | null> {
  const rates = (await one<{ value: { models?: Record<string, { inPerMTokMinor?: number; outPerMTokMinor?: number }> } }>(c, `select value from ov.settings where key = 'cost.rates'`))?.value?.models ?? {};
  const rows = await all<{ model_id: string; i: string; o: string }>(c, `select model_id, coalesce(sum(input_tokens), 0) as i, coalesce(sum(output_tokens), 0) as o from ov.role_runs where purpose = 'live' and created_at > $1 group by 1`, [start]);
  let total: number | null = null;
  for (const r of rows) {
    const k = rates[r.model_id];
    if (k?.inPerMTokMinor === undefined || k.outPerMTokMinor === undefined) continue;
    total = (total ?? 0) + (Number(r.i) * k.inPerMTokMinor + Number(r.o) * k.outPerMTokMinor) / 1_000_000;
  }
  return total;
}

export type SeriesKey = "reads" | "findings" | "opportunities" | "visits" | "deliveries";
export interface Series {
  key: SeriesKey;
  /** One value per step; null where nothing measured that step. */
  points: Array<{ at: string; value: number | null }>;
  total: number;
  step: "hour" | "day";
}

const SOURCE: Record<SeriesKey, string> = {
  reads: `select at, (case when outcome in ('read', 'unchanged') then 1 else 0 end)::numeric as v from ov.source_reads`,
  findings: `select at, coalesce(findings, 0)::numeric as v from ov.source_reads`,
  opportunities: `select created_at as at, 1::numeric as v from ov.opportunities`,
  visits: `select occurred_at as at, 1::numeric as v from ov.visits where counted and filter_reason is null`,
  deliveries: `select verified_at as at, 1::numeric as v from ov.actions where state in ('verified', 'delivered_not_public') and verified_at is not null`,
};

/** Counts per hour or day over the window, with every step present. Steps before the first record are gaps, not zero. */
export async function series(c: pg.PoolClient, now: Date, p: Period, key: SeriesKey, opts: { cumulative?: boolean; gapsBeforeFirst?: boolean } = {}): Promise<Series> {
  const { step } = PERIODS[p];
  const start = startOf(p, now);
  const rows = await all<{ at: Date; v: string; first: Date | null }>(
    c,
    `with src as (${SOURCE[key]}), first as (select min(at) as at from src),
          steps as (select generate_series(date_trunc('${step}', $1::timestamptz, 'UTC'), $2::timestamptz, interval '1 ${step}') as at)
     select steps.at, coalesce(sum(src.v), 0) as v, (select at from first) as first
       from steps left join src on src.at >= steps.at and src.at < steps.at + interval '1 ${step}' and src.at > $1 and src.at <= $2
      group by steps.at order by steps.at`,
    [start, now],
  );
  const ms = step === "hour" ? 3_600_000 : 86_400_000;
  // Time a visits source was confirmed not to be measuring is a gap in the line, never a zero.
  const outages = key === "visits" ? await all<{ a: Date; b: Date }>(c, `select from_at as a, to_at as b from ov.visit_coverage where status = 'outage' and from_at < $2 and to_at > $1`, [start, now]) : [];
  let run = 0;
  const points = rows.map((r) => {
    const t = new Date(r.at).getTime();
    const before = !r.first || t + ms <= new Date(r.first).getTime() || (Number(r.v) === 0 && outages.some((o) => t < new Date(o.b).getTime() && t + ms > new Date(o.a).getTime()));
    run += Number(r.v);
    return { at: new Date(r.at).toISOString(), value: opts.gapsBeforeFirst !== false && before ? null : opts.cumulative ? run : Number(r.v) };
  });
  return { key, points, total: run, step };
}

export interface OpportunityRow {
  id: string;
  title: string;
  quote: string | null;
  sourceUrl: string | null;
  place: string | null;
  products: string[];
  channel: string | null;
  state: string;
  freshness: string | null;
  kind: string | null;
  saidAt: string | null;
  foundAt: string;
  score: number | null;
  reason: string | null;
  deadline: string | null;
  workKind: string;
  workId: string | null;
  preview: boolean;
}

export type OpportunityFilter = "open" | "demand" | "older" | "pages" | "declined" | "all";
const WHERE: Record<OpportunityFilter, string> = {
  open: `o.state in ('detected', 'scored', 'selected')`,
  demand: `o.state in ('detected', 'scored', 'selected') and f.freshness = 'current'`,
  older: `o.state in ('detected', 'scored', 'selected') and f.freshness is not null and f.freshness <> 'current'`,
  pages: `o.state in ('detected', 'scored', 'selected') and o.work_kind = 'modify_published'`,
  declined: `o.state in ('declined', 'expired', 'retired')`,
  all: `true`,
};

const OPPORTUNITY = `
  from ov.opportunities o
  left join lateral (select x.id, x.quote, x.url, x.kind, x.summary, x.observed_at, x.meta->>'title' as title, x.meta->>'freshness' as freshness, x.meta->'dates'->>'said' as said, x.meta->'discussion'->>'board' as board
                       from ov.findings x where x.id = any(o.finding_ids) and not (x.meta ? 'withdrawn') order by x.evidence_strength desc, x.observed_at desc limit 1) f on true
  left join lateral (select w.id, w.preview from ov.work_orders w where w.opportunity_id = o.id order by w.created_at desc limit 1) w on true`;
const COLUMNS = `o.id, o.angle, o.products, o.channel, o.state, o.score_value, o.deadline, o.created_at, o.work_kind, o.decision->>'reason' as reason, f.quote, f.url, f.kind, f.summary, f.title, f.freshness, f.said, f.board, w.id as work_id, coalesce(w.preview, false) as preview`;

const host = (u: string | null): string | null => {
  try {
    return u ? new URL(u).hostname.replace(/^www\./, "") : null;
  } catch {
    return null;
  }
};
const iso = (d: unknown): string | null => {
  const x = d ? new Date(d as string) : null;
  return x && !Number.isNaN(x.getTime()) ? x.toISOString() : null;
};
const row = (r: any): OpportunityRow => ({
  id: r.id, title: String(r.summary ?? r.title ?? r.angle), quote: r.quote ?? null, sourceUrl: r.url ?? null, place: r.board ?? host(r.url), products: r.products ?? [], channel: r.channel, state: r.state, freshness: r.freshness, kind: r.kind,
  saidAt: iso(r.said), foundAt: iso(r.created_at)!, score: r.score_value === null ? null : Number(r.score_value), reason: r.reason ?? null, deadline: iso(r.deadline), workKind: r.work_kind, workId: r.work_id ?? null, preview: r.preview,
});

/** A page of opportunities and the true number behind it. Buyer requests come first, then the strongest. */
export async function opportunityList(c: pg.PoolClient, filter: OpportunityFilter, limit: number, offset = 0): Promise<{ total: number; rows: OpportunityRow[] }> {
  const rows = await all(c, `select ${COLUMNS} ${OPPORTUNITY} where ${WHERE[filter]} order by (f.freshness = 'current') desc nulls last, (o.work_kind = 'modify_published'), o.score_value desc nulls last, o.created_at desc limit $1 offset $2`, [limit, offset]);
  const total = (await one<{ n: number }>(c, `select count(*)::int as n ${OPPORTUNITY} where ${WHERE[filter]}`))!.n;
  return { total, rows: rows.map(row) };
}

export async function opportunityCounts(c: pg.PoolClient): Promise<Record<OpportunityFilter, number>> {
  const r = await one<Record<OpportunityFilter, number>>(c, `select ${(Object.keys(WHERE) as OpportunityFilter[]).map((k) => `count(*) filter (where ${WHERE[k]})::int as "${k}"`).join(", ")} ${OPPORTUNITY}`);
  return r!;
}

export async function opportunityDetail(c: pg.PoolClient, id: string) {
  const r = await one<any>(c, `select ${COLUMNS}, o.score, o.finding_ids, o.meta, o.decision->>'priorityClass' as priority ${OPPORTUNITY} where o.id = $1`, [id]);
  if (!r) return null;
  const evidence = await all<any>(c, `select id, kind, summary, quote, url, observed_at, evidence_strength, meta from ov.findings where id = any($1::uuid[]) order by evidence_strength desc limit 20`, [r.finding_ids ?? []]);
  return {
    ...row(r), angle: r.angle as string, meta: (r.meta ?? {}) as Record<string, unknown>, priority: (r.priority as string | null) ?? null,
    parts: r.score && typeof r.score === "object" ? (r.score as Record<string, unknown>) : null,
    evidence: evidence.map((e) => ({
      id: e.id as string, summary: e.summary as string | null, quote: e.quote as string | null, url: e.url as string | null, readAt: iso(e.observed_at), withdrawn: !!e.meta?.withdrawn, freshness: (e.meta?.freshness as string | undefined) ?? null,
      saidAt: iso(e.meta?.dates?.said), lastPostAt: iso(e.meta?.dates?.lastPost), lastPostBy: (e.meta?.dates?.lastPostBy as string | undefined) ?? null, speakerLastActiveAt: iso(e.meta?.dates?.speakerLastActive), searchEngineAt: iso(e.meta?.dates?.searchEngine), speaker: e.meta?.speaker?.name ? { name: String(e.meta.speaker.name), role: String(e.meta.speaker.role ?? "") } : null,
      service: (e.meta?.service as string | undefined) ?? null, posts: (e.meta?.discussion?.posts as number | undefined) ?? null, title: (e.meta?.title as string | undefined) ?? (e.meta?.discussion?.title as string | undefined) ?? null,
    })),
  };
}
