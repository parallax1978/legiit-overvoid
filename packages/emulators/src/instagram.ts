/**
 * Instagram Platform emulator (graph.facebook.com shapes, Unified Login / Facebook Login), built from the
 * documented requests and responses on developers.facebook.com (read 2026-12-19; see
 * src/providers/instagram/adapter.ts SOURCES). It implements only what the documentation states:
 * - POST /{ig-user-id}/media (image_url, or video_url with media_type=REELS; caption) -> {id} (a container).
 * - GET /{container-id}?fields=status_code,status -> EXPIRED | ERROR | FINISHED | IN_PROGRESS | PUBLISHED.
 * - POST /{ig-user-id}/media_publish (creation_id) -> {id}; 9007/2207027 when the container is not ready;
 *   24/2207008 when it does not exist; 9/2207042 when the daily publishing limit is reached.
 * - GET /{ig-user-id}/content_publishing_limit -> {data:[{quota_usage, config:{quota_total:50, quota_duration:86400}}]}.
 * - GET /{ig-user-id}/media, GET /{ig-media-id} (caption, permalink, timestamp, username, comments_count).
 * - GET /{ig-media-id}/comments (top-level, reverse chronological, max 50, `replies` field expansion).
 * - GET and POST /{ig-comment-id}/replies (message); replies go to top-level comments; hidden comments refuse.
 * - GET /{ig-media-id}/insights?metric=... ; unavailable metrics are omitted (empty dataset), never zero.
 * - GET /{ig-user-id}?fields=business_discovery.username(<name>){...}: public data of professional accounts;
 *   age-gated accounts are not returned.
 * - Error codes from the Error codes page (HTTP 400 with code/subcode); BUC throttling code 80002 with
 *   X-Business-Use-Case-Usage.
 * unconfirmed (emulator choices where the documentation is silent): publishing a container twice is refused with
 * 24/2207008; a Business Discovery lookup of an age-gated account answers error 110 ("Invalid user id").
 */
import { json, type EmulatedRequest, type EmulatedResponse, bearer } from "./router";
import { graphErrorResponse, invalidToken, isResponse, notLoadable, pageOf, stripVersion, topFields } from "./facebook";

export interface IgUserRecord {
  id: string;
  username: string;
  followers: number;
  ageGated: boolean;
}

export interface IgContainerRecord {
  id: string;
  igId: string;
  mediaType: "IMAGE" | "REELS";
  url: string;
  caption: string;
  statusCode: "IN_PROGRESS" | "FINISHED" | "ERROR" | "EXPIRED" | "PUBLISHED";
  checksLeft: number;
  mediaId: string | null;
}

export interface IgMediaRecord {
  id: string;
  igId: string;
  caption: string;
  mediaType: "IMAGE" | "VIDEO";
  productType: "FEED" | "REELS";
  timestamp: string;
  shortcode: string;
  deleted: boolean;
  insights: Record<string, number>;
}

export interface IgCommentRecord {
  id: string;
  mediaId: string;
  parentId: string | null;
  text: string;
  fromId: string;
  username: string;
  timestamp: string;
  hidden: boolean;
}

export interface InstagramEmulator {
  host: string;
  handle: (req: EmulatedRequest) => EmulatedResponse;
  users: Map<string, IgUserRecord>;
  containers: Map<string, IgContainerRecord>;
  media: Map<string, IgMediaRecord>;
  comments: Map<string, IgCommentRecord>;
  /** token -> IG user id */
  tokens: Map<string, string>;
  /** Tokens without instagram_content_publish / instagram_manage_comments (error 10). */
  tokensWithoutPublish: Set<string>;
  /** Tokens without the Business Discovery permissions (error 10). */
  tokensWithoutDiscovery: Set<string>;
  /** Status reads a new container answers IN_PROGRESS before FINISHED (0 = finished at the first read). */
  containerChecksBeforeFinished: number;
  /** Make new containers fail processing (status ERROR). */
  containerError: boolean;
  quotaTotal: number;
  /** Remaining calls before BUC code 80002; null = unlimited. */
  bucCallsLeft: number | null;
  bucRegainMinutes: number;
  addUser(u: Partial<IgUserRecord> & { id: string; username: string }): void;
  seedMedia(m: Partial<IgMediaRecord> & { igId: string; caption: string }): IgMediaRecord;
  seedComment(c: Partial<IgCommentRecord> & { mediaId: string; text: string; fromId: string; username: string }): IgCommentRecord;
}

