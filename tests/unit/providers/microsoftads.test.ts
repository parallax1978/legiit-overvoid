/**
 * Contract tests: the real Microsoft Advertising reporting adapter against the Microsoft Advertising emulator through
 * the fetch router. The router's ledger is the judge of what reached the provider.
 */
import { deflateRawSync } from "node:zlib";
import { beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../../packages/emulators/src/router";
import { asciiZip, createMicrosoftadsEmulator, type MicrosoftadsEmulator } from "../../../packages/emulators/src/microsoftads";
import { bulkFile, HOSTS, MICROSOFTADS_OPERATIONS, microsoftadsAdapter, type MicrosoftBulkProposal } from "@/providers/microsoftads";
import { crc32, csvRecords, currencyExponent, decimalToMinor, minorToDecimal, parseCsv, resetReportJobs, retentionStart, unzip } from "@/providers/microsoftads/adapter";
import type { DiscoveryItem, ProviderContext } from "@/providers/types";

const HOST = "microsoftads.emulator.local";
const OP = "microsoftads.reporting.read";
const CUSTOMER = "5550001";
const ACC = "1230001";
const EXT = `${CUSTOMER}:${ACC}`;
const SUBMIT = "/Reporting/v13/GenerateReport/Submit";
const POLL = "/Reporting/v13/GenerateReport/Poll";

let now: Date;
let router: Router;
let emu: MicrosoftadsEmulator;
let creds: Record<string, string | null>;
let ctx: ProviderContext;

beforeEach(() => {
  resetReportJobs();
  now = new Date("2026-12-19T18:30:00Z");
  router = createRouter();
  emu = createMicrosoftadsEmulator({ now: () => now });
  router.register(HOST, emu.handle);
  emu.addAccount({ id: ACC, customerId: CUSTOMER, currency: "USD" });
  emu.addAccount({ id: "1230002", customerId: CUSTOMER, currency: "USD" });
  emu.authorize("ms-token-test", ACC);
  emu.developerTokens.add("dev-token-test");
  creds = { "acct-ms": "ms-token-test", "app:microsoftads": "dev-token-test" };
  ctx = { fetch: router.fetch, baseUrl: (k) => `https://${k}.emulator.local`, credential: async (id) => creds[id] ?? null, now: () => now };
});

const read = (params: Record<string, unknown> = { since: "2026-12-17" }, cursor: Record<string, unknown> = {}, ext = EXT) => microsoftadsAdapter.read!(ctx, { operation: OP, accountId: "acct-ms", externalAccountId: ext, cursor, params });
const metrics = (ids: string[]) => microsoftadsAdapter.metrics!(ctx, { operation: OP, accountId: "acct-ms", externalAccountId: EXT, externalIds: ids });
const seed = (campaignId: string, date: string, spendMinor: number, impressions = 100, clicks = 5, conversions = 1) => emu.seed({ accountId: ACC, campaignId, date, spendMinor, impressions, clicks, conversions });
const later = (seconds: number) => void (now = new Date(now.getTime() + seconds * 1000));
const calls = (path?: string) => router.ledger.filter((e) => !path || e.path === path);
async function failureOf(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    return (e as { failure?: { class: string; retryAfterSeconds?: number | null; message: string } }).failure;
  }
  throw new Error("expected a failure");
}

