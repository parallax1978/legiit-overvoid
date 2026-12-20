/**
 * Microsoft Advertising (Bing Ads API v13, REST) reporting adapter. Reporting only: Overvoid reads results here and
 * never launches, budgets or pauses on Microsoft Advertising. Launch stays inactive until this platform's API access
 * is approved and an enforceable total cap is confirmed for it (owner rule), so the adapter declares no write
 * operation and `execute` always refuses. `bulkFile()` writes a Bulk File Schema 6.0 CSV for a person to import by
 * hand; producing it is assisted work and sends nothing.
 *
 * Written against Microsoft's first-party documentation on learn.microsoft.com, read 2026-12-19 (SOURCES).
 *
 * Authentication (Get started; Authentication with OAuth): every call carries the user's OAuth access token
 * (`Authorization: Bearer`, scope https://ads.microsoft.com/msads.manage) from `ctx.credential(accountId)`, the
 * application's developer token (`DeveloperToken` header) from `ctx.credential("app:microsoftads")`, and the
 * `CustomerId` (manager account) and `CustomerAccountId` (ad account) headers. The account's external id is
 * "customerId:accountId".
 *
 * Reporting is asynchronous (Request and download a report): SubmitGenerateReport returns a ReportRequestId,
 * PollGenerateReport returns Status Pending | Success | Error and, on Success, a ReportDownloadUrl that is valid for
 * five minutes and points to a ZIP-compressed file (nil when there is no data). "Polling at two to 15-minute
 * intervals should be appropriate for most cases", so a job is polled at most once every two minutes, by a later
 * call: read() keeps the job in its cursor, metrics() in memory (the metrics interface has no cursor). The report
 * identifier "is valid for a maximum of one day" (SubmitGenerateReport; the guide says two days): older jobs are
 * submitted again. The same user credentials must submit and poll.
 *
 * Reads:
 * - read(): AccountPerformanceReportRequest, Daily aggregation, from params.since (or the cursor) to today. One row
 *   per UTC day ("The downloaded report data is always relative to UTC time"). ReportTimeZone is
 *   GreenwichMeanTimeDublinEdinburghLisbonLondon, so "today" for the service is never earlier than the UTC date
 *   ("The end date cannot be later than today's date"). Daily data is kept 36 months; an older start is clamped.
 * - metrics(): CampaignPerformanceReportRequest, Summary aggregation, from the first day of the month 35 months ago
 *   (inside the documented 36-month Summary retention) to today: totals per campaign over that window, which are
 *   lifetime totals for campaigns younger than that. Campaigns without a row in the report (unknown, or no activity
 *   in the window) come back null.
 * - probe(): one SubmitGenerateReport (a read of today's account summary) and nothing else. The Reporting service
 *   has no GET operation.
 *
 * Money: Spend is a decimal amount in the account currency (CurrencyCode column, "The account currency type");
 * spend_minor = Spend x 10^exponent, rounded half up, with the currency's minor-unit exponent.
 *
 * Metric names: impressions (Impressions), clicks (Clicks), conversions (ConversionsQualified; the Conversions column
 * is deprecated in its favour), spend_minor (Spend). engagements is not emitted (null): the performance reports read
 * here have no engagement total.
 */
import { formulaLeading } from "../../core/export";
import type { FailureInfo } from "../../core/recovery";
import { failureOf, missingCredential, okResponse, redact, request, type HttpResult } from "../http";
import type { DiscoveryItem, MetricItem, OperationSpec, ProviderAdapter, ProviderContext, ReadResult, Restriction } from "../types";

const READ_AT = "2026-12-19";
const learn = (p: string) => `https://learn.microsoft.com/en-us/advertising/${p}?view=bingads-13`;
export const SOURCES = {
  submit: learn("reporting-service/submitgeneratereport"),
  poll: learn("reporting-service/pollgeneratereport"),
  requestDownload: learn("guides/request-download-report"),
  reports: learn("guides/reports"),
  reportRequestStatus: learn("reporting-service/reportrequeststatus"),
  reportRequestStatusType: learn("reporting-service/reportrequeststatustype"),
  accountRequest: learn("reporting-service/accountperformancereportrequest"),
  accountColumns: learn("reporting-service/accountperformancereportcolumn"),
  campaignRequest: learn("reporting-service/campaignperformancereportrequest"),
  campaignColumns: learn("reporting-service/campaignperformancereportcolumn"),
  reportTime: learn("reporting-service/reporttime"),
  reportTimeZone: learn("reporting-service/reporttimezone"),
  accountScope: learn("reporting-service/accountreportscope"),
  campaignScope: learn("reporting-service/accountthroughcampaignreportscope"),
  reportFormat: learn("reporting-service/reportformat"),
  apiFaultDetail: learn("reporting-service/apifaultdetail"),
  adApiFaultDetail: learn("reporting-service/adapifaultdetail"),
  retention: learn("guides/report-data-retention-time-periods"),
  errorCodes: learn("guides/operation-error-codes"),
  servicesProtocol: learn("guides/services-protocol"),
  handleErrors: learn("guides/handle-service-errors-exceptions"),
  getStarted: learn("guides/get-started"),
  oauth: learn("guides/authentication-oauth"),
  consent: learn("guides/authentication-oauth-consent"),
  register: learn("guides/authentication-oauth-register"),
  migrateToRest: learn("guides/migrate-to-rest"),
  budgetLimitType: learn("campaign-management-service/budgetlimittype"),
  campaign: learn("campaign-management-service/campaign"),
  budgetBidStrategies: learn("guides/budget-bid-strategies"),
  bulkFileSchema: learn("bulk-service/bulk-file-schema"),
  bulkFormatVersion: learn("bulk-service/format-version"),
  bulkCampaign: learn("bulk-service/campaign"),
  bulkAdGroup: learn("bulk-service/ad-group"),
  bulkResponsiveSearchAd: learn("bulk-service/responsive-search-ad"),
  bulkKeyword: learn("bulk-service/keyword"),
  bulkDownloadUpload: learn("guides/bulk-download-upload"),
} as const;
const src = (url: string) => ({ url, readAt: READ_AT });

