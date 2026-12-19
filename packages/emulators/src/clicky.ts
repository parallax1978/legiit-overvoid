/**
 * Clicky Analytics API emulator (stats API v4, visitors-list), built from the documentation on clicky.com/help/api
 * (read 2026-12-19; see src/providers/clicky/adapter.ts SOURCES). It implements what the documentation states:
 * - GET or POST /api/stats/4 with site_id and sitekey on every request; type=visitors-list; output=json.
 * - date: today, yesterday, X-days-ago, last-X-days (including today), YYYY-MM-DD or YYYY-MM-DD,YYYY-MM-DD in the
 *   site's time zone; an invalid range or one over 31 days silently becomes "today".
 * - limit 1–1,000 ("all" up to 5,000, but visitors-list is capped at 1,000 per request), default 50; page >= 1
 *   ("limit=100&page=2 will return results 101 - 200"); results newest first.
 * - visitor-details restricts the fields returned to the names listed.
 * - Free accounts: last 30 days of history and 100 results per request.
 * unconfirmed (no JSON sample in the documentation): the response is an array of `{type, dates:[{date, items}]}` with
 * string values, errors are `[{"error":"..."}]` with HTTP 200, and a free account's page numbering follows the capped
 * page size.
 */
import { json, type EmulatedRequest, type EmulatedResponse } from "./router";

export interface ClickySessionRecord {
  siteId: string;
  sessionId: string;
  time: number; // unix seconds
  landingPage: string;
  timeTotal: number; // seconds
  actions: number;
  ipAddress?: string;
}

export interface ClickyEmulator {
  host: string;
  handle: (req: EmulatedRequest) => EmulatedResponse;
  /** site_id -> sitekey */
  sites: Map<string, string>;
  sessions: ClickySessionRecord[];
  addSite(siteId: string, sitekey: string): void;
  seed(s: ClickySessionRecord): ClickySessionRecord;
  plan: "free" | "premium";
  /** The site's time zone (IANA) for date parameters. */
  timeZone: string;
}

function dateIn(tz: string, d: Date): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
const addDays = (ymd: string, n: number): string => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const isYmd = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

export function createClickyEmulator(opts: { now: () => Date; host?: string }): ClickyEmulator {
  const host = opts.host ?? "clicky.emulator.local";
  const sites = new Map<string, string>();
  const sessions: ClickySessionRecord[] = [];
  const emu: ClickyEmulator = {
    host, sites, sessions, plan: "premium", timeZone: "UTC",
    addSite: (siteId, sitekey) => void sites.set(siteId, sitekey),
    seed(s) {
      sessions.push(s);
      return s;
    },
    handle: (req) => handle(req),
  };

  /** [start, end] dates for a date parameter; invalid or over 31 days -> today. */
  function range(param: string | null): [string, string] {
    const today = dateIn(emu.timeZone, opts.now());
    const v = param ?? "today";
    let r: [string, string] | null = null;
    if (v === "today") r = [today, today];
    else if (v === "yesterday") r = [addDays(today, -1), addDays(today, -1)];
    else if (/^\d+-days-ago$/.test(v)) {
      const d = addDays(today, -Number(v.split("-")[0]));
      r = [d, d];
    } else if (/^last-\d+-days$/.test(v)) r = [addDays(today, -(Number(v.split("-")[1]) - 1)), today];
    else if (isYmd(v)) r = [v, v];
    else if (/^\d{4}-\d{2}-\d{2},\d{4}-\d{2}-\d{2}$/.test(v)) {
      const [a, b] = v.split(",") as [string, string];
      if (isYmd(a) && isYmd(b)) r = [a, b];
    }
    if (!r || r[0] > r[1] || daysBetween(r[0], r[1]) + 1 > 31) return [today, today];
    return r;
  }

  function handle(req: EmulatedRequest): EmulatedResponse {
    if (req.url.pathname !== "/api/stats/4" || (req.method !== "GET" && req.method !== "POST")) return json(404, { error: "emulator: no route" });
    const p = new Map<string, string>(req.url.searchParams);
    if (req.method === "POST" && req.body && typeof req.body === "object") for (const [k, v] of Object.entries(req.body as Record<string, unknown>)) p.set(k, String(v));
    const siteId = p.get("site_id") ?? "";
    if (!sites.has(siteId) || sites.get(siteId) !== p.get("sitekey")) return json(200, [{ error: "Invalid site_id or sitekey" }]);
    const type = p.get("type");
    if (type !== "visitors-list") return json(200, [{ error: type ? `emulator: type ${type} is not modelled` : "You must specify a type" }]);
    if (p.get("output") !== "json") return json(200, "<error>emulator models output=json only</error>");

    const [start, end] = range(p.get("date") ?? null);
    const today = dateIn(emu.timeZone, opts.now());
    const historyStart = emu.plan === "free" ? addDays(today, -29) : null;
    const rawLimit = p.get("limit") ?? "50";
    let limit = rawLimit === "all" ? 5_000 : Math.max(1, Math.min(1_000, Number(rawLimit) || 50));
    limit = Math.min(limit, 1_000, emu.plan === "free" ? 100 : 1_000);
    const page = Math.max(1, Number(p.get("page") ?? "1") || 1);
    const rows = sessions
      .filter((s) => s.siteId === siteId)
      .map((s) => ({ s, date: dateIn(emu.timeZone, new Date(s.time * 1000)) }))
      .filter(({ date }) => date >= start && date <= end && (!historyStart || date >= historyStart))
      .sort((a, b) => b.s.time - a.s.time);
    const slice = rows.slice((page - 1) * limit, page * limit);
    const details = p.get("visitor-details")?.split(",").filter(Boolean) ?? null;
    const full = (s: ClickySessionRecord): Record<string, string> => ({ time: String(s.time), session_id: s.sessionId, landing_page: s.landingPage, time_total: String(s.timeTotal), actions: String(s.actions), ip_address: s.ipAddress ?? "192.0.2.1" });
    const pick = (o: Record<string, string>) => (details ? Object.fromEntries(Object.entries(o).filter(([k]) => details.includes(k))) : o);
    const byDate = new Map<string, Array<Record<string, string>>>();
    for (const { s, date } of slice) byDate.set(date, [...(byDate.get(date) ?? []), pick(full(s))]);
    return json(200, [{ type: "visitors-list", dates: [...byDate.entries()].map(([date, items]) => ({ date, items })) }]);
  }

  return emu;
}
