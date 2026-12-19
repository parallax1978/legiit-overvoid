/**
 * Instagram adapter (Instagram Platform, professional accounts). Written against Meta's first-party documentation
 * on developers.facebook.com, read 2026-12-19.
 *
 * Setup: Instagram API with Unified Login is "the recommended setup for new integrations" and "new Instagram API
 * features are released only for this setup"; it uses graph.facebook.com with a Business Integration System User
 * token. The same host also serves Instagram API with Facebook Login (Facebook User or Page token). Instagram API
 * with Instagram Login uses graph.instagram.com and different permission names; it is not wired here.
 * The account's external id is the IG user id; its token comes from ctx.credential(accountId).
 *
 * Publishing is two steps with no documented idempotency key: create a container, wait until its status_code is
 * FINISHED (checked once per minute for at most five minutes, as documented), then publish it exactly once. A
 * container that has not finished within that bound is never published by this call: the outcome is unknown and the
 * reconciler looks for the media by its exact caption. Captions carry no clickable links (see restriction note).
 *
 * Public verification: Business Discovery returns public data about professional accounts (age-gated accounts are
 * not returned). Reading the account's own username through it is a documented public view; oEmbed is restricted
 * to embedding ("not to be used for any other purpose") and is not used.
 */
import type { FailureInfo } from "../../core/recovery";
import { missingCredential, okResponse, request, statusOf, type HttpResult } from "../http";
import { GRAPH_VERSION, graphError, graphFailure, graphNotFound, graphOutcome, graphPermissionError, graphReadError, graphRefine } from "../facebook/adapter";
import type { DiscoveryItem, ExecuteResult, MetricItem, OperationSpec, ProviderAdapter, ProviderContext, ReadResult, ReconcileResult, Restriction } from "../types";

const READ_AT = "2026-12-19";
export const SOURCES = {
  unifiedLogin: "https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login.md",
  unifiedPermissions: "https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/permissions.md",
  unifiedAuth: "https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/authentication.md",
  appReview: "https://developers.facebook.com/documentation/instagram-platform/app-review.md",
  contentPublishing: "https://developers.facebook.com/documentation/instagram-platform/content-publishing.md",
  userMedia: "https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/media.md",
  mediaPublish: "https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/media_publish.md",
  publishingLimit: "https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/content_publishing_limit.md",
  container: "https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-container.md",
  media: "https://developers.facebook.com/documentation/instagram-platform/reference/instagram-media.md",
  mediaComments: "https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-media/comments.md",
  comment: "https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-comment.md",
  commentReplies: "https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-comment/replies.md",
  mediaInsights: "https://developers.facebook.com/documentation/instagram-platform/reference/instagram-media/insights.md",
  errorCodes: "https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/error-codes.md",
  businessDiscovery: "https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-facebook-login/business-discovery.md",
  businessDiscoveryRef: "https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/business_discovery.md",
  oembed: "https://developers.facebook.com/documentation/instagram-platform/oembed.md",
  changelog: "https://developers.facebook.com/documentation/instagram-platform/changelog.md",
  rateLimits: "https://developers.facebook.com/docs/graph-api/overview/rate-limiting",
  devPolicy: "https://developers.facebook.com/devpolicy/",
} as const;
const src = (url: string) => ({ url, readAt: READ_AT });
const API = `https://graph.facebook.com/${GRAPH_VERSION}`;

/**
 * Container status checks: "query a container's status once per minute, for no more than 5 minutes" (Content
 * publishing). The first check is immediate. Exported so simulation can shorten the wait; the bound is a provider
 * fact, not an operating choice.
 */
export const INSTAGRAM_CONTAINER_POLL = { intervalMs: 60_000, maxChecks: 5 };

const CAPTION_MAX = 2_200; // IG User media reference: 2,200 characters, 30 hashtags, 20 @ tags.
const HASHTAG_MAX = 30;
const MENTION_MAX = 20;

