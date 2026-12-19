/**
 * ActiveCampaign API v3 adapter (email channel). Written against ActiveCampaign's first-party developer reference
 * (developers.activecampaign.com/reference, read 2026-12-19). Every fact used here is cited in SOURCES.
 *
 * Sending: the v3 API documents the whole campaign path, so no v1 call is used:
 *   POST /api/3/campaign (create, type "single") → POST /api/3/messages (sender, subject, HTML and text) →
 *   POST /api/3/campaignMessages (link) → PUT /api/3/campaigns/{id}/edit (lists, segment, tracking, schedule) →
 *   PUT /api/3/campaigns/{id}/enable (status scheduled; "queues the sending engine" for a one-off campaign).
 * The v1 actions (campaign_create, campaign_send) are not needed: the reference names v3 equivalents for them.
 *
 * Authentication: the user's API token from the vault in the `Api-Token` header. The base URL is per account (the
 * "Developer" settings tab is the source of truth), configured as the "activecampaign" base URL; paths start with
 * /api/3. Create calls carry no idempotency key, so the campaign gets a unique name derived from the action key: an
 * execute that finds its campaign already scheduled or sent stops there, one that finds its draft resumes it, and
 * reconciliation finds a campaign whose responses were lost by the same name.
 */
import type { FailureInfo } from "../../core/recovery";
import { failureOf, missingCredential, okResponse, request, sha256Hex, statusOf, summarise, type HttpResult } from "../http";
import type { ExecuteResult, MetricItem, OperationSpec, ProviderAdapter, ProviderContext, ReconcileResult, Restriction } from "../types";

const READ_AT = "2026-12-19";
const REF = "https://developers.activecampaign.com/reference";
export const SOURCES = {
  authentication: `${REF}/authentication`,
  baseUrl: `${REF}/url`,
  rateLimits: `${REF}/rate-limits`,
  errors: `${REF}/errors`,
  createCampaign: `${REF}/create-campaign`,
  editCampaign: `${REF}/edit-campaign`,
  scheduleCampaign: `${REF}/schedule-a-campaign`,
  createMessage: `${REF}/create-a-new-message`,
  createCampaignMessage: `${REF}/create-a-campaign-message`,
  campaignMessages: `${REF}/retrieve-campaign-messages-associated-campaign`,
  retrieveCampaign: `${REF}/retrieve-a-campaign`,
  listCampaigns: `${REF}/list-all-campaigns`,
  reportTotals: `${REF}/retrieve-a-campaign-report-totals`,
  lists: `${REF}/retrieve-all-lists`,
  pagination: `${REF}/pagination`,
  personalizationTags: `${REF}/list-all-personalization-tags`,
  loggedInUser: `${REF}/get-user-loggedin`,
  antiSpam: "https://www.activecampaign.com/legal/anti-spam-policy",
} as const;
const src = (url: string) => ({ url, readAt: READ_AT });

const R_SEND: Restriction = {
  summary: "Campaigns to the account's own permission-based lists through the official v3 API are allowed under ActiveCampaign's Anti-Spam Policy.",
  automated: "allowed_with_conditions",
  conditions: [
    "Direct permission from every subscriber; no paid, rented or borrowed lists (Anti-Spam Policy 1.3, 1.4).",
    "An unsubscribe link and a full, legitimate physical address in every email (Anti-Spam Policy 2.2, 2.3); the adapter adds ActiveCampaign's unsubscribe tag when the content has none.",
    "Accounts with abnormal bounce, unsubscribe or complaint rates are put under review (Anti-Spam Policy 3.1–3.3).",
    "5 requests per second per account; a 429 carries Retry-After.",
  ],
  sources: [src(SOURCES.antiSpam), src(SOURCES.scheduleCampaign), src(SOURCES.rateLimits)],
};

export const ACTIVECAMPAIGN_OPERATIONS: OperationSpec[] = [
  {
    id: "activecampaign.campaigns.send", provider: "activecampaign", channel: "email", title: "Send a campaign (newsletter or return campaign) to lists", spendEffect: "none", actionKinds: ["newsletter", "return_campaign"], verification: "private_evidence", isRead: false,
    restriction: R_SEND,
    endpoint: { method: "POST", url: "https://{youraccountname}.api-us1.com/api/3/campaign", docs: SOURCES.createCampaign },
    limits: { note: "5 requests per second per account; over it, 429 with Retry-After (seconds) and RateLimit-Limit / RateLimit-Remaining headers. A send takes about seven calls.", source: src(SOURCES.rateLimits) },
  },
];

