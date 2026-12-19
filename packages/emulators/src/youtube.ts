/**
 * YouTube Data API v3 and YouTube Analytics API v2 emulator, built from the documented request and response shapes on
 * developers.google.com/youtube (read 2026-12-19; see src/providers/youtube/adapter.ts SOURCES). It implements only
 * what the adapter uses and the documentation describes:
 * - Resumable upload: POST /upload/youtube/v3/videos?uploadType=resumable&part=... with X-Upload-Content-Length and
 *   X-Upload-Content-Type answers 200 with a Location session URI; PUT of the bytes to that URI answers 201 Created
 *   with the video resource; an empty PUT whose Content-Range asks for the status ("bytes", asterisk, "/N") reports
 *   progress (308 Resume Incomplete, Range header) or repeats the finished response; an unknown session is 404. Omitted privacyStatus
 *   defaults to public, as documented.
 * - videos.list (id up to 50; processingDetails owner-only; liveStreamingDetails only for a video that is an upcoming,
 *   live or completed broadcast; snippet.liveBroadcastContent live, none or upcoming), videos.update (part=snippet:
 *   title and categoryId required, omitted description and tags cleared), thumbnails.set (image/jpeg, image/png,
 *   application/octet-stream; 4 bytes to 50 MiB).
 * - search.list (type=video; channelId; forMine for the authorized user's own videos; eventType completed | live |
 *   upcoming). As the errors page documents, video filters (the parameters that need type=video, eventType among
 *   them) without type=video are 400 badRequest, as is forMine=true with channelId, regionCode, publishedAfter,
 *   publishedBefore, topicId or a video filter; forMine without a user's authorization is 403 forbidden, and for a
 *   user without a channel 400 failedPrecondition.
 * - channels.list (mine or id up to 50; hidden subscriber counts only for the owner), playlistItems.list for uploads
 *   playlists (maxResults 0–50, default 5).
 * - commentThreads.list (allThreadsRelatedToChannelId | videoId | id; at most 5 replies per thread; API key allowed
 *   for published threads), comments.list (id | parentId), comments.insert (replies to top-level comments only).
 * - YouTube Analytics GET /v2/reports: ids=channel==MINE, no dimension (totals), dimension day, or
 *   elapsedVideoTimeRatio (one video id; 100 points); rows omitted when there is no data.
 * - Quota: search.list and videos.insert in their own buckets (100 calls a day), everything else 10,000 units a day,
 *   reset at midnight Pacific Time; 403 quotaExceeded when used up. 403 rateLimitExceeded per minute, 400
 *   uploadLimitExceeded for the channel's daily uploads, 401 authError for unknown credentials, 403
 *   insufficientPermissions for tokens without the scope.
 * - "Accepted but not public": `lockUploadsPrivate` stores new uploads as private whatever was requested (the
 *   2020-07-28 restriction on unverified projects, lifted 2026-11-02, and any creator-setting lock); `uploadOutcome`
 *   sets processing to still running, failed or rejected; `newReplyModeration` holds new replies for review.
 *
 * Binary bodies: the router hands emulators a string; a Uint8Array body arrives as comma-separated byte values,
 * which `byteCount` decodes.
 */
import { bearer, json, type EmulatedRequest, type EmulatedResponse } from "./router";

export type Privacy = "public" | "unlisted" | "private";
export type UploadStatus = "uploaded" | "processed" | "failed" | "rejected" | "deleted";

export interface YoutubeDailyRow {
  day: string; // YYYY-MM-DD, Pacific
  views: number;
  likes?: number;
  comments?: number;
  shares?: number;
  minutes?: number;
}

export interface YoutubeVideoRecord {
  id: string;
  channelId: string;
  title: string;
  description: string;
  tags: string[];
  categoryId: string;
  defaultLanguage: string | null;
  publishedAt: string;
  privacyStatus: Privacy;
  uploadStatus: UploadStatus;
  failureReason: string | null;
  rejectionReason: string | null;
  processingStatus: "processing" | "succeeded" | "failed" | "terminated";
  durationSeconds: number;
  views: number;
  likes: number;
  comments: number;
  hasPaidProductPlacement: boolean | null;
  selfDeclaredMadeForKids: boolean | null;
  containsSyntheticMedia: boolean | null;
  commentsDisabled: boolean;
  thumbnailVersion: number;
  daily: YoutubeDailyRow[];
  /** Audience retention, 100 points (elapsedVideoTimeRatio 0.01–1.0), or null when Analytics has none. */
  retention: Array<{ ratio: number; audienceWatchRatio: number; relativeRetentionPerformance: number }> | null;
  /** snippet.liveBroadcastContent: a video resource reports live, none or upcoming (default none). */
  liveBroadcastContent?: "none" | "upcoming" | "live";
  /** liveStreamingDetails, present only for an upcoming, live or completed broadcast (null otherwise). */
  liveStreamingDetails?: YoutubeLiveStreamingDetails | null;
}

/** ISO 8601 times; a field that is null or absent is omitted from the response. */
export interface YoutubeLiveStreamingDetails {
  scheduledStartTime?: string | null;
  scheduledEndTime?: string | null;
  actualStartTime?: string | null;
  actualEndTime?: string | null;
}

export interface YoutubeChannelRecord {
  id: string;
  title: string;
  subscribers: number;
  hiddenSubscriberCount: boolean;
  uploadsPlaylistId: string;
  /** snippet.description, snippet.country and snippet.customUrl as the channel owner set them (optional). */
  description?: string;
  country?: string | null;
  customUrl?: string | null;
}

export interface YoutubeCommentRecord {
  id: string;
  videoId: string;
  channelId: string; // the video's channel
  parentId: string | null;
  authorChannelId: string;
  authorDisplayName: string;
  textOriginal: string;
  publishedAt: string;
  updatedAt: string;
  likeCount: number;
  moderationStatus: "published" | "heldForReview" | "rejected";
  canReply: boolean;
}

interface UploadSession {
  id: string;
  channelId: string;
  parts: string[];
  resource: any;
  declaredLength: number;
  contentType: string;
  received: number;
  videoId: string | null;
  response: unknown;
}

