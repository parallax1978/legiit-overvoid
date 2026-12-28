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
  /**
   * What providers charged for this period's ordinary work, in USD cents, added up from each call's own reported
   * charge (null when no call of the period reported one), and the app's estimate, kept apart from it.
   */
  charged: number | null;
  estimate: number | null;
  /** What the private tests of the models were charged in this period, in USD cents: never part of `charged`. */
  testsCharged: number | null;
  /** Calls of ordinary work in this period that were answered and reported no charge. */
  unreportedCalls: number;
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
  // What was charged is read from the calls of the period themselves. The cost record is written once a day and by
  // whole days, so on its own it shows a day's spending up to a day late and never the hours since it was written.
  const called = await chargedByCalls(c, start, now);
  const sum = (basis: string) => {
    const xs = costs.filter((x) => !x.ad && x.basis === basis && x.currency === "USD" && x.amount !== null);
    return xs.length ? xs.reduce((a, x) => a + Number(x.amount), 0) : null;
  };
  return {
    visits: v ? { value: v.n, qualified: v.q, why: null } : { value: null, qualified: null, why: "Tracking off" },
    siteTraffic: split ? { value: split.n, qualified: split.q, why: null, source, ...during } : off,
    overvoidVisits: split ? { value: split.ours, qualified: split.ours_q, why: null, source, ...during } : off,
    opportunities: o!.n, buyers: o!.buyers, pages: o!.pages, findings: r!.findings, reads: r!.reads, verified: d!.n, drafts: w!.n,
    charged: called.work, estimate: sum("estimate") ?? (await usageEstimate(c, start)), testsCharged: called.tests, unreportedCalls: called.workUnreported,
    adSpend: costs.filter((x) => x.ad && x.amount !== null).map((x) => ({ currency: x.currency, minor: Number(x.amount) })),
  };
}

/** What live model calls cost at the recorded prices, before the daily cost record exists. Null when no price is known. */
/**
 * What providers reported charging for the model, search and chat calls made after `start`, up to `end`, in USD cents:
 * ordinary work, and the private tests of the models apart from it. Null where no call of that kind reported a charge
 * (a call that was answered and reported none is never read as free: `workUnreported` counts those of ordinary work).
 */
export async function chargedByCalls(c: pg.PoolClient, start: Date, end: Date): Promise<{ work: number | null; tests: number | null; workUnreported: number }> {
  const rows = await all<{ tests: boolean; usd: string | null; n: number; silent: number }>(
    c,
    // "silent": a call that was answered (it used tokens, or the provider took it) and reported no charge.
    `select tests, sum(usd) as usd, coalesce(sum(n), 0)::int as n, coalesce(sum(silent), 0)::int as silent from (
       select purpose = 'gate' as tests, sum(cost_usd) as usd, count(cost_usd) as n, count(*) filter (where cost_usd is null and (input_tokens is not null or output_tokens is not null)) as silent
         from ov.role_runs where purpose in ('live', 'gate') and created_at > $1 and created_at <= $2 group by 1
       union all
       select purpose <> 'live', sum(cost_usd), count(cost_usd), count(*) filter (where cost_usd is null and ok)
         from ov.provider_charges where at > $1 and at <= $2 group by 1
     ) x group by 1`,
    [start, end],
  );
  const of = (tests: boolean) => {
    const r = rows.find((x) => x.tests === tests);
    return r && r.n > 0 ? Number(r.usd) * 100 : null;
  };
  return { work: of(false), tests: of(true), workUnreported: rows.find((x) => !x.tests)?.silent ?? 0 };
}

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

/** One open item belongs to exactly one of these groups; together they are everything that is open. */
export type OpportunityGroup = "demand" | "older" | "other" | "unclear" | "campaign" | "own" | "pages";
/** What an item waits for, as selection recorded it: the pieces an account would have to be allowed, and whether a verified page is missing. */
export interface OpportunityNeeds {
  operations: Array<{ channel: string; operation: string; kind: string }>;
  destination: boolean;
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
  /** A person pressed "Go after it". */
  asked: boolean;
  /** Who is writing, as the reader described them from the text ("owner of a Shopify store"); null when it does not show or was not recorded. */
  who: string | null;
  /** What they want, in the reader's words; null when they ask for nothing or it was not recorded. */
  wants: string | null;
  /** What the writer is doing (SIGNALS in src/roles/specs.ts); null for a reading made before kinds were recorded. */
  signal: string | null;
  /** The buyer intent the engine keeps for this evidence (src/families/qualify.ts): buyer, not_buyer or unknown. */
  buyerIntent: string | null;
  /** The engine's reason this evidence is not buyer demand, when it recorded one. */
  notDemand: string | null;
  /** Whether the strongest standing evidence is a prospective customer speaking. null: no evidence stands (none was cited, or what was cited is withdrawn). */
  demand: "yes" | "no" | "unknown" | null;
  /** The one group this item is counted in while it is open. */
  group: OpportunityGroup;
  /** The campaign this is a piece of, when it is one. */
  campaignKey: string | null;
  needs: OpportunityNeeds | null;
}

