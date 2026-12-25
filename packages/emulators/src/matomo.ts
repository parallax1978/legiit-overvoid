/**
 * Matomo Reporting API emulator, built from Matomo's documentation (developer.matomo.org/api-reference/api and
 * /reporting-api-segmentation, read 2026-12-25; see src/providers/matomo/adapter.ts SOURCES). It is not Matomo: it
 * implements what the documentation states about the calls the adapter makes, so the adapter's first request to the
 * real installation is still the check the owner runs when connecting.
 *
 * What it implements:
 * - POST (or GET) /index.php with module=API, method, format=json and the method's parameters. token_auth is read from
 *   the POST body only: a token in the URL is ignored, as for a token created with "only allow secure requests".
 * - Errors as {"result":"error","message":"..."}. An invalid token answers 401 (or 200, as Matomo 4 did, when
 *   `invalidTokenStatus` is 200); a wrong segment, date or period answers 200.
 * - API.getBulkRequest: urls[0], urls[1], ... each a URL-encoded query string; the answer is an array with one
 *   result per call, errors per element.
 * - API.getMatomoVersion, API.isPluginActivated, SitesManager.getSiteFromId, SitesManager.getSiteUrlsFromId,
 *   SitesManager.getExcludedQueryParametersGlobal, Goals.getGoals, Goals.get (a goal id or ecommerceOrder),
 *   VisitsSummary.get, VisitFrequency.get, Actions.getEntryPageUrls (flat rows with label, url, entry_nb_visits).
 * - period=day with date=YYYY-MM-DD,YYYY-MM-DD answers an object keyed by date (a day with nothing is []); a single
 *   date (or today, yesterday) answers the bare result.
 * - Segments: == != =@ !@ =^ =$ > >= < <=, "," is OR, ";" is AND and OR takes precedence; values are URL encoded.
 *   Supported names: entryPageUrl, visitDuration, visitorType, actions, and campaignSource only while the
 *   MarketingCampaignsReporting plugin is active.
 * - Table reports: filter_limit (default 100, -1 for all), filter_offset, filter_sort_column, filter_sort_order.
 * - Page addresses are stored without the parameters the site's "excluded parameters" names.
 * unconfirmed (the documentation gives no sample): the exact wording of error messages other than the documented
 * examples, the status of a view-access error, numeric strings for some metrics (emulated on entry_nb_visits so the
 * adapter's coercion is exercised), and that campaign parameters (utm_*, mtm_*, pk_*) are removed from stored page
 * addresses (`stripCampaignParameters`; the adapter does not depend on it).
 */
import { json, type EmulatedRequest, type EmulatedResponse } from "./router";

export interface MatomoSiteRecord {
  idSite: string;
  name: string;
  mainUrl: string;
  urls?: string[];
  timezone: string;
  currency: string;
  ecommerce: boolean;
  /** The site's excluded query parameters, comma separated. */
  excludedParameters?: string;
}

export interface MatomoGoalRecord {
  idGoal: number;
  name: string;
  deleted?: boolean;
}

export interface MatomoVisitRecord {
  idSite: string;
  /** The day of the visit in the site's own time zone, YYYY-MM-DD. */
  day: string;
  /** The address the visit started on, as the browser sent it. */
  entryUrl: string | null;
  durationSeconds: number;
  actions: number;
  visitorType: "new" | "returning" | "returningCustomer";
  /** Goals the visit converted: a goal id, or "ecommerceOrder". */
  conversions?: Array<{ idGoal: number | "ecommerceOrder"; revenue?: number }>;
}

export interface MatomoEmulator {
  host: string;
  handle: (req: EmulatedRequest) => EmulatedResponse;
  version: string;
  sites: Map<string, MatomoSiteRecord>;
  goals: Map<string, MatomoGoalRecord[]>;
  /** token -> the site ids its user can view. */
  tokens: Map<string, Set<string>>;
  visits: MatomoVisitRecord[];
  plugins: Set<string>;
  /** Comma-separated global list of excluded query parameters. */
  globalExcluded: string;
  /** "on_request": any supported segment is processed. "saved_only": only a segment saved in `savedSegments` is. */
  segments: "on_request" | "saved_only";
  savedSegments: Set<string>;
  stripCampaignParameters: boolean;
  invalidTokenStatus: 200 | 401;
  goalsShape: "array" | "object";
  siteShape: "object" | "array";
  addSite(s: MatomoSiteRecord): void;
  addGoal(idSite: string, g: MatomoGoalRecord): void;
  addToken(token: string, siteIds: string[]): void;
  seed(v: MatomoVisitRecord, times?: number): void;
}