describe("Microsoft Advertising reporting adapter: declarations", () => {
  it("declares one fully tagged metrics read and no write operation", () => {
    expect(MICROSOFTADS_OPERATIONS).toHaveLength(1);
    const op = MICROSOFTADS_OPERATIONS[0]!;
    expect(op.id).toBe(OP);
    expect(op.channel).toBe("microsoft_ads");
    expect(op.spendEffect).toBe("none");
    expect(op.actionKinds).toEqual([]);
    expect(op.verification).toBe("none");
    expect(op.isRead).toBe(true);
    expect(op.readKind).toBe("metrics");
    expect(op.restriction.sources.length).toBeGreaterThan(0);
    expect(op.restriction.sources.every((s) => s.readAt === "2026-12-19" && s.url.startsWith("https://learn.microsoft.com/en-us/advertising/"))).toBe(true);
    expect(op.restriction.alternative).toBeTruthy();
    expect(op.endpoint).toEqual({ method: "POST", url: "https://reporting.api.bingads.microsoft.com/Reporting/v13/GenerateReport/Submit", docs: "https://learn.microsoft.com/en-us/advertising/reporting-service/submitgeneratereport?view=bingads-13" });
    expect(op.limits?.source.readAt).toBe("2026-12-19");
    expect(HOSTS).toEqual({ microsoftads: "https://reporting.api.bingads.microsoft.com" });
  });

  it("is reporting only: execute refuses and reconcile finds nothing, with no calls", async () => {
    const r = await microsoftadsAdapter.execute(ctx, { operation: OP, accountId: "acct-ms", externalAccountId: EXT, actionKey: "k", payload: { budget: 1 } });
    expect(r).toEqual({ outcome: "failed", failure: { class: "policy_denial", message: "reporting only" } });
    const c = await microsoftadsAdapter.reconcile(ctx, { operation: OP, accountId: "acct-ms", externalAccountId: EXT, actionKey: "k", externalId: null, contentHash: "h", publicUrl: null, payload: {} });
    expect(c.state).toBe("not_found");
    expect(router.ledger).toHaveLength(0);
  });
});

describe("Microsoft Advertising reporting adapter: money and files", () => {
  it("converts decimal amounts to minor units by the currency's exponent, rounding half up", () => {
    expect(decimalToMinor("12.34", 2)).toBe(1234);
    expect(decimalToMinor("1,000.005", 2)).toBe(100001);
    expect(decimalToMinor("0.004", 2)).toBe(0);
    expect(decimalToMinor("1500", 0)).toBe(1500);
    expect(decimalToMinor("1.2345", 3)).toBe(1235);
    expect(decimalToMinor("", 2)).toBeNull();
    expect(decimalToMinor("12.3", null)).toBeNull();
    expect(minorToDecimal(5000, 2)).toBe("50.00");
    expect(minorToDecimal(7, 2)).toBe("0.07");
    expect(minorToDecimal(1500, 0)).toBe("1500");
    expect(currencyExponent("JPY")).toBe(0);
    expect(currencyExponent("XYZ1")).toBeNull();
  });

  it("parses quoted CSV with CRLF, a byte order mark, header metadata and a footer", () => {
    const text = '\uFEFF"Report Name: x"\r\n\r\n"TimePeriod","Spend"\r\n"2026-12-17","1,234.50"\r\n"a ""q"", b","2"\n\r\n"@2026 Microsoft Corporation. All rights reserved. "\r\n';
    expect(parseCsv(text)[3]).toEqual(['a "q", b', "2"]);
    expect(csvRecords(text, ["TimePeriod", "Spend"])).toEqual([
      { TimePeriod: "2026-12-17", Spend: "1,234.50" },
      { TimePeriod: 'a "q", b', Spend: "2" },
    ]);
  });

  it("reads stored and deflated ZIP entries and refuses a CRC mismatch", async () => {
    const stored = new TextEncoder().encode(asciiZip("a.csv", '"x"\r\n"1"\r\n'));
    const s = await unzip(stored);
    expect(s[0]!.name).toBe("a.csv");
    expect(new TextDecoder().decode(s[0]!.data).startsWith('"x"\r\n"1"')).toBe(true);

    const data = new TextEncoder().encode('"TimePeriod","Spend"\r\n"2026-12-17","3.50"\r\n'.repeat(20));
    const comp = deflateRawSync(data);
    const name = new TextEncoder().encode("r.csv");
    const le = (n: number, b: number) => Array.from({ length: b }, (_, i) => (n >>> (8 * i)) & 0xff);
    const crc = crc32(data);
    const local = [0x50, 0x4b, 0x03, 0x04, ...le(20, 2), ...le(0, 2), ...le(8, 2), ...le(0, 2), ...le(0x21, 2), ...le(crc, 4), ...le(comp.length, 4), ...le(data.length, 4), ...le(name.length, 2), ...le(0, 2), ...name];
    const central = [0x50, 0x4b, 0x01, 0x02, ...le(20, 2), ...le(20, 2), ...le(0, 2), ...le(8, 2), ...le(0, 2), ...le(0x21, 2), ...le(crc, 4), ...le(comp.length, 4), ...le(data.length, 4), ...le(name.length, 2), ...le(0, 2), ...le(0, 2), ...le(0, 2), ...le(0, 2), ...le(0, 4), ...le(0, 4), ...name];
    const end = [0x50, 0x4b, 0x05, 0x06, ...le(0, 2), ...le(0, 2), ...le(1, 2), ...le(1, 2), ...le(central.length, 4), ...le(local.length + comp.length, 4), ...le(0, 2)];
    const zip = new Uint8Array([...local, ...comp, ...central, ...end]);
    const d = await unzip(zip);
    expect(d[0]!.data).toEqual(data);

    const bad = zip.slice();
    bad[local.length] = bad[local.length]! ^ 0xff; // corrupt the compressed data
    await expect(unzip(bad)).rejects.toThrow();
  });
});