const HOST = "activecampaign";
const UNSUB_TAG = "%UNSUBSCRIBELINK%";

/** ActiveCampaign campaign status codes (list-all-campaigns filters[status]). */
const STATUS = { draft: "0", scheduled: "1", sending: "2", paused: "3", stopped: "4", complete: "5", disabled: "6", pendingReview: "7" } as const;

// ------------------------------------------------------------------------------------------------

function refine(status: number, body: any): Partial<FailureInfo> | null {
  const detail = JSON.stringify(body ?? "");
  if (status === 402) return { class: "credits_exhausted", message: "ActiveCampaign could not process the request because of an account payment issue (402)." };
  if (status === 403 && /entitled/i.test(detail)) return { class: "setup_required", message: "The ActiveCampaign account is not entitled to campaigns (403)." };
  // The errors page documents 403 for a request that "could not be authenticated or ... is not authorized".
  if (status === 401 || status === 403) return { class: "auth_expired", message: `ActiveCampaign could not authenticate the API token, or its user may not access this resource (${status}).` };
  if (status === 406) return { class: "content_defect", message: "ActiveCampaign received an empty request body (406)." };
  return null;
}

const acFailure = (ctx: ProviderContext, r: HttpResult): FailureInfo => failureOf(ctx, r, { refine });
const fail = (cls: FailureInfo["class"], message: string): ExecuteResult => ({ outcome: "failed", failure: { class: cls, message } });

/** Account API URL without a trailing /api/3 (the Developer tab gives the bare account URL). */
const url = (ctx: ProviderContext, path: string) => `${ctx.baseUrl(HOST).replace(/\/+$/, "").replace(/\/api\/3$/, "")}/api/3${path}`;

function call(ctx: ProviderContext, token: string, method: "GET" | "POST" | "PUT", path: string, opts: { json?: unknown; query?: Record<string, string | number | undefined> } = {}): Promise<HttpResult> {
  return request(ctx, { hostKey: HOST, path: url(ctx, path), method, headers: { "api-token": token }, json: opts.json, query: opts.query });
}

/** A write step: a lost response or a 5xx may have taken effect (unknown); any other non-2xx is a refusal. */
function writeStep(ctx: ProviderContext, r: HttpResult, what: string): { ok: any } | { result: ExecuteResult } {
  if (r.kind === "transport") return { result: { outcome: "unknown", reason: `${r.error} after ${what} was sent: ${r.detail}` } };
  if (r.status >= 500) return { result: { outcome: "unknown", reason: `ActiveCampaign answered ${r.status} to ${what}; it may have taken effect` } };
  if (r.status < 200 || r.status >= 300) return { result: { outcome: "failed", failure: acFailure(ctx, r) } };
  return { ok: r.body ?? {} };
}

export async function campaignName(actionKey: string): Promise<string> {
  return `ov-${(await sha256Hex(actionKey)).slice(0, 40)}`;
}

const EMAIL = /^[^\s@<>()",;:\\[\]]+@[^\s@<>()",;:\\[\]]+\.[^\s@<>()",;:\\[\]]+$/;
const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export function textToHtml(text: string): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  const link = (u: string) => {
    let href = u;
    let tail = "";
    for (;;) {
      const m = /(?:[.,;:!?)]|&quot;|&#39;|&gt;)$/.exec(href);
      if (!m) break;
      tail = m[0] + tail;
      href = href.slice(0, -m[0].length);
    }
    return `<a href="${href}">${href}</a>${tail}`;
  };
  const paras = text.replace(/\r\n?/g, "\n").split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const body = paras.map((p) => `<p>${esc(p).replace(/https?:\/\/[^\s<]+/g, link).replace(/\n/g, "<br>")}</p>`).join("\n");
  return `<!DOCTYPE html>\n<html><head><meta charset="utf-8"></head><body>\n${body}\n</body></html>`;
}

