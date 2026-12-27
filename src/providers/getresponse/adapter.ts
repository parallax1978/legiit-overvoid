/**
 * GetResponse API v3 adapter (email channel). Written against GetResponse's first-party documentation read
 * 2026-12-19: apidocs.getresponse.com/v3 (authentication, limits, errors, create-import case study) and the API
 * reference's OpenAPI document (apireference.getresponse.com/open-api.json, version "3.2026-12-18"). Every fact used
 * here is cited in SOURCES.
 *
 * Authentication: the account's API key from the vault, sent as `X-Auth-Token: api-key <key>`. GetResponse documents
 * that unused API keys expire after 90 days; an expired key answers 401 with error code 1014, which maps to
 * auth_expired so the owner generates a new key. GetResponse MAX accounts use a different host
 * (api3.getresponse360.com or api3.getresponse360.pl, configured as the "getresponse" base URL) and must also send
 * `X-Domain: <their domain>`; the adapter reads that non-secret domain from the vault entry `<accountId>:x-domain`
 * when present.
 *
 * Create calls are not idempotent (no idempotency key is documented; each POST /newsletters queues a new
 * newsletter). The adapter therefore embeds a unique newsletter name derived from the action key, looks for that
 * name before creating, and reconciliation finds a newsletter whose create response was lost by the same name.
 */
import type { FailureInfo } from "../../core/recovery";
import { executeOutcome, failureOf, missingCredential, okResponse, request, sha256Hex, statusOf, type HttpResult } from "../http";
import type { DiscoveryItem, ExecuteResult, MetricItem, OperationSpec, ProviderAdapter, ProviderContext, ReadResult, ReconcileResult, Restriction } from "../types";

const READ_AT = "2026-12-19";
export const SOURCES = {
  overview: "https://apidocs.getresponse.com/v3",
  authentication: "https://apidocs.getresponse.com/v3/authentication",
  limits: "https://apidocs.getresponse.com/v3/limits",
  errors: "https://apidocs.getresponse.com/v3/errors",
  openApi: "https://apireference.getresponse.com/open-api.json",
  createNewsletter: "https://apireference.getresponse.com/#operation/createNewsletter",
  newsletterList: "https://apireference.getresponse.com/#operation/getNewsletterList",
  newSegment: "https://apireference.getresponse.com/#operation/newSearchContacts",
  segmentsManual: "https://apidocs.getresponse.com/v3/case-study/segments-manual",
  newsletter: "https://apireference.getresponse.com/#operation/getNewsletter",
  newsletterStatistics: "https://apireference.getresponse.com/#operation/getSingleNewsletterStatistics",
  campaignList: "https://apireference.getresponse.com/#operation/getCampaignList",
  searchContacts: "https://apireference.getresponse.com/#operation/getSearchContactsList",
  contactList: "https://apireference.getresponse.com/#operation/getContactList",
  billing: "https://apireference.getresponse.com/#operation/getAccountBilling",
  account: "https://apireference.getresponse.com/#operation/getAccount",
  createImport: "https://apireference.getresponse.com/#operation/createImport",
  importList: "https://apireference.getresponse.com/#operation/getImportList",
  importById: "https://apireference.getresponse.com/#operation/getImportById",
  importCaseStudy: "https://apidocs.getresponse.com/v3/case-study/create-import",
  listSizeHelp: "https://www.getresponse.com/help/what-happens-when-i-go-over-my-list-size-limit.html",
  antiSpam: "https://www.getresponse.com/legal/antispam",
} as const;
const src = (url: string) => ({ url, readAt: READ_AT });

const RATE_NOTE = "Per user 30,000 calls per 10-minute time frame and 80 calls per second; up to 10 simultaneous requests. Every response carries X-RateLimit-Limit, X-RateLimit-Remaining and X-RateLimit-Reset (seconds left in the time frame, e.g. \"432 seconds\"); a 429 (code 1015) carries context.currentLimit and context.timeToReset.";

const R_SEND: Restriction = {
  summary: "Newsletters to the account's own opted-in lists through the official API are allowed under GetResponse's Anti-Spam Policy.",
  automated: "allowed_with_conditions",
  conditions: [
    "Send only to people who gave their consent (confirmed opt-in is recommended); never to rented, leased or purchased addresses (Anti-Spam Policy III).",
    "Every message carries an unsubscribe link, which must not be removed or hidden, and the account's physical postal address, which GetResponse includes in each message footer (Anti-Spam Policy V and VI). The account's postal address must be kept current in GetResponse.",
    "Create-newsletter is limited to 256 calls per day, inside the account-wide limits of 30,000 calls per 10 minutes and 80 per second.",
    "Create calls are not idempotent: the adapter embeds a unique name from the action key and never creates the same newsletter twice.",
  ],
  sources: [src(SOURCES.antiSpam), src(SOURCES.createNewsletter), src(SOURCES.limits)],
};
/** Saving a draft emails nobody: NewNewsletter.type "draft" (open-api.json, read 2026-12-27). A person sends it (D-113). */
const R_DRAFT: Restriction = {
  summary: "Saving a newsletter as a draft and making a segment through the official API are allowed; nobody is emailed until a person sends the draft in GetResponse.",
  automated: "allowed",
  conditions: [
    "Every request says type \"draft\"; the calls that send a draft (POST /newsletters/send-draft) are not in this adapter.",
    "Create-newsletter is limited to 256 calls per day, inside the account-wide limits.",
    "Create calls are not idempotent: the draft and its segment each carry a unique name and are looked up by it first.",
  ],
  sources: [{ url: SOURCES.createNewsletter, readAt: "2026-12-27" }, { url: SOURCES.newSegment, readAt: "2026-12-27" }, { url: SOURCES.segmentsManual, readAt: "2026-12-27" }],
};
const R_IMPORT: Restriction = {
  summary: "Contact imports through the official API are allowed for contacts who consented; an import that takes the account over its plan's list size brings an upgrade or a list extension fee, so the adapter blocks it.",
  automated: "allowed_with_conditions",
  conditions: [
    "Only contacts who gave their consent; no rented, leased or purchased addresses (Anti-Spam Policy III).",
    "Up to 20 imports per 24 hours; one active import per list and two in total; a request may be at most 20 MB (create-import case study).",
    "Going over the plan's list size through an API import leads to an upgrade or a list extension fee charged every billing cycle (help: list size limit). The same address on several lists counts once per list. Plan and billing changes are the owner's alone, outside Overvoid: an import that would cross the plan's list size is refused before any call.",
  ],
  sources: [src(SOURCES.antiSpam), src(SOURCES.importCaseStudy), src(SOURCES.listSizeHelp), src(SOURCES.billing)],
};
const R_READ: Restriction = { summary: "Reads through the official API.", automated: "allowed", conditions: ["Stay within the documented rate limits."], sources: [src(SOURCES.limits)] };