export interface YoutubeEmulator {
  host: string;
  analyticsHost: string;
  handle: (req: EmulatedRequest) => EmulatedResponse;
  channels: Map<string, YoutubeChannelRecord>;
  videos: Map<string, YoutubeVideoRecord>;
  comments: Map<string, YoutubeCommentRecord>;
  sessions: Map<string, UploadSession>;
  /** OAuth access token -> channel id of the authorizing account. */
  tokens: Map<string, string>;
  /** Project API keys (signed-out, public data only). */
  apiKeys: Set<string>;
  /** Tokens granted without the write scopes (writes answer 403 insufficientPermissions). */
  readOnlyTokens: Set<string>;
  /** Tokens granted without yt-analytics.readonly (reports answer 403 insufficientPermissions). */
  noAnalyticsTokens: Set<string>;
  quota: { unitsPerDay: number; searchCallsPerDay: number; uploadCallsPerDay: number };
  /** Units and calls used today (Pacific day). */
  usage(): { units: number; search: number; upload: number };
  requestsPerMinute: number;
  uploadsPerChannelPerDay: number;
  lockUploadsPrivate: boolean;
  uploadOutcome: "processed" | "uploaded" | "failed" | "rejected";
  newReplyModeration: YoutubeCommentRecord["moderationStatus"];
  /** Channels without permission to set custom thumbnails (403 forbidden). */
  noCustomThumbnails: Set<string>;
  addChannel(c: Partial<YoutubeChannelRecord> & { id: string; title: string }): YoutubeChannelRecord;
  seedVideo(v: Partial<YoutubeVideoRecord> & { channelId: string; title: string }): YoutubeVideoRecord;
  seedComment(c: Partial<YoutubeCommentRecord> & { videoId: string; authorChannelId: string; textOriginal: string }): YoutubeCommentRecord;
}

const PT = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" });
export const pacificDay = (d: Date) => PT.format(d); // en-CA formats as YYYY-MM-DD

const CATEGORIES = new Set(["1", "2", "10", "15", "17", "19", "20", "22", "23", "24", "25", "26", "27", "28", "29"]);
const RETENTION_METRICS = new Set(["audienceWatchRatio", "relativeRetentionPerformance", "startedWatching", "stoppedWatching", "totalSegmentImpressions"]);
const BASIC_METRICS = new Set(["views", "likes", "comments", "shares", "estimatedMinutesWatched", "averageViewDuration"]);
/** search.list parameters that need type=video (revision history, 2013-12-05); the errors page calls them video filters. */
const VIDEO_FILTERS = ["eventType", "videoCaption", "videoCategoryId", "videoDefinition", "videoDimension", "videoDuration", "videoEmbeddable", "videoLicense", "videoSyndicated", "videoType"];
/** Parameters the errors page lists as not combinable with forMine=true (besides the video filters). */
const NOT_WITH_FOR_MINE = ["channelId", "regionCode", "publishedAfter", "publishedBefore", "topicId"];

const DOMAIN: Record<string, string> = { quotaExceeded: "youtube.quota", rateLimitExceeded: "youtube.quota", authError: "global", insufficientPermissions: "global" };
/** Google error body; the adapter reads error.errors[0].reason. Domains other than "global" are not documented. */
const gerr = (code: number, reason: string, message: string, headers: Record<string, string> = {}): EmulatedResponse =>
  json(code, { error: { code, message, errors: [{ message, domain: DOMAIN[reason] ?? "youtube.api", reason }] } }, headers);

/** Bytes in a body the router stringified: a Uint8Array arrives as comma-separated byte values. */
export function byteCount(raw: string | null): number {
  if (!raw) return 0;
  if (/^\d{1,3}(,\d{1,3})+$/.test(raw)) return raw.split(",").length;
  return Buffer.byteLength(raw, "utf8");
}

const iso8601 = (s: number) => `PT${Math.floor(s / 3600) ? `${Math.floor(s / 3600)}H` : ""}${Math.floor((s % 3600) / 60) ? `${Math.floor((s % 3600) / 60)}M` : ""}${s % 60 || s === 0 ? `${s % 60}S` : ""}`;
const page = <T>(rows: T[], token: string | null, size: number): { rows: T[]; next: string | undefined } => {
  const offset = token ? Number(Buffer.from(token, "base64url").toString()) || 0 : 0;
  return { rows: rows.slice(offset, offset + size), next: offset + size < rows.length ? Buffer.from(String(offset + size)).toString("base64url") : undefined };
};

