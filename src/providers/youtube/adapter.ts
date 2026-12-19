/**
 * YouTube adapter: YouTube Data API v3 (search, videos, thumbnails, channels, playlist items, comment threads and
 * comments) and YouTube Analytics API v2 (reports.query). Written against developers.google.com/youtube, read
 * 2026-12-19; every fact used here is cited in SOURCES.
 *
 * Hosts. "youtube" is https://youtube.googleapis.com, the host every v3 method reference page names, for both the
 * metadata paths (/youtube/v3/...) and the media paths (/upload/youtube/v3/...). The resumable-upload guide shows the
 * same paths on https://www.googleapis.com; the upload session URI that the initiate call returns is followed only
 * when it stays on the configured host or another https *.googleapis.com host. "youtubeAnalytics" is
 * https://youtubeanalytics.googleapis.com (/v2/reports).
 *
 * Credentials. The channel's OAuth 2.0 user token (ctx.credential(accountId)) for everything the channel owns. The
 * project's API key ("app:youtube") only for the signed-out public check, sent as the documented `key` parameter
 * with no Authorization header: a video or comment thread that a key-only request returns is one the public can see,
 * which is YouTube's documented public view and needs no scraping of youtube.com.
 *
 * Quota. Daily quotas reset at midnight Pacific Time. Since 2026-06-01 search.list and videos.insert have their own
 * buckets (100 calls a day each by default); every other method shares 10,000 units a day. A quotaExceeded refusal is
 * a daily provider limit, reported as rate_limited until the next Pacific midnight.
 *
 * Uploads from unverified (unaudited) projects. From 2020-07-28 such uploads were locked to private viewing; the
 * revision history entry of 2026-11-02 reverses that, and adds that "certain uploads might default to private based
 * on creator account settings". Either way the adapter sets status.privacyStatus explicitly and never counts an
 * upload as delivered until a read shows it processed and public.
 */
import type { FailureInfo } from "../../core/recovery";
import { executeOutcome, failureOf, missingCredential, okResponse, request, sha256Hex, statusOf, summarise, type HttpResult } from "../http";
import type { DiscoveryItem, ExecuteInput, ExecuteResult, MetricItem, OperationSpec, ProviderAdapter, ProviderContext, ReadResult, ReconcileResult, Restriction } from "../types";

const READ_AT = "2026-12-19";
const D = "https://developers.google.com/youtube";
export const SOURCES = {
  videosInsert: `${D}/v3/docs/videos/insert`,
  resumableUpload: `${D}/v3/guides/using_resumable_upload_protocol`,
  videosUpdate: `${D}/v3/docs/videos/update`,
  videosList: `${D}/v3/docs/videos/list`,
  videoResource: `${D}/v3/docs/videos`,
  thumbnailsSet: `${D}/v3/docs/thumbnails/set`,
  searchList: `${D}/v3/docs/search/list`,
  searchResource: `${D}/v3/docs/search`,
  channelsList: `${D}/v3/docs/channels/list`,
  channelResource: `${D}/v3/docs/channels`,
  playlistItemsList: `${D}/v3/docs/playlistItems/list`,
  playlistItemResource: `${D}/v3/docs/playlistItems`,
  commentThreadsList: `${D}/v3/docs/commentThreads/list`,
  commentThreadResource: `${D}/v3/docs/commentThreads`,
  commentThreadsInsert: `${D}/v3/docs/commentThreads/insert`,
  commentsList: `${D}/v3/docs/comments/list`,
  commentsInsert: `${D}/v3/docs/comments/insert`,
  commentsUpdate: `${D}/v3/docs/comments/update`,
  commentResource: `${D}/v3/docs/comments`,
  errors: `${D}/v3/docs/errors`,
  coreErrors: `${D}/v3/docs/core_errors`,
  quotaCost: `${D}/v3/determine_quota_cost`,
  quotaAudits: `${D}/v3/guides/quota_and_compliance_audits`,
  revisionHistory: `${D}/v3/revision_history`,
  developerPolicies: `${D}/terms/developer-policies`,
  derivedMetricsPolicy: `${D}/terms/derived-metrics-policy`,
  analyticsQuery: `${D}/analytics/reference/reports/query`,
  analyticsReference: `${D}/analytics/reference`,
  analyticsChannelReports: `${D}/analytics/channel_reports`,
  analyticsMetrics: `${D}/analytics/metrics`,
  analyticsDimensions: `${D}/analytics/dimensions`,
} as const;
const src = (url: string) => ({ url, readAt: READ_AT });

/** OAuth 2.0 scopes per operation, from each method's reference page (one of the listed scopes suffices there). */
export const SCOPES: Record<string, string[]> = {
  "youtube.search.list": ["https://www.googleapis.com/auth/youtube.readonly"],
  "youtube.channel.videos": ["https://www.googleapis.com/auth/youtube.readonly", "https://www.googleapis.com/auth/yt-analytics.readonly"],
  "youtube.channel.history": ["https://www.googleapis.com/auth/youtube.readonly"],
  "youtube.comments.read": ["https://www.googleapis.com/auth/youtube.force-ssl"],
  "youtube.live.upcoming": ["https://www.googleapis.com/auth/youtube.readonly"],
  "youtube.videos.insert": ["https://www.googleapis.com/auth/youtube.upload", "https://www.googleapis.com/auth/youtube.readonly"],
  "youtube.videos.update": ["https://www.googleapis.com/auth/youtube.force-ssl"],
  "youtube.comments.reply": ["https://www.googleapis.com/auth/youtube.force-ssl"],
};

/**
 * Capabilities the documentation shows are not available to this project through the API, recorded for the handoff.
 * Nothing in Overvoid tries to reach them another way.
 */
export const NOT_AVAILABLE = [
  {
    capability: "Community posts",
    detail: "The posts resource (YouTube posts and comments on posts) is in a pilot limited to select launch partners (approved Google Cloud projects); broader public API access is planned for general availability in 2027 (revision history, 2026-11-16).",
    sources: [src(SOURCES.revisionHistory), src(SOURCES.commentThreadsInsert)],
  },
  {
    capability: "Pinning a comment",
    detail: "The comments resource documents delete, insert, list, setModerationStatus and update; comments.update changes snippet.textOriginal and snippet.viewerRating only. No documented method pins a comment.",
    sources: [src(SOURCES.commentResource), src(SOURCES.commentsUpdate)],
  },
] as const;

const DATA_POLICY = [
  "Developer Policies III.E.4: statistics retrieved as non-authorized data (other channels) must not be stored for more than 30 days; other stored API data must be refreshed or deleted after 30 days.",
  "Developer Policies III.E.4(h) and the derived-metrics policy: creating new or derived metrics from API data (for example a video's views relative to its channel's median) needs acceptance of the derived-metrics amendment (Analytics & Reporting use case); once accepted, statistics and derived metrics may be stored up to 36 months.",
  "Developer Policies III.E.2: API data must not be aggregated to gain insight into YouTube's usage or business.",
];

const R_SEARCH: Restriction = {
  summary: "Listening through search.list and public video and channel reads is allowed within quota; outlier comparisons are derived metrics under the Developer Policies.",
  automated: "allowed_with_conditions",
  conditions: ["search.list is charged to its own bucket: 100 calls a day by default, reset at midnight Pacific Time.", ...DATA_POLICY],
  sources: [src(SOURCES.searchList), src(SOURCES.quotaCost), src(SOURCES.developerPolicies), src(SOURCES.derivedMetricsPolicy)],
};
const R_OWN_READ: Restriction = {
  summary: "Reads of the channel's own uploads and YouTube Analytics reports with the owner's authorization are allowed.",
  automated: "allowed_with_conditions",
  conditions: [
    "Analytics reports require the yt-analytics.readonly scope; the reports.query page also states requests now require youtube.readonly.",
    "Developer Policies III.E.4(b): authorized analytics data may be stored as long as needed, but authorization must be confirmed every 30 days.",
    "Same-age comparisons across the channel's own videos are derived metrics: see the derived-metrics policy.",
  ],
  sources: [src(SOURCES.analyticsQuery), src(SOURCES.analyticsChannelReports), src(SOURCES.playlistItemsList), src(SOURCES.developerPolicies), src(SOURCES.derivedMetricsPolicy)],
};
const R_COMMENTS_READ: Restriction = {
  summary: "Reading comment threads and replies on the channel's own videos is allowed.",
  automated: "allowed_with_conditions",
  conditions: ["youtube.force-ssl scope for authorized requests.", "Stored comment text must be refreshed or deleted after 30 days (Developer Policies III.E.4)."],
  sources: [src(SOURCES.commentThreadsList), src(SOURCES.commentsList), src(SOURCES.developerPolicies)],
};
const R_LIVE_READ: Restriction = {
  summary: "Listing the authorized channel's own scheduled live streams through search.list (channelId, type=video, eventType=upcoming) and videos.list is allowed within quota.",
  automated: "allowed_with_conditions",
  conditions: [
    "search.list is charged to its own bucket (shared with youtube.search.list): 100 calls a day by default, reset at midnight Pacific Time; every further page is another call.",
    "eventType requires type=video; forMine cannot be combined with channelId or video filters, so the channel is named by channelId.",
    "Stored video data must be refreshed or deleted after 30 days (Developer Policies III.E.4).",
  ],
  sources: [src(SOURCES.searchList), src(SOURCES.revisionHistory), src(SOURCES.errors), src(SOURCES.videosList), src(SOURCES.videoResource), src(SOURCES.quotaCost), src(SOURCES.developerPolicies)],
};
const R_UPLOAD: Restriction = {
  summary: "Uploading original videos through videos.insert is allowed with the channel owner's prior express consent, within the upload quota; privacy, audience and disclosures are set explicitly.",
  automated: "allowed_with_conditions",
  conditions: [
    "Developer Policies III.I.2: no automated uploads without the user's prior specific and express consent (the channel owner's standing grant for this account).",
    "videos.insert has its own bucket: 1 unit per call, 100 uploads a day and 100 a minute per project by default; the channel also has a daily upload limit (uploadLimitExceeded).",
    "Since 2026-11-02 uploads from unverified projects are no longer restricted to private viewing; some uploads can still default to private through creator account settings. status.privacyStatus is always set explicitly and the upload counts only when a read shows it processed and public.",
    "status.selfDeclaredMadeForKids is set explicitly to false; status.containsSyntheticMedia and paidProductPlacementDetails.hasPaidProductPlacement are sent when the work declares them (an omitted paid-placement value leaves the video not declared free of paid product placement).",
    "No misleading, deceptive or spam metadata (Developer Policies III.I.11).",
  ],
  sources: [src(SOURCES.videosInsert), src(SOURCES.resumableUpload), src(SOURCES.quotaCost), src(SOURCES.revisionHistory), src(SOURCES.videoResource), src(SOURCES.developerPolicies), src(SOURCES.errors)],
};
const R_UPDATE: Restriction = {
  summary: "Changing the title, description, tags and custom thumbnail of the channel's own video is allowed; Overvoid applies it only after review B approved the exact change.",
  automated: "allowed_with_conditions",
  conditions: [
    "videos.update with part=snippet requires title and categoryId and clears description and tags that are omitted, so the current values are carried unless the change replaces them.",
    "videos.update costs 50 units and thumbnails.set 50 units of the shared daily bucket.",
    "thumbnails.set needs permission to set custom thumbnails (403 forbidden otherwise); for Shorts only after processing has succeeded.",
    "The live target is re-read before writing; a change since approval stops the write.",
  ],
  sources: [src(SOURCES.videosUpdate), src(SOURCES.thumbnailsSet), src(SOURCES.quotaCost), src(SOURCES.revisionHistory)],
};
const R_REPLY: Restriction = {
  summary: "Replying to a comment through comments.insert is allowed with the channel owner's consent; every reply is held for review A before it is sent.",
  automated: "allowed_with_conditions",
  conditions: [
    "Developer Policies III.I.2: no automated comments without the user's prior specific and express consent; III.I.11: no spam or harassment.",
    "comments.insert creates replies to top-level comments only (one level of replies); operationNotSupported when the thread does not accept replies.",
    "50 units per call; youtube.force-ssl scope.",
    "Every reply is still held for review A before it is sent.",
  ],
  sources: [src(SOURCES.commentsInsert), src(SOURCES.errors), src(SOURCES.quotaCost), src(SOURCES.developerPolicies)],
};

