/**
 * Matomo Reporting API adapter. Read only, against Legiit's existing Matomo installation: nothing here creates a
 * site, a goal, a segment, a user or a tracking script. Written against Matomo's own documentation
 * (developer.matomo.org, read 2026-12-25; every page used is in SOURCES) and tested against an emulator built from
 * that documentation. The first request to the real installation is the check the owner runs when connecting.
 *
 * Request (API documentation): POST <address>/index.php with a form body carrying module=API, method=<Module.method>,
 * format=json, the method's parameters and token_auth. "For best security it is recommended to create tokens that are
 * only valid for POST requests and make your API calls using the POST method with the token_auth in the body of the
 * request." Nothing is ever put in the URL, so the token cannot reach a server log, and a redirect is never followed
 * (a redirect could carry the body, and the token, to another address).
 *
 * Errors: Matomo reports an error as the JSON body {"result":"error","message":"..."}, and the HTTP status is not a
 * reliable signal (the body can arrive with HTTP 200). Every body is inspected. A rejected token is never retried
 * here: failed attempts count towards Matomo's brute-force lockout.
 *
 * Aggregated reports only. Live.getLastVisitsDetails is never called: it returns visit-level personal data (IP
 * address, visitor id, location). No visitor identifier is requested, stored or logged.
 *
 * What the one read does (matomo.visits.read, readKind "visits"), each day in the site's own time zone:
 * - Site traffic: VisitsSummary.get (nb_visits) and VisitFrequency.get (nb_visits_new, nb_visits_returning).
 * - Visits attributable to Overvoid: Actions.getEntryPageUrls with the segment entryPageUrl=@ov_c%3D ("Entry Page
 *   URL" contains "ov_c="), one row per landing address that carries Overvoid's own marker, with entry_nb_visits.
 *   A row is used only when its address really carries ov_c; nothing else is ever attributed to Overvoid. The same
 *   report with ";visitDuration>10" says how many of those visits lasted longer than ten seconds (the one criterion of
 *   the qualified-visit definition Matomo can apply itself), and with ";visitorType==new" how many were first visits.
 * - Goals and ecommerce: Goals.get per goal and for idGoal=ecommerceOrder, for the whole site, for Overvoid's visits
 *   and, where Overvoid's visits converted, per piece of work. Whether a goal may count as a result is decided by
 *   application code when the row is stored (src/measurement/goal-days.ts), never here.
 *
 * One visit is one ledger row, as for GA4: a marked visit carries its landing address; every other visit of the day
 * carries only the site, so the day's rows add up to Matomo's nb_visits and no visit is counted twice within Matomo.
 * Matomo becomes evidence for a day (a coverage statement) only once it is verified to tell Overvoid's visits apart:
 * the marker and engagement segments answer, Matomo's settings do not strip ov_c from page addresses, and a read has
 * seen at least one landing address that carries ov_c (so the marker is known to survive the site's own tracking
 * code). Until then the read states no coverage and the visit ledger's existing fall-back rules keep counting from
 * the other sources, so a visit they attributed to a piece of work is never replaced by a row that cannot say so.
 * When the segments cannot be read at all, or the settings strip ov_c, no visit row is written either: the rows
 * could not say which visits were Overvoid's.
 *
 * Left open by the documentation and handled as unknown, never as zero: whether segmented reports are processed on
 * request (an error on a segmented call means unknown), whether the MarketingCampaignsReporting plugin is installed
 * (asked with API.isPluginActivated), the JSON field lists (every field is read defensively and coerced), and request
 * limits for a self-hosted installation (none is documented; a 429 is honoured).
 */
import type { FailureInfo } from "../../core/recovery";
import { LATE_DATA_DAYS } from "../ga4/adapter";
import { MATOMO_HOSTNAME } from "./host";
import { failureOf, missingCredential, redact, request, sha256Hex, type HttpResult } from "../http";
import type { DiscoveryItem, OperationSpec, ProviderAdapter, ProviderContext, ReadResult, Restriction } from "../types";

const READ_AT = "2026-12-25";
const REF = "https://developer.matomo.org/api-reference";
export const SOURCES = {
  /** Request format, standard parameters, token_auth in the POST body, bulk requests, the error schema. */
  api: `${REF}/api`,
  segmentation: `${REF}/reporting-api-segmentation`,
  apiModule: `${REF}/api/api`,
  sitesManager: `${REF}/api/sites-manager`,
  visitsSummary: `${REF}/api/visits-summary`,
  visitFrequency: `${REF}/api/visit-frequency`,
  actions: `${REF}/api/actions`,
  goals: `${REF}/api/goals`,
  campaigns: `${REF}/api/marketing-campaigns-reporting`,
} as const;
const src = (url: string) => ({ url, readAt: READ_AT });

