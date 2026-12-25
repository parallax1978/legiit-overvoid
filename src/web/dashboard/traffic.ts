/**
 * Traffic for the Results screen: every counted visit to Legiit, and apart from it the visits that came through a link
 * Overvoid placed. Uses the same counted, unfiltered visits as every other figure. Read only.
 *
 * `trafficSplit` keeps four things apart (owner instruction, 2026-12-25): the traffic Legiit has anyway, the visits
 * that came through Overvoid's own links, the conversions and revenue that are available for each, and what is
 * unknown or unavailable with the reason. Existing business activity is never attributed to Overvoid: a visit is
 * Overvoid's only when its landing address carried ov_c for a piece Overvoid delivered.
 */
import type pg from "pg";
import { all, one } from "../../db/pool";
import { matomoCannotAttribute, matomoState, matomoStoresNothing, TRACKED_LINK } from "../../measurement/matomo-gaps";
import { dayStartIn, groupCoverage } from "../../measurement/visit-sources";
import { FIRST_READ_DAYS, OP_VISITS } from "../../providers/matomo/adapter";
import { PERIODS, startOf, trackingOn, type Period } from "./overview";
import { IN_PERIOD, IN_WINDOW, shiftDay, VISIT_DAY, VISIT_ROWS, visitSourceName, visitWindow, windowDays } from "./visit-window";
import { familyName } from "./watching";

const COUNTED = `v.counted and v.filter_reason is null`;

export async function traffic(c: pg.PoolClient, now: Date, p: Period) {
  const start = startOf(p, now);
  const before = new Date(start.getTime() - (now.getTime() - start.getTime()));
  const sum = async (a: Date, b: Date) =>
    (await one<{ visits: number; qualified: number; ours: number; ours_qualified: number; fresh: number; returning: number }>(
      c,
      `select count(*)::int as visits, count(*) filter (where v.qualified)::int as qualified, count(*) filter (where v.action_id is not null)::int as ours, count(*) filter (where v.action_id is not null and v.qualified)::int as ours_qualified,
              count(*) filter (where v.visitor_status = 'new')::int as fresh, count(*) filter (where v.visitor_status = 'returning')::int as returning
         from ov.visits v where ${COUNTED} and v.occurred_at > $1 and v.occurred_at <= $2`,
      [a, b],
    ))!;
  const first = (await one<{ at: Date | null }>(c, `select min(occurred_at) as at from ov.visits v where ${COUNTED}`))?.at ?? null;
  const outage = await one(c, `select 1 from ov.visit_coverage where status = 'outage' and from_at < $2 and to_at > $1 limit 1`, [before, now]);
  const ours = `from ov.visits v join ov.actions a on a.id = v.action_id left join ov.work_orders w on w.id = a.work_order_id left join ov.opportunities o on o.id = w.opportunity_id where ${COUNTED} and v.occurred_at > $1 and v.occurred_at <= $2`;
  const channels = await all<{ k: string; n: number; q: number }>(c, `select a.channel as k, count(*)::int as n, count(*) filter (where v.qualified)::int as q ${ours} group by 1 order by 2 desc, 1`, [start, now]);
  // Work for two products counts for each of them, so these can add up to more than the visits.
  const products = await all<{ k: string; n: number; q: number }>(c, `select p as k, count(*)::int as n, count(*) filter (where v.qualified)::int as q from (select v.qualified, unnest(coalesce(nullif(w.products, '{}'), o.products, '{}')) as p ${ours}) v group by 1 order by 2 desc, 1`, [start, now]);
  const work = await all<{ id: string; angle: string; channel: string; n: number; q: number }>(c, `select w.id, w.angle, w.channel, count(*)::int as n, count(*) filter (where v.qualified)::int as q ${ours} and w.id is not null group by 1, 2, 3 order by 4 desc, 1 limit 8`, [start, now]);
  return {
    start, now: await sum(start, now),
    // A comparison is only fair when the whole earlier period was measured too.
    previous: first && new Date(first) <= before && !outage ? await sum(before, start) : null,
    firstVisitAt: first ? new Date(first).toISOString() : null, channels, products, work,
  };
}

