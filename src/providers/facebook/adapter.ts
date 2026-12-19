/**
 * Facebook Page adapter (Graph API, Pages API). Written against Meta's first-party developer documentation on
 * developers.facebook.com, read 2026-12-19. The current Graph API version on that date is v27.0 (Graph API
 * changelog); the base URL carries the version (see HOSTS in ./index.ts), request paths do not.
 *
 * Authentication: every Page call uses the Page access token stored for the Overvoid account (the Page id is the
 * account's external id). Public verification uses the app access token ("app:facebook" in the vault): an app
 * token is not a person with a role on the app, so a post it can read is not limited to app roles. Content an app
 * creates while it is in Development mode "can only be seen by role users" (App modes page); Overvoid reports such
 * posts as delivered_not_public, never verified. Page post oEmbed was deprecated on Nov 3, 2025 and is not used.
 *
 * Facebook Groups: the Groups API (publish_to_groups) was removed on April 22, 2024 (v19 changelog). There is no
 * Group posting operation; see FACEBOOK_GROUPS_RESTRICTION.
 *
 * The Graph error helpers below (graphRefine, graphFailure, graphOutcome, graphUsageResetSeconds) are shared by the
 * Instagram and Threads adapters, which use the same error envelope and rate-limit headers.
 */
import type { FailureInfo } from "../../core/recovery";
import { executeOutcome, failureOf, missingCredential, okResponse, redact, request, statusOf, type HttpResult } from "../http";
import type { DiscoveryItem, ExecuteResult, MetricItem, OperationSpec, ProviderAdapter, ProviderContext, ReadResult, ReconcileResult, Restriction } from "../types";

const READ_AT = "2026-12-19";
export const GRAPH_VERSION = "v27.0";
export const SOURCES = {
  changelog: "https://developers.facebook.com/docs/graph-api/changelog",
  v27: "https://developers.facebook.com/documentation/development/graph-api/changelog/version27.0",
  postsGuide: "https://developers.facebook.com/documentation/pages-api/posts.md",
  feed: "https://developers.facebook.com/docs/graph-api/reference/page/feed",
  photos: "https://developers.facebook.com/docs/graph-api/reference/page/photos",
  publishedPosts: "https://developers.facebook.com/docs/graph-api/reference/page/published_posts",
  pagePost: "https://developers.facebook.com/docs/graph-api/reference/page-post",
  commentsGuide: "https://developers.facebook.com/documentation/pages-api/comments-mentions.md",
  objectComments: "https://developers.facebook.com/docs/graph-api/reference/object/comments",
  comment: "https://developers.facebook.com/docs/graph-api/reference/comment",
  pagination: "https://developers.facebook.com/docs/graph-api/results",
  fieldExpansion: "https://developers.facebook.com/docs/graph-api/guides/field-expansion",
  errors: "https://developers.facebook.com/docs/graph-api/guides/error-handling",
  pagesErrors: "https://developers.facebook.com/documentation/pages-api/error-codes.md",
  rateLimits: "https://developers.facebook.com/docs/graph-api/overview/rate-limiting",
  appModes: "https://developers.facebook.com/documentation/development/build-and-test/app-modes.md",
  accessLevels: "https://developers.facebook.com/documentation/development/graph-api/overview/access-levels.md",
  pagesOverview: "https://developers.facebook.com/documentation/pages-api/overview.md",
  createApp: "https://developers.facebook.com/documentation/pages-api/create-an-app.md",
  ppca: "https://developers.facebook.com/documentation/development/features-reference/page-public-content-access.md",
  application: "https://developers.facebook.com/docs/graph-api/reference/application",
  insightsGuide: "https://developers.facebook.com/documentation/pages-api/platforminsights/page.md",
  insights: "https://developers.facebook.com/docs/graph-api/reference/insights",
  deprecatedMetrics: "https://developers.facebook.com/documentation/pages-api/platforminsights/page/deprecated-metrics.md",
  reachDeprecation: "https://developers.facebook.com/blog/post/2026/02/18/introducing-graph-api-v25-and-marketing-api-v25/",
  groupsRemoved: "https://developers.facebook.com/documentation/development/graph-api/changelog/version19.0.md",
  oembedDeprecated: "https://developers.facebook.com/docs/graph-api/changelog/non-versioned-changes/nvc-2025",
  devPolicy: "https://developers.facebook.com/devpolicy/",
} as const;
const src = (url: string) => ({ url, readAt: READ_AT });
const API = `https://graph.facebook.com/${GRAPH_VERSION}`;

