/**
 * TikTok Content Posting API (Direct Post) and Display API emulator, built from the documented shapes on
 * developers.tiktok.com (read 2026-12-19; see src/providers/tiktok/adapter.ts SOURCES).
 *
 * Documented behaviour only:
 * - Responses are {data, error:{code, message, log_id}}; error.code "ok" on success.
 * - POST /v2/post/publish/creator_info/query/ (scope video.publish): nickname, username, privacy_level_options,
 *   comment/duet/stitch disabled flags, max_video_post_duration_sec. Posting caps (spam_risk_too_many_posts,
 *   reached_active_user_cap) arrive here with HTTP 200 and the code in error.code.
 * - POST /v2/post/publish/video/init/: post_info.privacy_level required and one of the creator's options
 *   (403 privacy_level_option_mismatch); PULL_FROM_URL video_url on a verified prefix (403 url_ownership_unverified);
 *   unaudited clients may post only SELF_ONLY to private accounts (403
 *   unaudited_client_can_only_post_to_private_accounts); 6 requests per minute per token (429 rate_limit_exceeded);
 *   about 15 posts per day per creator (403 spam_risk_too_many_posts); 401 access_token_invalid /
 *   scope_not_authorized.
 * - POST /v2/post/publish/status/fetch/: PROCESSING_DOWNLOAD, then PUBLISH_COMPLETE or FAILED;
 *   `publicaly_available_post_id` (int64 list, sent as raw JSON numbers) only once the post is public and has
 *   passed moderation.
 * - POST /v2/video/list/ (public videos only, newest first) and /v2/video/query/ (filters.video_ids, up to 20),
 *   scope video.list.
 */
import { bearer, json, type EmulatedRequest, type EmulatedResponse } from "./router";

export interface TikTokCreator {
  openId: string;
  username: string;
  nickname: string;
  privacyOptions: string[];
  privateAccount: boolean;
  commentDisabled: boolean;
  duetDisabled: boolean;
  stitchDisabled: boolean;
  maxDurationSec: number;
  postsToday: number;
}

export interface TikTokPublish {
  publishId: string;
  openId: string;
  postInfo: Record<string, any>;
  videoUrl: string;
  status: "PROCESSING_DOWNLOAD" | "PUBLISH_COMPLETE" | "FAILED";
  fetches: number;
  videoId: string | null;
  failReason?: string;
}

export interface TikTokVideo {
  id: string;
  openId: string;
  title: string;
  createTime: number;
  public: boolean;
  counts: { view_count: number; like_count: number; comment_count: number; share_count: number };
}

export interface TikTokEmulator {
  host: string;
  handle: (req: EmulatedRequest) => EmulatedResponse;
  /** token -> open_id and scopes */
  tokens: Map<string, { openId: string; scopes: Set<string> }>;
  creators: Map<string, TikTokCreator>;
  publishes: Map<string, TikTokPublish>;
  videos: Map<string, TikTokVideo>;
  client: { audited: boolean; verifiedPrefixes: string[] };
  /** Status fetches that still report processing before the post completes. */
  processingFetches: number;
  /** When true, public posts complete without a public id yet (moderation pending). */
  moderationPending: boolean;
  limits: { initPerMinute: number; postsPerDay: number };
  addCreator(c: Partial<TikTokCreator> & { openId: string; username: string }): TikTokCreator;
}

const LOG = "202701041200000000000000EMU";
const body = (data: unknown, code = "ok", message = "") => ({ data, error: { code, message, log_id: LOG } });
const ttErr = (status: number, code: string, message: string) => json(status, body({}, code, message));