describe("Microsoft Advertising reporting adapter: read", () => {
  it("submits a daily account report, polls it no sooner than two minutes later, and maps the rows", async () => {
    seed("c1", "2026-12-17", 1050, 1000, 20, 2);
    seed("c2", "2026-12-17", 950, 500, 10, 1);
    seed("c1", "2026-12-18", 499, 300, 7, 0);
    seed("c1", "2026-12-10", 9999); // before since
    const first = await read();
    expect(first.items).toEqual([]);
    expect(first.usage.reads).toBe(1);
    const pending = first.cursor as { since: string; pending: { id: string } };
    expect(pending.since).toBe("2026-12-17");
    expect(pending.pending.id).toBeTruthy();
    const sub = calls(SUBMIT)[0]!;
    expect(sub.method).toBe("POST");
    expect(sub.body.ReportRequest).toMatchObject({
      Type: "AccountPerformanceReportRequest",
      Aggregation: "Daily",
      Format: "Csv",
      FormatVersion: "2.0",
      ExcludeReportHeader: true,
      ExcludeReportFooter: true,
      ExcludeColumnHeaders: false,
      ReturnOnlyCompleteData: false,
      Columns: ["TimePeriod", "AccountId", "CurrencyCode", "Impressions", "Clicks", "Spend", "ConversionsQualified"],
      Scope: { AccountIds: [ACC] },
      Time: { CustomDateRangeStart: { Day: 17, Month: 12, Year: 2026 }, CustomDateRangeEnd: { Day: 19, Month: 12, Year: 2026 }, ReportTimeZone: "GreenwichMeanTimeDublinEdinburghLisbonLondon" },
    });
    expect(sub.body.ReportRequest.Time.PredefinedTime).toBeUndefined();

    later(60);
    const early = await read({}, first.cursor);
    expect(early.items).toEqual([]);
    expect(router.ledger).toHaveLength(1); // no poll before two minutes

    later(60);
    const done = await read({}, early.cursor);
    const items = done.items as DiscoveryItem[];
    expect(calls(SUBMIT)).toHaveLength(1);
    expect(calls(POLL)).toHaveLength(1);
    expect(done.usage.reads).toBe(2); // poll and download
    expect(emu.downloadsWithCredentials).toBe(0);
    expect(items.map((i) => i.externalId)).toEqual([`microsoftads:${ACC}:2026-12-17`, `microsoftads:${ACC}:2026-12-18`]);
    expect(items[0]!.metrics).toEqual({ spend_minor: 2000, impressions: 1500, clicks: 30, conversions: 3, engagements: null });
    expect(items[1]!.metrics).toEqual({ spend_minor: 499, impressions: 300, clicks: 7, conversions: 0, engagements: null });
    expect(items[0]!.kind).toBe("account_day");
    expect(items[0]!.meta).toMatchObject({ provider: "microsoftads", accountId: ACC, customerId: CUSTOMER, date: "2026-12-17", currency: "USD", timeZone: "UTC" });
    expect(done.cursor).toEqual({ since: "2026-12-18" });
  });

  it("keeps polling while the report is Pending, and submits again after Status Error", async () => {
    seed("c1", "2026-12-18", 100);
    emu.pendingPolls = 1;
    const a = await read();
    later(120);
    const b = await read({}, a.cursor);
    expect(b.items).toEqual([]);
    expect((b.cursor as { pending: { lastPolledAt: string } }).pending.lastPolledAt).toBe(now.toISOString());
    later(120);
    emu.failNext = 1;
    emu.pendingPolls = 0;
    const c = await read({}, b.cursor);
    expect(c.items).toEqual([]);
    expect(calls(SUBMIT)).toHaveLength(2); // Error: submitted again in the same call
    expect((c.cursor as { pending: { id: string } }).pending.id).not.toBe((a.cursor as { pending: { id: string } }).pending.id);
    later(120);
    const d = await read({}, c.cursor);
    expect(d.items).toHaveLength(1);
  });

  it("finds an unfinished job in memory when the caller passes no cursor", async () => {
    seed("c1", "2026-12-18", 100);
    await read({ since: "2026-12-17T08:00:00Z" });
    later(150);
    const r = await read({ since: "2026-12-17T09:00:00Z" });
    expect(calls(SUBMIT)).toHaveLength(1);
    expect(r.items).toHaveLength(1);
  });

  it("clamps a start older than the 36-month retention, and answers Success without a URL with no rows", async () => {
    const first = await read({ since: "2020-01-01" });
    expect(retentionStart(now)).toBe("2024-01-01");
    expect(calls(SUBMIT)[0]!.body.ReportRequest.Time.CustomDateRangeStart).toEqual({ Day: 1, Month: 1, Year: 2024 });
    later(120);
    const r = await read({}, first.cursor);
    expect(r.items).toEqual([]);
    expect(calls()).toHaveLength(2); // no download: no data
    expect(r.cursor).toEqual({ since: "2026-12-18" });
  });

  it("refuses without a start date, and never calls without credentials or a customerId:accountId id", async () => {
    expect((await failureOf(read({})))?.class).toBe("setup_required");
    creds["acct-ms"] = null;
    expect((await failureOf(read()))?.class).toBe("missing_credential");
    creds["acct-ms"] = "ms-token-test";
    creds["app:microsoftads"] = null;
    expect((await failureOf(read()))?.class).toBe("missing_credential");
    creds["app:microsoftads"] = "dev-token-test";
    expect((await failureOf(read({ since: "2026-12-17" }, {}, ACC)))?.class).toBe("setup_required");
    expect(router.ledger).toHaveLength(0);
  });
});