export const GETRESPONSE_OPERATIONS: OperationSpec[] = [
  {
    id: "getresponse.newsletters.send", provider: "getresponse", channel: "email", title: "Send a newsletter or return campaign to a list or segment", spendEffect: "none", actionKinds: ["newsletter", "return_campaign"], verification: "private_evidence", isRead: false,
    restriction: R_SEND,
    endpoint: { method: "POST", url: "https://api.getresponse.com/v3/newsletters", docs: SOURCES.createNewsletter },
    limits: { perDay: 256, note: `Create newsletter: 256 calls per day. ${RATE_NOTE}`, source: src(SOURCES.createNewsletter) },
    textLimit: { maxChars: 524_288, source: src(SOURCES.createNewsletter) },
  },
  {
    id: "getresponse.drafts.save", provider: "getresponse", channel: "email", title: "Save an email as a draft, with a segment for it, for a person to send", spendEffect: "none", actionKinds: ["internal"], verification: "provider_read", isRead: false,
    restriction: R_DRAFT,
    endpoint: { method: "POST", url: "https://api.getresponse.com/v3/newsletters", docs: SOURCES.createNewsletter },
    limits: { perDay: 256, note: `Create newsletter: 256 calls per day. ${RATE_NOTE}`, source: { url: SOURCES.createNewsletter, readAt: "2026-12-27" } },
    textLimit: { maxChars: 524_288, source: { url: SOURCES.createNewsletter, readAt: "2026-12-27" } },
  },
  {
    id: "getresponse.contacts.import", provider: "getresponse", channel: "email", title: "Import contacts to a list (refused when it would cross the plan's list size)", spendEffect: "none", actionKinds: ["internal"], verification: "provider_read", isRead: false,
    restriction: R_IMPORT,
    endpoint: { method: "POST", url: "https://api.getresponse.com/v3/imports", docs: SOURCES.createImport },
    limits: { perDay: 20, note: "Up to 20 imports per 24 hours; one active import per list, two in total; 20 MB per request.", source: src(SOURCES.importCaseStudy) },
  },
  {
    id: "getresponse.contacts.read", provider: "getresponse", channel: "email", title: "List membership (contact id, address, list) for choosing each issue's recipients", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "contacts",
    restriction: R_READ,
    endpoint: { method: "GET", url: "https://api.getresponse.com/v3/contacts", docs: SOURCES.contactList },
    limits: { note: `Up to 1,000 contacts per page (perPage maximum 1000, default 100). ${RATE_NOTE}`, source: src(SOURCES.openApi) },
  },
  {
    id: "getresponse.segments.read", provider: "getresponse", channel: "email", title: "Newsletter history (send dates and per-issue statistics) for calibration", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "history",
    restriction: R_READ,
    endpoint: { method: "GET", url: "https://api.getresponse.com/v3/newsletters", docs: SOURCES.newsletterList },
    limits: { note: `Up to 1,000 results per page (default 100). ${RATE_NOTE}`, source: src(SOURCES.limits) },
  },
];

const HOST = "getresponse";
export const PLAN_CHANGE_MESSAGE = "would change the provider plan; plan changes are the owner's, outside Overvoid";

// ------------------------------------------------------------------------------------------------
// Errors

const secondsIn = (v: unknown): number | null => {
  const m = /(\d+(?:\.\d+)?)/.exec(String(v ?? ""));
  return m ? Number(m[1]) : null;
};

/** GetResponse errors carry {httpStatus, code, codeDescription, message, moreInfo, context, uuid}; codes from the errors page. */
function refine(status: number, body: any): Partial<FailureInfo> | null {
  const code = Number(body?.code);
  const said = String(body?.message ?? body?.codeDescription ?? "").slice(0, 200);
  switch (code) {
    case 1014:
      return { class: "auth_expired", message: "GetResponse could not authenticate the API key (code 1014). Unused keys expire after 90 days; generate a new key in the GetResponse panel." };
    case 1015:
      return { class: "rate_limited", message: `GetResponse request quota reached (code 1015): ${said}`, retryAfterSeconds: secondsIn(body?.context?.timeToReset) };
    case 1016:
      return { class: "rate_limited", message: `GetResponse temporarily blocked the API for this account (code 1016): ${said}` };
    case 1017:
      return { class: "hard_refusal", message: "GetResponse blocked the API for this account permanently (code 1017); only GetResponse support can lift it." };
    case 1018:
      return { class: "setup_required", message: "GetResponse blocked the calling IP address (code 1018)." };
    case 1023:
      return { class: "setup_required", message: `GetResponse refused access for this account or permission (code 1023): ${said}` };
    case 1027:
      return { class: "plan_limit", message: `GetResponse refused to add contacts because a limit was reached (code 1027); ${PLAN_CHANGE_MESSAGE}` };
    case 1001:
      return { class: "setup_required", message: `A referenced GetResponse resource (list, from-field or segment) does not exist (code 1001): ${said}` };
    case 1013:
      return { class: "not_found", message: "GetResponse has no resource with that id (code 1013)." };
    case 1002:
    case 1011:
      return { class: "hard_refusal", message: `GetResponse refused the action in the resource's current state (code ${code}): ${said}` };
    default:
      break;
  }
  if (status === 401) return { class: "auth_expired", message: "GetResponse rejected the API key (401)." };
  return null;
}

function withHeaderReset(f: FailureInfo, r: HttpResult): FailureInfo {
  if (f.class !== "rate_limited" || (f.retryAfterSeconds !== null && f.retryAfterSeconds !== undefined) || r.kind !== "response") return f;
  // X-RateLimit-Reset is documented as "seconds left in the current time frame", e.g. "432 seconds".
  const s = secondsIn(r.body?.context?.timeToReset) ?? secondsIn(r.headers.get("x-ratelimit-reset"));
  return s === null ? f : { ...f, retryAfterSeconds: s };
}