const MEDIA_METRICS = new Set(["comments", "follows", "likes", "profile_activity", "profile_visits", "reach", "saved", "shares", "total_interactions", "views", "viewers", "reposts", "ig_reels_avg_watch_time", "ig_reels_video_view_total_time", "navigation", "replies", "link_clicks"]);

export function createInstagramEmulator(opts: { now: () => Date; host?: string }): InstagramEmulator {
  const host = opts.host ?? "instagram.emulator.local";
  const users = new Map<string, IgUserRecord>();
  const containers = new Map<string, IgContainerRecord>();
  const media = new Map<string, IgMediaRecord>();
  const comments = new Map<string, IgCommentRecord>();
  const tokens = new Map<string, string>();
  const tokensWithoutPublish = new Set<string>();
  const tokensWithoutDiscovery = new Set<string>();
  const publishedAt: Array<{ igId: string; at: number }> = [];
  let seq = 17_900_000_000_000_000n;
  const next = () => String((seq += 1n));
  const iso = () => opts.now().toISOString().replace(/\.\d{3}Z$/, "+0000");

  const emu: InstagramEmulator = {
    host, users, containers, media, comments, tokens, tokensWithoutPublish, tokensWithoutDiscovery,
    containerChecksBeforeFinished: 0, containerError: false, quotaTotal: 50, bucCallsLeft: null, bucRegainMinutes: 60,
    addUser: (u) => void users.set(u.id, { followers: 0, ageGated: false, ...u }),
    seedMedia(m) {
      const id = m.id ?? next();
      const rec: IgMediaRecord = { id, igId: m.igId, caption: m.caption, mediaType: m.mediaType ?? "IMAGE", productType: m.productType ?? "FEED", timestamp: m.timestamp ?? iso(), shortcode: m.shortcode ?? `S${id.slice(-8)}`, deleted: m.deleted ?? false, insights: m.insights ?? {} };
      media.set(id, rec);
      return rec;
    },
    seedComment(c) {
      const id = c.id ?? next();
      const rec: IgCommentRecord = { id, mediaId: c.mediaId, parentId: c.parentId ?? null, text: c.text, fromId: c.fromId, username: c.username, timestamp: c.timestamp ?? iso(), hidden: c.hidden ?? false };
      comments.set(id, rec);
      return rec;
    },
    handle: (req) => handle(req),
  };

  const permalink = (m: IgMediaRecord) => `https://www.instagram.com/${m.productType === "REELS" ? "reel" : "p"}/${m.shortcode}/`;
  function renderMedia(m: IgMediaRecord, f: Set<string>): Record<string, unknown> {
    const out: Record<string, unknown> = { id: m.id };
    if (f.has("caption") && m.caption) out.caption = m.caption;
    if (f.has("permalink")) out.permalink = permalink(m);
    if (f.has("timestamp")) out.timestamp = m.timestamp;
    if (f.has("username")) out.username = users.get(m.igId)?.username;
    if (f.has("media_type")) out.media_type = m.mediaType;
    if (f.has("media_product_type")) out.media_product_type = m.productType;
    if (f.has("shortcode")) out.shortcode = m.shortcode;
    if (f.has("comments_count")) out.comments_count = [...comments.values()].filter((c) => c.mediaId === m.id).length;
    if (f.has("like_count")) out.like_count = m.insights.likes ?? 0;
    return out;
  }
  function renderComment(c: IgCommentRecord, f: Set<string>, spec: string | null): Record<string, unknown> {
    const out: Record<string, unknown> = { id: c.id };
    if (f.has("text")) out.text = c.text;
    if (f.has("timestamp")) out.timestamp = c.timestamp;
    if (f.has("username")) out.username = c.username;
    if (f.has("from")) out.from = { id: c.fromId, username: c.username };
    if (f.has("parent_id") && c.parentId) out.parent_id = c.parentId;
    if (f.has("hidden")) out.hidden = c.hidden;
    if (f.has("media")) out.media = { id: c.mediaId };
    if (f.has("replies")) {
      const inner = /replies\{([^}]*)\}/.exec(spec ?? "")?.[1] ?? "id";
      const rf = topFields(inner);
      const rows = [...comments.values()].filter((x) => x.parentId === c.id).sort((a, b) => (a.timestamp < b.timestamp ? -1 : 1));
      if (rows.length) out.replies = { data: rows.map((x) => renderComment(x, rf, null)) };
    }
    return out;
  }

  function handle(req: EmulatedRequest): EmulatedResponse {
    const t = bearer(req) ?? req.url.searchParams.get("access_token");
    const me = t ? tokens.get(t) : undefined;
    if (!t || !me) return invalidToken();
    if (emu.bucCallsLeft !== null) {
      if (emu.bucCallsLeft <= 0) return graphErrorResponse(400, 80002, "(#80002) There have been too many calls to this Instagram account. Wait a bit and try again.", { headers: { "x-business-use-case-usage": JSON.stringify({ [me]: [{ type: "instagram", call_count: 100, total_cputime: 10, total_time: 10, estimated_time_to_regain_access: emu.bucRegainMinutes }] }) } });
      emu.bucCallsLeft--;
    }
    const path = stripVersion(req.url.pathname);
    const sp = req.url.searchParams;
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
    const param = (k: string) => (body[k] !== undefined ? String(body[k]) : sp.get(k));
    const edge = /^\/([0-9]+)\/(media|media_publish|content_publishing_limit|comments|replies|insights)$/.exec(path);
    const node = /^\/([0-9]+)$/.exec(path);
    const now = opts.now().getTime();

    if (req.method === "POST" && edge && (edge[2] === "media" || edge[2] === "media_publish")) {
      const igId = edge[1]!;
      if (igId !== me) return graphErrorResponse(403, 10, "(#10) Application does not have permission for this action");
      if (tokensWithoutPublish.has(t)) return graphErrorResponse(403, 10, "(#10) Application does not have permission for this action");
      if (edge[2] === "media") {
        const caption = param("caption") ?? "";
        if ([...caption].length > 2_200) return graphErrorResponse(400, 36004, "The submitted image's caption was too long.", { subcode: 2207010 });
        const imageUrl = param("image_url");
        const videoUrl = param("video_url");
        const type = param("media_type");
        if (videoUrl && type !== "REELS") return graphErrorResponse(400, 100, `The media type ${type ?? "VIDEO"} is unknown.`, { subcode: 2207023 });
        if (!imageUrl && !videoUrl) return graphErrorResponse(400, 100, "(#100) The parameter image_url is required");
        const id = next();
        containers.set(id, { id, igId, mediaType: videoUrl ? "REELS" : "IMAGE", url: (videoUrl ?? imageUrl)!, caption, statusCode: emu.containerError ? "ERROR" : "IN_PROGRESS", checksLeft: emu.containerChecksBeforeFinished, mediaId: null });
        return json(200, { id });
      }
      const c = containers.get(param("creation_id") ?? "");
      if (!c || c.igId !== igId || c.statusCode === "EXPIRED" || c.statusCode === "PUBLISHED") return graphErrorResponse(400, 24, `The media builder with creation id = ${param("creation_id")} does not exist or has been expired.`, { subcode: 2207008 });
      if (c.statusCode !== "FINISHED") return graphErrorResponse(400, 9007, "The media is not ready for publishing, please wait for a moment", { subcode: 2207027 });
      const recent = publishedAt.filter((p) => p.igId === igId && now - p.at < 86_400_000).length;
      if (recent >= emu.quotaTotal) return graphErrorResponse(400, 9, "You reached maximum number of posts that is allowed to be published by Content Publishing API.", { subcode: 2207042 });
      const m = emu.seedMedia({ igId, caption: c.caption, mediaType: c.mediaType === "REELS" ? "VIDEO" : "IMAGE", productType: c.mediaType === "REELS" ? "REELS" : "FEED" });
      c.statusCode = "PUBLISHED";
      c.mediaId = m.id;
      publishedAt.push({ igId, at: now });
      return json(200, { id: m.id });
    }

    if (req.method === "GET" && edge && edge[2] === "content_publishing_limit") {
      if (edge[1] !== me) return graphErrorResponse(403, 10, "(#10) Application does not have permission for this action");
      const f = topFields(sp.get("fields"));
      const used = publishedAt.filter((p) => p.igId === me && now - p.at < 86_400_000).length;
      const row: Record<string, unknown> = { quota_usage: used };
      if (f.has("config")) row.config = { quota_total: emu.quotaTotal, quota_duration: 86_400 };
      return json(200, { data: [row] });
    }

    if (req.method === "GET" && edge && edge[2] === "media") {
      if (!users.has(edge[1]!)) return notLoadable(edge[1]!);
      if (edge[1] !== me) return graphErrorResponse(403, 10, "(#10) Application does not have permission for this action");
      const rows = [...media.values()].filter((m) => m.igId === me && !m.deleted).sort((a, b) => (a.timestamp < b.timestamp ? 1 : a.timestamp > b.timestamp ? -1 : b.id.localeCompare(a.id)));
      const f = topFields(sp.get("fields") ?? "id");
      const pg = pageOf(rows.map((m) => renderMedia(m, f)), req, 25, 100, host);
      return isResponse(pg) ? pg : json(200, pg);
    }

    if (req.method === "GET" && edge && edge[2] === "comments") {
      const m = media.get(edge[1]!);
      if (!m || m.deleted || m.igId !== me) return notLoadable(edge[1]!);
      const spec = sp.get("fields");
      const f = topFields(spec ?? "id,text,timestamp");
      const rows = [...comments.values()].filter((c) => c.mediaId === m.id && c.parentId === null).sort((a, b) => (a.timestamp < b.timestamp ? 1 : a.timestamp > b.timestamp ? -1 : 0));
      const pg = pageOf(rows.map((c) => renderComment(c, f, spec)), req, 50, 50, host);
      return isResponse(pg) ? pg : json(200, pg);
    }

    if (edge && edge[2] === "replies") {
      const c = comments.get(edge[1]!);
      if (!c || !media.has(c.mediaId)) return notLoadable(edge[1]!);
      if (media.get(c.mediaId)!.igId !== me) return graphErrorResponse(403, 10, "(#10) Application does not have permission for this action");
      if (req.method === "POST") {
        if (tokensWithoutPublish.has(t)) return graphErrorResponse(403, 10, "(#10) Application does not have permission for this action");
        const message = param("message") ?? "";
        if (!message) return graphErrorResponse(400, 100, "(#100) The parameter message is required");
        if (c.hidden) return graphErrorResponse(400, 100, "(#100) Cannot reply to a hidden comment");
        const top = c.parentId ? comments.get(c.parentId)! : c;
        const rec = emu.seedComment({ mediaId: c.mediaId, parentId: top.id, text: message, fromId: me, username: users.get(me)?.username ?? me });
        return json(200, { id: rec.id });
      }
      const spec = sp.get("fields");
      const f = topFields(spec ?? "id,text,timestamp");
      const rows = [...comments.values()].filter((x) => x.parentId === c.id).sort((a, b) => (a.timestamp < b.timestamp ? -1 : 1));
      return json(200, { data: rows.map((x) => renderComment(x, f, spec)) });
    }

    if (req.method === "GET" && edge && edge[2] === "insights") {
      const m = media.get(edge[1]!);
      if (!m || m.deleted || m.igId !== me) return notLoadable(edge[1]!);
      const metrics = (sp.get("metric") ?? "").split(",").filter(Boolean);
      if (!metrics.length) return graphErrorResponse(400, 100, "(#100) The parameter metric is required");
      const bad = metrics.find((x) => !MEDIA_METRICS.has(x) || (x === "link_clicks" && m.productType !== "FEED"));
      if (bad) return graphErrorResponse(400, 100, `(#100) metric[0] must be one of the following values: ${[...MEDIA_METRICS].join(", ")}`, { userMsg: `${bad} is not supported for this media` });
      const data = metrics.filter((x) => m.insights[x] !== undefined).map((x) => ({ name: x, period: "lifetime", values: [{ value: m.insights[x] }], title: x, description: x, id: `${m.id}/insights/${x}/lifetime` }));
      return json(200, { data });
    }

    if (req.method === "GET" && node) {
      const id = node[1]!;
      const spec = sp.get("fields");
      const f = topFields(spec);
      const u = users.get(id);
      if (u) {
        if (id !== me) return graphErrorResponse(403, 10, "(#10) Application does not have permission for this action");
        const out: Record<string, unknown> = { id };
        if (f.has("username")) out.username = u.username;
        if (f.has("followers_count")) out.followers_count = u.followers;
        const bd = /business_discovery\.username\(([^)]+)\)/.exec(spec ?? "");
        if (bd) {
          if (tokensWithoutDiscovery.has(t)) return graphErrorResponse(403, 10, "(#10) Application does not have permission for this action");
          const target = [...users.values()].find((x) => x.username === bd[1]);
          if (!target || target.ageGated) return graphErrorResponse(400, 110, `Invalid user id`, { type: "IGApiException" });
          const d: Record<string, unknown> = { id: target.id, username: target.username };
          const lim = /media\.limit\((\d+)\)/.exec(spec ?? "");
          if (/[{,]media[.{]/.test(spec ?? "")) {
            const rows = [...media.values()].filter((m) => m.igId === target.id && !m.deleted).sort((a, b) => (a.timestamp < b.timestamp ? 1 : a.timestamp > b.timestamp ? -1 : b.id.localeCompare(a.id))).slice(0, lim ? Number(lim[1]) : 25);
            d.media = { data: rows.map((m) => renderMedia(m, new Set(["permalink", "timestamp"]))) };
          }
          out.business_discovery = d;
        }
        return json(200, out);
      }
      const c = containers.get(id);
      if (c) {
        if (c.igId !== me) return notLoadable(id);
        if (c.statusCode === "IN_PROGRESS") {
          if (c.checksLeft <= 0) c.statusCode = "FINISHED";
          else c.checksLeft--;
        }
        return json(200, { id, status_code: c.statusCode, status: c.statusCode === "ERROR" ? "Error: 2207052" : c.statusCode === "FINISHED" ? "Finished: Media has been uploaded and it is ready to be published." : c.statusCode });
      }
      const m = media.get(id);
      if (m) return m.deleted || m.igId !== me ? notLoadable(id) : json(200, renderMedia(m, f.size ? f : new Set(["id"])));
      const cm = comments.get(id);
      if (cm) return media.get(cm.mediaId)?.igId !== me ? notLoadable(id) : json(200, renderComment(cm, f.size ? f : new Set(["text", "timestamp"]), spec));
      return notLoadable(id);
    }

    return graphErrorResponse(400, 100, `Unknown path components: ${path}`);
  }

  return emu;
}