export const OP_REPORTING = "microsoftads.reporting.read";
const HOST = "microsoftads";
/** App-level key id of the developer token (Get started: "you must have a developer token and valid user credentials"). */
export const DEVELOPER_TOKEN_KEY = "app:microsoftads";
const SUBMIT_PATH = "/Reporting/v13/GenerateReport/Submit";
const POLL_PATH = "/Reporting/v13/GenerateReport/Poll";
/** "polling at two to 15-minute intervals should be appropriate for most cases" (Request and download a report). */
export const MIN_POLL_SECONDS = 120;
/** "The identifier is valid for a maximum of one day" (SubmitGenerateReport); a job this old is submitted again. */
export const JOB_TTL_MS = 23 * 3_600_000;
/** Daily and Summary data for the Account and Campaign Performance reports are kept 36 months (retention guide). */
export const RETENTION_MONTHS = 36;
/** "today" is established in this zone; it is never earlier than the UTC date the adapter asks for (ReportTime). */
export const REPORT_TIME_ZONE = "GreenwichMeanTimeDublinEdinburghLisbonLondon";
const MAX_ZIP_BYTES = 64 * 1024 * 1024;
const MAX_UNZIPPED_BYTES = 256 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 60_000;

const R_READ: Restriction = {
  summary:
    "Reading the authorized account's own performance reports through the Microsoft Advertising Reporting API is allowed for any Microsoft Advertising user with a developer token and an OAuth access token; the token gives the same accounts the user can open in the web application. Launch, budget and pause are not used: they stay inactive until API access is approved and an enforceable total cap is confirmed (owner rule).",
  automated: "allowed_with_conditions",
  conditions: [
    "A production developer token requested in the Microsoft Advertising Developer Portal by a Super Admin of the customer (a universal token works with any user's credentials); sandbox and production use separate credentials.",
    "An application registered with the Microsoft identity platform and the user's consent to the scope https://ads.microsoft.com/msads.manage (with offline_access for a refresh token); multi-factor authentication is required for Bing Ads API sign-in.",
    "The user's role in the customer must include the ad account; CustomerId and CustomerAccountId headers on every call.",
    "SubmitGenerateReport is limited by concurrent report requests (error 207 ConcurrentRequestOverLimit; the limits are internal and subject to change). The same user credentials must submit and poll a report.",
  ],
  sources: [src(SOURCES.getStarted), src(SOURCES.oauth), src(SOURCES.consent), src(SOURCES.requestDownload), src(SOURCES.servicesProtocol)],
  alternative:
    "No launch, budget or pause through the API. Proposals are prepared for a person: bulkFile() writes a Microsoft Advertising Bulk File Schema 6.0 CSV with every record Paused, to import and review by hand.",
};

export const MICROSOFTADS_OPERATIONS: OperationSpec[] = [
  {
    id: OP_REPORTING,
    provider: "microsoftads",
    channel: "microsoft_ads",
    title: "Reporting: daily account spend and results; totals per campaign",
    spendEffect: "none",
    actionKinds: [],
    verification: "none",
    isRead: true,
    readKind: "metrics",
    restriction: R_READ,
    endpoint: { method: "POST", url: "https://reporting.api.bingads.microsoft.com/Reporting/v13/GenerateReport/Submit", docs: SOURCES.submit },
    limits: {
      note: "Reporting: SubmitGenerateReport is limited by concurrent report requests (207 ConcurrentRequestOverLimit; internal limits, subject to change). Poll at two- to 15-minute intervals; the download URL is valid five minutes; the request id is valid at most one day. Daily and Summary data are kept 36 months. Clicks take up to two hours and conversions three hours to process; books close after three hours.",
      source: src(SOURCES.servicesProtocol),
    },
    metricsDelayHours: { value: 3, source: src(SOURCES.reports) },
  },
];

// ---------------------------------------------------------------------------------------------------------------
// Money and dates

/** Minor-unit exponent of an ISO 4217 currency from the runtime's currency data; null when unknown. */
export function currencyExponent(code: unknown): number | null {
  if (typeof code !== "string" || !/^[A-Z]{3}$/.test(code)) return null;
  try {
    const d = new Intl.NumberFormat("en", { style: "currency", currency: code }).resolvedOptions().maximumFractionDigits;
    return typeof d === "number" ? d : null;
  } catch {
    return null;
  }
}

/** A decimal amount ("12.345", "1,000.00") to integer minor units, rounded half up; null when not a number. */
export function decimalToMinor(v: unknown, exponent: number | null): number | null {
  if (exponent === null) return null;
  const s = typeof v === "number" ? (Number.isFinite(v) ? v.toFixed(12) : "") : typeof v === "string" ? v.trim().replace(/,/g, "") : "";
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(s);
  if (!m) return null;
  const frac = (m[3] ?? "").padEnd(exponent + 1, "0");
  const whole = Number(`${m[2]}${frac.slice(0, exponent)}`);
  const minor = whole + (Number(frac[exponent]) >= 5 ? 1 : 0);
  return m[1] === "-" ? -minor : minor;
}

/** Integer minor units to the decimal string the Bulk file takes ("50.00" for 5000 in a two-decimal currency). */
export function minorToDecimal(minor: number, exponent: number): string {
  if (exponent === 0) return String(minor);
  const s = String(Math.abs(minor)).padStart(exponent + 1, "0");
  return `${minor < 0 ? "-" : ""}${s.slice(0, -exponent)}.${s.slice(-exponent)}`;
}