type Destination = "legiit_com" | "legiit_leads" | "other";
const DESTINATIONS: Record<Destination, string> = { legiit_com: "Legiit.com", legiit_leads: "Legiit Leads", other: "other destinations" };

/** What one goal, or the order report, recorded over the period. Revenue is in the currency's own units. */
export interface GoalLine {
  goal: string;
  name: string;
  ecommerce: boolean;
  conversions: number;
  revenue: number | null;
  currency: string | null;
}
export interface Tally {
  visits: number;
  qualified: number;
}
/** Orders and revenue, and the other goals that count; null where they are not known. */
export interface Converted {
  orders: number | null;
  revenue: number | null;
  goals: GoalLine[];
}

/** One destination's counted visits: who they were, how many could be judged, and how many were left out. */
export interface DestinationVisits {
  group: Destination;
  /** Counted visits, bots and staff left out. */
  visits: number;
  fresh: number;
  returning: number;
  /** Visits whose length or page views were reported, so they could be judged; `qualified` is out of these. */
  measurable: number;
  qualified: number;
  /** Bots, staff, previews and tests, which are in no other figure. */
  filtered: number;
  /** Why this destination, or part of the period for it, is not known; null when it was measured throughout. */
  why: string | null;
}

export interface TrafficSplit {
  /**
   * `after` is the instant the period starts after: a record with its own time belongs to the period when it is later
   * than this and not later than now. Where the period is whole days, that is the start of its first day in `zone`.
   */
  period: { key: Period; label: string; byDay: boolean; zone: string | null; days: string[]; note: string | null; from: string; to: string; after: string };
  /** (a) All measured traffic to Legiit's sites, whoever brought it: existing traffic, not Overvoid's doing. */
  site: {
    visits: number | null;
    fresh: number | null;
    returning: number | null;
    /** Qualified visits, known only for the `qualifiedOf` visits whose length or page views were reported. */
    qualified: number | null;
    qualifiedOf: number | null;
    qualifiedWhy: string | null;
    source: string | null;
    why: string | null;
    /**
     * Counted visits in the same length of time just before the period (`days` of them where the period is whole
     * days); null when that earlier time was not measured throughout, because a comparison is only fair when it was.
     */
    previous: { visits: number; days: number | null } | null;
    /** Each source's own total and how many of its visits are the counted ones: one real visit counts once. */
    sources: Array<{ source: string; name: string; visits: number; counted: number }>;
    destinations: DestinationVisits[];
  };
  /** (b) Only the visits whose landing address carried Overvoid's marker for a piece it delivered. */
  overvoid: {
    visits: number | null;
    qualified: number | null;
    fresh: number | null;
    returning: number | null;
    source: string | null;
    why: string | null;
    /** In words, why the figure is zero, when it is. */
    note: string | null;
    /** Delivered pieces, and those of them that carry a tracked link. */
    delivered: number;
    links: number;
    /** Visits that carried the marker but are credited to no delivered piece (after its attribution window, or an unknown piece). */
    markedNotCredited: number;
    families: Array<Tally & { family: string; name: string }>;
    channels: Array<Tally & { channel: string }>;
    products: Array<Tally & { product: string }>;
    pieces: Array<Tally & { id: string; angle: string; channel: string; family: string }>;
    piecesTotal: number;
  };
  /** (c) Conversions and revenue that are available, split the same way; goals that never count are listed apart. */
  conversions: {
    source: string | null;
    why: string | null;
    /** How many of the period's days the goal and order figures were read for. */
    daysRead: number;
    daysInPeriod: number;
    site: Converted & { why: string | null };
    overvoid: Converted & {
      why: string | null;
      /** Orders in every visit that carried the marker, credited to a delivered piece or not. */
      marked: { orders: number | null; revenue: number | null };
      families: Array<{ family: string; name: string; orders: number; revenue: number | null; others: number }>;
      pieces: Array<{ id: string; angle: string | null; channel: string | null; orders: number; revenue: number | null; others: number }>;
    };
    currency: string | null;
    notCounted: Array<{ goal: string; name: string; reason: string; site: number | null; overvoid: number | null }>;
    /** Outcomes Legiit's own event feed reported that count, and how many it reported that never do. */
    events: Array<{ type: string; name: string; site: number; overvoid: number }>;
    excludedEvents: number;
  };
  /** (d) What is unknown or unavailable, and why. */
  unknown: Array<{ what: string; why: string }>;
  /**
   * One point per day when the period is whole days: visits (null for a day nothing measured) and the pieces Overvoid
   * delivered that day, in the same time zone, so what went out can be read beside what came in.
   */
  days: Array<{ day: string; site: number | null; overvoid: number | null; delivered: number }> | null;
}

