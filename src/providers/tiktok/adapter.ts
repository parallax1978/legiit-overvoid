/**
 * TikTok Content Posting API adapter (Direct Post) with Display API metrics. Written against developers.tiktok.com
 * documentation read 2026-12-19: Content Posting API get-started, Direct Post reference, Query Creator Info, Get
 * Post Status, Content Sharing Guidelines, Upload (inbox) reference, Display API video.query and video.list, and
 * the v2 rate limits. Every fact used is cited in SOURCES.
 *
 * What the documentation says, and how it is encoded:
 * - "Before every direct post, call Query Creator Info": execute reads creator_info first, every time, and checks
 *   `error.code` even on HTTP 200 (some posting caps arrive with 200).
 * - post_info.privacy_level is required and must be one of the creator's privacy_level_options; the guidelines
 *   require the user to choose it, with no default. The payload must name it; the adapter never picks one.
 * - "Until your app passes the Content Posting API audit, every direct post is restricted to private viewing"
 *   (SELF_ONLY). Such a post is delivered_not_public and never verified.
 * - Get Post Status returns `publicaly_available_post_id` (sic) "only after the post is published for public
 *   viewing and has passed TikTok's moderation"; that id is the only evidence of a public post.
 * - The Direct Post developer guidelines say clients "should be intended for a wide audience, not limited to
 *   internal groups/private use" and name "A utility tool to help upload contents to the account(s) you or your team
 *   manages" as not acceptable. Overvoid publishing to its own accounts is that case, so unattended public posting is
 *   recorded as not allowed; the documented alternative is an upload to the creator's inbox that the creator
 *   finishes in the TikTok app (assisted, never counted as delivered).
 * - Only PULL_FROM_URL is implemented: the payload carries a URL on a verified domain, not file bytes.
 */
import type { FailureInfo } from "../../core/recovery";
import { failureOf, missingCredential, okResponse, request, statusOf, summarise, type HttpResult } from "../http";
import type { ExecuteResult, MetricItem, OperationSpec, ProviderAdapter, ProviderContext, ReconcileResult, Restriction } from "../types";

const READ_AT = "2026-12-19";
const TT = "https://developers.tiktok.com/doc";
export const SOURCES = {
  directPost: `${TT}/content-posting-api-reference-direct-post`,
  getStarted: `${TT}/content-posting-api-get-started`,
  creatorInfo: `${TT}/content-posting-api-reference-query-creator-info`,
  postStatus: `${TT}/content-posting-api-reference-get-video-status`,
  guidelines: `${TT}/content-sharing-guidelines`,
  uploadInbox: `${TT}/content-posting-api-reference-upload-video`,
  videoQuery: `${TT}/tiktok-api-v2-video-query`,
  videoList: `${TT}/tiktok-api-v2-video-list`,
  rateLimits: `${TT}/tiktok-api-v2-rate-limit`,
} as const;
const src = (url: string) => ({ url, readAt: READ_AT });

const HOST = "tiktok";
const JSON_UTF8 = "application/json; charset=UTF-8";
export const PRIVACY_LEVELS = ["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR", "SELF_ONLY"] as const;
const DAY = 86_400;

const R_PUBLISH: Restriction = {
  summary:
    "Direct Post needs the Content Posting API audit for anything but private (SELF_ONLY) posts, and TikTok's guidelines exclude internal tools that upload to accounts the developer's own team manages, which is what Overvoid would be. Unattended public posting is therefore not allowed; private posts from an unaudited client are delivered_not_public.",
  automated: "not_allowed",
  conditions: [
    "Unaudited clients: every post is SELF_ONLY, the creator accounts must be private, and at most 5 users may post in 24 hours.",
    "Audit: the client must be intended for a wide audience, not internal or private use; a tool for accounts your own team manages is named as not acceptable.",
    "Before every post, query creator info; show the creator's nickname, let the user choose privacy with no default, honour disabled comment/duet/stitch settings, and get express consent before upload.",
    "Commercial content disclosure must be set explicitly (brand_organic_toggle / brand_content_toggle); branded content cannot be private.",
    "PULL_FROM_URL video URLs must be on a domain or URL prefix verified for the client.",
    "Scope video.publish; about 15 posts per day per creator account, shared across all clients.",
  ],
  sources: [src(SOURCES.guidelines), src(SOURCES.getStarted), src(SOURCES.directPost), src(SOURCES.creatorInfo)],
  alternative:
    "Upload to inbox (POST /v2/post/publish/inbox/video/init/, scope video.upload): the video lands in the creator's TikTok inbox and the creator finishes and posts it in the app. That is assisted work and is never counted as delivered; at most 5 unposted uploads per 24 hours.",
};
const R_METRICS: Restriction = {
  summary: "The Display API returns the authorizing user's own video fields, including public counts.",
  automated: "allowed_with_conditions",
  conditions: ["Scope video.list on the same user token.", "Up to 20 video ids per video.query call."],
  sources: [src(SOURCES.videoQuery), src(SOURCES.videoList), src(SOURCES.rateLimits)],
};