const grFailure = (ctx: ProviderContext, r: HttpResult): FailureInfo => withHeaderReset(failureOf(ctx, r, { refine }), r);

function grOutcome(ctx: ProviderContext, r: HttpResult, onOk: (body: any) => string | null): ExecuteResult {
  const res = executeOutcome(ctx, r, (b) => ({ externalId: onOk(b) }), { refine });
  return res.outcome === "failed" ? { outcome: "failed", failure: withHeaderReset(res.failure, r) } : res;
}

function readFailure(ctx: ProviderContext, r: HttpResult): Error {
  const f = grFailure(ctx, r);
  return Object.assign(new Error(`getresponse read failed: ${f.class}: ${f.message}`), { failure: f });
}

const fail = (cls: FailureInfo["class"], message: string): ExecuteResult => ({ outcome: "failed", failure: { class: cls, message } });

// ------------------------------------------------------------------------------------------------
// Helpers

interface Auth {
  headers: Record<string, string>;
}

async function auth(ctx: ProviderContext, accountId: string | null): Promise<Auth | null> {
  if (!accountId) return null;
  const key = await ctx.credential(accountId);
  if (!key) return null;
  const headers: Record<string, string> = { "x-auth-token": /^api-key\s/i.test(key) ? key : `api-key ${key}` };
  // GetResponse MAX: "X-Domain" with the client's domain only, without the protocol (authentication page).
  const domain = await ctx.credential(`${accountId}:x-domain`);
  if (domain) headers["x-domain"] = domain.replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
  return { headers };
}

const get = (ctx: ProviderContext, a: Auth, path: string, query: Record<string, string | number | undefined> = {}) => request(ctx, { hostKey: HOST, path, headers: a.headers, query });

/** Unique, deterministic newsletter name (2–128 characters) derived from the action key. */
export async function newsletterName(actionKey: string): Promise<string> {
  return `ov-${(await sha256Hex(actionKey)).slice(0, 40)}`;
}

/**
 * The account's own default 'From' address, used where none is recorded for the account (D-108): nothing in the
 * dashboard could record one, so every issue would have failed. GET /from-fields, FromField.isDefault and isActive
 * (open-api.json, read 2026-12-27).
 */
async function defaultFrom(ctx: ProviderContext, a: Auth): Promise<string | FailureInfo> {
  const r = await get(ctx, a, "/from-fields", { "query[isActive]": "true", perPage: 1000 });
  const ok = okResponse(r);
  if (!ok) return grFailure(ctx, r);
  const active = ((Array.isArray(ok.body) ? ok.body : []) as Array<{ fromFieldId?: string; isActive?: string | boolean; isDefault?: string | boolean }>).filter((f) => f.fromFieldId && String(f.isActive) === "true");
  const chosen = active.find((f) => String(f.isDefault) === "true") ?? (active.length === 1 ? active[0] : undefined);
  return chosen ? String(chosen.fromFieldId) : { class: "setup_required", message: "GetResponse has no default From address: choose one in GetResponse under Email addresses, and the next send uses it" };
}

/** The account's own lists by name, so a person picks one instead of typing its id. Names only: no contact is read. */
export async function emailLists(ctx: ProviderContext, accountId: string): Promise<Array<{ id: string; name: string }>> {
  const a = await auth(ctx, accountId);
  if (!a) throw Object.assign(new Error("getresponse read: no credential"), { failure: missingCredential(accountId) });
  const r = await get(ctx, a, "/campaigns", { perPage: 1000 });
  const ok = okResponse(r);
  if (!ok) throw readFailure(ctx, r);
  return ((Array.isArray(ok.body) ? ok.body : []) as Array<{ campaignId?: string; name?: string }>)
    .filter((c) => typeof c.campaignId === "string" && /^[A-Za-z0-9_-]{1,57}$/.test(c.campaignId))
    .map((c) => ({ id: c.campaignId!, name: String(c.name ?? c.campaignId) }))
    .sort((x, y) => x.name.localeCompare(y.name));
}

/** The account's own segments (saved searches) by name, for the same choice (D-115). No contact is read. */
export async function emailSegments(ctx: ProviderContext, accountId: string): Promise<Array<{ id: string; name: string }>> {
  const a = await auth(ctx, accountId);
  if (!a) throw Object.assign(new Error("getresponse read: no credential"), { failure: missingCredential(accountId) });
  const r = await get(ctx, a, "/search-contacts", { perPage: 1000 });
  const ok = okResponse(r);
  if (!ok) throw readFailure(ctx, r);
  return ((Array.isArray(ok.body) ? ok.body : []) as Array<{ searchContactId?: string; name?: string }>)
    .filter((s) => typeof s.searchContactId === "string" && /^[A-Za-z0-9_-]{1,55}$/.test(s.searchContactId))
    .map((s) => ({ id: s.searchContactId!, name: String(s.name ?? s.searchContactId) }))
    .sort((x, y) => x.name.localeCompare(y.name));
}

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const EMAIL = /^[^\s@<>()",;:\\[\]]+@[^\s@<>()",;:\\[\]]+\.[^\s@<>()",;:\\[\]]+$/;

/** Plain text to minimal, escaped HTML: paragraphs, line breaks and clickable links. */
export function textToHtml(text: string): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  const link = (u: string) => {
    let url = u;
    let tail = "";
    for (;;) {
      const m = /(?:[.,;:!?)]|&quot;|&#39;|&gt;)$/.exec(url);
      if (!m) break;
      tail = m[0] + tail;
      url = url.slice(0, -m[0].length);
    }
    return `<a href="${url}">${url}</a>${tail}`;
  };
  const paras = text.replace(/\r\n?/g, "\n").split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const body = paras.map((p) => `<p>${esc(p).replace(/https?:\/\/[^\s<]+/g, link).replace(/\n/g, "<br>")}</p>`).join("\n");
  return `<!DOCTYPE html>\n<html><head><meta charset="utf-8"></head><body>\n${body}\n</body></html>`;
}

interface Targets {
  campaignIds: string[];
  segmentIds: string[];
}