const CAMPAIGN_PARAMS = /^(utm_|mtm_|pk_|piwik_|matomo_)/i;
const isYmd = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
const addDays = (ymd: string, n: number): string => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
function dayIn(tz: string, d: Date): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
const err = (message: string) => ({ result: "error", message });
const isErr = (v: unknown): v is { result: "error"; message: string } => !!v && typeof v === "object" && (v as any).result === "error";

type Condition = { name: string; op: string; value: string };
const OPS = ["==", "!=", "=@", "!@", "=^", "=$", ">=", "<=", ">", "<"];

export function createMatomoEmulator(opts: { now: () => Date; host?: string }): MatomoEmulator {
  const host = opts.host ?? "matomo.emulator.local";
  const emu: MatomoEmulator = {
    host,
    version: "5.2.1",
    sites: new Map(),
    goals: new Map(),
    tokens: new Map(),
    visits: [],
    plugins: new Set(["Goals", "Ecommerce", "Actions", "VisitsSummary", "VisitFrequency", "SitesManager"]),
    globalExcluded: "gclid,fbclid,msclkid",
    segments: "on_request",
    savedSegments: new Set(),
    stripCampaignParameters: true,
    invalidTokenStatus: 401,
    goalsShape: "array",
    siteShape: "object",
    addSite: (s) => void emu.sites.set(s.idSite, s),
    addGoal: (idSite, g) => void emu.goals.set(idSite, [...(emu.goals.get(idSite) ?? []), g]),
    addToken: (token, siteIds) => void emu.tokens.set(token, new Set(siteIds)),
    seed(v, times = 1) {
      for (let i = 0; i < times; i++) emu.visits.push({ ...v });
    },
    handle: (req) => handle(req),
  };

  const excludedNames = (site: MatomoSiteRecord) => new Set(`${site.excludedParameters ?? ""},${emu.globalExcluded}`.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean));

  /** The page address as Matomo stores it: without excluded parameters (and campaign parameters). */
  function storedUrl(site: MatomoSiteRecord, raw: string | null): string | null {
    if (!raw) return null;
    try {
      const u = new URL(raw);
      const drop = excludedNames(site);
      // A copy of the names: parameters are deleted while they are walked.
      for (const k of Array.from(u.searchParams.keys())) if (drop.has(k.toLowerCase()) || (emu.stripCampaignParameters && CAMPAIGN_PARAMS.test(k))) u.searchParams.delete(k);
      return u.toString();
    } catch {
      return raw;
    }
  }
  const sourceOf = (raw: string | null): string | null => {
    try {
      const u = new URL(raw ?? "");
      return u.searchParams.get("utm_source") ?? u.searchParams.get("mtm_source") ?? u.searchParams.get("pk_source");
    } catch {
      return null;
    }
  };

  function parseSegment(segment: string): Condition[][] | { error: string } {
    const groups: Condition[][] = [];
    for (const and of segment.split(";")) {
      const ors: Condition[] = [];
      for (const part of and.split(",")) {
        const op = OPS.map((o) => ({ o, i: part.indexOf(o) })).filter((x) => x.i > 0).sort((a, b) => a.i - b.i || b.o.length - a.o.length)[0];
        if (!op) return { error: `The segment condition '${part}' is not valid.` };
        const name = part.slice(0, op.i);
        let value: string;
        try {
          value = decodeURIComponent(part.slice(op.i + op.o.length));
        } catch {
          return { error: `The segment condition '${part}' is not valid.` };
        }
        const supported = ["entryPageUrl", "visitDuration", "visitorType", "actions", ...(emu.plugins.has("MarketingCampaignsReporting") ? ["campaignSource"] : [])];
        if (!supported.includes(name)) return { error: `Segment '${name}' is not a supported segment.` };
        ors.push({ name, op: op.o, value });
      }
      groups.push(ors);
    }
    return groups;
  }

  function matches(site: MatomoSiteRecord, v: MatomoVisitRecord, c: Condition): boolean {
    const actual: string | number | null = c.name === "entryPageUrl" ? storedUrl(site, v.entryUrl) : c.name === "visitDuration" ? v.durationSeconds : c.name === "actions" ? v.actions : c.name === "visitorType" ? v.visitorType : c.name === "campaignSource" ? sourceOf(v.entryUrl) : null;
    if (typeof actual === "number") {
      const n = Number(c.value);
      return c.op === "==" ? actual === n : c.op === "!=" ? actual !== n : c.op === ">" ? actual > n : c.op === ">=" ? actual >= n : c.op === "<" ? actual < n : c.op === "<=" ? actual <= n : false;
    }
    const a = (actual ?? "").toLowerCase();
    const b = c.value.toLowerCase();
    return c.op === "==" ? a === b : c.op === "!=" ? a !== b : c.op === "=@" ? a.includes(b) : c.op === "!@" ? !a.includes(b) : c.op === "=^" ? a.startsWith(b) : c.op === "=$" ? a.endsWith(b) : false;
  }

  /** [from, to] for a date parameter, and whether the answer is keyed by date. */
  function dates(site: MatomoSiteRecord, p: Map<string, string>): { days: string[]; keyed: boolean } | { error: string } {
    const period = p.get("period") ?? "";
    if (!["day", "week", "month", "year", "range"].includes(period)) return { error: `The period '${period}' is not supported. Try any of the following instead: day, week, month, year, range.` };
    if (period !== "day") return { error: `emulator: period ${period} is not modelled` };
    const today = dayIn(site.timezone, opts.now());
    const d = p.get("date") ?? "";
    const one = (x: string) => (x === "today" ? today : x === "yesterday" ? addDays(today, -1) : isYmd(x) ? x : null);
    if (d.includes(",")) {
      const [a, b] = d.split(",").map(one);
      if (!a || !b || a > b) return { error: "Date format must be: YYYY-MM-DD, or 'today' or 'yesterday' or any keyword supported by the strtotime function." };
      const days: string[] = [];
      for (let x = a; x <= b; x = addDays(x, 1)) days.push(x);
      return { days, keyed: true };
    }
    const m = /^(last|previous)(\d+)$/.exec(d);
    if (m) {
      const end = m[1] === "last" ? today : addDays(today, -1);
      return { days: Array.from({ length: Number(m[2]) }, (_, i) => addDays(end, i - Number(m[2]) + 1)), keyed: true };
    }
    const day = one(d);
    return day ? { days: [day], keyed: false } : { error: "Date format must be: YYYY-MM-DD, or 'today' or 'yesterday' or any keyword supported by the strtotime function." };
  }

  /** One API call (never a bulk one): the result, or an error envelope. */
  function call(p: Map<string, string>, token: string | null): unknown {
    const method = p.get("method") ?? "";
    const allowed = token ? emu.tokens.get(token) : undefined;
    if (!allowed) return err(token ? "Unable to authenticate with the provided token. It is either invalid or expired." : "You must be logged in to access this functionality.");
    if (method === "API.getMatomoVersion") return { value: emu.version };
    if (method === "API.isPluginActivated") return { value: emu.plugins.has(p.get("pluginName") ?? "") };
    if (method === "SitesManager.getExcludedQueryParametersGlobal") return { value: emu.globalExcluded };

    const idSite = p.get("idSite") ?? "";
    const site = emu.sites.get(idSite);
    if (!site || !allowed.has(idSite)) return err(`You can't access this resource as it requires 'view' access for the website id = ${idSite}.`);
    if (method === "SitesManager.getSiteFromId") {
      const s = { idsite: Number(site.idSite), name: site.name, main_url: site.mainUrl, ts_created: "2019-01-01 00:00:00", ecommerce: site.ecommerce ? 1 : 0, sitesearch: 1, excluded_parameters: site.excludedParameters ?? "", timezone: site.timezone, currency: site.currency, type: "website" };
      return emu.siteShape === "array" ? [s] : s;
    }
    if (method === "SitesManager.getSiteUrlsFromId") return [site.mainUrl, ...(site.urls ?? [])];
    if (method === "Goals.getGoals") {
      const list = (emu.goals.get(idSite) ?? []).map((g) => ({ idsite: Number(idSite), idgoal: g.idGoal, name: g.name, description: "", match_attribute: "url", pattern: "/thanks", pattern_type: "contains", case_sensitive: 0, allow_multiple: 0, revenue: 0, deleted: g.deleted ? 1 : 0 }));
      return emu.goalsShape === "object" ? Object.fromEntries(list.map((g) => [String(g.idgoal), g])) : list;
    }

    const reports = ["VisitsSummary.get", "VisitFrequency.get", "Actions.getEntryPageUrls", "Goals.get"];
    if (!reports.includes(method)) return err(`The method is not available.`);
    const when = dates(site, p);
    if ("error" in when) return err(when.error);
    const segment = p.get("segment") ?? "";
    let groups: Condition[][] = [];
    if (segment) {
      const parsed = parseSegment(segment);
      if ("error" in parsed) return err(parsed.error);
      if (emu.segments === "saved_only" && !emu.savedSegments.has(segment)) return err(`The Segment '${segment}' is not available: this Matomo does not process segmented reports on request. Save the segment in the Segment Editor so it is pre-processed.`);
      groups = parsed;
    }
    const inSegment = (v: MatomoVisitRecord) => groups.every((ors) => ors.some((c) => matches(site, v, c)));
    const report = (day: string): unknown => {
      const vs = emu.visits.filter((v) => v.idSite === idSite && v.day === day && inSegment(v));
      if (method === "VisitsSummary.get") {
        if (!vs.length) return [];
        const bounce = vs.filter((v) => v.actions <= 1).length;
        return { nb_uniq_visitors: vs.length, nb_users: 0, nb_visits: vs.length, nb_actions: vs.reduce((a, v) => a + v.actions, 0), nb_visits_converted: vs.filter((v) => v.conversions?.length).length, bounce_count: bounce, sum_visit_length: vs.reduce((a, v) => a + v.durationSeconds, 0), max_actions: Math.max(...vs.map((v) => v.actions)), bounce_rate: bounce / vs.length, nb_actions_per_visit: 1, avg_time_on_site: 0 };
      }
      if (method === "VisitFrequency.get") {
        if (!vs.length) return [];
        const fresh = vs.filter((v) => v.visitorType === "new").length;
        return { nb_uniq_visitors_new: fresh, nb_visits_new: fresh, nb_uniq_visitors_returning: vs.length - fresh, nb_visits_returning: vs.length - fresh };
      }
      if (method === "Goals.get") {
        const idGoal = p.get("idGoal") ?? "";
        const hits = vs.flatMap((v) => (v.conversions ?? []).filter((c) => String(c.idGoal) === idGoal).map((c) => ({ v, c })));
        if (!hits.length) return [];
        const revenue = hits.reduce((a, h) => a + (h.c.revenue ?? 0), 0);
        const base = { nb_conversions: hits.length, nb_visits_converted: new Set(hits.map((h) => h.v)).size, revenue, conversion_rate: vs.length ? new Set(hits.map((h) => h.v)).size / vs.length : 0 };
        return idGoal === "ecommerceOrder" ? { ...base, revenue_subtotal: revenue, revenue_tax: 0, revenue_shipping: 0, revenue_discount: 0, items: hits.length, avg_order_revenue: revenue / hits.length } : base;
      }
      // Actions.getEntryPageUrls, flat rows.
      const by = new Map<string, MatomoVisitRecord[]>();
      for (const v of vs) {
        const url = storedUrl(site, v.entryUrl);
        if (url) by.set(url, [...(by.get(url) ?? []), v]);
      }
      let rows = [...by.entries()].map(([url, list]) => {
        const u = new URL(url);
        return { label: `${u.pathname}${u.search}`, nb_visits: list.length, nb_hits: list.reduce((a, v) => a + v.actions, 0), entry_nb_uniq_visitors: list.length, entry_nb_visits: String(list.length), entry_nb_actions: list.reduce((a, v) => a + v.actions, 0), entry_sum_visit_length: list.reduce((a, v) => a + v.durationSeconds, 0), entry_bounce_count: list.filter((v) => v.actions <= 1).length, url, segment: `entryPageUrl==${encodeURIComponent(url)}` };
      });
      const column = p.get("filter_sort_column");
      const dir = p.get("filter_sort_order") === "asc" ? 1 : -1;
      rows = column === "label" ? rows.sort((a, b) => (a.label < b.label ? -dir : a.label > b.label ? dir : 0)) : rows.sort((a, b) => b.nb_visits - a.nb_visits || (a.label < b.label ? -1 : 1));
      const limit = Number(p.get("filter_limit") ?? "100");
      const offset = Math.max(0, Number(p.get("filter_offset") ?? "0") || 0);
      return limit < 0 ? rows.slice(offset) : rows.slice(offset, offset + (Number.isFinite(limit) ? limit : 100));
    };
    return when.keyed ? Object.fromEntries(when.days.map((d) => [d, report(d)])) : report(when.days[0]!);
  }

  function handle(req: EmulatedRequest): EmulatedResponse {
    if ((req.url.pathname !== "/index.php" && req.url.pathname !== "/") || (req.method !== "GET" && req.method !== "POST")) return json(404, { error: "emulator: no route" });
    const p = new Map<string, string>(req.url.searchParams);
    // A token in the URL is ignored: only the POST body carries it.
    p.delete("token_auth");
    let token: string | null = null;
    if (req.method === "POST" && req.body && typeof req.body === "object")
      for (const [k, v] of Object.entries(req.body as Record<string, unknown>)) {
        if (k === "token_auth") token = String(v);
        else p.set(k, String(v));
      }
    if (p.get("module") !== "API") return json(200, "<html>emulator: only module=API is modelled</html>");
    if (p.get("format")?.toLowerCase() !== "json") return json(200, "<result>emulator models format=json only</result>");
    if (token !== null && !emu.tokens.has(token)) return json(emu.invalidTokenStatus, err("Unable to authenticate with the provided token. It is either invalid or expired."));
    if (p.get("method") === "API.getBulkRequest") {
      const out: unknown[] = [];
      for (let i = 0; p.has(`urls[${i}]`); i++) out.push(call(new Map(new URLSearchParams(p.get(`urls[${i}]`)!)), token));
      return json(200, out);
    }
    const result = call(p, token);
    if (isErr(result)) return json(/logged in/.test(result.message) ? 401 : 200, result);
    return json(200, result);
  }

  return emu;
}