const toNum = (v: unknown): number | null => {
  const s = typeof v === "string" ? v.trim().replace(/,/g, "") : "";
  return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : null;
};
export const isYmd = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);
const utcDate = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (ymd: string, n: number) => utcDate(new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86_400_000));
/** First day of the month (RETENTION_MONTHS - 1) months before the current UTC month: inside the retention window. */
export function retentionStart(now: Date): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (RETENTION_MONTHS - 1), 1));
  return utcDate(d);
}
const reportDate = (ymd: string) => ({ Day: Number(ymd.slice(8, 10)), Month: Number(ymd.slice(5, 7)), Year: Number(ymd.slice(0, 4)) });

// ---------------------------------------------------------------------------------------------------------------
// Failures

interface MsError {
  code: number | null;
  errorCode: string;
  message: string;
}

/** Errors of an AdApiFaultDetail (`Errors`) or ApiFaultDetail (`OperationErrors`, `BatchErrors`) body. */
export function faultErrors(body: any): MsError[] {
  if (!body || typeof body !== "object") return [];
  const list = [body.Errors, body.OperationErrors, body.BatchErrors].flatMap((l) => (Array.isArray(l) ? l : []));
  return list.map((e: any) => ({ code: Number.isInteger(Number(e?.Code)) && e?.Code !== null && e?.Code !== "" ? Number(e.Code) : null, errorCode: String(e?.ErrorCode ?? ""), message: redact(String(e?.Message ?? "")).slice(0, 200) }));
}

/** Operation error codes (operation error codes guide) mapped to failure classes, in priority order. */
const CODE_CLASS: Array<[number, Partial<FailureInfo>]> = [
  [105, { class: "auth_expired" }], // InvalidCredentials: AccountInactive, InvalidAccessToken (access or developer token) or UserNotFound
  [109, { class: "auth_expired" }], // AuthenticationTokenExpired
  [106, { class: "setup_required" }], // UserIsNotAuthorized: no access to an entity in the request
  [2003, { class: "setup_required" }], // ReportingServiceAccountNotAuthorized
  [2035, { class: "setup_required" }], // ReportingServiceInvalidAccountIds
  [116, { class: "setup_required" }], // RequestMissingHeaders
  [208, { class: "setup_required" }], // InvalidAccount
  [2023, { class: "setup_required" }], // ReportingServiceInvalidAccountIdInAccountReportScope
  [117, { class: "rate_limited", retryAfterSeconds: 60 }], // CallRateExceeded: "resubmit ... after waiting 60 seconds"
  // ConcurrentRequestOverLimit: "wait until the previous reports are completed"; the poll interval is the wait.
  [207, { class: "rate_limited", retryAfterSeconds: MIN_POLL_SECONDS }],
  [2100, { class: "not_found" }], // ReportingServiceInvalidReportId
  [2101, { class: "not_found" }], // ReportingServiceReportNotFound
  [113, { class: "content_defect" }], // InvalidDateObject
  [2009, { class: "content_defect" }], // ReportingServiceInvalidCustomDateRangeStart
  [2010, { class: "content_defect" }], // ReportingServiceInvalidCustomDateRangeEnd
  [2034, { class: "content_defect" }], // ReportingServiceInvalidTimePeriodColumnForSummaryReport
  [2001, { class: "content_defect" }], // ReportingServiceNullReportRequest
  [2002, { class: "content_defect" }], // ReportingServiceUnknownReportType
  [2008, { class: "content_defect" }], // ReportingServiceInvalidReportTimeSelection
  [2011, { class: "content_defect" }], // ReportingServiceEndDateBeforeStartDate
  [2014, { class: "content_defect" }], // ReportingServiceNullColumns
  [2016, { class: "content_defect" }], // ReportingServiceDuplicateColumns
  [2017, { class: "content_defect" }], // ReportingServiceNoMeasureSelected
  [2041, { class: "content_defect" }], // ReportingServiceInvalidFutureStartDate
  [0, { class: "transient" }], // InternalError
];

/**
 * Faults are classified by their operation error code. SOAP faults come with HTTP 500 (Handle service errors);
 * unconfirmed: the HTTP status of REST faults, so the code decides whatever the status, and a response without a
 * fault body falls back to the shared HTTP classes.
 */
function refine(_status: number, body: any): Partial<FailureInfo> | null {
  const errors = faultErrors(body);
  for (const [code, f] of CODE_CLASS) {
    const e = errors.find((x) => x.code === code);
    if (e) return { ...f, message: `Microsoft Advertising error ${e.code} ${e.errorCode}: ${e.message}` };
  }
  return null;
}

const failure = (ctx: ProviderContext, r: HttpResult): FailureInfo => failureOf(ctx, r, { refine });
const fail = (f: FailureInfo) => Object.assign(new Error(`microsoftads read failed: ${f.class}: ${f.message}`), { failure: f });

// ---------------------------------------------------------------------------------------------------------------
// Session

interface Session {
  token: string;
  headers: Record<string, string>;
  customerId: string;
  accountId: string;
  key: string;
}

/** "customerId:accountId" (both numeric) from the account's external id. */
export function parseExternalAccountId(v: string | null): { customerId: string; accountId: string } | null {
  const m = /^(\d+):(\d+)$/.exec(String(v ?? "").trim());
  return m ? { customerId: m[1]!, accountId: m[2]! } : null;
}