export const OP_VISITS = "matomo.visits.read";
const HOST = "matomo";
const PATH = "/index.php";
/** The first read goes back as far as the GA4 first read does, and the same trailing days are read again. */
export const FIRST_READ_DAYS = LATE_DATA_DAYS;
/** The qualified-visit definition's "lasts longer than 10 seconds" (QUALIFIED_VISIT_V1.rule.engagedSecondsOver, src/db/bootstrap.ts). */
export const ENGAGED_SECONDS_OVER = 10;
/** Overvoid's own marker in a landing address: ov_c=<work order id> (src/engine/pipeline/produce.ts). */
const MARKER_PARAM = "ov_c";
const enc = encodeURIComponent;
/** "The segment value (located after the segment operator) must be URL encoded before being sent to Matomo". */
export const SEGMENT_MARKER = `entryPageUrl=@${enc(`${MARKER_PARAM}=`)}`;
export const SEGMENT_ENGAGED = `${SEGMENT_MARKER};visitDuration>${ENGAGED_SECONDS_OVER}`;
export const SEGMENT_NEW = `${SEGMENT_MARKER};visitorType==new`;
export const SEGMENT_SOURCE = "campaignSource==overvoid";
export const CAMPAIGN_PLUGIN = "MarketingCampaignsReporting";
/** Rows asked for per page of a table report ("By default, only the top 100 rows are returned"). */
export const PAGE_ROWS = 500;
/** Calls sent in one API.getBulkRequest. Matomo documents no maximum; this keeps one request small. */
const BULK_MAX = 20;
/**
 * Unmarked visits written per read. A labelled engineering assumption, not a provider fact: the visits job has 300
 * seconds, each visit is two statements, and at 5 ms a visit 25,000 take about two minutes. Days left over are read
 * next time (the cursor keeps the place). Tune from the job's observed duration.
 */
export const MAX_UNMARKED_PER_READ = 25_000;
/** Per-piece goal calls per read; pieces beyond it are reported as not read, never as zero. */
const MAX_PIECE_CALLS = 60;

const R_READ: Restriction = {
  summary: "Reading a site's own aggregated reports through Matomo's official Reporting API is allowed for a user with at least view access to that site.",
  automated: "allowed",
  conditions: [
    "An auth token created by a Matomo user who has view access to the Legiit site (a view-only user is recommended: a token carries its user's permissions).",
    "The token is sent only in the body of a POST request, never in a URL.",
    "Aggregated reports only: no visit-level data (the Live API is not used).",
    "Segmented reports need Matomo to process segments on request, or the segments to be saved in Matomo for pre-processing.",
  ],
  sources: [src(SOURCES.api), src(SOURCES.segmentation)],
};

export const MATOMO_OPERATIONS: OperationSpec[] = [
  {
    id: OP_VISITS, provider: "matomo", channel: "analytics", title: "Site visits by day, visits through Overvoid's links by landing address, goals and orders (visit ledger)", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "visits",
    restriction: R_READ,
    endpoint: { method: "POST", url: `https://${MATOMO_HOSTNAME}/index.php`, docs: SOURCES.api },
    limits: { note: "Matomo's API documentation states no request limit for a self-hosted installation; a 429 is honoured with its Retry-After. Table reports return the top 100 rows unless filter_limit is sent. A read makes a handful of requests (several calls each, through API.getBulkRequest) and runs with the visits schedule.", source: src(SOURCES.api) },
  },
];

/** What the last read learned about the installation and the site. Stored in the read cursor; no secret, no visitor data. */
export interface MatomoFacts {
  readAt: string;
  siteId: string;
  version: string | null;
  siteName: string | null;
  mainUrl: string | null;
  /** The host unmarked visits are placed on (the site's main address). */
  host: string | null;
  /** Every host the Matomo site records, where Matomo lists them. */
  hosts: string[];
  timeZone: string | null;
  currency: string | null;
  ecommerce: boolean | null;
  /** Matomo's excluded-parameter lists (the site's, the global one) name ov_c. null: the lists could not be read. */
  excludesMarker: boolean | null;
  goals: Array<{ id: string; name: string }> | null;
  goalsWhy: string | null;
  campaignPlugin: boolean | null;
  window: [string, string] | null;
  marker: { state: "ok"; visits: number; pieces: number } | { state: "unknown"; why: string };
  engaged: { state: "ok" } | { state: "unknown"; why: string };
  newReturning: { state: "ok" } | { state: "unknown"; why: string };
  /** With the campaign plugin: visits in the window whose campaign source is "overvoid". null: not read. */
  sourceVisits: number | null;
  piecesNotRead: number;
  /**
   * A read has seen a landing address that carries ov_c, so Matomo is known to keep the marker on this site. Stays
   * true once set. Until then Matomo states no coverage: "no visit through a link" cannot be told from "marker lost".
   */
  markerSeen: boolean;
  /** Whether this read stated coverage (Matomo counted as evidence for its days). */
  covered: boolean;
  /** Days of the window still waiting because of the per-read bound. */
  backlogDays: number;
  /**
   * The first of the newest days whose site totals were left to another source in this read, because Matomo is not
   * yet known to see Overvoid's links; null when nothing was held back.
   */
  heldFrom?: string | null;
}

interface Cursor {
  lastCompleteDate?: string;
  /** Unmarked visits already written per day, as [new, returning, unknown]: only the rest is sent again. */
  written?: Record<string, [number, number, number]>;
  facts?: MatomoFacts;
}

/** The facts the last read stored in a cursor value, or null. */
export function factsOf(cursor: unknown): MatomoFacts | null {
  const f = (cursor as Cursor | null)?.facts;
  return f && typeof f === "object" && typeof f.readAt === "string" && typeof f.siteId === "string" ? f : null;
}