describe("Microsoft Advertising reporting adapter: metrics", () => {
  it("submits a campaign summary, answers null until it finishes, then totals per campaign and null for unknown ids", async () => {
    seed("111", "2025-03-01", 10_000, 1000, 50, 4);
    seed("111", "2026-12-18", 2_345, 200, 9, 1);
    seed("222", "2026-12-18", 500, 50, 2, 0);
    const first = await metrics(["111", "999"]);
    expect(first.items.every((i) => i.value === null)).toBe(true);
    expect(first.items).toHaveLength(10);
    const rq = calls(SUBMIT)[0]!.body.ReportRequest;
    expect(rq).toMatchObject({ Type: "CampaignPerformanceReportRequest", Aggregation: "Summary", Scope: { AccountIds: [ACC] }, Time: { CustomDateRangeStart: { Day: 1, Month: 1, Year: 2024 }, CustomDateRangeEnd: { Day: 19, Month: 12, Year: 2026 } } });
    expect(rq.Columns).not.toContain("TimePeriod");

    later(120);
    const r = await metrics(["111", "999"]);
    const v = (id: string, m: string) => r.items.find((i) => i.externalId === id && i.metric === m)?.value;
    expect(v("111", "spend_minor")).toBe(12_345);
    expect(v("111", "impressions")).toBe(1200);
    expect(v("111", "clicks")).toBe(59);
    expect(v("111", "conversions")).toBe(5);
    expect(v("111", "engagements")).toBeNull();
    for (const m of ["spend_minor", "impressions", "clicks", "conversions", "engagements"]) expect(v("999", m)).toBeNull();

    // The next call starts a fresh report and answers from the last finished one meanwhile.
    const again = await metrics(["111"]);
    expect(calls(SUBMIT)).toHaveLength(2);
    expect(again.items.find((i) => i.metric === "spend_minor")?.value).toBe(12_345);
  });
});