async function session(ctx: ProviderContext, accountId: string | null, externalAccountId: string | null): Promise<Session> {
  const token = accountId ? await ctx.credential(accountId) : null;
  if (!token) throw fail(missingCredential(accountId));
  const developerToken = await ctx.credential(DEVELOPER_TOKEN_KEY);
  if (!developerToken) throw fail(missingCredential(DEVELOPER_TOKEN_KEY));
  const ids = parseExternalAccountId(externalAccountId);
  if (!ids) throw fail({ class: "setup_required", message: "the Microsoft Advertising account id must be stored as customerId:accountId" });
  return {
    token,
    headers: { DeveloperToken: developerToken, CustomerId: ids.customerId, CustomerAccountId: ids.accountId },
    customerId: ids.customerId,
    accountId: ids.accountId,
    key: `${accountId}|${ids.customerId}|${ids.accountId}`,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Report jobs

export interface ReportJob {
  id: string;
  /** What the job reports on (report kind, account and start date). */
  key: string;
  submittedAt: string;
  lastPolledAt: string | null;
}

/** Jobs and finished campaign results held in this process (metrics() has no cursor to carry them). */
const jobs = new Map<string, ReportJob>();
const campaignResults = new Map<string, { values: Map<string, Values>; observedAt: string }>();

/** Forget every job and result held in memory (tests). */
export function resetReportJobs(): void {
  jobs.clear();
  campaignResults.clear();
}

function pruneJobs(nowMs: number): void {
  for (const [k, j] of jobs) if (nowMs - Date.parse(j.submittedAt) >= JOB_TTL_MS) jobs.delete(k);
}

function baseRequest(type: string, name: string, columns: string[], aggregation: string, s: Session, start: string, end: string) {
  return {
    // unconfirmed: booleans are sent as JSON booleans (the REST template shows every scalar as "ValueHere").
    ExcludeColumnHeaders: false,
    ExcludeReportFooter: true,
    ExcludeReportHeader: true,
    Format: "Csv",
    FormatVersion: "2.0",
    ReportName: name,
    // Today is part of the range, and complete data cannot be required for it (error 2004).
    ReturnOnlyCompleteData: false,
    Type: type,
    Aggregation: aggregation,
    Columns: columns,
    // unconfirmed: the REST template shows long ids as quoted strings ("LongValueHere"); sent as strings.
    Scope: { AccountIds: [s.accountId] },
    // "If you specify a custom date range, you must not set the ReportTime.PredefinedTime element."
    Time: { CustomDateRangeStart: reportDate(start), CustomDateRangeEnd: reportDate(end), ReportTimeZone: REPORT_TIME_ZONE },
  };
}

export const ACCOUNT_COLUMNS = ["TimePeriod", "AccountId", "CurrencyCode", "Impressions", "Clicks", "Spend", "ConversionsQualified"];
export const CAMPAIGN_COLUMNS = ["AccountId", "CampaignId", "CurrencyCode", "Impressions", "Clicks", "Spend", "ConversionsQualified"];
const accountDaily = (s: Session, start: string, end: string) => baseRequest("AccountPerformanceReportRequest", "Overvoid account daily", ACCOUNT_COLUMNS, "Daily", s, start, end);
const campaignSummary = (s: Session, start: string, end: string) => baseRequest("CampaignPerformanceReportRequest", "Overvoid campaign totals", CAMPAIGN_COLUMNS, "Summary", s, start, end);

async function submit(ctx: ProviderContext, s: Session, reportRequest: unknown, counter: { calls: number }): Promise<string> {
  counter.calls++;
  const r = await request(ctx, { hostKey: HOST, path: SUBMIT_PATH, method: "POST", token: s.token, headers: s.headers, json: { ReportRequest: reportRequest } });
  const ok = okResponse(r);
  if (!ok) throw fail(failure(ctx, r));
  const id = ok.body?.ReportRequestId;
  if (typeof id !== "string" || !id) throw fail({ class: "transient", message: "SubmitGenerateReport returned no ReportRequestId" });
  return id;
}

async function poll(ctx: ProviderContext, s: Session, id: string, counter: { calls: number }): Promise<{ status: string; url: string | null }> {
  counter.calls++;
  const r = await request(ctx, { hostKey: HOST, path: POLL_PATH, method: "POST", token: s.token, headers: s.headers, json: { ReportRequestId: id } });
  const ok = okResponse(r);
  if (!ok) {
    const f = failure(ctx, r);
    // An unknown or removed report id is submitted again.
    if (f.class === "not_found") return { status: "Error", url: null };
    throw fail(f);
  }
  const st = ok.body?.ReportRequestStatus ?? {};
  return { status: String(st.Status ?? ""), url: typeof st.ReportDownloadUrl === "string" && st.ReportDownloadUrl ? st.ReportDownloadUrl : null };
}

/** Fetch and unzip the report. No credential is sent to the download host; the URL itself is never logged. */
async function download(ctx: ProviderContext, url: string, counter: { calls: number }): Promise<string> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw fail({ class: "transient", message: "the report download URL is not a URL" });
  }
  if (u.protocol !== "https:") throw fail({ class: "hard_refusal", message: "the report download URL is not https; not followed" });
  counter.calls++;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new DOMException("timeout", "TimeoutError")), DOWNLOAD_TIMEOUT_MS);
  let bytes: Uint8Array;
  try {
    const res = await ctx.fetch(u.toString(), { method: "GET", signal: ac.signal, redirect: "follow" });
    if (!res.ok) throw fail({ class: res.status === 429 ? "rate_limited" : "transient", message: `the report download returned HTTP ${res.status} (the URL is valid five minutes; the next poll gets a new one)` });
    bytes = new Uint8Array(await res.arrayBuffer());
  } catch (e) {
    if ((e as { failure?: FailureInfo }).failure) throw e;
    throw fail({ class: "transient", message: `the report download failed: ${(e as Error)?.name ?? "error"}` });
  } finally {
    clearTimeout(timer);
  }
  if (bytes.length > MAX_ZIP_BYTES) throw fail({ class: "content_defect", message: `the report file is larger than ${MAX_ZIP_BYTES} bytes` });
  let files: ZipEntry[];
  try {
    files = await unzip(bytes);
  } catch (e) {
    throw fail({ class: "content_defect", message: `the report file is not a readable ZIP archive: ${(e as Error).message}` });
  }
  const f = files.find((x) => /\.csv$/i.test(x.name)) ?? files[0];
  if (!f) throw fail({ class: "content_defect", message: "the report ZIP archive is empty" });
  return new TextDecoder("utf-8").decode(f.data);
}

type Advanced = { state: "pending"; job: ReportJob } | { state: "done"; csv: string | null; job: ReportJob };

