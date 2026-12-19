/**
 * Threads adapter (Threads API). Written against Meta's first-party documentation on developers.facebook.com
 * (/documentation/threads), read 2026-12-19. The API "can be accessed by either graph.threads.com or
 * graph.threads.net"; the documentation's examples use https://graph.threads.com/v1.0, which is the base URL here.
 * Tokens are Threads user access tokens (ctx.credential(accountId)), sent as `Authorization: Bearer`, which the
 * Get started page documents as an alternative to the access_token parameter. The account's external id is the
 * Threads user id.
 *
 * Publishing is two steps: create a media container, then publish it. The container status endpoint (checked once
 * per minute for no more than five minutes, Troubleshooting) replaces a blind wait; a container that is not
 * FINISHED within that bound is never published by this call (outcome unknown). The Troubleshooting page documents
 * that publishing the same creation_id again returns the existing post instead of a second one; Overvoid still never
 * resends: a lost publish response is reconciled by exact text on the account's own posts or replies.
 *
 * Public verification: keyword search returns public Threads media only ("Search for public Threads media"); without
 * approval for threads_keyword_search it searches only the authenticated user's own posts, which is exactly the
 * check needed. Profile discovery needs Advanced access and 100+ followers, and oEmbed is restricted to embedding,
 * so neither is used. A reply hidden by the root post's owner is delivered_not_public.
 */
import type { FailureInfo } from "../../core/recovery";
import { missingCredential, okResponse, request, statusOf, type HttpResult } from "../http";
import { graphError, graphFailure, graphNotFound, graphOutcome, graphPermissionError, graphReadError, graphRefine } from "../facebook/adapter";
import type { DiscoveryItem, ExecuteResult, MetricItem, OperationSpec, ProviderAdapter, ReadResult, ReconcileResult, Restriction } from "../types";

const READ_AT = "2026-12-19";
export const SOURCES = {
  overview: "https://developers.facebook.com/documentation/threads/overview.md",
  getStarted: "https://developers.facebook.com/documentation/threads/get-started.md",
  tokens: "https://developers.facebook.com/documentation/threads/get-started/get-access-tokens-and-permissions.md",
  posts: "https://developers.facebook.com/documentation/threads/posts.md",
  publishing: "https://developers.facebook.com/documentation/threads/reference/publishing.md",
  troubleshooting: "https://developers.facebook.com/documentation/threads/troubleshooting.md",
  createReplies: "https://developers.facebook.com/documentation/threads/retrieve-and-manage-replies/create-replies.md",
  userReplies: "https://developers.facebook.com/documentation/threads/retrieve-and-manage-replies/retrieve-replies.md",
  conversations: "https://developers.facebook.com/documentation/threads/retrieve-and-manage-replies/replies-and-conversations.md",
  replyManagement: "https://developers.facebook.com/documentation/threads/reply-management.md",
  retrievePosts: "https://developers.facebook.com/documentation/threads/retrieve-and-discover-posts/retrieve-posts.md",
  mediaRetrieval: "https://developers.facebook.com/documentation/threads/reference/media-retrieval.md",
  user: "https://developers.facebook.com/documentation/threads/reference/user.md",
  keywordSearch: "https://developers.facebook.com/documentation/threads/keyword-search.md",
  profiles: "https://developers.facebook.com/documentation/threads/threads-profiles.md",
  mentions: "https://developers.facebook.com/documentation/threads/threads-mentions.md",
  insights: "https://developers.facebook.com/documentation/threads/insights.md",
  insightsRef: "https://developers.facebook.com/documentation/threads/reference/insights.md",
  embed: "https://developers.facebook.com/documentation/threads/tools-and-resources/embed-a-threads-post.md",
  changelog: "https://developers.facebook.com/documentation/threads/changelog.md",
  rateLimits: "https://developers.facebook.com/docs/graph-api/overview/rate-limiting",
  devPolicy: "https://developers.facebook.com/devpolicy/",
} as const;
const src = (url: string) => ({ url, readAt: READ_AT });
const API = "https://graph.threads.com/v1.0";

/** Container status checks: once per minute for no more than five minutes (Troubleshooting); the first is immediate. */
export const THREADS_CONTAINER_POLL = { intervalMs: 60_000, maxChecks: 5 };

const TEXT_MAX = 500; // "Text posts are limited to 500 characters"; emojis count as their UTF-8 bytes (Posts).
const LINK_MAX = 5; // more than 5 links fail with THREADS_API__LINK_LIMIT_EXCEEDED since Dec 22, 2025 (Posts).

