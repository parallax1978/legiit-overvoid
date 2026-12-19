/**
 * Microsoft Advertising Reporting API (v13 REST) emulator, built from the documented request and response shapes
 * read 2026-12-19 (see src/providers/microsoftads/adapter.ts SOURCES). It implements only what the documentation
 * states, for the two report types the adapter uses:
 * - POST /Reporting/v13/GenerateReport/Submit with headers Authorization (Bearer), DeveloperToken, CustomerId and
 *   CustomerAccountId and body {ReportRequest:{Type, Aggregation, Columns, Scope:{AccountIds}, Time:{
 *   CustomDateRangeStart, CustomDateRangeEnd, PredefinedTime, ReportTimeZone}, Format, FormatVersion,
 *   ExcludeColumnHeaders, ExcludeReportHeader, ExcludeReportFooter, ReturnOnlyCompleteData, ReportName}} returning
 *   {ReportRequestId}.
 * - POST /Reporting/v13/GenerateReport/Poll with {ReportRequestId} returning {ReportRequestStatus:{Status,
 *   ReportDownloadUrl}}: Pending, then Success with a download URL valid five minutes (nil when there is no data)
 *   or Error.
 * - The download: a ZIP archive holding one CSV file. Columns appear in the requested order with the column names
 *   as headers; the data is relative to UTC; Daily TimePeriod is yyyy-mm-dd; without a TimePeriod column the
 *   aggregation is Summary whatever was asked.
 * - Faults: AdApiFaultDetail {TrackingId, Type, Errors:[{Code, Detail, ErrorCode, Message}]} for generic errors such
 *   as authentication (105 InvalidCredentials, 109 AuthenticationTokenExpired, 116 RequestMissingHeaders) and
 *   ApiFaultDetail {TrackingId, Type, BatchErrors, OperationErrors:[{Code, Details, ErrorCode, Message}]} for
 *   request errors (2001, 2002, 2003, 2008, 2010, 2011, 2014, 2016, 2017, 2034, 2035, 2041, 2100, 207
 *   ConcurrentRequestOverLimit). SOAP faults use HTTP 500; the REST status is not documented, and the emulator
 *   uses 500 too.
 *
 * Emulator choices where the documentation gives no value: the number of Pending polls (pendingPolls), the
 * concurrent-request limit (internal at Microsoft), the download path on the emulator's own host (the real domain
 * "is subject to change"), HTTP 404 for an expired or unknown download URL, and the header and footer row layout.
 * The ZIP entry is stored (not deflated) and ASCII-only, because the test router carries response bodies as text.
 */
import { bearer, json, type EmulatedRequest, type EmulatedResponse } from "./router";

export interface MsCampaignDay {
  accountId: string;
  campaignId: string;
  /** YYYY-MM-DD in UTC. */
  date: string;
  /** Spend in minor units of the account currency. */
  spendMinor: number;
  impressions: number;
  clicks: number;
  conversions: number;
}

export interface MsAccount {
  id: string;
  customerId: string;
  currency: string;
}

export interface MsReportJob {
  id: string;
  token: string;
  createdAt: number;
  request: any;
  status: "Pending" | "Success" | "Error";
  pollsLeft: number;
  zip: string | null;
  downloadKey: string | null;
  urlIssuedAt: number | null;
}

export interface MicrosoftadsEmulator {
  host: string;
  handle: (req: EmulatedRequest) => EmulatedResponse;
  accounts: Map<string, MsAccount>;
  days: MsCampaignDay[];
  /** access token -> accounts the user can open, and whether the token has expired */
  tokens: Map<string, { accounts: Set<string>; expired: boolean }>;
  developerTokens: Set<string>;
  jobs: Map<string, MsReportJob>;
  /** Pending answers before a job finishes (emulator choice; the service decides this). */
  pendingPolls: number;
  /** Unfinished report requests per user before 207 ConcurrentRequestOverLimit (internal at Microsoft). */
  concurrentLimit: number;
  /** The next N jobs to finish end with Status Error. */
  failNext: number;
  /** Downloads that arrived with an Authorization or DeveloperToken header (none should). */
  downloadsWithCredentials: number;
  addAccount(a: MsAccount): void;
  authorize(token: string, accountId: string): void;
  expire(token: string): void;
  seed(d: MsCampaignDay): void;
}