/**
 * One step of a report job: submit when there is no live job; otherwise poll it if the last poll was at least two
 * minutes ago, and download it on Success. An Error status or an unknown id submits the report again.
 */
async function advance(ctx: ProviderContext, s: Session, key: string, given: ReportJob | null, build: () => unknown, counter: { calls: number }): Promise<Advanced> {
  const nowMs = ctx.now().getTime();
  const mem = `${s.key}|${key}`;
  pruneJobs(nowMs);
  let job = given && given.key === key ? given : (jobs.get(mem) ?? null);
  if (job && (typeof job.id !== "string" || !job.id || !Number.isFinite(Date.parse(job.submittedAt)) || nowMs - Date.parse(job.submittedAt) >= JOB_TTL_MS)) job = null;
  const fresh = async (): Promise<Advanced> => {
    const j: ReportJob = { id: await submit(ctx, s, build(), counter), key, submittedAt: new Date(nowMs).toISOString(), lastPolledAt: null };
    jobs.set(mem, j);
    return { state: "pending", job: j };
  };
  if (!job) return fresh();
  const last = Date.parse(job.lastPolledAt ?? job.submittedAt);
  if (Number.isFinite(last) && nowMs - last < MIN_POLL_SECONDS * 1000) return { state: "pending", job };
  const st = await poll(ctx, s, job.id, counter);
  const polled: ReportJob = { ...job, lastPolledAt: new Date(nowMs).toISOString() };
  if (st.status === "Pending") {
    jobs.set(mem, polled);
    return { state: "pending", job: polled };
  }
  if (st.status === "Success") {
    jobs.set(mem, polled);
    // "Even when the Status is set to Success, this element can be nil if no data is available."
    const csv = st.url ? await download(ctx, st.url, counter) : null;
    jobs.delete(mem);
    return { state: "done", csv, job: polled };
  }
  // Error ("You will need to submit your report request again"), an unknown id, or an undocumented status.
  jobs.delete(mem);
  return fresh();
}

// ---------------------------------------------------------------------------------------------------------------
// Report files