export function createYoutubeEmulator(opts: { now: () => Date; host?: string; analyticsHost?: string }): YoutubeEmulator {
  const host = opts.host ?? "youtube.emulator.local";
  const analyticsHost = opts.analyticsHost ?? "youtubeanalytics.emulator.local";
  const channels = new Map<string, YoutubeChannelRecord>();
  const videos = new Map<string, YoutubeVideoRecord>();
  const comments = new Map<string, YoutubeCommentRecord>();
  const sessions = new Map<string, UploadSession>();
  const used = new Map<string, number>();
  const minute = new Map<string, number>();
  const uploadsToday = new Map<string, number>();
  let seq = 0;
  const nextId = (prefix: string, len: number) => `${prefix}${(++seq).toString(36).padStart(len - prefix.length, "0")}`;

  const emu: YoutubeEmulator = {
    host, analyticsHost, channels, videos, comments, sessions,
    tokens: new Map(), apiKeys: new Set(), readOnlyTokens: new Set(), noAnalyticsTokens: new Set(),
    quota: { unitsPerDay: 10_000, searchCallsPerDay: 100, uploadCallsPerDay: 100 },
    usage: () => {
      const day = pacificDay(opts.now());
      return { units: used.get(`units:${day}`) ?? 0, search: used.get(`search:${day}`) ?? 0, upload: used.get(`upload:${day}`) ?? 0 };
    },
    requestsPerMinute: Number.POSITIVE_INFINITY,
    uploadsPerChannelPerDay: Number.POSITIVE_INFINITY,
    lockUploadsPrivate: false,
    uploadOutcome: "processed",
    newReplyModeration: "published",
    noCustomThumbnails: new Set(),
    addChannel(c) {
      const rec: YoutubeChannelRecord = { subscribers: 0, hiddenSubscriberCount: false, uploadsPlaylistId: `UU${c.id.slice(2)}`, ...c };
      channels.set(rec.id, rec);
      return rec;
    },
    seedVideo(v) {
      const rec: YoutubeVideoRecord = {
        id: v.id ?? nextId("v", 11), channelId: v.channelId, title: v.title, description: v.description ?? "", tags: v.tags ?? [], categoryId: v.categoryId ?? "22", defaultLanguage: v.defaultLanguage ?? null,
        publishedAt: v.publishedAt ?? opts.now().toISOString(), privacyStatus: v.privacyStatus ?? "public", uploadStatus: v.uploadStatus ?? "processed", failureReason: v.failureReason ?? null, rejectionReason: v.rejectionReason ?? null,
        processingStatus: v.processingStatus ?? "succeeded", durationSeconds: v.durationSeconds ?? 300, views: v.views ?? 0, likes: v.likes ?? 0, comments: v.comments ?? 0,
        hasPaidProductPlacement: v.hasPaidProductPlacement ?? null, selfDeclaredMadeForKids: v.selfDeclaredMadeForKids ?? false, containsSyntheticMedia: v.containsSyntheticMedia ?? null, commentsDisabled: v.commentsDisabled ?? false,
        thumbnailVersion: v.thumbnailVersion ?? 0, daily: v.daily ?? [], retention: v.retention ?? null,
        liveBroadcastContent: v.liveBroadcastContent ?? "none", liveStreamingDetails: v.liveStreamingDetails ?? null,
      };
      videos.set(rec.id, rec);
      return rec;
    },
    seedComment(c) {
      const video = videos.get(c.videoId);
      const parent = c.parentId ? comments.get(c.parentId) : null;
      const at = c.publishedAt ?? opts.now().toISOString();
      const rec: YoutubeCommentRecord = {
        id: c.id ?? (parent ? `${parent.id}.${nextId("r", 22)}` : nextId("Ug", 26)), videoId: c.videoId, channelId: c.channelId ?? video?.channelId ?? "", parentId: c.parentId ?? null,
        authorChannelId: c.authorChannelId, authorDisplayName: c.authorDisplayName ?? channels.get(c.authorChannelId)?.title ?? c.authorChannelId, textOriginal: c.textOriginal,
        publishedAt: at, updatedAt: c.updatedAt ?? at, likeCount: c.likeCount ?? 0, moderationStatus: c.moderationStatus ?? "published", canReply: c.canReply ?? true,
      };
      comments.set(rec.id, rec);
      return rec;
    },
    handle: (req) => (req.url.host === analyticsHost ? analytics(req) : data(req)),
  };

  type Who = { kind: "user"; channelId: string; token: string } | { kind: "key" };
  function auth(req: EmulatedRequest): Who | EmulatedResponse {
    const t = bearer(req);
    if (t) {
      const ch = emu.tokens.get(t);
      return ch ? { kind: "user", channelId: ch, token: t } : gerr(401, "authError", "Invalid Credentials");
    }
    const key = req.url.searchParams.get("key");
    if (key && emu.apiKeys.has(key)) return { kind: "key" };
    return gerr(401, "authError", "The request isn't properly authorized or provides invalid credentials.");
  }

  /** Charge a call to its bucket; 403 quotaExceeded once the day's allocation is used up. */
  function charge(bucket: "units" | "search" | "upload", amount: number): EmulatedResponse | null {
    const now = opts.now();
    const m = `m:${Math.floor(now.getTime() / 60_000)}`;
    minute.set(m, (minute.get(m) ?? 0) + 1);
    if ((minute.get(m) ?? 0) > emu.requestsPerMinute) return gerr(403, "rateLimitExceeded", "The request rate limit has been exceeded. Wait and retry the request.");
    const key = `${bucket}:${pacificDay(now)}`;
    const limit = bucket === "units" ? emu.quota.unitsPerDay : bucket === "search" ? emu.quota.searchCallsPerDay : emu.quota.uploadCallsPerDay;
    const after = (used.get(key) ?? 0) + amount;
    if (after > limit) return gerr(403, "quotaExceeded", "The request cannot be completed because you have exceeded your quota.");
    used.set(key, after);
    return null;
  }

  const owner = (who: Who, channelId: string) => who.kind === "user" && who.channelId === channelId;
  const publicVideo = (v: YoutubeVideoRecord) => (v.privacyStatus === "public" || v.privacyStatus === "unlisted") && v.uploadStatus === "processed";
  const thumbs = (v: YoutubeVideoRecord) => {
    const q = v.thumbnailVersion ? `?v=${v.thumbnailVersion}` : "";
    return { default: { url: `https://i.ytimg.com/vi/${v.id}/default.jpg${q}`, width: 120, height: 90 }, medium: { url: `https://i.ytimg.com/vi/${v.id}/mqdefault.jpg${q}`, width: 320, height: 180 }, high: { url: `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg${q}`, width: 480, height: 360 } };
  };

  function renderVideo(v: YoutubeVideoRecord, parts: Set<string>, who: Who): Record<string, unknown> {
    const out: Record<string, unknown> = { kind: "youtube#video", etag: `e${v.id}${v.thumbnailVersion}`, id: v.id };
    if (parts.has("snippet")) out.snippet = { publishedAt: v.publishedAt, channelId: v.channelId, title: v.title, description: v.description, thumbnails: thumbs(v), channelTitle: channels.get(v.channelId)?.title ?? "", ...(v.tags.length ? { tags: v.tags } : {}), categoryId: v.categoryId, liveBroadcastContent: v.liveBroadcastContent ?? "none", ...(v.defaultLanguage ? { defaultLanguage: v.defaultLanguage } : {}) };
    if (parts.has("statistics")) out.statistics = { viewCount: String(v.views), likeCount: String(v.likes), favoriteCount: "0", commentCount: String(v.comments) };
    if (parts.has("status")) {
      out.status = {
        uploadStatus: v.uploadStatus, ...(v.uploadStatus === "failed" && v.failureReason ? { failureReason: v.failureReason } : {}), ...(v.uploadStatus === "rejected" && v.rejectionReason ? { rejectionReason: v.rejectionReason } : {}),
        privacyStatus: v.privacyStatus, license: "youtube", embeddable: true, publicStatsViewable: true, madeForKids: !!v.selfDeclaredMadeForKids,
        // Returned only when the channel owner authorized the request.
        ...(owner(who, v.channelId) && v.selfDeclaredMadeForKids !== null ? { selfDeclaredMadeForKids: v.selfDeclaredMadeForKids } : {}),
      };
    }
    if (parts.has("contentDetails")) out.contentDetails = { duration: iso8601(v.durationSeconds), dimension: "2d", definition: "hd", caption: "false", licensedContent: false, projection: "rectangular" };
    if (parts.has("processingDetails")) out.processingDetails = { processingStatus: v.processingStatus };
    if (parts.has("paidProductPlacementDetails")) out.paidProductPlacementDetails = v.hasPaidProductPlacement === null ? {} : { hasPaidProductPlacement: v.hasPaidProductPlacement };
    if (parts.has("liveStreamingDetails") && v.liveStreamingDetails) out.liveStreamingDetails = Object.fromEntries(Object.entries(v.liveStreamingDetails).filter(([, t]) => typeof t === "string" && t));
    return out;
  }

  function renderComment(c: YoutubeCommentRecord, format: string): Record<string, unknown> {
    const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    return {
      kind: "youtube#comment", etag: `c${c.id}`, id: c.id,
      snippet: {
        channelId: c.channelId, videoId: c.videoId, textDisplay: format === "plainText" ? c.textOriginal : esc(c.textOriginal), textOriginal: c.textOriginal, ...(c.parentId ? { parentId: c.parentId } : {}),
        authorDisplayName: c.authorDisplayName, authorProfileImageUrl: "", authorChannelUrl: `http://www.youtube.com/channel/${c.authorChannelId}`, authorChannelId: { value: c.authorChannelId },
        canRate: true, viewerRating: "none", likeCount: c.likeCount, ...(c.moderationStatus !== "published" ? { moderationStatus: c.moderationStatus } : {}), publishedAt: c.publishedAt, updatedAt: c.updatedAt,
      },
    };
  }

  function validateMetadata(snippet: any, status: any, forUpdate: boolean): EmulatedResponse | null {
    if (snippet) {
      if (forUpdate && (typeof snippet.title !== "string" || !snippet.title.trim())) return gerr(400, "invalidTitle", "The request metadata specifies an invalid or empty video title.");
      if (typeof snippet.title === "string" && ([...snippet.title].length > 100 || /[<>]/.test(snippet.title) || (!forUpdate && !snippet.title.trim()))) return gerr(400, "invalidTitle", "The request metadata specifies an invalid or empty video title.");
      if (typeof snippet.description === "string" && ([...snippet.description].length > 5_000 || /[<>]/.test(snippet.description))) return gerr(400, "invalidVideoMetadata", "The request metadata is invalid.");
      if (snippet.tags !== undefined) {
        const tags = Array.isArray(snippet.tags) ? snippet.tags.map(String) : null;
        const len = tags ? tags.reduce((n: number, t: string) => n + t.length + (/\s/.test(t) ? 2 : 0), 0) + Math.max(0, tags.length - 1) : Infinity;
        if (len > 500) return gerr(400, "invalidTags", "The request metadata specifies invalid video keywords.");
      }
      if (forUpdate && !snippet.categoryId) return gerr(400, "invalidCategoryId", "The snippet.categoryId property is missing or specifies an invalid category ID.");
      if (snippet.categoryId !== undefined && !CATEGORIES.has(String(snippet.categoryId))) return gerr(400, "invalidCategoryId", "The snippet.categoryId property specifies an invalid category ID.");
    }
    if (status?.privacyStatus !== undefined && !["public", "unlisted", "private"].includes(status.privacyStatus)) return gerr(400, "invalidVideoMetadata", "The request metadata is invalid.");
    return null;
  }

  // ----------------------------------------------------------------------------------------------
  function data(req: EmulatedRequest): EmulatedResponse {
    const who = auth(req);
    if ("status" in who) return who;
    const path = req.url.pathname;
    const sp = req.url.searchParams;
    const parts = new Set((sp.get("part") ?? "").split(",").filter(Boolean));
    const user = who.kind === "user" ? who : null;
    const writeScope = () => (user && emu.readOnlyTokens.has(user.token) ? gerr(403, "insufficientPermissions", "Request had insufficient authentication scopes.") : null);

    // Resumable upload, step 1.
    if (req.method === "POST" && path === "/upload/youtube/v3/videos") {
      if (!user) return gerr(401, "authError", "Login required.");
      const q = charge("upload", 1);
      if (q) return q;
      const denied = writeScope();
      if (denied) return denied;
      if (sp.get("uploadType") !== "resumable") return gerr(400, "badRequest", "This emulator implements uploadType=resumable only.");
      if (!parts.size) return gerr(400, "badRequest", "The part parameter is required.");
      for (const p of parts) if (["fileDetails", "processingDetails", "suggestions", "topicDetails"].includes(p)) return gerr(400, "unexpectedPart", `The part ${p} cannot be used with videos.insert.`);
      if (!channels.has(user.channelId)) return gerr(401, "youtubeSignupRequired", "The user has an unlinked Google Account.");
      const declared = Number(req.headers.get("x-upload-content-length"));
      const ctype = req.headers.get("x-upload-content-type") ?? "";
      if (!Number.isInteger(declared) || declared <= 0) return gerr(400, "badRequest", "X-Upload-Content-Length is required.");
      if (!/^video\/[\w.+-]+$/i.test(ctype) && !/^application\/octet-stream$/i.test(ctype)) return gerr(400, "badRequest", "X-Upload-Content-Type must be video/* or application/octet-stream.");
      const day = `${user.channelId}:${pacificDay(opts.now())}`;
      if ((uploadsToday.get(day) ?? 0) >= emu.uploadsPerChannelPerDay) return gerr(400, "uploadLimitExceeded", "The channel's daily video upload limit has been reached.");
      const body = req.body ?? {};
      const bad = validateMetadata(body.snippet, body.status, false);
      if (bad) return bad;
      const id = nextId("s", 16);
      sessions.set(id, { id, channelId: user.channelId, parts: [...parts], resource: body, declaredLength: declared, contentType: ctype, received: 0, videoId: null, response: null });
      return { status: 200, headers: { location: `https://${host}/upload/youtube/v3/videos?uploadType=resumable&upload_id=${id}&part=${[...parts].join(",")}`, "content-length": "0" } };
    }

    // Resumable upload, step 2 (bytes) and status checks.
    if (req.method === "PUT" && path === "/upload/youtube/v3/videos") {
      if (!user) return gerr(401, "authError", "Login required.");
      const s = sessions.get(sp.get("upload_id") ?? "");
      if (!s) return gerr(404, "notFound", "Upload session not found or expired.");
      if (s.channelId !== user.channelId) return gerr(403, "forbidden", "The request is not properly authorized to upload videos");
      if (s.videoId) return json(201, s.response);
      const range = req.headers.get("content-range") ?? "";
      const n = byteCount(req.rawBody);
      if (/^bytes \*\/\d+$/.test(range) && n === 0) return { status: 308, headers: s.received ? { range: `bytes=0-${s.received - 1}` } : {} };
      if (n < s.declaredLength) {
        s.received = n;
        return { status: 308, headers: n ? { range: `bytes=0-${n - 1}` } : {} };
      }
      if (n > s.declaredLength) return gerr(400, "badRequest", "More bytes than X-Upload-Content-Length.");
      const sn = s.resource.snippet ?? {};
      const st = s.resource.status ?? {};
      const outcome = emu.uploadOutcome;
      const rec = emu.seedVideo({
        channelId: s.channelId, title: typeof sn.title === "string" && sn.title ? sn.title : "unknown", description: sn.description ?? "", tags: Array.isArray(sn.tags) ? sn.tags.filter((t: string) => t.length > 1 && t.length <= 100).filter((t: string, i: number, a: string[]) => a.indexOf(t) === i) : [],
        categoryId: sn.categoryId ?? "22", defaultLanguage: sn.defaultLanguage ?? null, privacyStatus: emu.lockUploadsPrivate ? "private" : (st.privacyStatus ?? "public"),
        uploadStatus: outcome, failureReason: outcome === "failed" ? "conversion" : null, rejectionReason: outcome === "rejected" ? "duplicate" : null,
        processingStatus: outcome === "processed" ? "succeeded" : outcome === "uploaded" ? "processing" : outcome === "failed" ? "failed" : "terminated",
        selfDeclaredMadeForKids: typeof st.selfDeclaredMadeForKids === "boolean" ? st.selfDeclaredMadeForKids : null, containsSyntheticMedia: typeof st.containsSyntheticMedia === "boolean" ? st.containsSyntheticMedia : null,
        hasPaidProductPlacement: typeof s.resource.paidProductPlacementDetails?.hasPaidProductPlacement === "boolean" ? s.resource.paidProductPlacementDetails.hasPaidProductPlacement : null,
        durationSeconds: 0,
      });
      const day = `${s.channelId}:${pacificDay(opts.now())}`;
      uploadsToday.set(day, (uploadsToday.get(day) ?? 0) + 1);
      s.videoId = rec.id;
      const out = renderVideo({ ...rec, uploadStatus: "uploaded" }, new Set([...s.parts, "id"]), who) as any;
      if (out.status && rec.containsSyntheticMedia !== null) out.status.containsSyntheticMedia = rec.containsSyntheticMedia; // echoed in write responses
      s.response = out;
      return json(201, out);
    }

    if (req.method === "GET" && path === "/youtube/v3/videos") {
      const q = charge("units", 1);
      if (q) return q;
      if (!parts.size) return gerr(400, "badRequest", "The part parameter is required.");
      if (!sp.has("id")) return gerr(400, "badRequest", "This emulator implements the id filter only.");
      const ids = (sp.get("id") ?? "").split(",").filter(Boolean);
      if (ids.length > 50) return gerr(400, "badRequest", "At most 50 video ids.");
      const recs = ids.map((id) => videos.get(id)).filter((v): v is YoutubeVideoRecord => !!v && v.uploadStatus !== "deleted").filter((v) => owner(who, v.channelId) || publicVideo(v));
      if (parts.has("processingDetails") && recs.some((v) => !owner(who, v.channelId))) return gerr(403, "forbidden", "The request is not properly authorized to access video file or processing information.");
      return json(200, { kind: "youtube#videoListResponse", etag: "e", items: recs.map((v) => renderVideo(v, parts, who)), pageInfo: { totalResults: recs.length, resultsPerPage: recs.length } });
    }

    if (req.method === "PUT" && path === "/youtube/v3/videos") {
      if (!user) return gerr(401, "authError", "Login required.");
      const q = charge("units", 50);
      if (q) return q;
      const denied = writeScope();
      if (denied) return denied;
      if (!parts.size) return gerr(400, "badRequest", "The part parameter is required.");
      if ([...parts].some((p) => p !== "snippet")) return gerr(400, "badRequest", "This emulator implements part=snippet only.");
      const b = req.body ?? {};
      const v = videos.get(String(b.id ?? ""));
      if (!v || v.uploadStatus === "deleted") return gerr(404, "videoNotFound", "The video that you are trying to update can't be found.");
      if (v.channelId !== user.channelId) return gerr(403, "forbidden", "Access forbidden. The request isn't properly authorized to update this video.");
      const bad = validateMetadata(b.snippet ?? {}, undefined, true);
      if (bad) return bad;
      v.title = b.snippet.title;
      v.description = typeof b.snippet.description === "string" ? b.snippet.description : ""; // omitted is cleared
      v.tags = Array.isArray(b.snippet.tags) ? b.snippet.tags.map(String) : []; // omitted is cleared
      v.categoryId = String(b.snippet.categoryId);
      if (typeof b.snippet.defaultLanguage === "string") v.defaultLanguage = b.snippet.defaultLanguage;
      return json(200, renderVideo(v, new Set(["snippet"]), who));
    }

    if (req.method === "POST" && path === "/upload/youtube/v3/thumbnails/set") {
      if (!user) return gerr(401, "authError", "Login required.");
      const q = charge("units", 50);
      if (q) return q;
      const denied = writeScope();
      if (denied) return denied;
      const v = videos.get(sp.get("videoId") ?? "");
      if (!v || v.uploadStatus === "deleted") return gerr(404, "videoNotFound", "The video that you are trying to insert a thumbnail image for can't be found.");
      if (v.channelId !== user.channelId || emu.noCustomThumbnails.has(v.channelId)) return gerr(403, "forbidden", "The authenticated user doesn't have permission to upload and set custom video thumbnails.");
      const ctype = (req.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
      const n = byteCount(req.rawBody);
      if (!["image/jpeg", "image/png", "application/octet-stream"].includes(ctype) || n < 4) return gerr(400, "invalidImage", "The provided image content is invalid.");
      if (n > 50 * 1024 * 1024) return gerr(413, "uploadTooLarge", "The uploaded thumbnail image exceeds the 50 MiB maximum upload limit.");
      v.thumbnailVersion++;
      return json(200, { kind: "youtube#thumbnailSetResponse", etag: `t${v.id}${v.thumbnailVersion}`, items: [thumbs(v)] });
    }

    if (req.method === "GET" && path === "/youtube/v3/search") {
      const q = charge("search", 1);
      if (q) return q;
      if (!parts.has("snippet")) return gerr(400, "badRequest", "Set part to snippet.");
      const invalid = () => gerr(400, "badRequest", "The request contains an invalid parameter value or filter combination.");
      const max = sp.has("maxResults") ? Number(sp.get("maxResults")) : 5;
      if (!Number.isInteger(max) || max < 0 || max > 50) return invalid();
      const type = sp.get("type");
      const videoFilters = VIDEO_FILTERS.filter((f) => sp.has(f));
      if (videoFilters.length && type !== "video") return invalid();
      const forMine = sp.get("forMine") === "true";
      if (forMine) {
        if (!user) return gerr(403, "forbidden", "The request isn't properly authorized for forMine=true.");
        if (videoFilters.length || NOT_WITH_FOR_MINE.some((f) => sp.has(f))) return invalid();
        if (!channels.has(user.channelId)) return gerr(400, "failedPrecondition", "The authenticated user doesn't have an associated YouTube channel for forMine=true.");
      }
      const mine = forMine && user ? user.channelId : null;
      const eventType = sp.get("eventType");
      if (eventType !== null && !["completed", "live", "upcoming"].includes(eventType)) return gerr(400, "badRequest", "This emulator implements eventType completed, live and upcoming only.");
      // A completed broadcast keeps its liveStreamingDetails and reports liveBroadcastContent none.
      const broadcast = (v: YoutubeVideoRecord) => eventType === null || (eventType === "completed" ? !!v.liveStreamingDetails && (v.liveBroadcastContent ?? "none") === "none" : v.liveBroadcastContent === eventType);
      const channelId = sp.get("channelId");
      const visible = (v: YoutubeVideoRecord) => (mine !== null ? v.channelId === mine && v.uploadStatus !== "deleted" : v.privacyStatus === "public" && v.uploadStatus === "processed");
      const words = (sp.get("q") ?? "").toLowerCase().split(/\s+/).filter(Boolean);
      const after = sp.get("publishedAfter") ? Date.parse(sp.get("publishedAfter")!) : null;
      let rows = type && !type.split(",").includes("video") ? [] : [...videos.values()].filter((v) => visible(v) && (channelId === null || v.channelId === channelId) && broadcast(v) && words.every((w) => `${v.title} ${v.description}`.toLowerCase().includes(w)) && (after === null || Date.parse(v.publishedAt) > after));
      const order = sp.get("order") ?? "relevance";
      rows = rows.sort((a, b) => (order === "date" ? Date.parse(b.publishedAt) - Date.parse(a.publishedAt) : b.views - a.views || a.id.localeCompare(b.id)));
      const pg = page(rows, sp.get("pageToken"), max);
      return json(200, {
        kind: "youtube#searchListResponse", etag: "e", ...(pg.next ? { nextPageToken: pg.next } : {}), regionCode: sp.get("regionCode") ?? "US", pageInfo: { totalResults: rows.length, resultsPerPage: max },
        items: pg.rows.map((v) => ({ kind: "youtube#searchResult", etag: `s${v.id}`, id: { kind: "youtube#video", videoId: v.id }, snippet: { publishedAt: v.publishedAt, channelId: v.channelId, title: v.title, description: v.description, thumbnails: thumbs(v), channelTitle: channels.get(v.channelId)?.title ?? "", liveBroadcastContent: v.liveBroadcastContent ?? "none", publishTime: v.publishedAt } })),
      });
    }

    if (req.method === "GET" && path === "/youtube/v3/channels") {
      const q = charge("units", 1);
      if (q) return q;
      if (!parts.size) return gerr(400, "badRequest", "The part parameter is required.");
      const filters = ["mine", "id", "forHandle", "forUsername", "managedByMe"].filter((f) => sp.has(f));
      if (filters.length !== 1) return gerr(400, "badRequest", "Specify exactly one of forHandle, forUsername, id, managedByMe or mine.");
      let recs: YoutubeChannelRecord[];
      if (sp.has("mine")) {
        if (!user) return gerr(401, "authorizationRequired", "The request uses the mine parameter but is not properly authorized.");
        recs = channels.has(user.channelId) ? [channels.get(user.channelId)!] : [];
      } else if (sp.has("id")) {
        const ids = (sp.get("id") ?? "").split(",").filter(Boolean);
        if (ids.length > 50) return gerr(400, "badRequest", "At most 50 channel ids.");
        recs = ids.map((id) => channels.get(id)).filter((c): c is YoutubeChannelRecord => !!c);
      } else return gerr(400, "badRequest", "This emulator implements mine and id only.");
      const items = recs.map((c) => {
        const own = owner(who, c.id);
        const out: Record<string, unknown> = { kind: "youtube#channel", etag: `ch${c.id}`, id: c.id };
        if (parts.has("snippet")) out.snippet = { title: c.title, description: c.description ?? "", publishedAt: "2015-01-01T00:00:00Z", ...(c.customUrl ? { customUrl: c.customUrl } : {}), ...(c.country ? { country: c.country } : {}) };
        if (parts.has("statistics")) out.statistics = { viewCount: String([...videos.values()].filter((v) => v.channelId === c.id).reduce((n, v) => n + v.views, 0)), ...(!c.hiddenSubscriberCount || own ? { subscriberCount: String(c.subscribers) } : {}), hiddenSubscriberCount: c.hiddenSubscriberCount, videoCount: String([...videos.values()].filter((v) => v.channelId === c.id && v.privacyStatus === "public").length) };
        if (parts.has("contentDetails")) out.contentDetails = { relatedPlaylists: { likes: "", uploads: c.uploadsPlaylistId } };
        return out;
      });
      return json(200, { kind: "youtube#channelListResponse", etag: "e", pageInfo: { totalResults: items.length, resultsPerPage: items.length }, items });
    }

    if (req.method === "GET" && path === "/youtube/v3/playlistItems") {
      const q = charge("units", 1);
      if (q) return q;
      if (!parts.size) return gerr(400, "badRequest", "The part parameter is required.");
      const ch = [...channels.values()].find((c) => c.uploadsPlaylistId === sp.get("playlistId"));
      if (!ch) return gerr(404, "playlistNotFound", "The playlist identified with the request's playlistId parameter cannot be found.");
      const max = sp.has("maxResults") ? Number(sp.get("maxResults")) : 5;
      if (!Number.isInteger(max) || max < 0 || max > 50) return gerr(400, "badRequest", "maxResults must be 0 to 50.");
      const rows = [...videos.values()].filter((v) => v.channelId === ch.id && v.uploadStatus !== "deleted" && (owner(who, ch.id) || v.privacyStatus === "public")).sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
      const pg = page(rows, sp.get("pageToken"), max);
      return json(200, {
        kind: "youtube#playlistItemListResponse", etag: "e", ...(pg.next ? { nextPageToken: pg.next } : {}), pageInfo: { totalResults: rows.length, resultsPerPage: max },
        items: pg.rows.map((v, i) => ({
          kind: "youtube#playlistItem", etag: `p${v.id}`, id: `PL${v.id}`,
          ...(parts.has("snippet") ? { snippet: { publishedAt: v.publishedAt, channelId: ch.id, title: v.title, description: v.description, thumbnails: thumbs(v), channelTitle: ch.title, playlistId: ch.uploadsPlaylistId, position: i, resourceId: { kind: "youtube#video", videoId: v.id } } } : {}),
          ...(parts.has("contentDetails") ? { contentDetails: { videoId: v.id, videoPublishedAt: v.publishedAt } } : {}),
          ...(parts.has("status") ? { status: { privacyStatus: v.privacyStatus } } : {}),
        })),
      });
    }

    if (req.method === "GET" && path === "/youtube/v3/commentThreads") {
      const q = charge("units", 1);
      if (q) return q;
      if (!parts.size) return gerr(400, "badRequest", "The part parameter is required.");
      const filters = ["allThreadsRelatedToChannelId", "id", "postId", "videoId"].filter((f) => sp.has(f));
      if (filters.length !== 1) return gerr(400, "badRequest", "Specify exactly one of allThreadsRelatedToChannelId, id, postId or videoId.");
      const order = sp.get("order") ?? "time";
      if (order === "relevance" && (sp.has("allThreadsRelatedToChannelId") || sp.has("searchTerms"))) return gerr(400, "processingFailure", "The API server failed to process the request.");
      const moderation = sp.get("moderationStatus") ?? "published";
      if (moderation !== "published" && !user) return gerr(401, "authError", "Login required.");
      const format = sp.get("textFormat") ?? "html";
      const videoVisible = (id: string) => {
        const v = videos.get(id);
        return !!v && (owner(who, v.channelId) || publicVideo(v));
      };
      let tops = [...comments.values()].filter((c) => !c.parentId && c.moderationStatus === moderation && videoVisible(c.videoId));
      if (sp.has("allThreadsRelatedToChannelId")) {
        const cid = sp.get("allThreadsRelatedToChannelId")!;
        if (!channels.has(cid)) return gerr(404, "channelNotFound", "The channel identified by the allThreadsRelatedToChannelId parameter couldn't be found.");
        tops = tops.filter((c) => c.channelId === cid);
      } else if (sp.has("videoId")) {
        const v = videos.get(sp.get("videoId")!);
        if (!v) return gerr(404, "videoNotFound", "The video identified by the videoId parameter couldn't be found.");
        if (v.commentsDisabled) return gerr(403, "commentsDisabled", "The video identified by the videoId parameter has disabled comments.");
        tops = tops.filter((c) => c.videoId === v.id);
      } else if (sp.has("id")) {
        const ids = new Set((sp.get("id") ?? "").split(",").filter(Boolean));
        if (ids.size > 50) return gerr(400, "badRequest", "At most 50 ids.");
        tops = tops.filter((c) => ids.has(c.id));
      } else return gerr(400, "badRequest", "This emulator does not implement postId.");
      tops.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt) || b.id.localeCompare(a.id));
      const max = sp.has("id") ? tops.length : sp.has("maxResults") ? Number(sp.get("maxResults")) : 20;
      if (!sp.has("id") && (!Number.isInteger(max) || max < 1 || max > 100)) return gerr(400, "badRequest", "maxResults must be 1 to 100.");
      const pg = sp.has("id") ? { rows: tops, next: undefined } : page(tops, sp.get("pageToken"), max);
      const items = pg.rows.map((top) => {
        const replies = [...comments.values()].filter((c) => c.parentId === top.id && c.moderationStatus === "published").sort((a, b) => Date.parse(a.publishedAt) - Date.parse(b.publishedAt));
        return {
          kind: "youtube#commentThread", etag: `t${top.id}`, id: top.id,
          ...(parts.has("snippet") ? { snippet: { channelId: top.channelId, videoId: top.videoId, topLevelComment: renderComment(top, format), canReply: top.canReply, totalReplyCount: replies.length, isPublic: true } } : {}),
          ...(parts.has("replies") && replies.length ? { replies: { comments: replies.slice(0, 5).map((r) => renderComment(r, format)) } } : {}),
        };
      });
      return json(200, { kind: "youtube#commentThreadListResponse", etag: "e", ...(pg.next ? { nextPageToken: pg.next } : {}), pageInfo: { totalResults: items.length, resultsPerPage: max }, items });
    }

    if (req.method === "GET" && path === "/youtube/v3/comments") {
      if (!user) return gerr(401, "authError", "Login required.");
      const q = charge("units", 1);
      if (q) return q;
      if (!parts.size) return gerr(400, "badRequest", "The part parameter is required.");
      if (sp.has("id") === sp.has("parentId")) return gerr(400, "badRequest", "Specify either id or parentId.");
      const format = sp.get("textFormat") ?? "html";
      const visible = (c: YoutubeCommentRecord) => c.moderationStatus === "published" || c.authorChannelId === user.channelId || c.channelId === user.channelId;
      if (sp.has("id")) {
        const ids = (sp.get("id") ?? "").split(",").filter(Boolean);
        if (ids.length > 50) return gerr(400, "badRequest", "At most 50 comment ids.");
        const items = ids.map((id) => comments.get(id)).filter((c): c is YoutubeCommentRecord => !!c && visible(c)).map((c) => renderComment(c, format));
        return json(200, { kind: "youtube#commentListResponse", etag: "e", pageInfo: { totalResults: items.length, resultsPerPage: items.length }, items });
      }
      const parent = comments.get(sp.get("parentId")!);
      if (!parent) return gerr(404, "commentNotFound", "One or more of the specified comments can't be found.");
      const max = sp.has("maxResults") ? Number(sp.get("maxResults")) : 20;
      if (!Number.isInteger(max) || max < 1 || max > 100) return gerr(400, "badRequest", "maxResults must be 1 to 100.");
      const rows = [...comments.values()].filter((c) => c.parentId === parent.id && visible(c)).sort((a, b) => Date.parse(a.publishedAt) - Date.parse(b.publishedAt));
      const pg = page(rows, sp.get("pageToken"), max);
      return json(200, { kind: "youtube#commentListResponse", etag: "e", ...(pg.next ? { nextPageToken: pg.next } : {}), pageInfo: { totalResults: pg.rows.length, resultsPerPage: max }, items: pg.rows.map((c) => renderComment(c, format)) });
    }

    if (req.method === "POST" && path === "/youtube/v3/comments") {
      if (!user) return gerr(401, "authError", "Login required.");
      const q = charge("units", 50);
      if (q) return q;
      const denied = writeScope();
      if (denied) return denied;
      if (!parts.has("snippet")) return gerr(400, "badRequest", "Set part to snippet.");
      const s = req.body?.snippet ?? {};
      if (!s.parentId) return gerr(400, "parentIdMissing", "The comment must be linked to a parent comment, but snippet.parentId is missing.");
      if (typeof s.textOriginal !== "string" || !s.textOriginal.trim()) return gerr(400, "commentTextRequired", "The comment resource must specify a value for the snippet.textOriginal property.");
      // The 10,000-character bound is documented for commentThreads.insert; comments.insert names only commentTextTooLong.
      if ([...s.textOriginal.trim()].length > 10_000) return gerr(400, "commentTextTooLong", "The comment resource contains too many characters in the snippet.textOriginal property.");
      const parent = comments.get(String(s.parentId));
      if (!parent || parent.moderationStatus === "rejected") return gerr(404, "parentCommentNotFound", "The specified parent comment couldn't be found.");
      if (parent.parentId || !parent.canReply) return gerr(400, "operationNotSupported", "Not able to insert a reply to the specified top-level comment.");
      const v = videos.get(parent.videoId);
      if (!v || v.commentsDisabled || !(owner(who, v.channelId) || publicVideo(v))) return gerr(403, "forbidden", "The comment can't be created due to insufficient permissions.");
      const rec = emu.seedComment({ videoId: parent.videoId, channelId: parent.channelId, parentId: parent.id, authorChannelId: user.channelId, textOriginal: s.textOriginal, moderationStatus: emu.newReplyModeration });
      return json(200, renderComment(rec, "html"));
    }

    return gerr(404, "notFound", `No route for ${req.method} ${path}`);
  }

  // ----------------------------------------------------------------------------------------------
  function analytics(req: EmulatedRequest): EmulatedResponse {
    const who = auth(req);
    if ("status" in who) return who;
    if (who.kind !== "user") return gerr(401, "authError", "Login required.");
    if (emu.noAnalyticsTokens.has(who.token)) return gerr(403, "insufficientPermissions", "Request had insufficient authentication scopes.");
    if (req.method !== "GET" || req.url.pathname !== "/v2/reports") return gerr(404, "notFound", `No route for ${req.method} ${req.url.pathname}`);
    const sp = req.url.searchParams;
    const ids = sp.get("ids") ?? "";
    if (ids !== "channel==MINE" && ids !== `channel==${who.channelId}`) return gerr(403, "forbidden", "Forbidden");
    const start = sp.get("startDate") ?? "";
    const end = sp.get("endDate") ?? "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || start > end) return gerr(400, "badRequest", "startDate and endDate must be YYYY-MM-DD, start not after end.");
    const metrics = (sp.get("metrics") ?? "").split(",").filter(Boolean);
    if (!metrics.length) return gerr(400, "badRequest", "The metrics parameter is required.");
    const dims = (sp.get("dimensions") ?? "").split(",").filter(Boolean);
    let videoIds: string[] | null = null;
    for (const f of (sp.get("filters") ?? "").split(";").filter(Boolean)) {
      const m = /^(\w+)==(.+)$/.exec(f);
      if (!m) return gerr(400, "badRequest", `Invalid filter ${f}`);
      if (m[1] !== "video") return gerr(400, "badRequest", `This emulator implements the video filter only, not ${m[1]}`);
      videoIds = m[2]!.split(",");
      if (videoIds.length > 500) return gerr(400, "badRequest", "The filter can specify up to 500 IDs.");
    }
    const own = [...videos.values()].filter((v) => v.channelId === who.channelId);
    if (videoIds && videoIds.some((id) => !own.some((v) => v.id === id))) return gerr(403, "forbidden", "Forbidden");
    const scope = videoIds ? own.filter((v) => videoIds!.includes(v.id)) : own;
    const header = (name: string, dim: boolean) => ({ name, columnType: dim ? "DIMENSION" : "METRIC", dataType: dim ? "STRING" : name === "audienceWatchRatio" || name === "relativeRetentionPerformance" || name === "elapsedVideoTimeRatio" ? "FLOAT" : "INTEGER" });
    const table = (rows: unknown[][]) => json(200, { kind: "youtubeAnalytics#resultTable", columnHeaders: [...dims.map((d) => header(d, true)), ...metrics.map((m) => header(m, false))], ...(rows.length ? { rows } : {}) });

    if (dims.length === 1 && dims[0] === "elapsedVideoTimeRatio") {
      if (!videoIds || videoIds.length !== 1) return gerr(400, "badRequest", "Audience retention reports only support filtering by a single video ID.");
      if (metrics.some((m) => !RETENTION_METRICS.has(m))) return gerr(400, "badRequest", "Unsupported metric for the audience retention report.");
      const v = scope[0]!;
      if (!v.retention) return table([]);
      return table(v.retention.map((p) => [p.ratio, ...metrics.map((m) => (m === "audienceWatchRatio" ? p.audienceWatchRatio : m === "relativeRetentionPerformance" ? p.relativeRetentionPerformance : 0))]));
    }
    if (metrics.some((m) => !BASIC_METRICS.has(m))) return gerr(400, "badRequest", "Unsupported metric for this report.");
    const inRange = scope.flatMap((v) => v.daily.filter((d) => d.day >= start && d.day <= end));
    const value = (rows: YoutubeDailyRow[], m: string): number => {
      const sum = (k: keyof YoutubeDailyRow) => rows.reduce((n, r) => n + Number(r[k] ?? 0), 0);
      if (m === "estimatedMinutesWatched") return sum("minutes");
      if (m === "averageViewDuration") return sum("views") ? Math.round((sum("minutes") * 60) / sum("views")) : 0;
      return sum(m as keyof YoutubeDailyRow);
    };
    if (dims.length === 1 && dims[0] === "day") {
      const days = [...new Set(inRange.map((r) => r.day))].sort();
      return table(days.map((d) => [d, ...metrics.map((m) => value(inRange.filter((r) => r.day === d), m))]));
    }
    if (dims.length) return gerr(400, "badRequest", "This emulator implements no dimension, day, or elapsedVideoTimeRatio.");
    return table(inRange.length ? [metrics.map((m) => value(inRange, m))] : []);
  }

  return emu;
}
