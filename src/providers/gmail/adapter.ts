/**
 * Gmail API adapter (outreach channel). Written against Google's first-party Gmail API reference, guides and Gmail
 * help pages (read 2026-12-19); every fact used here is cited in SOURCES.
 *
 * Sending: one RFC 2822 text/plain message per action, base64url-encoded in `raw`, through users.messages.send. The
 * API takes no idempotency key, so the message carries a deterministic Message-ID derived from the action key:
 * before sending, and when reconciling a send whose response was lost, the mailbox is searched with the documented
 * `rfc822msgid:` operator. A 200 from messages.send does not prove the message went out (Resolve errors), so the
 * send is only `submitted`; reconciliation verifies it from the SENT copy and the absence of a bounce in its thread.
 *
 * Reading: inbound replies come from history.list (partial sync from a stored historyId, with the documented full
 * sync by time when the historyId has expired); discovery reads the threads under a configured label.
 *
 * Authentication: an OAuth 2.0 access token for the mailbox from the vault (Bearer). Scopes: gmail.send to send,
 * gmail.readonly to read (Choose Gmail API scopes).
 */
import type { FailureInfo } from "../../core/recovery";
import { executeOutcome, failureOf, missingCredential, okResponse, request, sha256Hex, statusOf, type HttpResult } from "../http";
import type { DiscoveryItem, ExecuteResult, MetricItem, OperationSpec, ProviderAdapter, ProviderContext, ReadResult, ReconcileResult, Restriction } from "../types";

const READ_AT = "2026-12-19";
const API = "https://developers.google.com/workspace/gmail/api";
const REST = `${API}/reference/rest/v1`;
export const SOURCES = {
  discovery: "https://gmail.googleapis.com/$discovery/rest?version=v1",
  send: `${REST}/users.messages/send`,
  messagesList: `${REST}/users.messages/list`,
  messagesGet: `${REST}/users.messages/get`,
  threadsList: `${REST}/users.threads/list`,
  threadsGet: `${REST}/users.threads/get`,
  historyList: `${REST}/users.history/list`,
  labelsList: `${REST}/users.labels/list`,
  getProfile: `${REST}/users/getProfile`,
  sendingGuide: `${API}/guides/sending`,
  threadsGuide: `${API}/guides/threads`,
  syncGuide: `${API}/guides/sync`,
  filteringGuide: `${API}/guides/filtering`,
  errors: `${API}/guides/handle-errors`,
  quota: `${API}/reference/quota`,
  scopes: `${API}/auth/scopes`,
  usageTiers: "https://developers.google.com/workspace/guides/quota-usage-tiers",
  searchOperators: "https://support.google.com/mail/answer/7190",
  bounces: "https://support.google.com/mail/answer/6596",
  personalLimits: "https://support.google.com/mail/answer/22839",
  workspaceLimits: "https://knowledge.workspace.google.com/admin/gmail/gmail-sending-limits-in-google-workspace",
  senderGuidelines: "https://support.google.com/a/answer/81126",
  programPolicies: "https://support.google.com/mail/answer/16734397",
  dsnFormat: "https://www.rfc-editor.org/rfc/rfc3464",
} as const;
const src = (url: string) => ({ url, readAt: READ_AT });

const R_SEND: Restriction = {
  summary: "Individual messages from the account's own mailbox through users.messages.send are allowed within Gmail's Program Policies, the email sender guidelines and the sending limits.",
  automated: "allowed_with_conditions",
  conditions: [
    "No spam or unsolicited commercial email; messages comply with CAN-SPAM and other anti-spam laws; email addresses are not distributed without consent (Gmail Program Policies). A first message or follow-up therefore goes to one recipient, so no recipient sees another's address.",
    "All senders: SPF or DKIM on the sending domain, messages formatted to RFC 5322, a spam rate below 0.3% in Postmaster Tools. Senders of more than 5,000 messages a day to Gmail also need SPF, DKIM and DMARC with From alignment and one-click unsubscribe for marketing messages (Email sender guidelines).",
    "Sending limits per user per day are shared by every client of the mailbox: 500 messages and 500 recipients per message for consumer Gmail; Google Workspace 2,000 messages per user (1,500 by mail merge, 500 on trial) and 3,000 unique external recipients; the API allows 500 recipients per message. Over the limit the API answers 429, possibly for several hours.",
    "A 200 from messages.send does not prove the message was sent: delivery is verified from the SENT copy and the absence of a bounce in its thread.",
    "First messages and follow-ups carry a List-Unsubscribe mailto header; answers asking to unsubscribe are surfaced as unsubscribe requests.",
    "Quota: 6,000 units per minute per user and 1,200,000 per project; messages.send costs 100 units. From 1 February 2027 external AI agents that call Workspace REST APIs directly are held to Standard Tier quotas; tier, billing and quota changes are the owner's, in Google Cloud, outside Overvoid.",
  ],
  sources: [src(SOURCES.programPolicies), src(SOURCES.senderGuidelines), src(SOURCES.personalLimits), src(SOURCES.workspaceLimits), src(SOURCES.errors), src(SOURCES.quota), src(SOURCES.usageTiers)],
};

const R_READ: Restriction = {
  summary: "Reading the account's own mailbox with the owner's OAuth grant is allowed.",
  automated: "allowed_with_conditions",
  conditions: [
    "gmail.readonly is a restricted scope: a public app needs restricted-scope verification, and storing or transmitting the data on servers needs a security assessment (Choose Gmail API scopes).",
    "Quota: history.list 2 units, labels.list 1, messages.list 5, threads.list 10, messages.get 60 and threads.get 120 with bodies; 6,000 units per minute per user.",
    "History records are typically available for at least a week; an expired start id answers 404 and needs a full sync.",
  ],
  sources: [src(SOURCES.scopes), src(SOURCES.quota), src(SOURCES.syncGuide), src(SOURCES.usageTiers)],
};