describe("Microsoft Advertising reporting adapter: failures", () => {
  it("maps 401 to auth_expired and 429 with a reset to rate_limited with retryAfterSeconds", async () => {
    router.inject({ host: HOST, path: SUBMIT, kind: "status", status: 401, body: { message: "unauthorized" } });
    expect((await failureOf(read()))?.class).toBe("auth_expired");
    router.inject({ host: HOST, path: SUBMIT, kind: "status", status: 429, headers: { "retry-after": "42" } });
    const f = await failureOf(read());
    expect(f?.class).toBe("rate_limited");
    expect(f?.retryAfterSeconds).toBe(42);
  });

  it("classifies documented fault codes whatever the HTTP status", async () => {
    creds["acct-ms"] = "unknown-token";
    expect((await failureOf(read()))?.class).toBe("auth_expired"); // 105 InvalidCredentials
    creds["acct-ms"] = "ms-token-test";
    emu.expire("ms-token-test");
    expect((await failureOf(read()))?.class).toBe("auth_expired"); // 109 AuthenticationTokenExpired
    emu.tokens.get("ms-token-test")!.expired = false;
    const other = await failureOf(read({ since: "2026-12-17" }, {}, `${CUSTOMER}:1230002`));
    expect(other?.class).toBe("setup_required"); // 2003 ReportingServiceAccountNotAuthorized
    router.inject({ host: HOST, path: SUBMIT, kind: "status", status: 500, body: { Type: "AdApiFaultDetail", Errors: [{ Code: 117, ErrorCode: "CallRateExceeded", Message: "calls per minute" }] } });
    const rate = await failureOf(read());
    expect(rate?.class).toBe("rate_limited");
    expect(rate?.retryAfterSeconds).toBe(60);
  });

  it("maps 207 ConcurrentRequestOverLimit to rate_limited, and payment or plan refusals to their classes", async () => {
    emu.concurrentLimit = 0;
    const f = await failureOf(read());
    expect(f?.class).toBe("rate_limited");
    expect(f?.retryAfterSeconds).toBe(120);
    router.inject({ host: HOST, path: SUBMIT, kind: "status", status: 402, body: { message: "payment required" } });
    expect((await failureOf(read()))?.class).toBe("credits_exhausted");
    router.inject({ host: HOST, path: SUBMIT, kind: "status", status: 403, body: { message: "plan limit reached" } });
    expect((await failureOf(read()))?.class).toBe("plan_limit");
  });
});

describe("Microsoft Advertising reporting adapter: probe", () => {
  it("makes one documented read call (a report submission) and nothing else", async () => {
    const p = await microsoftadsAdapter.probe!(ctx, { operation: OP, accountId: "acct-ms", externalAccountId: EXT });
    expect(p.ok).toBe(true);
    expect(router.ledger.map((e) => `${e.method} ${e.path}`)).toEqual([`POST ${SUBMIT}`]);
    expect(router.ledger[0]!.body.ReportRequest.Type).toBe("AccountPerformanceReportRequest");
    creds["app:microsoftads"] = null;
    const m = await microsoftadsAdapter.probe!(ctx, { operation: OP, accountId: "acct-ms", externalAccountId: EXT });
    expect(m.ok).toBe(false);
    expect(router.ledger).toHaveLength(1);
  });
});