export const TIKTOK_OPERATIONS: OperationSpec[] = [
  {
    id: "tiktok.video.publish", provider: "tiktok", channel: "tiktok", title: "Direct Post a video (PULL_FROM_URL)", spendEffect: "none", actionKinds: ["original"], verification: "provider_read", isRead: false,
    restriction: R_PUBLISH,
    endpoint: { method: "POST", url: "https://open.tiktokapis.com/v2/post/publish/video/init/", docs: SOURCES.directPost },
    limits: { perDay: 15, note: "6 init requests per minute per user token; 'typically around 15 posts per day' per creator account across all Direct Post clients; creator_info 20/min; status fetch 30/min.", source: src(SOURCES.directPost) },
    textLimit: { maxChars: 2_200, source: src(SOURCES.directPost) },
  },
  {
    id: "tiktok.video.query", provider: "tiktok", channel: "tiktok", title: "Video counts (Display API)", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "metrics",
    restriction: R_METRICS,
    endpoint: { method: "POST", url: "https://open.tiktokapis.com/v2/video/query/", docs: SOURCES.videoQuery },
    limits: { note: "600 requests per minute per endpoint (one-minute sliding window).", source: src(SOURCES.rateLimits) },
  },
];

/** TikTok error codes (documented per endpoint) to failure classes. */
function codeFailure(code: string, message: string, status?: number): FailureInfo {
  const m = `${code}: ${message}`.slice(0, 300);
  const base = { message: m, ...(status ? { status } : {}) };
  switch (code) {
    case "access_token_invalid":
      return { class: "auth_expired", ...base };
    case "scope_not_authorized":
    case "unaudited_client_can_only_post_to_private_accounts":
    case "url_ownership_unverified":
      return { class: "setup_required", ...base };
    case "spam_risk_too_many_posts":
    case "reached_active_user_cap":
    case "spam_risk_too_many_pending_share":
      // Daily caps over a 24-hour window; TikTok publishes no reset time.
      return { class: "rate_limited", retryAfterSeconds: DAY, ...base };
    case "rate_limit_exceeded":
      // One-minute sliding window.
      return { class: "rate_limited", retryAfterSeconds: 60, ...base };
    case "spam_risk_user_banned_from_posting":
      return { class: "hard_refusal", ...base };
    case "privacy_level_option_mismatch":
    case "invalid_param":
      return { class: "content_defect", ...base };
    default:
      return { class: status && status >= 500 ? "transient" : "hard_refusal", ...base };
  }
}
const errCode = (body: any): string => String(body?.error?.code ?? "");
function fail(ctx: ProviderContext, r: HttpResult): FailureInfo {
  if (r.kind === "response" && errCode(r.body) && errCode(r.body) !== "ok") return codeFailure(errCode(r.body), String(r.body?.error?.message ?? ""), r.status);
  return failureOf(ctx, r);
}

const post = (ctx: ProviderContext, token: string, path: string, body?: unknown) =>
  request(ctx, { hostKey: HOST, path, method: "POST", token, ...(body === undefined ? { headers: { "content-type": JSON_UTF8 } } : { raw: { body: JSON.stringify(body), contentType: JSON_UTF8 } }) });

interface CreatorInfo { creator_nickname?: string; creator_username?: string; privacy_level_options?: string[]; comment_disabled?: boolean; duet_disabled?: boolean; stitch_disabled?: boolean; max_video_post_duration_sec?: number }