/** Each read stays within half the per-user minute quota (6,000 units): 50 × 60 units, 25 × 120 units. */
const MAX_INBOUND_PER_READ = 50;
const MAX_THREADS_PER_READ = 25;

export const GMAIL_OPERATIONS: OperationSpec[] = [
  {
    id: "gmail.messages.send", provider: "gmail", channel: "outreach", title: "Send one email from the account's mailbox (first message, follow-up, reply or requested item)", spendEffect: "none", actionKinds: ["cold_outreach", "follow_up", "reply", "requested_item"], verification: "private_evidence", isRead: false,
    restriction: R_SEND,
    endpoint: { method: "POST", url: "https://gmail.googleapis.com/gmail/v1/users/{userId}/messages/send", docs: SOURCES.send },
    limits: { perDay: 500, note: "500 messages a day for consumer Gmail; Google Workspace allows 2,000 per user (1,500 by mail merge, 500 on trial). The lower documented value applies until the account type is known. 500 recipients per message. messages.send costs 100 of the 6,000 quota units per user per minute.", source: src(SOURCES.personalLimits) },
  },
  {
    id: "gmail.inbox.read", provider: "gmail", channel: "outreach", title: "Inbound replies, bounces and unsubscribe requests", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "inbound",
    restriction: R_READ,
    endpoint: { method: "GET", url: "https://gmail.googleapis.com/gmail/v1/users/{userId}/history", docs: SOURCES.historyList },
    limits: { note: `history.list 2 units, messages.get (full) 60 units; one read fetches at most ${MAX_INBOUND_PER_READ} messages (half the 6,000 units per user per minute).`, source: src(SOURCES.quota) },
  },
  {
    id: "gmail.threads.read", provider: "gmail", channel: "outreach", title: "Threads under a label (for example press-request newsletters)", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "discovery",
    restriction: R_READ,
    endpoint: { method: "GET", url: "https://gmail.googleapis.com/gmail/v1/users/{userId}/threads", docs: SOURCES.threadsList },
    limits: { note: `threads.list 10 units, threads.get (full) 120 units; one read fetches at most ${MAX_THREADS_PER_READ} threads (half the 6,000 units per user per minute).`, source: src(SOURCES.quota) },
  },
];

const HOST = "gmail";
const ME = "/gmail/v1/users/me";
const SKIP_INBOUND = new Set(["SENT", "DRAFT", "SPAM", "TRASH", "CHAT"]);
const META_HEADERS = ["From", "To", "Subject", "Message-ID", "In-Reply-To", "References", "Content-Type", "Date"];

// ------------------------------------------------------------------------------------------------
// HTTP

function g(ctx: ProviderContext, token: string, path: string, opts: { method?: "GET" | "POST"; query?: Record<string, string | number | boolean | undefined>; json?: unknown } = {}): Promise<HttpResult> {
  return request(ctx, { hostKey: HOST, path: `${ME}${path}`, method: opts.method ?? "GET", token, query: opts.query, json: opts.json });
}

/** Repeated query parameters (metadataHeaders, labelIds) are written into the path: one key per value. */
const repeated = (key: string, values: string[]) => values.map((v) => `${key}=${encodeURIComponent(v)}`).join("&");
const enc = encodeURIComponent;

function refineFor(ctx: ProviderContext) {
  return (status: number, body: any): Partial<FailureInfo> | null => {
    const reason = String(body?.error?.errors?.[0]?.reason ?? "");
    const message = String(body?.error?.message ?? "");
    if (status === 401) return { class: "auth_expired", message: "Google rejected the access token (401 authError): refresh it, or the owner re-authorizes the mailbox." };
    if (status === 403) {
      if (reason === "rateLimitExceeded" || reason === "userRateLimitExceeded") return { class: "rate_limited", message: `Gmail ${reason} (403); retry with backoff.` };
      if (reason === "dailyLimitExceeded") return { class: "rate_limited", message: "The Google Cloud project's own quota cap is reached (dailyLimitExceeded); changing it is a Google Cloud setting outside Overvoid." };
      if (reason === "domainPolicy") return { class: "setup_required", message: "The mailbox's domain administrators do not allow this app to use Gmail (domainPolicy)." };
      // unconfirmed: the Resolve errors page lists no reason for a missing scope; Google APIs answer 403 with a
      // message about insufficient authentication scopes.
      if (/scope|permission/i.test(message)) return { class: "setup_required", message: "The mailbox grant lacks a Gmail scope this operation needs." };
    }
    if (status === 429) {
      // unconfirmed: the Resolve errors page says the 429 comes "with a retry time" without giving its format; Gmail
      // writes it into the message as "Retry after <RFC 3339 time>".
      const at = /retry after\s+(\d{4}-\d{2}-\d{2}T[\d:.]+Z)/i.exec(message)?.[1];
      const ms = at ? Date.parse(at) : NaN;
      return { class: "rate_limited", message: `Gmail sending or request limit reached (429): ${message.slice(0, 160)}`, ...(Number.isFinite(ms) ? { retryAfterSeconds: Math.max(0, Math.ceil((ms - ctx.now().getTime()) / 1000)) } : {}) };
    }
    return null;
  };
}

const gFailure = (ctx: ProviderContext, r: HttpResult): FailureInfo => failureOf(ctx, r, { refine: refineFor(ctx) });
const fail = (cls: FailureInfo["class"], message: string): ExecuteResult => ({ outcome: "failed", failure: { class: cls, message } });
const readError = (failure: FailureInfo): Error => Object.assign(new Error(`gmail read failed: ${failure.class}: ${failure.message}`), { failure });
const is404 = (r: HttpResult) => r.kind === "response" && r.status === 404;