describe("Microsoft Advertising bulk file", () => {
  const proposal = (): MicrosoftBulkProposal => ({
    accountId: ACC,
    campaignName: "Hire an SEO freelancer, test",
    currency: "USD",
    dailyBudgetMinor: 5000,
    languages: ["English"],
    bidStrategyType: "MaxClicks",
    adGroupName: "SEO services",
    startDate: "2027-01-05",
    endDate: "2027-01-31",
    cpcBidMinor: 125,
    finalUrl: "https://example.com/seo-services?utm_source=bing",
    headlines: ["Hire SEO Freelancers", "Vetted SEO Services", 'Order "Today"'],
    descriptions: ["Browse SEO services from experienced freelancers.", "Compare packages, reviews and delivery times."],
    path1: "seo",
    path2: "services",
    keywords: [
      { text: "hire seo freelancer", matchType: "Phrase" },
      { text: "seo services", matchType: "Exact" },
    ],
  });

  it("writes a Bulk File Schema 6.0 CSV with every record Paused and linked by negative reference ids", () => {
    const r = bulkFile(proposal());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.file.contentType).toBe("text/csv; charset=utf-8");
    expect(r.file.name).toBe("hire-an-seo-freelancer-test.microsoft-ads-bulk.csv");
    expect(r.file.content.startsWith("\uFEFFType,Status,Id,Parent Id,Campaign,")).toBe(true);
    const recs = csvRecords(r.file.content, ["Type", "Status", "Parent Id"]);
    expect(recs.map((x) => x.Type)).toEqual(["Format Version", "Campaign", "Ad Group", "Responsive Search Ad", "Keyword", "Keyword"]);
    expect(recs[0]!.Name).toBe("6.0");
    expect(recs.slice(1).every((x) => x.Status === "Paused")).toBe(true);
    expect(recs[1]).toMatchObject({ Id: "-111", "Parent Id": ACC, Campaign: "Hire an SEO freelancer, test", Budget: "50.00", "Budget Type": "DailyBudgetStandard", "Bid Strategy Type": "MaxClicks", "Campaign Type": "Search", Language: "English" });
    expect(recs[2]).toMatchObject({ Id: "-1111", "Parent Id": "-111", "Ad Group": "SEO services", "Start Date": "1/5/2027", "End Date": "1/31/2027", "Cpc Bid": "1.25" });
    expect(recs[3]).toMatchObject({ "Parent Id": "-1111", "Final Url": "https://example.com/seo-services?utm_source=bing", "Path 1": "seo", "Path 2": "services" });
    expect(JSON.parse(recs[3]!.Headline!)).toEqual([{ text: "Hire SEO Freelancers" }, { text: "Vetted SEO Services" }, { text: 'Order "Today"' }]);
    expect(JSON.parse(recs[3]!.Description!)).toHaveLength(2);
    expect(recs[4]).toMatchObject({ "Parent Id": "-1111", Keyword: "hire seo freelancer", "Match Type": "Phrase" });
    expect(r.notes.join(" ")).toMatch(/no platform-enforced total/);
    expect(router.ledger).toHaveLength(0);
  });

  it("returns defects instead of a file when the proposal breaks a documented limit", () => {
    const p = proposal();
    p.headlines = ["This headline is far longer than thirty characters", "Two"];
    p.descriptions = ["One"];
    p.languages = ["Klingon"];
    p.path1 = null;
    p.keywords = [{ text: "seo", matchType: "Broad" }, { text: "x", matchType: "BroadMatch" as never }];
    p.endDate = "2027-02-30";
    const r = bulkFile(p);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    const all = r.defects.join("\n");
    expect(all).toMatch(/3 to 15 headlines/);
    expect(all).toMatch(/headline over 30 characters/);
    expect(all).toMatch(/2 to 4 descriptions/);
    expect(all).toMatch(/Klingon/);
    expect(all).toMatch(/path2 needs path1/);
    expect(all).toMatch(/BroadMatch/);
    expect(all).toMatch(/endDate/);
  });

  it("refuses copy that a spreadsheet would run as a formula instead of writing it into the file", () => {
    const p = proposal();
    p.headlines = ["=HYPERLINK(\"https://x.test\")", "Vetted SEO Services", "+1 SEO help"];
    p.keywords = [{ text: "@seo", matchType: "Exact" }];
    const r = bulkFile(p);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.defects.filter((x) => /reads as a formula/.test(x))).toEqual([
      'headline starts with a character a spreadsheet reads as a formula (= + - @): "=HYPERLINK("https://x.test")"',
      'headline starts with a character a spreadsheet reads as a formula (= + - @): "+1 SEO help"',
      'keyword starts with a character a spreadsheet reads as a formula (= + - @): "@seo"',
    ]);
  });
});