// ---------------------------------------------------------------------------------------------------------------
// Shared Graph API error handling (also used by the Instagram and Threads adapters).
// ---------------------------------------------------------------------------------------------------------------

/** The Graph error envelope: {error:{message,type,code,error_subcode,error_user_title,error_user_msg,fbtrace_id}}. */
export function graphError(body: any): { code: number; subcode: number; type: string; message: string } | null {
  const e = body?.error;
  if (!e || typeof e !== "object") return null;
  return { code: Number(e.code ?? 0), subcode: Number(e.error_subcode ?? 0), type: String(e.type ?? ""), message: redact(String(e.error_user_msg ?? e.message ?? "")).slice(0, 200) };
}

/** Token-related subcodes on the error-handling page: 458 app not installed, 459 checkpointed, 460 password changed,
 * 463 expired, 464 unconfirmed user, 467 invalid token, 492 invalid session (no role on the Page). */
const AUTH_SUBCODES = new Set([458, 459, 460, 463, 464, 467, 492]);
/** Throttling codes on the rate-limiting page: 4 app, 17 user, 32 Pages user/app, 613 custom; BUC 80001 Pages,
 * 80002 Instagram, 80005 LeadGen, 80006 Messenger. 341 is "Application limit reached" on the error-handling page. */
const RATE_CODES = new Set([4, 17, 32, 341, 613, 80001, 80002, 80005, 80006]);

export function graphRefine(status: number, body: any): Partial<FailureInfo> | null {
  const e = graphError(body);
  if (!e) return status === 401 ? { class: "auth_expired", message: "Meta rejected the access token (401)." } : null;
  const tag = `Graph error ${e.code}${e.subcode ? `/${e.subcode}` : ""}: ${e.message}`;
  if (e.code === 190 || e.code === 102 || AUTH_SUBCODES.has(e.subcode)) return { class: "auth_expired", message: `${tag}. Reconnect the account.` };
  if (RATE_CODES.has(e.code)) return { class: "rate_limited", message: tag };
  if (e.code === 10 || (e.code >= 200 && e.code <= 299) || e.code === 3) return { class: "setup_required", message: `${tag}. The token lacks a permission, Page task or feature this operation needs.` };
  if (e.code === 368) return { class: "hard_refusal", message: `${tag} (temporarily blocked for policy violations).` };
  if (e.code === 506) return { class: "content_defect", message: `${tag} (duplicate post: the same content cannot be published consecutively).` };
  if (e.code === 1609005) return { class: "content_defect", message: `${tag} (error posting the link).` };
  if (e.code === 1 || e.code === 2) return { class: "transient", message: tag };
  if (e.code === 100 && e.subcode === 33) return { class: "not_found", message: `${tag} (object does not exist or cannot be loaded).` };
  if (e.code === 100) return { class: "content_defect", message: tag };
  return null;
}

/**
 * Seconds until access returns, from X-Business-Use-Case-Usage ("estimated_time_to_regain_access", minutes; the
 * header may hold several business objects, the longest wait wins). X-App-Usage carries percentages only and no
 * reset time, so it never sets a wait.
 */
export function graphUsageResetSeconds(headers: Headers | null): number | null {
  const raw = headers?.get("x-business-use-case-usage");
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, Array<{ estimated_time_to_regain_access?: number }>>;
    let minutes: number | null = null;
    for (const list of Object.values(parsed)) for (const x of Array.isArray(list) ? list : []) if (typeof x?.estimated_time_to_regain_access === "number") minutes = Math.max(minutes ?? 0, x.estimated_time_to_regain_access);
    return minutes === null ? null : minutes * 60;
  } catch {
    return null;
  }
}

type Refine = (status: number, body: any) => Partial<FailureInfo> | null;

function withUsageReset(f: FailureInfo, r: HttpResult): FailureInfo {
  if (f.class === "rate_limited" && r.kind === "response" && (f.retryAfterSeconds === undefined || f.retryAfterSeconds === null)) {
    const s = graphUsageResetSeconds(r.headers);
    if (s !== null) f.retryAfterSeconds = s;
  }
  return f;
}