/**
 * Map the work order's segment to documented GetResponse ids: explicit `campaignIds` / `segmentIds`, a
 * "campaign:<id>", "list:<id>" or "segment:<id>" reference, or the exact name of a list (campaign) or saved search
 * (search-contact, GetResponse's segment). Nothing is guessed: an unmapped segment is a setup gap.
 */
async function resolveTargets(ctx: ProviderContext, a: Auth, payload: Record<string, any>): Promise<Targets | FailureInfo> {
  const ids = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : []);
  const campaignIds = ids(payload.campaignIds);
  const segmentIds = ids(payload.segmentIds);
  if (campaignIds.length || segmentIds.length) return { campaignIds, segmentIds };
  const seg = String(payload.segment ?? "").trim();
  if (!seg) return { class: "setup_required", message: "no audience: the work order names no segment and no GetResponse list or segment ids" };
  const ref = /^(campaign|list|segment):(.+)$/i.exec(seg);
  if (ref) return ref[1]!.toLowerCase() === "segment" ? { campaignIds: [], segmentIds: [ref[2]!.trim()] } : { campaignIds: [ref[2]!.trim()], segmentIds: [] };
  // query[name] is a contains match on lists; compare exact names (list names are unique within an account).
  const lists = await get(ctx, a, "/campaigns", { "query[name]": seg, perPage: 1000 });
  const lok = okResponse(lists);
  if (!lok) return grFailure(ctx, lists);
  const list = ((lok.body ?? []) as Array<{ campaignId?: string; name?: string }>).find((c) => c.name === seg && c.campaignId);
  if (list) return { campaignIds: [String(list.campaignId)], segmentIds: [] };
  // unconfirmed: the reference says only "Search by name" for saved searches; the exact name is compared below.
  const searches = await get(ctx, a, "/search-contacts", { "query[name]": seg, perPage: 1000 });
  const sok = okResponse(searches);
  if (!sok) return grFailure(ctx, searches);
  const search = ((sok.body ?? []) as Array<{ searchContactId?: string; name?: string }>).find((s) => s.name === seg && s.searchContactId);
  if (search) return { campaignIds: [], segmentIds: [String(search.searchContactId)] };
  return { class: "setup_required", message: `segment "${seg.slice(0, 80)}" matches no GetResponse list or saved search by exact name; map it to a list or segment id` };
}

interface Newsletter {
  newsletterId: string;
  name?: string;
  subject?: string;
  type?: string;
  status?: string;
  createdOn?: string;
  sendOn?: string | null;
  campaign?: { campaignId?: string; name?: string | null };
  sendMetrics?: { status?: string; sent?: string; total?: string; delivered?: string; openRate?: string; clickRate?: string };
}

async function findNewsletterByName(ctx: ProviderContext, a: Auth, name: string): Promise<{ found: Newsletter | null } | { error: HttpResult }> {
  // unconfirmed: the reference says only "Search newsletters by name"; the exact name is compared below, so any
  // match semantics that include the exact name find it.
  const r = await get(ctx, a, "/newsletters", { "query[name]": name, perPage: 100 });
  const ok = okResponse(r);
  if (!ok) return { error: r };
  return { found: ((ok.body ?? []) as Newsletter[]).find((n) => n.name === name) ?? null };
}

function newsletterState(n: Newsletter): ReconcileResult {
  const sm = n.sendMetrics ?? {};
  const sent = num(sm.sent);
  const delivered = num(sm.delivered);
  const total = num(sm.total);
  const evidence = { newsletterId: n.newsletterId, externalId: n.newsletterId, sendStatus: sm.status ?? null, sent, delivered, total, method: "GetResponse newsletter sendMetrics (provider send records)" };
  if ((sent ?? 0) > 0 || (delivered ?? 0) > 0) return { state: "verified", externalId: n.newsletterId, publicUrl: null, evidence };
  if (sm.status === "finished") return { state: "failed", evidence: { ...evidence, reason: "the newsletter finished without sending any message" } };
  return { state: "submitted", evidence };
}

interface Stats {
  sent?: number;
  totalOpened?: number;
  uniqueOpened?: number;
  totalClicked?: number;
  uniqueClicked?: number;
  unsubscribed?: number;
  bounced?: number;
  complaints?: number;
}

/** Per-newsletter totals (groupBy=total); rows are summed in case the provider splits the total by interval. */
async function newsletterStats(ctx: ProviderContext, a: Auth, id: string): Promise<Stats | null> {
  const r = await get(ctx, a, `/newsletters/${encodeURIComponent(id)}/statistics`, { "query[groupBy]": "total" });
  const ok = okResponse(r);
  if (!ok || !Array.isArray(ok.body) || !ok.body.length) return null;
  const out: Record<string, number> = {};
  for (const row of ok.body as Array<Record<string, unknown>>) {
    for (const k of ["sent", "totalOpened", "uniqueOpened", "totalClicked", "uniqueClicked", "unsubscribed", "bounced", "complaints"]) {
      const v = num(row[k]);
      if (v !== null) out[k] = (out[k] ?? 0) + v;
    }
  }
  return out as Stats;
}

const METRIC_NAMES = ["sent", "delivered", "opens", "unique_clicks", "clicks", "bounces", "complaints", "unsubscribes"] as const;

function metricValues(n: Newsletter | null, s: Stats | null): Record<(typeof METRIC_NAMES)[number], number | null> {
  const v = (x: number | undefined) => (typeof x === "number" ? x : null);
  return {
    sent: v(s?.sent) ?? num(n?.sendMetrics?.sent),
    delivered: num(n?.sendMetrics?.delivered),
    // opens: unique opens (uniqueOpened, all opens including machine opens; uniqueHumanOpened is not used).
    opens: v(s?.uniqueOpened),
    unique_clicks: v(s?.uniqueClicked),
    clicks: v(s?.totalClicked),
    bounces: v(s?.bounced),
    complaints: v(s?.complaints),
    unsubscribes: v(s?.unsubscribed),
  };
}

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.floor(Number.isFinite(n) ? n : lo)));

interface ImportRecord {
  importId: string;
  status?: string;
  createdOn?: string;
  finishedOn?: string;
  campaign?: { campaignId?: string };
  statistics?: { uploaded?: number; invalid?: number; updated?: number; addedToList?: number };
}

