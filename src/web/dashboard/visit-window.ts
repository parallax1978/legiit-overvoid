/**
 * The time a visit figure covers.
 *
 * A source that reports each visit with its own time (Legiit's tag, Clicky) is read over the exact period. Matomo and
 * Google Analytics report whole days in the site's own time zone, and their visits are dated at the start of their
 * day. Read over "the last 24 hours" such visits show only the part of today reported so far, and nothing at all in
 * the hours between midnight UTC and midnight in the site's time zone. So where the counted visits come from a source
 * that reports by day, the period is whole calendar days in that time zone, and it says which days those are and that
 * the newest are not final. Read only.
 */
import type pg from "pg";
import { all } from "../../db/pool";
import { dayIn, dayStartIn } from "../../measurement/visit-sources";

/** A visit source's name in words: the read operation the visits came from, or the first-party tag. */
export const VISIT_SOURCE_NAMES: Record<string, string> = { "matomo.visits.read": "Matomo", tag: "Legiit's tracking tag", "ga4.sessions.read": "Google Analytics", "clicky.visitors.read": "Clicky" };
export const visitSourceName = (source: string): string => VISIT_SOURCE_NAMES[source] ?? source;

export type WindowKey = "24h" | "7d" | "30d";

export interface VisitWindow {
  key: WindowKey;
  /** The period in words: its own name, or the days it stands for. */
  label: string;
  byDay: boolean;
  /** The time zone the days are in (the reporting source's), when the period is whole days. */
  zone: string | null;
  /** Every day of the period, oldest first, when the period is whole days. */
  days: string[];
  /** Why the period is whole days and which, and that the newest figures are not final; null for an exact period. */
  note: string | null;
  /** The same period as one interval (from, to], for figures that are read by time. */
  from: Date;
  to: Date;
  /** Parameters $1 to $4 of IN_WINDOW. */
  params: [Date, Date, Date, Date];
}

const DAY_MS = 86_400_000;
/** The whole days each period stands for: the last 24 hours touch yesterday and today. */
const WINDOW_DAYS: Record<WindowKey, number> = { "24h": 2, "7d": 7, "30d": 30 };
const BY_DAY = `coalesce(e.payload -> 'meta' ->> 'reportingDay', '') = 'true'`;
/** Visits with the record that says which source reported them and whether it reports by day. */
export const VISIT_ROWS = `ov.visits v join ov.events_raw e on e.event_id = v.event_id`;
/**
 * Visits inside a VisitWindow, filtered ones included: $1 (exclusive) to $2 for visits with their own time, and the
 * day labels $3 to $4 for visits a source reports by day.
 */
export const IN_PERIOD = `((${BY_DAY} and v.occurred_at >= $3 and v.occurred_at <= $4) or (not (${BY_DAY}) and v.occurred_at > $1 and v.occurred_at <= $2))`;
/** The unfiltered visits inside a VisitWindow: the ones every figure counts. */
export const IN_WINDOW = `v.filter_reason is null and ${IN_PERIOD}`;
/** The day a visit is counted on: its day label for a by-day source, else its day in the time zone $5. */
export const VISIT_DAY = `(case when ${BY_DAY} then (v.occurred_at at time zone 'UTC')::date else (v.occurred_at at time zone $5)::date end)::text`;

export const shiftDay = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00.000Z`) + n * DAY_MS).toISOString().slice(0, 10);
export const dayInWords = (day: string): string => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long", day: "numeric" }).format(new Date(`${day}T00:00:00.000Z`));

function zoneOr(zone: string | null, fallback: string): string {
  try {
    if (zone && dayIn(0, zone)) return zone;
  } catch {
    // not a time zone this runtime knows
  }
  return fallback;
}

/** The days a period of whole days stands for, ending on today in the time zone. */
export function windowDays(key: WindowKey, now: Date, zone: string): string[] {
  const last = dayIn(now.getTime(), zone);
  return Array.from({ length: WINDOW_DAYS[key] }, (_, i) => shiftDay(last, i - (WINDOW_DAYS[key] - 1)));
}

export async function visitWindow(c: pg.PoolClient, now: Date, key: WindowKey, period: { label: string; hours: number }): Promise<VisitWindow> {
  const start = new Date(now.getTime() - period.hours * 3_600_000);
  const seen = await all<{ source: string; by_day: boolean; zone: string | null; counted: number; n: number }>(
    c,
    `select e.source, ${BY_DAY} as by_day, max(e.payload -> 'meta' ->> 'reportingTimeZone') as zone, count(*) filter (where v.counted)::int as counted, count(*)::int as n
       from ${VISIT_ROWS} where v.filter_reason is null and v.occurred_at > $1 and v.occurred_at <= $2 group by 1, 2`,
    [new Date(start.getTime() - 2 * DAY_MS), new Date(now.getTime() + DAY_MS)],
  );
  const exact = (labels: [Date, Date]): VisitWindow => ({ key, label: period.label, byDay: false, zone: null, days: [], note: null, from: start, to: now, params: [start, now, ...labels] });
  const reportsByDay = seen.filter((s) => s.by_day).sort((a, b) => b.counted - a.counted || b.n - a.n || a.source.localeCompare(b.source));
  if (!reportsByDay.length) return exact([start, now]);
  const zone = zoneOr(reportsByDay[0]!.zone, "UTC");
  const days = windowDays(key, now, zone);
  const first = days[0]!;
  const last = days[days.length - 1]!;
  const labelFrom = new Date(`${first}T00:00:00.000Z`);
  const labelTo = new Date(`${last}T00:00:00.000Z`);
  // The sources whose visits are counted decide the period; before anything is counted, whichever source has reported.
  // A by-day source that is not counted keeps its own days, so its own total can still be shown beside the counted one.
  const anyCounted = seen.some((s) => s.counted > 0);
  const daily = reportsByDay.filter((s) => !anyCounted || s.counted > 0);
  if (!daily.length) return exact([labelFrom, labelTo]);
  const names = [...new Set(daily.map((s) => visitSourceName(s.source)))];
  return {
    key,
    label: key === "24h" ? "Yesterday and today so far" : `Last ${days.length} days, today included`,
    byDay: true,
    zone,
    days,
    note: `${names.join(" and ")} report${names.length === 1 ? "s" : ""} whole days in the site's time zone (${zone}), so this period is ${days.length} calendar days: ${dayInWords(first)} to ${dayInWords(last)}. Today is not over and the latest days can still be corrected, so the newest figures are not final.`,
    // One millisecond before the first day's label, so (from, to] holds the same days.
    from: new Date(labelFrom.getTime() - 1),
    to: new Date(Math.max(now.getTime(), labelTo.getTime())),
    params: [new Date(dayStartIn(first, zone) - 1), now, labelFrom, labelTo],
  };
}