type Call = Record<string, string>;
type Outcome = { ok: true; data: any } | { ok: false; message: string };

const fail = (f: FailureInfo) => Object.assign(new Error(`matomo read failed: ${f.class}: ${f.message}`), { failure: f });
/** Remove the token itself, and anything else that looks like a credential, from a message. */
const clean = (s: string, token: string) => redact(token ? s.split(token).join("[redacted]") : s).slice(0, 300);

const num = (x: unknown): number | null => {
  const n = typeof x === "number" ? x : typeof x === "string" && x.trim() !== "" ? Number(x) : NaN;
  return Number.isFinite(n) ? n : null;
};
const count = (x: unknown): number | null => {
  const n = num(x);
  return n === null || n < 0 ? null : Math.floor(n);
};
const isYmd = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
const addDays = (ymd: string, n: number): string => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
function dateIn(tz: string, d: Date): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
function isZone(tz: unknown): tz is string {
  if (typeof tz !== "string" || !tz) return false;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: tz }).resolvedOptions().timeZone.length > 0;
  } catch {
    return false;
  }
}
const hostOf = (url: unknown): string | null => {
  try {
    const u = new URL(String(url));
    return u.protocol === "https:" || u.protocol === "http:" ? u.hostname.toLowerCase().replace(/^www\./, "") : null;
  } catch {
    return null;
  }
};

/** Matomo's error envelope, whatever the HTTP status. */
const errorOf = (body: any): string | null => (body && typeof body === "object" && !Array.isArray(body) && body.result === "error" ? String(body.message ?? "error") : null);
const isAuthMessage = (m: string) => /unable to authenticate|invalid or expired|token_auth|must be logged in/i.test(m);