const SUBMIT = "/Reporting/v13/GenerateReport/Submit";
const POLL = "/Reporting/v13/GenerateReport/Poll";
const DOWNLOAD = "/download/";
const TYPES = new Set(["AccountPerformanceReportRequest", "CampaignPerformanceReportRequest"]);
const ATTRIBUTES: Record<string, Set<string>> = {
  AccountPerformanceReportRequest: new Set(["TimePeriod", "AccountId", "CurrencyCode"]),
  CampaignPerformanceReportRequest: new Set(["TimePeriod", "AccountId", "CampaignId", "CurrencyCode"]),
};
const MEASURES = new Set(["Impressions", "Clicks", "Spend", "ConversionsQualified"]);
/** ReportTimeZone values the emulator knows; anything else is treated as UTC (emulator simplification). */
const ZONES: Record<string, string> = { GreenwichMeanTimeDublinEdinburghLisbonLondon: "Europe/London", PacificTimeUSCanadaTijuana: "America/Los_Angeles", EasternTimeUSCanada: "America/New_York" };
const DAY_MS = 86_400_000;

const adFault = (code: number, errorCode: string, message: string) => json(500, { TrackingId: "emulator", Type: "AdApiFaultDetail", Errors: [{ Code: code, Detail: null, ErrorCode: errorCode, Message: message }] });
const apiFault = (code: number, errorCode: string, message: string) => json(500, { TrackingId: "emulator", Type: "ApiFaultDetail", BatchErrors: [], OperationErrors: [{ Code: code, Details: null, ErrorCode: errorCode, Message: message }] });

function exponentOf(currency: string): number {
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}
function decimal(minor: number, exponent: number): string {
  if (exponent === 0) return String(minor);
  const s = String(Math.abs(minor)).padStart(exponent + 1, "0");
  return `${minor < 0 ? "-" : ""}${s.slice(0, -exponent)}.${s.slice(-exponent)}`;
}
function dateIn(tz: string, d: Date): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
function ymd(d: any): string | null {
  const y = Number(d?.Year);
  const m = Number(d?.Month);
  const day = Number(d?.Day);
  if (![y, m, day].every(Number.isInteger)) return null;
  const s = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const t = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(t.getTime()) || !t.toISOString().startsWith(s) ? null : s;
}