/** Rows of a CSV text (RFC 4180 quoting; CRLF or LF; blank lines skipped; a leading BOM removed). */
export function parseCsv(text: string): string[][] {
  const t = text.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const endRow = () => {
    row.push(field);
    field = "";
    if (row.some((c) => c !== "")) rows.push(row);
    row = [];
  };
  for (let i = 0; i < t.length; i++) {
    const ch = t[i]!;
    if (quoted) {
      if (ch === '"') {
        if (t[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && t[i + 1] === "\n") i++;
      endRow();
    } else field += ch;
  }
  if (field !== "" || row.length) endRow();
  return rows;
}

/** Records keyed by the column headers; the header row is the first row that has every required column. */
export function csvRecords(text: string, required: string[]): Array<Record<string, string>> {
  const rows = parseCsv(text);
  const h = rows.findIndex((r) => required.every((c) => r.includes(c)));
  if (h < 0) return [];
  const header = rows[h]!;
  return rows.slice(h + 1).filter((r) => r.length >= header.length).map((r) => Object.fromEntries(header.map((c, i) => [c, r[i] ?? ""])));
}

type Values = Record<string, number | null>;

function values(rec: Record<string, string>): Values {
  return {
    spend_minor: decimalToMinor(rec.Spend, currencyExponent(rec.CurrencyCode)),
    impressions: toNum(rec.Impressions),
    clicks: toNum(rec.Clicks),
    conversions: toNum(rec.ConversionsQualified),
    engagements: null,
  };
}

const addValues = (a: Values, b: Values): Values => Object.fromEntries(Object.keys(a).map((k) => [k, a[k] === null || b[k] === null || b[k] === undefined ? null : a[k]! + b[k]!]));

// ---------------------------------------------------------------------------------------------------------------
// ZIP (stored and deflate entries; the report file is "compressed by using zip compression")

export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

async function inflateRaw(raw: Uint8Array, limit: number): Promise<Uint8Array> {
  const reader = new Blob([raw.slice()]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) {
      await reader.cancel();
      throw new Error("an entry is larger than its declared size");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

/** Entries of a ZIP archive, read through its central directory. ZIP64 and encrypted entries are refused. */
export async function unzip(buf: Uint8Array): Promise<ZipEntry[]> {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("no end of central directory record");
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  if (count === 0xffff || p === 0xffffffff) throw new Error("ZIP64 archives are not supported");
  const out: ZipEntry[] = [];
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || dv.getUint32(p, true) !== 0x02014b50) throw new Error("bad central directory entry");
    const flags = dv.getUint16(p + 8, true);
    const method = dv.getUint16(p + 10, true);
    const crc = dv.getUint32(p + 16, true);
    const csize = dv.getUint32(p + 20, true);
    const usize = dv.getUint32(p + 24, true);
    const nlen = dv.getUint16(p + 28, true);
    const elen = dv.getUint16(p + 30, true);
    const clen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(buf.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + elen + clen;
    if (flags & 1) throw new Error("encrypted entries are not supported");
    if (csize === 0xffffffff || usize === 0xffffffff || local === 0xffffffff) throw new Error("ZIP64 entries are not supported");
    if (usize > MAX_UNZIPPED_BYTES) throw new Error(`an entry is larger than ${MAX_UNZIPPED_BYTES} bytes`);
    if (local + 30 > buf.length || dv.getUint32(local, true) !== 0x04034b50) throw new Error("bad local file header");
    const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    if (start + csize > buf.length) throw new Error("truncated entry");
    const raw = buf.subarray(start, start + csize);
    let data: Uint8Array;
    if (method === 0) data = raw;
    else if (method === 8) data = await inflateRaw(raw, usize);
    else throw new Error(`compression method ${method} is not supported`);
    if (data.length !== usize || crc32(data) !== crc) throw new Error("size or CRC-32 mismatch");
    if (!name.endsWith("/")) out.push({ name, data });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Bulk file (assisted work: a file for a person to import by hand; nothing is sent)

/** Search-campaign proposal for the Bulk file. Amounts are minor units of the account currency. */
export interface MicrosoftBulkProposal {
  /** The Microsoft Advertising account id (the Campaign record's Parent Id). */
  accountId: string;
  campaignName: string;
  /** ISO 4217 code of the account currency. */
  currency: string;
  dailyBudgetMinor: number;
  /** Campaign languages as the Bulk file spells them ("English", "French", ... or "All"). */
  languages: string[];
  bidStrategyType?: "EnhancedCpc" | "MaxClicks" | "MaxConversions" | null;
  adGroupName: string;
  /** YYYY-MM-DD, inclusive, in the campaign's time zone; empty means the day the ad group becomes active. */
  startDate?: string | null;
  /** YYYY-MM-DD, inclusive: the ads expire at 11:59 PM on this date in the campaign's time zone. */
  endDate: string;
  cpcBidMinor?: number | null;
  finalUrl: string;
  headlines: string[];
  descriptions: string[];
  path1?: string | null;
  path2?: string | null;
  keywords: Array<{ text: string; matchType: "Broad" | "Exact" | "Phrase" }>;
}

export type BulkFileResult = { ok: true; file: { name: string; contentType: string; content: string }; notes: string[] } | { ok: false; defects: string[] };

/** Campaign Language strings for Search campaigns (Bulk Campaign record). */
const SEARCH_LANGUAGES = new Set(["All", "Bulgarian", "Croatian", "Czech", "Danish", "Dutch", "English", "Estonian", "Finnish", "French", "German", "Greek", "Hungarian", "Italian", "Latvian", "Lithuanian", "Maltese", "Norwegian", "Polish", "Portuguese", "Romanian", "Slovak", "Slovenian", "Spanish", "Swedish", "TraditionalChinese"]);
/** Documented limits (Bulk Campaign, Ad Group, Responsive Search Ad and Keyword records; Campaign data object). */
export const BULK_LIMITS = { campaignName: 128, adGroupName: 256, headlines: [3, 15], headlineChars: 30, descriptions: [2, 4], descriptionChars: 90, pathChars: 15, keywordChars: 100, urlChars: 2048 } as const;
const BULK_COLUMNS = ["Type", "Status", "Id", "Parent Id", "Campaign", "Ad Group", "Client Id", "Budget", "Budget Type", "Bid Strategy Type", "Campaign Type", "Language", "Start Date", "End Date", "Cpc Bid", "Final Url", "Headline", "Description", "Path 1", "Path 2", "Keyword", "Match Type", "Name"] as const;

const chars = (s: string) => [...s].length;
const bulkDate = (ymd: string) => `${Number(ymd.slice(5, 7))}/${Number(ymd.slice(8, 10))}/${ymd.slice(0, 4)}`;
const csvField = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/**
 * A Microsoft Advertising Bulk File Schema 6.0 CSV for one Search campaign: Format Version, Campaign, Ad Group,
 * Responsive Search Ad and Keyword records, parents before children, linked by negative reference ids, every record
 * Paused. UTF-8 with a byte order mark ("UTF-8 files must include the byte order mark"). Pure: no call, no state.
 *
 * unconfirmed: that the web application's bulk upload takes this Bulk API schema file as is (the Help Center pages
 * on bulk upload render only in a browser and could not be read); the schema itself is the documented Bulk API one.
 * unconfirmed: the campaign time zone; the Bulk Campaign record lists no time zone column, so the account's applies.
 */
export function bulkFile(p: MicrosoftBulkProposal): BulkFileResult {
  const d: string[] = [];
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const accountId = str(p.accountId);
  if (!/^\d+$/.test(accountId)) d.push("accountId must be the numeric Microsoft Advertising account id");
  const campaignName = str(p.campaignName);
  if (!campaignName || chars(campaignName) > BULK_LIMITS.campaignName) d.push(`campaignName must have 1 to ${BULK_LIMITS.campaignName} characters`);
  const adGroupName = str(p.adGroupName);
  if (!adGroupName || chars(adGroupName) > BULK_LIMITS.adGroupName) d.push(`adGroupName must have 1 to ${BULK_LIMITS.adGroupName} characters`);
  const exponent = currencyExponent(str(p.currency).toUpperCase());
  if (exponent === null) d.push(`unknown currency ${String(p.currency)}`);
  if (!(Number.isInteger(p.dailyBudgetMinor) && p.dailyBudgetMinor > 0)) d.push("dailyBudgetMinor must be a positive integer");
  const cpc = p.cpcBidMinor ?? null;
  if (cpc !== null && !(Number.isInteger(cpc) && cpc > 0)) d.push("cpcBidMinor must be a positive integer when given");
  const languages = (Array.isArray(p.languages) ? p.languages : []).map(str).filter(Boolean);
  if (!languages.length) d.push("at least one campaign language is needed (or All)");
  const badLang = languages.filter((l) => !SEARCH_LANGUAGES.has(l));
  if (badLang.length) d.push(`languages not supported for Search campaigns: ${badLang.join(", ")}`);
  if (languages.includes("All") && languages.length > 1) d.push("All must be the only language when it is used");
  const bid = p.bidStrategyType ?? null;
  if (bid !== null && !["EnhancedCpc", "MaxClicks", "MaxConversions"].includes(bid)) d.push(`bid strategy ${String(bid)} is not one this file writes (EnhancedCpc, MaxClicks, MaxConversions)`);
  const start = p.startDate ? str(p.startDate) : null;
  const end = str(p.endDate);
  if (start !== null && !isYmd(start)) d.push("startDate must be YYYY-MM-DD");
  if (!isYmd(end)) d.push("endDate must be YYYY-MM-DD");
  if (start !== null && isYmd(start) && isYmd(end) && start > end) d.push("startDate is after endDate");
  const finalUrl = str(p.finalUrl);
  if (!/^https:\/\/[^\s;]+$/.test(finalUrl) || finalUrl.length > BULK_LIMITS.urlChars) d.push(`finalUrl must be an https URL of at most ${BULK_LIMITS.urlChars} characters without spaces or semicolons`);
  const headlines = (Array.isArray(p.headlines) ? p.headlines : []).map(str).filter(Boolean);
  const descriptions = (Array.isArray(p.descriptions) ? p.descriptions : []).map(str).filter(Boolean);
  if (headlines.length < BULK_LIMITS.headlines[0] || headlines.length > BULK_LIMITS.headlines[1]) d.push(`a responsive search ad needs ${BULK_LIMITS.headlines[0]} to ${BULK_LIMITS.headlines[1]} headlines; this one has ${headlines.length}`);
  if (descriptions.length < BULK_LIMITS.descriptions[0] || descriptions.length > BULK_LIMITS.descriptions[1]) d.push(`a responsive search ad needs ${BULK_LIMITS.descriptions[0]} to ${BULK_LIMITS.descriptions[1]} descriptions; this one has ${descriptions.length}`);
  for (const h of headlines) if (chars(h) > BULK_LIMITS.headlineChars) d.push(`headline over ${BULK_LIMITS.headlineChars} characters: "${h}"`);
  for (const x of descriptions) if (chars(x) > BULK_LIMITS.descriptionChars) d.push(`description over ${BULK_LIMITS.descriptionChars} characters: "${x}"`);
  const path1 = p.path1 ? str(p.path1) : "";
  const path2 = p.path2 ? str(p.path2) : "";
  for (const [k, v] of [["path1", path1], ["path2", path2]] as const) if (v && (chars(v) > BULK_LIMITS.pathChars || /[/\n\r]/.test(v))) d.push(`${k} must have at most ${BULK_LIMITS.pathChars} characters and no / or line break`);
  if (path2 && !path1) d.push("path2 needs path1");
  const keywords = (Array.isArray(p.keywords) ? p.keywords : []).map((k) => ({ text: str(k?.text), matchType: k?.matchType }));
  for (const k of keywords) {
    if (!k.text || chars(k.text) > BULK_LIMITS.keywordChars) d.push(`keyword must have 1 to ${BULK_LIMITS.keywordChars} characters: "${k.text}"`);
    if (!["Broad", "Exact", "Phrase"].includes(String(k.matchType))) d.push(`match type ${String(k.matchType)} is not Broad, Exact or Phrase`);
  }
  // The file is opened in spreadsheet programs before it is imported; copy that a spreadsheet would run as a formula
  // is refused rather than prefixed, because a prefix would be imported into the ad itself (src/core/export.ts).
  const copy: Array<[string, string]> = [["campaignName", campaignName], ["adGroupName", adGroupName], ...headlines.map((h): [string, string] => ["headline", h]), ...descriptions.map((x): [string, string] => ["description", x]), ["path1", path1], ["path2", path2], ...keywords.map((k): [string, string] => ["keyword", k.text])];
  for (const [k, v] of copy) if (v && formulaLeading(v)) d.push(`${k} starts with a character a spreadsheet reads as a formula (= + - @): "${v}"`);
  if (d.length || exponent === null) return { ok: false, defects: d };

  const CAMPAIGN_REF = "-111";
  const AD_GROUP_REF = "-1111";
  const rows: Array<Partial<Record<(typeof BULK_COLUMNS)[number], string>>> = [
    { Type: "Format Version", Name: "6.0" },
    { Type: "Campaign", Status: "Paused", Id: CAMPAIGN_REF, "Parent Id": accountId, Campaign: campaignName, Budget: minorToDecimal(p.dailyBudgetMinor, exponent), "Budget Type": "DailyBudgetStandard", "Bid Strategy Type": bid ?? "", "Campaign Type": "Search", Language: languages.join(";") },
    { Type: "Ad Group", Status: "Paused", Id: AD_GROUP_REF, "Parent Id": CAMPAIGN_REF, Campaign: campaignName, "Ad Group": adGroupName, "Start Date": start ? bulkDate(start) : "", "End Date": bulkDate(end), "Cpc Bid": cpc !== null ? minorToDecimal(cpc, exponent) : "" },
    {
      Type: "Responsive Search Ad",
      Status: "Paused",
      "Parent Id": AD_GROUP_REF,
      Campaign: campaignName,
      "Ad Group": adGroupName,
      "Final Url": finalUrl,
      Headline: JSON.stringify(headlines.map((text) => ({ text }))),
      Description: JSON.stringify(descriptions.map((text) => ({ text }))),
      "Path 1": path1,
      "Path 2": path2,
    },
    ...keywords.map((k) => ({ Type: "Keyword", Status: "Paused", "Parent Id": AD_GROUP_REF, Campaign: campaignName, "Ad Group": adGroupName, Keyword: k.text, "Match Type": String(k.matchType) })),
  ];
  const lines = [BULK_COLUMNS.join(","), ...rows.map((r) => BULK_COLUMNS.map((c) => csvField(r[c] ?? "")).join(","))];
  const slug = campaignName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "campaign";
  return {
    ok: true,
    file: { name: `${slug}.microsoft-ads-bulk.csv`, contentType: "text/csv; charset=utf-8", content: `\uFEFF${lines.join("\r\n")}\r\n` },
    notes: [
      "Every record is Paused: nothing serves until a person activates it in Microsoft Advertising.",
      "Budget Type DailyBudgetStandard: the daily spend can exceed the daily budget by up to 20%, and the accumulated daily spend will not exceed the calculated monthly budget limit. LifetimeBudgetStandard (a lifetime total) is only available for Audience campaigns that use unshared campaign-level budgets, so this Search campaign carries no platform-enforced total.",
      "The ad group End Date ends delivery at 11:59 PM on that date in the campaign's time zone.",
      "The file has no location criterion records: location targeting is set by the person who imports it.",
    ],
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Adapter

interface ReadCursor {
  since?: string;
  pending?: ReportJob;
}

function sinceDate(v: unknown): string | null {
  if (isYmd(v)) return v;
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v) && !Number.isNaN(Date.parse(v))) return utcDate(new Date(v));
  return null;
}

const METRICS = ["spend_minor", "impressions", "clicks", "conversions", "engagements"] as const;
/** Campaign ids as the report writes them (digits). */
const campaignKey = (id: string) => String(id).trim();

export const microsoftadsAdapter: ProviderAdapter = {
  id: "microsoftads",
  hostKeys: [HOST],
  operations: MICROSOFTADS_OPERATIONS,

  async execute() {
    return { outcome: "failed", failure: { class: "policy_denial", message: "reporting only" } };
  },

  async reconcile() {
    return { state: "not_found", evidence: { reason: "reporting only; nothing is ever sent" } };
  },

  async read(ctx, input): Promise<ReadResult> {
    if (input.operation !== OP_REPORTING) throw new Error(`microsoftads: unknown read operation ${input.operation}`);
    const s = await session(ctx, input.accountId, input.externalAccountId);
    const cursor = (input.cursor ?? {}) as ReadCursor;
    const rawSince = input.params.since ?? cursor.since;
    if (rawSince === undefined || rawSince === null) throw fail({ class: "setup_required", message: "no start date (params.since) and no cursor" });
    const asked = sinceDate(rawSince);
    if (!asked) throw fail({ class: "content_defect", message: `since is not a date: ${String(rawSince)}` });
    const now = ctx.now();
    const today = utcDate(now);
    const floor = retentionStart(now);
    const since = asked < floor ? floor : asked;
    if (since > today) return { items: [], cursor: { since: asked }, usage: { reads: 0 } };
    const counter = { calls: 0 };
    const key = `account-daily|${since}`;
    const step = await advance(ctx, s, key, cursor.pending ?? null, () => accountDaily(s, since, today), counter);
    if (step.state === "pending") return { items: [], cursor: { since: asked, pending: step.job }, usage: { reads: counter.calls } };
    const byDate = new Map<string, { values: Values; currency: string }>();
    for (const rec of step.csv ? csvRecords(step.csv, ["TimePeriod", "AccountId", "Spend"]) : []) {
      const date = rec.TimePeriod ?? "";
      if (!isYmd(date) || rec.AccountId !== s.accountId) continue;
      const v = values(rec);
      const prev = byDate.get(date);
      byDate.set(date, { values: prev ? addValues(prev.values, v) : v, currency: rec.CurrencyCode ?? "" });
    }
    const observedAt = step.job.submittedAt;
    const items: DiscoveryItem[] = [...byDate.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, r]) => ({
        externalId: `microsoftads:${s.accountId}:${date}`,
        observedAt,
        url: "",
        text: `Microsoft Advertising account ${s.accountId} ${date}`,
        kind: "account_day",
        metrics: r.values,
        meta: { provider: "microsoftads", accountId: s.accountId, customerId: s.customerId, date, currency: r.currency || null, timeZone: "UTC", ...(since !== asked ? { truncatedFrom: asked } : {}) },
      }));
    // Clicks take up to two hours and conversions three to process, and the job may have run past midnight: the
    // next read starts again at the day before the report's own end date.
    const reportEnd = utcDate(new Date(Date.parse(step.job.submittedAt)));
    return { items, cursor: { since: addDays(reportEnd < today ? reportEnd : today, -1) }, usage: { reads: counter.calls } };
  },

  async metrics(ctx, input) {
    const s = await session(ctx, input.accountId, input.externalAccountId);
    const now = ctx.now();
    const counter = { calls: 0 };
    const mem = `${s.key}|campaign-summary`;
    const step = await advance(ctx, s, "campaign-summary", null, () => campaignSummary(s, retentionStart(now), utcDate(now)), counter);
    if (step.state === "done") {
      const found = new Map<string, Values>();
      for (const rec of step.csv ? csvRecords(step.csv, ["CampaignId", "Spend"]) : []) {
        if (rec.AccountId !== undefined && rec.AccountId !== s.accountId) continue;
        const id = campaignKey(rec.CampaignId ?? "");
        if (!id) continue;
        const v = values(rec);
        const prev = found.get(id);
        found.set(id, prev ? addValues(prev, v) : v);
      }
      campaignResults.set(mem, { values: found, observedAt: step.job.submittedAt });
    }
    // The latest finished report answers; until one has finished every value is unknown (null).
    const result = campaignResults.get(mem) ?? null;
    const observedAt = result?.observedAt ?? now.toISOString();
    const items: MetricItem[] = [];
    for (const id of input.externalIds) {
      const v = result?.values.get(campaignKey(id));
      for (const metric of METRICS) items.push({ externalId: id, metric, value: v ? (v[metric] ?? null) : null, observedAt });
    }
    return { items };
  },

  async probe(ctx, input) {
    if (!(await ctx.credential(input.accountId))) return { ok: false, detail: "missing_credential" };
    if (!(await ctx.credential(DEVELOPER_TOKEN_KEY))) return { ok: false, detail: "missing_credential: developer token (app:microsoftads)" };
    if (!parseExternalAccountId(input.externalAccountId)) return { ok: false, detail: "the account id must be stored as customerId:accountId" };
    try {
      const s = await session(ctx, input.accountId, input.externalAccountId);
      const today = utcDate(ctx.now());
      await submit(ctx, s, baseRequest("AccountPerformanceReportRequest", "Overvoid access check", ["AccountId", "CurrencyCode", "Impressions"], "Summary", s, today, today), { calls: 0 });
      return { ok: true, detail: `account ${s.accountId} (customer ${s.customerId}) accepted a report request` };
    } catch (e) {
      const f = (e as { failure?: FailureInfo }).failure;
      return { ok: false, detail: f ? `${f.class}: ${f.message}` : String((e as Error).message) };
    }
  },
};
