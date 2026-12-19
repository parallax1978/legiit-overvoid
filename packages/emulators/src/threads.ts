/**
 * Threads API emulator, built from the documented requests and responses on developers.facebook.com/documentation/
 * threads (read 2026-12-19; see src/providers/threads/adapter.ts SOURCES). It implements only what the
 * documentation states:
 * - POST /{threads-user-id}/threads (media_type TEXT|IMAGE|VIDEO, text, image_url, video_url, link_attachment,
 *   reply_to_id, is_made_with_ai) -> {id} (a container); more than 5 links -> THREADS_API__LINK_LIMIT_EXCEEDED.
 * - GET /{container-id}?fields=status,error_message -> EXPIRED | ERROR | FINISHED | IN_PROGRESS | PUBLISHED.
 * - POST /{threads-user-id}/threads_publish (creation_id) -> {id}; publishing a PUBLISHED container again returns
 *   the existing post's id (Troubleshooting); the 250 posts / 1,000 replies per 24 hours quotas.
 * - GET /{threads-user-id}/threads_publishing_limit -> {data:[{quota_usage, config, reply_quota_usage, reply_config}]}.
 * - GET /{threads-user-id}/threads and /replies (limit default 25, max 100, cursor paging).
 * - GET /{threads-media-id} (text, permalink, timestamp, username, is_reply, hide_status, root_post, replied_to).
 * - GET /{threads-media-id}/conversation and /replies (reverse, default true).
 * - GET /{threads-media-id}/insights?metric=views,likes,replies,reposts,quotes,shares.
 * - GET /keyword_search (q, search_type, author_username, since, limit): public media only; without the
 *   threads_keyword_search approval, only the authenticated user's own posts.
 * unconfirmed (emulator choices where the documentation is silent): errors use the Graph envelope; an over-long
 * text and a reply the account may not make answer error 100 / 10; a used-up publishing quota answers error 4;
 * private profiles' posts are not returned by keyword search.
 */
import { bearer, json, type EmulatedRequest, type EmulatedResponse } from "./router";
import { graphErrorResponse, invalidToken, isResponse, notLoadable, pageOf, stripVersion, topFields } from "./facebook";

export interface ThUserRecord {
  id: string;
  username: string;
  /** A private profile: its posts are not public. */
  isPrivate: boolean;
}

export interface ThContainerRecord {
  id: string;
  userId: string;
  mediaType: "TEXT" | "IMAGE" | "VIDEO";
  text: string;
  url: string | null;
  linkAttachment: string | null;
  replyToId: string | null;
  isMadeWithAi: boolean;
  status: "IN_PROGRESS" | "FINISHED" | "ERROR" | "EXPIRED" | "PUBLISHED";
  checksLeft: number;
  mediaId: string | null;
}

export interface ThMediaRecord {
  id: string;
  userId: string;
  text: string;
  mediaType: "TEXT_POST" | "IMAGE" | "VIDEO";
  timestamp: string;
  shortcode: string;
  rootId: string | null;
  repliedToId: string | null;
  hideStatus: "NOT_HUSHED" | "UNHUSHED" | "HIDDEN" | "COVERED" | "BLOCKED" | "RESTRICTED";
  isMadeWithAi: boolean;
  deleted: boolean;
  insights: Record<string, number>;
}

export interface ThreadsEmulator {
  host: string;
  handle: (req: EmulatedRequest) => EmulatedResponse;
  users: Map<string, ThUserRecord>;
  containers: Map<string, ThContainerRecord>;
  media: Map<string, ThMediaRecord>;
  /** token -> user id */
  tokens: Map<string, string>;
  /** Tokens without threads_keyword_search (error 10 on /keyword_search). */
  tokensWithoutKeywordSearch: Set<string>;
  /** Tokens without threads_manage_replies (error 10 on reply containers). */
  tokensWithoutReplies: Set<string>;
  containerChecksBeforeFinished: number;
  containerError: string | null;
  postQuota: number;
  replyQuota: number;
  addUser(u: Partial<ThUserRecord> & { id: string; username: string }): void;
  seedMedia(m: Partial<ThMediaRecord> & { userId: string; text: string }): ThMediaRecord;
}

const METRICS = new Set(["views", "likes", "replies", "reposts", "quotes", "shares"]);

