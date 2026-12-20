/**
 * One real visit counts once, and a site no source measures reads unknown (brief section 7; OD-03, OD-06, OD-08).
 *
 * GA4, Clicky and the first-party tag can each report the same visit, under ids that have nothing in common: a GA4
 * session is one of the sessions of an aggregate row, a Clicky session carries Clicky's session id, a tag visit its
 * landing event's id. No identity is invented across them. Instead each site is decided as a whole:
 * - a source covers a site from the first to the last day on which it reported a visit there, in its own calendar: UTC
 *   days for sources that time each visit (the tag, Clicky), the property's reporting days for GA4, which dates its
 *   aggregate sessions in its property's time zone;
 * - when one source's days are set aside because another covers them, the other's coverage is converted into the first
 *   one's calendar rounding outward, so a visit both saw is never counted twice where the calendars meet (a session GA4
 *   dates 5 January in New York may be one the tag timed at 02:00 UTC on 6 January). On the first and last day of an
 *   overlap the lower-ranked source's visits that day are set aside whole, as they are when both calendars are UTC;
 * - where two sources cover the same days of a site, only the visits of the source ranked first by the operating choice
 *   measurement.visit_source_precedence (scope site:<host>, else global) count. The other source's visits stay in the
 *   ledger, marked not counted, so each source's own totals remain available for diagnosis (sourceTotals);
 * - a source the precedence does not list is never preferred to one it lists; where two unlisted sources overlap the
 *   span is unresolved and its visits read unknown, rather than counted twice or picked arbitrarily.
 * Reporting, costs and learning all read counted visits only.
 *
 * Coverage: visits on a site are measured from a given day when some source reported a visit on that site on or after
 * that day and no unresolved span touches it. Otherwise they read unknown with the reason, even while another site's
 * source is healthy: missing data is never zero.
 */
import type pg from "pg";
import { all, one } from "../db/pool";
import { loadChoices, valueOrNull } from "../engine/choices";
import type { ChoiceReader } from "../core/operating-choices";
import { destinationGroup } from "../core/measurement";
import type { DestinationGroup } from "../core/types";

export const PRECEDENCE_KEY = "measurement.visit_source_precedence" as const;
const DAY_MS = 86_400_000;

export type Range = [from: string, to: string]; // inclusive UTC days, YYYY-MM-DD
export interface SourceSpan {
  source: string;
  first: string;
  last: string;
  /**
   * The calendar `first` and `last` are days in: an IANA time zone ("UTC" for sources that time each visit), or null
   * for a source that reports days in a zone nobody recorded. Unset reads as "UTC".
   */
  calendar?: string | null;
}
export interface SiteResolution {
  /** Per source, the days on which its visits are kept but not counted. */
  suppressed: Record<string, Range[]>;
  /** Days on which two sources the precedence does not rank both covered the site: visits there read unknown. */
  unresolved: Array<{ from: string; to: string; sources: string[] }>;
}

export const utcDay = (d: Date): string => d.toISOString().slice(0, 10);
const dayStart = (day: string): Date => new Date(`${day}T00:00:00.000Z`);
const addDays = (day: string, n: number): string => new Date(dayStart(day).getTime() + n * DAY_MS).toISOString().slice(0, 10);