// Imported here, beside the only code that uses them: the opportunity readers below.
import { DEMAND_SIGNALS } from "../../families/qualify";
import { SIGNALS } from "../../roles/specs";

/** The kinds of statement that are never a prospective customer speaking: every signal the engine does not treat as demand. */
const NOT_A_CUSTOMER = SIGNALS.filter((s) => !DEMAND_SIGNALS.includes(s)).map((s) => `'${s}'`).join(", ");
/**
 * SQL: is this finding a prospective customer speaking? It reads what the engine stored when it qualified the finding:
 * "no" when it recorded why not, kept the intent not_buyer, or the kind of statement is one that is never demand;
 * "yes" when it kept the intent buyer; "unknown" otherwise (the text does not show it, or nothing was recorded).
 */
const demandSql = (signal: string, intent: string, notDemand: string): string =>
  `case when ${notDemand} is not null or ${intent} = 'not_buyer' or ${signal} in (${NOT_A_CUSTOMER}) then 'no' when ${intent} = 'buyer' then 'yes' else 'unknown' end`;

const OPEN = `o.state in ('detected', 'scored', 'selected')`;
export type OpportunityFilter = "open" | OpportunityGroup | "declined" | "all";
const GROUPS: OpportunityGroup[] = ["demand", "older", "other", "unclear", "campaign", "own", "pages"];
const WHERE: Record<OpportunityFilter, string> = {
  open: OPEN,
  ...(Object.fromEntries(GROUPS.map((g) => [g, `${OPEN} and g.grp = '${g}'`])) as Record<OpportunityGroup, string>),
  declined: `o.state in ('declined', 'expired', 'retired')`,
  all: `true`,
};

/**
 * An opportunity with its strongest evidence that still stands (f), the latest work made for it (w), whether that
 * evidence is a prospective customer speaking (d) and the one group it is counted in (g). A change to published content
 * and a campaign's piece are Overvoid's own proposals, so they are grouped as that whatever their evidence says. An item
 * that cites no finding comes from Legiit's own records; one whose findings no longer stand is unclear, not buyer demand.
 * A discussion with no recorded freshness counts as current, as the engine reads it (currentSql in families/evidence.ts).
 */
const OPPORTUNITY = `
  from ov.opportunities o
  left join lateral (select x.id, x.quote, x.url, x.kind, x.summary, x.observed_at, x.meta->>'title' as title, x.meta->>'freshness' as freshness, x.meta->'dates'->>'said' as said, x.meta->'discussion'->>'board' as board,
                            x.meta->>'signal' as signal, x.meta->>'who' as who, x.meta->>'wants' as wants, x.meta->>'buyerIntent' as intent, x.meta->>'notDemand' as not_demand
                       from ov.findings x where x.id = any(o.finding_ids) and not (x.meta ? 'withdrawn') order by x.evidence_strength desc, x.observed_at desc limit 1) f on true
  left join lateral (select w.id, w.preview from ov.work_orders w where w.opportunity_id = o.id order by w.created_at desc limit 1) w on true
  cross join lateral (select case when f.id is null then null else ${demandSql("f.signal", "f.intent", "f.not_demand")} end as demand) d
  cross join lateral (select case
      when o.work_kind = 'modify_published' then 'pages'
      when o.meta ? 'campaignId' then 'campaign'
      when cardinality(o.finding_ids) = 0 then 'own'
      when d.demand = 'yes' and coalesce(f.freshness, 'current') = 'current' then 'demand'
      when d.demand = 'yes' then 'older'
      when d.demand = 'no' then 'other'
      else 'unclear' end as grp) g`;
const COLUMNS = `o.id, o.angle, o.products, o.channel, o.state, o.score_value, o.deadline, o.created_at, o.work_kind, o.decision->>'reason' as reason, o.decision->'needs' as needs, o.meta->>'campaignKey' as campaign_key, o.meta ? 'asked' as asked,
  f.quote, f.url, f.kind, f.summary, f.title, f.freshness, f.said, f.board, f.signal, f.who, f.wants, f.intent, f.not_demand, d.demand, g.grp, w.id as work_id, coalesce(w.preview, false) as preview`;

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
const words = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
/** What selection recorded the item waits for, when it names something. */
const needsOf = (v: unknown): OpportunityNeeds | null => {
  if (!v || typeof v !== "object") return null;
  const n = v as { operations?: unknown; destination?: unknown };
  const operations = (Array.isArray(n.operations) ? n.operations : []).flatMap((x) => (x && typeof x === "object" && words((x as any).channel) ? [{ channel: String((x as any).channel), operation: String((x as any).operation ?? ""), kind: String((x as any).kind ?? "original") }] : []));
  return operations.length || n.destination === true ? { operations, destination: n.destination === true } : null;
};
const row = (r: any): OpportunityRow => ({
  id: r.id, title: String(r.summary ?? r.title ?? r.angle), quote: r.quote ?? null, sourceUrl: r.url ?? null, place: r.board ?? host(r.url), products: r.products ?? [], channel: r.channel, state: r.state, freshness: r.freshness, kind: r.kind,
  saidAt: iso(r.said), foundAt: iso(r.created_at)!, score: r.score_value === null ? null : Number(r.score_value), reason: r.reason ?? null, deadline: iso(r.deadline), workKind: r.work_kind, workId: r.work_id ?? null, asked: r.asked === true, preview: r.preview,
  who: words(r.who), wants: words(r.wants), signal: words(r.signal), buyerIntent: words(r.intent), notDemand: words(r.not_demand), demand: (r.demand as OpportunityRow["demand"]) ?? null, group: r.grp as OpportunityGroup, campaignKey: words(r.campaign_key), needs: needsOf(r.needs),
});