const SHARED_BUCKET_NOTE = "Shared bucket: 10,000 units a day per project by default, reset at midnight Pacific Time.";

export const YOUTUBE_OPERATIONS: OperationSpec[] = [
  {
    id: "youtube.search.list", provider: "youtube", channel: "youtube", title: "Listen: video search with channel baselines (outliers)", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "discovery",
    restriction: R_SEARCH,
    endpoint: { method: "GET", url: "https://youtube.googleapis.com/youtube/v3/search", docs: SOURCES.searchList },
    limits: { perDay: 100, bucket: "youtube.search.list", note: `search.list: 1 unit per call in its own bucket, 100 calls a day by default. Enrichment per read: videos.list 1 unit per 50 ids, channels.list 1 unit per 50 channels, playlistItems.list 1 unit per channel. ${SHARED_BUCKET_NOTE}`, source: src(SOURCES.quotaCost) },
  },
  {
    id: "youtube.channel.videos", provider: "youtube", channel: "youtube", title: "Own uploads with same-age baselines and retention peaks", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "discovery",
    restriction: R_OWN_READ,
    endpoint: { method: "GET", url: "https://youtube.googleapis.com/youtube/v3/playlistItems", docs: SOURCES.playlistItemsList },
    limits: { note: `channels.list 1 unit, playlistItems.list 1 unit per 50 uploads, videos.list 1 unit per 50 ids; then two YouTube Analytics reports per video (day-level views; audience retention, which accepts a single video id). The Analytics documentation read publishes no quota figures. ${SHARED_BUCKET_NOTE}`, source: src(SOURCES.quotaCost) },
  },
  {
    id: "youtube.channel.history", provider: "youtube", channel: "youtube", title: "Own uploads (history and calibration)", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "history",
    restriction: R_OWN_READ,
    endpoint: { method: "GET", url: "https://youtube.googleapis.com/youtube/v3/playlistItems", docs: SOURCES.playlistItemsList },
    limits: { note: `channels.list 1 unit, playlistItems.list 1 unit per page of 50, videos.list 1 unit per 50 ids. ${SHARED_BUCKET_NOTE}`, source: src(SOURCES.quotaCost) },
  },
  {
    id: "youtube.comments.read", provider: "youtube", channel: "youtube", title: "Inbound comments and replies on own videos", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "inbound",
    restriction: R_COMMENTS_READ,
    endpoint: { method: "GET", url: "https://youtube.googleapis.com/youtube/v3/commentThreads", docs: SOURCES.commentThreadsList },
    limits: { note: `commentThreads.list 1 unit per page (1–100 threads; a thread carries at most 5 replies); comments.list 1 unit per page of replies. ${SHARED_BUCKET_NOTE}`, source: src(SOURCES.quotaCost) },
  },
  {
    id: "youtube.live.upcoming", provider: "youtube", channel: "youtube", title: "Own channel's scheduled live streams (verified event records)", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "discovery",
    restriction: R_LIVE_READ,
    endpoint: { method: "GET", url: "https://youtube.googleapis.com/youtube/v3/search", docs: SOURCES.searchList },
    limits: { perDay: 100, bucket: "youtube.search.list", note: `search.list: 1 call per page in its own bucket, 100 calls a day by default, the same bucket youtube.search.list draws on. Then videos.list (snippet, liveStreamingDetails) 1 unit per 50 ids, and channels.list mine=true 1 unit when the account has no stored channel id. ${SHARED_BUCKET_NOTE}`, source: src(SOURCES.quotaCost) },
  },
  {
    id: "youtube.videos.insert", provider: "youtube", channel: "youtube", title: "Upload an original video (resumable upload)", spendEffect: "none", actionKinds: ["original"], verification: "provider_read", isRead: false,
    restriction: R_UPLOAD,
    endpoint: { method: "POST", url: "https://youtube.googleapis.com/upload/youtube/v3/videos?uploadType=resumable", docs: SOURCES.videosInsert },
    limits: { perDay: 100, note: "videos.insert: 1 unit per call in its own Video Uploads bucket, default 100 uploads a day and 100 a minute per project; the channel's own daily upload limit applies too (uploadLimitExceeded). Media: video/* or application/octet-stream, at most 256 GiB. Title at most 100 characters, no < or >.", source: src(SOURCES.videosInsert) },
    textLimit: { maxChars: 5_000, source: src(SOURCES.videoResource) },
  },
  {
    id: "youtube.videos.update", provider: "youtube", channel: "youtube", title: "Change a published video's title, description, tags or thumbnail (review B)", spendEffect: "none", actionKinds: ["modify_published"], verification: "provider_read", isRead: false,
    restriction: R_UPDATE,
    endpoint: { method: "PUT", url: "https://youtube.googleapis.com/youtube/v3/videos?part=snippet", docs: SOURCES.videosUpdate },
    limits: { note: `videos.update 50 units, thumbnails.set 50 units, plus a videos.list read (1 unit) of the live target. Thumbnail: image/jpeg, image/png or application/octet-stream, 4 bytes to 50 MiB. ${SHARED_BUCKET_NOTE}`, source: src(SOURCES.quotaCost) },
    textLimit: { maxChars: 5_000, source: src(SOURCES.videoResource) },
  },
  {
    id: "youtube.comments.reply", provider: "youtube", channel: "youtube", title: "Reply to a comment (held for review A)", spendEffect: "none", actionKinds: ["reply", "requested_item"], verification: "provider_read", isRead: false,
    restriction: R_REPLY,
    endpoint: { method: "POST", url: "https://youtube.googleapis.com/youtube/v3/comments?part=snippet", docs: SOURCES.commentsInsert },
    limits: { note: `comments.insert 50 units. ${SHARED_BUCKET_NOTE}`, source: src(SOURCES.quotaCost) },
  },
];

const HOST = "youtube";
const ANALYTICS = "youtubeAnalytics";
const APP_KEY = "app:youtube";
const V3 = "/youtube/v3";
const UP = "/upload/youtube/v3";
const PRIVACY = new Set(["public", "unlisted", "private"]);

export const watchUrl = (id: string) => `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`;
// unconfirmed: the `lc` parameter that opens a watch page at a comment is YouTube's web link format; the API docs do
// not describe it. Used only as a convenience link on receipts and inbound items.
export const commentUrl = (videoId: string | null | undefined, commentId: string): string | null => (videoId ? `${watchUrl(videoId)}&lc=${encodeURIComponent(commentId)}` : null);

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.floor(Number.isFinite(n) ? n : lo)));
const unique = <T>(xs: T[]) => [...new Set(xs)];
const chunks = <T>(xs: T[], n: number): T[][] => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));
/** API counts are JSON strings; a missing or non-numeric count is unknown (null), never zero. */
const count = (x: unknown): number | null => (x === undefined || x === null || x === "" || !Number.isFinite(Number(x)) ? null : Number(x));

// ------------------------------------------------------------------------------------------------
// Pacific time: quota resets and Analytics dates ("each day runs from 12:00 AM Pacific time").
const PT = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
function ptParts(d: Date): { year: number; month: number; day: number; hour: number; minute: number } {
  const o: Record<string, number> = {};
  for (const p of PT.formatToParts(d)) if (p.type !== "literal") o[p.type] = Number(p.value);
  return { year: o.year!, month: o.month!, day: o.day!, hour: o.hour!, minute: o.minute! };
}
const pad = (n: number) => String(n).padStart(2, "0");
/** The Pacific calendar date (YYYY-MM-DD) of an instant, the date unit of YouTube Analytics. */
export function pacificDate(d: Date): string {
  const p = ptParts(d);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}
/** The next midnight in Pacific time after `now` (UTC-8 or UTC-7 depending on daylight saving). */
export function nextPacificMidnight(now: Date): Date {
  const p = ptParts(now);
  const day = new Date(Date.UTC(p.year, p.month - 1, p.day + 1));
  for (const offsetHours of [8, 7]) {
    const t = new Date(day.getTime() + offsetHours * 3_600_000);
    const q = ptParts(t);
    if (q.hour === 0 && q.minute === 0 && q.year === day.getUTCFullYear() && q.month === day.getUTCMonth() + 1 && q.day === day.getUTCDate()) return t;
  }
  return new Date(now.getTime() + 86_400_000);
}
export const secondsUntilPacificMidnight = (now: Date) => Math.max(1, Math.ceil((nextPacificMidnight(now).getTime() - now.getTime()) / 1000));
const addDays = (ymd: string, n: number) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