const POLICY = "Publish only with the account owner's consent; no spam or misleading content (Developer Policies).";
const R_PUBLISH: Restriction = {
  summary: "Instagram professional accounts can publish images and reels through the Content Publishing API.",
  automated: "allowed_with_conditions",
  conditions: [
    "Professional (Business or Creator) account; permissions instagram_basic and instagram_content_publish (with Facebook Login also pages_read_engagement) (Content publishing, Unified Login permissions).",
    "An app used only for accounts the business owns or manages needs Standard access and no App Review; accounts without a role on the app need Advanced access and the app in Live mode (App Review page, Unified Login permissions).",
    "Media must be on a publicly reachable server; images JPEG only; captions at most 2,200 characters, 30 hashtags and 20 @ tags (Content publishing, IG User media).",
    "At most 50 API-published posts per account in a moving 24 hours (media_publish and content_publishing_limit references; the Content publishing page says 100 — the lower figure is used and the live quota is read before every publish).",
    "Captions carry no clickable links (unconfirmed: no first-party page found); links belong on landing pages the account already uses.",
    "Error 4/2207051 means Instagram suspects the publishing is spam: it is a refusal, not a rate limit (Error codes).",
    POLICY,
  ],
  sources: [src(SOURCES.contentPublishing), src(SOURCES.userMedia), src(SOURCES.mediaPublish), src(SOURCES.publishingLimit), src(SOURCES.appReview), src(SOURCES.unifiedPermissions), src(SOURCES.errorCodes), src(SOURCES.devPolicy)],
};
const R_REPLY: Restriction = {
  summary: "A professional account can reply to top-level comments on its own media; every reply is held for review A before it is sent.",
  automated: "allowed_with_conditions",
  conditions: [
    "Permissions instagram_basic and instagram_manage_comments (Comment replies reference).",
    "Replies are possible only to top-level comments; a reply to a reply is posted to its top-level comment; hidden comments cannot be replied to (Comment replies reference).",
    "Every reply is held for human approval (review A) before it is sent.",
    POLICY,
  ],
  sources: [src(SOURCES.commentReplies), src(SOURCES.comment), src(SOURCES.devPolicy)],
};
const R_READ: Restriction = {
  summary: "Reads of the account's own media, comments and insights.",
  automated: "allowed",
  conditions: ["Permissions instagram_basic, instagram_manage_comments (comments) and instagram_manage_insights (insights).", "Instagram BUC budget: 4,800 × impressions per rolling 24 hours (rate-limiting page)."],
  sources: [src(SOURCES.mediaComments), src(SOURCES.mediaInsights), src(SOURCES.rateLimits)],
};

export const INSTAGRAM_OPERATIONS: OperationSpec[] = [
  {
    id: "instagram.media.publish", provider: "instagram", channel: "instagram", title: "Publish an image or reel (container, then publish)", spendEffect: "none", actionKinds: ["original"], verification: "provider_read", isRead: false,
    restriction: R_PUBLISH,
    endpoint: { method: "POST", url: `${API}/{ig-user-id}/media_publish`, docs: SOURCES.contentPublishing },
    limits: { perDay: 50, note: "50 published posts per moving 24 hours per account (media_publish, content_publishing_limit: quota_total 50, quota_duration 86400); 400 containers per rolling 24 hours (IG User media). The live quota is read from GET /{ig-user-id}/content_publishing_limit.", source: src(SOURCES.publishingLimit) },
    textLimit: { maxChars: CAPTION_MAX, source: src(SOURCES.userMedia) },
  },
  {
    id: "instagram.comments.reply", provider: "instagram", channel: "instagram", title: "Reply to a comment on the account's media (held for review A)", spendEffect: "none", actionKinds: ["reply", "requested_item"], verification: "provider_read", isRead: false,
    restriction: R_REPLY,
    endpoint: { method: "POST", url: `${API}/{ig-comment-id}/replies`, docs: SOURCES.commentReplies },
    limits: { note: "Instagram BUC budget: 4,800 × impressions per rolling 24 hours (rate-limiting page).", source: src(SOURCES.rateLimits) },
  },
  {
    id: "instagram.comments.read", provider: "instagram", channel: "instagram", title: "Inbound comments and replies on the account's recent media", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "inbound",
    restriction: R_READ,
    endpoint: { method: "GET", url: `${API}/{ig-media-id}/comments`, docs: SOURCES.mediaComments },
    limits: { note: "At most 50 comments per query, top-level only, reverse chronological, no timestamp filter; replies through the `replies` field (IG Media comments).", source: src(SOURCES.mediaComments) },
  },
  {
    id: "instagram.media.insights", provider: "instagram", channel: "instagram", title: "Media metrics", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "metrics",
    restriction: R_READ,
    endpoint: { method: "GET", url: `${API}/{ig-media-id}/insights`, docs: SOURCES.mediaInsights },
    limits: { note: "Metrics can be delayed up to 48 hours; unavailable metrics return an empty dataset, not zero (Media insights).", source: src(SOURCES.mediaInsights) },
    metricsDelayHours: { value: 48, source: src(SOURCES.mediaInsights) },
  },
];