export function graphFailure(ctx: ProviderContext, r: HttpResult, refine: Refine = graphRefine): FailureInfo {
  return withUsageReset(failureOf(ctx, r, { refine }), r);
}

export function graphOutcome(ctx: ProviderContext, r: HttpResult, onOk: (body: any) => { externalId: string | null; publicUrl?: string | null } | null, refine: Refine = graphRefine): ExecuteResult {
  const out = executeOutcome(ctx, r, (b) => onOk(b), { refine });
  if (out.outcome === "failed") withUsageReset(out.failure, r);
  return out;
}

export function graphReadError(ctx: ProviderContext, r: HttpResult, provider: string, refine: Refine = graphRefine): Error {
  const f = graphFailure(ctx, r, refine);
  return Object.assign(new Error(`${provider} read failed: ${f.class}: ${f.message}`), { failure: f });
}

/** True when the response is the Graph "object does not exist / cannot be loaded" error (code 100, subcode 33) or a 404. */
export function graphNotFound(r: HttpResult): boolean {
  if (r.kind !== "response") return false;
  if (r.status === 404) return true;
  const e = graphError(r.body);
  return !!e && e.code === 100 && e.subcode === 33;
}

/** Permission, task or feature missing (codes 10, 200–299, 3). */
export function graphPermissionError(r: HttpResult): boolean {
  if (r.kind !== "response") return false;
  const e = graphError(r.body);
  return !!e && (e.code === 10 || (e.code >= 200 && e.code <= 299) || e.code === 3);
}

// ---------------------------------------------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------------------------------------------

const POLICY_CONDITIONS = [
  "Publish on someone's behalf only with their consent; no spam, misleading content or artificial engagement (Developer Policies 1.4, 1.7, 2.7).",
  "No third-party ads inside posts or comments (Developer Policies 10.2).",
];
const APP_CONDITIONS = [
  "All Page permissions and features need App Review before people without a role on the app use them; Business apps need Advanced access (Pages overview, Access levels).",
  "While the app is in Development mode, content it creates is visible only to people with a role on the app (App modes); Overvoid reports it delivered_not_public until the app is Live.",
];

const R_PAGE_POST: Restriction = {
  summary: "Publishing to a Facebook Page through the Pages API is supported with a Page access token from someone who can create content on the Page.",
  automated: "allowed_with_conditions",
  conditions: [
    "Page access token; permissions pages_manage_posts, pages_read_engagement and pages_show_list; the person can perform the CREATE_CONTENT task on the Page (Page feed reference, Posts guide).",
    "Either a message or a link must be supplied; if Facebook cannot see the link's URL the post fails (Page feed reference).",
    "Photo posts are published from a public image URL; the photo text is `caption` (Page photos reference).",
    ...APP_CONDITIONS,
    ...POLICY_CONDITIONS,
    "Facebook Groups have no posting API (removed April 22, 2024); this operation publishes to Pages only.",
  ],
  sources: [src(SOURCES.feed), src(SOURCES.photos), src(SOURCES.postsGuide), src(SOURCES.pagesOverview), src(SOURCES.appModes), src(SOURCES.accessLevels), src(SOURCES.devPolicy), src(SOURCES.groupsRemoved)],
};
const R_COMMENT_REPLY: Restriction = {
  summary: "A Page can reply to comments on its posts through the comments edge; every reply is held for review A before it is sent.",
  automated: "allowed_with_conditions",
  conditions: [
    "Page access token; permissions pages_manage_engagement, pages_read_engagement and pages_read_user_engagement; the person can perform the MODERATE or CREATE_CONTENT task (Comments guide).",
    "The Page can @mention only people who commented on or created the post (Comments guide, Page Mentioning feature).",
    "Every reply is held for human approval (review A) before it is sent.",
    ...APP_CONDITIONS,
    ...POLICY_CONDITIONS,
  ],
  sources: [src(SOURCES.commentsGuide), src(SOURCES.objectComments), src(SOURCES.comment), src(SOURCES.devPolicy)],
};
const R_READ: Restriction = {
  summary: "Reads of the Page's own posts and comments through the Pages API.",
  automated: "allowed",
  conditions: ["Page access token with pages_read_engagement (and pages_read_user_engagement for commenter details); stay within the Page token's rate limit."],
  sources: [src(SOURCES.commentsGuide), src(SOURCES.publishedPosts), src(SOURCES.rateLimits)],
};