/** Every email needs an unsubscribe link (Anti-Spam Policy 2.2). */
function withUnsubscribe(html: string, text: string): { html: string; text: string } {
  // unconfirmed: the tag name %UNSUBSCRIBELINK% comes from ActiveCampaign's help centre (search results; the help pages
  // answered 403 to a direct fetch on 2026-12-19). The API reference documents the personalization-tag catalogue
  // (GET /api/3/persTags) without listing the built-in tags.
  const footerHtml = `<p style="font-size:12px"><a href="${UNSUB_TAG}">Unsubscribe</a></p>`;
  const outHtml = html.includes(UNSUB_TAG) ? html : /<\/body>/i.test(html) ? html.replace(/<\/body>/i, `${footerHtml}\n</body>`) : `${html}\n${footerHtml}`;
  const outText = text.includes(UNSUB_TAG) ? text : `${text}\n\nUnsubscribe: ${UNSUB_TAG}`;
  return { html: outHtml, text: outText };
}

interface Campaign {
  id: string;
  name?: string;
  status?: string;
  send_amt?: string;
  total_amt?: string;
  sdate?: string | null;
  ldate?: string | null;
}

async function findCampaign(ctx: ProviderContext, token: string, name: string): Promise<{ found: Campaign | null } | { error: HttpResult }> {
  // filters[name] is a contains match; compare the exact name.
  const r = await call(ctx, token, "GET", "/campaigns", { query: { "filters[name]": name, "orders[cdate]": "DESC", limit: 100 } });
  const ok = okResponse(r);
  if (!ok) return { error: r };
  return { found: ((ok.body?.campaigns ?? []) as Campaign[]).find((c) => c.name === name) ?? null };
}

async function resolveLists(ctx: ProviderContext, token: string, payload: Record<string, any>): Promise<{ listIds: number[]; segmentId: string | null } | FailureInfo> {
  const explicit = (Array.isArray(payload.listIds) ? payload.listIds : []).map(Number).filter((n: number) => Number.isInteger(n) && n > 0);
  const segmentId = payload.segmentId !== undefined && payload.segmentId !== null && String(payload.segmentId).trim() ? String(payload.segmentId).trim() : null;
  if (explicit.length) return { listIds: explicit, segmentId };
  const seg = String(payload.segment ?? "").trim();
  if (!seg) return { class: "setup_required", message: "no audience: the work order names no segment and no ActiveCampaign list ids" };
  const ref = /^(list|segment):(.+)$/i.exec(seg);
  if (ref?.[1]!.toLowerCase() === "list") {
    const id = Number(ref[2]);
    if (!Number.isInteger(id) || id <= 0) return { class: "setup_required", message: `"${seg.slice(0, 80)}" is not a list id` };
    return { listIds: [id], segmentId };
  }
  if (ref) return { class: "setup_required", message: "an ActiveCampaign segment narrows lists: configure listIds together with the segment" };
  const r = await call(ctx, token, "GET", "/lists", { query: { "filters[name]": seg, limit: 100 } });
  const ok = okResponse(r);
  if (!ok) return acFailure(ctx, r);
  const hit = ((ok.body?.lists ?? []) as Array<{ id: string; name: string }>).find((l) => l.name === seg);
  if (!hit) return { class: "setup_required", message: `segment "${seg.slice(0, 80)}" matches no ActiveCampaign list by exact name; map it to list ids` };
  return { listIds: [Number(hit.id)], segmentId };
}

const isoWithOffset = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "+00:00");

function campaignState(c: Campaign): ReconcileResult {
  const sent = num(c.send_amt) ?? 0;
  const evidence = { campaignId: c.id, externalId: c.id, status: c.status ?? null, sendAmt: num(c.send_amt), totalAmt: num(c.total_amt), lastSent: c.ldate ?? null, method: "ActiveCampaign campaign record (send counters)" };
  if (sent > 0) return { state: "verified", externalId: c.id, publicUrl: null, evidence };
  switch (c.status) {
    case STATUS.draft:
      return { state: "not_found", evidence: { ...evidence, reason: "the campaign exists as a draft and was never scheduled; nothing was sent" } };
    case STATUS.scheduled:
    case STATUS.sending:
    case STATUS.paused:
      return { state: "submitted", evidence };
    case STATUS.pendingReview:
      return { state: "submitted", evidence: { ...evidence, note: "pending ActiveCampaign review before sending" } };
    case STATUS.stopped:
    case STATUS.complete:
    case STATUS.disabled:
      return { state: "failed", evidence: { ...evidence, reason: "the campaign ended without sending any message" } };
    default:
      return { state: "unknown", evidence };
  }
}