// CRC-32 and a stored ZIP archive whose bytes are all below 0x80, so it survives the router's text bodies.
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(s: string): number {
  let c = 0xffffffff;
  for (let i = 0; i < s.length; i++) c = CRC_TABLE[(c ^ s.charCodeAt(i)) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
const u16 = (n: number) => String.fromCharCode(n & 0xff, (n >>> 8) & 0xff);
const u32 = (n: number) => String.fromCharCode(n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff);
const ascii = (s: string) => [...s].every((ch) => ch.charCodeAt(0) < 0x80);

/** A one-entry stored ZIP archive as an ASCII string; the CSV gets blank lines until every header byte is ASCII. */
export function asciiZip(name: string, content: string): string {
  if (!ascii(name) || !ascii(content)) throw new Error("emulator ZIP: content must be ASCII");
  let body = content;
  for (let tries = 0; tries < 20_000; tries++) {
    const crc = crc32(body);
    const size = body.length;
    const local = `PK\x03\x04${u16(20)}${u16(0)}${u16(0)}${u16(0)}${u16(0x21)}${u32(crc)}${u32(size)}${u32(size)}${u16(name.length)}${u16(0)}${name}`;
    const central = `PK\x01\x02${u16(20)}${u16(20)}${u16(0)}${u16(0)}${u16(0)}${u16(0x21)}${u32(crc)}${u32(size)}${u32(size)}${u16(name.length)}${u16(0)}${u16(0)}${u16(0)}${u16(0)}${u32(0)}${u32(0)}${name}`;
    const end = `PK\x05\x06${u16(0)}${u16(0)}${u16(1)}${u16(1)}${u32(central.length)}${u32(local.length + size)}${u16(0)}`;
    const zip = local + body + central + end;
    if (ascii(zip)) return zip;
    body += "\r\n";
  }
  throw new Error("emulator ZIP: no ASCII-only layout found");
}

export function createMicrosoftadsEmulator(opts: { now: () => Date; host?: string }): MicrosoftadsEmulator {
  const host = opts.host ?? "microsoftads.emulator.local";
  const accounts = new Map<string, MsAccount>();
  const days: MsCampaignDay[] = [];
  const tokens = new Map<string, { accounts: Set<string>; expired: boolean }>();
  const developerTokens = new Set<string>();
  const jobs = new Map<string, MsReportJob>();
  let seq = 0;

  const emu: MicrosoftadsEmulator = {
    host,
    handle,
    accounts,
    days,
    tokens,
    developerTokens,
    jobs,
    pendingPolls: 0,
    concurrentLimit: 10,
    failNext: 0,
    downloadsWithCredentials: 0,
    addAccount: (a) => void accounts.set(a.id, a),
    authorize(token, accountId) {
      const t = tokens.get(token) ?? { accounts: new Set<string>(), expired: false };
      t.accounts.add(accountId);
      tokens.set(token, t);
    },
    expire(token) {
      const t = tokens.get(token);
      if (t) t.expired = true;
    },
    seed: (d) => void days.push(d),
  };

  /** The CSV of a finished job, or null when no row matches ("can be nil if no data is available"). */
  function render(rq: any): string | null {
    const columns: string[] = rq.Columns;
    const campaign = rq.Type === "CampaignPerformanceReportRequest";
    const daily = columns.includes("TimePeriod") && rq.Aggregation === "Daily";
    const start = ymd(rq.Time.CustomDateRangeStart)!;
    const end = ymd(rq.Time.CustomDateRangeEnd)!;
    const ids = new Set((rq.Scope.AccountIds as unknown[]).map(String));
    const groups = new Map<string, { accountId: string; campaignId: string; date: string; spendMinor: number; impressions: number; clicks: number; conversions: number }>();
    for (const d of days) {
      if (!ids.has(d.accountId) || d.date < start || d.date > end) continue;
      const k = [d.accountId, campaign && columns.includes("CampaignId") ? d.campaignId : "", daily ? d.date : ""].join("|");
      const g = groups.get(k) ?? { accountId: d.accountId, campaignId: d.campaignId, date: d.date, spendMinor: 0, impressions: 0, clicks: 0, conversions: 0 };
      g.spendMinor += d.spendMinor;
      g.impressions += d.impressions;
      g.clicks += d.clicks;
      g.conversions += d.conversions;
      groups.set(k, g);
    }
    if (!groups.size) return null;
    const q = (v: string) => `"${v.replace(/"/g, '""')}"`;
    const lines: string[] = [];
    if (rq.ExcludeReportHeader !== true) lines.push(q(`Report Name: ${String(rq.ReportName ?? "")}`), q(`Report Time: ${start} - ${end}`), q(`Report Aggregation: ${daily ? "Daily" : "Summary"}`), "");
    if (rq.ExcludeColumnHeaders !== true) lines.push(columns.map(q).join(","));
    const rows = [...groups.values()].sort((a, b) => a.date.localeCompare(b.date) || a.campaignId.localeCompare(b.campaignId));
    for (const g of rows) {
      const acct = accounts.get(g.accountId);
      const currency = acct?.currency ?? "USD";
      const cell: Record<string, string> = {
        TimePeriod: g.date,
        AccountId: g.accountId,
        CampaignId: g.campaignId,
        CurrencyCode: currency,
        Impressions: String(g.impressions),
        Clicks: String(g.clicks),
        Spend: decimal(g.spendMinor, exponentOf(currency)),
        ConversionsQualified: g.conversions.toFixed(2),
      };
      lines.push(columns.map((c) => q(cell[c] ?? "")).join(","));
    }
    if (rq.ExcludeReportFooter !== true) lines.push("", q(`@${opts.now().getUTCFullYear()} Microsoft Corporation. All rights reserved. `));
    return `${lines.join("\r\n")}\r\n`;
  }

  function auth(req: EmulatedRequest): EmulatedResponse | { token: string; user: { accounts: Set<string>; expired: boolean } } {
    const dev = req.headers.get("developertoken");
    if (!dev || !req.headers.get("customerid") || !req.headers.get("customeraccountid")) return adFault(116, "RequestMissingHeaders", "One or more required header elements are missing from the request.");
    const token = bearer(req);
    const user = token ? tokens.get(token) : undefined;
    if (!token || !user || !developerTokens.has(dev)) return adFault(105, "InvalidCredentials", "Authentication failed. Either supplied credentials are invalid or the account is inactive.");
    if (user.expired) return adFault(109, "AuthenticationTokenExpired", "Authentication token expired. Please renew it or obtain a new token.");
    return { token, user };
  }

  function submit(req: EmulatedRequest, token: string, user: { accounts: Set<string> }): EmulatedResponse {
    const rq = req.body?.ReportRequest;
    if (!rq || typeof rq !== "object") return apiFault(2001, "ReportingServiceNullReportRequest", "The report request is null.");
    if (!TYPES.has(rq.Type)) return apiFault(2002, "ReportingServiceUnknownReportType", "The report request type is not valid.");
    if ((rq.Format ?? "Csv") !== "Csv") return apiFault(0, "InternalError", "emulator: only the Csv format is emulated");
    const columns = rq.Columns;
    if (!Array.isArray(columns) || !columns.length) return apiFault(2014, "ReportingServiceNullColumns", "The list of columns to include in the report cannot be null or empty.");
    if (new Set(columns).size !== columns.length) return apiFault(2016, "ReportingServiceDuplicateColumns", "The list of columns to include in the report contains duplicate.");
    if (columns.some((c: unknown) => !ATTRIBUTES[rq.Type]!.has(String(c)) && !MEASURES.has(String(c)))) return apiFault(0, "InternalError", "emulator: a requested column is not emulated");
    if (!columns.some((c: string) => MEASURES.has(c))) return apiFault(2017, "ReportingServiceNoMeasureSelected", "The report request does not specify at least one measurement column.");
    if (rq.Aggregation === "Summary" && columns.includes("TimePeriod")) return apiFault(2034, "ReportingServiceInvalidTimePeriodColumnForSummaryReport", "The TimePeriod column cannot be specified in a report request that has a summary aggregation.");
    const t = rq.Time;
    if (!t || t.PredefinedTime || !t.CustomDateRangeStart || !t.CustomDateRangeEnd) return apiFault(2008, "ReportingServiceInvalidReportTimeSelection", "The report time is null or contains more than one predefined time, custom date, or custom date range start and end.");
    const start = ymd(t.CustomDateRangeStart);
    const end = ymd(t.CustomDateRangeEnd);
    if (!start) return apiFault(2009, "ReportingServiceInvalidCustomDateRangeStart", "The report time contains a custom date range start value that is not valid.");
    if (!end) return apiFault(2010, "ReportingServiceInvalidCustomDateRangeEnd", "The report time contains a custom date range end value that is not valid.");
    // "If you do not choose a time zone, the Reporting service uses PacificTimeUSCanadaTijuana by default."
    const today = dateIn(ZONES[String(t.ReportTimeZone ?? "PacificTimeUSCanadaTijuana")] ?? "UTC", opts.now());
    if (start > today) return apiFault(2041, "ReportingServiceInvalidFutureStartDate", "The specified report time start date is in the future.");
    if (end > today) return apiFault(2010, "ReportingServiceInvalidCustomDateRangeEnd", "The end date cannot be later than today's date.");
    if (end < start) return apiFault(2011, "ReportingServiceEndDateBeforeStartDate", "The end date cannot be earlier than the start date.");
    const ids = Array.isArray(rq.Scope?.AccountIds) ? rq.Scope.AccountIds.map(String) : [];
    if (!ids.length || ids.some((id: string) => !/^\d+$/.test(id) || !accounts.has(id))) return apiFault(2035, "ReportingServiceInvalidAccountIds", "The report request contains at least one account identifier that is not valid.");
    if (ids.some((id: string) => !user.accounts.has(id))) return apiFault(2003, "ReportingServiceAccountNotAuthorized", "The specified report request contains at least one account that you do not have privileges to access.");
    const open = [...jobs.values()].filter((j) => j.token === token && j.status === "Pending").length;
    if (open >= emu.concurrentLimit) return apiFault(207, "ConcurrentRequestOverLimit", "You have already reached the maximum number of concurrent report requests. Please wait until the previous reports are completed and then try to submit a new request.");
    const id = `rr-${++seq}`;
    jobs.set(id, { id, token, createdAt: opts.now().getTime(), request: structuredClone(rq), status: "Pending", pollsLeft: emu.pendingPolls, zip: null, downloadKey: null, urlIssuedAt: null });
    return json(200, { ReportRequestId: id });
  }

  function poll(req: EmulatedRequest, token: string): EmulatedResponse {
    const job = jobs.get(String(req.body?.ReportRequestId ?? ""));
    // "The identifier is valid for a maximum of one day"; the same user credentials must submit and poll.
    if (!job || job.token !== token || opts.now().getTime() - job.createdAt > DAY_MS) return apiFault(2100, "ReportingServiceInvalidReportId", "The report identifier is not valid.");
    if (job.status === "Pending") {
      if (job.pollsLeft > 0) {
        job.pollsLeft--;
        return json(200, { ReportRequestStatus: { ReportDownloadUrl: null, Status: "Pending" } });
      }
      if (emu.failNext > 0) {
        emu.failNext--;
        job.status = "Error";
      } else {
        const csv = render(job.request);
        job.status = "Success";
        job.zip = csv === null ? null : asciiZip(`${job.id}.csv`, csv);
      }
    }
    if (job.status === "Error") return json(200, { ReportRequestStatus: { ReportDownloadUrl: null, Status: "Error" } });
    if (!job.zip) return json(200, { ReportRequestStatus: { ReportDownloadUrl: null, Status: "Success" } });
    // Each Success poll issues a URL that is valid for five minutes.
    job.downloadKey = `${job.id}-${opts.now().getTime().toString(36)}`;
    job.urlIssuedAt = opts.now().getTime();
    return json(200, { ReportRequestStatus: { ReportDownloadUrl: `https://${host}${DOWNLOAD}${job.downloadKey}?sv=emulator`, Status: "Success" } });
  }

  function handle(req: EmulatedRequest): EmulatedResponse {
    const path = req.url.pathname;
    if (req.method === "GET" && path.startsWith(DOWNLOAD)) {
      if (req.headers.get("authorization") || req.headers.get("developertoken")) emu.downloadsWithCredentials++;
      const key = path.slice(DOWNLOAD.length);
      const job = [...jobs.values()].find((j) => j.downloadKey === key);
      if (!job?.zip || job.urlIssuedAt === null || opts.now().getTime() - job.urlIssuedAt > 5 * 60_000) return { status: 404, body: "not found" };
      return { status: 200, body: job.zip, headers: { "content-type": "application/zip" } };
    }
    if (req.method !== "POST" || (path !== SUBMIT && path !== POLL)) return json(404, { message: "not found" });
    const a = auth(req);
    if ("status" in a) return a;
    return path === SUBMIT ? submit(req, a.token, a.user) : poll(req, a.token);
  }

  return emu;
}