function importState(i: ImportRecord): ReconcileResult {
  const evidence = { importId: i.importId, externalId: i.importId, status: i.status ?? null, statistics: i.statistics ?? null, method: "GetResponse import status" };
  if (i.status === "finished") return { state: "verified", externalId: i.importId, publicUrl: null, evidence };
  if (i.status === "rejected" || i.status === "canceled") return { state: "failed", evidence };
  return { state: "submitted", evidence };
}

function contactsOf(payload: Record<string, any>): Array<{ email: string; name: string }> | null {
  const rows = Array.isArray(payload.contacts) ? payload.contacts : [];
  const out: Array<{ email: string; name: string }> = [];
  for (const c of rows) {
    const email = String(typeof c === "string" ? c : (c?.email ?? "")).trim();
    if (!EMAIL.test(email)) return null;
    out.push({ email, name: typeof c === "object" && c?.name ? String(c.name).slice(0, 128) : "" });
  }
  return out;
}

// ------------------------------------------------------------------------------------------------

export const getresponseAdapter: ProviderAdapter = {
  id: "getresponse",
  hostKeys: [HOST],
  operations: GETRESPONSE_OPERATIONS,

  async execute(ctx, input): Promise<ExecuteResult> {
    if (input.operation === "getresponse.newsletters.send") return sendNewsletter(ctx, input.accountId, input.actionKey, input.payload);
    if (input.operation === "getresponse.contacts.import") return importContacts(ctx, input.accountId, input.payload);
    if (input.operation === "getresponse.drafts.save") return saveDraft(ctx, input.accountId, input.actionKey, input.payload);
    return fail("policy_denial", `unknown write operation ${input.operation}`);
  },

  async reconcile(ctx, input): Promise<ReconcileResult> {
    const a = await auth(ctx, input.accountId);
    if (!a) return { state: "unknown", evidence: { reason: "no credential to read the account" } };
    if (input.operation === "getresponse.contacts.import") return reconcileImport(ctx, a, input.externalId, input.payload);
    if (input.operation === "getresponse.drafts.save") return reconcileDraft(ctx, a, input.externalId, input.actionKey, input.payload);
    if (input.operation !== "getresponse.newsletters.send") return { state: "unknown", evidence: { reason: `unknown operation ${input.operation}` } };
    if (input.externalId) {
      const r = await get(ctx, a, `/newsletters/${encodeURIComponent(input.externalId)}`);
      if (r.kind === "response" && r.status === 404) return { state: "not_found", evidence: { externalId: input.externalId, lookup: 404 } };
      const ok = okResponse(r);
      if (!ok?.body?.newsletterId) return { state: "unknown", evidence: { externalId: input.externalId, lookup: statusOf(r) } };
      return newsletterState(ok.body as Newsletter);
    }
    // The create response was lost: find the newsletter by the unique name embedded at create time.
    const name = await newsletterName(input.actionKey);
    const f = await findNewsletterByName(ctx, a, name);
    if ("error" in f) return { state: "unknown", evidence: { reason: "newsletter list read failed", status: statusOf(f.error) } };
    if (!f.found) return { state: "not_found", evidence: { searched: "newsletters by name", name } };
    return newsletterState(f.found);
  },

  async read(ctx, input): Promise<ReadResult> {
    if (!input.accountId) throw new Error("getresponse read: no account");
    if (input.operation === "getresponse.contacts.read") return readMembers(ctx, input.accountId, input.cursor ?? {});
    if (input.operation !== "getresponse.segments.read") throw new Error(`getresponse: unknown read operation ${input.operation}`);
    const a = await auth(ctx, input.accountId);
    if (!a) throw Object.assign(new Error("getresponse read: no credential"), { failure: missingCredential(input.accountId) });
    const since = input.params.since ? new Date(String(input.params.since)) : null;
    const maxItems = clamp(Number(input.params.maxItems ?? 100), 1, 1_000);
    const withStats = input.params.withStats !== false;
    const items: DiscoveryItem[] = [];
    let reads = 0;
    for (let page = 1; items.length < maxItems; page++) {
      const r = await get(ctx, a, "/newsletters", {
        "query[type]": "broadcast",
        "query[sendOn][from]": since && Number.isFinite(since.getTime()) ? since.toISOString().slice(0, 10) : undefined,
        "sort[sendOn]": "DESC",
        perPage: Math.min(1_000, maxItems),
        page,
      });
      reads++;
      const ok = okResponse(r);
      if (!ok) {
        if (!items.length) throw readFailure(ctx, r);
        break;
      }
      const rows = (Array.isArray(ok.body) ? ok.body : []) as Newsletter[];
      for (const n of rows) {
        if (items.length >= maxItems) break;
        const s = withStats ? await newsletterStats(ctx, a, n.newsletterId) : null;
        if (withStats) reads++;
        const m = metricValues(n, s);
        items.push({
          externalId: n.newsletterId,
          observedAt: n.sendOn || n.createdOn || new Date(0).toISOString(),
          url: `getresponse:newsletter/${n.newsletterId}`,
          text: n.subject ?? "",
          kind: "campaign",
          author: null,
          metrics: { ...m, total: num(n.sendMetrics?.total) },
          meta: { name: n.name ?? null, campaignId: n.campaign?.campaignId ?? null, sendStatus: n.sendMetrics?.status ?? null, openRate: num(n.sendMetrics?.openRate), clickRate: num(n.sendMetrics?.clickRate) },
        });
      }
      const totalPages = num(ok.headers.get("totalpages"));
      if (!rows.length || (totalPages !== null && page >= totalPages)) break;
    }
    return { items, cursor: {}, usage: { reads } };
  },

  async metrics(ctx, input): Promise<{ items: MetricItem[] }> {
    const observedAt = ctx.now().toISOString();
    const unknown = (id: string): MetricItem[] => METRIC_NAMES.map((metric) => ({ externalId: id, metric, value: null, observedAt }));
    const a = await auth(ctx, input.accountId);
    if (!a || input.operation !== "getresponse.newsletters.send") return { items: input.externalIds.flatMap(unknown) };
    const items: MetricItem[] = [];
    for (const id of input.externalIds) {
      const r = await get(ctx, a, `/newsletters/${encodeURIComponent(id)}`);
      const n = (okResponse(r)?.body ?? null) as Newsletter | null;
      if (!n?.newsletterId) {
        items.push(...unknown(id));
        continue;
      }
      const values = metricValues(n, await newsletterStats(ctx, a, id));
      for (const metric of METRIC_NAMES) items.push({ externalId: id, metric, value: values[metric], observedAt });
    }
    return { items };
  },

  async probe(ctx, input) {
    // Read-only: no newsletters, imports or contacts are created.
    const a = await auth(ctx, input.accountId);
    if (!a) return { ok: false, detail: "no credential for this account" };
    const r = await get(ctx, a, "/accounts");
    if (!okResponse(r)) {
      const f = grFailure(ctx, r);
      return { ok: false, detail: `${f.class}: ${f.message}` };
    }
    if (input.operation === "getresponse.contacts.import") {
      const b = await get(ctx, a, "/accounts/billing", { fields: "listSize" });
      if (num(okResponse(b)?.body?.listSize) === null) return { ok: false, detail: "the account's plan list size cannot be read, so imports would be refused" };
    }
    return { ok: true, detail: "account read succeeded" };
  },
};