// ------------------------------------------------------------------------------------------------
// Errors: Google's v3 error body {error:{code, message, errors:[{domain, reason, message}]}}.
const reasonOf = (body: any): string => String(body?.error?.errors?.[0]?.reason ?? "");

/**
 * Provider error reasons to failure classes. Every 403 is classified here, so wording such as "rate limit" in a
 * message never turns into a plan limit.
 */
export function refineFor(ctx: ProviderContext): (status: number, body: any) => Partial<FailureInfo> | null {
  return (status, body) => {
    const reason = reasonOf(body);
    const said = String(body?.error?.message ?? reason).slice(0, 200);
    switch (reason) {
      case "quotaExceeded":
      case "dailyLimitExceeded":
        return { class: "rate_limited", retryAfterSeconds: secondsUntilPacificMidnight(ctx.now()), message: `YouTube daily quota used up (${reason}); quotas reset at midnight Pacific Time.` };
      case "rateLimitExceeded":
      case "userRateLimitExceeded":
      case "uploadRateLimitExceeded":
        return { class: "rate_limited", message: `YouTube rate limit (${reason}): ${said}` };
      case "uploadLimitExceeded":
        // unconfirmed: the docs say "The channel's daily video upload limit has been reached" without a reset time;
        // a full day is the conservative wait.
        return { class: "rate_limited", retryAfterSeconds: 86_400, message: "The channel's daily video upload limit has been reached (uploadLimitExceeded)." };
      case "authError":
      case "invalidCredentials":
      case "authorizationRequired":
        return { class: "auth_expired", message: `YouTube rejected the access token (${reason}).` };
      case "youtubeSignupRequired":
        return { class: "setup_required", message: "The Google account has no YouTube channel (youtubeSignupRequired)." };
      case "insufficientPermissions":
        return { class: "setup_required", message: "The YouTube connection lacks a required OAuth scope (insufficientPermissions). Reconnect with the scopes listed for this operation." };
      case "videoNotFound":
      case "commentNotFound":
      case "parentCommentNotFound":
      case "channelNotFound":
      case "commentThreadNotFound":
      case "playlistNotFound":
        return { class: "not_found", message: `YouTube reports ${reason}.` };
      case "operationNotSupported":
      case "commentsDisabled":
      case "forbiddenPrivacySetting":
      case "forbiddenLicenseSetting":
      case "forbidden":
        return { class: "hard_refusal", message: `YouTube refused the request (${reason}): ${said}` };
      case "uploadTooLarge":
        return { class: "content_defect", message: `YouTube refused the media size (${reason}).` };
    }
    if (status === 401) return { class: "auth_expired", message: `YouTube answered 401: ${said}` };
    if (status === 403) return { class: "hard_refusal", message: `YouTube answered 403 (${reason || "no reason"}): ${said}` };
    return null;
  };
}

const failure = (ctx: ProviderContext, r: HttpResult) => failureOf(ctx, r, { refine: refineFor(ctx) });
function readFailure(ctx: ProviderContext, r: HttpResult): Error {
  const f = failure(ctx, r);
  return Object.assign(new Error(`youtube read failed: ${f.class}: ${f.message}`), { failure: f });
}
const failed = (cls: FailureInfo["class"], message: string): ExecuteResult => ({ outcome: "failed", failure: { class: cls, message } });

// ------------------------------------------------------------------------------------------------
// Live-target state and the upload marker.

export interface SnippetState {
  title: string;
  description: string;
  tags: string[];
}
export const snippetState = (s: any): SnippetState => ({ title: String(s?.title ?? ""), description: String(s?.description ?? ""), tags: Array.isArray(s?.tags) ? s.tags.map(String) : [] });

/** Canonical JSON: object keys sorted at every level, arrays in order. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
}
/** sha256 of the canonical JSON of {title, description, tags}: the live-target hash review B approves against. */
export const youtubeStateHash = (s: SnippetState): Promise<string> => sha256Hex(canonicalJson({ title: s.title, description: s.description, tags: s.tags }));
const sameState = (a: SnippetState, b: SnippetState) => a.title === b.title && a.description === b.description && a.tags.length === b.tags.length && a.tags.every((t, i) => t === b.tags[i]);

/**
 * Reconciliation marker carried as a video tag. Tags are writable keyword metadata and are read back by videos.list;
 * the marker (23 characters, no spaces) stays inside the documented rules: a tag is dropped only when it is longer
 * than 100 characters, a single character or a duplicate.
 */
export async function uploadMarker(actionKey: string): Promise<string> {
  return `ov-${(await sha256Hex(actionKey)).slice(0, 20)}`;
}
/** Tag length as YouTube counts it: separators count, and a tag with a space counts two extra characters for quotes. */
export const tagsLength = (tags: string[]) => tags.reduce((n, t) => n + t.length + (/\s/.test(t) ? 2 : 0), 0) + Math.max(0, tags.length - 1);

function metadataDefect(s: SnippetState): string | null {
  const titleLen = [...s.title].length;
  if (!s.title.trim()) return "a YouTube video needs a title";
  if (titleLen > 100) return `title is ${titleLen} characters; YouTube allows 100`;
  if (/[<>]/.test(s.title)) return "title contains < or >, which YouTube does not allow";
  if ([...s.description].length > 5_000) return `description is ${[...s.description].length} characters; YouTube allows 5,000`;
  if (/[<>]/.test(s.description)) return "description contains < or >, which YouTube does not allow";
  if (tagsLength(s.tags) > 500) return `tags take ${tagsLength(s.tags)} characters; YouTube allows 500`;
  return null;
}

// ------------------------------------------------------------------------------------------------
// HTTP helpers.

const v3 = (ctx: ProviderContext, token: string, path: string, query: Record<string, string | number | boolean | undefined | null>) => request(ctx, { hostKey: HOST, path: `${V3}/${path}`, token, query });
/** Signed-out read: the API key as the documented `key` parameter and no Authorization header. */
const v3Public = (ctx: ProviderContext, key: string, path: string, query: Record<string, string | number | boolean | undefined | null>) => request(ctx, { hostKey: HOST, path: `${V3}/${path}`, query: { ...query, key } });

async function videosByIds(ctx: ProviderContext, token: string, ids: string[], part: string): Promise<{ videos: Map<string, any>; calls: number; error: HttpResult | null }> {
  const videos = new Map<string, any>();
  let calls = 0;
  for (const batch of chunks(unique(ids), 50)) {
    calls++;
    const r = await v3(ctx, token, "videos", { part, id: batch.join(",") });
    const ok = okResponse(r);
    if (!ok) return { videos, calls, error: r };
    for (const v of ok.body?.items ?? []) if (v?.id) videos.set(v.id, v);
  }
  return { videos, calls, error: null };
}

async function myChannel(ctx: ProviderContext, token: string, part = "contentDetails"): Promise<{ channel: any | null; error: HttpResult | null }> {
  const r = await v3(ctx, token, "channels", { part, mine: true });
  const ok = okResponse(r);
  if (!ok) return { channel: null, error: r };
  return { channel: ok.body?.items?.[0] ?? null, error: null };
}

/** The channel's uploads, newest first as the uploads playlist returns them. */
async function ownUploads(ctx: ProviderContext, token: string, opts: { maxItems: number; since?: Date | null }): Promise<{ channelId: string | null; items: Array<{ videoId: string; publishedAt: string | null }>; calls: number; error: HttpResult | null }> {
  const ch = await myChannel(ctx, token);
  if (ch.error) return { channelId: null, items: [], calls: 1, error: ch.error };
  const uploads = ch.channel?.contentDetails?.relatedPlaylists?.uploads as string | undefined;
  if (!uploads) return { channelId: ch.channel?.id ?? null, items: [], calls: 1, error: null };
  const items: Array<{ videoId: string; publishedAt: string | null }> = [];
  let calls = 1;
  let pageToken: string | undefined;
  for (;;) {
    calls++;
    const r = await v3(ctx, token, "playlistItems", { part: "contentDetails", playlistId: uploads, maxResults: Math.min(50, opts.maxItems - items.length), pageToken });
    const ok = okResponse(r);
    if (!ok) return { channelId: ch.channel.id, items, calls, error: items.length ? null : r };
    const page = ((ok.body?.items ?? []) as any[]).map((it) => ({ videoId: String(it?.contentDetails?.videoId ?? it?.snippet?.resourceId?.videoId ?? ""), publishedAt: (it?.contentDetails?.videoPublishedAt ?? it?.snippet?.publishedAt ?? null) as string | null })).filter((x) => x.videoId);
    const since = opts.since?.getTime();
    items.push(...page.filter((x) => since === undefined || !x.publishedAt || Date.parse(x.publishedAt) >= since));
    // unconfirmed: the docs do not state the order of an uploads playlist; it is read as newest first, so a page that
    // is entirely older than `since` ends the scan.
    const pageOlder = since !== undefined && page.length > 0 && page.every((x) => x.publishedAt && Date.parse(x.publishedAt) < since);
    pageToken = ok.body?.nextPageToken;
    if (!pageToken || items.length >= opts.maxItems || pageOlder) return { channelId: ch.channel.id, items: items.slice(0, opts.maxItems), calls, error: null };
  }
}

/** YouTube Analytics reports.query for the authorized channel. Rows come back as objects keyed by column name. */
async function report(ctx: ProviderContext, token: string, q: { metrics: string; dimensions?: string; filters: string; startDate: string; endDate: string; sort?: string }): Promise<{ rows: Array<Record<string, number | string>> } | { error: HttpResult }> {
  const r = await request(ctx, { hostKey: ANALYTICS, path: "/v2/reports", token, query: { ids: "channel==MINE", startDate: q.startDate, endDate: q.endDate, metrics: q.metrics, dimensions: q.dimensions, filters: q.filters, sort: q.sort } });
  const ok = okResponse(r);
  if (!ok) return { error: r };
  const cols = ((ok.body?.columnHeaders ?? []) as Array<{ name: string }>).map((c) => c.name);
  // "If no data is available for the given query, the rows element will be omitted from the response."
  const rows = ((ok.body?.rows ?? []) as unknown[][]).map((row) => Object.fromEntries(cols.map((c, i) => [c, row[i] as number | string])));
  return { rows };
}

/** ISO 8601 duration (PT#H#M#S, P#DT#H#M#S) to seconds; null when absent or unparseable. */
export function isoDurationSeconds(d: unknown): number | null {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(String(d ?? ""));
  if (!m || d === "P" || d === "PT") return null;
  return Number(m[1] ?? 0) * 86_400 + Number(m[2] ?? 0) * 3_600 + Number(m[3] ?? 0) * 60 + Number(m[4] ?? 0);
}