async function creatorInfo(ctx: ProviderContext, token: string): Promise<{ info: CreatorInfo } | { failure: FailureInfo }> {
  const r = await post(ctx, token, "/v2/post/publish/creator_info/query/");
  const ok = okResponse(r);
  if (!ok || (errCode(ok.body) && errCode(ok.body) !== "ok")) return { failure: r.kind === "transport" ? { class: "transient", message: `creator_info: ${r.error}` } : fail(ctx, r) };
  return { info: (ok.body?.data ?? {}) as CreatorInfo };
}

const FIELDS = "id,create_time,share_url,title,view_count,like_count,comment_count,share_count";

export const tiktokAdapter: ProviderAdapter = {
  id: "tiktok",
  hostKeys: [HOST],
  operations: TIKTOK_OPERATIONS,

  async execute(ctx, input): Promise<ExecuteResult> {
    if (input.operation !== "tiktok.video.publish") return { outcome: "failed", failure: { class: "policy_denial", message: `unknown write operation ${input.operation}` } };
    const token = await ctx.credential(input.accountId);
    if (!token) return { outcome: "failed", failure: missingCredential(input.accountId) };
    const p = input.payload;
    const videoUrl = String(p.videoUrl ?? "");
    if (!videoUrl.startsWith("https://")) return { outcome: "failed", failure: { class: "content_defect", message: "Direct Post (PULL_FROM_URL) needs an https video URL on a verified domain; file upload is not implemented" } };
    const title = p.title === undefined ? undefined : String(p.title);
    if (title !== undefined && title.length > 2_200) return { outcome: "failed", failure: { class: "content_defect", message: `title is ${title.length} UTF-16 units; TikTok allows 2,200` } };
    const privacy = String(p.privacyLevel ?? "");
    if (!(PRIVACY_LEVELS as readonly string[]).includes(privacy)) return { outcome: "failed", failure: { class: "policy_denial", message: "privacy_level must be chosen explicitly for every TikTok post (no default)" } };
    const paid = p.paidPartnership === true;
    if (paid && privacy === "SELF_ONLY") return { outcome: "failed", failure: { class: "content_defect", message: "branded content cannot be posted privately" } };

    const ci = await creatorInfo(ctx, token);
    if ("failure" in ci) return { outcome: "failed", failure: ci.failure };
    const options = ci.info.privacy_level_options ?? [];
    if (!options.includes(privacy)) return { outcome: "failed", failure: { class: "policy_denial", message: `privacy level ${privacy} is not one of this creator's options (${options.join(", ") || "none"})` } };
    const max = ci.info.max_video_post_duration_sec;
    if (typeof p.durationSec === "number" && typeof max === "number" && p.durationSec > max) return { outcome: "failed", failure: { class: "content_defect", message: `video is ${p.durationSec}s; this creator can post at most ${max}s` } };

    const postInfo: Record<string, unknown> = {
      privacy_level: privacy,
      disable_comment: ci.info.comment_disabled === true || p.disableComment === true,
      disable_duet: ci.info.duet_disabled === true || p.disableDuet === true,
      disable_stitch: ci.info.stitch_disabled === true || p.disableStitch === true,
      // Commercial content disclosure, set explicitly: Overvoid content promotes the account's own business.
      brand_organic_toggle: p.brandOrganic !== false,
      brand_content_toggle: paid,
      // AI-generated content label: on unless the payload says the video is not AI-generated.
      is_aigc: p.aiGenerated !== false,
    };
    if (title !== undefined) postInfo.title = title;
    if (typeof p.coverTimestampMs === "number") postInfo.video_cover_timestamp_ms = p.coverTimestampMs;

    const r = await post(ctx, token, "/v2/post/publish/video/init/", { post_info: postInfo, source_info: { source: "PULL_FROM_URL", video_url: videoUrl } });
    if (r.kind === "transport") return { outcome: "unknown", reason: `${r.error} after the request was sent: ${r.detail}` };
    if (r.status >= 500) return { outcome: "unknown", reason: `provider answered ${r.status}; the post may have been created` };
    const code = errCode(r.body);
    if (r.status >= 200 && r.status < 300 && (!code || code === "ok")) {
      const id = r.body?.data?.publish_id;
      if (typeof id !== "string" || !id) return { outcome: "unknown", reason: `provider answered ${r.status} without a publish_id` };
      return { outcome: "submitted", externalId: id, publicUrl: null, raw: summarise({ publish_id: id, creator: ci.info.creator_username ?? null, privacy_level: privacy }) };
    }
    return { outcome: "failed", failure: fail(ctx, r) };
  },

  async reconcile(ctx, input): Promise<ReconcileResult> {
    const token = await ctx.credential(input.accountId);
    if (!token) return { state: "unknown", evidence: { reason: "no credential to reconcile with" } };
    const privacy = String(input.payload.privacyLevel ?? "");

    if (input.externalId && !/^\d+$/.test(input.externalId)) {
      const r = await post(ctx, token, "/v2/post/publish/status/fetch/", { publish_id: input.externalId });
      const ok = okResponse(r);
      if (!ok || (errCode(ok.body) && errCode(ok.body) !== "ok")) return { state: "unknown", evidence: { publishId: input.externalId, status: statusOf(r), code: r.kind === "response" ? errCode(r.body) || null : null } };
      const d = ok.body?.data ?? {};
      const evidence = { publishId: input.externalId, status: d.status ?? null, privacyLevel: privacy || null };
      if (d.status === "FAILED") return { state: "failed", evidence: { ...evidence, failReason: d.fail_reason ?? null } };
      if (d.status === "SEND_TO_USER_INBOX") return { state: "submitted", evidence: { ...evidence, assisted: "in the creator's inbox; the creator finishes the post in TikTok" } };
      if (d.status !== "PUBLISH_COMPLETE") return { state: "submitted", evidence };
      const ids = publicPostIds(ok.text, d.publicaly_available_post_id);
      if (ids.length) {
        const share = await shareUrl(ctx, token, ids[0]!);
        return { state: "verified", externalId: ids[0]!, publicUrl: share, evidence: { ...evidence, publicPostId: ids[0], method: "publicaly_available_post_id from Get Post Status" } };
      }
      // Published but not public: private visibility (always for unaudited clients), or still in moderation.
      if (privacy !== "PUBLIC_TO_EVERYONE") return { state: "delivered_not_public", evidence: { ...evidence, reason: `privacy level ${privacy || "unknown"}` } };
      return { state: "submitted", evidence: { ...evidence, publicCheck: "no public post id yet (moderation pending)" } };
    }

    if (input.externalId) {
      // A public post id: confirm it is still among the user's videos.
      const r = await post(ctx, token, `/v2/video/query/?fields=${FIELDS}`, { filters: { video_ids: [input.externalId] } });
      const ok = okResponse(r);
      if (!ok || (errCode(ok.body) && errCode(ok.body) !== "ok")) return { state: "unknown", evidence: { externalId: input.externalId, status: statusOf(r) } };
      const v = ((ok.body?.data?.videos ?? []) as Array<{ id: string; share_url?: string }>).find((x) => String(x.id) === input.externalId);
      return v ? { state: "verified", externalId: v.id, publicUrl: v.share_url ?? null, evidence: { externalId: v.id, method: "video.query" } } : { state: "not_found", evidence: { externalId: input.externalId } };
    }

    // Lost response: no idempotency key is documented. Public videos can be found by exact title; a private or
    // still-processing post cannot be seen at all, so its absence proves nothing and the state stays unknown.
    const title = String(input.payload.title ?? "").trim();
    if (!title) return { state: "unknown", evidence: { reason: "no publish id and no title to match; TikTok offers no way to list publish jobs" } };
    const r = await post(ctx, token, `/v2/video/list/?fields=${FIELDS}`, { max_count: 20 });
    const ok = okResponse(r);
    if (!ok || (errCode(ok.body) && errCode(ok.body) !== "ok")) return { state: "unknown", evidence: { reason: "video.list failed", status: statusOf(r) } };
    const v = ((ok.body?.data?.videos ?? []) as Array<{ id: string; title?: string; share_url?: string }>).find((x) => String(x.title ?? "").trim() === title);
    if (v) return { state: "verified", externalId: String(v.id), publicUrl: v.share_url ?? null, evidence: { externalId: v.id, method: "video.list (public videos only), exact title" } };
    return { state: "unknown", evidence: { reason: "not among the 20 newest public videos; a private or processing post would not be listed" } };
  },

  async metrics(ctx, input): Promise<{ items: MetricItem[] }> {
    const observedAt = ctx.now().toISOString();
    const names = ["impressions", "views", "likes", "comments", "shares", "engagements"];
    const nulls = (id: string): MetricItem[] => names.map((metric) => ({ externalId: id, metric, value: null, observedAt }));
    const ids = input.externalIds.filter((id) => /^\d+$/.test(id));
    const token = ids.length ? await ctx.credential(input.accountId) : null;
    const got = new Map<string, Record<string, unknown>>();
    if (token) {
      for (let i = 0; i < ids.length; i += 20) {
        const r = await post(ctx, token, `/v2/video/query/?fields=${FIELDS}`, { filters: { video_ids: ids.slice(i, i + 20) } });
        const ok = okResponse(r);
        if (!ok || (errCode(ok.body) && errCode(ok.body) !== "ok")) continue;
        for (const v of (ok.body?.data?.videos ?? []) as Array<Record<string, unknown>>) got.set(String(v.id), v);
      }
    }
    const items: MetricItem[] = [];
    for (const id of input.externalIds) {
      const v = got.get(id);
      if (!v) {
        items.push(...nulls(id));
        continue;
      }
      const n = (x: unknown) => (typeof x === "number" ? x : null);
      const parts = [n(v.like_count), n(v.comment_count), n(v.share_count)];
      items.push(
        // TikTok reports no impression figure through the Display API.
        { externalId: id, metric: "impressions", value: null, observedAt },
        { externalId: id, metric: "views", value: n(v.view_count), observedAt },
        { externalId: id, metric: "likes", value: parts[0]!, observedAt },
        { externalId: id, metric: "comments", value: parts[1]!, observedAt },
        { externalId: id, metric: "shares", value: parts[2]!, observedAt },
        // engagements = likes + comments + shares.
        { externalId: id, metric: "engagements", value: parts.every((x) => x !== null) ? (parts as number[]).reduce((a, x) => a + x, 0) : null, observedAt },
      );
    }
    return { items };
  },

  async probe(ctx, input) {
    // Read-only: creator_info/query is a documented read and posts nothing.
    const token = await ctx.credential(input.accountId);
    if (!token) return { ok: false, detail: "missing_credential" };
    if (input.operation === "tiktok.video.query") {
      const r = await post(ctx, token, `/v2/video/list/?fields=id`, { max_count: 1 });
      const ok = okResponse(r);
      if (ok && (!errCode(ok.body) || errCode(ok.body) === "ok")) return { ok: true, detail: "video.list readable with this token" };
      const f = fail(ctx, r);
      return { ok: false, detail: `${f.class}: ${f.message}` };
    }
    const ci = await creatorInfo(ctx, token);
    if ("failure" in ci) return { ok: false, detail: `${ci.failure.class}: ${ci.failure.message}` };
    return { ok: true, detail: `creator info readable; privacy options: ${(ci.info.privacy_level_options ?? []).join(", ") || "none"}` };
  },
};

async function shareUrl(ctx: ProviderContext, token: string, id: string): Promise<string | null> {
  const r = await post(ctx, token, `/v2/video/query/?fields=id,share_url`, { filters: { video_ids: [id] } });
  const v = ((okResponse(r)?.body?.data?.videos ?? []) as Array<{ id: string; share_url?: string }>).find((x) => String(x.id) === id);
  return v?.share_url ?? null;
}

/**
 * `publicaly_available_post_id` is a list of int64, which JSON.parse would round above 2^53: the ids are read from
 * the raw response text instead, falling back to the parsed values only when they are strings or safe integers.
 */
export function publicPostIds(text: string, parsed: unknown): string[] {
  const m = /"publicaly_available_post_id"\s*:\s*\[([^\]]*)\]/.exec(text ?? "");
  if (m) return m[1]!.split(",").map((x) => x.trim().replace(/^"|"$/g, "")).filter((x) => /^\d+$/.test(x));
  return (Array.isArray(parsed) ? parsed : []).filter((x) => typeof x === "string" || Number.isSafeInteger(x)).map(String);
}