const HOUR_MS = 3_600_000;
// Every time zone in use is between 12 hours behind UTC and 14 ahead: the bounds for a calendar nobody recorded.
const MAX_BEHIND_MS = 12 * HOUR_MS;
const MAX_AHEAD_MS = 14 * HOUR_MS;
const formats = new Map<string, Intl.DateTimeFormat>();
function zoneParts(t: number, zone: string): Record<string, number> {
  let f = formats.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    formats.set(zone, f);
  }
  return Object.fromEntries(f.formatToParts(new Date(t)).filter((p) => p.type !== "literal").map((p) => [p.type, Number(p.value)]));
}
/** The day an instant falls on in a time zone. */
export function dayIn(t: number, zone: string): string {
  const p = zoneParts(t, zone);
  return `${String(p.year).padStart(4, "0")}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}
/** The instant a day begins in a time zone. */
export function dayStartIn(day: string, zone: string): number {
  const guess = dayStart(day).getTime();
  const offsetAt = (t: number) => {
    const p = zoneParts(t, zone);
    return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!) - Math.floor(t / 1000) * 1000;
  };
  const first = guess - offsetAt(guess);
  return guess - offsetAt(first);
}
const isZone = (z: string | null | undefined): z is string => {
  if (typeof z !== "string" || !z) return false;
  try {
    zoneParts(0, z);
    return true;
  } catch {
    return false;
  }
};
/**
 * Days [from, to] of one calendar as the days of another that share any instant with them (rounded outward). The same
 * recorded calendar on both sides leaves the days as they are; an unrecorded calendar (null) is bounded by the widest
 * offsets in use.
 */
export function convertDays([from, to]: Range, fromCal: string | null | undefined, toCal: string | null | undefined): Range {
  const a = fromCal === undefined ? "UTC" : fromCal;
  const b = toCal === undefined ? "UTC" : toCal;
  if (isZone(a) && isZone(b) && a === b) return [from, to];
  const start = isZone(a) ? dayStartIn(from, a) : dayStart(from).getTime() - MAX_AHEAD_MS;
  const end = isZone(a) ? dayStartIn(addDays(to, 1), a) : dayStart(addDays(to, 1)).getTime() + MAX_BEHIND_MS; // exclusive
  if (isZone(b)) return [dayIn(start, b), dayIn(end - 1, b)];
  return [utcDay(new Date(start - MAX_BEHIND_MS)), utcDay(new Date(end - 1 + MAX_AHEAD_MS))];
}

/** The site a URL is on: its lower-cased host without a leading "www.", or null for anything but an http(s) URL. */
export function siteOf(url: unknown): string | null {
  if (typeof url !== "string" || !url) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return u.hostname.toLowerCase().replace(/^www\./, "") || null;
  } catch {
    return null;
  }
}

/** Sorted, merged ranges (overlapping or adjacent days joined). */
export function mergeRanges(ranges: ReadonlyArray<Range>): Range[] {
  const sorted = [...ranges].sort((a, b) => a[0].localeCompare(b[0]));
  const out: Range[] = [];
  for (const [from, to] of sorted) {
    const last = out[out.length - 1];
    if (last && from <= addDays(last[1], 1)) {
      if (to > last[1]) last[1] = to;
    } else out.push([from, to]);
  }
  return out;
}

/** The days in `a` that are not in `b`. */
function subtract(a: ReadonlyArray<Range>, b: ReadonlyArray<Range>): Range[] {
  let rest = mergeRanges(a);
  for (const [bf, bt] of mergeRanges(b)) {
    const next: Range[] = [];
    for (const [f, t] of rest) {
      if (bt < f || bf > t) {
        next.push([f, t]);
        continue;
      }
      if (f < bf) next.push([f, addDays(bf, -1)]);
      if (t > bt) next.push([addDays(bt, 1), t]);
    }
    rest = next;
  }
  return rest;
}

/** Pure: which source's visits count on each day of one site, from each source's span and the precedence. */
export function resolveSite(spans: ReadonlyArray<SourceSpan>, precedence: ReadonlyArray<string>): SiteResolution {
  const rank = (s: string) => {
    const i = precedence.indexOf(s);
    return i < 0 ? null : i;
  };
  const suppressed: Record<string, Range[]> = {};
  const unresolved: SiteResolution["unresolved"] = [];
  for (const x of spans)
    for (const y of spans) {
      if (x.source === y.source) continue;
      // y's days in x's calendar: the days of x that y's coverage touches.
      const [yFirst, yLast] = convertDays([y.first, y.last], y.calendar, x.calendar);
      const from = x.first > yFirst ? x.first : yFirst;
      const to = x.last < yLast ? x.last : yLast;
      if (from > to) continue;
      const rx = rank(x.source);
      const ry = rank(y.source);
      if (ry !== null && (rx === null || ry < rx)) (suppressed[x.source] ??= []).push([from, to]);
      else if (rx === null && ry === null) {
        (suppressed[x.source] ??= []).push([from, to]);
        if (x.source < y.source) unresolved.push({ from, to, sources: [x.source, y.source] });
      }
    }
  for (const k of Object.keys(suppressed)) suppressed[k] = mergeRanges(suppressed[k]!);
  return { suppressed, unresolved };
}

/** The precedence in force for a site (most specific scope first); none recorded: an empty list (nothing ranked). */
export function precedenceFor(choices: ChoiceReader, site: string, now: Date, env: "production" | "other"): string[] {
  const v = valueOrNull<unknown>(choices, PRECEDENCE_KEY, [`site:${site}`, "global"], now, env);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

/**
 * The URLs in delivered content that carry this work order's campaign id (ov_c), wherever they appear (text, links,
 * calls to action, the provider request, an email body). A planned destination that was not delivered is not here.
 */
export function trackedPaths(content: unknown, workOrderId: string): string[] {
  const out = new Set<string>();
  const walk = (v: unknown) => {
    if (typeof v === "string") {
      for (const m of v.matchAll(/https?:\/\/[^\s"'<>()]+/g)) {
        const u = m[0].replace(/[.,;:!?]+$/, "").replace(/&amp;/g, "&");
        try {
          if (new URL(u).searchParams.get("ov_c") === workOrderId) out.add(u);
        } catch {
          // not a URL
        }
      }
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(content);
  return [...out];
}

/**
 * Decide again which visits count on the sites new visits arrived on (and on every site whose recorded precedence no
 * longer matches the one in force). Runs in the transaction that stored the visits, under the reconciler role. One
 * site is decided by one transaction at a time; whichever runs last sees every committed visit, so concurrent readings
 * from two sources never both count.
 */
export async function reconcileVisitSources(c: pg.PoolClient, touched: ReadonlyArray<{ site: string; day: string }>, now: Date, env: "production" | "other"): Promise<{ sites: number; changed: number }> {
  const choices = await loadChoices(c);
  const days = new Map<string, Set<string>>();
  for (const t of touched) {
    if (!days.has(t.site)) days.set(t.site, new Set());
    days.get(t.site)!.add(t.day);
  }
  const full = new Set<string>();
  for (const k of await all(c, `select site, precedence from ov.visit_sites where jsonb_array_length(spans) > 1`)) {
    if (JSON.stringify(k.precedence ?? []) === JSON.stringify(precedenceFor(choices, k.site, now, env))) continue;
    full.add(k.site);
    if (!days.has(k.site)) days.set(k.site, new Set());
  }
  let changed = 0;
  for (const site of [...days.keys()].sort()) {
    await c.query(`select pg_advisory_xact_lock(hashtext('ov.visit_sources'), hashtext($1))`, [site]);
    const prevRow = await one(c, `select suppressed, spans from ov.visit_sites where site = $1`, [site]);
    const prev = prevRow?.suppressed as Record<string, Range[]> | undefined;
    const prevCalendar = new Map(((prevRow?.spans ?? []) as SourceSpan[]).filter((x) => "calendar" in x).map((x) => [x.source, x.calendar ?? null]));
    // Each source's days are in its own calendar: a visit's occurred_at holds a UTC instant for sources that time each
    // visit, and the reporting day at 00:00 UTC for a source that reports days (GA4). The zone is read from the reading
    // and kept on the site's record, since raw payloads are pruned after their retention period.
    const spans: SourceSpan[] = (
      await all(
        c,
        `select e.source, to_char(min(v.occurred_at at time zone 'UTC'), 'YYYY-MM-DD') as first, to_char(max(v.occurred_at at time zone 'UTC'), 'YYYY-MM-DD') as last,
                max(e.payload -> 'meta' ->> 'reportingTimeZone') as zone, bool_or(coalesce(e.payload -> 'meta' ->> 'reportingDay', '') = 'true') as reporting_day
           from ov.visits v join ov.events_raw e on e.event_id = v.event_id where v.site = $1 group by e.source order by e.source`,
        [site],
      )
    ).map((r) => {
      const before = prevCalendar.has(r.source) ? prevCalendar.get(r.source)! : undefined;
      const calendar = isZone(r.zone) ? r.zone : r.reporting_day ? (isZone(before) && before !== "UTC" ? before : null) : before !== undefined ? before : "UTC";
      return { source: r.source, first: r.first, last: r.last, calendar };
    });
    const precedence = precedenceFor(choices, site, now, env);
    const res = resolveSite(spans, precedence);
    // The days whose decision may have changed: where a source's suppressed days changed, and the days visits arrived on.
    const touchedDays = [...days.get(site)!].map((d): Range => [d, d]);
    const affected: Record<string, Range[]> = {};
    for (const s of spans.map((x) => x.source)) {
      const before = prev?.[s] ?? [];
      const after = res.suppressed[s] ?? [];
      const ranges = full.has(site) ? [...before, ...after] : [...subtract(before, after), ...subtract(after, before)];
      const merged = mergeRanges([...ranges, ...touchedDays]);
      if (merged.length) affected[s] = merged;
    }
    const all_ = Object.values(affected).flat();
    if (all_.length) {
      const lo = dayStart(all_.reduce((m, r) => (r[0] < m ? r[0] : m), all_[0]![0]));
      const hi = dayStart(addDays(all_.reduce((m, r) => (r[1] > m ? r[1] : m), all_[0]![1]), 1));
      const inRanges = (param: string) => `exists (select 1 from jsonb_array_elements(coalesce(${param}::jsonb -> e.source, '[]'::jsonb)) r where (v.occurred_at at time zone 'UTC')::date between (r->>0)::date and (r->>1)::date)`;
      const u = await c.query(
        `update ov.visits v set counted = not ${inRanges("$3")}
           from ov.events_raw e
          where e.event_id = v.event_id and v.site = $1 and v.occurred_at >= $4 and v.occurred_at < $5 and ${inRanges("$2")} and v.counted = ${inRanges("$3")}`,
        [site, JSON.stringify(affected), JSON.stringify(res.suppressed), lo, hi],
      );
      changed += u.rowCount ?? 0;
    }
    await c.query(
      `insert into ov.visit_sites (site, spans, precedence, suppressed, unresolved, decided_at) values ($1, $2, $3, $4, $5, $6)
       on conflict (site) do update set spans = excluded.spans, precedence = excluded.precedence, suppressed = excluded.suppressed, unresolved = excluded.unresolved, decided_at = excluded.decided_at`,
      [site, JSON.stringify(spans), precedence, JSON.stringify(res.suppressed), JSON.stringify(res.unresolved), now],
    );
  }
  return { sites: days.size, changed };
}

const unresolvedReason = (site: string, u: { from: string; sources: string[] }) => `${u.sources.join(" and ")} both report ${site} from ${u.from} and the source precedence ranks neither`;

/** Per site: null when its visits are measured from `since`'s UTC day on, else why they read unknown. */
export async function siteCoverage(c: pg.PoolClient, sites: ReadonlyArray<string>, since: Date): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  if (!sites.length) return out;
  const day = utcDay(since);
  const rows = await all(
    c,
    `select s.site, exists (select 1 from ov.visits v where v.site = s.site and v.occurred_at >= $2) as observed, (select x.unresolved from ov.visit_sites x where x.site = s.site) as unresolved
       from unnest($1::text[]) s(site)`,
    [[...new Set(sites)], dayStart(day)],
  );
  for (const r of rows) {
    const open = ((r.unresolved ?? []) as SiteResolution["unresolved"]).find((u) => u.to >= day);
    out.set(r.site, !r.observed ? `no analytics source has reported a visit on ${r.site} since ${day}` : open ? unresolvedReason(r.site, open) : null);
  }
  return out;
}

/** Per destination group, for visits in (start, end]: null when measured, else why its visits read unknown. */
export async function groupCoverage(c: pg.PoolClient, start: Date, end: Date): Promise<Record<DestinationGroup, string | null>> {
  const day = utcDay(start);
  const groups: DestinationGroup[] = ["legiit_com", "legiit_leads", "other"];
  const seen = await all(c, `select g, exists (select 1 from ov.visits v where v.destination_group = g and v.occurred_at >= $1) as observed from unnest($2::text[]) g`, [dayStart(day), groups]);
  const out = Object.fromEntries(seen.map((r) => [r.g, r.observed ? null : `no analytics source has reported a visit to this destination since ${day}`])) as Record<DestinationGroup, string | null>;
  for (const r of await all(c, `select site, unresolved from ov.visit_sites where unresolved <> '[]'::jsonb`)) {
    const open = (r.unresolved as SiteResolution["unresolved"]).find((u) => u.to >= day && u.from <= utcDay(end));
    const g = destinationGroup(`https://${r.site}/`);
    if (open && !out[g]) out[g] = unresolvedReason(r.site, open);
  }
  return out;
}

export interface SourceTotal {
  site: string | null;
  source: string;
  /** Unfiltered visits this source reported, counted or not. */
  visits: number;
  qualified: number;
  /** Of those, the ones counted in reporting, costs and learning. */
  counted: number;
  countedQualified: number;
}

/** Each source's own totals per site for visits in (start, end], for diagnosis (filtered visits excluded). */
export async function sourceTotals(c: pg.PoolClient, start: Date, end: Date): Promise<SourceTotal[]> {
  const rows = await all(
    c,
    `select v.site, e.source, count(*)::int as visits, count(*) filter (where v.qualified)::int as qualified,
            count(*) filter (where v.counted)::int as counted, count(*) filter (where v.counted and v.qualified)::int as counted_qualified
       from ov.visits v join ov.events_raw e on e.event_id = v.event_id
      where v.occurred_at > $1 and v.occurred_at <= $2 and v.filter_reason is null
      group by 1, 2 order by 1 nulls last, 2`,
    [start, end],
  );
  return rows.map((r) => ({ site: r.site ?? null, source: r.source, visits: r.visits, qualified: r.qualified, counted: r.counted, countedQualified: r.counted_qualified }));
}