export function createTikTokEmulator(opts: { now: () => Date; host?: string }): TikTokEmulator {
  const host = opts.host ?? "tiktok.emulator.local";
  const publishes = new Map<string, TikTokPublish>();
  const videos = new Map<string, TikTokVideo>();
  const inits = new Map<string, number[]>();
  let pubSeq = 0;
  // Video ids are int64 above 2^53, as in production.
  let vidSeq = 7_450_000_000_000_000_000n;

  const auth = (req: EmulatedRequest, scope: string): { openId: string } | { error: EmulatedResponse } => {
    const t = bearer(req);
    const tok = t ? emu.tokens.get(t) : undefined;
    if (!tok) return { error: ttErr(401, "access_token_invalid", "The access token is invalid or not found in the request.") };
    if (!tok.scopes.has(scope)) return { error: ttErr(401, "scope_not_authorized", `The user did not authorize the scope required for completing this request (${scope}).`) };
    return { openId: tok.openId };
  };

  const complete = (p: TikTokPublish) => {
    if (p.status !== "PROCESSING_DOWNLOAD") return;
    p.fetches++;
    if (p.fetches <= emu.processingFetches) return;
    p.status = "PUBLISH_COMPLETE";
    const id = String((vidSeq += 1n));
    p.videoId = id;
    const isPublic = p.postInfo.privacy_level === "PUBLIC_TO_EVERYONE";
    videos.set(id, { id, openId: p.openId, title: String(p.postInfo.title ?? ""), createTime: Math.floor(opts.now().getTime() / 1000), public: isPublic && !emu.moderationPending, counts: { view_count: 0, like_count: 0, comment_count: 0, share_count: 0 } });
  };

  const videoJson = (v: TikTokVideo, fields: string[]) => {
    const all: Record<string, unknown> = { id: v.id, create_time: v.createTime, share_url: `https://www.tiktok.com/@${emu.creators.get(v.openId)?.username ?? "user"}/video/${v.id}`, title: v.title, ...v.counts };
    return Object.fromEntries(Object.entries(all).filter(([k]) => fields.includes(k)));
  };

  const handle = (req: EmulatedRequest): EmulatedResponse => {
    const path = req.url.pathname;
    if (req.method !== "POST") return ttErr(404, "invalid_params", "Not found");

    if (path === "/v2/post/publish/creator_info/query/") {
      const a = auth(req, "video.publish");
      if ("error" in a) return a.error;
      const c = emu.creators.get(a.openId)!;
      if (c.postsToday >= emu.limits.postsPerDay) return json(200, body({}, "spam_risk_too_many_posts", "The daily post cap from the API is reached for the current user."));
      return json(200, body({ creator_avatar_url: "https://p16.example.invalid/avatar.jpeg", creator_username: c.username, creator_nickname: c.nickname, privacy_level_options: c.privacyOptions, comment_disabled: c.commentDisabled, duet_disabled: c.duetDisabled, stitch_disabled: c.stitchDisabled, max_video_post_duration_sec: c.maxDurationSec }));
    }

    if (path === "/v2/post/publish/video/init/") {
      const a = auth(req, "video.publish");
      if ("error" in a) return a.error;
      const c = emu.creators.get(a.openId)!;
      const nowMs = opts.now().getTime();
      const t = bearer(req)!;
      const recent = (inits.get(t) ?? []).filter((x) => x > nowMs - 60_000);
      if (recent.length >= emu.limits.initPerMinute) return ttErr(429, "rate_limit_exceeded", "API rate limit was exceeded, try again later.");
      recent.push(nowMs);
      inits.set(t, recent);
      const b = req.body ?? {};
      const pi = b.post_info ?? {};
      const si = b.source_info ?? {};
      if (typeof pi.privacy_level !== "string") return ttErr(400, "invalid_param", "post_info.privacy_level is required");
      for (const k of ["brand_content_toggle", "brand_organic_toggle"]) if (typeof pi[k] !== "boolean") return ttErr(400, "invalid_param", `post_info.${k} is required`);
      if (pi.title !== undefined && String(pi.title).length > 2_200) return ttErr(400, "invalid_param", "title is too long");
      if (si.source !== "PULL_FROM_URL" && si.source !== "FILE_UPLOAD") return ttErr(400, "invalid_param", "source_info.source is invalid");
      if (si.source === "PULL_FROM_URL" && !emu.client.verifiedPrefixes.some((p) => String(si.video_url ?? "").startsWith(p))) return ttErr(403, "url_ownership_unverified", "The video URL is not on a verified domain or URL prefix.");
      if (!emu.client.audited && (!c.privateAccount || pi.privacy_level !== "SELF_ONLY")) return ttErr(403, "unaudited_client_can_only_post_to_private_accounts", "Unaudited clients can only post to private accounts with SELF_ONLY visibility.");
      if (!c.privacyOptions.includes(pi.privacy_level)) return ttErr(403, "privacy_level_option_mismatch", "privacy_level is not one of the creator's privacy_level_options.");
      if (c.postsToday >= emu.limits.postsPerDay) return ttErr(403, "spam_risk_too_many_posts", "The daily post cap from the API is reached for the current user.");
      c.postsToday++;
      const publishId = `v_pub_url~v2-1.${String(++pubSeq).padStart(18, "0")}`;
      publishes.set(publishId, { publishId, openId: a.openId, postInfo: pi, videoUrl: String(si.video_url ?? ""), status: "PROCESSING_DOWNLOAD", fetches: 0, videoId: null });
      return json(200, body({ publish_id: publishId }));
    }

    if (path === "/v2/post/publish/status/fetch/") {
      const a = auth(req, "video.publish");
      if ("error" in a) return a.error;
      const p = publishes.get(String(req.body?.publish_id ?? ""));
      // unconfirmed: the error code for an unknown publish_id is not documented on the pages read.
      if (!p || p.openId !== a.openId) return ttErr(400, "invalid_params", "publish_id does not exist");
      complete(p);
      const v = p.videoId ? videos.get(p.videoId) : null;
      const publicIds = v?.public ? `[${v.id}]` : "[]";
      // Raw JSON so the int64 ids keep every digit, as the provider sends them.
      const text = `{"data":{"status":"${p.status}"${p.failReason ? `,"fail_reason":"${p.failReason}"` : ""},"publicaly_available_post_id":${publicIds},"uploaded_bytes":0,"downloaded_bytes":1048576},"error":{"code":"ok","message":"","log_id":"${LOG}"}}`;
      return { status: 200, body: text, headers: { "content-type": "application/json; charset=UTF-8" } };
    }

    if (path === "/v2/video/list/" || path === "/v2/video/query/") {
      const a = auth(req, "video.list");
      if ("error" in a) return a.error;
      const fields = (req.url.searchParams.get("fields") ?? "").split(",").filter(Boolean);
      if (!fields.length) return ttErr(400, "invalid_params", "fields is required");
      if (path === "/v2/video/list/") {
        const max = Number(req.body?.max_count ?? 10);
        if (!Number.isInteger(max) || max < 1 || max > 20) return ttErr(400, "invalid_params", "max_count must be between 1 and 20");
        const list = [...videos.values()].filter((v) => v.openId === a.openId && v.public).sort((x, y) => y.createTime - x.createTime || (x.id < y.id ? 1 : -1));
        return json(200, body({ videos: list.slice(0, max).map((v) => videoJson(v, fields)), cursor: 0, has_more: list.length > max }));
      }
      const ids = (req.body?.filters?.video_ids ?? []) as string[];
      if (!Array.isArray(ids) || !ids.length || ids.length > 20) return ttErr(400, "invalid_params", "filters.video_ids must have 1 to 20 ids");
      const list = ids.map((id) => videos.get(String(id))).filter((v): v is TikTokVideo => !!v && v.openId === a.openId);
      return json(200, body({ videos: list.map((v) => videoJson(v, fields)) }));
    }
    return ttErr(404, "invalid_params", "Not found");
  };

  const emu: TikTokEmulator = {
    host, handle, tokens: new Map(), creators: new Map(), publishes, videos, client: { audited: false, verifiedPrefixes: [] }, processingFetches: 0, moderationPending: false,
    limits: { initPerMinute: 6, postsPerDay: 15 },
    addCreator(c) {
      const full: TikTokCreator = { nickname: c.username, privacyOptions: ["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "SELF_ONLY"], privateAccount: false, commentDisabled: false, duetDisabled: false, stitchDisabled: false, maxDurationSec: 600, postsToday: 0, ...c };
      emu.creators.set(full.openId, full);
      return full;
    },
  };
  return emu;
}