/**
 * One page of list membership: every contact on every list of the account (GET /contacts; one record per address per
 * list), oldest first so pages stay stable while a pass runs. The cursor names the next page; `done` marks the last.
 * Page size is the documented maximum (perPage maximum 1000), so a pass takes the fewest calls.
 */
async function readMembers(ctx: ProviderContext, accountId: string, cursor: Record<string, unknown>): Promise<ReadResult> {
  const a = await auth(ctx, accountId);
  if (!a) throw Object.assign(new Error("getresponse read: no credential"), { failure: missingCredential(accountId) });
  const page = Math.max(1, Math.floor(Number(cursor.page ?? 1)) || 1);
  const r = await get(ctx, a, "/contacts", { fields: "contactId,email,campaign,createdOn", "sort[createdOn]": "ASC", perPage: 1000, page });
  const ok = okResponse(r);
  if (!ok) throw readFailure(ctx, r);
  const rows = (Array.isArray(ok.body) ? ok.body : []) as Array<{ contactId?: string; email?: string; campaign?: { campaignId?: string }; createdOn?: string }>;
  const items: DiscoveryItem[] = rows
    .filter((c) => c.contactId && c.email && c.campaign?.campaignId)
    .map((c) => ({ externalId: String(c.contactId), observedAt: c.createdOn ?? ctx.now().toISOString(), url: "", text: "", kind: "contact" as const, author: null, meta: { email: String(c.email).trim().toLowerCase(), listRef: `campaign:${c.campaign!.campaignId}`, joinedAt: c.createdOn ?? null } }));
  const totalPages = num(ok.headers.get("totalpages"));
  const done = !rows.length || (totalPages !== null ? page >= totalPages : rows.length < 1000);
  return { items, cursor: done ? { done: true } : { page: page + 1 }, usage: { reads: 1 } };
}

async function sendNewsletter(ctx: ProviderContext, accountId: string, actionKey: string, payload: Record<string, any>): Promise<ExecuteResult> {
  const a = await auth(ctx, accountId);
  if (!a) return { outcome: "failed", failure: missingCredential(accountId) };
  const subject = String(payload.subject ?? payload.title ?? "").trim();
  if (subject.length < 2 || subject.length > 128) return fail("content_defect", "subject must be 2 to 128 characters");
  const text = String(payload.text ?? "").trim();
  if (!text) return fail("content_defect", "empty newsletter text");
  // unconfirmed: the Anti-Spam Policy says each message contains an unsubscribe link GetResponse manages and the postal
  // address in its footer; the API reference does not say that API-created content receives that footer on its own.
  const html = typeof payload.html === "string" && payload.html.trim() ? payload.html : textToHtml(text);
  if (text.length > 524_288 || html.length > 524_288) return fail("content_defect", "content exceeds 524,288 characters");
  const from = String(payload.fromFieldId ?? "").trim() || (await defaultFrom(ctx, a));
  if (typeof from !== "string") return { outcome: "failed", failure: from };
  const fromFieldId = from;
  const targets = await resolveTargets(ctx, a, payload);
  if ("class" in targets) return { outcome: "failed", failure: targets };
  const campaignId = String(payload.campaignId ?? targets.campaignIds[0] ?? "").trim();
  if (!campaignId) return fail("setup_required", "a GetResponse newsletter must be assigned to a list: configure campaignId for segment-only sends");

  // Never create twice: a newsletter with this action's unique name may exist from an attempt whose response was lost.
  const name = await newsletterName(actionKey);
  const prior = await findNewsletterByName(ctx, a, name);
  if ("error" in prior) return { outcome: "failed", failure: grFailure(ctx, prior.error) };
  if (prior.found) return { outcome: "submitted", externalId: prior.found.newsletterId, publicUrl: null, raw: { reused: true, name } };

  const sendSettings: Record<string, unknown> = { timeTravel: "false", perfectTiming: "false" };
  if (targets.campaignIds.length) sendSettings.selectedCampaigns = targets.campaignIds;
  if (targets.segmentIds.length) sendSettings.selectedSegments = targets.segmentIds;
  // The contacts chosen for this issue (one per address, none suppressed, no seller-only contact in a buyer issue).
  // NewNewsletter.sendSettings: "You can specify multiple parameters. Then the system uses AND logic." (open-api.json,
  // 3.2026-12-18), so the issue reaches only chosen contacts who are still on the selected lists.
  if (payload.contactIds !== undefined) {
    const chosen = Array.isArray(payload.contactIds) ? payload.contactIds.map((x: unknown) => String(x).trim()).filter(Boolean) : [];
    if (!chosen.length) return fail("content_defect", "no recipients were chosen for this issue");
    if (!targets.campaignIds.length) return fail("setup_required", "chosen contacts are sent within their lists: the audience names no GetResponse list");
    sendSettings.selectedContacts = chosen;
  }
  const suppressions = Array.isArray(payload.suppressionIds) ? payload.suppressionIds.map(String).filter(Boolean) : [];
  if (suppressions.length) sendSettings.selectedSuppressions = suppressions;
  // sendOn is omitted on purpose: GetResponse sends immediately when it is absent (the action is dispatched at its time).
  const body: Record<string, unknown> = {
    name,
    type: "broadcast",
    subject,
    fromField: { fromFieldId },
    campaign: { campaignId },
    content: { html, plain: text },
    flags: ["clicktrack"],
    trackOpens: "true",
    sendSettings,
  };
  if (payload.replyToFieldId) body.replyTo = { fromFieldId: String(payload.replyToFieldId) };
  const r = await request(ctx, { hostKey: HOST, path: "/newsletters", method: "POST", headers: a.headers, json: body });
  return grOutcome(ctx, r, (b) => (b?.newsletterId ? String(b.newsletterId) : null));
}