/**
 * A page of opportunities and the true number behind it. Buyer demand comes first, then lasting topics, then Overvoid's
 * own plans, then what is unclear or not buyer demand, then changes to published pages; the strongest first in each.
 */
export async function opportunityList(c: pg.PoolClient, filter: OpportunityFilter, limit: number, offset = 0): Promise<{ total: number; rows: OpportunityRow[] }> {
  const rows = await all(
    c,
    `select ${COLUMNS} ${OPPORTUNITY} where ${WHERE[filter]}
      order by case g.grp when 'demand' then 0 when 'older' then 1 when 'campaign' then 2 when 'own' then 3 when 'unclear' then 4 when 'other' then 5 else 6 end, o.score_value desc nulls last, o.created_at desc, o.id limit $1 offset $2`,
    [limit, offset],
  );
  const total = (await one<{ n: number }>(c, `select count(*)::int as n ${OPPORTUNITY} where ${WHERE[filter]}`))!.n;
  return { total, rows: rows.map(row) };
}

/** How many items each filter holds. The seven groups add up to "open": every open item is in exactly one. */
export async function opportunityCounts(c: pg.PoolClient): Promise<Record<OpportunityFilter, number>> {
  const r = await one<Record<OpportunityFilter, number>>(c, `select ${(Object.keys(WHERE) as OpportunityFilter[]).map((k) => `count(*) filter (where ${WHERE[k]})::int as "${k}"`).join(", ")} ${OPPORTUNITY}`);
  return r!;
}

export async function opportunityDetail(c: pg.PoolClient, id: string) {
  const r = await one<any>(c, `select ${COLUMNS}, o.score, o.finding_ids, o.meta, o.decision->>'priorityClass' as priority, o.decision->>'campaign' as campaign_state ${OPPORTUNITY} where o.id = $1`, [id]);
  if (!r) return null;
  const evidence = await all<any>(
    c,
    `select id, kind, summary, quote, url, observed_at, evidence_strength, meta, ${demandSql("meta->>'signal'", "meta->>'buyerIntent'", "meta->>'notDemand'")} as demand
       from ov.findings where id = any($1::uuid[]) order by evidence_strength desc limit 20`,
    [r.finding_ids ?? []],
  );
  return {
    ...row(r), angle: r.angle as string, meta: (r.meta ?? {}) as Record<string, unknown>, priority: (r.priority as string | null) ?? null,
    /** For a campaign's piece: the state its campaign was in when selection last looked. */
    campaignState: words(r.campaign_state),
    parts: r.score && typeof r.score === "object" ? (r.score as Record<string, unknown>) : null,
    evidence: evidence.map((e) => ({
      id: e.id as string, summary: e.summary as string | null, quote: e.quote as string | null, url: e.url as string | null, readAt: iso(e.observed_at), withdrawn: !!e.meta?.withdrawn, freshness: (e.meta?.freshness as string | undefined) ?? null,
      saidAt: iso(e.meta?.dates?.said), lastPostAt: iso(e.meta?.dates?.lastPost), lastPostBy: (e.meta?.dates?.lastPostBy as string | undefined) ?? null, speakerLastActiveAt: iso(e.meta?.dates?.speakerLastActive), searchEngineAt: iso(e.meta?.dates?.searchEngine), speaker: e.meta?.speaker?.name ? { name: String(e.meta.speaker.name), role: String(e.meta.speaker.role ?? "") } : null,
      service: (e.meta?.service as string | undefined) ?? null, posts: (e.meta?.discussion?.posts as number | undefined) ?? null, title: (e.meta?.title as string | undefined) ?? (e.meta?.discussion?.title as string | undefined) ?? null,
      who: words(e.meta?.who), wants: words(e.meta?.wants), signal: words(e.meta?.signal), buyerIntent: words(e.meta?.buyerIntent), notDemand: words(e.meta?.notDemand), demand: e.demand as "yes" | "no" | "unknown",
    })),
  };
}
