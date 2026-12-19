/**
 * Gmail API v1 emulator, built from Google's Gmail API reference and guides (read 2026-12-19; see
 * src/providers/gmail/adapter.ts SOURCES). It implements only what those documents state:
 * - Bearer access token per mailbox; an unknown token answers 401 with the documented authError body.
 * - users.getProfile, users.labels.list, users.messages.send / list / get, users.threads.list / get, users.history.list.
 * - messages.send takes a base64url RFC 2822 message in `raw` and an optional threadId. The message joins the
 *   requested thread only when the documented criteria hold (threadId given, References or In-Reply-To naming a
 *   message in that thread, matching Subject); otherwise it starts a thread.
 * - List results carry only id and threadId; empty lists omit the array; list order is newest first.
 * - `q` supports the search operators the adapter uses (rfc822msgid:, after:/before: in seconds or dates, newer_than:,
 *   from:, to:, subject:, in:, label:, is:unread, negation) with the API's default of excluding SPAM and TRASH.
 * - history.list: records after startHistoryId; an id older than the kept history answers 404.
 * - Quota: units per method (quota page) per user per minute; over 6,000 answers 403 userRateLimitExceeded.
 * - Sending limit: over `dailySendLimit` sends a day answers 429 with a retry time.
 * Recipients in `bouncing` produce Gmail's bounce ("Mail Delivery Subsystem <mailer-daemon@googlemail.com>",
 * "Delivery Status Notification (Failure)") in the same thread, with an RFC 3464 delivery-status part.
 */
import { bearer, json, type EmulatedRequest, type EmulatedResponse } from "./router";

export interface GmailHeader { name: string; value: string }
export interface GmailStoredPart { mimeType: string; headers: GmailHeader[]; text?: string; parts?: GmailStoredPart[]; filename?: string }
export interface GmailStoredMessage { id: string; threadId: string; labelIds: string[]; internalDate: number; historyId: number; payload: GmailStoredPart; rawMessage?: string }
export interface GmailMailbox {
  email: string;
  messages: Map<string, GmailStoredMessage>;
  history: Array<{ id: number; messageId: string; threadId: string; labelIds: string[] }>;
  historyId: number;
  minHistoryId: number;
  labels: Map<string, { id: string; name: string; type: "system" | "user" }>;
  sentByDay: Map<string, number>;
}

export interface GmailEmulator {
  host: string;
  handle: (req: EmulatedRequest) => EmulatedResponse;
  tokens: Map<string, string>;
  mailboxes: Map<string, GmailMailbox>;
  bouncing: Set<string>;
  preserveMessageId: boolean;
  dailySendLimit: number;
  quota: { perUserPerMinute: number };
  addMailbox(email: string): GmailMailbox;
  addLabel(email: string, name: string): string;
  deliver(email: string, m: { from: string; fromName?: string; to?: string; subject: string; text?: string; html?: string; messageId?: string; inReplyTo?: string | null; references?: string | null; threadId?: string | null; labels?: string[]; at?: Date; contentType?: string; parts?: GmailStoredPart[] }): GmailStoredMessage;
  expireHistory(email: string): void;
}

const SYSTEM_LABELS = ["INBOX", "SENT", "DRAFT", "SPAM", "TRASH", "UNREAD", "STARRED", "IMPORTANT", "CHAT", "CATEGORY_PERSONAL", "CATEGORY_SOCIAL", "CATEGORY_PROMOTIONS", "CATEGORY_UPDATES", "CATEGORY_FORUMS"];
const COST: Record<string, number> = { profile: 1, labels: 1, "messages.list": 5, "messages.send": 100, "messages.get": 20, "messages.get.full": 60, "threads.list": 10, "threads.get": 40, "threads.get.full": 120, history: 2 };
const STATUS: Record<number, string> = { 400: "INVALID_ARGUMENT", 401: "UNAUTHENTICATED", 403: "PERMISSION_DENIED", 404: "NOT_FOUND", 429: "RESOURCE_EXHAUSTED" };

const gerr = (code: number, message: string, reason: string, domain = "global", extra: Record<string, unknown> = {}) => json(code, { error: { code, message, errors: [{ message, domain, reason, ...extra }], status: STATUS[code] ?? "UNKNOWN" } });