/** The draft's name in GetResponse: words a person recognises, and an ending from the action key that makes it unique. */
async function draftName(actionKey: string, payload: Record<string, any>): Promise<string> {
  const words = `Overvoid${payload.choose === true ? " (choose who gets it)" : ""}: ${String(payload.subject ?? "email").replace(/\s+/g, " ").trim()}`.slice(0, 110);
  return `${words} (${(await sha256Hex(actionKey)).slice(0, 10)})`;
}

/**
 * Save an email as a GetResponse draft (D-113). It emails nobody: the request always says type "draft", whatever the
 * payload holds, and this adapter has no call that sends a draft. Where the work asks for a segment (people on the
 * lists whose last click is on or before a date), it is made first and chosen on the draft; else the lists are.
 */
async function saveDraft(ctx: ProviderContext, accountId: string, actionKey: string, payload: Record<string, any>): Promise<ExecuteResult> {
  const a = await auth(ctx, accountId);
  if (!a) return { outcome: "failed", failure: missingCredential(accountId) };
  const subject = String(payload.subject ?? "").trim();
  if (subject.length < 2 || subject.length > 128) return fail("content_defect", "subject must be 2 to 128 characters");
  const text = String(payload.text ?? "").trim();
  if (!text) return fail("content_defect", "empty email text");
  const lists = (Array.isArray(payload.campaignIds) ? payload.campaignIds : []).map((x: unknown) => String(x).trim()).filter(Boolean);
  // A segment the person chose is used as it is (D-115). A draft belongs to a list, so it takes the segment's first one.
  const own = String(payload.segmentId ?? "").trim();
  if (own) {
    const r = await get(ctx, a, `/search-contacts/${encodeURIComponent(own)}`);
    if (r.kind === "response" && r.status === 404) return fail("setup_required", "the chosen GetResponse segment is gone: choose another one for past customers");
    const ok = okResponse(r);
    if (!ok) return { outcome: "failed", failure: grFailure(ctx, r) };
    const of = ((Array.isArray(ok.body?.section) ? ok.body.section : []) as Array<{ campaignIdsList?: string[] }>).flatMap((s) => s.campaignIdsList ?? []);
    const main = of[0] ?? (await defaultList(ctx, a));
    lists.splice(0, lists.length, ...(main ? [String(main)] : []));
  } else if (payload.choose === true) {
    // Nobody is chosen yet (D-116): the draft names no recipient, and the account's default list only holds it.
    const main = await defaultList(ctx, a);
    lists.splice(0, lists.length, ...(main ? [main] : []));
    if (!main) return fail("setup_required", "GetResponse shows no default list to keep the draft in: mark one list as the default there");
  }
  if (!lists.length) return fail("setup_required", "a GetResponse draft belongs to a list: choose the lists Overvoid may write for");
  const name = await draftName(actionKey, payload);
  const prior = await findNewsletterByName(ctx, a, name);
  if ("error" in prior) return { outcome: "failed", failure: grFailure(ctx, prior.error) };
  if (prior.found) return { outcome: "submitted", externalId: prior.found.newsletterId, publicUrl: null, raw: { reused: true, name } };
  const fromFieldId = await defaultFrom(ctx, a);
  if (typeof fromFieldId !== "string") return { outcome: "failed", failure: fromFieldId };
  const sendSettings: Record<string, unknown> = { timeTravel: "false", perfectTiming: "false" };
  const ask = payload.segment as { name?: string; lastClickTo?: string } | undefined;
  if (payload.choose === true && !own) {
    // No recipient is set: GetResponse asks the person for them before it can be sent.
  } else if (own) sendSettings.selectedSegments = [own];
  else if (ask?.name && /^\d{4}-\d{2}-\d{2}$/.test(String(ask.lastClickTo))) {
    const seg = await ensureSegment(ctx, a, lists, String(ask.name).slice(0, 120), String(ask.lastClickTo));
    if (typeof seg !== "string") return { outcome: "failed", failure: seg };
    sendSettings.selectedSegments = [seg];
  } else sendSettings.selectedCampaigns = lists;
  const html = textToHtml(text);
  if (html.length > 524_288) return fail("content_defect", "content exceeds 524,288 characters");
  const r = await request(ctx, {
    hostKey: HOST, path: "/newsletters", method: "POST", headers: a.headers,
    json: { name, type: "draft", subject, fromField: { fromFieldId }, campaign: { campaignId: lists[0] }, content: { html, plain: text }, flags: ["clicktrack"], trackOpens: "true", sendSettings },
  });
  return grOutcome(ctx, r, (b) => (b?.newsletterId ? String(b.newsletterId) : null));
}

/** The account's default list, which a message that names no list of its own is kept in. */
async function defaultList(ctx: ProviderContext, a: Auth): Promise<string | null> {
  const rows = okResponse(await get(ctx, a, "/campaigns", { perPage: 1000 }))?.body;
  const all = (Array.isArray(rows) ? rows : []) as Array<{ campaignId?: string; isDefault?: string | boolean }>;
  return (all.find((c) => String(c.isDefault) === "true") ?? (all.length === 1 ? all[0] : undefined))?.campaignId ?? null;
}

