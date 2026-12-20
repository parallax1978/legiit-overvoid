/**
 * One real visit counts once, and an interval no source is shown to cover reads unknown (brief section 7; OD-03, OD-05,
 * OD-06, OD-08, OD-22, OD-24).
 *
 * GA4, Clicky and the first-party tag can each report the same visit, under ids that have nothing in common: a GA4
 * session is one of the sessions of an aggregate row, a Clicky session carries Clicky's session id, a tag visit its
 * landing event's id. No identity is invented across them. Instead each site is decided as a whole, per day of each
 * source's own calendar (UTC days for sources that time each visit, the tag and Clicky; the property's reporting days
 * for GA4, which dates its aggregate sessions in its property's time zone):
 * - Coverage comes from evidence, never from visit counts (ov.visit_coverage, migration 0043): a read that completed
 *   over an interval (GA4 the reporting days it read, Clicky the time since the last session it had read), a UTC day
 *   on which the tag's events reached the events route from the site's pages, and a confirmed outage
 *   (recordVisitOutage). A day is evidenced for a source ("ok") when its evidence covers the whole day and no outage
 *   touches it; a day an outage touches is "out"; any other day between the source's first and last evidence or visit
 *   is unknown for it. Neither health nor an outage is ever inferred from how many visits a source reported.
 * - Where a source ranked first by the operating choice measurement.visit_source_precedence (scope site:<host>, else
 *   global) covers a day, only its visits count there, a healthy day with no visit included: the lower-ranked
 *   source's visits that day are kept, marked not counted, so each source's own totals remain for diagnosis
 *   (sourceTotals). The higher source's days are converted into the lower one's calendar rounding outward, so a visit
 *   both saw is never counted twice where the calendars meet (a session GA4 dates 5 January in New York may be one the
 *   tag timed at 02:00 UTC on 6 January).
 * - Where the higher source is out or unknown, a lower ranked source evidenced for the whole day counts instead (fall
 *   back to a working source), and the higher source's visits within that day are set aside: never both.
 * - Where no counted source covers an interval it is unknown: stored per site (visit_sites.coverage), named with its
 *   reason, and excluded from every decision that needs reliable visit data (learning, the paid cost per qualified
 *   visit, the measured state of a destination in reports). The visits that do exist there stay counted once.
 * - A source the precedence does not list is never preferred to one it lists, nor used as a fallback for it; where two
 *   unlisted sources overlap the span is unresolved and its visits read unknown, rather than counted twice or picked
 *   arbitrarily.
 * Reporting, costs and learning all read counted visits only; a reading replayed or re-read changes nothing.
 */
import type pg from "pg";
import { all, one } from "../db/pool";
import { loadChoices, valueOrNull } from "../engine/choices";
import type { ChoiceReader } from "../core/operating-choices";
import { destinationGroup } from "../core/measurement";
import type { DestinationGroup } from "../core/types";
import type { CoverageStatement } from "../providers/types";

export const PRECEDENCE_KEY = "measurement.visit_source_precedence" as const;
const DAY_MS = 86_400_000;