const bestThumbnail = (t: any): string | null => t?.maxres?.url ?? t?.standard?.url ?? t?.high?.url ?? t?.medium?.url ?? t?.default?.url ?? null;

async function download(ctx: ProviderContext, url: string, timeoutMs: number): Promise<{ bytes: Uint8Array; contentType: string | null } | { failure: FailureInfo }> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new DOMException("timeout", "TimeoutError")), timeoutMs);
  try {
    const res = await ctx.fetch(url, { method: "GET", signal: ac.signal, redirect: "follow" });
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (!res.ok) return { failure: { class: res.status >= 500 ? "transient" : "content_defect", status: res.status, message: `media download answered ${res.status}` } };
    return { bytes, contentType: res.headers.get("content-type") };
  } catch (e) {
    return { failure: { class: "transient", message: `media download failed: ${String((e as Error)?.message ?? e).slice(0, 160)}` } };
  } finally {
    clearTimeout(timer);
  }
}

function mediaOf(p: Record<string, any>): { url: string; mimeType: string | null } | null {
  const m = Array.isArray(p.media) ? p.media[0] : null;
  const url = typeof m === "string" ? m : typeof m?.url === "string" ? m.url : null;
  if (!url || !/^https:\/\//i.test(url)) return null;
  const mimeType = typeof m === "object" ? (m?.mimeType ?? m?.contentType ?? null) : null;
  return { url, mimeType: typeof mimeType === "string" ? mimeType : null };
}

/** The resumable session URI is followed only on the configured host or another https *.googleapis.com host. */
function sessionUri(ctx: ProviderContext, location: string | null): string | null {
  if (!location) return null;
  let u: URL;
  try {
    u = new URL(location, ctx.baseUrl(HOST));
  } catch {
    return null;
  }
  const base = new URL(ctx.baseUrl(HOST));
  if (u.origin === base.origin) return u.toString();
  return u.protocol === "https:" && /(^|\.)googleapis\.com$/i.test(u.hostname) ? u.toString() : null;
}

/**
 * Transport timeouts for media transfers. Not provider facts: an allowance of at least 1 Mbit/s with a two-minute
 * floor, so a large file is not cut off by the 30-second default meant for JSON calls.
 */
const transferTimeoutMs = (bytes: number) => Math.max(120_000, Math.ceil(bytes / 125_000) * 1_000);
const DOWNLOAD_TIMEOUT_MS = 600_000;

// ------------------------------------------------------------------------------------------------
// Writes.

async function insertVideo(ctx: ProviderContext, input: ExecuteInput): Promise<ExecuteResult> {
  const token = await ctx.credential(input.accountId);
  if (!token) return { outcome: "failed", failure: missingCredential(input.accountId) };
  const p = input.payload;
  const media = mediaOf(p);
  if (!media) return failed("content_defect", "a YouTube upload needs payload.media[0] with an https URL of the video file");
  const marker = await uploadMarker(input.actionKey);
  const tags = [...(Array.isArray(p.tags) ? p.tags.map(String) : []).filter((t: string) => t !== marker), marker];
  const meta: SnippetState = { title: String(p.title ?? "").trim(), description: String(p.description ?? p.text ?? ""), tags };
  const defect = metadataDefect(meta);
  if (defect) return failed("content_defect", defect);
  const privacyStatus = String(p.privacyStatus ?? "public");
  if (!PRIVACY.has(privacyStatus)) return failed("content_defect", `privacyStatus must be public, unlisted or private, not ${privacyStatus}`);

  // Every safety-relevant field is explicit: privacy always, the made-for-kids declaration always false (Legiit's
  // marketing is not child-directed), and the disclosures whenever the work declares them.
  const status: Record<string, unknown> = { privacyStatus, selfDeclaredMadeForKids: false };
  if (typeof p.containsSyntheticMedia === "boolean") status.containsSyntheticMedia = p.containsSyntheticMedia;
  const snippet: Record<string, unknown> = { title: meta.title, description: meta.description, tags: meta.tags };
  if (typeof p.categoryId === "string" && p.categoryId) snippet.categoryId = p.categoryId;
  if (typeof p.defaultLanguage === "string" && p.defaultLanguage) snippet.defaultLanguage = p.defaultLanguage;
  const resource: Record<string, unknown> = { snippet, status };
  const parts = ["snippet", "status"];
  if (typeof p.hasPaidProductPlacement === "boolean") {
    resource.paidProductPlacementDetails = { hasPaidProductPlacement: p.hasPaidProductPlacement };
    parts.push("paidProductPlacementDetails");
  }

  const file = await download(ctx, media.url, DOWNLOAD_TIMEOUT_MS);
  if ("failure" in file) return { outcome: "failed", failure: file.failure };
  if (!file.bytes.byteLength) return failed("content_defect", "the video file is empty");
  const isVideoType = (t: string | null) => !!t && (/^video\/[\w.+-]+$/i.test(t) || /^application\/octet-stream$/i.test(t));
  const fromHeader = file.contentType?.split(";")[0]?.trim() ?? null;
  const contentType = isVideoType(media.mimeType) ? media.mimeType! : isVideoType(fromHeader) ? fromHeader! : "application/octet-stream";

  // Step 1: open the resumable session. No video exists until the media is uploaded, so a failure here is an
  // ordinary failure and safe to retry.
  const init = await request(ctx, {
    hostKey: HOST, path: `${UP}/videos`, method: "POST", token, json: resource,
    query: { uploadType: "resumable", part: parts.join(",") },
    headers: { "x-upload-content-length": String(file.bytes.byteLength), "x-upload-content-type": contentType },
  });
  if (init.kind === "transport") return failed("transient", `upload session not opened (${init.error}); no video exists without the media upload`);
  if (init.status >= 500) return { outcome: "failed", failure: { ...failure(ctx, init), class: "transient" } };
  if (!okResponse(init)) return { outcome: "failed", failure: failure(ctx, init) };
  const uri = sessionUri(ctx, init.headers.get("location"));
  if (!uri) return failed("transient", "YouTube opened no usable upload session (missing or foreign Location header)");

  // Step 2: send the bytes. A lost response or a 5xx here may have created the video: unknown, never resent.
  const put = await request(ctx, { hostKey: HOST, path: uri, method: "PUT", token, raw: { body: file.bytes, contentType }, timeoutMs: transferTimeoutMs(file.bytes.byteLength) });
  if (put.kind === "response" && put.status === 308) return failed("transient", "YouTube reports the upload incomplete (308 Resume Incomplete); no video was created");
  return executeOutcome(ctx, put, (b) => ({ externalId: b?.id ?? null, publicUrl: b?.id ? watchUrl(b.id) : null }), { refine: refineFor(ctx) });
}

async function updateVideo(ctx: ProviderContext, input: ExecuteInput): Promise<ExecuteResult> {
  const token = await ctx.credential(input.accountId);
  if (!token) return { outcome: "failed", failure: missingCredential(input.accountId) };
  const p = input.payload;
  const lt = p.liveTarget as { assetId?: string; stateHash?: string } | null | undefined;
  const videoId = String(lt?.assetId ?? "").trim();
  if (!videoId) return failed("policy_denial", "a YouTube metadata change needs liveTarget.assetId (the approved video)");
  if (!lt?.stateHash) return failed("policy_denial", "a YouTube metadata change needs the approved live-target state hash");

  // Read the live target before writing.
  const r = await v3(ctx, token, "videos", { part: "snippet,status", id: videoId });
  const ok = okResponse(r);
  if (!ok) return { outcome: "failed", failure: r.kind === "transport" || r.status >= 500 ? { class: "transient", message: `could not read the live target (${statusOf(r)})` } : failure(ctx, r) };
  const live = ok.body?.items?.[0];
  if (!live) return failed("not_found", `video ${videoId} is not on the channel (videos.list returned no item)`);
  const current = snippetState(live.snippet);
  const target = targetState(p, current);
  const defect = metadataDefect(target);
  if (defect) return failed("content_defect", defect);
  // A retry after a partial success finds the approved change already live; anything else means the live target
  // moved since approval and nothing is written.
  const applied = sameState(current, target);
  if (!applied && (await youtubeStateHash(current)) !== lt.stateHash) return failed("policy_denial", "live target changed since approval");

  // The thumbnail is fetched and checked before anything is written, so a bad image never leaves a half-applied change.
  const thumbUrl = typeof p.thumbnailUrl === "string" ? p.thumbnailUrl : null;
  let thumb: { bytes: Uint8Array; contentType: string } | null = null;
  if (thumbUrl) {
    const img = await download(ctx, thumbUrl, DOWNLOAD_TIMEOUT_MS);
    if ("failure" in img) return { outcome: "failed", failure: img.failure };
    if (img.bytes.byteLength < 4 || img.bytes.byteLength > 50 * 1024 * 1024) return failed("content_defect", `thumbnail is ${img.bytes.byteLength} bytes; YouTube accepts 4 bytes to 50 MiB`);
    const t = (img.contentType ?? "").split(";")[0]!.trim().toLowerCase();
    thumb = { bytes: img.bytes, contentType: ["image/jpeg", "image/png", "application/octet-stream"].includes(t) ? t : "application/octet-stream" };
  }

  if (!applied) {
    // part=snippet requires title and categoryId and clears omitted description and tags; defaultLanguage is kept
    // when omitted, and carried anyway.
    const snippet: Record<string, unknown> = { title: target.title, description: target.description, tags: target.tags, categoryId: live.snippet?.categoryId };
    if (live.snippet?.defaultLanguage) snippet.defaultLanguage = live.snippet.defaultLanguage;
    const w = await request(ctx, { hostKey: HOST, path: `${V3}/videos`, method: "PUT", token, query: { part: "snippet" }, json: { id: videoId, snippet } });
    if (!okResponse(w)) return executeOutcome(ctx, w, () => null, { refine: refineFor(ctx) });
  }

  if (thumb) {
    const s = await request(ctx, { hostKey: HOST, path: `${UP}/thumbnails/set`, method: "POST", token, query: { videoId }, raw: { body: thumb.bytes, contentType: thumb.contentType }, timeoutMs: transferTimeoutMs(thumb.bytes.byteLength) });
    if (!okResponse(s)) {
      const res = executeOutcome(ctx, s, () => null, { refine: refineFor(ctx) });
      // A retry finds the snippet already live and sets only the thumbnail.
      if (res.outcome === "failed") res.failure.message = `the approved title, description and tags are live; the thumbnail was not set: ${res.failure.message}`;
      return res;
    }
  }
  return { outcome: "submitted", externalId: videoId, publicUrl: watchUrl(videoId), raw: summarise({ snippet: target, thumbnail: !!thumbUrl, alreadyLive: applied }) };
}

/** The approved "after" state: fields the change names replace the live ones; the rest are carried. */
function targetState(p: Record<string, any>, current: SnippetState): SnippetState {
  const title = typeof p.title === "string" && p.title.trim() ? p.title.trim() : current.title;
  const description = typeof p.description === "string" ? p.description : typeof p.text === "string" && p.text.trim() ? p.text : current.description;
  const tags = Array.isArray(p.tags) ? p.tags.map(String) : current.tags;
  return { title, description, tags };
}

async function replyToComment(ctx: ProviderContext, input: ExecuteInput): Promise<ExecuteResult> {
  const token = await ctx.credential(input.accountId);
  if (!token) return { outcome: "failed", failure: missingCredential(input.accountId) };
  const text = String(input.payload.text ?? "").trim();
  const parentId = String(input.payload.inReplyTo ?? "").trim();
  if (!parentId) return failed("policy_denial", "a YouTube reply needs the id of the top-level comment it answers");
  if (!text) return failed("content_defect", "empty reply text");
  const r = await request(ctx, { hostKey: HOST, path: `${V3}/comments`, method: "POST", token, query: { part: "snippet" }, json: { snippet: { parentId, textOriginal: text } } });
  return executeOutcome(ctx, r, (b) => ({ externalId: b?.id ?? null, publicUrl: b?.id ? commentUrl(b?.snippet?.videoId, b.id) : null }), { refine: refineFor(ctx) });
}

// ------------------------------------------------------------------------------------------------
// Reconciliation.

/** Status of a video read by its owner: processed and public, still processing, or not public. */
function judgeVideo(v: any): { state: "public" | "processing" | "not_public"; evidence: Record<string, unknown> } {
  const st = v?.status ?? {};
  const processing = v?.processingDetails?.processingStatus ?? null;
  const evidence = { uploadStatus: st.uploadStatus ?? null, privacyStatus: st.privacyStatus ?? null, failureReason: st.failureReason ?? null, rejectionReason: st.rejectionReason ?? null, processingStatus: processing };
  if (["failed", "rejected", "deleted"].includes(st.uploadStatus) || ["failed", "terminated"].includes(processing)) return { state: "not_public", evidence };
  if (st.privacyStatus !== "public") return { state: "not_public", evidence };
  if (st.uploadStatus !== "processed" || (processing && processing !== "succeeded")) return { state: "processing", evidence };
  return { state: "public", evidence };
}

/** Signed-out lookup of a video with the project's API key: returned and public means the public can see it. */
async function publicVideo(ctx: ProviderContext, id: string, check?: (v: any) => boolean): Promise<ReconcileResult | null> {
  const key = await ctx.credential(APP_KEY);
  if (!key) return { state: "submitted", evidence: { externalId: id, publicCheck: "no API key (app:youtube); the signed-out check is pending" } };
  const r = await v3Public(ctx, key, "videos", { part: "snippet,status", id });
  const ok = okResponse(r);
  if (!ok) return { state: "unknown", evidence: { externalId: id, signedOutLookup: statusOf(r) } };
  const v = ok.body?.items?.[0];
  if (!v || v.status?.privacyStatus !== "public") return { state: "delivered_not_public", evidence: { externalId: id, signedOutLookup: v ? `privacyStatus ${v.status?.privacyStatus}` : "not returned" } };
  if (check && !check(v)) return { state: "unknown", evidence: { externalId: id, signedOutLookup: "returned, but the public copy does not yet show the change" } };
  return null;
}

async function findUploadByMarker(ctx: ProviderContext, token: string, marker: string, payload: Record<string, any>, channelId: string): Promise<{ id: string; matchedOn: string } | null | "error"> {
  const up = await ownUploads(ctx, token, { maxItems: 50 });
  if (up.error) return "error";
  const vids = await videosByIds(ctx, token, up.items.map((x) => x.videoId), "snippet");
  if (vids.error) return "error";
  const mine = [...vids.videos.values()].filter((v) => !channelId || v.snippet?.channelId === channelId);
  const byMarker = mine.find((v) => (v.snippet?.tags ?? []).includes(marker));
  if (byMarker) return { id: byMarker.id, matchedOn: "reconciliation tag" };
  // Fallback: exact title and description, only when exactly one upload matches and it carries no other action's tag.
  const title = String(payload.title ?? "").trim();
  const description = String(payload.description ?? payload.text ?? "");
  const exact = mine.filter((v) => v.snippet?.title === title && String(v.snippet?.description ?? "") === description && !(v.snippet?.tags ?? []).some((t: string) => /^ov-[0-9a-f]{20}$/.test(t)));
  return exact.length === 1 ? { id: exact[0].id, matchedOn: "exact title and description" } : null;
}

async function reconcileInsert(ctx: ProviderContext, input: Parameters<ProviderAdapter["reconcile"]>[1]): Promise<ReconcileResult> {
  const token = await ctx.credential(input.accountId);
  if (!token) return { state: "unknown", evidence: { reason: "no credential to read the channel's uploads" } };
  let id = input.externalId;
  let matchedOn = "external id";
  if (!id) {
    const found = await findUploadByMarker(ctx, token, await uploadMarker(input.actionKey), input.payload, input.externalAccountId);
    if (found === "error") return { state: "unknown", evidence: { reason: "could not read the channel's uploads" } };
    if (!found) return { state: "not_found", evidence: { searched: "latest 50 uploads", matchedOn: "reconciliation tag, then exact title and description" } };
    id = found.id;
    matchedOn = found.matchedOn;
  }
  const r = await v3(ctx, token, "videos", { part: "snippet,status,processingDetails", id });
  const ok = okResponse(r);
  if (!ok) return { state: "unknown", evidence: { externalId: id, ownerRead: statusOf(r) } };
  const v = ok.body?.items?.[0];
  if (!v || (input.externalAccountId && v.snippet?.channelId && v.snippet.channelId !== input.externalAccountId)) return { state: "not_found", evidence: { externalId: id, ownerRead: "no such video on the channel" } };
  const judged = judgeVideo(v);
  const evidence = { externalId: id, matchedOn, ...judged.evidence };
  if (judged.state === "not_public") return { state: "delivered_not_public", evidence };
  if (judged.state === "processing") return { state: "submitted", evidence: { ...evidence, publicCheck: "processing" } };
  const pub = await publicVideo(ctx, id);
  if (pub) return { ...pub, evidence: { ...evidence, ...pub.evidence } } as ReconcileResult;
  return { state: "verified", externalId: id, publicUrl: watchUrl(id), evidence: { ...evidence, method: "owner read processed and public; signed-out API-key lookup returned it public" } };
}

async function reconcileUpdate(ctx: ProviderContext, input: Parameters<ProviderAdapter["reconcile"]>[1]): Promise<ReconcileResult> {
  const token = await ctx.credential(input.accountId);
  if (!token) return { state: "unknown", evidence: { reason: "no credential to read the video" } };
  const p = input.payload;
  const id = input.externalId ?? String(p.liveTarget?.assetId ?? "");
  if (!id) return { state: "not_found", evidence: { reason: "no video id" } };
  const r = await v3(ctx, token, "videos", { part: "snippet,status", id });
  const ok = okResponse(r);
  if (!ok) return { state: "unknown", evidence: { externalId: id, ownerRead: statusOf(r) } };
  const v = ok.body?.items?.[0];
  if (!v) return { state: "not_found", evidence: { externalId: id, ownerRead: "no such video" } };
  const live = snippetState(v.snippet);
  const want = targetState(p, live); // fields the change does not name compare equal to themselves
  const mismatched = (["title", "description", "tags"] as const).filter((k) => JSON.stringify(live[k]) !== JSON.stringify(want[k]));
  if (mismatched.length) return { state: "not_found", evidence: { externalId: id, readBack: "the approved change is not live", mismatched } };
  const evidence: Record<string, unknown> = { externalId: id, readBack: "title, description and tags equal the approved change", privacyStatus: v.status?.privacyStatus ?? null };
  if (typeof p.thumbnailUrl === "string") {
    // The API returns thumbnail URLs, not the image, so a thumbnail is evidenced only by thumbnails.set's own 2xx.
    // Without an external id that response was lost: the thumbnail outcome cannot be confirmed.
    if (!input.externalId) return { state: "unknown", evidence: { ...evidence, thumbnail: "outcome unconfirmed (response lost; not readable through the API)" } };
    evidence.thumbnail = "thumbnails.set answered 2xx";
  }
  if (v.status?.privacyStatus !== "public") return { state: "delivered_not_public", evidence };
  const pub = await publicVideo(ctx, id, (pv) => pv.snippet?.title === want.title);
  if (pub) return { ...pub, evidence: { ...evidence, ...pub.evidence } } as ReconcileResult;
  return { state: "verified", externalId: id, publicUrl: watchUrl(id), evidence: { ...evidence, method: "owner read-back equals the change; signed-out API-key lookup shows the new title" } };
}

async function reconcileReply(ctx: ProviderContext, input: Parameters<ProviderAdapter["reconcile"]>[1]): Promise<ReconcileResult> {
  const token = await ctx.credential(input.accountId);
  if (!token) return { state: "unknown", evidence: { reason: "no credential to read the comment" } };
  const parentId = String(input.payload.inReplyTo ?? "");
  let id = input.externalId;
  let matchedOn = "external id";
  if (!id) {
    // The response was lost: look for the account's reply with exactly this text among the parent's replies.
    const text = String(input.payload.text ?? "").trim();
    let pageToken: string | undefined;
    for (let page = 0; page < 20 && !id; page++) {
      const r = await v3(ctx, token, "comments", { part: "snippet", parentId, maxResults: 100, textFormat: "plainText", pageToken });
      const ok = okResponse(r);
      if (!ok) return { state: r.kind === "response" && r.status === 404 ? "not_found" : "unknown", evidence: { reason: "could not list the replies", status: statusOf(r) } };
      const hit = ((ok.body?.items ?? []) as any[]).find((c) => String(c.snippet?.textOriginal ?? c.snippet?.textDisplay ?? "").trim() === text && (!input.externalAccountId || c.snippet?.authorChannelId?.value === input.externalAccountId));
      if (hit) id = hit.id;
      pageToken = ok.body?.nextPageToken;
      if (!pageToken) break;
    }
    if (!id) return { state: "not_found", evidence: { searched: `replies to ${parentId}`, matchedOn: "exact text by the account" } };
    matchedOn = "exact text by the account";
  }
  const r = await v3(ctx, token, "comments", { part: "snippet", id, textFormat: "plainText" });
  const ok = okResponse(r);
  if (!ok) return { state: r.kind === "response" && r.status === 404 ? "not_found" : "unknown", evidence: { externalId: id, ownerRead: statusOf(r) } };
  const c = ok.body?.items?.[0];
  if (!c) return { state: "not_found", evidence: { externalId: id, ownerRead: "no such comment" } };
  const moderation = c.snippet?.moderationStatus ?? null; // populated when the comment is held for review
  const videoId = c.snippet?.videoId ?? null;
  const evidence = { externalId: id, matchedOn, moderationStatus: moderation, videoId };
  if (moderation && moderation !== "published") return { state: "delivered_not_public", evidence };
  // Signed-out check: the parent thread is public when a key-only commentThreads.list returns it (published threads
  // may be read with an API key); a reply among the returned replies is direct evidence.
  const key = await ctx.credential(APP_KEY);
  if (!key) return { state: "submitted", evidence: { ...evidence, publicCheck: "no API key (app:youtube); the signed-out check is pending" } };
  const t = await v3Public(ctx, key, "commentThreads", { part: "snippet,replies", id: c.snippet?.parentId ?? parentId, textFormat: "plainText" });
  const tok = okResponse(t);
  if (!tok) return { state: "unknown", evidence: { ...evidence, signedOutLookup: statusOf(t) } };
  const thread = tok.body?.items?.[0];
  if (!thread) return { state: "delivered_not_public", evidence: { ...evidence, signedOutLookup: "thread not returned" } };
  const shown = ((thread.replies?.comments ?? []) as any[]).some((x) => x.id === id);
  return { state: "verified", externalId: id, publicUrl: commentUrl(videoId, id), evidence: { ...evidence, signedOutLookup: shown ? "reply listed in the public thread" : "public thread returned (it lists at most 5 replies); owner read shows the reply published" } };
}

// ------------------------------------------------------------------------------------------------
// Reads.

async function searchRead(ctx: ProviderContext, token: string, input: { cursor: Record<string, unknown>; params: Record<string, unknown> }): Promise<ReadResult> {
  const query = String(input.params.query ?? "").trim();
  if (!query) return { items: [], cursor: input.cursor, usage: { reads: 0 } };
  const maxItems = clamp(Number(input.params.maxItems ?? 50), 1, 500);
  const results: any[] = [];
  let calls = 0;
  let pageToken: string | undefined;
  for (;;) {
    calls++;
    // unconfirmed: the current search.list page gives no range for maxResults; other list methods document 50 as the
    // per-page maximum, which is used here.
    const r = await v3(ctx, token, "search", {
      part: "snippet", q: query, type: "video", maxResults: Math.min(50, maxItems - results.length), pageToken,
      order: input.params.order as string | undefined, publishedAfter: input.params.publishedAfter as string | undefined, regionCode: input.params.regionCode as string | undefined, relevanceLanguage: input.params.relevanceLanguage as string | undefined,
    });
    const ok = okResponse(r);
    if (!ok) {
      if (!results.length) throw readFailure(ctx, r);
      break;
    }
    for (const it of ok.body?.items ?? []) if (it?.id?.videoId) results.push(it);
    pageToken = ok.body?.nextPageToken;
    if (!pageToken || results.length >= maxItems) break;
  }
  const hits = results.slice(0, maxItems);
  const ids = unique(hits.map((h) => String(h.id.videoId)));
  // Enrichment is best effort: a failed enrichment leaves numbers unknown (null), never zero.
  const vids = await videosByIds(ctx, token, ids, "snippet,statistics,paidProductPlacementDetails");
  calls += vids.calls;
  const channelIds = unique(hits.map((h) => String(h.snippet?.channelId ?? "")).filter(Boolean));
  const channels = new Map<string, any>();
  for (const batch of chunks(channelIds, 50)) {
    calls++;
    const ok = okResponse(await v3(ctx, token, "channels", { part: "snippet,statistics,contentDetails", id: batch.join(",") }));
    for (const ch of ok?.body?.items ?? []) if (ch?.id) channels.set(ch.id, ch);
  }
  // Baseline: one page of each channel's uploads playlist (the documented per-page maximum, 50, costs the same unit
  // as fewer), then their view counts in batches of 50 ids.
  const baselineSize = clamp(Number(input.params.baselineSize ?? 50), 3, 50);
  const recent = new Map<string, string[]>();
  for (const [cid, ch] of channels) {
    const uploads = ch.contentDetails?.relatedPlaylists?.uploads;
    if (!uploads) continue;
    calls++;
    const ok = okResponse(await v3(ctx, token, "playlistItems", { part: "contentDetails", playlistId: uploads, maxResults: baselineSize }));
    if (ok) recent.set(cid, ((ok.body?.items ?? []) as any[]).map((x) => String(x?.contentDetails?.videoId ?? "")).filter(Boolean));
  }
  const missing = unique([...recent.values()].flat()).filter((id) => !vids.videos.has(id));
  const stats = await videosByIds(ctx, token, missing, "statistics");
  calls += stats.calls;
  const viewsOf = (id: string) => count((vids.videos.get(id) ?? stats.videos.get(id))?.statistics?.viewCount);

  const items: DiscoveryItem[] = hits.map((h) => {
    const id = String(h.id.videoId);
    const v = vids.videos.get(id);
    const sn = v?.snippet ?? h.snippet ?? {};
    const cid = String(sn.channelId ?? h.snippet?.channelId ?? "");
    const ch = channels.get(cid);
    const description = String(sn.description ?? "").trim();
    const meta: Record<string, unknown> = {
      channelId: cid || null,
      channelTitle: sn.channelTitle ?? h.snippet?.channelTitle ?? ch?.snippet?.title ?? null,
      subscribers: ch?.statistics?.hiddenSubscriberCount ? null : count(ch?.statistics?.subscriberCount),
      channelRecentViews: recent.has(cid) ? recent.get(cid)!.filter((x) => x !== id).map(viewsOf).filter((n): n is number => n !== null) : [],
      // The channel's own words and declared location (channels.list snippet.description and snippet.country, both
      // documented): a creator's audience and any business address are read from what the creator published.
      channelDescription: typeof ch?.snippet?.description === "string" ? ch.snippet.description.slice(0, 2000) : null,
      channelCountry: typeof ch?.snippet?.country === "string" && /^[A-Z]{2}$/.test(ch.snippet.country) ? ch.snippet.country : null,
      channelUrl: cid ? (typeof ch?.snippet?.customUrl === "string" && /^@[\w.-]+$/.test(ch.snippet.customUrl) ? `https://www.youtube.com/${ch.snippet.customUrl}` : `https://www.youtube.com/channel/${cid}`) : null,
      topic: null,
      liveBroadcastContent: h.snippet?.liveBroadcastContent ?? null,
    };
    // Only the documented field: paidProductPlacementDetails.hasPaidProductPlacement, when the API returns it.
    const paid = v?.paidProductPlacementDetails?.hasPaidProductPlacement;
    if (typeof paid === "boolean") meta.sponsored = paid;
    return {
      externalId: id,
      observedAt: sn.publishedAt ?? h.snippet?.publishedAt ?? new Date(0).toISOString(),
      url: watchUrl(id),
      text: description ? `${sn.title ?? ""}\n\n${description.slice(0, 300)}` : String(sn.title ?? ""),
      kind: "video",
      author: (meta.channelTitle as string | null) ?? null,
      metrics: { views: count(v?.statistics?.viewCount), likes: count(v?.statistics?.likeCount), comments: count(v?.statistics?.commentCount) },
      meta,
    };
  });
  return { items, cursor: input.cursor, usage: { reads: calls } };
}

/** Peaks in the audience retention curve: each rise of audienceWatchRatio from a trough to the next local maximum. */
export function retentionPeaks(rows: Array<{ ratio: number; watch: number; relative: number | null }>, durationSeconds: number): Array<{ startSeconds: number; endSeconds: number; relative: number; audienceWatchRatio: number; relativeRetentionPerformance: number | null }> {
  const pts = [...rows].sort((a, b) => a.ratio - b.ratio);
  const out: Array<{ startSeconds: number; endSeconds: number; relative: number; audienceWatchRatio: number; relativeRetentionPerformance: number | null }> = [];
  let i = 1;
  while (i < pts.length) {
    if (pts[i]!.watch > pts[i - 1]!.watch) {
      const trough = pts[i - 1]!;
      let k = i;
      while (k + 1 < pts.length && pts[k + 1]!.watch > pts[k]!.watch) k++;
      const peak = pts[k]!;
      if (trough.watch > 0) {
        // Each elapsedVideoTimeRatio value is the exclusive end of its interval, so the rise spans (trough, peak].
        out.push({ startSeconds: Math.round(trough.ratio * durationSeconds), endSeconds: Math.round(peak.ratio * durationSeconds), relative: Number((peak.watch / trough.watch).toFixed(4)), audienceWatchRatio: peak.watch, relativeRetentionPerformance: peak.relative });
      }
      i = k + 1;
    } else i++;
  }
  return out;
}

/** The curve's own point-to-point variation: a robust estimate of the noise in audienceWatchRatio from the median
 * absolute successive difference (divided by 0.6745·√2, which makes it a standard-deviation estimate for independent
 * noise), so a consumer can tell a real rise from the curve's ordinary wobble. */
export function retentionNoise(rows: Array<{ ratio: number; watch: number }>): number | null {
  const pts = [...rows].sort((a, b) => a.ratio - b.ratio);
  if (pts.length < 3) return null;
  const diffs = pts.slice(1).map((p, i) => Math.abs(p.watch - pts[i]!.watch)).sort((a, b) => a - b);
  const m = Math.floor(diffs.length / 2);
  const med = diffs.length % 2 ? diffs[m]! : (diffs[m - 1]! + diffs[m]!) / 2;
  return Number((med / (0.6745 * Math.SQRT2)).toFixed(6));
}

async function ownVideosRead(ctx: ProviderContext, token: string, input: { cursor: Record<string, unknown>; params: Record<string, unknown> }): Promise<ReadResult> {
  const maxItems = clamp(Number(input.params.maxItems ?? 50), 1, 500);
  const up = await ownUploads(ctx, token, { maxItems });
  if (up.error) throw readFailure(ctx, up.error);
  const vids = await videosByIds(ctx, token, up.items.map((x) => x.videoId), "snippet,statistics,status,contentDetails");
  if (vids.error && !vids.videos.size) throw readFailure(ctx, vids.error);
  let calls = up.calls + vids.calls;
  const now = ctx.now();
  const today = pacificDate(now);
  const videos = up.items.map((x) => vids.videos.get(x.videoId)).filter(Boolean) as any[];

  // Day-level views since publish, one report per video (the time-based report takes a single `video` filter value
  // set and has no per-video dimension), and the audience retention report (a single video id per request).
  const daily = new Map<string, { pubDay: string; views: Map<string, number> }>();
  const peaks = new Map<string, ReturnType<typeof retentionPeaks>>();
  const noise = new Map<string, number | null>();
  let analyticsProblem: string | null = null;
  let dataEnd: string | null = null;
  for (const v of videos) {
    const pub = v.snippet?.publishedAt ? new Date(v.snippet.publishedAt) : null;
    if (!pub) continue;
    const startDate = pacificDate(pub);
    calls++;
    const d = await report(ctx, token, { metrics: "views", dimensions: "day", filters: `video==${v.id}`, startDate, endDate: today, sort: "day" });
    if ("error" in d) {
      analyticsProblem ??= failure(ctx, d.error).class;
    } else if (d.rows.length) {
      const m = new Map(d.rows.map((row) => [String(row.day), Number(row.views ?? 0)]));
      daily.set(v.id, { pubDay: startDate, views: m });
      for (const day of m.keys()) if (!dataEnd || day > dataEnd) dataEnd = day;
    }
    const duration = isoDurationSeconds(v.contentDetails?.duration);
    if (duration && duration > 0) {
      calls++;
      const ret = await report(ctx, token, { metrics: "audienceWatchRatio,relativeRetentionPerformance", dimensions: "elapsedVideoTimeRatio", filters: `video==${v.id}`, startDate, endDate: today, sort: "elapsedVideoTimeRatio" });
      if ("error" in ret) analyticsProblem ??= failure(ctx, ret.error).class;
      else {
        const pts = ret.rows.map((row) => ({ ratio: Number(row.elapsedVideoTimeRatio), watch: Number(row.audienceWatchRatio), relative: row.relativeRetentionPerformance === undefined ? null : Number(row.relativeRetentionPerformance) }));
        peaks.set(v.id, retentionPeaks(pts, duration));
        noise.set(v.id, retentionNoise(pts));
      }
    }
  }

  const items: DiscoveryItem[] = [];
  for (const v of videos) {
    const sn = v.snippet ?? {};
    const state = snippetState(sn);
    const publishedAt: string | null = sn.publishedAt ?? null;
    // Age in whole days since publish. Another own video's views over its first `ageDays` Pacific days is the
    // same-age comparison; a video is compared only when that window is complete in the Analytics data.
    const ageDays = publishedAt ? Math.floor((now.getTime() - Date.parse(publishedAt)) / 86_400_000) : 0;
    const sameAgeViews: number[] = [];
    if (ageDays >= 1 && dataEnd) {
      for (const [otherId, series] of daily) {
        if (otherId === v.id) continue;
        const windowEnd = addDays(series.pubDay, ageDays - 1);
        if (windowEnd > dataEnd) continue;
        let sum = 0;
        for (let day = series.pubDay; day <= windowEnd; day = addDays(day, 1)) sum += series.views.get(day) ?? 0;
        sameAgeViews.push(sum);
      }
    }
    items.push({
      externalId: v.id,
      observedAt: publishedAt ?? new Date(0).toISOString(),
      url: watchUrl(v.id),
      text: state.title,
      kind: "video",
      author: sn.channelTitle ?? null,
      metrics: { views: count(v.statistics?.viewCount), likes: count(v.statistics?.likeCount), comments: count(v.statistics?.commentCount) },
      meta: {
        title: state.title,
        description: state.description,
        tags: state.tags,
        thumbnail: bestThumbnail(sn.thumbnails),
        categoryId: sn.categoryId ?? null,
        stateHash: await youtubeStateHash(state),
        privacyStatus: v.status?.privacyStatus ?? null,
        uploadStatus: v.status?.uploadStatus ?? null,
        durationSeconds: isoDurationSeconds(v.contentDetails?.duration),
        ageDays,
        sameAgeViews,
        retentionPeaks: peaks.get(v.id) ?? [],
        retentionNoise: noise.get(v.id) ?? null,
        analytics: analyticsProblem ? `unavailable: ${analyticsProblem}` : "ok",
        analyticsDataThrough: dataEnd,
      },
    });
  }
  return { items, cursor: input.cursor, usage: { reads: calls } };
}

async function historyRead(ctx: ProviderContext, token: string, input: { cursor: Record<string, unknown>; params: Record<string, unknown> }): Promise<ReadResult> {
  const since = input.params.since ? new Date(String(input.params.since)) : null;
  const up = await ownUploads(ctx, token, { maxItems: clamp(Number(input.params.maxItems ?? 800), 1, 5_000), since: since && Number.isFinite(since.getTime()) ? since : null });
  if (up.error) throw readFailure(ctx, up.error);
  const vids = await videosByIds(ctx, token, up.items.map((x) => x.videoId), "snippet,statistics,status");
  if (vids.error && !vids.videos.size && up.items.length) throw readFailure(ctx, vids.error);
  const items: DiscoveryItem[] = up.items.map((x) => {
    const v = vids.videos.get(x.videoId);
    return {
      externalId: x.videoId,
      observedAt: x.publishedAt ?? v?.snippet?.publishedAt ?? new Date(0).toISOString(),
      url: watchUrl(x.videoId),
      text: String(v?.snippet?.title ?? ""),
      kind: "video",
      author: v?.snippet?.channelTitle ?? null,
      metrics: { views: count(v?.statistics?.viewCount), likes: count(v?.statistics?.likeCount), comments: count(v?.statistics?.commentCount) },
      meta: { privacyStatus: v?.status?.privacyStatus ?? null, uploadStatus: v?.status?.uploadStatus ?? null },
    };
  });
  return { items, cursor: {}, usage: { reads: up.calls + vids.calls } };
}

function commentItem(c: any, kind: "comment" | "reply", threadId: string, canReply: boolean | null): DiscoveryItem {
  const s = c.snippet ?? {};
  const videoId = s.videoId ?? null;
  return {
    externalId: String(c.id),
    observedAt: s.publishedAt ?? new Date(0).toISOString(),
    url: commentUrl(videoId, String(c.id)) ?? (videoId ? watchUrl(videoId) : ""),
    text: String(s.textOriginal ?? s.textDisplay ?? ""),
    kind,
    author: s.authorDisplayName ?? null,
    metrics: { likes: count(s.likeCount) },
    meta: { threadId, videoId, parentId: s.parentId ?? null, authorChannelId: s.authorChannelId?.value ?? null, canReply, moderationStatus: s.moderationStatus ?? null, updatedAt: s.updatedAt ?? null },
  };
}

async function commentsRead(ctx: ProviderContext, token: string, input: { externalAccountId: string | null; cursor: Record<string, unknown>; params: Record<string, unknown> }): Promise<ReadResult> {
  let channelId = input.externalAccountId ?? "";
  let calls = 0;
  if (!channelId) {
    calls++;
    const ch = await myChannel(ctx, token, "id");
    if (ch.error) throw readFailure(ctx, ch.error);
    channelId = ch.channel?.id ?? "";
    if (!channelId) return { items: [], cursor: input.cursor, usage: { reads: calls } };
  }
  const sinceIso = (input.cursor.since as string | undefined) ?? (input.params.since as string | undefined);
  const since = sinceIso ? Date.parse(sinceIso) : null;
  const isNew = (c: any) => since === null || Date.parse(c?.snippet?.publishedAt ?? "") > since;
  const notMine = (c: any) => c?.snippet?.authorChannelId?.value !== channelId;
  // With a cursor every comment newer than it is read, so nothing between two reads is skipped; maxItems bounds only a
  // first read without one.
  const maxItems = since === null ? clamp(Number(input.params.maxItems ?? 500), 1, 5_000) : Number.POSITIVE_INFINITY;
  const items: DiscoveryItem[] = [];
  let newest = since;
  const seen = (c: any) => {
    const t = Date.parse(c?.snippet?.publishedAt ?? "");
    if (Number.isFinite(t) && (newest === null || t > newest)) newest = t;
  };
  let pageToken: string | undefined;
  for (;;) {
    calls++;
    const r = await v3(ctx, token, "commentThreads", { part: "snippet,replies", allThreadsRelatedToChannelId: channelId, order: "time", maxResults: 100, textFormat: "plainText", pageToken });
    const ok = okResponse(r);
    // A failed page fails the whole read, so the cursor never moves past comments that were not read.
    if (!ok) throw readFailure(ctx, r);
    let pageHasNew = false;
    for (const t of (ok.body?.items ?? []) as any[]) {
      const top = t.snippet?.topLevelComment;
      if (!top) continue;
      const threadId = String(top.id ?? t.id);
      const canReply = typeof t.snippet?.canReply === "boolean" ? t.snippet.canReply : null;
      seen(top);
      if (isNew(top)) {
        pageHasNew = true;
        if (notMine(top)) items.push(commentItem(top, "comment", threadId, canReply));
      }
      // A thread carries at most five replies; the rest come from comments.list with parentId.
      let replies = (t.replies?.comments ?? []) as any[];
      const total = Number(t.snippet?.totalReplyCount ?? replies.length);
      if (total > replies.length) {
        const all: any[] = [];
        let rt: string | undefined;
        for (;;) {
          calls++;
          const rres = await v3(ctx, token, "comments", { part: "snippet", parentId: threadId, maxResults: 100, textFormat: "plainText", pageToken: rt });
          const rr = okResponse(rres);
          if (!rr) throw readFailure(ctx, rres);
          all.push(...(rr.body?.items ?? []));
          rt = rr.body?.nextPageToken;
          if (!rt) break;
        }
        if (all.length) replies = all;
      }
      for (const c of replies) {
        seen(c);
        if (!isNew(c)) continue;
        pageHasNew = true;
        if (notMine(c)) items.push(commentItem(c, "reply", threadId, canReply));
      }
    }
    pageToken = ok.body?.nextPageToken;
    // unconfirmed: commentThreads.list documents order=time without saying whether a new reply moves its thread up;
    // the scan stops at the first page with nothing newer than the cursor.
    if (!pageToken || items.length >= maxItems || (since !== null && !pageHasNew)) break;
  }
  return { items: since === null ? items.slice(0, maxItems) : items, cursor: { since: newest === null ? sinceIso ?? null : new Date(newest).toISOString() }, usage: { reads: calls } };
}

const validTime = (t: unknown): t is string => typeof t === "string" && t !== "" && Number.isFinite(Date.parse(t));

/**
 * The authorized channel's scheduled live streams, each a first-party event record. search.list names the channel by
 * channelId with type=video and eventType=upcoming (eventType needs type=video, and forMine cannot be combined with
 * channelId or video filters); videos.list (snippet, liveStreamingDetails) then gives each video's current state. Only
 * a video that is still upcoming (snippet.liveBroadcastContent, which a video resource reports as live, none or
 * upcoming) with a valid liveStreamingDetails.scheduledStartTime is returned: one that went live or ended since the
 * search, or has no scheduled start, is skipped. An empty or absent scheduledEndTime means the broadcast is scheduled
 * to continue indefinitely (null here).
 */
async function upcomingLiveRead(ctx: ProviderContext, token: string, input: { externalAccountId: string | null; cursor: Record<string, unknown>; params: Record<string, unknown> }): Promise<ReadResult> {
  let channelId = input.externalAccountId ?? "";
  let calls = 0;
  if (!channelId) {
    calls++;
    const ch = await myChannel(ctx, token, "id");
    if (ch.error) throw readFailure(ctx, ch.error);
    channelId = ch.channel?.id ?? "";
    if (!channelId) return { items: [], cursor: input.cursor, usage: { reads: calls } };
  }
  const maxItems = clamp(Number(input.params.maxItems ?? 50), 1, 500);
  const ids = new Set<string>();
  let pageToken: string | undefined;
  for (;;) {
    calls++;
    // unconfirmed: the current search.list page gives no range for maxResults; other list methods document 50 as the
    // per-page maximum, which is used here.
    const r = await v3(ctx, token, "search", { part: "snippet", channelId, type: "video", eventType: "upcoming", maxResults: Math.min(50, maxItems - ids.size), pageToken });
    const ok = okResponse(r);
    if (!ok) {
      if (!ids.size) throw readFailure(ctx, r);
      break;
    }
    for (const it of ok.body?.items ?? []) if (it?.id?.videoId && ids.size < maxItems) ids.add(String(it.id.videoId));
    pageToken = ok.body?.nextPageToken;
    if (!pageToken || ids.size >= maxItems) break;
  }
  const vids = await videosByIds(ctx, token, [...ids], "snippet,liveStreamingDetails");
  calls += vids.calls;
  if (vids.error && !vids.videos.size) throw readFailure(ctx, vids.error);

  const observedAt = ctx.now().toISOString();
  const found: Array<{ at: number; item: DiscoveryItem }> = [];
  for (const id of ids) {
    const v = vids.videos.get(id);
    const sn = v?.snippet ?? {};
    const start = v?.liveStreamingDetails?.scheduledStartTime;
    // unconfirmed: the docs do not say whether a scheduled Premiere is returned by eventType=upcoming; one that is
    // upcoming with a scheduled start is listed like any scheduled stream.
    if (!v || sn.liveBroadcastContent !== "upcoming" || !validTime(start)) continue;
    if (sn.channelId && sn.channelId !== channelId) continue;
    const end = v.liveStreamingDetails?.scheduledEndTime;
    const title = String(sn.title ?? "");
    found.push({
      at: Date.parse(start),
      // One reading per stream and scheduled time: a rescheduled stream is a new reading, so the record kept from it
      // is brought up to date (the source's signals are unique per external id).
      item: {
        externalId: `${id}@${start}`,
        observedAt,
        url: watchUrl(id),
        text: title,
        kind: "scheduled_live",
        meta: { videoId: id, title, description: String(sn.description ?? "").slice(0, 2000), channelId: String(sn.channelId ?? channelId), channelTitle: sn.channelTitle ?? null, scheduledStartTime: start, scheduledEndTime: validTime(end) ? end : null, liveBroadcastContent: sn.liveBroadcastContent },
      },
    });
  }
  const items = found.sort((a, b) => a.at - b.at).map((x) => x.item);
  return { items, cursor: { readAt: observedAt }, usage: { reads: calls } };
}

// ------------------------------------------------------------------------------------------------

const VIDEO_METRICS = ["views", "likes", "comments", "shares", "engagements", "watch_time_minutes", "average_view_seconds", "impressions", "ctr"] as const;

export const youtubeAdapter: ProviderAdapter = {
  id: "youtube",
  hostKeys: [HOST, ANALYTICS],
  operations: YOUTUBE_OPERATIONS,

  async execute(ctx, input): Promise<ExecuteResult> {
    switch (input.operation) {
      case "youtube.videos.insert":
        return insertVideo(ctx, input);
      case "youtube.videos.update":
        return updateVideo(ctx, input);
      case "youtube.comments.reply":
        return replyToComment(ctx, input);
      default:
        return failed("policy_denial", `unknown write operation ${input.operation}`);
    }
  },

  async reconcile(ctx, input): Promise<ReconcileResult> {
    switch (input.operation) {
      case "youtube.videos.insert":
        return reconcileInsert(ctx, input);
      case "youtube.videos.update":
        return reconcileUpdate(ctx, input);
      case "youtube.comments.reply":
        return reconcileReply(ctx, input);
      default:
        return { state: "unknown", evidence: { reason: `unknown operation ${input.operation}` } };
    }
  },

  async read(ctx, input): Promise<ReadResult> {
    const token = input.accountId ? await ctx.credential(input.accountId) : null;
    if (!token) throw Object.assign(new Error("youtube read: no credential"), { failure: missingCredential(input.accountId) });
    switch (input.operation) {
      case "youtube.search.list":
        return searchRead(ctx, token, input);
      case "youtube.channel.videos":
        return ownVideosRead(ctx, token, input);
      case "youtube.channel.history":
        return historyRead(ctx, token, input);
      case "youtube.comments.read":
        return commentsRead(ctx, token, input);
      case "youtube.live.upcoming":
        return upcomingLiveRead(ctx, token, input);
      default:
        throw new Error(`youtube: unknown read operation ${input.operation}`);
    }
  },

  /**
   * Videos: YouTube Analytics totals since publish per video (ids=channel==MINE, filters=video==ID).
   * engagements = likes + comments + shares (all three reported, otherwise null). The Analytics API exposes no
   * thumbnail impressions or click-through rate, so impressions and ctr are always null. Replies: likeCount from
   * comments.list; everything else null.
   */
  async metrics(ctx, input): Promise<{ items: MetricItem[] }> {
    const observedAt = ctx.now().toISOString();
    const token = await ctx.credential(input.accountId);
    const item = (externalId: string, metric: string, value: number | null): MetricItem => ({ externalId, metric, value, observedAt });
    if (input.operation === "youtube.comments.reply") {
      const likes = new Map<string, number | null>();
      if (token) {
        for (const batch of chunks(input.externalIds, 50)) {
          const ok = okResponse(await v3(ctx, token, "comments", { part: "snippet", id: batch.join(",") }));
          for (const c of ok?.body?.items ?? []) likes.set(c.id, count(c.snippet?.likeCount));
        }
      }
      return { items: input.externalIds.flatMap((id) => [item(id, "likes", likes.get(id) ?? null), item(id, "replies", null)]) };
    }
    const unknown = (id: string) => VIDEO_METRICS.map((m) => item(id, m, null));
    if (!token || !input.externalIds.length) return { items: input.externalIds.flatMap(unknown) };
    const vids = await videosByIds(ctx, token, input.externalIds, "snippet");
    const today = pacificDate(ctx.now());
    const items: MetricItem[] = [];
    for (const id of input.externalIds) {
      const pub = vids.videos.get(id)?.snippet?.publishedAt;
      if (!pub) {
        items.push(...unknown(id));
        continue;
      }
      const r = await report(ctx, token, { metrics: "views,likes,comments,shares,estimatedMinutesWatched,averageViewDuration", filters: `video==${id}`, startDate: pacificDate(new Date(pub)), endDate: today });
      const row = "rows" in r ? r.rows[0] : undefined;
      if (!row) {
        items.push(...unknown(id));
        continue;
      }
      const n = (k: string) => (row[k] === undefined || row[k] === null || !Number.isFinite(Number(row[k])) ? null : Number(row[k]));
      const [likes, comments, shares] = [n("likes"), n("comments"), n("shares")];
      items.push(
        item(id, "views", n("views")),
        item(id, "likes", likes),
        item(id, "comments", comments),
        item(id, "shares", shares),
        item(id, "engagements", likes !== null && comments !== null && shares !== null ? likes + comments + shares : null),
        item(id, "watch_time_minutes", n("estimatedMinutesWatched")),
        item(id, "average_view_seconds", n("averageViewDuration")),
        item(id, "impressions", null),
        item(id, "ctr", null),
      );
    }
    return { items };
  },

  async probe(ctx, input) {
    // Read-only: channels.list mine=true, plus a one-day Analytics report for the operation that depends on it.
    const token = await ctx.credential(input.accountId);
    if (!token) return { ok: false, detail: "no credential for this account" };
    const ch = await myChannel(ctx, token, "id");
    if (ch.error) {
      const f = failure(ctx, ch.error);
      return { ok: false, detail: `${f.class}: ${f.message}` };
    }
    if (!ch.channel?.id) return { ok: false, detail: "the connected Google account has no YouTube channel" };
    if (input.externalAccountId && ch.channel.id !== input.externalAccountId) return { ok: false, detail: `the token belongs to channel ${ch.channel.id}, not ${input.externalAccountId}` };
    if (input.operation === "youtube.channel.videos") {
      const today = pacificDate(ctx.now());
      const r = await report(ctx, token, { metrics: "views", filters: "", startDate: today, endDate: today });
      if ("error" in r) {
        const f = failure(ctx, r.error);
        return { ok: false, detail: `YouTube Analytics: ${f.class}: ${f.message}` };
      }
    }
    return { ok: true, detail: "channels.list mine=true succeeded (write scopes are confirmed by the connection's granted scopes)" };
  },
};