/** The id of the segment (saved search) with this exact name, made if it is not there: subscribed contacts on the lists whose last click is on or before the date. */
async function ensureSegment(ctx: ProviderContext, a: Auth, lists: string[], name: string, lastClickTo: string): Promise<string | FailureInfo> {
  const find = async (): Promise<string | null | FailureInfo> => {
    const r = await get(ctx, a, "/search-contacts", { "query[name]": name, perPage: 1000 });
    const ok = okResponse(r);
    if (!ok) return grFailure(ctx, r);
    const hit = ((Array.isArray(ok.body) ? ok.body : []) as Array<{ searchContactId?: string; name?: string }>).find((s) => s.name === name && s.searchContactId);
    return hit ? String(hit.searchContactId) : null;
  };
  const there = await find();
  if (there !== null) return there;
  const r = await request(ctx, {
    hostKey: HOST, path: "/search-contacts", method: "POST", headers: a.headers,
    json: {
      name, subscribersType: ["subscribed"], sectionLogicOperator: "or",
      section: [{
        campaignIdsList: lists, logicOperator: "and", subscriberCycle: ["receiving_autoresponder", "not_receiving_autoresponder"], subscriptionDate: "all_time",
        conditions: [{ conditionType: "last_click_date", operatorType: "date_operator", operator: "date_to", value: lastClickTo }],
      }],
    },
  });
  const made = okResponse(r)?.body?.searchContactId;
  if (made) return String(made);
  // Its answer was lost, or another run made it first (409, code 1008): the name is unique, so it is found by it.
  const again = await find();
  return again ?? grFailure(ctx, r);
}

/** A draft is saved once GetResponse shows it; what a person does with it afterwards is theirs. */
async function reconcileDraft(ctx: ProviderContext, a: Auth, externalId: string | null, actionKey: string, payload: Record<string, any>): Promise<ReconcileResult> {
  if (externalId) {
    const r = await get(ctx, a, `/newsletters/${encodeURIComponent(externalId)}`);
    if (r.kind === "response" && r.status === 404) return { state: "not_found", evidence: { externalId, lookup: 404 } };
    const ok = okResponse(r);
    if (!ok?.body?.newsletterId) return { state: "unknown", evidence: { externalId, lookup: statusOf(r) } };
    return { state: "verified", externalId, publicUrl: null, evidence: { newsletterId: externalId, type: ok.body.type ?? null, method: "GetResponse newsletter record" } };
  }
  const name = await draftName(actionKey, payload);
  const f = await findNewsletterByName(ctx, a, name);
  if ("error" in f) return { state: "unknown", evidence: { reason: "newsletter list read failed", status: statusOf(f.error) } };
  if (!f.found) return { state: "not_found", evidence: { searched: "newsletters by name", name } };
  return { state: "verified", externalId: f.found.newsletterId, publicUrl: null, evidence: { newsletterId: f.found.newsletterId, type: f.found.type ?? null, method: "GetResponse newsletter record" } };
}

async function importContacts(ctx: ProviderContext, accountId: string, payload: Record<string, any>): Promise<ExecuteResult> {
  const a = await auth(ctx, accountId);
  if (!a) return { outcome: "failed", failure: missingCredential(accountId) };
  const contacts = contactsOf(payload);
  if (!contacts) return fail("content_defect", "every imported contact needs a valid email address");
  if (!contacts.length) return fail("content_defect", "no contacts to import");
  let campaignId = String(payload.campaignId ?? "").trim();
  if (!campaignId) {
    const t = await resolveTargets(ctx, a, payload);
    if ("class" in t) return { outcome: "failed", failure: t };
    if (!t.campaignIds[0]) return fail("setup_required", "contacts are imported into a list (campaign), not a saved search; configure campaignId");
    campaignId = t.campaignIds[0];
  }

  // Before any import: the plan's maximum list size and the current number of contacts. The same address on several
  // lists counts once per list, so GET /contacts's TotalCount (one record per contact per list) is the count that bills.
  const billing = await get(ctx, a, "/accounts/billing", { fields: "listSize" });
  const bok = okResponse(billing);
  if (!bok) return { outcome: "failed", failure: grFailure(ctx, billing) };
  const listSize = num(bok.body?.listSize);
  const count = await get(ctx, a, "/contacts", { perPage: 1, fields: "contactId" });
  const cok = okResponse(count);
  if (!cok) return { outcome: "failed", failure: grFailure(ctx, count) };
  const current = num(cok.headers.get("totalcount"));
  if (listSize === null || current === null) {
    return fail("plan_limit", `the plan's list size or the current contact count could not be read, so the import could cross the plan; ${PLAN_CHANGE_MESSAGE}`);
  }
  // Conservative: every imported row is counted as a new contact.
  if (current + contacts.length > listSize) return fail("plan_limit", PLAN_CHANGE_MESSAGE);

  const r = await request(ctx, {
    hostKey: HOST, path: "/imports", method: "POST", headers: a.headers,
    json: { campaignId, fieldMapping: ["email", "name"], contacts: contacts.map((c) => [c.email, c.name]) },
  });
  return grOutcome(ctx, r, (b) => (b?.importId ? String(b.importId) : null));
}

async function reconcileImport(ctx: ProviderContext, a: Auth, externalId: string | null, payload: Record<string, any>): Promise<ReconcileResult> {
  if (externalId) {
    const r = await get(ctx, a, `/imports/${encodeURIComponent(externalId)}`);
    if (r.kind === "response" && r.status === 404) return { state: "not_found", evidence: { externalId, lookup: 404 } };
    const ok = okResponse(r);
    if (!ok?.body?.importId) return { state: "unknown", evidence: { externalId, lookup: statusOf(r) } };
    return importState(ok.body as ImportRecord);
  }
  // No id: imports carry no client key, so match imports into the same list created in the last 24 hours with the same
  // number of uploaded contacts. Only a single candidate counts as found.
  const campaignId = String(payload.campaignId ?? "").trim();
  const rows = contactsOf(payload)?.length ?? null;
  if (!campaignId || rows === null) return { state: "unknown", evidence: { reason: "no list id or contacts to match the import on" } };
  const from = new Date(ctx.now().getTime() - 86_400_000).toISOString();
  const r = await get(ctx, a, "/imports", { "query[campaignId]": campaignId, "query[createdOn][from]": from, "sort[createdOn]": "DESC", perPage: 100 });
  const ok = okResponse(r);
  if (!ok) return { state: "unknown", evidence: { reason: "import list read failed", status: statusOf(r) } };
  const hits = ((ok.body ?? []) as ImportRecord[]).filter((i) => i.statistics?.uploaded === rows);
  if (!hits.length) return { state: "not_found", evidence: { searched: "imports into the list in the last 24 hours", uploaded: rows } };
  if (hits.length > 1) return { state: "unknown", evidence: { reason: "more than one matching import", candidates: hits.map((h) => h.importId) } };
  return importState(hits[0]!);
}