const HOST = "instagram";

/** Instagram-specific codes from the Error codes page, checked before the generic Graph mapping. */
export function instagramRefine(status: number, body: any): Partial<FailureInfo> | null {
  const e = graphError(body);
  if (e) {
    const tag = `Instagram error ${e.code}/${e.subcode}: ${e.message}`;
    if (e.subcode === 2207051) return { class: "hard_refusal", message: `${tag} (publishing suspected to be spam)` };
    if (e.subcode === 2207042) return { class: "rate_limited", message: `${tag} (daily publishing limit reached; try the following day)` };
    if (e.subcode === 2207050) return { class: "hard_refusal", message: `${tag} (account inactive, checkpointed or restricted; the owner must sign in to Instagram)` };
    if (e.subcode === 2207008 || e.subcode === 2207027 || e.subcode === 2207001 || e.subcode === 2207032 || e.subcode === 2207003 || e.subcode === 2207053) return { class: "transient", message: tag };
    if (e.subcode === 2207006) return { class: "not_found", message: tag };
    if (e.subcode === 2207020 || e.subcode === 2207052 || e.subcode === 2207026 || e.subcode === 2207023 || e.code === 352 || e.code === 9004 || (e.code >= 36000 && e.code <= 36004)) return { class: "content_defect", message: tag };
  }
  return graphRefine(status, body);
}

interface IgMedia { id: string; caption?: string; permalink?: string; timestamp?: string; username?: string; comments_count?: number; media_type?: string }
interface IgComment { id: string; text?: string; timestamp?: string; username?: string; from?: { id?: string; username?: string }; parent_id?: string; hidden?: boolean; replies?: { data?: IgComment[] } }

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.floor(Number.isFinite(n) ? n : lo)));
const sleep = (ms: number) => (ms > 0 ? new Promise<void>((r) => setTimeout(r, ms)) : Promise.resolve());