// ------------------------------------------------------------------------------------------------
// Message parts

interface Header { name: string; value: string }
interface Part { partId?: string; mimeType?: string; filename?: string; headers?: Header[]; body?: { size?: number; data?: string; attachmentId?: string }; parts?: Part[] }
interface GMessage { id: string; threadId: string; labelIds?: string[]; snippet?: string; historyId?: string; internalDate?: string; payload?: Part }

const header = (p: Part | undefined, name: string): string | null => p?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? null;
const ADDR = /[^\s<>()"',;:[\]\\]+@[^\s<>()"',;:[\]\\]+\.[^\s<>()"',;:[\]\\]+/g;
export function addressOf(v: string | null): string | null {
  if (!v) return null;
  const angle = /<([^<>\s]+@[^<>\s]+)>/.exec(v)?.[1];
  return (angle ?? v.match(ADDR)?.[0] ?? null)?.toLowerCase() ?? null;
}
const addressesOf = (v: string | null): string[] => (v ? (v.match(ADDR) ?? []).map((a) => a.toLowerCase()) : []);
const msgIds = (v: string | null): string[] => (v ? v.match(/<[^<>\s]+>/g) ?? [] : []);
const millis = (m: GMessage) => Number(m.internalDate ?? 0);
const iso = (ms: number) => new Date(ms).toISOString();