const METRIC_NAMES = ["sent", "delivered", "opens", "unique_clicks", "bounces", "complaints", "unsubscribes"] as const;

// ------------------------------------------------------------------------------------------------

export const activecampaignAdapter: ProviderAdapter = {
  id: "activecampaign",
  hostKeys: [HOST],
  operations: ACTIVECAMPAIGN_OPERATIONS,

  async execute(ctx, input): Promise<ExecuteResult> {
    if (input.operation !== "activecampaign.campaigns.send") return fail("policy_denial", `unknown write operation ${input.operation}`);
    const token = await ctx.credential(input.accountId);
    if (!token) return { outcome: "failed", failure: missingCredential(input.accountId) };
    const p = input.payload;
    const subject = String(p.subject ?? p.title ?? "").trim();
    if (!subject) return fail("content_defect", "empty subject");
    const text0 = String(p.text ?? "").trim();
    if (!text0) return fail("content_defect", "empty campaign text");
    const fromname = String(p.fromName ?? "").trim();
    const fromemail = String(p.fromEmail ?? "").trim();
    // reply2 is required by the API; without a separate reply-to address it is set explicitly to the sender.
    const reply2 = String(p.replyTo ?? p.fromEmail ?? "").trim();
    if (!fromname || !EMAIL.test(fromemail) || !EMAIL.test(reply2)) return fail("setup_required", "the ActiveCampaign sender (fromName, fromEmail, replyTo) is not configured for this account");
    const { html, text } = withUnsubscribe(typeof p.html === "string" && p.html.trim() ? p.html : textToHtml(text0), text0);
    const lists = await resolveLists(ctx, token, p);
    if ("class" in lists) return { outcome: "failed", failure: lists };
    const name = await campaignName(input.actionKey);

    // 1. Never twice: the campaign may exist from an earlier attempt whose responses were lost.
    const prior = await findCampaign(ctx, token, name);
    if ("error" in prior) return { outcome: "failed", failure: acFailure(ctx, prior.error) };
    let campaignId: string;
    if (prior.found) {
      if (prior.found.status !== STATUS.draft) return { outcome: "submitted", externalId: String(prior.found.id), publicUrl: null, raw: { reused: true, status: prior.found.status } };
      campaignId = String(prior.found.id);
    } else {
      const c = writeStep(ctx, await call(ctx, token, "POST", "/campaign", { json: { name, type: "single", canSplitContent: false } }), "campaign create");
      if ("result" in c) return c.result;
      if (!c.ok.id) return { outcome: "unknown", reason: "campaign create answered without an id" };
      campaignId = String(c.ok.id);
    }

    // 2. The message, linked once (an existing link is returned unchanged).
    const linked = await call(ctx, token, "GET", `/campaigns/${encodeURIComponent(campaignId)}/campaignMessages`);
    const lok = okResponse(linked);
    if (!lok) return { outcome: "failed", failure: acFailure(ctx, linked) };
    if (!((lok.body?.campaignMessages ?? []) as unknown[]).length) {
      const m = writeStep(ctx, await call(ctx, token, "POST", "/messages", { json: { message: { name, fromname, fromemail, reply2, subject, text, html, format: "mime", charset: "utf-8" } } }), "message create");
      if ("result" in m) return m.result;
      const messageId = m.ok?.message?.id;
      if (!messageId) return { outcome: "unknown", reason: "message create answered without an id" };
      const link = writeStep(ctx, await call(ctx, token, "POST", "/campaignMessages", { json: { campaignMessage: { campaignid: Number(campaignId), messageid: Number(messageId) } } }), "campaign message link");
      if ("result" in link) return link.result;
    }

    // 3. Audience, tracking and schedule, every safety-relevant field explicit.
    const edit: Record<string, unknown> = {
      listIds: lists.listIds,
      readTrackingEnabled: true,
      linkTrackingEnabled: true,
      replyTrackingEnabled: false,
      googleAnalyticsLinkTrackingEnabled: false,
      publicCampaignArchive: false,
      canSplitContent: false,
      // unconfirmed: the reference gives scheduledDate as "Date of sending" without a format; ISO 8601 with an explicit
      // UTC offset is sent so the time cannot be read in another zone.
      scheduledDate: isoWithOffset(ctx.now()),
    };
    if (lists.segmentId) edit.segmentId = lists.segmentId;
    if (p.addressId !== undefined && p.addressId !== null && p.addressId !== "") edit.addressId = Number(p.addressId);
    const e = writeStep(ctx, await call(ctx, token, "PUT", `/campaigns/${encodeURIComponent(campaignId)}/edit`, { json: edit }), "campaign edit");
    if ("result" in e) return e.result;

    // 4. Enable: status scheduled; business-rule failures come back as 200 with succeeded 0.
    const en = writeStep(ctx, await call(ctx, token, "PUT", `/campaigns/${encodeURIComponent(campaignId)}/enable`), "campaign enable");
    if ("result" in en) return en.result;
    if (Number(en.ok?.succeeded) !== 1) return fail("hard_refusal", `ActiveCampaign did not schedule the campaign: ${String(en.ok?.message ?? "succeeded 0").slice(0, 200)}`);
    return { outcome: "submitted", externalId: campaignId, publicUrl: null, raw: summarise({ campaignId, enable: en.ok }) };
  },

  async reconcile(ctx, input): Promise<ReconcileResult> {
    if (input.operation !== "activecampaign.campaigns.send") return { state: "unknown", evidence: { reason: `unknown operation ${input.operation}` } };
    const token = await ctx.credential(input.accountId);
    if (!token) return { state: "unknown", evidence: { reason: "no credential to read the account" } };
    let id = input.externalId;
    if (!id) {
      const name = await campaignName(input.actionKey);
      const f = await findCampaign(ctx, token, name);
      if ("error" in f) return { state: "unknown", evidence: { reason: "campaign list read failed", status: statusOf(f.error) } };
      if (!f.found) return { state: "not_found", evidence: { searched: "campaigns by name", name } };
      id = String(f.found.id);
    }
    const r = await call(ctx, token, "GET", `/campaigns/${encodeURIComponent(id)}`);
    if (r.kind === "response" && r.status === 404) return { state: "not_found", evidence: { externalId: id, lookup: 404 } };
    const c = okResponse(r)?.body?.campaign as Campaign | undefined;
    if (!c?.id) return { state: "unknown", evidence: { externalId: id, lookup: statusOf(r) } };
    return campaignState(c);
  },

  async metrics(ctx, input): Promise<{ items: MetricItem[] }> {
    const observedAt = ctx.now().toISOString();
    const unknown = (id: string): MetricItem[] => METRIC_NAMES.map((metric) => ({ externalId: id, metric, value: null, observedAt }));
    const token = await ctx.credential(input.accountId);
    if (!token || input.operation !== "activecampaign.campaigns.send") return { items: input.externalIds.flatMap(unknown) };
    const items: MetricItem[] = [];
    for (const id of input.externalIds) {
      const r = await call(ctx, token, "GET", `/campaigns/${encodeURIComponent(id)}/reportTotals`);
      const t = okResponse(r)?.body;
      if (!t) {
        items.push(...unknown(id));
        continue;
      }
      const v: Record<(typeof METRIC_NAMES)[number], number | null> = {
        sent: num(t.sendAmt), // "Number of sends attempted"
        delivered: num(t.totalAmt), // "Number of sends delivered"
        opens: num(t.uniqueOpens), // contacts who opened at least once
        unique_clicks: num(t.subscriberClicks), // contacts who clicked at least one link (uniqueLinkClicks counts distinct links)
        bounces: num(t.totalBounces), // hard and soft bounces, lifetime
        complaints: null, // not reported by report totals
        unsubscribes: num(t.unsubscribes),
      };
      for (const metric of METRIC_NAMES) items.push({ externalId: id, metric, value: v[metric], observedAt });
    }
    return { items };
  },

  async probe(ctx, input) {
    // Read-only: no campaigns, messages or tests are created or sent.
    const token = await ctx.credential(input.accountId);
    if (!token) return { ok: false, detail: "no credential for this account" };
    const r = await call(ctx, token, "GET", "/users/me");
    if (okResponse(r)) return { ok: true, detail: "logged-in user read succeeded" };
    const f = acFailure(ctx, r);
    return { ok: false, detail: `${f.class}: ${f.message}` };
  },
};