const ACCESS = "Without Advanced access for a permission (App Review, app published), only Threads testers on the app can grant it; an account Chris owns can be added as a Threads tester (Get started).";
const POLICY = "Publish only with the account owner's consent; no spam or misleading content (Developer Policies).";

const R_POST: Restriction = {
  summary: "Threads accounts can publish text, image and video posts through the Threads API.",
  automated: "allowed_with_conditions",
  conditions: [
    "Permissions threads_basic and threads_content_publish (Get started).",
    ACCESS,
    "Text at most 500 characters (emojis count as their UTF-8 bytes); more than 5 links fail; link_attachment only on TEXT posts (Posts).",
    "At most 250 API-published posts per profile in a rolling 24 hours, enforced by threads_publish; read live from threads_publishing_limit (Overview).",
    POLICY,
  ],
  sources: [src(SOURCES.getStarted), src(SOURCES.posts), src(SOURCES.overview), src(SOURCES.publishing), src(SOURCES.devPolicy)],
};
const R_REPLY: Restriction = {
  summary: "Replies are containers created with reply_to_id and then published; every reply is held for review A before it is sent.",
  automated: "allowed_with_conditions",
  conditions: [
    "Permissions threads_basic, threads_content_publish and threads_manage_replies (Create replies).",
    "To reply, the account must own the root post, or the app must have threads_keyword_search or threads_manage_mentions (Create replies).",
    ACCESS,
    "At most 1,000 API-published replies per profile in a rolling 24 hours (reply_config in threads_publishing_limit, Overview).",
    "Replies to a post with reply approvals enabled stay hidden until its author approves them (Reply management).",
    "Every reply is held for human approval (review A) before it is sent.",
    POLICY,
  ],
  sources: [src(SOURCES.createReplies), src(SOURCES.overview), src(SOURCES.replyManagement), src(SOURCES.devPolicy)],
};
const R_READ: Restriction = {
  summary: "Reads of the account's own posts, their conversations and insights.",
  automated: "allowed",
  conditions: ["Permissions threads_basic, threads_read_replies (replies and conversations) and threads_manage_insights (insights).", "Threads call budget: 4,800 × impressions per rolling 24 hours per app and user (rate-limiting page)."],
  sources: [src(SOURCES.conversations), src(SOURCES.insights), src(SOURCES.rateLimits)],
};

export const THREADS_OPERATIONS: OperationSpec[] = [
  {
    id: "threads.posts.create", provider: "threads", channel: "threads", title: "Publish a Threads post (container, then publish)", spendEffect: "none", actionKinds: ["original"], verification: "provider_read", isRead: false,
    restriction: R_POST,
    endpoint: { method: "POST", url: `${API}/{threads-user-id}/threads_publish`, docs: SOURCES.posts },
    limits: { perDay: 250, note: "250 API-published posts per profile per rolling 24 hours (carousels count once); live usage from GET /{threads-user-id}/threads_publishing_limit.", source: src(SOURCES.overview) },
    textLimit: { maxChars: TEXT_MAX, source: src(SOURCES.posts) },
  },
  {
    id: "threads.replies.create", provider: "threads", channel: "threads", title: "Reply to a Threads post or reply (held for review A)", spendEffect: "none", actionKinds: ["reply", "requested_item"], verification: "provider_read", isRead: false,
    restriction: R_REPLY,
    endpoint: { method: "POST", url: `${API}/{threads-user-id}/threads`, docs: SOURCES.createReplies },
    limits: { perDay: 1_000, note: "1,000 API-published replies per profile per rolling 24 hours (reply_config).", source: src(SOURCES.overview) },
    textLimit: { maxChars: TEXT_MAX, source: src(SOURCES.posts) },
  },
  {
    id: "threads.replies.read", provider: "threads", channel: "threads", title: "Inbound replies in the conversations of the account's recent posts", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "inbound",
    restriction: R_READ,
    endpoint: { method: "GET", url: `${API}/{threads-media-id}/conversation`, docs: SOURCES.conversations },
    limits: { note: "Own posts: limit default 25, max 100 per call; conversation returns all reply depths, reverse chronological by default.", source: src(SOURCES.user) },
  },
  {
    id: "threads.media.insights", provider: "threads", channel: "threads", title: "Post metrics", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "metrics",
    restriction: R_READ,
    endpoint: { method: "GET", url: `${API}/{threads-media-id}/insights`, docs: SOURCES.insightsRef },
    limits: { note: "Metrics: views, likes, replies, reposts, quotes, shares (views and shares are labelled 'in development'); nested replies are not counted.", source: src(SOURCES.insights) },
  },
];