function captionDefect(caption: string): string | null {
  if ([...caption].length > CAPTION_MAX) return `caption exceeds ${CAPTION_MAX} characters`;
  if ((caption.match(/#[\p{L}\p{N}_]+/gu) ?? []).length > HASHTAG_MAX) return `caption has more than ${HASHTAG_MAX} hashtags`;
  if ((caption.match(/@[A-Za-z0-9._]+/g) ?? []).length > MENTION_MAX) return `caption has more than ${MENTION_MAX} @ tags`;
  return null;
}

/** Public view of the account through Business Discovery on its own username. */
async function publicView(ctx: ProviderContext, token: string, igId: string, username: string, mediaId: string | null): Promise<{ state: "visible" | "media_missing" | "account_not_returned" | "unavailable" | "error"; permalink?: string | null; status?: number | string }> {
  const fields = `business_discovery.username(${username}){id,username${mediaId ? ",media.limit(25){id,permalink,timestamp}" : ""}}`;
  const r = await request(ctx, { hostKey: HOST, path: `/${igId}`, token, query: { fields } });
  const ok = okResponse(r);
  if (ok?.body?.business_discovery) {
    if (!mediaId) return { state: "visible" };
    const hit = ((ok.body.business_discovery.media?.data ?? []) as IgMedia[]).find((m) => m.id === mediaId);
    return hit ? { state: "visible", permalink: hit.permalink ?? null } : { state: "media_missing" };
  }
  if (graphPermissionError(r)) return { state: "unavailable", status: statusOf(r) };
  // unconfirmed: the documentation says age-gated accounts "will not be returned" but does not name the error;
  // an invalid-parameter answer (code 100/110) for the account's own username is treated as "not returned".
  const e = r.kind === "response" ? graphError(r.body) : null;
  if (e && (e.code === 100 || e.code === 110)) return { state: "account_not_returned", status: statusOf(r) };
  return { state: "error", status: statusOf(r) };
}

export const instagramAdapter: ProviderAdapter = {
  id: "instagram",
  hostKeys: [HOST],
  operations: INSTAGRAM_OPERATIONS,

  async execute(ctx, input): Promise<ExecuteResult> {
    const op = input.operation;
    if (op !== "instagram.media.publish" && op !== "instagram.comments.reply") return { outcome: "failed", failure: { class: "policy_denial", message: `unknown write operation ${op}` } };
    const token = await ctx.credential(input.accountId);
    if (!token) return { outcome: "failed", failure: missingCredential(input.accountId) };
    const igId = String(input.externalAccountId ?? "");
    if (!/^[0-9]+$/.test(igId)) return { outcome: "failed", failure: { class: "setup_required", message: "the Instagram account has no IG user id" } };
    const text = String(input.payload.text ?? "").trim();
    const fail = (r: HttpResult): ExecuteResult => ({ outcome: "failed", failure: graphFailure(ctx, r, instagramRefine) });

    if (op === "instagram.comments.reply") {
      const target = String(input.payload.inReplyTo ?? "");
      if (!/^[0-9]+$/.test(target)) return { outcome: "failed", failure: { class: "policy_denial", message: "an Instagram reply needs the id of the comment it answers" } };
      if (!text) return { outcome: "failed", failure: { class: "content_defect", message: "empty reply text" } };
      // Replies go to top-level comments only, and hidden comments cannot be answered (Comment replies reference).
      const pre = await request(ctx, { hostKey: HOST, path: `/${target}`, token, query: { fields: "id,hidden,parent_id" } });
      const preOk = okResponse(pre);
      if (!preOk) return graphNotFound(pre) ? { outcome: "failed", failure: { class: "not_found", message: "the comment being answered no longer exists" } } : fail(pre);
      if (preOk.body?.hidden === true) return { outcome: "failed", failure: { class: "policy_denial", message: "Instagram does not allow replies to hidden comments" } };
      const topLevel = preOk.body?.parent_id ? String(preOk.body.parent_id) : target;
      const r = await request(ctx, { hostKey: HOST, path: `/${topLevel}/replies`, method: "POST", token, query: { message: text } });
      return graphOutcome(ctx, r, (b) => ({ externalId: b?.id ? String(b.id) : null }), instagramRefine);
    }

    const media = Array.isArray(input.payload.media) ? (input.payload.media as Array<{ url?: string; type?: string }>) : [];
    const first = media[0];
    if (!first?.url) return { outcome: "failed", failure: { class: "content_defect", message: "an Instagram post needs an image or a video" } };
    const defect = captionDefect(text);
    if (defect) return { outcome: "failed", failure: { class: "content_defect", message: defect } };
    const isVideo = first.type === "video" || /\.(mp4|mov)(\?|$)/i.test(first.url);

    // Live quota first (a read): never create a container the account cannot publish.
    const q = await request(ctx, { hostKey: HOST, path: `/${igId}/content_publishing_limit`, token, query: { fields: "quota_usage,config" } });
    const qOk = okResponse(q);
    if (!qOk) return fail(q);
    const quota = (qOk.body?.data ?? [])[0] as { quota_usage?: number; config?: { quota_total?: number; quota_duration?: number } } | undefined;
    if (quota && typeof quota.quota_usage === "number" && typeof quota.config?.quota_total === "number" && quota.quota_usage >= quota.config.quota_total) {
      return { outcome: "failed", failure: { class: "rate_limited", message: `publishing quota used: ${quota.quota_usage} of ${quota.config.quota_total} in ${quota.config.quota_duration ?? 86_400} s`, retryAfterSeconds: null } };
    }

    // Step 1: container. A lost or 5xx answer may have created a container; it has no public effect, but it is
    // reported unknown (never re-created blind) like every write.
    const containerBody: Record<string, string> = isVideo ? { media_type: "REELS", video_url: first.url } : { image_url: first.url };
    if (text) containerBody.caption = text;
    const c = await request(ctx, { hostKey: HOST, path: `/${igId}/media`, method: "POST", token, json: containerBody });
    const created = graphOutcome(ctx, c, (b) => ({ externalId: b?.id ? String(b.id) : null }), instagramRefine);
    if (created.outcome !== "submitted") return created.outcome === "unknown" ? { outcome: "unknown", reason: `container creation: ${created.reason}` } : created;
    const containerId = created.externalId;

    // Step 2: wait for FINISHED within the documented bound.
    let status = "IN_PROGRESS";
    for (let i = 0; i < INSTAGRAM_CONTAINER_POLL.maxChecks; i++) {
      if (i > 0) await sleep(INSTAGRAM_CONTAINER_POLL.intervalMs);
      const s = okResponse(await request(ctx, { hostKey: HOST, path: `/${containerId}`, token, query: { fields: "status_code,status" } }));
      status = String(s?.body?.status_code ?? "UNKNOWN");
      if (status === "FINISHED") break;
      if (status === "ERROR" || status === "EXPIRED") return { outcome: "failed", failure: { class: "content_defect", message: `container ${status.toLowerCase()}: ${String(s?.body?.status ?? "").slice(0, 200)}` } };
      if (status === "PUBLISHED") return { outcome: "unknown", reason: "the container reports PUBLISHED before this call published it" };
    }
    if (status !== "FINISHED") return { outcome: "unknown", reason: `container ${containerId} not FINISHED after ${INSTAGRAM_CONTAINER_POLL.maxChecks} checks (${status}); not published` };

    // Step 3: publish exactly once.
    const p = await request(ctx, { hostKey: HOST, path: `/${igId}/media_publish`, method: "POST", token, json: { creation_id: containerId } });
    // A `config_issue` (e.g. CAPTION_NOT_ATTACHED) in the response is a partial success; it stays in the receipt.
    return graphOutcome(ctx, p, (b) => ({ externalId: b?.id ? String(b.id) : null }), instagramRefine);
  },

  async reconcile(ctx, input): Promise<ReconcileResult> {
    const isReply = input.operation === "instagram.comments.reply";
    const token = await ctx.credential(input.accountId);
    if (!token) return { state: "unknown", evidence: { reason: "no credential to read the account" } };
    const igId = String(input.externalAccountId ?? "");
    const text = String(input.payload.text ?? "").trim();
    let id = input.externalId;
    if (!id) {
      if (isReply) {
        const target = String(input.payload.inReplyTo ?? "");
        if (!/^[0-9]+$/.test(target) || !text) return { state: "not_found", evidence: { reason: "no reply target or text to match" } };
        const parent = okResponse(await request(ctx, { hostKey: HOST, path: `/${target}`, token, query: { fields: "id,parent_id" } }));
        const topLevel = parent?.body?.parent_id ? String(parent.body.parent_id) : target;
        const r = await request(ctx, { hostKey: HOST, path: `/${topLevel}/replies`, token, query: { fields: "id,text,timestamp,from{id,username}" } });
        const ok = okResponse(r);
        if (!ok) return { state: "unknown", evidence: { reason: "replies read failed", status: statusOf(r) } };
        const hit = ((ok.body?.data ?? []) as IgComment[]).find((c) => c.from?.id === igId && (c.text ?? "").trim() === text);
        if (!hit) return { state: "not_found", evidence: { searched: `replies to ${topLevel}`, matchedOn: "exact text by the account" } };
        id = hit.id;
      } else {
        const r = await request(ctx, { hostKey: HOST, path: `/${igId}/media`, token, query: { fields: "id,caption,timestamp,permalink", limit: 25 } });
        const ok = okResponse(r);
        if (!ok) return { state: "unknown", evidence: { reason: "media read failed", status: statusOf(r) } };
        const hit = text ? ((ok.body?.data ?? []) as IgMedia[]).find((m) => (m.caption ?? "").trim() === text) : null;
        if (!hit) return { state: "not_found", evidence: { searched: "account media, latest 25", matchedOn: text ? "exact caption" : "no caption to match" } };
        id = hit.id;
      }
    }

    const own = await request(ctx, { hostKey: HOST, path: `/${id}`, token, query: { fields: isReply ? "id,text,hidden" : "id,caption,permalink,timestamp,username" } });
    if (graphNotFound(own)) return { state: "not_found", evidence: { externalId: id, ownerRead: "not found" } };
    const ownOk = okResponse(own);
    if (!ownOk) return { state: "unknown", evidence: { externalId: id, ownerRead: statusOf(own) } };
    if (isReply && ownOk.body?.hidden === true) return { state: "delivered_not_public", evidence: { externalId: id, ownerRead: { hidden: true } } };

    let username = isReply ? null : (ownOk.body?.username as string | undefined) ?? null;
    if (!username) username = (okResponse(await request(ctx, { hostKey: HOST, path: `/${igId}`, token, query: { fields: "id,username" } }))?.body?.username as string | undefined) ?? null;
    if (!username) return { state: "submitted", evidence: { externalId: id, publicCheck: "account username unavailable" } };
    // Media: present in the account's public Business Discovery media. Replies: the account is publicly returned
    // and the reply is not hidden (comments have no public read of their own).
    const view = await publicView(ctx, token, igId, username, isReply ? null : String(id));
    if (view.state === "visible") {
      return { state: "verified", externalId: String(id), publicUrl: isReply ? null : view.permalink ?? (ownOk.body?.permalink as string | undefined) ?? null, evidence: { externalId: id, method: isReply ? "reply not hidden; account returned by Business Discovery" : "media present in Business Discovery (public view)" } };
    }
    if (view.state === "account_not_returned") return { state: "delivered_not_public", evidence: { externalId: id, publicCheck: "Business Discovery does not return the account (for example age-gated)", status: view.status ?? null } };
    if (view.state === "media_missing") return { state: "submitted", evidence: { externalId: id, publicCheck: "not yet in the account's public media list" } };
    if (view.state === "unavailable") return { state: "submitted", evidence: { externalId: id, publicCheck: "token lacks the Business Discovery permissions (instagram_manage_insights, pages_read_engagement)" } };
    return { state: "unknown", evidence: { externalId: id, publicCheck: view.status ?? null } };
  },

  async read(ctx, input): Promise<ReadResult> {
    if (input.operation !== "instagram.comments.read") throw new Error(`instagram: unknown read operation ${input.operation}`);
    const token = input.accountId ? await ctx.credential(input.accountId) : null;
    if (!token) throw Object.assign(new Error("instagram read: no credential"), { failure: missingCredential(input.accountId) });
    const igId = String(input.externalAccountId ?? "");
    if (!igId) return { items: [], cursor: input.cursor, usage: { reads: 0 } };
    const sinceIso = typeof input.cursor.since === "string" ? input.cursor.since : null;
    const since = sinceIso ? Date.parse(sinceIso) : 0;
    const maxMedia = clamp(Number(input.params.maxMedia ?? 25), 1, 100);
    const m = await request(ctx, { hostKey: HOST, path: `/${igId}/media`, token, query: { fields: "id,caption,permalink,timestamp,comments_count", limit: maxMedia } });
    const mOk = okResponse(m);
    if (!mOk) throw graphReadError(ctx, m, "instagram", instagramRefine);
    const items: DiscoveryItem[] = [];
    let newest = since;
    let reads = 1;
    const fields = "id,text,timestamp,username,from{id,username},parent_id,replies{id,text,timestamp,username,from{id,username},parent_id}";
    for (const media of (mOk.body?.data ?? []) as IgMedia[]) {
      if (media.comments_count === 0) continue;
      let after: string | undefined;
      // No timestamp filter exists and replies can arrive on older threads, so a bounded number of pages is read.
      for (let page = 0; page < 4; page++) {
        const r = await request(ctx, { hostKey: HOST, path: `/${media.id}/comments`, token, query: { fields, limit: 50, after } });
        reads++;
        const ok = okResponse(r);
        if (!ok) {
          if (items.length) break;
          throw graphReadError(ctx, r, "instagram", instagramRefine);
        }
        for (const top of (ok.body?.data ?? []) as IgComment[]) {
          for (const c of [top, ...(top.replies?.data ?? [])]) {
            const at = Date.parse(c.timestamp ?? "");
            if (!Number.isFinite(at) || at <= since || c.from?.id === igId) continue;
            newest = Math.max(newest, at);
            const isTop = c === top;
            items.push({
              externalId: c.id, observedAt: c.timestamp!, url: media.permalink ?? "", text: c.text ?? "", kind: "comment", author: c.from?.username ?? c.username ?? null,
              // A top-level comment's thread is the media; a reply's thread is its top-level comment.
              meta: { threadId: isTop ? media.id : top.id, commentId: c.id, mediaId: media.id, parentId: isTop ? null : (c.parent_id ?? top.id), authorId: c.from?.id ?? null },
            });
          }
        }
        after = ok.body?.paging?.next ? ok.body?.paging?.cursors?.after : undefined;
        if (!after) break;
      }
    }
    return { items, cursor: { since: newest ? new Date(newest).toISOString() : sinceIso }, usage: { reads } };
  },

  async metrics(ctx, input): Promise<{ items: MetricItem[] }> {
    const token = await ctx.credential(input.accountId);
    const observedAt = ctx.now().toISOString();
    const NAMES = ["impressions", "views", "reach", "engagements", "likes", "comments", "shares", "saves", "reposts", "clicks"] as const;
    const unknown = (id: string): MetricItem[] => NAMES.map((metric) => ({ externalId: id, metric, value: null, observedAt }));
    if (!token) return { items: input.externalIds.flatMap(unknown) };
    // `impressions` is deprecated for media created after July 2, 2024; `views` replaces it (Media insights).
    const METRICS = ["views", "reach", "likes", "comments", "shares", "saved", "reposts", "total_interactions"];
    const items: MetricItem[] = [];
    for (const id of input.externalIds) {
      if (!/^[0-9]+$/.test(id)) {
        items.push(...unknown(id));
        continue;
      }
      const values = new Map<string, number>();
      const take = (body: any) => {
        for (const d of (body?.data ?? []) as Array<{ name: string; values?: Array<{ value: unknown }>; total_value?: { value?: unknown } }>) {
          const v = d.values?.at(-1)?.value ?? d.total_value?.value;
          if (typeof v === "number" && Number.isFinite(v)) values.set(d.name, v);
        }
      };
      const r = await request(ctx, { hostKey: HOST, path: `/${id}/insights`, token, query: { metric: METRICS.join(",") } });
      const ok = okResponse(r);
      if (ok) take(ok.body);
      else if (r.kind === "response" && graphError(r.body)?.code === 100 && !graphNotFound(r)) {
        // A metric the media type does not support fails the whole call; ask for each metric on its own.
        for (const metric of METRICS) take(okResponse(await request(ctx, { hostKey: HOST, path: `/${id}/insights`, token, query: { metric } }))?.body);
      }
      const v = (k: string) => values.get(k) ?? null;
      items.push(
        { externalId: id, metric: "impressions", value: v("views"), observedAt },
        { externalId: id, metric: "views", value: v("views"), observedAt },
        { externalId: id, metric: "reach", value: v("reach"), observedAt },
        // Instagram's own total_interactions (likes, saves, comments and shares, minus unlikes, unsaves and deleted comments).
        { externalId: id, metric: "engagements", value: v("total_interactions"), observedAt },
        { externalId: id, metric: "likes", value: v("likes"), observedAt },
        { externalId: id, metric: "comments", value: v("comments"), observedAt },
        { externalId: id, metric: "shares", value: v("shares"), observedAt },
        { externalId: id, metric: "saves", value: v("saved"), observedAt },
        { externalId: id, metric: "reposts", value: v("reposts"), observedAt },
        // link_clicks exists for stories only (Media insights); feed posts and reels report no clicks.
        { externalId: id, metric: "clicks", value: null, observedAt },
      );
    }
    return { items };
  },

  async probe(ctx, input) {
    // Read-only: reads the account and its publishing quota. No test posts.
    const token = await ctx.credential(input.accountId);
    if (!token) return { ok: false, detail: "no credential for this account" };
    const r = await request(ctx, { hostKey: HOST, path: `/${encodeURIComponent(input.externalAccountId)}`, token, query: { fields: "id,username" } });
    if (!okResponse(r)?.body?.id) {
      const f = graphFailure(ctx, r, instagramRefine);
      return { ok: false, detail: `${f.class}: ${f.message}` };
    }
    if (input.operation === "instagram.media.publish") {
      const q = await request(ctx, { hostKey: HOST, path: `/${encodeURIComponent(input.externalAccountId)}/content_publishing_limit`, token, query: { fields: "quota_usage,config" } });
      if (!okResponse(q)) {
        const f = graphFailure(ctx, q, instagramRefine);
        return { ok: false, detail: `publishing quota read failed: ${f.class}: ${f.message}` };
      }
    }
    return { ok: true, detail: "account read succeeded" };
  },
};