export type Range = [from: string, to: string]; // inclusive days, YYYY-MM-DD
/** Instants [from, to) (ISO): where the visits of a source that times each visit are set aside. */
export interface Instants {
  from: string;
  to: string;
}
export type Suppression = Range | Instants;
export interface SourceSpan {
  source: string;
  /** The first and last day the source has evidence or a visit for on the site. */
  first: string;
  last: string;
  /**
   * The calendar `first` and `last` are days in: an IANA time zone ("UTC" for sources that time each visit), or null
   * for a source that reports days in a zone nobody recorded. Unset reads as "UTC".
   */
  calendar?: string | null;
  /** Days its evidence covers whole, with no outage. Unset: every day from first to last (no evidence model). */
  ok?: Range[];
  /** Days a confirmed outage of the source touches. */
  out?: Range[];
  /** Whether each visit carries its own instant (the tag, Clicky) rather than a reporting day (GA4). Unset: a UTC calendar. */
  perVisit?: boolean;
}
export interface SiteResolution {
  /** Per source, the days (or, for a source that times each visit, the instants) its visits are kept but not counted. */
  suppressed: Record<string, Suppression[]>;
  /** Days on which two sources the precedence does not rank both covered the site: visits there read unknown. */
  unresolved: Array<{ from: string; to: string; sources: string[] }>;
}
interface ResolutionDetail extends SiteResolution {
  /** Per source, days it is not counted while the source that outranks it is out or unknown: its coverage there counts for nothing. */
  uncovered: Record<string, Range[]>;
  /** Per source, what is set aside because a lower source counts instead (a fallback). */
  aside: Record<string, Suppression[]>;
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

/** The days in both `a` and `b`. */
function intersect(a: ReadonlyArray<Range>, b: ReadonlyArray<Range>): Range[] {
  const out: Range[] = [];
  for (const [af, at] of mergeRanges(a))
    for (const [bf, bt] of mergeRanges(b)) {
      const f = af > bf ? af : bf;
      const t = at < bt ? at : bt;
      if (f <= t) out.push([f, t]);
    }
  return mergeRanges(out);
}

const convertAll = (ranges: ReadonlyArray<Range>, fromCal: string | null | undefined, toCal: string | null | undefined): Range[] => mergeRanges(ranges.map((r) => convertDays(r, fromCal, toCal)));

/**
 * The instants [start, end) of days [from, to] of a calendar. An unrecorded calendar (null) is bounded outward by the
 * widest offsets in use, so whatever is taken away or set aside on those days is never too little.
 */
export function dayBounds([from, to]: Range, cal: string | null | undefined): [number, number] {
  const z = cal === undefined ? "UTC" : cal;
  if (isZone(z)) return [dayStartIn(from, z), dayStartIn(addDays(to, 1), z)];
  return [dayStart(from).getTime() - MAX_AHEAD_MS, dayStart(addDays(to, 1)).getTime() + MAX_BEHIND_MS];
}

type Interval = [from: number, to: number]; // instants, end exclusive
/** Sorted, merged intervals (overlapping or touching joined). */
function mergeIntervals(xs: ReadonlyArray<Interval>): Interval[] {
  const sorted = xs.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const out: Interval[] = [];
  for (const [a, b] of sorted) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}
function subtractIntervals(a: ReadonlyArray<Interval>, b: ReadonlyArray<Interval>): Interval[] {
  let rest = mergeIntervals(a);
  for (const [bf, bt] of mergeIntervals(b)) {
    const next: Interval[] = [];
    for (const [f, t] of rest) {
      if (bt <= f || bf >= t) next.push([f, t]);
      else {
        if (f < bf) next.push([f, bf]);
        if (t > bt) next.push([bt, t]);
      }
    }
    rest = next;
  }
  return rest;
}
const isInstants = (x: Suppression): x is Instants => !Array.isArray(x);
const iso = (t: number) => new Date(t).toISOString();
/** The instants of suppressions of a source in its calendar. */
const instantsOf = (xs: ReadonlyArray<Suppression>, cal: string | null | undefined): Interval[] => xs.map((x) => (isInstants(x) ? [Date.parse(x.from), Date.parse(x.to)] : dayBounds(x, cal)));

const okOf = (s: SourceSpan): Range[] => (s.ok === undefined ? subtract([[s.first, s.last]], s.out ?? []) : subtract(s.ok, s.out ?? []));
/** Days the source is out or unknown on: a recorded outage, or no evidence, between its first and last day. */
const failsOf = (s: SourceSpan): Range[] => mergeRanges([...(s.out ?? []), ...subtract([[s.first, s.last]], [...okOf(s), ...(s.out ?? [])])]);
const perVisitOf = (s: SourceSpan): boolean => s.perVisit ?? (s.calendar === undefined || s.calendar === "UTC");

/** Pure: which source's visits count on each day of one site, from each source's evidence and the precedence. */
export function resolveSite(spans: ReadonlyArray<SourceSpan>, precedence: ReadonlyArray<string>): SiteResolution {
  const { suppressed, unresolved } = resolveSiteDetail(spans, precedence);
  return { suppressed, unresolved };
}

function resolveSiteDetail(spans: ReadonlyArray<SourceSpan>, precedence: ReadonlyArray<string>): ResolutionDetail {
  const rank = (s: string) => {
    const i = precedence.indexOf(s);
    return i < 0 ? null : i;
  };
  const suppressed: Record<string, Suppression[]> = {};
  const uncovered: Record<string, Range[]> = {};
  const aside: Record<string, Suppression[]> = {};
  const unresolved: SiteResolution["unresolved"] = [];
  for (const x of spans)
    for (const y of spans) {
      if (x.source === y.source) continue;
      // y's days in x's calendar: the days of x that y's coverage touches.
      const [yFirst, yLast] = convertDays([y.first, y.last], y.calendar, x.calendar);
      const from = x.first > yFirst ? x.first : yFirst;
      const to = x.last < yLast ? x.last : yLast;
      if (from > to) continue;
      const claim: Range = [from, to];
      const rx = rank(x.source);
      const ry = rank(y.source);
      if (ry !== null && (rx === null || ry < rx)) {
        // y outranks x. On x's days that y's failing days touch, x counts instead where x is evidenced for the whole
        // day (a source the precedence does not list never stands in for one it lists).
        const yFail = intersect(convertAll(failsOf(y), y.calendar, x.calendar), [claim]);
        let fallback = rx === null ? [] : intersect(yFail, okOf(x));
        if (fallback.length) {
          if (perVisitOf(y)) {
            // y times each visit: its visits inside those days of x are set aside, and only those.
            for (const r of fallback) {
              const [a, b] = dayBounds(r, x.calendar);
              (aside[y.source] ??= []).push({ from: iso(a), to: iso(b) });
            }
          } else {
            // y dates its visits by day: its days that x's fallback days touch are set aside whole, and x counts the
            // rest of those days too where it is evidenced.
            const yDays = intersect(convertAll(fallback, x.calendar, y.calendar), [[y.first, y.last]]);
            (aside[y.source] ??= []).push(...yDays);
            fallback = mergeRanges([...fallback, ...intersect(intersect(convertAll(yDays, y.calendar, x.calendar), okOf(x)), [claim])]);
          }
        }
        (suppressed[x.source] ??= []).push(...subtract([claim], fallback));
        (uncovered[x.source] ??= []).push(...subtract(yFail, fallback));
      } else if (rx === null && ry === null) {
        (suppressed[x.source] ??= []).push(claim);
        if (x.source < y.source) unresolved.push({ from, to, sources: [x.source, y.source] });
      }
    }
  for (const [k, v] of Object.entries(aside)) (suppressed[k] ??= []).push(...v);
  for (const k of Object.keys(suppressed)) {
    const days = mergeRanges(suppressed[k]!.filter((x): x is Range => !isInstants(x)));
    // Instants inside days already suppressed whole add nothing.
    const cal = spans.find((s) => s.source === k)?.calendar;
    const dayIntervals = days.map((d) => dayBounds(d, cal));
    const inst = mergeIntervals(suppressed[k]!.filter(isInstants).map((x): Interval => [Date.parse(x.from), Date.parse(x.to)]));
    const rest = subtractIntervals(inst, dayIntervals);
    suppressed[k] = [...days, ...rest.map(([a, b]): Instants => ({ from: iso(a), to: iso(b) }))];
    if (!suppressed[k]!.length) delete suppressed[k];
  }
  for (const k of Object.keys(uncovered)) {
    uncovered[k] = mergeRanges(uncovered[k]!);
    if (!uncovered[k]!.length) delete uncovered[k];
  }
  return { suppressed, unresolved, uncovered, aside };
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

/** One row of coverage evidence for a site: an interval a source covered completely, or a confirmed outage. */
export interface CoverageEvidence {
  source: string;
  status: "covered" | "outage";
  from: string;
  to: string;
  /** For an outage: why (who confirmed it and what failed). */
  why?: string;
}
/** Per site: the evidenced extent and the intervals inside it no counted source covers. */
export interface SiteCoverageState {
  first: string | null;
  horizon: string | null;
  unknown: Array<{ from: string; to: string; why: string }>;
}

/**
 * Pure: the instants of a site that a counted source covers, from the evidence and the resolution. A source's evidence
 * counts where its visits count: not where it is set aside for a fallback, nor where it is not counted while the
 * source that outranks it is out or unknown. Inside the evidenced extent, whatever is left is unknown, with the
 * outage that explains it where one was recorded. After the latest evidence nothing is known yet (data still
 * arriving); readers clip their interval to it.
 */
export function coverageState(evidence: ReadonlyArray<CoverageEvidence>, spans: ReadonlyArray<SourceSpan>, precedence: ReadonlyArray<string>): SiteCoverageState {
  const detail = resolveSiteDetail(spans, precedence);
  const counted: Interval[] = [];
  const outages: Array<{ i: Interval; why: string }> = [];
  for (const source of new Set(evidence.map((e) => e.source))) {
    const rows = evidence.filter((e) => e.source === source);
    const iv = (e: CoverageEvidence): Interval => [Date.parse(e.from), Date.parse(e.to)];
    const out = rows.filter((e) => e.status === "outage");
    for (const e of out) outages.push({ i: iv(e), why: e.why ?? `${source} outage` });
    const span = spans.find((s) => s.source === source);
    const lost = span ? [...instantsOf(detail.uncovered[source] ?? [], span.calendar), ...instantsOf(detail.aside[source] ?? [], span.calendar)] : [];
    counted.push(...subtractIntervals(rows.filter((e) => e.status === "covered").map(iv), [...out.map(iv), ...lost]));
  }
  const covered = mergeIntervals(counted);
  const extent = mergeIntervals([...covered, ...outages.map((o) => o.i)]);
  if (!extent.length) return { first: null, horizon: null, unknown: [] };
  const first = extent[0]![0];
  const horizon = extent[extent.length - 1]![1];
  const unknown = subtractIntervals([[first, horizon]], covered).map(([a, b]) => {
    const whys = [...new Set(outages.filter((o) => o.i[0] < b && o.i[1] > a).map((o) => o.why))];
    return { from: iso(a), to: iso(b), why: whys.length ? whys.join("; ") : "no analytics source has evidence of coverage" };
  });
  return { first: iso(first), horizon: iso(horizon), unknown };
}

/** Days of a calendar each interval touches (inclusive), and the days it covers whole. */
function daysOfIntervals(xs: ReadonlyArray<Interval>, cal: string | null): { touched: Range[]; whole: (d: string) => boolean } {
  const merged = mergeIntervals(xs);
  const touched: Range[] = [];
  for (const [a, b] of merged) {
    if (isZone(cal)) touched.push([dayIn(a, cal), dayIn(b - 1, cal)]);
    else touched.push([utcDay(new Date(a - MAX_BEHIND_MS)), utcDay(new Date(b - 1 + MAX_AHEAD_MS))]);
  }
  const whole = (d: string) => {
    const [a, b] = dayBounds([d, d], cal);
    return merged.some(([f, t]) => f <= a && t >= b);
  };
  return { touched: mergeRanges(touched), whole };
}

/** Pure: a source's evidenced days on a site in its calendar (ok: covered whole, no outage; out: an outage touches it). */
export function evidencedDays(rows: ReadonlyArray<CoverageEvidence>, cal: string | null): { ok: Range[]; out: Range[]; extent: Range | null } {
  const iv = (e: CoverageEvidence): Interval => [Date.parse(e.from), Date.parse(e.to)];
  const cov = daysOfIntervals(rows.filter((e) => e.status === "covered").map(iv), cal);
  const out = daysOfIntervals(rows.filter((e) => e.status === "outage").map(iv), cal).touched;
  const ok: Range[] = [];
  for (const [f, t] of subtract(cov.touched, out)) for (let d = f; d <= t; d = addDays(d, 1)) if (cov.whole(d)) ok.push([d, d]);
  const all_ = mergeRanges([...cov.touched, ...out]);
  return { ok: mergeRanges(ok), out, extent: all_.length ? [all_[0]![0], all_[all_.length - 1]![1]] : null };
}

/** Bumped when the decision rule changes: a site decided under another rule is decided again. */
export const COVERAGE_RULE = "evidence-v1";

/** The coverage evidence that applies to a site: its own, its read accounts' (sites they reported), and source-wide rows. */
async function loadEvidence(c: pg.PoolClient, site: string): Promise<Array<CoverageEvidence & { site: string | null; accountId: string | null; calendar: string | null; reportingDay: boolean }>> {
  const rows = await all(
    c,
    `select k.source, k.status, k.from_at, k.to_at, k.calendar, k.reporting_day, k.basis, k.site, k.account_id from ov.visit_coverage k
      where k.site = $1
         or (k.site is null and k.account_id is not null and exists (select 1 from ov.visit_source_sites a where a.source = k.source and a.account_id = k.account_id and a.site = $1))
         or (k.site is null and k.account_id is null)
      order by k.from_at, k.id`,
    [site],
  );
  return rows.map((r) => ({
    source: r.source,
    status: r.status,
    from: new Date(r.from_at).toISOString(),
    to: new Date(r.to_at).toISOString(),
    ...(r.status === "outage" ? { why: `${r.source} outage${typeof r.basis?.reason === "string" ? `: ${r.basis.reason}` : ""}` } : {}),
    site: r.site ?? null,
    accountId: r.account_id ?? null,
    calendar: r.calendar ?? null,
    reportingDay: !!r.reporting_day,
  }));
}

const asDays = (xs: ReadonlyArray<Suppression>): Range[] => mergeRanges(xs.map((x) => (isInstants(x) ? [utcDay(new Date(x.from)), utcDay(new Date(Date.parse(x.to) - 1))] : x)));

/**
 * Decide again which visits count on the sites whose visits or coverage evidence changed (and on every site whose
 * recorded precedence or decision rule no longer matches the one in force). Runs in the transaction that stored the
 * visits or the evidence, under the reconciler role. One site is decided by one transaction at a time; whichever runs
 * last sees every committed visit and every piece of evidence, so concurrent readings from two sources never both
 * count.
 */
export async function reconcileVisitSources(c: pg.PoolClient, touched: ReadonlyArray<{ site: string; day: string }>, now: Date, env: "production" | "other"): Promise<{ sites: number; changed: number }> {
  const choices = await loadChoices(c);
  const days = new Map<string, Set<string>>();
  for (const t of touched) {
    if (!days.has(t.site)) days.set(t.site, new Set());
    days.get(t.site)!.add(t.day);
  }
  const full = new Set<string>();
  for (const k of await all(c, `select site, precedence, rule from ov.visit_sites where rule is distinct from $1 or jsonb_array_length(spans) > 1`, [COVERAGE_RULE])) {
    if (k.rule === COVERAGE_RULE && JSON.stringify(k.precedence ?? []) === JSON.stringify(precedenceFor(choices, k.site, now, env))) continue;
    full.add(k.site);
    if (!days.has(k.site)) days.set(k.site, new Set());
  }
  let changed = 0;
  for (const site of [...days.keys()].sort()) {
    await c.query(`select pg_advisory_xact_lock(hashtext('ov.visit_sources'), hashtext($1))`, [site]);
    const prevRow = await one(c, `select suppressed, spans from ov.visit_sites where site = $1`, [site]);
    const prev = prevRow?.suppressed as Record<string, Suppression[]> | undefined;
    const prevCalendar = new Map(((prevRow?.spans ?? []) as SourceSpan[]).filter((x) => "calendar" in x).map((x) => [x.source, x.calendar ?? null]));
    // Each source's days are in its own calendar: a visit's occurred_at holds a UTC instant for sources that time each
    // visit, and the reporting day at 00:00 UTC for a source that reports days (GA4). The zone is read from the reading
    // (or its coverage statement) and kept on the site's record, since raw payloads are pruned after their retention.
    const visitSpans = await all(
      c,
      `select e.source, to_char(min(v.occurred_at at time zone 'UTC'), 'YYYY-MM-DD') as first, to_char(max(v.occurred_at at time zone 'UTC'), 'YYYY-MM-DD') as last,
              max(e.payload -> 'meta' ->> 'reportingTimeZone') as zone, bool_or(coalesce(e.payload -> 'meta' ->> 'reportingDay', '') = 'true') as reporting_day
         from ov.visits v join ov.events_raw e on e.event_id = v.event_id where v.site = $1 group by e.source order by e.source`,
      [site],
    );
    const loaded = await loadEvidence(c, site);
    // A source-wide row (an outage of every site a source measures) applies only where the source measures this site.
    const present = new Set([...visitSpans.map((r) => r.source as string), ...loaded.filter((e) => e.site !== null || e.accountId !== null).map((e) => e.source)]);
    const evidence = loaded.filter((e) => present.has(e.source));
    const spans: SourceSpan[] = [];
    for (const source of [...present].sort()) {
      const v = visitSpans.find((r) => r.source === source);
      const ev = evidence.filter((e) => e.source === source);
      const before = prevCalendar.has(source) ? prevCalendar.get(source)! : undefined;
      const stated = ev.findLast((e) => e.status === "covered");
      const reportingDay = v ? !!v.reporting_day : !!stated?.reportingDay;
      const zone = v && isZone(v.zone) ? v.zone : stated && isZone(stated.calendar) ? stated.calendar : null;
      const calendar = zone ?? (reportingDay ? (isZone(before) && before !== "UTC" ? before : null) : before !== undefined ? before : "UTC");
      const d = evidencedDays(ev, calendar);
      const bounds = [...(v ? [v.first as string, v.last as string] : []), ...(d.extent ?? [])].sort();
      if (!bounds.length) continue;
      spans.push({ source, first: bounds[0]!, last: bounds[bounds.length - 1]!, calendar, ok: d.ok, out: d.out, perVisit: !reportingDay });
    }
    const precedence = precedenceFor(choices, site, now, env);
    const res = resolveSite(spans, precedence);
    const coverage = coverageState(evidence, spans, precedence);
    // The days whose decision may have changed: where a source's suppression changed, and the days visits arrived on.
    const touchedDays = [...days.get(site)!].map((d): Range => [d, d]);
    const affected: Record<string, Range[]> = {};
    for (const s of new Set([...spans.map((x) => x.source), ...Object.keys(prev ?? {})])) {
      const before = prev?.[s] ?? [];
      const after = res.suppressed[s] ?? [];
      let ranges: Range[];
      if (full.has(site)) ranges = asDays([...before, ...after]);
      else {
        const key = (x: Suppression) => JSON.stringify(x);
        const b = new Set(before.map(key));
        const a = new Set(after.map(key));
        const bd = before.filter((x): x is Range => !isInstants(x));
        const ad = after.filter((x): x is Range => !isInstants(x));
        ranges = [...subtract(bd, ad), ...subtract(ad, bd), ...asDays([...before.filter((x) => isInstants(x) && !a.has(key(x))), ...after.filter((x) => isInstants(x) && !b.has(key(x)))])];
      }
      const merged = mergeRanges([...ranges, ...touchedDays]);
      if (merged.length) affected[s] = merged;
    }
    const all_ = Object.values(affected).flat();
    if (all_.length) {
      const lo = dayStart(all_.reduce((m, r) => (r[0] < m ? r[0] : m), all_[0]![0]));
      const hi = dayStart(addDays(all_.reduce((m, r) => (r[1] > m ? r[1] : m), all_[0]![1]), 1));
      // A day range holds days of the source's own calendar, which its visits' occurred_at carries as a UTC date; an
      // instant range holds instants of a source that times each visit.
      const inRanges = (param: string) =>
        `exists (select 1 from jsonb_array_elements(coalesce(${param}::jsonb -> e.source, '[]'::jsonb)) r
                  where case when jsonb_typeof(r) = 'array' then (v.occurred_at at time zone 'UTC')::date between (r->>0)::date and (r->>1)::date
                             else v.occurred_at >= (r->>'from')::timestamptz and v.occurred_at < (r->>'to')::timestamptz end)`;
      const u = await c.query(
        `update ov.visits v set counted = not ${inRanges("$3")}
           from ov.events_raw e
          where e.event_id = v.event_id and v.site = $1 and v.occurred_at >= $4 and v.occurred_at < $5 and ${inRanges("$2")} and v.counted = ${inRanges("$3")}`,
        [site, JSON.stringify(affected), JSON.stringify(res.suppressed), lo, hi],
      );
      changed += u.rowCount ?? 0;
    }
    await c.query(
      `insert into ov.visit_sites (site, spans, precedence, suppressed, unresolved, coverage, rule, decided_at) values ($1, $2, $3, $4, $5, $6, $7, $8)
       on conflict (site) do update set spans = excluded.spans, precedence = excluded.precedence, suppressed = excluded.suppressed, unresolved = excluded.unresolved,
                                        coverage = excluded.coverage, rule = excluded.rule, decided_at = excluded.decided_at`,
      [site, JSON.stringify(spans), precedence, JSON.stringify(res.suppressed), JSON.stringify(res.unresolved), JSON.stringify(coverage), COVERAGE_RULE, now],
    );
  }
  return { sites: days.size, changed };
}

export interface CoverageRecord {
  source: string;
  /** The read account the evidence came from (null: not tied to one account). */
  accountId?: string | null;
  /** The site (null: every site the account, or with no account the source, reports). */
  site?: string | null;
  status: "covered" | "outage";
  from: Date;
  to: Date;
  calendar?: string | null;
  reportingDay?: boolean;
  basis?: Record<string, unknown>;
  recordedBy: string;
  evidenceClass: string;
  now: Date;
}

/**
 * Record coverage evidence (reconciler role). Covered intervals of the same source, account, site and calendar are
 * joined where they meet or overlap; an interval already recorded changes nothing. Returns whether anything changed.
 */
export async function recordCoverage(c: pg.PoolClient, r: CoverageRecord): Promise<boolean> {
  if (!(r.to.getTime() > r.from.getTime())) return false;
  const key = [r.source, r.accountId ?? null, r.site ?? null, r.status, r.calendar ?? null, r.evidenceClass] as const;
  await c.query(`select pg_advisory_xact_lock(hashtext('ov.visit_coverage'), hashtext($1))`, [JSON.stringify(key)]);
  const same = `source = $1 and account_id is not distinct from $2 and site is not distinct from $3 and status = $4 and calendar is not distinct from $5 and evidence_class = $6`;
  const rows = await all(c, `select id, from_at, to_at from ov.visit_coverage where ${same} and from_at <= $8 and to_at >= $7 order by from_at, id`, [...key, r.from, r.to]);
  if (rows.some((x) => new Date(x.from_at) <= r.from && new Date(x.to_at) >= r.to)) return false;
  if (r.status === "covered" && rows.length) {
    const lo = new Date(Math.min(r.from.getTime(), ...rows.map((x) => new Date(x.from_at).getTime())));
    const hi = new Date(Math.max(r.to.getTime(), ...rows.map((x) => new Date(x.to_at).getTime())));
    await c.query(
      `update ov.visit_coverage set from_at = $2, to_at = $3, basis = jsonb_build_object('statements', coalesce((basis->>'statements')::int, 1) + 1, 'last', $4::jsonb), recorded_at = $5 where id = $1`,
      [rows[0].id, lo, hi, r.basis ?? {}, r.now],
    );
    if (rows.length > 1) await c.query(`delete from ov.visit_coverage where id = any($1)`, [rows.slice(1).map((x) => x.id)]);
    return true;
  }
  await c.query(
    `insert into ov.visit_coverage (source, account_id, site, status, from_at, to_at, calendar, reporting_day, basis, recorded_by, recorded_at, evidence_class) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [r.source, r.accountId ?? null, r.site ?? null, r.status, r.from, r.to, r.calendar ?? null, !!r.reportingDay, r.basis ?? {}, r.recordedBy, r.now, r.evidenceClass],
  );
  return true;
}

/**
 * A confirmed outage of a visits source (the tag stopped sending, a property stopped collecting) for an interval, on
 * one site or every site the source measures: recorded with who confirmed it and why, and the affected sites decided
 * again at once. Late confirmations reopen earlier decisions the same way. Never inferred from visit counts.
 */
export async function recordVisitOutage(c: pg.PoolClient, o: { source: string; site?: string | null; accountId?: string | null; from: Date; to: Date; reason: string; confirmedBy: string; evidenceClass: string }, now: Date, env: "production" | "other"): Promise<{ recorded: boolean; sites: number; changed: number }> {
  const recorded = await recordCoverage(c, { source: o.source, accountId: o.accountId ?? null, site: o.site ?? null, status: "outage", from: o.from, to: o.to, basis: { reason: o.reason, confirmedBy: o.confirmedBy }, recordedBy: o.confirmedBy, evidenceClass: o.evidenceClass, now });
  if (!recorded) return { recorded, sites: 0, changed: 0 };
  const sites = o.site
    ? [o.site]
    : (await all(c, `select site from ov.visit_sites where spans @> $1::jsonb union select site from ov.visit_source_sites where source = $2 and ($3::text is null or account_id = $3)`, [JSON.stringify([{ source: o.source }]), o.source, o.accountId ?? null])).map((r) => r.site as string);
  const r = await reconcileVisitSources(c, sites.map((site) => ({ site, day: utcDay(o.from) })), now, env);
  return { recorded, ...r };
}

/** The instants a read's coverage statement proves, no later than the read itself; null when it proves none. */
export function statedInterval(st: CoverageStatement | undefined, now: Date): { from: Date; to: Date; calendar: string | null; reportingDay: boolean } | null {
  if (!st) return null;
  let from: number;
  let to: number;
  let calendar: string | null = "UTC";
  let reportingDay = false;
  if ("days" in st) {
    const [f, t] = st.days;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f) || !/^\d{4}-\d{2}-\d{2}$/.test(t) || f > t) return null;
    calendar = isZone(st.calendar) ? st.calendar : null;
    reportingDay = true;
    // An unrecorded calendar: only the instants inside the days in every zone in use.
    from = calendar ? dayStartIn(f, calendar) : dayStart(f).getTime() + MAX_BEHIND_MS;
    to = calendar ? dayStartIn(addDays(t, 1), calendar) : dayStart(addDays(t, 1)).getTime() - MAX_AHEAD_MS;
  } else {
    from = Date.parse(st.from);
    to = Date.parse(st.to);
  }
  to = Math.min(to, now.getTime());
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return null;
  return { from: new Date(from), to: new Date(to), calendar, reportingDay };
}

const unresolvedReason = (site: string, u: { from: string; sources: string[] }) => `${u.sources.join(" and ")} both report ${site} from ${u.from} and the source precedence ranks neither`;

/**
 * Why visits on a site in [since, until) are not reliable, or null when every instant of it up to the latest evidence
 * is covered by a counted source. With no evidence since `since`'s UTC day the site reads unknown, as it does before
 * its first evidence and across any unknown interval (an outage, or no evidence of coverage).
 */
function windowReason(site: string, cov: Partial<SiteCoverageState> | null | undefined, since: Date, until: Date | null | undefined, day: string): string | null {
  const horizon = cov?.horizon ? Date.parse(cov.horizon) : null;
  if (horizon === null || horizon <= dayStart(day).getTime()) return `no analytics source has reported a visit on ${site} since ${day}`;
  const end = Math.min(until ? until.getTime() : horizon, horizon);
  if (cov!.first && Date.parse(cov!.first) > since.getTime()) return `visits on ${site} are not measured from ${since.toISOString()} to ${cov!.first} (no analytics source covered ${site} yet)`;
  const gap = (cov!.unknown ?? []).find((u) => Date.parse(u.from) < end && Date.parse(u.to) > since.getTime());
  return gap ? `visits on ${site} are not measured from ${gap.from} to ${gap.to} (${gap.why})` : null;
}

/**
 * Per site: null when its visits in [since, until) are measured (until defaults to open-ended), else why they read
 * unknown, even while another site's source is healthy: missing data is never zero.
 */
export async function siteCoverage(c: pg.PoolClient, sites: ReadonlyArray<string>, since: Date, until?: Date | null): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  if (!sites.length) return out;
  const day = utcDay(since);
  const rows = await all(c, `select s.site, x.coverage, x.unresolved from unnest($1::text[]) s(site) left join ov.visit_sites x on x.site = s.site`, [[...new Set(sites)]]);
  for (const r of rows) {
    const open = ((r.unresolved ?? []) as SiteResolution["unresolved"]).find((u) => u.to >= day);
    out.set(r.site, windowReason(r.site, r.coverage, since, until, day) ?? (open ? unresolvedReason(r.site, open) : null));
  }
  return out;
}

/** Per destination group, for visits in (start, end]: null when measured, else why its visits read unknown. */
export async function groupCoverage(c: pg.PoolClient, start: Date, end: Date): Promise<Record<DestinationGroup, string | null>> {
  const day = utcDay(start);
  const groups: DestinationGroup[] = ["legiit_com", "legiit_leads", "other"];
  const rows = await all(c, `select site, coverage, unresolved from ov.visit_sites order by site`);
  const out = {} as Record<DestinationGroup, string | null>;
  for (const g of groups) {
    // The group's sites with evidence in the period; each must be covered across it (a site no source covers any
    // more reads as before its evidence ended, and the group stays measured by the others only while one is).
    const sites = rows.filter((r) => destinationGroup(`https://${r.site}/`) === g && r.coverage?.horizon && Date.parse(r.coverage.horizon) > dayStart(day).getTime());
    if (!sites.length) {
      out[g] = `no analytics source has reported a visit to this destination since ${day}`;
      continue;
    }
    out[g] = sites.map((r) => windowReason(r.site, r.coverage, start, end, day)).find((x) => x !== null) ?? null;
  }
  for (const r of rows) {
    const open = ((r.unresolved ?? []) as SiteResolution["unresolved"]).find((u) => u.to >= day && u.from <= utcDay(end));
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