const HOST = "threads";
const HIDDEN = new Set(["HIDDEN", "COVERED", "BLOCKED", "RESTRICTED"]);

/**
 * Character count for the 500 limit: graphemes, with an emoji counted as its UTF-8 bytes (Posts). unconfirmed: the
 * documentation names grapheme splitting and the emoji rule only; other multi-byte characters count as one.
 */
export function threadsTextLength(text: string): number {
  const seg = new Intl.Segmenter("en", { granularity: "grapheme" });
  const enc = new TextEncoder();
  let n = 0;
  for (const { segment } of seg.segment(text)) n += /\p{Extended_Pictographic}/u.test(segment) ? enc.encode(segment).length : 1;
  return n;
}

/** Distinct links as the Posts page counts them (text URLs plus a different link_attachment). */
export function threadsLinkCount(text: string, attachment: string | null): number {
  const norm = (u: string) => u.toLowerCase().replace(/^https?:\/\//, "").replace(/[).,!?]+$/, "").replace(/\/$/, "");
  const found = new Set((text.match(/\b(?:https?:\/\/|www\.)[^\s<>"]+/gi) ?? []).map(norm));
  if (attachment) found.add(norm(attachment));
  return found.size;
}

export function threadsRefine(status: number, body: any): Partial<FailureInfo> | null {
  const raw = JSON.stringify(body ?? "");
  // unconfirmed: the error is documented by its code string only; the envelope is assumed to be Graph's.
  if (raw.includes("THREADS_API__LINK_LIMIT_EXCEEDED")) return { class: "content_defect", message: "THREADS_API__LINK_LIMIT_EXCEEDED: more than 5 links" };
  return graphRefine(status, body);
}

interface ThMedia { id: string; text?: string; timestamp?: string; permalink?: string; username?: string; is_reply?: boolean; is_reply_owned_by_me?: boolean; hide_status?: string; has_replies?: boolean; root_post?: { id?: string }; replied_to?: { id?: string } }

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.floor(Number.isFinite(n) ? n : lo)));
const sleep = (ms: number) => (ms > 0 ? new Promise<void>((r) => setTimeout(r, ms)) : Promise.resolve());

/** A short keyword query from the post text (URLs removed), for the keyword-search public check. */
function searchPhrase(text: string): string {
  return text.replace(/\b(?:https?:\/\/|www\.)[^\s]+/gi, " ").replace(/[#@]/g, " ").split(/\s+/).filter(Boolean).slice(0, 8).join(" ").slice(0, 200);
}

export const threadsAdapter: ProviderAdapter = {
  id: "threads",
  hostKeys: [HOST],
  operations: THREADS_OPERATIONS,

  async execute(ctx, input): Promise<ExecuteResult> {
    const op = input.operation;
    if (op !== "threads.posts.create" && op !== "threads.replies.create") return { outcome: "failed", failure: { class: "policy_denial", message: `unknown write operation ${op}` } };
    const isReply = op === "threads.replies.create";
    const token = await ctx.credential(input.accountId);
    if (!token) return { outcome: "failed", failure: missingCredential(input.accountId) };
    const userId = String(input.externalAccountId ?? "");
    if (!/^[0-9]+$/.test(userId)) return { outcome: "failed", failure: { class: "setup_required", message: "the Threads account has no user id" } };
    const text = String(input.payload.text ?? "").trim();
    const target = isReply ? String(input.payload.inReplyTo ?? "") : "";
    if (isReply && !/^[0-9]+$/.test(target)) return { outcome: "failed", failure: { class: "policy_denial", message: "a Threads reply needs the id of the post it answers" } };
    const media = Array.isArray(input.payload.media) ? (input.payload.media as Array<{ url?: string; type?: string }>) : [];
    const first = media[0]?.url ? media[0] : null;
    const link = typeof input.payload.link === "string" && input.payload.link.trim() ? input.payload.link.trim() : null;
    if (!first && !text) return { outcome: "failed", failure: { class: "content_defect", message: "text is required for a text post" } };
    if (first && link) return { outcome: "failed", failure: { class: "content_defect", message: "link_attachment can only be used on TEXT posts" } };
    if (threadsTextLength(text) > TEXT_MAX) return { outcome: "failed", failure: { class: "content_defect", message: `text exceeds ${TEXT_MAX} characters (emojis count as their UTF-8 bytes)` } };
    if (threadsLinkCount(text, link) > LINK_MAX) return { outcome: "failed", failure: { class: "content_defect", message: `more than ${LINK_MAX} links (THREADS_API__LINK_LIMIT_EXCEEDED)` } };
    const fail = (r: HttpResult): ExecuteResult => ({ outcome: "failed", failure: graphFailure(ctx, r, threadsRefine) });

    // Live quota first (a read): posts and replies have separate budgets.
    const q = await request(ctx, { hostKey: HOST, path: `/${userId}/threads_publishing_limit`, token, query: { fields: isReply ? "reply_quota_usage,reply_config" : "quota_usage,config" } });
    const qOk = okResponse(q);
    if (!qOk) return fail(q);
    const row = (qOk.body?.data ?? [])[0] as Record<string, any> | undefined;
    const used = isReply ? row?.reply_quota_usage : row?.quota_usage;
    const total = isReply ? row?.reply_config?.quota_total : row?.config?.quota_total;
    if (typeof used === "number" && typeof total === "number" && used >= total) return { outcome: "failed", failure: { class: "rate_limited", message: `Threads ${isReply ? "reply" : "post"} quota used: ${used} of ${total} per rolling 24 hours`, retryAfterSeconds: null } };

    // Step 1: container. A lost or 5xx answer is unknown like every write (a container is not public by itself).
    const form: Record<string, string> = {};
    if (first) {
      const isVideo = first.type === "video" || /\.(mp4|mov)(\?|$)/i.test(String(first.url));
      form.media_type = isVideo ? "VIDEO" : "IMAGE";
      form[isVideo ? "video_url" : "image_url"] = String(first.url);
      if (text) form.text = text;
    } else {
      form.media_type = "TEXT";
      form.text = text;
      if (link) form.link_attachment = link;
    }
    if (isReply) form.reply_to_id = target;
    // AI self-disclosure is set explicitly: true only when the work order says the media is AI-generated.
    form.is_made_with_ai = input.payload.aiGenerated === true ? "true" : "false";
    const c = await request(ctx, { hostKey: HOST, path: `/${userId}/threads`, method: "POST", token, form });
    const created = graphOutcome(ctx, c, (b) => ({ externalId: b?.id ? String(b.id) : null }), threadsRefine);
    if (created.outcome !== "submitted") return created.outcome === "unknown" ? { outcome: "unknown", reason: `container creation: ${created.reason}` } : created;
    const containerId = created.externalId;

    // Step 2: wait for FINISHED within the documented bound.
    let status = "IN_PROGRESS";
    for (let i = 0; i < THREADS_CONTAINER_POLL.maxChecks; i++) {
      if (i > 0) await sleep(THREADS_CONTAINER_POLL.intervalMs);
      const s = okResponse(await request(ctx, { hostKey: HOST, path: `/${containerId}`, token, query: { fields: "status,error_message" } }));
      status = String(s?.body?.status ?? "UNKNOWN");
      if (status === "FINISHED") break;
      if (status === "ERROR" || status === "EXPIRED") return { outcome: "failed", failure: { class: "content_defect", message: `container ${status.toLowerCase()}: ${String(s?.body?.error_message ?? "").slice(0, 200)}` } };
      if (status === "PUBLISHED") return { outcome: "unknown", reason: "the container reports PUBLISHED before this call published it" };
    }
    if (status !== "FINISHED") return { outcome: "unknown", reason: `container ${containerId} not FINISHED after ${THREADS_CONTAINER_POLL.maxChecks} checks (${status}); not published` };

    // Step 3: publish exactly once.
    const p = await request(ctx, { hostKey: HOST, path: `/${userId}/threads_publish`, method: "POST", token, form: { creation_id: containerId } });
    return graphOutcome(ctx, p, (b) => ({ externalId: b?.id ? String(b.id) : null }), threadsRefine);
  },

  async reconcile(ctx, input): Promise<ReconcileResult> {
    const isReply = input.operation === "threads.replies.create";
    const token = await ctx.credential(input.accountId);
    if (!token) return { state: "unknown", evidence: { reason: "no credential to read the account" } };
    const userId = String(input.externalAccountId ?? "");
    const text = String(input.payload.text ?? "").trim();
    let id = input.externalId;
    if (!id) {
      if (!text) return { state: "not_found", evidence: { reason: "no text to match" } };
      const target = String(input.payload.inReplyTo ?? "");
      const r = await request(ctx, { hostKey: HOST, path: `/${userId}/${isReply ? "replies" : "threads"}`, token, query: { fields: isReply ? "id,text,timestamp,replied_to" : "id,text,timestamp", limit: 25 } });
      const ok = okResponse(r);
      if (!ok) return { state: "unknown", evidence: { reason: "own posts read failed", status: statusOf(r) } };
      const hit = ((ok.body?.data ?? []) as ThMedia[]).find((m) => (m.text ?? "").trim() === text && (!isReply || !target || m.replied_to?.id === target));
      if (!hit) return { state: "not_found", evidence: { searched: `own ${isReply ? "replies" : "posts"}, latest 25`, matchedOn: "exact text" } };
      id = hit.id;
    }

    const own = await request(ctx, { hostKey: HOST, path: `/${id}`, token, query: { fields: "id,text,permalink,timestamp,username,is_reply,hide_status" } });
    if (graphNotFound(own)) return { state: "not_found", evidence: { externalId: id, ownerRead: "not found" } };
    const ownOk = okResponse(own);
    if (!ownOk) return { state: "unknown", evidence: { externalId: id, ownerRead: statusOf(own) } };
    const m = ownOk.body as ThMedia;
    if (m.hide_status && HIDDEN.has(m.hide_status)) return { state: "delivered_not_public", evidence: { externalId: id, ownerRead: { hide_status: m.hide_status } } };

    // Public check: keyword search returns public media only.
    const phrase = searchPhrase(m.text ?? text);
    if (!phrase || !m.username) return { state: "submitted", evidence: { externalId: id, publicCheck: "nothing to search for" } };
    const at = Date.parse(m.timestamp ?? "");
    const since = Number.isFinite(at) ? Math.max(1_688_540_400, Math.floor(at / 1000) - 60) : undefined;
    const s = await request(ctx, { hostKey: HOST, path: "/keyword_search", token, query: { q: phrase, search_type: "RECENT", author_username: m.username, fields: "id,permalink,timestamp", since, limit: 100 } });
    const sOk = okResponse(s);
    if (sOk) {
      const hit = ((sOk.body?.data ?? []) as ThMedia[]).find((x) => x.id === id);
      if (hit) return { state: "verified", externalId: String(id), publicUrl: hit.permalink ?? m.permalink ?? null, evidence: { externalId: id, method: "keyword search (public media only)" } };
      // Search can lag, and sensitive keywords return nothing, so absence is not proof of a private post.
      return { state: "submitted", evidence: { externalId: id, publicCheck: "not yet returned by public keyword search" } };
    }
    if (graphPermissionError(s)) return { state: "submitted", evidence: { externalId: id, publicCheck: "token lacks threads_keyword_search" } };
    return { state: "unknown", evidence: { externalId: id, publicCheck: statusOf(s) } };
  },

  async read(ctx, input): Promise<ReadResult> {
    if (input.operation !== "threads.replies.read") throw new Error(`threads: unknown read operation ${input.operation}`);
    const token = input.accountId ? await ctx.credential(input.accountId) : null;
    if (!token) throw Object.assign(new Error("threads read: no credential"), { failure: missingCredential(input.accountId) });
    const userId = String(input.externalAccountId ?? "");
    if (!userId) return { items: [], cursor: input.cursor, usage: { reads: 0 } };
    const sinceIso = typeof input.cursor.since === "string" ? input.cursor.since : null;
    const since = sinceIso ? Date.parse(sinceIso) : 0;
    const maxPosts = clamp(Number(input.params.maxPosts ?? 25), 1, 100);
    const posts = await request(ctx, { hostKey: HOST, path: `/${userId}/threads`, token, query: { fields: "id,timestamp,permalink,has_replies", limit: maxPosts } });
    const pOk = okResponse(posts);
    if (!pOk) throw graphReadError(ctx, posts, "threads", threadsRefine);
    const items: DiscoveryItem[] = [];
    let newest = since;
    let reads = 1;
    const fields = "id,text,timestamp,username,permalink,root_post,replied_to,is_reply_owned_by_me,hide_status";
    for (const p of (pOk.body?.data ?? []) as ThMedia[]) {
      if (p.has_replies === false) continue;
      let after: string | undefined;
      // The conversation is reverse chronological by default, so paging stops at the first reply at or before the cursor.
      for (let page = 0; page < 5; page++) {
        const r = await request(ctx, { hostKey: HOST, path: `/${p.id}/conversation`, token, query: { fields, reverse: "true", after } });
        reads++;
        const ok = okResponse(r);
        if (!ok) {
          if (items.length) break;
          throw graphReadError(ctx, r, "threads", threadsRefine);
        }
        let reachedCursor = false;
        for (const x of (ok.body?.data ?? []) as ThMedia[]) {
          const at = Date.parse(x.timestamp ?? "");
          if (Number.isFinite(at) && at <= since) {
            reachedCursor = true;
            break;
          }
          if (!Number.isFinite(at) || x.is_reply_owned_by_me === true) continue;
          newest = Math.max(newest, at);
          items.push({
            externalId: x.id, observedAt: x.timestamp!, url: x.permalink ?? p.permalink ?? "", text: x.text ?? "", kind: "reply",
            // username is returned only for public users (Replies and conversations); otherwise the author is unknown.
            author: x.username ?? null,
            meta: { threadId: x.replied_to?.id ?? x.root_post?.id ?? p.id, replyId: x.id, rootPostId: x.root_post?.id ?? p.id, repliedToId: x.replied_to?.id ?? null, hideStatus: x.hide_status ?? null },
          });
        }
        after = !reachedCursor && ok.body?.paging?.next ? ok.body?.paging?.cursors?.after : undefined;
        if (!after) break;
      }
    }
    return { items, cursor: { since: newest ? new Date(newest).toISOString() : sinceIso }, usage: { reads } };
  },

  async metrics(ctx, input): Promise<{ items: MetricItem[] }> {
    const token = await ctx.credential(input.accountId);
    const observedAt = ctx.now().toISOString();
    const NAMES = ["impressions", "views", "engagements", "likes", "replies", "reposts", "quotes", "shares", "clicks"] as const;
    const unknown = (id: string): MetricItem[] => NAMES.map((metric) => ({ externalId: id, metric, value: null, observedAt }));
    if (!token) return { items: input.externalIds.flatMap(unknown) };
    const METRICS = ["views", "likes", "replies", "reposts", "quotes", "shares"];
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
      else if (r.kind === "response" && graphError(r.body)?.code === 100 && !graphNotFound(r)) for (const metric of METRICS) take(okResponse(await request(ctx, { hostKey: HOST, path: `/${id}/insights`, token, query: { metric } }))?.body);
      const v = (k: string) => values.get(k) ?? null;
      const parts = [v("likes"), v("replies"), v("reposts"), v("quotes")];
      items.push(
        { externalId: id, metric: "impressions", value: v("views"), observedAt },
        { externalId: id, metric: "views", value: v("views"), observedAt },
        // Engagements = likes + replies + reposts + quotes ("shares" is still labelled in development and reported apart).
        { externalId: id, metric: "engagements", value: parts.every((x) => x !== null) ? parts.reduce<number>((a, x) => a + (x as number), 0) : null, observedAt },
        { externalId: id, metric: "likes", value: v("likes"), observedAt },
        { externalId: id, metric: "replies", value: v("replies"), observedAt },
        { externalId: id, metric: "reposts", value: v("reposts"), observedAt },
        { externalId: id, metric: "quotes", value: v("quotes"), observedAt },
        { externalId: id, metric: "shares", value: v("shares"), observedAt },
        // Link clicks exist only as a user-level metric (threads_insights `clicks`), not per post.
        { externalId: id, metric: "clicks", value: null, observedAt },
      );
    }
    return { items };
  },

  async probe(ctx, input) {
    // Read-only: reads the profile and the publishing quota. No test posts.
    const token = await ctx.credential(input.accountId);
    if (!token) return { ok: false, detail: "no credential for this account" };
    const r = await request(ctx, { hostKey: HOST, path: `/${encodeURIComponent(input.externalAccountId)}`, token, query: { fields: "id,username" } });
    if (!okResponse(r)?.body?.id) {
      const f = graphFailure(ctx, r, threadsRefine);
      return { ok: false, detail: `${f.class}: ${f.message}` };
    }
    if (input.operation === "threads.posts.create" || input.operation === "threads.replies.create") {
      const q = await request(ctx, { hostKey: HOST, path: `/${encodeURIComponent(input.externalAccountId)}/threads_publishing_limit`, token, query: { fields: "quota_usage,config,reply_quota_usage,reply_config" } });
      if (!okResponse(q)) {
        const f = graphFailure(ctx, q, threadsRefine);
        return { ok: false, detail: `publishing quota read failed: ${f.class}: ${f.message}` };
      }
    }
    return { ok: true, detail: "profile read succeeded" };
  },
};