const OFF = "No analytics source is connected, so visits to Legiit are not measured. Unknown is not zero.";
const EVENT_NAMES: Record<string, string> = { registration: "Buyer registrations", trial_start: "Trials started", demo_booked: "Demos booked", purchase: "Purchases", subscription: "Subscriptions" };
const USABLE = `('implemented_unverified', 'tested_in_sandbox', 'verified_live')`;
const plural = (n: number, single: string, many = `${single}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? single : many}`;
const money = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

export async function trafficSplit(c: pg.PoolClient, now: Date, p: Period): Promise<TrafficSplit> {
  const on = await trackingOn(c);
  const w = await visitWindow(c, now, p, PERIODS[p]);
  // The first instant of the period (whole days begin when the day does in the site's time zone).
  const since = w.byDay ? new Date(w.params[0].getTime() + 1) : w.from;
  const period = { key: p, label: w.label, byDay: w.byDay, zone: w.zone, days: w.days, note: w.note, from: w.from.toISOString(), to: w.to.toISOString(), after: w.params[0].toISOString() };
  const unknown: TrafficSplit["unknown"] = [];
  const matomo = await matomoState(c);
  const blind = matomoCannotAttribute(matomo);

  // (a) and (b): the counted visits, each real visit once.
  const t = (await one<{ visits: number; measurable: number; qualified: number; fresh: number; returning: number; ours: number; ours_qualified: number; ours_fresh: number; ours_returning: number; marked: number }>(
    c,
    `select count(*)::int as visits, count(*) filter (where v.measurable)::int as measurable, count(*) filter (where v.qualified)::int as qualified,
            count(*) filter (where v.visitor_status = 'new')::int as fresh, count(*) filter (where v.visitor_status = 'returning')::int as returning,
            count(*) filter (where v.action_id is not null)::int as ours, count(*) filter (where v.action_id is not null and v.qualified)::int as ours_qualified,
            count(*) filter (where v.action_id is not null and v.visitor_status = 'new')::int as ours_fresh, count(*) filter (where v.action_id is not null and v.visitor_status = 'returning')::int as ours_returning,
            count(*) filter (where v.action_id is null and v.campaign_id is not null)::int as marked
       from ${VISIT_ROWS} where v.counted and ${IN_WINDOW}`,
    w.params,
  ))!;
  const bySource = await all<{ source: string; visits: number; counted: number }>(c, `select e.source, count(*)::int as visits, count(*) filter (where v.counted)::int as counted from ${VISIT_ROWS} where ${IN_WINDOW} group by 1 order by 3 desc, 2 desc, 1`, w.params);
  const sources = bySource.map((s) => ({ source: s.source, name: visitSourceName(s.source), visits: s.visits, counted: s.counted }));
  const countedNames = sources.filter((s) => s.counted > 0).map((s) => s.name);
  const source = countedNames.length ? countedNames.join(", ") : null;
  const coverage = on ? await groupCoverage(c, since, now) : null;
  const perGroup = new Map(
    (
      await all<{ g: Destination; n: number; fresh: number; returning: number; measurable: number; qualified: number; filtered: number; matomo: number }>(
        c,
        `select v.destination_group as g, count(*) filter (where v.filter_reason is null)::int as n,
                count(*) filter (where v.filter_reason is null and v.visitor_status = 'new')::int as fresh, count(*) filter (where v.filter_reason is null and v.visitor_status = 'returning')::int as returning,
                count(*) filter (where v.filter_reason is null and v.measurable)::int as measurable, count(*) filter (where v.filter_reason is null and v.qualified)::int as qualified,
                count(*) filter (where v.filter_reason is not null)::int as filtered, count(*) filter (where v.filter_reason is null and e.source = $5)::int as matomo
           from ${VISIT_ROWS} where v.counted and ${IN_PERIOD} group by 1`,
        [...w.params, OP_VISITS],
      )
    ).map((r) => [r.g, r]),
  );
  // Until Matomo has recorded a visit through one of Overvoid's links it is not yet the evidenced source for whole
  // days, so the record of what was measured does not name it. Its totals are counted all the same: a destination
  // whose counted visits are all Matomo's totals was reported, and is not said to be unmeasured.
  const totalsOnly = matomo.connected && !!matomo.facts && !matomo.facts.markerSeen;
  const destinations = (Object.keys(DESTINATIONS) as Destination[]).map((group): DestinationVisits => {
    const r = perGroup.get(group);
    const why = !coverage ? OFF : totalsOnly && r && r.n > 0 && r.matomo === r.n ? null : coverage[group];
    return { group, visits: r?.n ?? 0, fresh: r?.fresh ?? 0, returning: r?.returning ?? 0, measurable: r?.measurable ?? 0, qualified: r?.qualified ?? 0, filtered: r?.filtered ?? 0, why };
  });
  const measuredSomewhere = !!coverage && destinations.some((d) => d.why === null);

  const site: TrafficSplit["site"] = { visits: null, fresh: null, returning: null, qualified: null, qualifiedOf: null, qualifiedWhy: null, source, why: null, previous: null, sources, destinations };
  if (!on) {
    site.why = OFF;
    unknown.push({ what: "Visits to Legiit", why: OFF });
  } else if (t.visits === 0 && !measuredSomewhere) {
    // Say what is actually in the way. Matomo connected and holding its figures back is not "nothing was measured".
    const held = matomoStoresNothing(matomo);
    site.why = held
      ? `Matomo is connected, but nothing from it can be counted yet. ${held} No other source measured this period.`
      : matomo.connected && !matomo.facts && !sources.length
        ? "Matomo is connected but has not been read yet, so nothing has been counted. Visits appear after its first read."
        : `Tracking is connected, but no visit has been recorded for this period and nothing shows it was measured: ${coverage!.legiit_com ?? destinations.find((d) => d.why)?.why ?? "no source has reported yet"}.`;
    unknown.push({ what: "Visits to Legiit", why: site.why });
  } else {
    site.visits = t.visits;
    site.fresh = t.fresh;
    site.returning = t.returning;
    // The same length of time just before: the days before the first one, or the hours before the period began.
    const n = w.days.length;
    const length = now.getTime() - w.from.getTime();
    const prior: [Date, Date, Date, Date] = w.byDay
      ? [new Date(dayStartIn(shiftDay(w.days[0]!, -n), w.zone!) - 1), w.params[0], new Date(w.params[2].getTime() - n * 86_400_000), new Date(w.params[2].getTime() - 86_400_000)]
      : [new Date(w.from.getTime() - length), w.from, new Date(w.from.getTime() - length), w.from];
    const firstEver = (await one<{ at: Date | null }>(c, `select min(v.occurred_at) as at from ov.visits v where ${COUNTED}`))?.at ?? null;
    const outage = await one(c, `select 1 from ov.visit_coverage where status = 'outage' and from_at < $2 and to_at > $1 limit 1`, [prior[0], now]);
    if (firstEver && new Date(firstEver) <= prior[2] && !outage) {
      site.previous = { visits: (await one<{ n: number }>(c, `select count(*)::int as n from ${VISIT_ROWS} where v.counted and ${IN_WINDOW}`, prior))!.n, days: w.byDay ? n : null };
    }
    for (const d of destinations) if (d.why) unknown.push({ what: d.visits ? `Part of the visits to ${DESTINATIONS[d.group]}` : `Visits to ${DESTINATIONS[d.group]}`, why: `${d.why[0]!.toUpperCase()}${d.why.slice(1)}.` });
    if (t.visits > 0 && t.measurable === 0) {
      site.qualifiedWhy = `${source ?? "The counted source"} reported these visits as totals, without how long each one lasted or how many pages it viewed, so it is not known how many were qualified.`;
      unknown.push({ what: "How many of the site's visits were qualified", why: site.qualifiedWhy });
    } else {
      site.qualified = t.qualified;
      site.qualifiedOf = t.measurable;
      if (t.measurable < t.visits) {
        site.qualifiedWhy = `Known for ${plural(t.measurable, "visit")} of ${t.visits.toLocaleString("en-US")}. The rest were reported as totals, without how long each one lasted.`;
        unknown.push({ what: "Whether the site's other visits were qualified", why: site.qualifiedWhy });
      }
    }
    if (t.visits > 0 && t.fresh + t.returning === 0) {
      unknown.push({ what: "Whether visitors were new or returning", why: "No counted visit carried evidence Overvoid may use for it. A source that reports totals is used for this only where the consent basis it collects under is recorded for its account, and none is recorded." });
    }
  }

  const ours = `from ${VISIT_ROWS} join ov.actions a on a.id = v.action_id left join ov.work_orders w on w.id = a.work_order_id left join ov.opportunities o on o.id = w.opportunity_id where v.counted and ${IN_WINDOW}`;
  const families = (await all<{ k: string | null; n: number; q: number }>(c, `select w.family as k, count(*)::int as n, count(*) filter (where v.qualified)::int as q ${ours} group by 1 order by 2 desc, 1`, w.params)).map((r) => ({ family: r.k ?? "", name: r.k ? familyName(r.k) : "Not recorded", visits: r.n, qualified: r.q }));
  const channels = (await all<{ k: string; n: number; q: number }>(c, `select a.channel as k, count(*)::int as n, count(*) filter (where v.qualified)::int as q ${ours} group by 1 order by 2 desc, 1`, w.params)).map((r) => ({ channel: r.k, visits: r.n, qualified: r.q }));
  // Work for two products counts for each of them, so these can add up to more than the visits.
  const products = (await all<{ k: string; n: number; q: number }>(c, `select p as k, count(*)::int as n, count(*) filter (where x.qualified)::int as q from (select v.qualified, unnest(coalesce(nullif(w.products, '{}'), o.products, '{}')) as p ${ours}) x group by 1 order by 2 desc, 1`, w.params)).map((r) => ({ product: r.k, visits: r.n, qualified: r.q }));
  const pieces = (await all<{ id: string; angle: string; channel: string; family: string; n: number; q: number }>(c, `select w.id, w.angle, w.channel, w.family, count(*)::int as n, count(*) filter (where v.qualified)::int as q ${ours} and w.id is not null group by 1, 2, 3, 4 order by 5 desc, 1 limit 25`, w.params)).map((r) => ({ id: r.id, angle: r.angle, channel: r.channel, family: r.family, visits: r.n, qualified: r.q }));
  const piecesTotal = (await one<{ n: number }>(c, `select count(distinct w.id)::int as n ${ours} and w.id is not null`, w.params))!.n;
  const made = (await one<{ delivered: number; links: number }>(c, `select count(*) filter (where a.state in ('verified', 'delivered_not_public'))::int as delivered, count(*) filter (where ${TRACKED_LINK})::int as links from ov.actions a`))!;
  // Can any connected source other than Matomo tell which visits came through Overvoid's links?
  const another = !!(await one(c, `select 1 from ov.capability_status where (operation like 'ga4.%' or operation like 'clicky.%' or operation like 'tag.%') and status in ${USABLE} limit 1`));

  const overvoid: TrafficSplit["overvoid"] = { visits: null, qualified: null, fresh: null, returning: null, source, why: null, note: null, delivered: made.delivered, links: made.links, markedNotCredited: t.marked, families, channels, products, pieces, piecesTotal };
  if (!on) overvoid.why = OFF;
  else if (t.ours > 0) Object.assign(overvoid, { visits: t.ours, qualified: t.ours_qualified, fresh: t.ours_fresh, returning: t.ours_returning });
  else if (made.delivered === 0) Object.assign(overvoid, { visits: 0, qualified: 0, fresh: 0, returning: 0, note: "Nothing Overvoid made has been published yet, so no visit can be attributed to it." });
  else if (made.links === 0) Object.assign(overvoid, { visits: 0, qualified: 0, fresh: 0, returning: 0, note: `Overvoid has published ${plural(made.delivered, "piece")}, none with a link to Legiit, so no visit can be attributed to it.` });
  else if (blind && !another) overvoid.why = `${blind} Until it can, visits through Overvoid's links are unknown, not zero.`;
  else if (site.visits === null) overvoid.why = site.why;
  else Object.assign(overvoid, { visits: 0, qualified: 0, fresh: 0, returning: 0, note: `${plural(made.links, "published piece carries", "published pieces carry")} a tracked link. No visit through one was recorded in this period.` });
  if (on && overvoid.visits === null) unknown.push({ what: "Visits through Overvoid's links", why: overvoid.why! });

  // (c) Goals and orders, as Matomo reports them per day in the site's own time zone.
  const zone = (await one<{ calendar: string | null }>(c, `select calendar from ov.goal_days where source = $1 and calendar is not null order by day desc limit 1`, [OP_VISITS]))?.calendar ?? w.zone ?? "UTC";
  const goalDays = w.byDay && w.zone === zone ? w.days : windowDays(p, now, zone);
  const span = [OP_VISITS, goalDays[0]!, goalDays[goalDays.length - 1]!];
  const rows = await all<{ scope: "site" | "overvoid" | "work"; campaign_id: string; goal: string; counted: boolean; name: string; reason: string; ecommerce: boolean; conversions: number; revenue: string | null; currency: string | null; credited: number; credited_revenue: string | null }>(
    c,
    `select g.scope, g.campaign_id, g.goal, g.counted, (array_agg(g.goal_name order by g.day desc))[1] as name, (array_agg(g.reason order by g.day desc))[1] as reason, bool_or(g.ecommerce) as ecommerce,
            sum(g.conversions)::int as conversions, sum(g.revenue) as revenue, max(g.currency) as currency,
            coalesce(sum(g.conversions) filter (where g.action_id is not null), 0)::int as credited, sum(g.revenue) filter (where g.action_id is not null) as credited_revenue
       from ov.goal_days g where g.source = $1 and g.day >= $2::date and g.day <= $3::date group by 1, 2, 3, 4 order by 1, 3, 2`,
    span,
  );
  const daysRead = (await one<{ n: number }>(c, `select count(distinct g.day)::int as n from ov.goal_days g where g.source = $1 and g.scope = 'site' and g.day >= $2::date and g.day <= $3::date`, span))!.n;
  const line = (r: (typeof rows)[number]): GoalLine => ({ goal: r.goal, name: r.name, ecommerce: r.ecommerce, conversions: r.conversions, revenue: r.ecommerce || money(r.revenue) ? money(r.revenue) : null, currency: r.currency });
  const first = (a: GoalLine, b: GoalLine) => Number(b.ecommerce) - Number(a.ecommerce) || b.conversions - a.conversions || a.name.localeCompare(b.name);
  const ofScope = (scope: string) => rows.filter((r) => r.scope === scope && r.counted);
  const orderOf = (xs: typeof rows) => xs.find((r) => r.goal === "ecommerceOrder") ?? null;
  const currency = rows.find((r) => r.currency)?.currency ?? matomo.facts?.currency ?? null;

  const siteOrder = orderOf(ofScope("site"));
  const ecommerce = matomo.facts?.ecommerce ?? matomo.check?.said?.ecommerce ?? null;
  const noOrders = !matomo.connected
    ? "Orders and revenue are read from Matomo, and Matomo is not connected."
    : ecommerce === false
      ? "Ecommerce tracking is off for the site in Matomo, so Matomo records no orders and no revenue."
      : !matomo.facts
        ? "Matomo is connected but has not been read yet."
        : ecommerce === null
          ? "Matomo did not say whether ecommerce tracking is on for the site, and it reported no order figures."
          : "Matomo's order figures have not been read for these days yet.";
  const siteConv: TrafficSplit["conversions"]["site"] = { orders: siteOrder ? siteOrder.conversions : null, revenue: siteOrder ? money(siteOrder.revenue) : null, goals: ofScope("site").map(line).sort(first), why: siteOrder ? null : noOrders };
  if (!siteOrder) unknown.push({ what: "Orders and revenue", why: noOrders });

  // Overvoid's: only what Matomo recorded in visits that carried the marker, credited to a delivered piece.
  const work = ofScope("work").filter((r) => r.credited > 0 || money(r.credited_revenue));
  const info = new Map((work.length ? await all<{ id: string; angle: string; channel: string; family: string }>(c, `select w.id::text as id, w.angle, w.channel, w.family from ov.work_orders w where w.id::text = any($1)`, [[...new Set(work.map((r) => r.campaign_id))]]) : []).map((x) => [x.id, x]));
  const total = (xs: typeof rows, pick: (r: (typeof rows)[number]) => unknown) => xs.reduce<number | null>((a, r) => (money(pick(r)) === null ? a : (a ?? 0) + money(pick(r))!), null);
  const fold = <K extends string>(key: (r: (typeof rows)[number]) => K) => {
    const out = new Map<K, { orders: number; revenue: number | null; others: number }>();
    for (const r of work) {
      const x = out.get(key(r)) ?? { orders: 0, revenue: null, others: 0 };
      if (r.goal === "ecommerceOrder") {
        x.orders += r.credited;
        x.revenue = money(r.credited_revenue) === null ? x.revenue : (x.revenue ?? 0) + money(r.credited_revenue)!;
      } else x.others += r.credited;
      out.set(key(r), x);
    }
    return out;
  };
  const byPiece = [...fold((r) => r.campaign_id)].map(([id, x]) => ({ id, angle: info.get(id)?.angle ?? null, channel: info.get(id)?.channel ?? null, ...x })).sort((a, b) => b.orders - a.orders || (b.revenue ?? 0) - (a.revenue ?? 0) || a.id.localeCompare(b.id));
  const byFamily = [...fold((r) => info.get(r.campaign_id)?.family ?? "")].map(([family, x]) => ({ family, name: family ? familyName(family) : "Not recorded", ...x })).sort((a, b) => b.orders - a.orders || a.name.localeCompare(b.name));
  const markedOrder = orderOf(ofScope("overvoid"));
  const creditedOrders = work.filter((r) => r.goal === "ecommerceOrder");
  const creditedGoals = [...new Set(work.filter((r) => r.goal !== "ecommerceOrder").map((r) => r.goal))].map((goal): GoalLine => {
    const xs = work.filter((r) => r.goal === goal);
    return { goal, name: xs[0]!.name, ecommerce: false, conversions: xs.reduce((a, r) => a + r.credited, 0), revenue: total(xs, (r) => r.credited_revenue), currency: xs[0]!.currency };
  });
  // With nothing published, or no published piece carrying a link, there is no order to attribute: a real zero.
  const cannot = !on ? OFF : made.delivered === 0 || made.links === 0 ? null : !siteOrder ? noOrders : blind;
  const overvoidConv: TrafficSplit["conversions"]["overvoid"] = cannot
    ? { orders: null, revenue: null, goals: [], why: cannot, marked: { orders: null, revenue: null }, families: [], pieces: [] }
    : {
        orders: creditedOrders.reduce((a, r) => a + r.credited, 0),
        revenue: total(creditedOrders, (r) => r.credited_revenue) ?? 0,
        goals: creditedGoals.sort(first),
        why: null,
        // No marked visit on a day means no order from one: Matomo is only asked where there was a marked visit.
        marked: { orders: markedOrder ? markedOrder.conversions : 0, revenue: markedOrder ? money(markedOrder.revenue) : 0 },
        families: byFamily,
        pieces: byPiece,
      };
  if (siteOrder && cannot) unknown.push({ what: "Orders and revenue from Overvoid's work", why: cannot });

  const notCounted = [...new Set(rows.filter((r) => !r.counted && r.scope !== "work").map((r) => r.goal))].map((goal) => {
    const of = (scope: string) => rows.find((r) => !r.counted && r.goal === goal && r.scope === scope) ?? null;
    const any = (of("site") ?? of("overvoid"))!;
    return { goal, name: any.name, reason: any.reason, site: of("site")?.conversions ?? null, overvoid: of("overvoid")?.conversions ?? null };
  });
  const feed = await all<{ type: string; n: number; ours: number; excluded: number }>(
    c,
    `select type, count(*) filter (where not excluded)::int as n, count(*) filter (where not excluded and action_id is not null)::int as ours, count(*) filter (where excluded)::int as excluded from ov.outcomes where occurred_at > $1 and occurred_at <= $2 group by 1 order by 1`,
    [w.params[0], now],
  );
  const conversions: TrafficSplit["conversions"] = {
    source: rows.length ? visitSourceName(OP_VISITS) : null,
    why: rows.length ? null : !matomo.connected ? "Goals, orders and revenue are read from Matomo, and Matomo is not connected." : matomo.facts && ecommerce === false && (matomo.facts.goals?.length ?? 0) === 0 ? "Ecommerce tracking is off in Matomo and no goal is defined, so Matomo records nothing that could be reported as a conversion." : noOrders,
    daysRead,
    daysInPeriod: goalDays.length,
    site: siteConv,
    overvoid: overvoidConv,
    currency,
    notCounted,
    events: feed.filter((r) => EVENT_NAMES[r.type] && r.n > 0).map((r) => ({ type: r.type, name: EVENT_NAMES[r.type]!, site: r.n, overvoid: r.ours })),
    excludedEvents: feed.reduce((a, r) => a + r.excluded, 0),
  };
  if (rows.length && daysRead < goalDays.length) unknown.push({ what: "Goals and orders for part of this period", why: `Matomo's figures were read for ${plural(daysRead, "day")} of the ${goalDays.length}. The first read goes back ${FIRST_READ_DAYS} days, and earlier days are not read.` });

  // What Matomo itself could not say in its last read.
  const f = matomo.facts;
  if (f) {
    if (f.goalsWhy) unknown.push({ what: "The goals defined in Matomo", why: `Matomo did not list them (${f.goalsWhy}).` });
    if (f.piecesNotRead > 0) unknown.push({ what: `Orders for ${plural(f.piecesNotRead, "of Overvoid's pieces", "of Overvoid's pieces")}`, why: "Matomo is asked about the pieces with the most visits first, and only so many in one read. The rest were not asked about." });
    if (f.backlogDays > 0) unknown.push({ what: "Part of the site's visits in Matomo", why: `${plural(f.backlogDays, "day is", "days are")} still being loaded: each read brings in a limited number of visits.` });
    if (sources.some((s) => s.source === OP_VISITS && s.counted > 0)) unknown.push({ what: "How long one-page visits lasted", why: "Matomo records a visit that views a single page as lasting 0 seconds unless the site's tracking code has its heartbeat timer switched on. Overvoid cannot see that setting, so a one-page visit through one of its links is not counted as qualified even if the visitor stayed." });
  }

  // One point per day, for the charts, when the period is whole days.
  let days: TrafficSplit["days"] = null;
  if (w.byDay) {
    const perDay = new Map((await all<{ day: string; n: number; ours: number }>(c, `select ${VISIT_DAY} as day, count(*)::int as n, count(*) filter (where v.action_id is not null)::int as ours from ${VISIT_ROWS} where v.counted and ${IN_WINDOW} group by 1`, [...w.params, w.zone])).map((r) => [r.day, r]));
    const firstEver = (await one<{ day: string | null }>(c, `select (min(v.occurred_at) at time zone 'UTC')::date::text as day from ov.visits v where ${COUNTED}`))?.day ?? null;
    const out = new Map(
      (await all<{ day: string; n: number }>(c, `select (a.verified_at at time zone $3)::date::text as day, count(*)::int as n from ov.actions a where a.state in ('verified', 'delivered_not_public') and a.verified_at > $1 and a.verified_at <= $2 group by 1`, [w.params[0], now, w.zone])).map((r) => [r.day, r.n]),
    );
    days = w.days.map((day) => {
      // A day before the first counted visit was not measured: a gap in the line, never a zero.
      const known = site.visits !== null && !!firstEver && day >= firstEver;
      return { day, site: known ? (perDay.get(day)?.n ?? 0) : null, overvoid: known && overvoid.visits !== null ? (perDay.get(day)?.ours ?? 0) : null, delivered: out.get(day) ?? 0 };
    });
  }
  return { period, site, overvoid, conversions, unknown, days };
}
