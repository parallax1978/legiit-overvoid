/**
 * Facebook Graph API (Pages) emulator, built from the documented request and response shapes on
 * developers.facebook.com (read 2026-12-19; see src/providers/facebook/adapter.ts SOURCES). It implements only what
 * the documentation states:
 * - POST /{page-id}/feed (message and/or link, published) -> {id: "{page-id}_{post-id}"}; "Either link or message
 *   must be supplied"; error 506 Duplicate Post when the same message is published consecutively.
 * - POST /{page-id}/photos (url, caption, published) -> {id, post_id}; error 324 when the image is missing.
 * - GET /{page-id}/feed and /{page-id}/published_posts (fields, limit <= 100, cursor paging, since).
 * - GET /{object-id} for Pages, posts and comments with `fields`; unknown or invisible objects -> error 100/33.
 * - POST /{object-id}/comments (message) -> {id}; GET /{object-id}/comments (filter toplevel|stream, summary).
 * - GET /{page-post-id}/insights?metric=... -> {data:[{name, period, values:[{value}], title, description, id}]};
 *   an unknown metric fails the call with error 100.
 * - Errors use the Graph envelope {error:{message,type,code,error_subcode,fbtrace_id}} with HTTP 400 (403 for
 *   permission errors), as in the error-handling and Instagram error-code pages.
 * - Throttling: code 80001 (Pages BUC) with X-App-Usage and X-Business-Use-Case-Usage headers carrying
 *   estimated_time_to_regain_access in minutes.
 * Page tokens act as a person with a role on the app; app tokens act as a non-role viewer. Posts created while
 * `developmentMode` is on are visible only to role users until the app goes Live (App modes page).
 * An optional /vNN.N version prefix on paths is accepted.
 */
import { bearer, json, type EmulatedRequest, type EmulatedResponse } from "./router";

// ---- Shared Graph helpers (also used by the Instagram and Threads emulators) ----

let trace = 0;
export function graphErrorResponse(status: number, code: number, message: string, opts: { subcode?: number; type?: string; headers?: Record<string, string>; userMsg?: string } = {}): EmulatedResponse {
  const error: Record<string, unknown> = { message, type: opts.type ?? "OAuthException", code, fbtrace_id: `emu${(trace += 1)}` };
  if (opts.subcode) error.error_subcode = opts.subcode;
  if (opts.userMsg) error.error_user_msg = opts.userMsg;
  return json(status, { error }, { ...(code === 190 ? { "www-authenticate": 'OAuth "Facebook Platform" "invalid_token"' } : {}), ...opts.headers });
}

export const invalidToken = () => graphErrorResponse(400, 190, "Invalid OAuth access token - Cannot parse access token");
export const notLoadable = (id: string) => graphErrorResponse(400, 100, `Unsupported get request. Object with ID '${id}' does not exist, cannot be loaded due to missing permissions, or does not support this operation.`, { subcode: 33, type: "GraphMethodException" });

export function stripVersion(path: string): string {
  return path.replace(/^\/v\d+\.\d+(?=\/)/, "");
}