const b64url = (s: string) => Buffer.from(s, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (s: string) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");

const hdr = (p: GmailStoredPart, name: string) => p.headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? null;
const normSubject = (s: string | null) => (s ?? "").replace(/^\s*((re|fwd?)\s*:\s*)+/i, "").trim().toLowerCase();
const ids = (v: string | null) => (v ? v.match(/<[^<>\s]+>/g) ?? [] : []);
const addrs = (v: string | null) => (v ? (v.match(/[^\s<>()"',;:]+@[^\s<>()"',;:]+/g) ?? []).map((a) => a.toLowerCase()) : []);

function decodeWords(v: string): string {
  return v.replace(/\r\n\s+/g, " ").replace(/=\?UTF-8\?B\?([^?]*)\?=\s*/gi, (_m, b: string) => Buffer.from(b, "base64").toString("utf8"));
}

/** Parse the single-part messages the adapter sends (headers, then a base64 or 7bit body). */
function parseRaw(raw: string): GmailStoredPart | null {
  const i = raw.indexOf("\r\n\r\n");
  const j = raw.indexOf("\n\n");
  const cut = i >= 0 ? i : j;
  if (cut < 0) return null;
  const head = raw.slice(0, cut).replace(/\r\n/g, "\n").replace(/\n[ \t]+/g, " ");
  const body = raw.slice(cut + (i >= 0 ? 4 : 2));
  const headers: GmailHeader[] = [];
  for (const line of head.split("\n")) {
    const k = line.indexOf(":");
    if (k <= 0) return null;
    headers.push({ name: line.slice(0, k).trim(), value: line.slice(k + 1).trim() });
  }
  const p: GmailStoredPart = { mimeType: (hdr({ mimeType: "", headers }, "Content-Type") ?? "text/plain").split(";")[0]!.trim().toLowerCase(), headers };
  const cte = (hdr(p, "Content-Transfer-Encoding") ?? "7bit").toLowerCase();
  p.text = cte === "base64" ? Buffer.from(body.replace(/\s+/g, ""), "base64").toString("utf8") : body;
  return p;
}

export function createGmailEmulator(opts: { now: () => Date; host?: string }): GmailEmulator {
  const host = opts.host ?? "gmail.emulator.local";
  let seq = 0x18f0000000;
  const nextId = () => (++seq).toString(16);
  const usage = new Map<string, { minute: number; units: number }>();

  const emu: GmailEmulator = {
    host,
    handle: (req) => handle(req),
    tokens: new Map(),
    mailboxes: new Map(),
    bouncing: new Set(),
    preserveMessageId: true,
    dailySendLimit: 500,
    quota: { perUserPerMinute: 6000 },
    addMailbox(email) {
      const mb: GmailMailbox = { email: email.toLowerCase(), messages: new Map(), history: [], historyId: 1000, minHistoryId: 1, labels: new Map(), sentByDay: new Map() };
      for (const l of SYSTEM_LABELS) mb.labels.set(l, { id: l, name: l, type: "system" });
      emu.mailboxes.set(mb.email, mb);
      return mb;
    },
    addLabel(email, name) {
      const mb = emu.mailboxes.get(email.toLowerCase())!;
      const id = `Label_${mb.labels.size + 1}`;
      mb.labels.set(id, { id, name, type: "user" });
      return id;
    },
    deliver(email, m) {
      const mb = emu.mailboxes.get(email.toLowerCase())!;
      const headers: GmailHeader[] = [
        { name: "From", value: m.fromName ? `"${m.fromName}" <${m.from}>` : m.from },
        { name: "To", value: m.to ?? mb.email },
        { name: "Subject", value: m.subject },
        { name: "Date", value: (m.at ?? opts.now()).toUTCString() },
        { name: "Message-ID", value: m.messageId ?? `<${nextId()}@mail.example.test>` },
      ];
      if (m.inReplyTo) headers.push({ name: "In-Reply-To", value: m.inReplyTo });
      if (m.references ?? m.inReplyTo) headers.push({ name: "References", value: (m.references ?? m.inReplyTo)! });
      let payload: GmailStoredPart;
      if (m.parts) payload = { mimeType: (m.contentType ?? "multipart/mixed").split(";")[0]!, headers: [...headers, { name: "Content-Type", value: m.contentType ?? "multipart/mixed" }], parts: m.parts };
      else if (m.html !== undefined && m.text !== undefined) payload = { mimeType: "multipart/alternative", headers: [...headers, { name: "Content-Type", value: 'multipart/alternative; boundary="b1"' }], parts: [{ mimeType: "text/plain", headers: [{ name: "Content-Type", value: 'text/plain; charset="UTF-8"' }], text: m.text }, { mimeType: "text/html", headers: [{ name: "Content-Type", value: 'text/html; charset="UTF-8"' }], text: m.html }] };
      else if (m.html !== undefined) payload = { mimeType: "text/html", headers: [...headers, { name: "Content-Type", value: 'text/html; charset="UTF-8"' }], text: m.html };
      else payload = { mimeType: "text/plain", headers: [...headers, { name: "Content-Type", value: 'text/plain; charset="UTF-8"' }], text: m.text ?? "" };
      const threadId = m.threadId ?? threadFor(mb, payload) ?? null;
      return store(mb, payload, m.labels ?? ["INBOX", "UNREAD"], threadId, (m.at ?? opts.now()).getTime());
    },
    expireHistory(email) {
      const mb = emu.mailboxes.get(email.toLowerCase())!;
      mb.minHistoryId = mb.historyId + 1;
    },
  };

  /** Received mail joins the thread of a message it references with the same subject. */
  function threadFor(mb: GmailMailbox, p: GmailStoredPart): string | undefined {
    const refs = [...ids(hdr(p, "In-Reply-To")), ...ids(hdr(p, "References"))];
    for (const m of mb.messages.values()) {
      const mid = hdr(m.payload, "Message-ID");
      if (mid && refs.includes(mid) && normSubject(hdr(m.payload, "Subject")) === normSubject(hdr(p, "Subject"))) return m.threadId;
    }
    return undefined;
  }

  function store(mb: GmailMailbox, payload: GmailStoredPart, labelIds: string[], threadId: string | null, at: number): GmailStoredMessage {
    const id = nextId();
    mb.historyId += 1 + (seq % 3); // ids increase with gaps
    const m: GmailStoredMessage = { id, threadId: threadId ?? id, labelIds: [...labelIds], internalDate: at, historyId: mb.historyId, payload };
    mb.messages.set(id, m);
    mb.history.push({ id: mb.historyId, messageId: id, threadId: m.threadId, labelIds: m.labelIds });
    return m;
  }

  const partOut = (p: GmailStoredPart, partId: string): Record<string, unknown> => {
    const out: Record<string, unknown> = { partId, mimeType: p.mimeType, filename: p.filename ?? "", headers: p.headers };
    if (p.parts) {
      out.body = { size: 0 };
      out.parts = p.parts.map((c, i) => partOut(c, partId ? `${partId}.${i}` : String(i)));
    } else {
      const text = p.text ?? "";
      out.body = { size: Buffer.byteLength(text), data: b64url(text) };
    }
    return out;
  };

  function messageOut(m: GmailStoredMessage, format: string, only: string[]): Record<string, unknown> {
    const base: Record<string, unknown> = { id: m.id, threadId: m.threadId, labelIds: m.labelIds, snippet: (m.payload.text ?? m.payload.parts?.[0]?.text ?? "").slice(0, 100), historyId: String(m.historyId), internalDate: String(m.internalDate), sizeEstimate: 1000 };
    if (format === "minimal") return base;
    if (format === "metadata") {
      const keep = only.map((h) => h.toLowerCase());
      return { ...base, payload: { mimeType: m.payload.mimeType, headers: keep.length ? m.payload.headers.filter((h) => keep.includes(h.name.toLowerCase())) : m.payload.headers } };
    }
    if (format === "raw") return { ...base, raw: b64url(m.rawMessage ?? "") };
    return { ...base, payload: partOut(m.payload, "") };
  }

  // --------------------------------------------------------------------------------------------
  // Search

  const tokenize = (q: string) => q.match(/-?[a-z_]+:"[^"]*"|-?"[^"]*"|\S+/gi) ?? [];
  const PST = -8 * 3600 * 1000;
  function timeArg(v: string): number {
    if (/^\d+$/.test(v)) return Number(v) * 1000; // seconds since the epoch
    const d = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(v); // dates are midnight PST (filtering guide)
    return d ? Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3])) - PST : NaN;
  }
  const textOf = (p: GmailStoredPart): string => (p.text ?? "") + (p.parts ?? []).map(textOf).join(" ");

  function matches(mb: GmailMailbox, m: GmailStoredMessage, terms: string[]): boolean {
    for (const raw of terms) {
      const neg = raw.startsWith("-");
      const t = neg ? raw.slice(1) : raw;
      const k = t.indexOf(":");
      const op = k > 0 ? t.slice(0, k).toLowerCase() : "";
      const val = (k > 0 ? t.slice(k + 1) : t).replace(/^"|"$/g, "");
      let ok: boolean;
      switch (op) {
        case "rfc822msgid":
          ok = (hdr(m.payload, "Message-ID") ?? "").replace(/^<|>$/g, "").toLowerCase() === val.replace(/^<|>$/g, "").toLowerCase();
          break;
        case "after":
          ok = m.internalDate > timeArg(val);
          break;
        case "before":
          ok = m.internalDate < timeArg(val);
          break;
        case "newer_than":
        case "older_than": {
          const n = /^(\d+)([dmy])$/.exec(val);
          const ms = n ? Number(n[1]) * { d: 86_400_000, m: 30 * 86_400_000, y: 365 * 86_400_000 }[n[2] as "d" | "m" | "y"] : NaN;
          ok = op === "newer_than" ? m.internalDate > opts.now().getTime() - ms : m.internalDate < opts.now().getTime() - ms;
          break;
        }
        case "from":
          ok = addrs(hdr(m.payload, "From")).includes(val.toLowerCase());
          break;
        case "to":
          ok = [...addrs(hdr(m.payload, "To")), ...addrs(hdr(m.payload, "Cc"))].includes(val.toLowerCase());
          break;
        case "subject":
          ok = decodeWords(hdr(m.payload, "Subject") ?? "").toLowerCase().includes(val.toLowerCase());
          break;
        case "in":
          ok = val.toLowerCase() === "anywhere" ? true : val.toLowerCase() === "chats" ? m.labelIds.includes("CHAT") : m.labelIds.includes(val.toUpperCase() === "DRAFTS" ? "DRAFT" : val.toUpperCase());
          break;
        case "label": {
          const l = [...mb.labels.values()].find((x) => x.name.toLowerCase().replace(/[\s/]+/g, "-") === val.toLowerCase());
          ok = !!l && m.labelIds.includes(l.id);
          break;
        }
        case "is":
          ok = val.toLowerCase() === "unread" ? m.labelIds.includes("UNREAD") : val.toLowerCase() === "starred" ? m.labelIds.includes("STARRED") : false;
          break;
        default:
          ok = `${decodeWords(hdr(m.payload, "Subject") ?? "")} ${textOf(m.payload)}`.toLowerCase().includes(t.replace(/^"|"$/g, "").toLowerCase());
      }
      if (ok === neg) return false;
    }
    return true;
  }

  function search(mb: GmailMailbox, sp: URLSearchParams): GmailStoredMessage[] {
    const terms = tokenize(sp.get("q") ?? "");
    const wide = sp.get("includeSpamTrash") === "true" || terms.some((t) => /^in:(anywhere|spam|trash)$/i.test(t));
    const labelIds = sp.getAll("labelIds").flatMap((v) => v.split(","));
    return [...mb.messages.values()]
      .filter((m) => wide || !m.labelIds.some((l) => l === "SPAM" || l === "TRASH"))
      .filter((m) => labelIds.every((l) => m.labelIds.includes(l)))
      .filter((m) => matches(mb, m, terms))
      .sort((a, b) => b.internalDate - a.internalDate || Number.parseInt(b.id, 16) - Number.parseInt(a.id, 16));
  }

  const page = <T>(rows: T[], sp: URLSearchParams, max = 500) => {
    const size = Math.min(Math.max(Number(sp.get("maxResults") ?? 100) || 100, 1), max);
    const start = Number(sp.get("pageToken") ?? 0) || 0;
    const slice = rows.slice(start, start + size);
    return { slice, next: start + size < rows.length ? String(start + size) : undefined };
  };

  // --------------------------------------------------------------------------------------------

  function send(mb: GmailMailbox, b: any): EmulatedResponse {
    if (!b || typeof b.raw !== "string" || !b.raw) return gerr(400, "'raw' RFC822 payload message string or uploading message via /upload/* URL required", "invalidArgument");
    const raw = fromB64url(b.raw).toString("utf8");
    const p = parseRaw(raw);
    if (!p) return gerr(400, "Invalid RFC 2822 message", "invalidArgument");
    const to = [...addrs(hdr(p, "To")), ...addrs(hdr(p, "Cc")), ...addrs(hdr(p, "Bcc"))];
    if (!to.length) return gerr(400, "Recipient address required", "invalidArgument");
    if (to.length > 500) return gerr(400, "Too many recipients", "invalidArgument");
    const now = opts.now();
    const day = now.toISOString().slice(0, 10);
    const sent = mb.sentByDay.get(day) ?? 0;
    if (sent >= emu.dailySendLimit) {
      const retry = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString();
      return gerr(429, `User-rate limit exceeded.  Retry after ${retry} (Mail sending)`, "rateLimitExceeded", "usageLimits");
    }
    mb.sentByDay.set(day, sent + 1);
    if (!emu.preserveMessageId || !hdr(p, "Message-ID")) {
      p.headers = p.headers.filter((h) => h.name.toLowerCase() !== "message-id");
      p.headers.push({ name: "Message-ID", value: `<CA+${nextId()}@mail.gmail.com>` });
    }
    // Manage threads: the requested threadId, RFC 2822 References/In-Reply-To naming a message there, same Subject.
    let threadId: string | null = null;
    if (typeof b.threadId === "string" && b.threadId) {
      const refs = [...ids(hdr(p, "In-Reply-To")), ...ids(hdr(p, "References"))];
      const inThread = [...mb.messages.values()].filter((m) => m.threadId === b.threadId);
      if (inThread.some((m) => refs.includes(hdr(m.payload, "Message-ID") ?? "") && normSubject(hdr(m.payload, "Subject")) === normSubject(decodeWords(hdr(p, "Subject") ?? "")))) threadId = b.threadId;
    }
    const m = store(mb, p, ["SENT"], threadId, now.getTime());
    m.rawMessage = raw;
    for (const rcpt of to.filter((a) => emu.bouncing.has(a))) {
      const mid = hdr(p, "Message-ID")!;
      const dsn: GmailStoredPart = {
        mimeType: "multipart/report",
        headers: [
          { name: "From", value: "Mail Delivery Subsystem <mailer-daemon@googlemail.com>" },
          { name: "To", value: mb.email },
          { name: "Subject", value: "Delivery Status Notification (Failure)" },
          { name: "Message-ID", value: `<${nextId()}@mx.google.com>` },
          { name: "In-Reply-To", value: mid },
          { name: "References", value: mid },
          { name: "Content-Type", value: 'multipart/report; boundary="dsn"; report-type=delivery-status' },
        ],
        parts: [
          { mimeType: "text/plain", headers: [{ name: "Content-Type", value: 'text/plain; charset="UTF-8"' }], text: `Address not found\n\nYour message wasn't delivered to ${rcpt} because the address couldn't be found.` },
          { mimeType: "message/delivery-status", headers: [{ name: "Content-Type", value: "message/delivery-status" }], text: `Reporting-MTA: dns; googlemail.com\n\nFinal-Recipient: rfc822; ${rcpt}\nAction: failed\nStatus: 5.1.1\n` },
        ],
      };
      store(mb, dsn, ["INBOX", "UNREAD"], m.threadId, now.getTime() + 1000);
    }
    return json(200, { id: m.id, threadId: m.threadId, labelIds: m.labelIds });
  }

  function handle(req: EmulatedRequest): EmulatedResponse {
    const token = bearer(req);
    const email = token ? emu.tokens.get(token) : undefined;
    const mb = email ? emu.mailboxes.get(email) : undefined;
    if (!mb) return gerr(401, "Invalid Credentials", "authError", "global", { locationType: "header", location: "Authorization" });
    const m = /^\/gmail\/v1\/users\/([^/]+)(\/.*)$/.exec(req.url.pathname);
    if (!m || (m[1] !== "me" && decodeURIComponent(m[1]!).toLowerCase() !== mb.email)) return gerr(404, "Requested entity was not found.", "notFound");
    const path = m[2]!;
    const sp = req.url.searchParams;

    // Quota units per user per minute (quota page).
    const format = (sp.get("format") ?? "full").toLowerCase();
    const key =
      path === "/profile" ? "profile" : path === "/labels" ? "labels" : path === "/history" ? "history" : path === "/messages" ? "messages.list" : path === "/messages/send" ? "messages.send" : path === "/threads" ? "threads.list" : path.startsWith("/messages/") ? (format === "full" || format === "raw" ? "messages.get.full" : "messages.get") : path.startsWith("/threads/") ? (format === "full" ? "threads.get.full" : "threads.get") : "";
    const minute = Math.floor(opts.now().getTime() / 60_000);
    const u = usage.get(token!);
    const units = (u && u.minute === minute ? u.units : 0) + (COST[key] ?? 1);
    if (units > emu.quota.perUserPerMinute) return gerr(403, "User Rate Limit Exceeded", "userRateLimitExceeded", "usageLimits");
    usage.set(token!, { minute, units });

    if (req.method === "GET" && path === "/profile") {
      const threads = new Set([...mb.messages.values()].map((x) => x.threadId));
      return json(200, { emailAddress: mb.email, messagesTotal: mb.messages.size, threadsTotal: threads.size, historyId: String(mb.historyId) });
    }
    if (req.method === "GET" && path === "/labels") return json(200, { labels: [...mb.labels.values()].map((l) => ({ id: l.id, name: l.name, messageListVisibility: "show", labelListVisibility: "labelShow", type: l.type })) });
    if (req.method === "POST" && path === "/messages/send") return send(mb, req.body);
    if (req.method === "GET" && path === "/messages") {
      const { slice, next } = page(search(mb, sp), sp);
      return json(200, { ...(slice.length ? { messages: slice.map((x) => ({ id: x.id, threadId: x.threadId })) } : {}), ...(next ? { nextPageToken: next } : {}), resultSizeEstimate: slice.length });
    }
    const one = /^\/messages\/([^/]+)$/.exec(path);
    if (req.method === "GET" && one) {
      const msg = mb.messages.get(decodeURIComponent(one[1]!));
      if (!msg) return gerr(404, "Requested entity was not found.", "notFound");
      return json(200, messageOut(msg, format, sp.getAll("metadataHeaders")));
    }
    if (req.method === "GET" && path === "/threads") {
      const byThread = new Map<string, GmailStoredMessage[]>();
      for (const x of search(mb, sp)) byThread.set(x.threadId, [...(byThread.get(x.threadId) ?? []), x]);
      const latest = (tid: string) => Math.max(...[...mb.messages.values()].filter((x) => x.threadId === tid).map((x) => x.internalDate));
      const rows = [...byThread.keys()].sort((a, b) => latest(b) - latest(a));
      const { slice, next } = page(rows, sp);
      return json(200, { ...(slice.length ? { threads: slice.map((tid) => ({ id: tid, snippet: "", historyId: String(mb.historyId) })) } : {}), ...(next ? { nextPageToken: next } : {}), resultSizeEstimate: slice.length });
    }
    const th = /^\/threads\/([^/]+)$/.exec(path);
    if (req.method === "GET" && th) {
      const tid = decodeURIComponent(th[1]!);
      const msgs = [...mb.messages.values()].filter((x) => x.threadId === tid).sort((a, b) => a.internalDate - b.internalDate);
      if (!msgs.length) return gerr(404, "Requested entity was not found.", "notFound");
      return json(200, { id: tid, historyId: String(mb.historyId), messages: msgs.map((x) => messageOut(x, format === "minimal" || format === "metadata" ? format : "full", sp.getAll("metadataHeaders"))) });
    }
    if (req.method === "GET" && path === "/history") {
      const start = Number(sp.get("startHistoryId"));
      if (!sp.get("startHistoryId") || !Number.isFinite(start)) return gerr(400, "Missing startHistoryId", "invalidArgument");
      if (start < mb.minHistoryId) return gerr(404, "Requested entity was not found.", "notFound");
      const types = sp.getAll("historyTypes").flatMap((v) => v.split(","));
      const labelId = sp.get("labelId");
      const recs = mb.history.filter((h) => h.id > start && (!labelId || h.labelIds.includes(labelId)) && (!types.length || types.includes("messageAdded")));
      const { slice, next } = page(recs, sp);
      return json(200, {
        ...(slice.length ? { history: slice.map((h) => ({ id: String(h.id), messages: [{ id: h.messageId, threadId: h.threadId }], messagesAdded: [{ message: { id: h.messageId, threadId: h.threadId, labelIds: h.labelIds } }] })) } : {}),
        ...(next ? { nextPageToken: next } : {}),
        historyId: String(mb.historyId),
      });
    }
    return gerr(404, "Requested entity was not found.", "notFound");
  }

  return emu;
}