function classifyError(message: string, status: number): FailureInfo {
  const m = message.slice(0, 300);
  if (isAuthMessage(m)) return { class: "auth_expired", message: `Matomo did not accept the token: ${m}`, status };
  if (/requires '?\w+'? access|can't access this resource|not authori[sz]ed|no access/i.test(m)) return { class: "hard_refusal", message: `the token's user cannot view this site in Matomo (or the site ID is wrong): ${m}`, status };
  if (/too many requests|rate limit/i.test(m)) return { class: "rate_limited", message: `Matomo rate limit: ${m}`, status };
  if (/website .* (not found|does not exist)|unexpected website/i.test(m)) return { class: "not_found", message: `Matomo has no site with this ID: ${m}`, status };
  if (/method .* (not available|does not exist)|plugin .* (not activated|not enabled|is deactivated)/i.test(m)) return { class: "setup_required", message: `this Matomo does not offer the report: ${m}`, status };
  return { class: "hard_refusal", message: `Matomo error: ${m}`, status };
}

/** One POST to Matomo. Everything, the token included, goes in the body. Returns the parsed JSON, or throws a classified failure. */
async function post(ctx: ProviderContext, token: string, form: Record<string, string>): Promise<any> {
  const r: HttpResult = await request(ctx, { hostKey: HOST, path: PATH, method: "POST", form: { module: "API", format: "json", ...form, token_auth: token }, redirect: "manual" });
  if (r.kind === "transport") throw fail(failureOf(ctx, r));
  if (r.status >= 300 && r.status < 400) throw fail({ class: "hard_refusal", message: `Matomo answered with a redirect (HTTP ${r.status}). Overvoid does not follow it, so the token is never sent to another address. Check the Matomo address.`, status: r.status });
  const err = errorOf(r.body);
  if (err && r.status !== 429) throw fail({ ...classifyError(clean(err, token), r.status) });
  if (r.status < 200 || r.status >= 300) {
    const f = failureOf(ctx, r);
    throw fail({ ...f, message: clean(f.message, token) });
  }
  if (r.body === null || typeof r.body !== "object") throw fail({ class: "hard_refusal", message: "the address answered, but not with Matomo's JSON. Check the Matomo address.", status: r.status });
  return r.body;
}

/** Several API calls in as few requests as possible (API.getBulkRequest): one outcome per call, errors per call. */
async function bulk(ctx: ProviderContext, token: string, calls: Call[], usage: { reads: number }): Promise<Outcome[]> {
  const out: Outcome[] = [];
  for (let i = 0; i < calls.length; i += BULK_MAX) {
    const chunk = calls.slice(i, i + BULK_MAX);
    const form: Record<string, string> = { method: "API.getBulkRequest" };
    chunk.forEach((c, j) => (form[`urls[${j}]`] = new URLSearchParams(c).toString()));
    usage.reads++;
    const body = await post(ctx, token, form);
    if (!Array.isArray(body) || body.length !== chunk.length) throw fail({ class: "hard_refusal", message: "Matomo's answer to a bulk request did not hold one result per call" });
    for (const b of body) {
      const e = errorOf(b);
      // A token problem is the same for every call: stop at once instead of asking again with a rejected token.
      if (e && isAuthMessage(e)) throw fail(classifyError(clean(e, token), 200));
      out.push(e ? { ok: false, message: clean(e, token) } : { ok: true, data: b });
    }
  }
  return out;
}

/** A report asked for several days comes back keyed by date; a single day comes back bare. */
function byDay(data: any, from: string, to: string): Map<string, any> {
  const out = new Map<string, any>();
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const keys = Object.keys(data);
    if (keys.length && keys.every(isYmd)) {
      for (const k of keys) out.set(k, data[k]);
      return out;
    }
  }
  if (from === to) out.set(from, data);
  return out;
}
const fields = (v: any): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const rowsOf = (v: any): any[] => (Array.isArray(v) ? v : []);

/** The work order id a landing address carries in ov_c, or null. Only an absolute http(s) address counts. */
export function markerOf(url: unknown): string | null {
  if (typeof url !== "string" || !url) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    const id = u.searchParams.get(MARKER_PARAM);
    return id && /^[A-Za-z0-9_-]{1,80}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

/** Whether an excluded-parameter list (comma separated names, or /regular expressions/) names ov_c. */
function listExcludesMarker(list: unknown): boolean {
  const entries = Array.isArray(list) ? list.map(String) : typeof list === "string" ? list.split(",") : [];
  return entries.some((raw) => {
    const e = raw.trim();
    if (!e) return false;
    const re = /^\/(.+)\/([a-z]*)$/i.exec(e);
    if (re) {
      try {
        return new RegExp(re[1]!, "i").test(MARKER_PARAM);
      } catch {
        return false;
      }
    }
    return e.toLowerCase() === MARKER_PARAM;
  });
}

export type SiteFacts = Pick<MatomoFacts, "siteId" | "version" | "siteName" | "mainUrl" | "host" | "hosts" | "timeZone" | "currency" | "ecommerce" | "excludesMarker" | "goals" | "goalsWhy" | "campaignPlugin">;

/** Version, the site (which proves the token can view it), its goals and whether the campaign plugin is active. */
async function siteFacts(ctx: ProviderContext, token: string, idSite: string, usage: { reads: number }): Promise<SiteFacts> {
  const [ver, site, goals, plugin, urls, globalExcluded] = (await bulk(ctx, token, [
    { method: "API.getMatomoVersion" },
    { method: "SitesManager.getSiteFromId", idSite },
    { method: "Goals.getGoals", idSite, filter_limit: "-1" },
    { method: "API.isPluginActivated", pluginName: CAMPAIGN_PLUGIN },
    { method: "SitesManager.getSiteUrlsFromId", idSite },
    { method: "SitesManager.getExcludedQueryParametersGlobal" },
  ], usage)) as [Outcome, Outcome, Outcome, Outcome, Outcome, Outcome];
  if (!site.ok) throw fail(classifyError(site.message, 200));
  // Older versions answer with a one-element array.
  const s = fields(Array.isArray(site.data) ? site.data[0] : site.data);
  if (s.idsite === undefined || String(s.idsite) !== idSite) throw fail({ class: "not_found", message: `Matomo returned no site with ID ${idSite}` });
  const mainUrl = typeof s.main_url === "string" && s.main_url ? s.main_url : null;
  const host = hostOf(mainUrl);
  const hosts = [...new Set([host, ...(urls.ok ? rowsOf(urls.data).map(hostOf) : [])].filter((h): h is string => !!h))];
  const eco = num(s.ecommerce);
  const goalList = goals.ok
    ? (Array.isArray(goals.data) ? goals.data : Object.values(fields(goals.data)))
        .map((g) => fields(g))
        .filter((g) => g.idgoal !== undefined && num(g.deleted) !== 1)
        .map((g) => ({ id: String(g.idgoal), name: String(g.name ?? "").slice(0, 200) }))
        .filter((g) => /^\d+$/.test(g.id))
    : null;
  const siteList = typeof s.excluded_parameters === "string" ? s.excluded_parameters : null;
  const globalList = globalExcluded.ok ? (typeof globalExcluded.data === "string" ? globalExcluded.data : typeof fields(globalExcluded.data).value === "string" ? String(fields(globalExcluded.data).value) : null) : null;
  return {
    siteId: idSite,
    version: ver.ok && typeof fields(ver.data).value === "string" ? String(fields(ver.data).value).slice(0, 40) : null,
    siteName: typeof s.name === "string" ? s.name.slice(0, 200) : null,
    mainUrl,
    host,
    hosts,
    timeZone: isZone(s.timezone) ? s.timezone : null,
    currency: typeof s.currency === "string" && /^[A-Z]{3}$/.test(s.currency) ? s.currency : null,
    ecommerce: eco === null ? null : eco === 1,
    excludesMarker: siteList === null && globalList === null ? null : listExcludesMarker(siteList ?? "") || listExcludesMarker(globalList ?? ""),
    goals: goalList,
    goalsWhy: goals.ok ? null : goals.message,
    campaignPlugin: plugin.ok ? fields(plugin.data).value === true || plugin.data === true : null,
  };
}

interface MarkerRow { n: number; engaged: number | null; fresh: number | null }

/** Landing addresses that carry ov_c, per day, with how many visits started there (paged). */
async function markerRows(ctx: ProviderContext, token: string, idSite: string, from: string, to: string, usage: { reads: number }): Promise<{ rows: Map<string, Map<string, MarkerRow>>; marker: string | null; engaged: string | null; fresh: string | null }> {
  const rows = new Map<string, Map<string, MarkerRow>>();
  const why: Record<"n" | "engaged" | "fresh", string | null> = { n: null, engaged: null, fresh: null };
  const segments: Array<{ key: "n" | "engaged" | "fresh"; segment: string }> = [{ key: "n", segment: SEGMENT_MARKER }, { key: "engaged", segment: SEGMENT_ENGAGED }, { key: "fresh", segment: SEGMENT_NEW }];
  let active = segments;
  const seen = { engaged: new Set<string>(), fresh: new Set<string>() };
  for (let offset = 0; active.length; offset += PAGE_ROWS) {
    const res = await bulk(ctx, token, active.map(({ segment }) => ({ method: "Actions.getEntryPageUrls", idSite, period: "day", date: `${from},${to}`, segment, flat: "1", format_metrics: "0", filter_limit: String(PAGE_ROWS), filter_offset: String(offset), filter_sort_column: "label", filter_sort_order: "asc" })), usage);
    const next: typeof active = [];
    active.forEach((a, i) => {
      const r = res[i]!;
      if (!r.ok) {
        why[a.key] = r.message;
        return;
      }
      let full = false;
      for (const [day, table] of byDay(r.data, from, to)) {
        const list = rowsOf(table);
        if (list.length >= PAGE_ROWS) full = true;
        for (const row of list) {
          const url = typeof row?.url === "string" ? row.url : null;
          const visits = count(row?.entry_nb_visits);
          // Only an address that really carries Overvoid's marker is ever attributed.
          if (!url || !markerOf(url) || !visits) continue;
          const perDay = rows.get(day) ?? new Map<string, MarkerRow>();
          rows.set(day, perDay);
          const m = perDay.get(url) ?? { n: 0, engaged: null, fresh: null };
          perDay.set(url, m);
          if (a.key === "n") m.n = Math.max(m.n, visits);
          else {
            m[a.key] = Math.max(m[a.key] ?? 0, visits);
            seen[a.key].add(`${day} ${url}`);
          }
        }
      }
      if (full) next.push(a);
    });
    // Without the marker report nothing can be attributed: the refinements are not asked for further.
    if (why.n) break;
    active = next;
  }
  for (const [day, perDay] of rows)
    for (const [url, m] of perDay) {
      if (!m.n) {
        perDay.delete(url); // listed by a refinement only: the marker report is the count
        continue;
      }
      // An address a refinement did not list had no such visit (the refinement answered); an unanswered one is unknown.
      m.engaged = why.engaged ? null : Math.min(m.n, seen.engaged.has(`${day} ${url}`) ? (m.engaged ?? 0) : 0);
      m.fresh = why.fresh ? null : Math.min(m.n, seen.fresh.has(`${day} ${url}`) ? (m.fresh ?? 0) : 0);
    }
  return { rows, marker: why.n, engaged: why.engaged, fresh: why.fresh };
}

/**
 * What the connection check found, as the sentence the Accounts screen shows. `segmentError` is Matomo's answer when
 * it did not process the segmented report; null when it did.
 */
export function describeCheck(s: SiteFacts, segmentError: string | null): string {
  const marker = s.excludesMarker
    ? "Matomo's excluded-parameter list removes ov_c from page addresses, so Overvoid's links cannot be told apart yet"
    : segmentError === null
      ? "Overvoid's link marker can be read"
      : `Matomo did not answer the segmented report Overvoid uses to find its own links (${segmentError.replace(/[()]/g, " ").slice(0, 160)}), so visits cannot be attributed yet`;
  const parts = [
    `Matomo ${s.version ?? "version not reported"}`,
    `site ${s.siteName ? `"${s.siteName.replace(/"/g, "'")}"` : s.siteId}${s.host ? ` (${s.host})` : ""}`,
    `time zone ${s.timeZone ?? "not reported"}`,
    `currency ${s.currency ?? "not reported"}`,
    s.ecommerce === null ? "ecommerce not reported" : s.ecommerce ? "ecommerce on" : "ecommerce off",
    s.goals ? `${s.goals.length} goal${s.goals.length === 1 ? "" : "s"}` : "goals could not be listed",
    s.campaignPlugin === null ? "campaign plugin not reported" : s.campaignPlugin ? "campaign plugin on" : "campaign plugin off",
  ];
  return `${parts.join(", ")}. ${marker}.`;
}

/** What a stored check sentence says (the inverse of describeCheck), or null when it is not one. Unsaid stays null. */
export interface CheckFacts {
  ecommerce: boolean | null;
  goals: number | null;
  campaignPlugin: boolean | null;
  excludesMarker: boolean;
  /** null: the segmented report answered. Otherwise Matomo's reason for not answering. */
  segmentError: string | null;
}
export function readCheck(detail: unknown): CheckFacts | null {
  if (typeof detail !== "string") return null;
  // The site's name is the owner's own text: it is taken out before anything is read from the sentence.
  const t = detail.replace(/site "[^"]*"/, "site");
  const eco = /\becommerce (on|off|not reported)\b/.exec(t);
  if (!eco || !/\bMatomo \S/.test(t)) return null;
  const goals = /, (\d+) goals?\b/.exec(t);
  const plugin = /\bcampaign plugin (on|off|not reported)\b/.exec(t);
  const seg = /did not answer the segmented report Overvoid uses to find its own links \(([^)]*)\)/.exec(t);
  return {
    ecommerce: eco[1] === "on" ? true : eco[1] === "off" ? false : null,
    goals: goals ? Number(goals[1]) : null,
    campaignPlugin: plugin?.[1] === "on" ? true : plugin?.[1] === "off" ? false : null,
    excludesMarker: /removes ov_c from page addresses/.test(t),
    segmentError: seg ? seg[1]!.trim() : null,
  };
}

const goalItem = (site: string, day: string, scope: "site" | "overvoid" | "work", campaignId: string | null, goal: { id: string; name: string }, v: any, currency: string | null, tz: string): DiscoveryItem => {
  const f = fields(v);
  const ecommerce = goal.id === "ecommerceOrder";
  return {
    externalId: `matomo:${site}:${day}:goal:${scope}:${campaignId ?? ""}:${goal.id}`,
    observedAt: `${day}T00:00:00.000Z`,
    url: "",
    text: goal.name,
    kind: "goal_day",
    author: null,
    // An archived day with nothing to report comes back empty: no conversions, not an unknown.
    meta: { source: "matomo", day, scope, campaignId, goal: goal.id, goalName: goal.name, ecommerce, conversions: count(f.nb_conversions) ?? 0, visitsConverted: count(f.nb_visits_converted) ?? 0, revenue: num(f.revenue) ?? 0, currency, reportingTimeZone: tz },
  };
};

export const matomoAdapter: ProviderAdapter = {
  id: "matomo",
  hostKeys: [HOST],
  operations: MATOMO_OPERATIONS,
  // Matomo counts a rejected token towards its brute-force lockout, so a refused token is never sent again by a
  // scheduled job: the read waits until a person replaces the token or their own check passes.
  refusedCredential: { fix: "Create a new token in Matomo and replace it on the Matomo card under Accounts. If the token should still work, press Check now there: once that check passes, reading resumes at the next scheduled check." },

  async execute() {
    return { outcome: "failed", failure: { class: "policy_denial", message: "read-only" } };
  },

  async reconcile() {
    return { state: "unknown", evidence: {} };
  },

  async read(ctx, input): Promise<ReadResult> {
    if (input.operation !== OP_VISITS) throw new Error(`matomo: unknown read operation ${input.operation}`);
    const idSite = input.externalAccountId?.trim() ?? "";
    if (!/^\d{1,9}$/.test(idSite)) throw fail({ class: "setup_required", message: "no Matomo site ID on the account (the site ID is a number)" });
    const token = input.accountId ? await ctx.credential(input.accountId) : null;
    if (!token) throw fail(missingCredential(input.accountId));
    const cursor = (input.cursor ?? {}) as Cursor;
    const usage = { reads: 0 };
    const site = await siteFacts(ctx, token, idSite, usage);
    const tz = site.timeZone;
    if (!tz) throw fail({ class: "setup_required", message: "Matomo did not report the site's time zone, so its days cannot be placed" });

    // Days are the site's own. Days after lastCompleteDate may still change and are read again; without a cursor the
    // first read goes back as far as the GA4 first read (or to a start date the caller passes for a backfill).
    const today = dateIn(tz, ctx.now());
    const start = isYmd(cursor.lastCompleteDate) ? addDays(cursor.lastCompleteDate, 1) : isYmd(input.params.startDate) ? input.params.startDate : addDays(today, -FIRST_READ_DAYS);
    const from = start <= today ? start : today;
    const range = { idSite, period: "day", date: `${from},${today}`, format_metrics: "0" };

    const [summary, frequency, bySource] = (await bulk(ctx, token, [
      { method: "VisitsSummary.get", ...range },
      { method: "VisitFrequency.get", ...range },
      ...(site.campaignPlugin ? [{ method: "VisitsSummary.get", ...range, segment: SEGMENT_SOURCE }] : []),
    ], usage)) as [Outcome, Outcome, Outcome | undefined];
    if (!summary.ok) throw fail(classifyError(summary.message, 200));
    const totals = byDay(summary.data, from, today);
    const freq = frequency.ok ? byDay(frequency.data, from, today) : null;
    const sourceVisits = bySource?.ok ? [...byDay(bySource.data, from, today).values()].reduce((a, v) => a + (count(fields(v).nb_visits) ?? 0), 0) : null;

    const marked = await markerRows(ctx, token, idSite, from, today, usage);
    const markerVisits = [...marked.rows.values()].reduce((a, perDay) => a + [...perDay.values()].reduce((b, m) => b + m.n, 0), 0);
    const pieces = new Map<string, number>();
    for (const perDay of marked.rows.values()) for (const [url, m] of perDay) pieces.set(markerOf(url)!, (pieces.get(markerOf(url)!) ?? 0) + m.n);

    // Visit rows are written only when Matomo can tell Overvoid's visits apart and say which were engaged. Coverage is
    // stated only once a marked landing address has actually been seen (markerSeen). Without coverage the other
    // sources keep counting (and keep their attribution) under the existing fall-back rules.
    const stripped = site.excludesMarker === true || (sourceVisits !== null && sourceVisits > 0 && markerVisits === 0);
    const usable = !marked.marker && !marked.engaged && !stripped && !!site.host;
    const markerSeen = cursor.facts?.markerSeen === true || (usable && markerVisits > 0);
    // Until then, where another source is covering the same site (the pipeline says so from its coverage evidence of
    // the last two days), Matomo's two newest days are left to that source. The precedence would otherwise count
    // Matomo's totals for a day the other source has not finished, and those totals cannot say which visits came
    // through Overvoid's links. (Two days: the site's yesterday still overlaps today in another source's calendar.)
    // Alone, or once the other source has stopped reporting, Matomo's totals are the only count there is, so they are
    // written in full.
    const heldFrom = !markerSeen && input.params.otherVisitSources === true ? addDays(today, -1) : null;

    const items: DiscoveryItem[] = [];
    // How many ordinary rows each day of the window already has. A day this read does not reach (held back, or past
    // the per-read bound) keeps its count, so its rows are continued later rather than started again.
    const written: Record<string, [number, number, number]> = {};
    for (const [day, n] of Object.entries(cursor.written ?? {})) if (isYmd(day) && day >= from && day <= today && Array.isArray(n)) written[day] = [count(n[0]) ?? 0, count(n[1]) ?? 0, count(n[2]) ?? 0];
    let lastWhole: string | null = null;
    let backlogDays = 0;
    if (usable) {
      let left = MAX_UNMARKED_PER_READ;
      let stopped = false;
      for (let day = from; day <= today; day = addDays(day, 1)) {
        if (heldFrom && day >= heldFrom) continue;
        if (stopped) {
          backlogDays++;
          continue;
        }
        const perDay = marked.rows.get(day) ?? new Map<string, MarkerRow>();
        let markedDay = 0;
        let markedNew = 0;
        let newKnown = !marked.fresh;
        for (const [url, m] of perDay) {
          markedDay += m.n;
          if (m.fresh === null) newKnown = false;
          else markedNew += m.fresh;
          const hash = (await sha256Hex(url)).slice(0, 32);
          // New or returning is set only where every visit on the address that day has the same answer: Matomo's
          // counts per address do not say which of the engaged visits were the new ones.
          const flag = m.fresh === null ? null : m.fresh === 0 ? "returning" : m.fresh >= m.n ? "new" : null;
          for (let i = 0; i < m.n; i++) {
            const eventId = `matomo:${idSite}:${day}:${hash}:${i}`;
            const meta: Record<string, unknown> = { eventId, consent: "unknown", source: "matomo", landingUrl: url, reportingDay: true, reportingTimeZone: tz };
            if (m.engaged !== null) meta.engagedBySource = i < m.engaged;
            if (flag) meta.analyticsFlag = flag;
            items.push({ externalId: eventId, observedAt: `${day}T00:00:00.000Z`, url, text: url, kind: "session", author: null, meta });
          }
        }
        // Every other visit of the day: the site only, no landing address and no engagement (unknown, never "not
        // engaged"). New and returning are lower bounds, so a marked visit is never also counted as an unmarked one.
        const total = count(fields(totals.get(day)).nb_visits) ?? 0;
        const rest = Math.max(0, total - markedDay);
        const f = freq ? fields(freq.get(day)) : {};
        const siteNew = count(f.nb_visits_new);
        const siteReturning = count(f.nb_visits_returning);
        const unmarkedNew = siteNew === null ? 0 : Math.min(rest, Math.max(0, siteNew - (newKnown ? markedNew : markedDay)));
        const unmarkedReturning = siteReturning === null ? 0 : Math.min(rest - unmarkedNew, Math.max(0, siteReturning - (newKnown ? markedDay - markedNew : markedDay)));
        const want: [number, number, number] = [unmarkedNew, unmarkedReturning, rest - unmarkedNew - unmarkedReturning];
        const had = written[day] ?? [0, 0, 0];
        const now: [number, number, number] = [had[0], had[1], had[2]];
        // A row once sent is never taken back, so a day's rows only grow, and never past the day's own visits: when
        // the split between new, returning and unknown shifts between reads (a visit through a link arrives whose
        // kind Matomo does not give), the rows already sent keep their place and only the difference is added.
        let room = Math.max(0, rest - (now[0] + now[1] + now[2]));
        (["new", "returning", "unknown"] as const).forEach((kind, k) => {
          const to = Math.min(want[k]!, now[k]! + Math.min(left, room));
          for (let i = now[k]!; i < to; i++) {
            const eventId = `matomo:${idSite}:${day}:${kind}:${i}`;
            const meta: Record<string, unknown> = { eventId, consent: "unknown", source: "matomo", site: site.host, reportingDay: true, reportingTimeZone: tz };
            if (kind !== "unknown") meta.analyticsFlag = kind;
            items.push({ externalId: eventId, observedAt: `${day}T00:00:00.000Z`, url: "", text: "", kind: "session", author: null, meta });
          }
          if (to > now[k]!) {
            left -= to - now[k]!;
            room -= to - now[k]!;
            now[k] = to;
          }
        });
        written[day] = now;
        if (now[0] + now[1] + now[2] < rest) {
          stopped = true; // the bound was reached inside this day: it is finished by the next read
          backlogDays++;
        } else lastWhole = day;
      }
    }

    // Goals and ecommerce orders: the whole site (existing business activity, never attributed to Overvoid), the
    // visits that carry Overvoid's marker, and, where those converted, each piece of work.
    const goals = [...(site.goals ?? []), ...(site.ecommerce ? [{ id: "ecommerceOrder", name: "Ecommerce orders" }] : [])];
    const scopes: Array<{ scope: "site" | "overvoid"; segment: string | null }> = [{ scope: "site", segment: null }, ...(usable && markerVisits > 0 ? [{ scope: "overvoid" as const, segment: SEGMENT_MARKER }] : [])];
    const goalCalls = goals.flatMap((goal) => scopes.map((s) => ({ goal, ...s })));
    const goalRes = await bulk(ctx, token, goalCalls.map(({ goal, segment }) => ({ method: "Goals.get", ...range, idGoal: goal.id, ...(segment ? { segment } : {}) })), usage);
    const converted = new Map<string, { id: string; name: string }>();
    goalCalls.forEach((gc, i) => {
      const r = goalRes[i]!;
      if (!r.ok) return; // unknown for this goal and scope: nothing is written, so nothing reads as zero
      for (const [day, v] of byDay(r.data, from, today)) {
        if (!isYmd(day) || day < from || day > today) continue;
        const item = goalItem(idSite, day, gc.scope, null, gc.goal, v, site.currency, tz);
        items.push(item);
        if (gc.scope === "overvoid" && Number(item.meta!.conversions) > 0) converted.set(gc.goal.id, gc.goal);
      }
    });
    const pieceCalls = [...pieces.entries()].sort((a, b) => b[1] - a[1]).flatMap(([id]) => [...converted.values()].map((goal) => ({ id, goal })));
    const asked = pieceCalls.slice(0, MAX_PIECE_CALLS);
    const pieceRes = await bulk(ctx, token, asked.map(({ id, goal }) => ({ method: "Goals.get", ...range, idGoal: goal.id, segment: `entryPageUrl=@${enc(`${MARKER_PARAM}=${id}`)}` })), usage);
    asked.forEach((pc, i) => {
      const r = pieceRes[i]!;
      if (!r.ok) return;
      for (const [day, v] of byDay(r.data, from, today)) if (isYmd(day) && day >= from && day <= today) items.push(goalItem(idSite, day, "work", pc.id, pc.goal, v, site.currency, tz));
    });

    const facts: MatomoFacts = {
      ...site,
      readAt: ctx.now().toISOString(),
      window: [from, today],
      marker: marked.marker ? { state: "unknown", why: marked.marker } : { state: "ok", visits: markerVisits, pieces: pieces.size },
      engaged: marked.engaged ? { state: "unknown", why: marked.engaged } : marked.marker ? { state: "unknown", why: marked.marker } : { state: "ok" },
      newReturning: marked.fresh ? { state: "unknown", why: marked.fresh } : marked.marker ? { state: "unknown", why: marked.marker } : { state: "ok" },
      sourceVisits,
      piecesNotRead: new Set(pieceCalls.slice(MAX_PIECE_CALLS).map((p) => p.id)).size,
      markerSeen,
      covered: lastWhole !== null && markerSeen,
      backlogDays,
      heldFrom,
    };
    // Days older than the trailing window are complete and are not read again; a day still waiting is never passed.
    const prior = isYmd(cursor.lastCompleteDate) ? cursor.lastCompleteDate : null;
    const settled = addDays(today, -(FIRST_READ_DAYS + 1));
    const reached = lastWhole === null ? (prior ?? addDays(from, -1)) : lastWhole < settled ? lastWhole : settled;
    const lastCompleteDate = usable ? (prior && prior > reached ? prior : reached) : prior;
    const keep = Object.fromEntries(Object.entries(written).filter(([day]) => !lastCompleteDate || day > lastCompleteDate));
    return {
      items,
      cursor: { ...(lastCompleteDate ? { lastCompleteDate } : {}), written: usable ? keep : (cursor.written ?? {}), facts },
      usage,
      ...(lastWhole && markerSeen ? { covered: { days: [from, lastWhole] as [string, string], calendar: tz } } : {}),
    };
  },

  async probe(ctx, input) {
    // Read-only: the version, the site (which proves the token can view it), its goals, and one row of the marker
    // report for today to learn whether Matomo answers a segmented request.
    const token = await ctx.credential(input.accountId);
    if (!token) return { ok: false, detail: "missing_credential: no auth token for this account" };
    const idSite = String(input.externalAccountId ?? "").trim();
    if (!/^\d{1,9}$/.test(idSite)) return { ok: false, detail: "not_found: the Matomo site ID is a number, for example 1" };
    try {
      const usage = { reads: 0 };
      const s = await siteFacts(ctx, token, idSite, usage);
      const [seg] = await bulk(ctx, token, [{ method: "Actions.getEntryPageUrls", idSite, period: "day", date: "today", segment: SEGMENT_ENGAGED, flat: "1", format_metrics: "0", filter_limit: "1" }], usage);
      return { ok: true, detail: describeCheck(s, seg!.ok ? null : seg!.message) };
    } catch (e) {
      // An address that is not configured is the caller's to report (src/connections/check.ts).
      const f = (e as { failure?: FailureInfo }).failure;
      if (!f) throw e;
      return { ok: false, detail: `${f.class}: ${f.message}` };
    }
  },
};