/** Recorded for the coverage manifest: there is no Group posting API. */
export const FACEBOOK_GROUPS_RESTRICTION: Restriction = {
  summary: "Posting to Facebook Groups by API is not possible: the Groups API, publish_to_groups and groups_access_member_info were deprecated in v19 and removed on April 22, 2024.",
  automated: "not_allowed",
  conditions: [],
  sources: [src(SOURCES.groupsRemoved)],
  alternative: "A person posts in a Group by hand; Overvoid does not automate Group posting.",
};

const PAGE_RATE_NOTE = "Page-token calls share the app's BUC budget: 4,800 × the Page's engaged users per rolling 24 hours (rate-limiting page).";

export const FACEBOOK_OPERATIONS: OperationSpec[] = [
  {
    id: "facebook.page.posts.create", provider: "facebook", channel: "facebook", title: "Publish a Page post (text, link or photo)", spendEffect: "none", actionKinds: ["original"], verification: "provider_read", isRead: false,
    restriction: R_PAGE_POST,
    endpoint: { method: "POST", url: `${API}/{page-id}/feed`, docs: SOURCES.feed },
    limits: { note: `${PAGE_RATE_NOTE} No separate published-post quota is documented; photo posts use POST ${API}/{page-id}/photos.`, source: src(SOURCES.rateLimits) },
  },
  {
    id: "facebook.page.comments.reply", provider: "facebook", channel: "facebook", title: "Reply to a comment on a Page post (held for review A)", spendEffect: "none", actionKinds: ["reply", "requested_item"], verification: "provider_read", isRead: false,
    restriction: R_COMMENT_REPLY,
    endpoint: { method: "POST", url: `${API}/{comment-id}/comments`, docs: SOURCES.objectComments },
    limits: { note: PAGE_RATE_NOTE, source: src(SOURCES.rateLimits) },
  },
  {
    id: "facebook.page.comments.read", provider: "facebook", channel: "facebook", title: "Inbound comments on the Page's recent posts", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "inbound",
    restriction: R_READ,
    endpoint: { method: "GET", url: `${API}/{page-post-id}/comments`, docs: SOURCES.objectComments },
    limits: { note: `${PAGE_RATE_NOTE} Feed reads return at most 100 posts per call.`, source: src(SOURCES.feed) },
  },
  {
    id: "facebook.page.posts.history", provider: "facebook", channel: "facebook", title: "The Page's own published posts (history and calibration)", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "history",
    restriction: R_READ,
    endpoint: { method: "GET", url: `${API}/{page-id}/published_posts`, docs: SOURCES.publishedPosts },
    limits: { note: `${PAGE_RATE_NOTE} At most 100 posts per call; the feed returns about 600 ranked published posts per year.`, source: src(SOURCES.feed) },
  },
  {
    id: "facebook.page.posts.insights", provider: "facebook", channel: "facebook", title: "Page post metrics", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "metrics",
    restriction: { summary: "Post insights for the Page's own posts.", automated: "allowed", conditions: ["Page token with read_insights and pages_read_engagement; the ANALYZE task (Insights guide).", "Insights are available only for Pages with 100 or more likes/followers (Insights reference; Pages error 2874008)."], sources: [src(SOURCES.insightsGuide), src(SOURCES.insights), src(SOURCES.pagesErrors)] },
    endpoint: { method: "GET", url: `${API}/{page-post-id}/insights`, docs: SOURCES.insights },
    limits: { note: "Most metrics are updated once every 24 hours (Insights reference).", source: src(SOURCES.insights) },
    metricsDelayHours: { value: 24, source: src(SOURCES.insights) },
  },
];

const HOST = "graph";
const APP_CREDENTIAL = "app:facebook";
const POST_ID = /^[0-9]+(_[0-9]+)?$/;

/** Posts guide: a Page post is viewable at https://www.facebook.com/{page_post_id}. */
const postUrl = (postId: string) => `https://www.facebook.com/${postId}`;

interface FbPost { id: string; message?: string; created_time?: string; updated_time?: string; permalink_url?: string; is_published?: boolean; is_hidden?: boolean; is_expired?: boolean; privacy?: { value?: string } }
interface FbComment { id: string; message?: string; created_time?: string; from?: { id?: string; name?: string }; parent?: { id?: string }; is_hidden?: boolean }

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.floor(Number.isFinite(n) ? n : lo)));
const unixSeconds = (iso: string) => Math.floor(Date.parse(iso) / 1000);