function b64urlToBytes(s: string): Uint8Array {
  const t = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(t + "=".repeat((4 - (t.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function bytesToB64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
const toB64url = (s: string) => bytesToB64(new TextEncoder().encode(s)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function decodeData(data: string, contentType: string | null): string {
  const bytes = b64urlToBytes(data);
  const charset = /charset="?([^";\s]+)"?/i.exec(contentType ?? "")?.[1] ?? "utf-8";
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

function findPart(p: Part | undefined, mime: string): Part | null {
  if (!p) return null;
  if (p.mimeType?.toLowerCase() === mime && !p.filename && p.body?.data) return p;
  for (const c of p.parts ?? []) {
    const hit = findPart(c, mime);
    if (hit) return hit;
  }
  return null;
}

function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n");
}

/** The plain-text body: the text/plain part, else the text/html part as text. */
export function plainBody(p: Part | undefined): string {
  const t = findPart(p, "text/plain");
  if (t) return decodeData(t.body!.data!, header(t, "Content-Type"));
  const h = findPart(p, "text/html");
  if (h) return htmlToText(decodeData(h.body!.data!, header(h, "Content-Type")));
  return "";
}

/** Remove quoted history only where it is clearly marked: an "On … wrote:" line followed by ">" lines, an
 * "Original Message" separator, or a trailing block of ">" lines. */
export function stripQuoted(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const quotedFrom = (j: number) => {
    while (j < lines.length && !lines[j]!.trim()) j++;
    return j < lines.length && /^\s*>/.test(lines[j]!);
  };
  let cut = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!.trim();
    if (/^-{2,}\s*Original Message\s*-{2,}$/i.test(l)) {
      cut = i;
      break;
    }
    if (/^On\b.*\bwrote:$/i.test(l) && quotedFrom(i + 1)) {
      cut = i;
      break;
    }
    if (/^On\b/i.test(l) && /\bwrote:$/i.test((lines[i + 1] ?? "").trim()) && quotedFrom(i + 2)) {
      cut = i;
      break;
    }
  }
  const out = lines.slice(0, cut);
  while (out.length && (/^\s*>/.test(out[out.length - 1]!) || !out[out.length - 1]!.trim())) out.pop();
  return out.join("\n").trim();
}

/** Gmail's bounce comes from "Mail Delivery Subsystem (mailer-daemon@googlemail.com)" (support answer 6596); other
 * systems send a postmaster message or an RFC 3464 report (multipart/report; report-type=delivery-status). */
export function isBounce(m: GMessage): boolean {
  const local = (addressOf(header(m.payload, "From")) ?? "").split("@")[0];
  const ct = (header(m.payload, "Content-Type") ?? m.payload?.mimeType ?? "").toLowerCase();
  return local === "mailer-daemon" || local === "postmaster" || (ct.includes("multipart/report") && ct.includes("delivery-status"));
}

/** Failed recipients from the RFC 3464 delivery-status part (Final-Recipient with Action: failed). */
function failedRecipients(m: GMessage): string[] {
  const part = findPart(m.payload, "message/delivery-status");
  if (!part) return [];
  const text = decodeData(part.body!.data!, null).replace(/\r\n?/g, "\n");
  const out: string[] = [];
  for (const block of text.split(/\n\s*\n/)) {
    const rcpt = /^Final-Recipient:\s*[^;\n]+;\s*(\S+)\s*$/im.exec(block)?.[1];
    const action = /^Action:\s*(\S+)/im.exec(block)?.[1]?.toLowerCase();
    if (rcpt && (!action || action === "failed")) out.push(rcpt.replace(/^<|>$/g, "").toLowerCase());
  }
  return out;
}

const UNSUB_SUBJECT = /^\s*(re:\s*)?unsubscribe\s*$/i;
const isUnsubscribe = (subject: string, text: string) => UNSUB_SUBJECT.test(subject) || /^\s*unsubscribe[.!]?\s*$/i.test(text.split("\n").find((l) => l.trim()) ?? "");

/** The bounce in a thread that belongs to `ours`: after it, and referencing it unless it references nothing known. */
function bounceFor(thread: GMessage[], ours: GMessage): GMessage | null {
  const ourId = header(ours.payload, "Message-ID");
  const known = new Set(thread.map((m) => header(m.payload, "Message-ID")).filter((x): x is string => !!x));
  for (const m of thread) {
    if (m.id === ours.id || millis(m) < millis(ours) || !isBounce(m)) continue;
    const refs = [...msgIds(header(m.payload, "In-Reply-To")), ...msgIds(header(m.payload, "References"))];
    const refsKnown = refs.filter((r) => known.has(r));
    if (!refsKnown.length || (ourId && refsKnown.includes(ourId))) return m;
  }
  return null;
}

// ------------------------------------------------------------------------------------------------
// Message construction (RFC 2822 / 5322, RFC 2047 encoded words)

const ASCII = /^[\x20-\x7e]*$/;
function encodedWords(s: string): string {
  const bytes = new TextEncoder().encode(s);
  const words: string[] = [];
  let start = 0;
  while (start < bytes.length) {
    let end = Math.min(start + 45, bytes.length);
    while (end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--; // never split a UTF-8 sequence
    words.push(`=?UTF-8?B?${bytesToB64(bytes.subarray(start, end))}?=`);
    start = end;
  }
  return words.join("\r\n ");
}
const headerText = (s: string) => (ASCII.test(s) ? s : encodedWords(s));
const mailbox = (name: string | null | undefined, address: string) => {
  const n = (name ?? "").replace(/[\r\n"\\]/g, "").trim();
  if (!n) return address;
  return ASCII.test(n) ? `"${n}" <${address}>` : `${encodedWords(n)} <${address}>`;
};
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const two = (n: number) => String(n).padStart(2, "0");
const rfc5322Date = (d: Date) => `${DAYS[d.getUTCDay()]}, ${two(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())} +0000`;

export interface Recipient { address: string; name?: string | null }
export function buildMessage(m: { from: string; fromName?: string | null; to: Recipient[]; subject: string; date: Date; messageId: string; inReplyTo?: string | null; references?: string[]; listUnsubscribe?: string | null; text: string }): string {
  const lines = [`From: ${mailbox(m.fromName, m.from)}`, `To: ${m.to.map((r) => mailbox(r.name, r.address)).join(", ")}`, `Subject: ${headerText(m.subject)}`, `Date: ${rfc5322Date(m.date)}`, `Message-ID: ${m.messageId}`];
  if (m.inReplyTo) lines.push(`In-Reply-To: ${m.inReplyTo}`);
  if (m.references?.length) lines.push(`References: ${m.references.join(" ")}`);
  if (m.listUnsubscribe) lines.push(`List-Unsubscribe: ${m.listUnsubscribe}`);
  const body = bytesToB64(new TextEncoder().encode(m.text.replace(/\r\n?|\n/g, "\r\n")));
  lines.push("MIME-Version: 1.0", 'Content-Type: text/plain; charset="UTF-8"', "Content-Transfer-Encoding: base64", "", (body.match(/.{1,76}/g) ?? [""]).join("\r\n"));
  return lines.join("\r\n");
}

const EMAIL = /^[^\s@<>()",;:\\[\]]+@[^\s@<>()",;:\\[\]]+\.[^\s@<>()",;:\\[\]]+$/;
function recipientsOf(v: unknown): Recipient[] | { error: string } {
  const list = Array.isArray(v) ? v : [];
  const out: Recipient[] = [];
  for (const r of list) {
    const address = String((r as any)?.address ?? "").trim();
    if (!EMAIL.test(address)) return { error: `recipient "${address.slice(0, 80)}" is not a single email address` };
    const name = (r as any)?.name;
    out.push({ address: address.toLowerCase(), name: typeof name === "string" ? name : null });
  }
  return out;
}

const normalizeText = (s: string) => s.replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").trim();
const reSubject = (s: string) => (/^re:/i.test(s.trim()) ? s.trim() : `Re: ${s.trim()}`);

async function myAddress(ctx: ProviderContext, token: string): Promise<{ email: string; historyId: string } | { error: HttpResult }> {
  const r = await g(ctx, token, "/profile");
  const ok = okResponse(r);
  if (!ok?.body?.emailAddress) return { error: r };
  return { email: String(ok.body.emailAddress).toLowerCase(), historyId: String(ok.body.historyId ?? "") };
}

const metadataPath = (path: string, headers: string[] = META_HEADERS) => `${path}?format=metadata&${repeated("metadataHeaders", headers)}`;

async function getMessage(ctx: ProviderContext, token: string, id: string, format: "metadata" | "full" | "minimal"): Promise<HttpResult> {
  return format === "metadata" ? g(ctx, token, metadataPath(`/messages/${enc(id)}`)) : g(ctx, token, `/messages/${enc(id)}`, { query: { format } });
}

async function listIds(ctx: ProviderContext, token: string, q: string, maxResults: number, extra = ""): Promise<{ ids: string[] } | { error: HttpResult }> {
  const r = await g(ctx, token, `/messages${extra ? `?${extra}` : ""}`, { query: { q, maxResults } });
  const ok = okResponse(r);
  if (!ok) return { error: r };
  return { ids: ((ok.body?.messages ?? []) as Array<{ id: string }>).map((m) => m.id) };
}

/** The deterministic Message-ID of an action (without angle brackets). */
export async function actionMessageId(actionKey: string, fromAddress: string): Promise<string> {
  return `${(await sha256Hex(actionKey)).slice(0, 40)}@${fromAddress.split("@")[1]}`;
}

// ------------------------------------------------------------------------------------------------

async function send(ctx: ProviderContext, input: { accountId: string; actionKey: string; payload: Record<string, any> }): Promise<ExecuteResult> {
  const token = await ctx.credential(input.accountId);
  if (!token) return { outcome: "failed", failure: missingCredential(input.accountId) };
  const p = input.payload;
  const text = normalizeText(String(p.text ?? ""));
  if (!text) return fail("content_defect", "empty message text");
  const recips = recipientsOf(p.recipients);
  if ("error" in recips) return fail("content_defect", recips.error);
  if (!recips.length) return fail("content_defect", "no recipient");
  if (recips.length > 500) return fail("content_defect", "more than 500 recipients in one message (Gmail API limit)");
  const form = String(p.form ?? "");
  const conversational = form === "reply" || form === "requested_item";
  if (!conversational && recips.length > 1) return fail("content_defect", "a first message or follow-up goes to one recipient, so no address is shown to another (Gmail Program Policies)");

  const me = await myAddress(ctx, token);
  if ("error" in me) return { outcome: "failed", failure: gFailure(ctx, me.error) };

  // Threading (Manage threads): the threadId, RFC 2822 References and In-Reply-To, and a matching Subject.
  let threadId = p.threadId ? String(p.threadId).trim() : "";
  const replyRef = p.inReplyTo ? String(p.inReplyTo).trim() : "";
  let inReplyTo: string | null = null;
  let references: string[] = [];
  let origSubject: string | null = null;
  if (/^<[^<>\s]+@[^<>\s]+>$/.test(replyRef)) {
    inReplyTo = replyRef;
    references = [replyRef];
  } else if (replyRef || threadId) {
    let orig: GMessage | null = null;
    if (replyRef) {
      const r = await getMessage(ctx, token, replyRef, "metadata");
      if (is404(r)) return fail("not_found", "the message to answer is no longer in the mailbox");
      const ok = okResponse(r);
      if (!ok) return { outcome: "failed", failure: gFailure(ctx, r) };
      orig = ok.body as GMessage;
    } else {
      const r = await g(ctx, token, metadataPath(`/threads/${enc(threadId)}`));
      if (is404(r)) return fail("not_found", "the thread to answer is no longer in the mailbox");
      const ok = okResponse(r);
      if (!ok) return { outcome: "failed", failure: gFailure(ctx, r) };
      const msgs = ((ok.body?.messages ?? []) as GMessage[]).filter((m) => !isBounce(m));
      orig = msgs[msgs.length - 1] ?? null;
      if (!orig) return fail("not_found", "the thread to answer has no message");
    }
    const mid = header(orig.payload, "Message-ID");
    if (!mid) return fail("content_defect", "the message to answer has no Message-ID header, so an answer cannot reference it");
    inReplyTo = mid;
    references = [...new Set([...msgIds(header(orig.payload, "References")), mid])];
    origSubject = header(orig.payload, "Subject") ?? "";
    if (!threadId) threadId = orig.threadId;
  }
  const subject = (origSubject !== null ? reSubject(origSubject) : String(p.subject ?? p.title ?? "")).replace(/[\r\n]+/g, " ").trim();
  if (!subject || subject === "Re:") return fail("content_defect", "empty subject");

  const rfcId = await actionMessageId(input.actionKey, me.email);
  // Never twice: a message from an earlier attempt whose response was lost carries the same Message-ID.
  const prior = await listIds(ctx, token, `rfc822msgid:${rfcId}`, 1, "includeSpamTrash=true");
  if ("error" in prior) return { outcome: "failed", failure: gFailure(ctx, prior.error) };
  if (prior.ids[0]) return { outcome: "submitted", externalId: prior.ids[0], publicUrl: null, raw: { reused: true } };

  const raw = buildMessage({
    from: me.email,
    fromName: typeof p.fromName === "string" ? p.fromName : null,
    to: recips,
    subject,
    date: ctx.now(),
    messageId: `<${rfcId}>`,
    inReplyTo,
    references,
    listUnsubscribe: conversational ? null : `<mailto:${me.email}?subject=unsubscribe>`,
    text,
  });
  const r = await g(ctx, token, "/messages/send", { method: "POST", json: threadId ? { raw: toB64url(raw), threadId } : { raw: toB64url(raw) } });
  return executeOutcome(ctx, r, (b) => ({ externalId: b?.id ? String(b.id) : null, publicUrl: null }), { refine: refineFor(ctx) });
}

/** Find the sent message: by id, by the deterministic Message-ID, then (if the Message-ID was not kept) by content. */
async function findSent(ctx: ProviderContext, token: string, me: string, input: { actionKey: string; externalId: string | null; payload: Record<string, any> }): Promise<{ msg: GMessage | null; method: string; searched: string[] } | { error: HttpResult }> {
  const searched: string[] = [];
  if (input.externalId) {
    searched.push("message id");
    const r = await getMessage(ctx, token, input.externalId, "metadata");
    const ok = okResponse(r);
    if (ok) return { msg: ok.body as GMessage, method: "message id", searched };
    if (!is404(r)) return { error: r };
  }
  const rfcId = await actionMessageId(input.actionKey, me);
  searched.push(`rfc822msgid:${rfcId}`);
  const byId = await listIds(ctx, token, `rfc822msgid:${rfcId}`, 1, "includeSpamTrash=true");
  if ("error" in byId) return { error: byId.error };
  if (byId.ids[0]) {
    const r = await getMessage(ctx, token, byId.ids[0], "metadata");
    const ok = okResponse(r);
    if (!ok) return { error: r };
    return { msg: ok.body as GMessage, method: "rfc822msgid search", searched };
  }
  // unconfirmed: the reference does not say whether messages.send keeps a client-supplied Message-ID. If Gmail
  // replaced it, the sent copy is found by recipient and identical text among recent sent mail.
  const first = (Array.isArray(input.payload.recipients) ? input.payload.recipients : [])[0]?.address;
  const want = normalizeText(String(input.payload.text ?? ""));
  if (!first || !want) return { msg: null, method: "", searched };
  const q = `in:sent to:${String(first).toLowerCase()} newer_than:30d`;
  searched.push(q);
  const cands = await listIds(ctx, token, q, 10);
  if ("error" in cands) return { error: cands.error };
  for (const id of cands.ids) {
    const r = await getMessage(ctx, token, id, "full");
    const ok = okResponse(r);
    if (!ok) return { error: r };
    if (normalizeText(plainBody((ok.body as GMessage).payload)) === want) return { msg: ok.body as GMessage, method: "sent copy with identical text", searched };
  }
  return { msg: null, method: "", searched };
}

async function reconcileSend(ctx: ProviderContext, input: { accountId: string; actionKey: string; externalId: string | null; payload: Record<string, any> }): Promise<ReconcileResult> {
  const token = await ctx.credential(input.accountId);
  if (!token) return { state: "unknown", evidence: { reason: "no credential to read the mailbox" } };
  const me = await myAddress(ctx, token);
  if ("error" in me) return { state: "unknown", evidence: { reason: "profile read failed", status: statusOf(me.error) } };
  const found = await findSent(ctx, token, me.email, input);
  if ("error" in found) return { state: "unknown", evidence: { reason: "mailbox search failed", status: statusOf(found.error) } };
  const msg = found.msg;
  if (!msg) return { state: "not_found", evidence: { searched: found.searched } };
  const labels = msg.labelIds ?? [];
  const messageId = header(msg.payload, "Message-ID");
  const sentRecord = { id: msg.id, labelIds: labels, internalDate: msg.internalDate ? iso(millis(msg)) : null, to: addressesOf(header(msg.payload, "To")) };
  if (!labels.includes("SENT")) return { state: "submitted", evidence: { externalId: msg.id, threadId: msg.threadId, messageId, sentRecord, reason: "the message exists without the SENT label" } };
  const t = await g(ctx, token, metadataPath(`/threads/${enc(msg.threadId)}`));
  const tok = okResponse(t);
  if (!tok) return { state: "submitted", evidence: { externalId: msg.id, threadId: msg.threadId, messageId, sentRecord, reason: "sent; the bounce check could not read the thread", status: statusOf(t) } };
  const thread = (tok.body?.messages ?? []) as GMessage[];
  const ours = thread.find((m) => m.id === msg.id) ?? msg;
  const bounce = bounceFor(thread, ours);
  if (bounce) {
    return { state: "failed", evidence: { externalId: msg.id, threadId: msg.threadId, messageId, sentRecord, bounce: { id: bounce.id, from: addressOf(header(bounce.payload, "From")), subject: header(bounce.payload, "Subject"), at: iso(millis(bounce)) }, method: found.method } };
  }
  return { state: "verified", externalId: msg.id, publicUrl: null, evidence: { sentRecord, threadId: msg.threadId, messageId, externalId: msg.id, method: `${found.method}; SENT label; no bounce in the thread` } };
}

// ------------------------------------------------------------------------------------------------
// Reads

async function inboundItem(ctx: ProviderContext, token: string, m: GMessage, me: string): Promise<DiscoveryItem | null> {
  const labels = m.labelIds ?? [];
  if (labels.some((l) => SKIP_INBOUND.has(l))) return null;
  const sender = addressOf(header(m.payload, "From"));
  if (sender === me) return null;
  const subject = header(m.payload, "Subject") ?? "";
  const text = stripQuoted(plainBody(m.payload));
  const bounce = isBounce(m);
  let failed = bounce ? failedRecipients(m) : [];
  if (bounce && !failed.length) {
    // No delivery-status part: the bounce answers the account's latest sent message in the thread.
    const t = okResponse(await g(ctx, token, metadataPath(`/threads/${enc(m.threadId)}`)));
    const sent = ((t?.body?.messages ?? []) as GMessage[]).filter((x) => (x.labelIds ?? []).includes("SENT") && millis(x) <= millis(m));
    failed = addressesOf(header(sent[sent.length - 1]?.payload, "To"));
  }
  const signal = bounce ? "bounce" : isUnsubscribe(subject, text) ? "unsubscribe_request" : null;
  const from = bounce ? (failed[0] ?? sender) : sender;
  return {
    externalId: m.id,
    observedAt: iso(millis(m)),
    url: `gmail:message/${m.id}`,
    text,
    kind: "message",
    author: from,
    meta: {
      from,
      sender,
      threadId: m.threadId,
      messageId: header(m.payload, "Message-ID"),
      inReplyTo: header(m.payload, "In-Reply-To"),
      references: header(m.payload, "References"),
      subject,
      labelIds: labels,
      ...(signal ? { signal } : {}),
      ...(bounce ? { failedRecipients: failed } : {}),
    },
  };
}

interface InboundCursor { historyId?: string | null; syncedAt?: string | null }

async function readInbox(ctx: ProviderContext, token: string, cursor: InboundCursor): Promise<ReadResult> {
  const me = await myAddress(ctx, token);
  let reads = 1;
  if ("error" in me) throw readError(gFailure(ctx, me.error));
  const nowIso = ctx.now().toISOString();
  if (!cursor.historyId && !cursor.syncedAt) return { items: [], cursor: { historyId: me.historyId, syncedAt: nowIso }, usage: { reads } };

  const items: DiscoveryItem[] = [];
  const seen = new Set<string>();
  let lastMs = NaN; // arrival time of the last message processed (kept or skipped)
  const take = async (id: string): Promise<void> => {
    if (seen.has(id)) return;
    seen.add(id);
    const r = await getMessage(ctx, token, id, "full");
    reads++;
    if (is404(r)) return; // deleted since it arrived
    const ok = okResponse(r);
    if (!ok) throw readError(gFailure(ctx, r));
    const m = ok.body as GMessage;
    lastMs = millis(m);
    const it = await inboundItem(ctx, token, m, me.email);
    if (it) items.push(it);
  };

  // Partial sync (Synchronize clients with Gmail): history records after the stored id.
  if (cursor.historyId) {
    const records: Array<{ id: string; messages: Array<{ id: string; labelIds?: string[] }> }> = [];
    let pageToken: string | undefined;
    let latest = cursor.historyId;
    let expired = false;
    let pages = 0;
    do {
      const r = await g(ctx, token, "/history?historyTypes=messageAdded", { query: { startHistoryId: cursor.historyId, maxResults: 500, pageToken } });
      reads++;
      if (is404(r)) {
        expired = true;
        break;
      }
      const ok = okResponse(r);
      if (!ok) throw readError(gFailure(ctx, r));
      for (const h of (ok.body?.history ?? []) as Array<{ id: string; messagesAdded?: Array<{ message?: { id: string; labelIds?: string[] } }> }>) {
        records.push({ id: String(h.id), messages: (h.messagesAdded ?? []).map((a) => a.message).filter((x): x is { id: string; labelIds?: string[] } => !!x?.id) });
      }
      latest = String(ok.body?.historyId ?? latest);
      pageToken = ok.body?.nextPageToken ?? undefined;
      pages++;
    } while (pageToken && pages < 10);
    if (!expired) {
      let fetched = 0;
      let last: string | null = null;
      for (const rec of records) {
        const want = rec.messages.filter((m) => !(m.labelIds ?? []).some((l) => SKIP_INBOUND.has(l)) && !seen.has(m.id));
        if (fetched && fetched + want.length > MAX_INBOUND_PER_READ) break;
        for (const m of want) await take(m.id);
        fetched += want.length;
        last = rec.id;
      }
      const done = last === (records[records.length - 1]?.id ?? null) && !pageToken;
      return { items, cursor: { historyId: done ? latest : (last ?? cursor.historyId), syncedAt: nowIso }, usage: { reads } };
    }
  }

  // Full sync by time: the history id expired (404) or the last read stopped part way through a full sync.
  const sinceMs = cursor.syncedAt ? Date.parse(cursor.syncedAt) : NaN;
  // History records are typically kept at least a week (sync guide), so a cursor without a time looks back a week.
  const after = Math.floor((Number.isFinite(sinceMs) ? sinceMs : ctx.now().getTime() - 7 * 86_400_000) / 1000);
  const ids: string[] = [];
  let pageToken: string | undefined;
  do {
    const r = await g(ctx, token, "/messages", { query: { q: `after:${after} -in:sent -in:drafts -in:chats`, maxResults: 500, pageToken } });
    reads++;
    const ok = okResponse(r);
    if (!ok) throw readError(gFailure(ctx, r));
    ids.push(...((ok.body?.messages ?? []) as Array<{ id: string }>).map((m) => m.id));
    pageToken = ok.body?.nextPageToken ?? undefined;
  } while (pageToken && ids.length < 1000);
  // unconfirmed: messages.list is taken to list the most recent messages first, as the Gmail UI does.
  const oldestFirst = ids.toReversed();
  const batch = oldestFirst.slice(0, MAX_INBOUND_PER_READ);
  for (const id of batch) await take(id);
  if (batch.length < oldestFirst.length || pageToken) {
    // Part way through: the next read continues the full sync from the last message processed.
    return { items, cursor: { historyId: null, syncedAt: Number.isFinite(lastMs) ? iso(lastMs) : (cursor.syncedAt ?? nowIso) }, usage: { reads } };
  }
  return { items, cursor: { historyId: me.historyId, syncedAt: nowIso }, usage: { reads } };
}

async function readThreads(ctx: ProviderContext, token: string, cursor: Record<string, unknown>, params: Record<string, unknown>): Promise<ReadResult> {
  const want = String(params.label ?? "").trim();
  if (!want) throw readError({ class: "setup_required", message: "no Gmail label is configured for this source" });
  let reads = 0;
  const lr = await g(ctx, token, "/labels");
  reads++;
  const lok = okResponse(lr);
  if (!lok) throw readError(gFailure(ctx, lr));
  const label = ((lok.body?.labels ?? []) as Array<{ id: string; name: string }>).find((l) => l.id === want || l.name.toLowerCase() === want.toLowerCase());
  if (!label) throw readError({ class: "setup_required", message: `the mailbox has no label "${want.slice(0, 80)}"` });

  const after = Number(cursor.after);
  const hasCursor = Number.isFinite(after) && after > 0;
  const ids: string[] = [];
  let pageToken: string | undefined;
  do {
    const r = await g(ctx, token, `/threads?${repeated("labelIds", [label.id])}`, { query: { q: hasCursor ? `after:${after}` : undefined, maxResults: hasCursor ? 100 : MAX_THREADS_PER_READ, pageToken } });
    reads++;
    const ok = okResponse(r);
    if (!ok) throw readError(gFailure(ctx, r));
    ids.push(...((ok.body?.threads ?? []) as Array<{ id: string }>).map((t) => t.id));
    pageToken = hasCursor ? (ok.body?.nextPageToken ?? undefined) : undefined;
  } while (pageToken && ids.length < 500);
  // The first read takes the newest threads; later reads continue oldest first from the cursor, so none is skipped.
  // unconfirmed: threads.list is taken to list the most recent threads first, as the Gmail UI does.
  const batch = hasCursor ? ids.toReversed().slice(0, MAX_THREADS_PER_READ) : ids.slice(0, MAX_THREADS_PER_READ);
  const items: DiscoveryItem[] = [];
  let maxSec = hasCursor ? after : 0;
  for (const id of batch) {
    const r = await g(ctx, token, `/threads/${enc(id)}`, { query: { format: "full" } });
    reads++;
    if (is404(r)) continue;
    const ok = okResponse(r);
    if (!ok) throw readError(gFailure(ctx, r));
    const msgs = (ok.body?.messages ?? []) as GMessage[];
    if (!msgs.length) continue;
    const first = msgs[0]!;
    const lastAt = Math.max(...msgs.map(millis));
    maxSec = Math.max(maxSec, Math.floor(lastAt / 1000));
    items.push({
      externalId: id,
      observedAt: iso(lastAt),
      // The Gmail web address of a thread is not documented for the API; the item names the thread instead.
      url: `gmail:thread/${id}`,
      text: msgs.map((m) => stripQuoted(plainBody(m.payload))).filter(Boolean).join("\n\n"),
      kind: "message",
      author: addressOf(header(first.payload, "From")),
      meta: { threadId: id, subject: header(first.payload, "Subject") ?? "", from: addressOf(header(first.payload, "From")), label: label.name, labelId: label.id, messageCount: msgs.length, messageIds: msgs.map((m) => m.id) },
    });
  }
  return { items, cursor: maxSec > 0 ? { after: maxSec } : { ...cursor }, usage: { reads } };
}

const METRIC_NAMES = ["sent", "delivered", "opens", "unique_clicks", "replies", "bounces", "complaints", "unsubscribes"] as const;

// ------------------------------------------------------------------------------------------------

export const gmailAdapter: ProviderAdapter = {
  id: "gmail",
  hostKeys: [HOST],
  operations: GMAIL_OPERATIONS,

  async execute(ctx, input): Promise<ExecuteResult> {
    if (input.operation !== "gmail.messages.send") return fail("policy_denial", `unknown write operation ${input.operation}`);
    return send(ctx, input);
  },

  async reconcile(ctx, input): Promise<ReconcileResult> {
    if (input.operation !== "gmail.messages.send") return { state: "unknown", evidence: { reason: `unknown operation ${input.operation}` } };
    return reconcileSend(ctx, input);
  },

  async read(ctx, input): Promise<ReadResult> {
    if (input.operation !== "gmail.inbox.read" && input.operation !== "gmail.threads.read") throw readError({ class: "policy_denial", message: `unknown read operation ${input.operation}` });
    const token = input.accountId ? await ctx.credential(input.accountId) : null;
    if (!token) throw readError(missingCredential(input.accountId));
    return input.operation === "gmail.inbox.read" ? readInbox(ctx, token, input.cursor as InboundCursor) : readThreads(ctx, token, input.cursor, input.params);
  },

  async metrics(ctx, input): Promise<{ items: MetricItem[] }> {
    // Gmail reports no delivery, open, click or complaint data for a sent message: those stay null. Replies,
    // bounces and unsubscribe requests (by subject) are counted from the message's thread.
    const observedAt = ctx.now().toISOString();
    const unknown = (id: string): MetricItem[] => METRIC_NAMES.map((metric) => ({ externalId: id, metric, value: null, observedAt }));
    const token = await ctx.credential(input.accountId);
    if (!token || input.operation !== "gmail.messages.send") return { items: input.externalIds.flatMap(unknown) };
    const me = await myAddress(ctx, token);
    if ("error" in me) return { items: input.externalIds.flatMap(unknown) };
    const items: MetricItem[] = [];
    for (const id of input.externalIds) {
      const m = okResponse(await getMessage(ctx, token, id, "minimal"))?.body as GMessage | undefined;
      const t = m ? okResponse(await g(ctx, token, metadataPath(`/threads/${enc(m.threadId)}`))) : null;
      if (!m || !t) {
        items.push(...unknown(id));
        continue;
      }
      const thread = (t.body?.messages ?? []) as GMessage[];
      const ours = thread.find((x) => x.id === id) ?? m;
      const later = thread.filter((x) => x.id !== id && millis(x) >= millis(ours) && !(x.labelIds ?? []).includes("SENT") && addressOf(header(x.payload, "From")) !== me.email);
      const bounce = bounceFor(thread, ours);
      const v: Record<(typeof METRIC_NAMES)[number], number | null> = {
        sent: (m.labelIds ?? []).includes("SENT") ? 1 : 0,
        delivered: null,
        opens: null,
        unique_clicks: null,
        replies: later.filter((x) => !isBounce(x)).length,
        bounces: bounce ? 1 : 0,
        complaints: null,
        unsubscribes: later.filter((x) => !isBounce(x) && UNSUB_SUBJECT.test(header(x.payload, "Subject") ?? "")).length,
      };
      for (const metric of METRIC_NAMES) items.push({ externalId: id, metric, value: v[metric], observedAt });
    }
    return { items };
  },

  async probe(ctx, input) {
    // Read-only: the profile, and the labels for the discovery read. Nothing is sent or changed.
    const token = await ctx.credential(input.accountId);
    if (!token) return { ok: false, detail: "no credential for this account" };
    const me = await myAddress(ctx, token);
    if ("error" in me) {
      const f = gFailure(ctx, me.error);
      return { ok: false, detail: `${f.class}: ${f.message}` };
    }
    if (input.operation === "gmail.threads.read") {
      const r = await g(ctx, token, "/labels");
      if (!okResponse(r)) {
        const f = gFailure(ctx, r);
        return { ok: false, detail: `labels: ${f.class}: ${f.message}` };
      }
    }
    return { ok: true, detail: "mailbox profile read succeeded" };
  },
};