/** Top-level field names of a Graph `fields` list ("id,from{id,name},parent{id}" -> id, from, parent). */
export function topFields(spec: string | null): Set<string> {
  const out = new Set<string>();
  if (!spec) return out;
  let depth = 0;
  let cur = "";
  for (const ch of spec) {
    if (ch === "{" || ch === "(") depth++;
    if (ch === "}" || ch === ")") depth--;
    if (ch === "," && depth === 0) {
      if (cur.trim()) out.add(cur.trim().split(/[.{(]/)[0]!);
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.add(cur.trim().split(/[.{(]/)[0]!);
  return out;
}

/** Offset cursors encoded as base64url. */
export function pageOf<T>(rows: T[], req: EmulatedRequest, defaultLimit: number, maxLimit: number, host: string): { data: T[]; paging?: Record<string, unknown> } | EmulatedResponse {
  const sp = req.url.searchParams;
  const limit = sp.has("limit") ? Number(sp.get("limit")) : defaultLimit;
  if (!Number.isInteger(limit) || limit < 0) return graphErrorResponse(400, 100, "(#100) The parameter limit must be a non-negative integer");
  if (limit > maxLimit) return graphErrorResponse(400, 100, `(#100) Please reduce the amount of data you're asking for: do not exceed ${maxLimit}`);
  const after = sp.get("after");
  const offset = after ? Number(Buffer.from(after, "base64url").toString()) : 0;
  const data = rows.slice(offset, offset + limit);
  if (!data.length) return { data };
  const cursors = { before: Buffer.from(String(offset)).toString("base64url"), after: Buffer.from(String(offset + data.length)).toString("base64url") };
  const paging: Record<string, unknown> = { cursors };
  if (offset + data.length < rows.length) {
    const next = new URL(req.url.toString());
    next.host = host;
    next.searchParams.set("after", cursors.after);
    paging.next = next.toString();
  }
  return { data, paging };
}

export const isResponse = (x: unknown): x is EmulatedResponse => !!x && typeof x === "object" && "status" in (x as object) && typeof (x as EmulatedResponse).status === "number";

// ---- Facebook ----

export interface FbPageRecord {
  id: string;
  name: string;
  followers: number;
}

export interface FbPostRecord {
  id: string; // {page-id}_{n}
  pageId: string;
  message: string;
  link: string | null;
  photoId: string | null;
  createdTime: string;
  updatedTime: string;
  isPublished: boolean;
  isHidden: boolean;
  privacy: "EVERYONE" | "ALL_FRIENDS" | "FRIENDS_OF_FRIENDS" | "CUSTOM" | "SELF";
  /** Created while the app was in Development mode: visible to role users only until the app is Live. */
  createdInDevelopmentMode: boolean;
  deleted: boolean;
  shares: number;
  insights: Record<string, unknown>;
}

export interface FbCommentRecord {
  id: string;
  postId: string;
  parentId: string | null;
  message: string;
  fromId: string;
  fromName: string;
  createdTime: string;
  isHidden: boolean;
  createdInDevelopmentMode: boolean;
}

export interface FacebookEmulator {
  host: string;
  handle: (req: EmulatedRequest) => EmulatedResponse;
  pages: Map<string, FbPageRecord>;
  posts: Map<string, FbPostRecord>;
  comments: Map<string, FbCommentRecord>;
  /** Page access token -> Page id (acts as a role user of the app). */
  pageTokens: Map<string, string>;
  /** App access tokens (a non-role viewer). */
  appTokens: Set<string>;
  /** Tokens that are valid but lack a permission (error 200). */
  tokensWithoutPublish: Set<string>;
  /** App mode: while true, new content is visible to role users only (App modes page). */
  developmentMode: boolean;
  /** App tokens refused with error 10 (no Page Public Content Access). */
  appTokenLacksAccess: boolean;
  /** Remaining Page-token calls before code 80001; null = unlimited. */
  bucCallsLeft: number | null;
  bucRegainMinutes: number;
  addPage(p: FbPageRecord): void;
  seedPost(p: Partial<FbPostRecord> & { pageId: string; message: string }): FbPostRecord;
  seedComment(c: Partial<FbCommentRecord> & { postId: string; message: string; fromId: string; fromName: string }): FbCommentRecord;
}

const VALID_METRICS = new Set(["post_media_view", "post_total_media_view_unique", "post_reactions_by_type_total", "post_reactions_like_total", "post_reactions_love_total", "post_reactions_wow_total", "post_reactions_haha_total", "post_reactions_sorry_total", "post_reactions_anger_total", "post_clicks", "post_clicks_by_type", "post_activity_by_action_type", "post_activity_by_action_type_unique"]);

export function createFacebookEmulator(opts: { now: () => Date; host?: string }): FacebookEmulator {
  const host = opts.host ?? "graph.emulator.local";
  const pages = new Map<string, FbPageRecord>();
  const posts = new Map<string, FbPostRecord>();
  const comments = new Map<string, FbCommentRecord>();
  const pageTokens = new Map<string, string>();
  const appTokens = new Set<string>();
  const tokensWithoutPublish = new Set<string>();
  let seq = 7_000_000_000_000_000;
  const next = () => String((seq += 1));
  const iso = () => opts.now().toISOString().replace(/\.\d{3}Z$/, "+0000");

  const emu: FacebookEmulator = {
    host, pages, posts, comments, pageTokens, appTokens, tokensWithoutPublish,
    developmentMode: false, appTokenLacksAccess: false, bucCallsLeft: null, bucRegainMinutes: 30,
    addPage: (p) => void pages.set(p.id, p),
    seedPost(p) {
      const id = p.id ?? `${p.pageId}_${next()}`;
      const at = p.createdTime ?? iso();
      const rec: FbPostRecord = {
        id, pageId: p.pageId, message: p.message, link: p.link ?? null, photoId: p.photoId ?? null, createdTime: at, updatedTime: p.updatedTime ?? at,
        isPublished: p.isPublished ?? true, isHidden: p.isHidden ?? false, privacy: p.privacy ?? "EVERYONE", createdInDevelopmentMode: p.createdInDevelopmentMode ?? false,
        deleted: p.deleted ?? false, shares: p.shares ?? 0, insights: p.insights ?? {},
      };
      posts.set(id, rec);
      return rec;
    },
    seedComment(c) {
      const id = c.id ?? `${c.postId.split("_")[1] ?? c.postId}_${next()}`;
      const rec: FbCommentRecord = { id, postId: c.postId, parentId: c.parentId ?? null, message: c.message, fromId: c.fromId, fromName: c.fromName, createdTime: c.createdTime ?? iso(), isHidden: c.isHidden ?? false, createdInDevelopmentMode: c.createdInDevelopmentMode ?? false };
      comments.set(id, rec);
      const post = posts.get(c.postId);
      if (post && rec.createdTime > post.updatedTime) post.updatedTime = rec.createdTime;
      return rec;
    },
    handle: (req) => handle(req),
  };

  type Who = { kind: "page"; pageId: string; token: string } | { kind: "app" };
  function auth(req: EmulatedRequest): Who | null {
    const t = bearer(req) ?? req.url.searchParams.get("access_token");
    if (!t) return null;
    if (appTokens.has(t)) return { kind: "app" };
    const p = pageTokens.get(t);
    return p ? { kind: "page", pageId: p, token: t } : null;
  }

  function usageHeaders(pageId: string, exhausted: boolean): Record<string, string> {
    const pct = exhausted ? 100 : 10;
    return {
      "x-app-usage": JSON.stringify({ call_count: pct, total_cputime: 5, total_time: 5 }),
      "x-business-use-case-usage": JSON.stringify({ [pageId]: [{ type: "pages", call_count: pct, total_cputime: 5, total_time: 5, estimated_time_to_regain_access: exhausted ? emu.bucRegainMinutes : 0 }] }),
    };
  }

  const postVisible = (p: FbPostRecord, who: Who) => !p.deleted && (who.kind === "page" ? who.pageId === p.pageId : p.isPublished && !p.isHidden && p.privacy === "EVERYONE" && !(p.createdInDevelopmentMode && emu.developmentMode));
  const commentVisible = (c: FbCommentRecord, who: Who) => {
    const post = posts.get(c.postId);
    if (!post || !postVisible(post, who)) return false;
    return who.kind === "page" ? true : !c.isHidden && !(c.createdInDevelopmentMode && emu.developmentMode);
  };

  function renderPost(p: FbPostRecord, f: Set<string>): Record<string, unknown> {
    const out: Record<string, unknown> = { id: p.id };
    if (f.has("message") && p.message) out.message = p.message;
    if (f.has("created_time")) out.created_time = p.createdTime;
    if (f.has("updated_time")) out.updated_time = p.updatedTime;
    if (f.has("is_published")) out.is_published = p.isPublished;
    if (f.has("is_hidden")) out.is_hidden = p.isHidden;
    if (f.has("is_expired")) out.is_expired = false;
    if (f.has("privacy")) out.privacy = { value: p.privacy, description: p.privacy === "EVERYONE" ? "Public" : p.privacy, friends: "", allow: "", deny: "" };
    if (f.has("permalink_url")) out.permalink_url = `https://www.facebook.com/${p.id}`;
    if (f.has("shares") && p.shares > 0) out.shares = { count: p.shares };
    return out;
  }
  function renderComment(c: FbCommentRecord, f: Set<string>): Record<string, unknown> {
    const out: Record<string, unknown> = { id: c.id };
    if (f.has("message")) out.message = c.message;
    if (f.has("created_time")) out.created_time = c.createdTime;
    if (f.has("from")) out.from = { id: c.fromId, name: c.fromName };
    if (f.has("parent") && c.parentId) out.parent = { id: c.parentId };
    if (f.has("is_hidden")) out.is_hidden = c.isHidden;
    if (f.has("can_comment")) out.can_comment = true;
    if (f.has("comment_count")) out.comment_count = [...comments.values()].filter((x) => x.parentId === c.id).length;
    return out;
  }

  function handle(req: EmulatedRequest): EmulatedResponse {
    const who = auth(req);
    if (!who) return invalidToken();
    const path = stripVersion(req.url.pathname);
    const sp = req.url.searchParams;
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, string>;
    const param = (k: string) => (body[k] !== undefined ? String(body[k]) : sp.get(k));

    if (who.kind === "page" && emu.bucCallsLeft !== null) {
      if (emu.bucCallsLeft <= 0) return graphErrorResponse(400, 80001, "(#80001) There have been too many calls to this Page account. Wait a bit and try again.", { headers: usageHeaders(who.pageId, true) });
      emu.bucCallsLeft--;
    }
    const usage = who.kind === "page" ? usageHeaders(who.pageId, false) : {};

    const edge = /^\/([0-9_]+)\/(feed|published_posts|photos|comments|insights)$/.exec(path);
    const node = /^\/([0-9_]+)$/.exec(path);

    if (req.method === "POST" && edge && (edge[2] === "feed" || edge[2] === "photos")) {
      const pageId = edge[1]!;
      if (!pages.has(pageId)) return notLoadable(pageId);
      if (who.kind !== "page" || who.pageId !== pageId) return graphErrorResponse(403, 200, "(#200) The user hasn't authorized the application to perform this action");
      if (tokensWithoutPublish.has(who.token)) return graphErrorResponse(403, 200, "(#200) Requires pages_manage_posts permission to manage the object");
      const published = (param("published") ?? "true") !== "false";
      if (edge[2] === "feed") {
        const message = param("message") ?? "";
        const link = param("link");
        if (!message && !link) return graphErrorResponse(400, 100, "(#100) Either link or message must be supplied");
        const last = [...posts.values()].filter((p) => p.pageId === pageId && !p.deleted).at(-1);
        if (last && message && last.message === message) return graphErrorResponse(400, 506, "Duplicate status message", { userMsg: "This status update is identical to the last one you posted. Try posting something different, or delete your previous update." });
        const rec = emu.seedPost({ pageId, message, link: link ?? null, isPublished: published, createdInDevelopmentMode: emu.developmentMode });
        return json(200, { id: rec.id }, usage);
      }
      const url = param("url");
      if (!url) return graphErrorResponse(400, 324, "(#324) Requires upload file");
      const photoId = next();
      const rec = emu.seedPost({ pageId, message: param("caption") ?? "", photoId, isPublished: published, createdInDevelopmentMode: emu.developmentMode });
      return json(200, { id: photoId, post_id: rec.id }, usage);
    }

    if (req.method === "POST" && edge && edge[2] === "comments") {
      const objectId = edge[1]!;
      if (who.kind !== "page") return graphErrorResponse(403, 200, "(#200) Permissions error");
      const post = posts.get(objectId);
      const parent = comments.get(objectId);
      const postId = post?.id ?? parent?.postId;
      if (!postId || (post && post.deleted)) return notLoadable(objectId);
      const message = param("message") ?? "";
      if (!message) return graphErrorResponse(400, 100, "(#100) Missing message or attachment");
      const owner = posts.get(postId)!;
      if (!postVisible(owner, who) || (parent && !commentVisible(parent, who))) return notLoadable(objectId);
      // Replying to a reply attaches to the top-level comment (comments are two levels deep on Pages).
      const parentId = parent ? (parent.parentId ?? parent.id) : null;
      const page = pages.get(who.pageId);
      const rec = emu.seedComment({ postId, parentId, message, fromId: who.pageId, fromName: page?.name ?? who.pageId, createdInDevelopmentMode: emu.developmentMode });
      return json(200, { id: rec.id }, usage);
    }

    if (req.method === "GET" && edge && (edge[2] === "feed" || edge[2] === "published_posts")) {
      const pageId = edge[1]!;
      if (!pages.has(pageId)) return notLoadable(pageId);
      const since = sp.get("since");
      const sinceMs = since ? (/^\d+$/.test(since) ? Number(since) * 1000 : Date.parse(since)) : null;
      const rows = [...posts.values()]
        .filter((p) => p.pageId === pageId && postVisible(p, who) && (edge[2] === "feed" || p.isPublished) && (sinceMs === null || Date.parse(p.createdTime.replace("+0000", "Z")) >= sinceMs))
        .sort((a, b) => (a.createdTime < b.createdTime ? 1 : a.createdTime > b.createdTime ? -1 : b.id.localeCompare(a.id)));
      const f = topFields(sp.get("fields"));
      if (!f.size) f.add("message").add("created_time");
      const pg = pageOf(rows.map((p) => renderPost(p, f)), req, 25, 100, host);
      if (isResponse(pg)) return pg;
      return json(200, pg, usage);
    }

    if (req.method === "GET" && edge && edge[2] === "comments") {
      const objectId = edge[1]!;
      const post = posts.get(objectId);
      const parent = comments.get(objectId);
      if (post ? !postVisible(post, who) : !parent || !commentVisible(parent, who)) return notLoadable(objectId);
      const filter = sp.get("filter") ?? "toplevel";
      if (filter !== "toplevel" && filter !== "stream") return graphErrorResponse(400, 100, "(#100) filter must be one of the following values: toplevel, stream");
      let rows = [...comments.values()].filter((c) => commentVisible(c, who) && (post ? c.postId === post.id && (filter === "stream" || c.parentId === null) : c.parentId === objectId));
      rows = rows.sort((a, b) => (a.createdTime < b.createdTime ? -1 : a.createdTime > b.createdTime ? 1 : a.id.localeCompare(b.id)));
      const f = topFields(sp.get("fields"));
      if (!f.size) f.add("message").add("created_time").add("from");
      const pg = pageOf(rows.map((c) => renderComment(c, f)), req, 25, 100, host);
      if (isResponse(pg)) return pg;
      const out: Record<string, unknown> = { ...pg };
      if (sp.get("summary") === "true" || sp.get("summary") === "1") out.summary = { order: "chronological", total_count: rows.length, can_comment: true };
      return json(200, out, usage);
    }

    if (req.method === "GET" && edge && edge[2] === "insights") {
      const post = posts.get(edge[1]!);
      if (!post || !postVisible(post, who)) return notLoadable(edge[1]!);
      if (who.kind !== "page") return graphErrorResponse(403, 10, "(#10) Requires read_insights permission");
      const metrics = (sp.get("metric") ?? "").split(",").filter(Boolean);
      if (!metrics.length) return graphErrorResponse(400, 100, "(#100) The parameter metric is required");
      const bad = metrics.find((m) => !VALID_METRICS.has(m));
      if (bad) return graphErrorResponse(400, 100, `(#100) The value must be a valid insights metric`, { userMsg: `${bad} is not a valid insights metric` });
      const data = metrics.filter((m) => post.insights[m] !== undefined).map((m) => ({ name: m, period: "lifetime", values: [{ value: post.insights[m] }], title: m, description: m, id: `${post.id}/insights/${m}/lifetime` }));
      return json(200, { data, paging: { previous: "", next: "" } }, usage);
    }

    if (req.method === "GET" && node) {
      const id = node[1]!;
      const f = topFields(sp.get("fields"));
      const page = pages.get(id);
      if (page) return json(200, { id: page.id, ...(f.has("name") ? { name: page.name } : {}), ...(f.has("followers_count") ? { followers_count: page.followers } : {}) }, usage);
      const post = posts.get(id);
      if (post) {
        if (who.kind === "app" && emu.appTokenLacksAccess) return graphErrorResponse(403, 10, "(#10) This endpoint requires the 'pages_read_engagement' permission or the 'Page Public Content Access' feature.");
        if (!postVisible(post, who)) return notLoadable(id);
        return json(200, renderPost(post, f.size ? f : new Set(["message", "created_time"])), usage);
      }
      const c = comments.get(id);
      if (c) {
        if (who.kind === "app" && emu.appTokenLacksAccess) return graphErrorResponse(403, 10, "(#10) This endpoint requires the 'pages_read_engagement' permission or the 'Page Public Content Access' feature.");
        if (!commentVisible(c, who)) return notLoadable(id);
        return json(200, renderComment(c, f.size ? f : new Set(["message", "created_time", "from"])), usage);
      }
      return notLoadable(id);
    }

    return graphErrorResponse(400, 100, `Unknown path components: ${path}`);
  }

  return emu;
}