async function pageToken(ctx: ProviderContext, accountId: string | null): Promise<string> {
  const token = accountId ? await ctx.credential(accountId) : null;
  if (!token) throw Object.assign(new Error("facebook read: no credential"), { failure: missingCredential(accountId) });
  return token;
}

/** Follows `paging.cursors.after` (never the absolute `next` URL, which names the production host). */
async function pages<T>(ctx: ProviderContext, token: string, path: string, query: Record<string, string | number | undefined>, maxItems: number, maxPages: number, stop?: (row: T) => boolean): Promise<{ rows: T[]; error: HttpResult | null }> {
  const rows: T[] = [];
  let after: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const r = await request(ctx, { hostKey: HOST, path, token, query: { ...query, after } });
    const ok = okResponse(r);
    if (!ok) return { rows, error: r };
    for (const row of (ok.body?.data ?? []) as T[]) {
      if (stop?.(row)) return { rows, error: null };
      rows.push(row);
      if (rows.length >= maxItems) return { rows, error: null };
    }
    after = ok.body?.paging?.next ? ok.body?.paging?.cursors?.after : undefined;
    if (!after) break;
  }
  return { rows, error: null };
}

export const facebookAdapter: ProviderAdapter = {
  id: "facebook",
  hostKeys: [HOST],
  operations: FACEBOOK_OPERATIONS,

  async execute(ctx, input): Promise<ExecuteResult> {
    const op = input.operation;
    if (op !== "facebook.page.posts.create" && op !== "facebook.page.comments.reply") return { outcome: "failed", failure: { class: "policy_denial", message: `unknown write operation ${op}` } };
    const token = await ctx.credential(input.accountId);
    if (!token) return { outcome: "failed", failure: missingCredential(input.accountId) };
    const pageId = String(input.externalAccountId ?? "");
    if (!/^[0-9]+$/.test(pageId)) return { outcome: "failed", failure: { class: "setup_required", message: "the Facebook account has no Page id" } };
    const text = String(input.payload.text ?? "").trim();

    if (op === "facebook.page.comments.reply") {
      const target = String(input.payload.inReplyTo ?? "");
      if (!POST_ID.test(target)) return { outcome: "failed", failure: { class: "policy_denial", message: "a comment reply needs the id of the comment it answers" } };
      if (!text) return { outcome: "failed", failure: { class: "content_defect", message: "empty reply text" } };
      const r = await request(ctx, { hostKey: HOST, path: `/${target}/comments`, method: "POST", token, form: { message: text } });
      return graphOutcome(ctx, r, (b) => ({ externalId: b?.id ? String(b.id) : null }));
    }

    const link = typeof input.payload.link === "string" && input.payload.link.trim() ? input.payload.link.trim() : null;
    const media = Array.isArray(input.payload.media) ? (input.payload.media as Array<{ url?: string }>) : [];
    const photoUrl = media[0]?.url ? String(media[0].url) : null;
    if (photoUrl) {
      // A photo post has no separate link field (Page photos reference); a link belongs in the caption text.
      if (link) return { outcome: "failed", failure: { class: "content_defect", message: "a photo post cannot carry a separate link; put the link in the text" } };
      // `published` is set explicitly (default true) so a photo is never left as an unpublished upload.
      const r = await request(ctx, { hostKey: HOST, path: `/${pageId}/photos`, method: "POST", token, form: { url: photoUrl, ...(text ? { caption: text } : {}), published: "true" } });
      return graphOutcome(ctx, r, (b) => ({ externalId: b?.post_id ? String(b.post_id) : null, publicUrl: b?.post_id ? postUrl(String(b.post_id)) : null }));
    }
    if (!text && !link) return { outcome: "failed", failure: { class: "content_defect", message: "either message or link must be supplied" } };
    // No idempotency key is documented for Page posts (error 506 only refuses consecutive duplicates), so a lost
    // response is reconciled by exact message on the Page's recent published posts.
    const r = await request(ctx, { hostKey: HOST, path: `/${pageId}/feed`, method: "POST", token, form: { ...(text ? { message: text } : {}), ...(link ? { link } : {}), published: "true" } });
    return graphOutcome(ctx, r, (b) => ({ externalId: b?.id ? String(b.id) : null, publicUrl: b?.id ? postUrl(String(b.id)) : null }));
  },

  async reconcile(ctx, input): Promise<ReconcileResult> {
    const isReply = input.operation === "facebook.page.comments.reply";
    const token = await ctx.credential(input.accountId);
    if (!token) return { state: "unknown", evidence: { reason: "no Page credential to read the Page" } };
    const pageId = String(input.externalAccountId ?? "");
    let id = input.externalId;
    if (!id) {
      const text = String(input.payload.text ?? "").trim();
      if (isReply) {
        const target = String(input.payload.inReplyTo ?? "");
        if (!POST_ID.test(target) || !text) return { state: "not_found", evidence: { reason: "no reply target or text to match" } };
        const r = await pages<FbComment>(ctx, token, `/${target}/comments`, { filter: "stream", fields: "id,message,from{id},created_time", limit: 100 }, 500, 5);
        if (r.error) return { state: "unknown", evidence: { reason: "comment read failed", status: statusOf(r.error) } };
        const hit = r.rows.find((c) => c.from?.id === pageId && (c.message ?? "").trim() === text);
        if (!hit) return { state: "not_found", evidence: { searched: `comments under ${target}`, matchedOn: "exact text by the Page" } };
        id = hit.id;
      } else {
        const link = typeof input.payload.link === "string" ? input.payload.link.trim() : "";
        const r = await request(ctx, { hostKey: HOST, path: `/${pageId}/published_posts`, token, query: { fields: "id,message,created_time", limit: 25 } });
        const ok = okResponse(r);
        if (!ok) return { state: "unknown", evidence: { reason: "published posts read failed", status: statusOf(r) } };
        const rows = (ok.body?.data ?? []) as FbPost[];
        const hit = text ? rows.find((p) => (p.message ?? "").trim() === text) : null;
        if (!hit) return { state: "not_found", evidence: { searched: "Page published posts, latest 25", matchedOn: text ? "exact message" : `link-only post (${link ? "cannot match without a message" : "no content"})` } };
        id = hit.id;
      }
    }

    // Owner read: the Page token sees the object whatever its audience.
    const ownFields = isReply ? "id,message,is_hidden,created_time" : "id,message,is_published,is_hidden,is_expired,privacy,permalink_url,created_time";
    const own = await request(ctx, { hostKey: HOST, path: `/${id}`, token, query: { fields: ownFields } });
    if (graphNotFound(own)) return { state: "not_found", evidence: { externalId: id, ownerRead: "not found" } };
    const ownOk = okResponse(own);
    if (!ownOk) return { state: "unknown", evidence: { externalId: id, ownerRead: statusOf(own) } };
    const obj = ownOk.body as FbPost & FbComment;
    const audience = obj.privacy?.value ?? null;
    if (obj.is_hidden === true || obj.is_published === false || obj.is_expired === true || (audience && audience !== "EVERYONE")) {
      return { state: "delivered_not_public", evidence: { externalId: id, ownerRead: { is_published: obj.is_published ?? null, is_hidden: obj.is_hidden ?? null, is_expired: obj.is_expired ?? null, privacy: audience } } };
    }

    // Public check: a read with the app access token (not a role user).
    const app = await ctx.credential(APP_CREDENTIAL);
    if (!app) return { state: "submitted", evidence: { externalId: id, publicCheck: "no app access token; public visibility not yet checked" } };
    const pub = await request(ctx, { hostKey: HOST, path: `/${id}`, token: app, query: { fields: isReply ? "id" : "id,permalink_url" } });
    const pubOk = okResponse(pub);
    if (pubOk?.body?.id) {
      const url = isReply ? null : (pubOk.body.permalink_url as string | undefined) ?? obj.permalink_url ?? postUrl(String(id));
      return { state: "verified", externalId: String(id), publicUrl: url, evidence: { externalId: id, method: "app access token read (not a role user)", ownerRead: { is_published: obj.is_published ?? null, privacy: audience } } };
    }
    // unconfirmed: the documentation states that Development-mode content is visible only to role users but does not
    // name the error a non-role read gets; object-not-loadable (100/33) is treated as "not visible to the public".
    if (graphNotFound(pub)) return { state: "delivered_not_public", evidence: { externalId: id, publicCheck: "app token cannot load the object (Development mode or restricted audience)" } };
    if (graphPermissionError(pub)) return { state: "submitted", evidence: { externalId: id, publicCheck: "app token lacks the permission or feature (e.g. Page Public Content Access) to read the post" } };
    return { state: "unknown", evidence: { externalId: id, publicCheck: statusOf(pub) } };
  },

  async read(ctx, input): Promise<ReadResult> {
    const pageId = String(input.externalAccountId ?? "");
    if (input.operation === "facebook.page.posts.history") {
      const token = await pageToken(ctx, input.accountId);
      if (!pageId) return { items: [], cursor: input.cursor, usage: { reads: 0 } };
      const since = input.params.since ? unixSeconds(String(input.params.since)) : undefined;
      const max = clamp(Number(input.params.maxItems ?? 300), 1, 2_000);
      const r = await pages<FbPost>(ctx, token, `/${pageId}/published_posts`, { fields: "id,message,created_time,permalink_url", limit: 100, since: Number.isFinite(since) ? since : undefined }, max, 50);
      if (r.error && !r.rows.length) throw graphReadError(ctx, r.error, "facebook");
      const items: DiscoveryItem[] = r.rows.map((p) => ({ externalId: p.id, observedAt: p.created_time ?? new Date(0).toISOString(), url: p.permalink_url ?? postUrl(p.id), text: p.message ?? "", kind: "post", author: pageId, meta: { pageId } }));
      return { items, cursor: {}, usage: { reads: items.length } };
    }
    if (input.operation === "facebook.page.comments.read") {
      const token = await pageToken(ctx, input.accountId);
      if (!pageId) return { items: [], cursor: input.cursor, usage: { reads: 0 } };
      const sinceIso = typeof input.cursor.since === "string" ? input.cursor.since : null;
      const since = sinceIso ? Date.parse(sinceIso) : 0;
      const maxPosts = clamp(Number(input.params.maxPosts ?? 25), 1, 100);
      const feed = await request(ctx, { hostKey: HOST, path: `/${pageId}/feed`, token, query: { fields: "id,created_time,updated_time,permalink_url,is_published", limit: maxPosts } });
      const feedOk = okResponse(feed);
      if (!feedOk) throw graphReadError(ctx, feed, "facebook");
      // The feed's updated_time changes when someone comments, so posts untouched since the cursor are skipped.
      const posts = ((feedOk.body?.data ?? []) as FbPost[]).filter((p) => p.is_published !== false && (!since || Date.parse(p.updated_time ?? p.created_time ?? "") > since));
      const items: DiscoveryItem[] = [];
      let newest = since;
      let reads = 1;
      for (const p of posts) {
        const r = await pages<FbComment>(ctx, token, `/${p.id}/comments`, { filter: "stream", fields: "id,message,from{id,name},created_time,parent{id}", limit: 100 }, 1_000, 10);
        reads++;
        if (r.error && !r.rows.length) {
          if (items.length) break;
          throw graphReadError(ctx, r.error, "facebook");
        }
        for (const c of r.rows) {
          const at = Date.parse(c.created_time ?? "");
          if (!Number.isFinite(at) || at <= since || c.from?.id === pageId) continue;
          newest = Math.max(newest, at);
          items.push({
            externalId: c.id, observedAt: c.created_time!, url: p.permalink_url ?? postUrl(p.id), text: c.message ?? "", kind: "comment", author: c.from?.name ?? c.from?.id ?? null,
            meta: { threadId: c.parent?.id ?? p.id, commentId: c.id, postId: p.id, parentId: c.parent?.id ?? null, authorId: c.from?.id ?? null },
          });
        }
      }
      return { items, cursor: { since: newest ? new Date(newest).toISOString() : sinceIso }, usage: { reads } };
    }
    throw new Error(`facebook: unknown read operation ${input.operation}`);
  },

  async metrics(ctx, input): Promise<{ items: MetricItem[] }> {
    const token = await ctx.credential(input.accountId);
    const observedAt = ctx.now().toISOString();
    const NAMES = ["impressions", "views", "reach", "engagements", "reactions", "likes", "comments", "shares", "clicks"] as const;
    const unknown = (id: string): MetricItem[] => NAMES.map((metric) => ({ externalId: id, metric, value: null, observedAt }));
    if (!token) return { items: input.externalIds.flatMap(unknown) };
    const items: MetricItem[] = [];
    // Current names (Insights reference, v27): post_impressions was replaced by post_media_view and
    // post_impressions_unique by post_total_media_view_unique (deprecated metrics page; reach deprecations blog).
    const METRICS = ["post_media_view", "post_total_media_view_unique", "post_reactions_by_type_total", "post_clicks"];
    for (const id of input.externalIds) {
      if (!POST_ID.test(id)) {
        items.push(...unknown(id));
        continue;
      }
      const values = new Map<string, unknown>();
      const r = await request(ctx, { hostKey: HOST, path: `/${id}/insights`, token, query: { metric: METRICS.join(",") } });
      const ok = okResponse(r);
      if (ok) for (const d of (ok.body?.data ?? []) as Array<{ name: string; values?: Array<{ value: unknown }> }>) values.set(d.name, d.values?.at(-1)?.value);
      else if (r.kind === "response" && graphError(r.body)?.code === 100 && !graphNotFound(r)) {
        // One unavailable metric fails the whole call (error 100); ask for each metric on its own.
        for (const m of METRICS) {
          const one = okResponse(await request(ctx, { hostKey: HOST, path: `/${id}/insights`, token, query: { metric: m } }));
          const d = (one?.body?.data ?? [])[0] as { name: string; values?: Array<{ value: unknown }> } | undefined;
          if (d) values.set(d.name, d.values?.at(-1)?.value);
        }
      }
      const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
      const byType = values.get("post_reactions_by_type_total");
      const reactionTypes = byType && typeof byType === "object" ? Object.values(byType as Record<string, unknown>).filter((v): v is number => typeof v === "number") : null;
      const reactions = reactionTypes ? reactionTypes.reduce((a, b) => a + b, 0) : null;
      const likes = byType && typeof byType === "object" ? num((byType as Record<string, unknown>).like) : null;

      // Comments: total_count from the comments edge summary (all levels with filter=stream).
      const c = okResponse(await request(ctx, { hostKey: HOST, path: `/${id}/comments`, token, query: { summary: "true", filter: "stream", limit: 1 } }));
      const comments = num(c?.body?.summary?.total_count);
      // Shares: the post's `shares{count}` field. unconfirmed: the field appears to be omitted when a post has no
      // shares; an absent field is reported as unknown (null), never assumed zero.
      const s = okResponse(await request(ctx, { hostKey: HOST, path: `/${id}`, token, query: { fields: "shares" } }));
      const shares = num(s?.body?.shares?.count);
      const views = num(values.get("post_media_view"));
      items.push(
        { externalId: id, metric: "impressions", value: views, observedAt },
        { externalId: id, metric: "views", value: views, observedAt },
        { externalId: id, metric: "reach", value: num(values.get("post_total_media_view_unique")), observedAt },
        // Engagements = reactions + comments + shares (clicks are reported separately); null if any part is unknown.
        { externalId: id, metric: "engagements", value: reactions !== null && comments !== null && shares !== null ? reactions + comments + shares : null, observedAt },
        { externalId: id, metric: "reactions", value: reactions, observedAt },
        // post_reactions_by_type_total "like" counts both like and care reactions (Insights reference).
        { externalId: id, metric: "likes", value: likes, observedAt },
        { externalId: id, metric: "comments", value: comments, observedAt },
        { externalId: id, metric: "shares", value: shares, observedAt },
        { externalId: id, metric: "clicks", value: num(values.get("post_clicks")), observedAt },
      );
    }
    return { items };
  },

  async probe(ctx, input) {
    // Read-only: no test posts. Confirms the Page token can read the Page.
    const token = await ctx.credential(input.accountId);
    if (!token) return { ok: false, detail: "no credential for this account" };
    const r = await request(ctx, { hostKey: HOST, path: `/${encodeURIComponent(input.externalAccountId)}`, token, query: { fields: "id,name" } });
    if (okResponse(r)?.body?.id) return { ok: true, detail: "Page read succeeded (publishing permissions are confirmed by the token's granted permissions and tasks)" };
    const f = graphFailure(ctx, r);
    return { ok: false, detail: `${f.class}: ${f.message}` };
  },
};