function textLength(text: string): number {
  const seg = new Intl.Segmenter("en", { granularity: "grapheme" });
  const enc = new TextEncoder();
  let n = 0;
  for (const { segment } of seg.segment(text)) n += /\p{Extended_Pictographic}/u.test(segment) ? enc.encode(segment).length : 1;
  return n;
}
function linkCount(text: string, attachment: string | null): number {
  const norm = (u: string) => u.toLowerCase().replace(/^https?:\/\//, "").replace(/[).,!?]+$/, "").replace(/\/$/, "");
  const found = new Set((text.match(/\b(?:https?:\/\/|www\.)[^\s<>"]+/gi) ?? []).map(norm));
  if (attachment) found.add(norm(attachment));
  return found.size;
}

export function createThreadsEmulator(opts: { now: () => Date; host?: string }): ThreadsEmulator {
  const host = opts.host ?? "threads.emulator.local";
  const users = new Map<string, ThUserRecord>();
  const containers = new Map<string, ThContainerRecord>();
  const media = new Map<string, ThMediaRecord>();
  const tokens = new Map<string, string>();
  const tokensWithoutKeywordSearch = new Set<string>();
  const tokensWithoutReplies = new Set<string>();
  const published: Array<{ userId: string; at: number; reply: boolean }> = [];
  let seq = 18_000_000_000_000_000n;
  const next = () => String((seq += 1n));
  const iso = () => opts.now().toISOString().replace(/\.\d{3}Z$/, "+0000");

  const emu: ThreadsEmulator = {
    host, users, containers, media, tokens, tokensWithoutKeywordSearch, tokensWithoutReplies,
    containerChecksBeforeFinished: 0, containerError: null, postQuota: 250, replyQuota: 1_000,
    addUser: (u) => void users.set(u.id, { isPrivate: false, ...u }),
    seedMedia(m) {
      const id = m.id ?? next();
      const parent = m.repliedToId ? media.get(m.repliedToId) : undefined;
      const rec: ThMediaRecord = {
        id, userId: m.userId, text: m.text, mediaType: m.mediaType ?? "TEXT_POST", timestamp: m.timestamp ?? iso(), shortcode: m.shortcode ?? `T${id.slice(-8)}`,
        rootId: m.rootId ?? (parent ? (parent.rootId ?? parent.id) : null), repliedToId: m.repliedToId ?? null, hideStatus: m.hideStatus ?? "NOT_HUSHED", isMadeWithAi: m.isMadeWithAi ?? false, deleted: m.deleted ?? false, insights: m.insights ?? {},
      };
      media.set(id, rec);
      return rec;
    },
    handle: (req) => handle(req),
  };

  const permalink = (m: ThMediaRecord) => `https://www.threads.com/@${users.get(m.userId)?.username ?? "user"}/post/${m.shortcode}`;
  const isPublic = (m: ThMediaRecord) => !m.deleted && !users.get(m.userId)?.isPrivate && !["HIDDEN", "COVERED", "BLOCKED", "RESTRICTED"].includes(m.hideStatus);
  function render(m: ThMediaRecord, f: Set<string>, me: string): Record<string, unknown> {
    const owner = users.get(m.userId);
    const visibleAuthor = m.userId === me || !owner?.isPrivate;
    const out: Record<string, unknown> = { id: m.id };
    if (f.has("text") && m.text) out.text = m.text;
    if (f.has("timestamp")) out.timestamp = m.timestamp;
    if (f.has("username") && visibleAuthor) out.username = owner?.username;
    if (f.has("permalink") && visibleAuthor) out.permalink = permalink(m);
    if (f.has("media_type")) out.media_type = m.mediaType;
    if (f.has("media_product_type")) out.media_product_type = "THREADS";
    if (f.has("shortcode")) out.shortcode = m.shortcode;
    if (f.has("is_reply")) out.is_reply = !!m.repliedToId;
    if (f.has("has_replies")) out.has_replies = [...media.values()].some((x) => x.repliedToId === m.id && !x.deleted);
    if (m.repliedToId) {
      if (f.has("root_post")) out.root_post = { id: m.rootId };
      if (f.has("replied_to")) out.replied_to = { id: m.repliedToId };
      if (f.has("is_reply_owned_by_me")) out.is_reply_owned_by_me = m.userId === me;
      if (f.has("hide_status")) out.hide_status = m.hideStatus;
    }
    return out;
  }
  const newestFirst = (a: ThMediaRecord, b: ThMediaRecord) => (a.timestamp < b.timestamp ? 1 : a.timestamp > b.timestamp ? -1 : b.id.localeCompare(a.id));
  const toMs = (v: string | null) => (v === null ? null : /^\d+$/.test(v) ? Number(v) * 1000 : Date.parse(v));

  function handle(req: EmulatedRequest): EmulatedResponse {
    const t = bearer(req) ?? req.url.searchParams.get("access_token");
    const me = t ? tokens.get(t) : undefined;
    if (!t || !me) return invalidToken();
    const path = stripVersion(req.url.pathname);
    const sp = req.url.searchParams;
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
    const param = (k: string) => (body[k] !== undefined ? String(body[k]) : sp.get(k));
    const now = opts.now().getTime();
    const edge = /^\/([0-9]+|me)\/(threads|threads_publish|threads_publishing_limit|replies|conversation|insights)$/.exec(path);
    const node = /^\/([0-9]+|me)$/.exec(path);
    const idOf = (x: string) => (x === "me" ? me : x);

    if (req.method === "POST" && edge && (edge[2] === "threads" || edge[2] === "threads_publish")) {
      const userId = idOf(edge[1]!);
      if (userId !== me) return graphErrorResponse(403, 10, "(#10) Application does not have permission for this action");
      if (edge[2] === "threads") {
        const type = param("media_type");
        const text = param("text") ?? "";
        const linkAttachment = param("link_attachment");
        const replyToId = param("reply_to_id");
        if (type !== "TEXT" && type !== "IMAGE" && type !== "VIDEO") return graphErrorResponse(400, 100, "(#100) Param media_type must be one of {TEXT, IMAGE, VIDEO, CAROUSEL}");
        if (type === "TEXT" && !text) return graphErrorResponse(400, 100, "(#100) The parameter text is required for TEXT posts");
        if (linkAttachment && type !== "TEXT") return graphErrorResponse(400, 100, "(#100) link_attachment can only be used with TEXT posts");
        if (textLength(text) > 500) return graphErrorResponse(400, 100, "(#100) Text exceeds 500 characters");
        if (linkCount(text, linkAttachment) > 5) return graphErrorResponse(400, 100, "THREADS_API__LINK_LIMIT_EXCEEDED", { type: "THApiException" });
        if (replyToId) {
          if (tokensWithoutReplies.has(t)) return graphErrorResponse(403, 10, "(#10) Application does not have permission for this action (threads_manage_replies)");
          const target = media.get(replyToId);
          if (!target || target.deleted) return notLoadable(replyToId);
          const root = media.get(target.rootId ?? target.id);
          if (root?.userId !== me && tokensWithoutKeywordSearch.has(t)) return graphErrorResponse(403, 10, "(#10) Application does not have permission to reply to this post");
        }
        const url = type === "IMAGE" ? param("image_url") : type === "VIDEO" ? param("video_url") : null;
        if (type !== "TEXT" && !url) return graphErrorResponse(400, 100, `(#100) The parameter ${type === "IMAGE" ? "image_url" : "video_url"} is required`);
        const id = next();
        containers.set(id, { id, userId, mediaType: type, text, url, linkAttachment: linkAttachment ?? null, replyToId: replyToId ?? null, isMadeWithAi: param("is_made_with_ai") === "true", status: emu.containerError ? "ERROR" : "IN_PROGRESS", checksLeft: emu.containerChecksBeforeFinished, mediaId: null });
        return json(200, { id });
      }
      const c = containers.get(param("creation_id") ?? "");
      if (!c || c.userId !== me || c.status === "EXPIRED") return graphErrorResponse(400, 100, "(#100) The media container does not exist or has expired");
      // Troubleshooting: publishing a PUBLISHED container again does not publish it again; it returns the existing id.
      if (c.status === "PUBLISHED" && c.mediaId) return json(200, { id: c.mediaId });
      if (c.status !== "FINISHED") return graphErrorResponse(400, 100, "(#100) The media is not ready to be published");
      const isReply = !!c.replyToId;
      const used = published.filter((p) => p.userId === me && p.reply === isReply && now - p.at < 86_400_000).length;
      if (used >= (isReply ? emu.replyQuota : emu.postQuota)) return graphErrorResponse(400, 4, "(#4) Publishing limit reached");
      const m = emu.seedMedia({ userId: me, text: c.text, mediaType: c.mediaType === "TEXT" ? "TEXT_POST" : c.mediaType, repliedToId: c.replyToId, isMadeWithAi: c.isMadeWithAi });
      c.status = "PUBLISHED";
      c.mediaId = m.id;
      published.push({ userId: me, at: now, reply: isReply });
      return json(200, { id: m.id });
    }

    if (req.method === "GET" && edge && edge[2] === "threads_publishing_limit") {
      if (idOf(edge[1]!) !== me) return graphErrorResponse(403, 10, "(#10) Application does not have permission for this action");
      const f = topFields(sp.get("fields") ?? "quota_usage");
      const count = (reply: boolean) => published.filter((p) => p.userId === me && p.reply === reply && now - p.at < 86_400_000).length;
      const row: Record<string, unknown> = {};
      if (f.has("quota_usage")) row.quota_usage = count(false);
      if (f.has("config")) row.config = { quota_total: emu.postQuota, quota_duration: 86_400 };
      if (f.has("reply_quota_usage")) row.reply_quota_usage = count(true);
      if (f.has("reply_config")) row.reply_config = { quota_total: emu.replyQuota, quota_duration: 86_400 };
      return json(200, { data: [row] });
    }

    if (req.method === "GET" && edge && (edge[2] === "threads" || (edge[2] === "replies" && users.has(idOf(edge[1]!))))) {
      const userId = idOf(edge[1]!);
      if (userId !== me) return graphErrorResponse(403, 10, "(#10) Application does not have permission for this action");
      const sinceMs = toMs(sp.get("since"));
      const rows = [...media.values()].filter((m) => m.userId === me && !m.deleted && (edge[2] === "threads" ? !m.repliedToId : !!m.repliedToId) && (sinceMs === null || Date.parse(m.timestamp) >= sinceMs)).sort(newestFirst);
      const f = topFields(sp.get("fields") ?? "id");
      const pg = pageOf(rows.map((m) => render(m, f, me)), req, 25, 100, host);
      return isResponse(pg) ? pg : json(200, pg);
    }

    if (req.method === "GET" && edge && (edge[2] === "conversation" || edge[2] === "replies")) {
      const m = media.get(edge[1]!);
      if (!m || m.deleted) return notLoadable(edge[1]!);
      const all = [...media.values()].filter((x) => !x.deleted && (edge[2] === "replies" ? x.repliedToId === m.id : (x.rootId ?? null) === (m.rootId ?? m.id) && x.id !== m.id));
      const reverse = (sp.get("reverse") ?? "true") !== "false";
      const rows = all.sort(newestFirst);
      if (!reverse) rows.reverse();
      const f = topFields(sp.get("fields") ?? "id");
      const pg = pageOf(rows.map((x) => render(x, f, me)), req, 25, 100, host);
      return isResponse(pg) ? pg : json(200, pg);
    }

    if (req.method === "GET" && edge && edge[2] === "insights") {
      const m = media.get(edge[1]!);
      if (!m || m.deleted || m.userId !== me) return notLoadable(edge[1]!);
      const metrics = (sp.get("metric") ?? "").split(",").filter(Boolean);
      const bad = metrics.find((x) => !METRICS.has(x));
      if (!metrics.length || bad) return graphErrorResponse(400, 100, `(#100) metric must be one of: ${[...METRICS].join(", ")}`);
      const data = metrics.filter((x) => m.insights[x] !== undefined).map((x) => ({ name: x, period: "lifetime", values: [{ value: m.insights[x] }], title: x, description: x, id: `${m.id}/insights/${x}/lifetime` }));
      return json(200, { data });
    }

    if (req.method === "GET" && path === "/keyword_search") {
      const q = (sp.get("q") ?? "").trim().toLowerCase();
      if (!q) return graphErrorResponse(400, 100, "(#100) The parameter q is required");
      const own = tokensWithoutKeywordSearch.has(t);
      if (own) return graphErrorResponse(403, 10, "(#10) Application does not have permission for this action (threads_keyword_search)");
      const author = sp.get("author_username");
      const sinceMs = toMs(sp.get("since"));
      const words = q.split(/\s+/);
      const rows = [...media.values()]
        .filter((m) => isPublic(m) && (!author || users.get(m.userId)?.username === author) && (sinceMs === null || Date.parse(m.timestamp) >= sinceMs) && words.every((w) => m.text.toLowerCase().includes(w)))
        .sort(newestFirst);
      const f = topFields(sp.get("fields") ?? "id");
      const pg = pageOf(rows.map((m) => render(m, f, me)), req, 25, 100, host);
      return isResponse(pg) ? pg : json(200, { data: pg.data });
    }

    if (req.method === "GET" && node) {
      const id = idOf(node[1]!);
      const f = topFields(sp.get("fields"));
      const u = users.get(id);
      if (u) {
        if (id !== me) return graphErrorResponse(403, 10, "(#10) Application does not have permission for this action");
        return json(200, { id, ...(f.has("username") ? { username: u.username } : {}) });
      }
      const c = containers.get(id);
      if (c) {
        if (c.userId !== me) return notLoadable(id);
        if (c.status === "IN_PROGRESS") {
          if (c.checksLeft <= 0) c.status = "FINISHED";
          else c.checksLeft--;
        }
        return json(200, { id, status: c.status, ...(c.status === "ERROR" ? { error_message: emu.containerError ?? "UNKNOWN" } : {}) });
      }
      const m = media.get(id);
      if (!m || m.deleted) return notLoadable(id);
      if (m.userId !== me && users.get(m.userId)?.isPrivate) return notLoadable(id);
      return json(200, render(m, f.size ? f : new Set(["id"]), me));
    }

    return graphErrorResponse(400, 100, `Unknown path components: ${path}`);
  }

  return emu;
}
