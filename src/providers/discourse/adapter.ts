/**
 * Discourse forum adapter (Legiit's own forum, forum.legiit.com, is "Powered by Discourse"). Written against the
 * Discourse API reference (https://docs.discourse.org/, OpenAPI document https://docs.discourse.org/openapi.json, read
 * 2026-12-19) and Discourse's own pages on meta.discourse.org for API keys and rate limits.
 *
 * Authentication: an API key created by a forum admin, sent as the Api-Key header with the account's username as
 * Api-Username (the reference's Authentication section). The key comes from ctx.credential(accountId); the username
 * is the account's externalAccountId. The forum's base URL is ctx.baseUrl("discourse").
 *
 * Verification is public: the created post is read back anonymously (no key) through the topic's JSON, which "provides
 * the same content as [its] HTML counterpart". A post that an anonymous reader cannot see (hidden, deleted, in a
 * restricted category, unlisted, or waiting for moderator approval) is delivered_not_public. Whether a post is still up
 * after the forum's moderation time is rechecked later by the engine's verification schedule, not here.
 */
import type { FailureInfo } from "../../core/recovery";
import { executeOutcome, failureOf, missingCredential, okResponse, request, sha256Hex, type HttpResult } from "../http";
import type { DiscoveryItem, ExecuteResult, MetricItem, OperationSpec, ProviderAdapter, ProviderContext, ReadResult, ReconcileResult, Restriction } from "../types";
import { parseHtml, plainText } from "../../legiit/html";

const READ_AT = "2026-12-19";
export const SOURCES = {
  reference: "https://docs.discourse.org/",
  openapi: "https://docs.discourse.org/openapi.json",
  createPost: "https://docs.discourse.org/#tag/Posts/operation/createTopicPostPM",
  latest: "https://docs.discourse.org/#tag/Topics/operation/listLatestTopics",
  topic: "https://docs.discourse.org/#tag/Topics/operation/getTopic",
  topicPosts: "https://docs.discourse.org/#tag/Topics/operation/getSpecificPostsFromTopic",
  externalId: "https://docs.discourse.org/#tag/Topics/operation/getTopicByExternalId",
  post: "https://docs.discourse.org/#tag/Posts/operation/getPost",
  notifications: "https://docs.discourse.org/#tag/Notifications/operation/getNotifications",
  categories: "https://docs.discourse.org/#tag/Categories/operation/listCategories",
  site: "https://docs.discourse.org/#tag/Site/operation/getSite",
  rateLimits: "https://meta.discourse.org/t/available-settings-for-global-rate-limits-and-throttling/78612",
  apiKeys: "https://meta.discourse.org/t/create-and-configure-an-api-key/230124",
  legiitForum: "https://forum.legiit.com/",
} as const;
const src = (url: string) => ({ url, readAt: READ_AT });

const HOST = "discourse";
const RATE_NOTE = "Admin API requests: 60 per minute shared by all admin keys; user API keys: 20 per minute and 2,880 per day. Respect 429 responses.";

const R_WRITE: Restriction = {
  summary: "Creating topics and posts through the official API with an admin-issued API key for the posting account (Legiit's own forum).",
  automated: "allowed_with_conditions",
  conditions: [
    "A forum admin creates the API key (Admin > Advanced > API Keys), limited to the posting user (User Level: Single User) with the scope needed.",
    "Posts follow the forum's own rules; categories whose description or the configured list forbids promotion are flagged by the discovery read.",
    "Stay within the global API rate limits; respect 429.",
    "Closed or archived topics are not replied to.",
  ],
  sources: [src(SOURCES.reference), src(SOURCES.createPost), src(SOURCES.apiKeys), src(SOURCES.rateLimits)],
};
const R_REPLY: Restriction = { ...R_WRITE, summary: "Replies through the official API; every reply is held for review A before it is sent.", conditions: [...R_WRITE.conditions, "Every reply is held for review A before it is sent."] };
const R_READ: Restriction = { summary: "Reads through the official API with the account's key.", automated: "allowed", conditions: [RATE_NOTE], sources: [src(SOURCES.reference), src(SOURCES.rateLimits)] };

const LIMITS_ADMIN = { perHour: 3_600, note: RATE_NOTE, source: src(SOURCES.rateLimits) };

export const DISCOURSE_OPERATIONS: OperationSpec[] = [
  {
    id: "discourse.latest.read", provider: "discourse", channel: "forum", title: "Listen: latest forum topics", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "discovery",
    restriction: R_READ, endpoint: { method: "GET", url: "{forum}/latest.json", docs: SOURCES.latest }, limits: LIMITS_ADMIN,
  },
  {
    id: "discourse.topics.create", provider: "discourse", channel: "forum", title: "Start a forum topic", spendEffect: "none", actionKinds: ["original"], verification: "public_fetch", isRead: false,
    restriction: R_WRITE, endpoint: { method: "POST", url: "{forum}/posts.json", docs: SOURCES.createPost }, limits: LIMITS_ADMIN,
  },
  {
    id: "discourse.posts.reply", provider: "discourse", channel: "forum", title: "Reply in a forum topic (held for review A)", spendEffect: "none", actionKinds: ["reply", "requested_item"], verification: "public_fetch", isRead: false,
    restriction: R_REPLY, endpoint: { method: "POST", url: "{forum}/posts.json", docs: SOURCES.createPost }, limits: LIMITS_ADMIN,
  },
  {
    id: "discourse.notifications.read", provider: "discourse", channel: "forum", title: "Inbound: replies, mentions and quotes of the account", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "inbound",
    restriction: R_READ, endpoint: { method: "GET", url: "{forum}/notifications.json", docs: SOURCES.notifications }, limits: LIMITS_ADMIN,
  },
];

// ------------------------------------------------------------------------------------------------
// Helpers

type Res = Extract<HttpResult, { kind: "response" }>;
const failedResult = (cls: FailureInfo["class"], message: string): ExecuteResult => ({ outcome: "failed", failure: { class: cls, message } });
const toError = (op: string, f: FailureInfo): Error => Object.assign(new Error(`${op} failed: ${f.class}: ${f.message}`), { failure: f });
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);
const int = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v.trim()) ? Number(v) : Number.NaN;
  return Number.isInteger(n) && n > 0 ? n : null;
};
const base = (ctx: ProviderContext) => ctx.baseUrl(HOST).replace(/\/+$/, "");
const auth = (key: string, username: string) => ({ "Api-Key": key, "Api-Username": username });

/**
 * Discourse error bodies are not in the reference; the shapes below are the ones reported on meta.discourse.org
 * (unconfirmed): an invalid key or username answers 403 with error_type "invalid_access"; a rate limit answers 429
 * with extras.wait_seconds.
 */
function refine(status: number, body: any): Partial<FailureInfo> | null {
  const text = Array.isArray(body?.errors) ? body.errors.join(" ") : typeof body === "string" ? body : "";
  if (status === 403 && /api username or key is invalid/i.test(text)) return { class: "auth_expired", message: "the API key or username is not accepted" };
  if (status === 429) {
    const wait = Number(body?.extras?.wait_seconds);
    return Number.isFinite(wait) ? { class: "rate_limited", retryAfterSeconds: wait } : null;
  }
  if (status === 422) return { class: "content_defect", message: `the forum refused the post: ${text.slice(0, 200)}` };
  return null;
}
const failure = (ctx: ProviderContext, r: HttpResult) => failureOf(ctx, r, { refine });
const readError = (ctx: ProviderContext, op: string, r: HttpResult) => toError(op, failure(ctx, r));

/** The topic reference embedded at creation: "ov-" + 40 hex characters of the action key. */
export async function externalIdFor(actionKey: string): Promise<string> {
  return `ov-${(await sha256Hex(`discourse:${actionKey}`)).slice(0, 40)}`;
}

const postUrl = (ctx: ProviderContext, p: { post_url?: string; topic_slug?: string; topic_id?: number; post_number?: number }) =>
  p.post_url ? `${base(ctx)}${p.post_url}` : `${base(ctx)}/t/${p.topic_slug ?? "-"}/${p.topic_id}/${p.post_number}`;
const cookedText = (html: unknown) => (typeof html === "string" && html ? plainText(parseHtml(html)) : "");

// ------------------------------------------------------------------------------------------------
// Writes

/** A 200 that carries {action: "enqueued"} is a post waiting for moderator approval (shape unconfirmed). */
function onCreated(ctx: ProviderContext) {
  return (b: any) => {
    if (b?.action === "enqueued" && b?.pending_post?.id) return { externalId: `pending:${b.pending_post.id}`, publicUrl: null };
    if (!b?.id) return null;
    return { externalId: String(b.id), publicUrl: b.hidden ? null : postUrl(ctx, b) };
  };
}

async function createTopic(ctx: ProviderContext, input: { accountId: string; externalAccountId: string; actionKey: string; payload: Record<string, any> }): Promise<ExecuteResult> {
  const p = input.payload;
  const title = str(p.title);
  const raw = str(p.text) ?? str(p.raw);
  if (!title || !raw) return failedResult("content_defect", "a topic needs a title and a body");
  const key = await ctx.credential(input.accountId);
  if (!key) return { outcome: "failed", failure: missingCredential(input.accountId) };
  const body: Record<string, unknown> = { title, raw, external_id: await externalIdFor(input.actionKey) };
  const category = int(p.categoryId ?? p.category);
  if (category) body.category = category;
  const r = await request(ctx, { hostKey: HOST, path: "/posts.json", method: "POST", headers: auth(key, input.externalAccountId), json: body });
  return executeOutcome(ctx, r, onCreated(ctx), { refine });
}

/** Topic id and post number of the post being answered: payload.threadId, then "topic/post" in inReplyTo. */
function replyTarget(p: Record<string, any>): { topicId: number | null; replyTo: number | null } {
  const m = /^(\d+)\/(\d+)$/.exec(String(p.inReplyTo ?? ""));
  return { topicId: int(p.threadId) ?? (m ? Number(m[1]) : null), replyTo: int(p.replyToPostNumber) ?? (m ? Number(m[2]) : null) };
}

async function reply(ctx: ProviderContext, input: { accountId: string; externalAccountId: string; actionKey: string; payload: Record<string, any> }): Promise<ExecuteResult> {
  const p = input.payload;
  const raw = str(p.text) ?? str(p.raw);
  const { topicId, replyTo } = replyTarget(p);
  if (!raw) return failedResult("content_defect", "a reply needs a body");
  if (!topicId) return failedResult("content_defect", "a reply needs the topic id (payload.threadId)");
  const key = await ctx.credential(input.accountId);
  if (!key) return { outcome: "failed", failure: missingCredential(input.accountId) };
  // Platform rule the adapter can check: closed or archived topics take no replies.
  const t = await request(ctx, { hostKey: HOST, path: `/t/${topicId}.json`, headers: auth(key, input.externalAccountId) });
  const topic = okResponse(t)?.body;
  if (!topic) return { outcome: "failed", failure: failure(ctx, t) };
  if (topic.closed || topic.archived) return failedResult("policy_denial", `topic ${topicId} is ${topic.closed ? "closed" : "archived"}; no reply was sent`);
  if (topic.deleted_at) return failedResult("not_found", `topic ${topicId} was deleted`);
  const body: Record<string, unknown> = { topic_id: topicId, raw };
  if (replyTo) body.reply_to_post_number = replyTo;
  const r = await request(ctx, { hostKey: HOST, path: "/posts.json", method: "POST", headers: auth(key, input.externalAccountId), json: body });
  return executeOutcome(ctx, r, onCreated(ctx), { refine });
}

// ------------------------------------------------------------------------------------------------
// Reconcile (never resends)

/** Anonymous read of the post through its topic: what any visitor sees. */
async function publicCheck(ctx: ProviderContext, topicId: number, postId: number): Promise<ReconcileResult> {
  const t = await request(ctx, { hostKey: HOST, path: `/t/${topicId}.json` });
  const ev = { topicId, postId, checkedAt: ctx.now().toISOString(), note: "the engine rechecks that the post is still up after the forum's moderation time" };
  if (t.kind === "transport" || (t.kind === "response" && t.status >= 500)) return { state: "submitted", evidence: { ...ev, publicCheck: `unavailable (${t.kind === "response" ? t.status : t.error})` } };
  if (t.status === 403 || t.status === 404) return { state: "delivered_not_public", evidence: { ...ev, anonymousStatus: t.status, reason: "the topic is not visible to signed-out visitors" } };
  if (!okResponse(t)) return { state: "submitted", evidence: { ...ev, publicCheck: `status ${t.status}` } };
  const topic = t.body;
  let post = (topic?.post_stream?.posts ?? []).find((x: any) => x.id === postId);
  if (!post && Array.isArray(topic?.post_stream?.stream) && topic.post_stream.stream.includes(postId)) {
    const pr = await request(ctx, { hostKey: HOST, path: `/t/${topicId}/posts.json?post_ids[]=${postId}` });
    post = (okResponse(pr)?.body?.post_stream?.posts ?? []).find((x: any) => x.id === postId);
  }
  if (topic.visible === false) return { state: "delivered_not_public", evidence: { ...ev, reason: "the topic is unlisted" } };
  if (topic.deleted_at) return { state: "delivered_not_public", evidence: { ...ev, reason: "the topic was deleted" } };
  if (!post) return { state: "delivered_not_public", evidence: { ...ev, reason: "the post is not in the public topic (awaiting approval, deleted or hidden)" } };
  if (post.hidden || post.deleted_at || post.user_deleted) return { state: "delivered_not_public", evidence: { ...ev, hidden: !!post.hidden, deleted: !!(post.deleted_at || post.user_deleted), reason: "the post is hidden or deleted" } };
  const url = postUrl(ctx, { post_url: post.post_url, topic_slug: post.topic_slug ?? topic.slug, topic_id: topicId, post_number: post.post_number });
  return { state: "verified", evidence: { ...ev, postNumber: post.post_number, url }, publicUrl: url, externalId: String(postId) };
}

/** Topic id from GET /t/external_id/{id}.json: a 301 to /t/{topic_id}.json, or the topic itself if the redirect was followed. */
function topicIdFromExternal(r: HttpResult): number | null | "error" {
  if (r.kind !== "response") return "error";
  if (r.status === 404) return null;
  const loc = r.headers.get("location");
  if (r.status >= 300 && r.status < 400 && loc) {
    const m = /\/t\/(?:[^/]+\/)?(\d+)(?:\.json)?(?:[/?#]|$)/.exec(new URL(loc, "https://x.invalid").pathname);
    return m ? Number(m[1]) : "error";
  }
  if (okResponse(r) && int(r.body?.id)) return Number(r.body.id);
  return "error";
}

async function findOwnReply(ctx: ProviderContext, key: string, me: string, topicId: number, raw: string): Promise<{ postId: number | null; error?: string }> {
  const h = auth(key, me);
  const t = await request(ctx, { hostKey: HOST, path: `/t/${topicId}.json`, headers: h });
  if (!okResponse(t)) return { postId: null, error: `topic read ${t.kind === "response" ? t.status : t.error}` };
  const stream: number[] = (t as Res).body?.post_stream?.stream ?? [];
  const tail = stream.slice(-20);
  const q = tail.map((id) => `post_ids[]=${id}`).join("&");
  const pr = q ? await request(ctx, { hostKey: HOST, path: `/t/${topicId}/posts.json?${q}`, headers: h }) : null;
  const prOk = pr ? okResponse(pr) : null;
  const posts: any[] = prOk ? prOk.body?.post_stream?.posts ?? [] : (t as Res).body?.post_stream?.posts ?? [];
  const mine = posts.filter((p) => p.username === me).sort((a, b) => b.post_number - a.post_number).slice(0, 5);
  for (const c of mine) {
    const r = await request(ctx, { hostKey: HOST, path: `/posts/${c.id}.json`, headers: h });
    if (String(okResponse(r)?.body?.raw ?? "").trim() === raw.trim() && okResponse(r)) return { postId: c.id };
  }
  return { postId: null };
}

async function reconcile(ctx: ProviderContext, input: { operation: string; accountId: string; externalAccountId: string; actionKey: string; externalId: string | null; payload: Record<string, any> }): Promise<ReconcileResult> {
  const key = await ctx.credential(input.accountId);
  if (!key) return { state: "unknown", evidence: { reason: "no credential to look the post up" } };
  const h = auth(key, input.externalAccountId);
  const raw = str(input.payload.text) ?? str(input.payload.raw) ?? "";
  let postId = input.externalId && /^\d+$/.test(input.externalId) ? Number(input.externalId) : null;
  let topicId: number | null = null;
  const pendingNote = input.externalId?.startsWith("pending:") ? "the post was queued for moderator approval" : null;

  if (postId) {
    const r = await request(ctx, { hostKey: HOST, path: `/posts/${postId}.json`, headers: h });
    if (r.kind === "response" && r.status === 404) return { state: "not_found", evidence: { postId } };
    const ok = okResponse(r);
    if (!ok) return { state: "unknown", evidence: { reason: `post read failed: ${r.kind === "response" ? r.status : r.error}` } };
    topicId = Number(ok.body.topic_id);
  } else if (input.operation === "discourse.topics.create") {
    const ext = await externalIdFor(input.actionKey);
    const r = await request(ctx, { hostKey: HOST, path: `/t/external_id/${encodeURIComponent(ext)}.json`, headers: h });
    const tid = topicIdFromExternal(r);
    if (tid === "error") return { state: "unknown", evidence: { reason: "external id lookup failed", externalRef: ext } };
    if (tid === null) return pendingNote ? { state: "delivered_not_public", evidence: { reason: pendingNote, externalRef: ext } } : { state: "not_found", evidence: { externalRef: ext } };
    topicId = tid;
    const t = await request(ctx, { hostKey: HOST, path: `/t/${tid}.json`, headers: h });
    const first = okResponse(t)?.body?.post_stream?.posts?.[0];
    if (!first) return { state: "unknown", evidence: { reason: "topic read failed", topicId: tid } };
    postId = Number(first.id);
  } else {
    const { topicId: tid } = replyTarget(input.payload);
    if (!tid) return { state: "failed", evidence: { reason: "the payload names no topic" } };
    topicId = tid;
    const found = await findOwnReply(ctx, key, input.externalAccountId, tid, raw);
    if (found.error) return { state: "unknown", evidence: { reason: found.error, topicId: tid } };
    if (!found.postId) return pendingNote ? { state: "delivered_not_public", evidence: { reason: pendingNote, topicId: tid } } : { state: "not_found", evidence: { topicId: tid, matchedBy: "username and exact raw among the topic's last 20 posts" } };
    postId = found.postId;
  }
  return publicCheck(ctx, topicId, postId);
}

// ------------------------------------------------------------------------------------------------
// Reads

/** Category descriptions that forbid promotion (a configured list of ids, slugs or names takes precedence). */
const NO_PROMOTION = /\b(?:no|not allowed|don'?t|do not|never|without)\b[^.!?\n]{0,60}\b(?:promot\w*|self[- ]?promo\w*|advertis\w*|affiliate links?|marketing|selling|solicit\w*)|\b(?:self[- ]?promotion|promotion|advertising|solicitation)\b[^.!?\n]{0,40}\b(?:not (?:allowed|permitted)|prohibited|forbidden|banned|removed)\b/i;

async function readLatest(ctx: ProviderContext, input: { accountId: string | null; externalAccountId: string | null; cursor: Record<string, unknown>; params: Record<string, unknown> }): Promise<ReadResult<DiscoveryItem>> {
  const op = "discourse.latest.read";
  const key = input.accountId ? await ctx.credential(input.accountId) : null;
  if (!key || !input.externalAccountId) throw toError(op, missingCredential(input.accountId));
  const h = auth(key, input.externalAccountId);
  const p = input.params;
  const perPage = int(p.perPage);
  const max = int(p.maxItems) ?? Number.POSITIVE_INFINITY;
  let reads = 0;
  const cats = await request(ctx, { hostKey: HOST, path: "/categories.json", query: { include_subcategories: "true" }, headers: h });
  reads++;
  const catsOk = okResponse(cats);
  if (!catsOk) throw readError(ctx, op, cats);
  const configured = new Set((Array.isArray(p.noPromotionCategories) ? p.noPromotionCategories : []).map((x) => String(x).toLowerCase()));
  const catMap = new Map<number, { id: number; name: string; slug: string; noPromotion: boolean; basis: string | null }>();
  const addCat = (c: any) => {
    const desc = String(c.description_text ?? c.description ?? "");
    const listed = configured.has(String(c.id)) || configured.has(String(c.slug).toLowerCase()) || configured.has(String(c.name).toLowerCase());
    const m = NO_PROMOTION.exec(desc);
    catMap.set(Number(c.id), { id: Number(c.id), name: String(c.name), slug: String(c.slug), noPromotion: listed || !!m, basis: listed ? "configured list" : m ? `category description: "${m[0].slice(0, 120)}"` : null });
    for (const s of c.subcategory_list ?? []) addCat(s);
  };
  for (const c of catsOk.body?.category_list?.categories ?? []) addCat(c);

  const r = await request(ctx, { hostKey: HOST, path: "/latest.json", query: { order: "activity", per_page: perPage ?? undefined }, headers: h });
  reads++;
  const ok = okResponse(r);
  if (!ok) throw readError(ctx, op, r);
  const users = new Map<number, string>((ok.body?.users ?? []).map((u: any) => [Number(u.id), String(u.username)]));
  const since = typeof input.cursor.lastBumpedAt === "string" ? input.cursor.lastBumpedAt : null;
  const topics: any[] = (ok.body?.topic_list?.topics ?? []).filter((t: any) => t.archetype !== "private_message" && (!since || String(t.bumped_at) > since));
  topics.sort((a, b) => String(a.bumped_at).localeCompare(String(b.bumped_at)));
  const take = topics.slice(0, max === Number.POSITIVE_INFINITY ? topics.length : max);
  const observedAt = ctx.now().toISOString();
  const items: DiscoveryItem[] = [];
  for (const t of take) {
    const tr = await request(ctx, { hostKey: HOST, path: `/t/${t.id}.json`, headers: h });
    reads++;
    const first = okResponse(tr)?.body?.post_stream?.posts?.find((x: any) => x.post_number === 1);
    const body = cookedText(first?.cooked).slice(0, 4000);
    const cat = catMap.get(Number(t.category_id)) ?? null;
    const opPoster = t.posters?.find((x: any) => /original poster/i.test(String(x.description ?? "")));
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
    items.push({
      externalId: `topic:${t.id}:${t.highest_post_number ?? t.posts_count}`,
      observedAt,
      url: `${base(ctx)}/t/${t.slug}/${t.id}`,
      text: body ? `${t.title}\n\n${body}` : String(t.title),
      kind: "topic",
      author: first?.username ?? (opPoster ? users.get(Number(opPoster.user_id)) ?? null : null),
      metrics: { views: num(t.views), replies: num(t.reply_count), likes: num(t.like_count) },
      meta: {
        topicId: Number(t.id), threadId: String(t.id), title: t.title, unanswered: t.posts_count === 1, postsCount: num(t.posts_count),
        category: cat ? { id: cat.id, name: cat.name, slug: cat.slug } : { id: num(t.category_id), name: null, slug: null },
        noPromotion: cat?.noPromotion ?? false, noPromotionBasis: cat?.basis ?? null,
        closed: !!t.closed, archived: !!t.archived, pinned: !!t.pinned, createdAt: t.created_at ?? null, bumpedAt: t.bumped_at ?? null, lastPostedAt: t.last_posted_at ?? null, bodyAvailable: !!first,
      },
    });
  }
  const last = take.length ? String(take[take.length - 1].bumped_at) : since;
  return { items, cursor: { lastBumpedAt: last, pending: topics.length - take.length, pageSize: ok.body?.topic_list?.per_page ?? null }, usage: { reads } };
}

async function readNotifications(ctx: ProviderContext, input: { accountId: string | null; externalAccountId: string | null; cursor: Record<string, unknown>; params: Record<string, unknown> }): Promise<ReadResult<DiscoveryItem>> {
  const op = "discourse.notifications.read";
  const key = input.accountId ? await ctx.credential(input.accountId) : null;
  if (!key || !input.externalAccountId) throw toError(op, missingCredential(input.accountId));
  const me = input.externalAccountId;
  const h = auth(key, me);
  let reads = 0;
  const site = await request(ctx, { hostKey: HOST, path: "/site.json", headers: h });
  reads++;
  const siteOk = okResponse(site);
  if (!siteOk) throw readError(ctx, op, site);
  const types = (siteOk.body?.notification_types ?? {}) as Record<string, number>;
  const wanted = new Map<number, string>(["replied", "mentioned", "quoted"].filter((n) => typeof types[n] === "number").map((n) => [types[n]!, n]));
  const r = await request(ctx, { hostKey: HOST, path: "/notifications.json", headers: h });
  reads++;
  const ok = okResponse(r);
  if (!ok) throw readError(ctx, op, r);
  const lastId = typeof input.cursor.lastId === "number" ? input.cursor.lastId : 0;
  const max = int(input.params.maxItems) ?? Number.POSITIVE_INFINITY;
  const fresh = (ok.body?.notifications ?? []).filter((n: any) => Number(n.id) > lastId && wanted.has(Number(n.notification_type)) && int(n.topic_id) && int(n.post_number)).sort((a: any, b: any) => a.id - b.id);
  const take = fresh.slice(0, max === Number.POSITIVE_INFINITY ? fresh.length : max);
  const observedAt = ctx.now().toISOString();
  const items: DiscoveryItem[] = [];
  const topicCache = new Map<number, any>();
  for (const n of take) {
    const topicId = Number(n.topic_id);
    let topic = topicCache.get(topicId);
    if (!topic) {
      const tr = await request(ctx, { hostKey: HOST, path: `/t/${topicId}.json`, headers: h });
      reads++;
      topic = okResponse(tr)?.body ?? null;
      topicCache.set(topicId, topic);
    }
    let post = topic?.post_stream?.posts?.find((x: any) => x.post_number === n.post_number);
    if (!post && topic?.post_stream?.stream?.length) {
      const q = topic.post_stream.stream.slice(-20).map((id: number) => `post_ids[]=${id}`).join("&");
      const pr = await request(ctx, { hostKey: HOST, path: `/t/${topicId}/posts.json?${q}`, headers: h });
      reads++;
      post = okResponse(pr)?.body?.post_stream?.posts?.find((x: any) => x.post_number === n.post_number);
    }
    const from = post?.username ?? n.data?.original_username ?? n.data?.username ?? n.data?.display_username ?? null;
    const kind = wanted.get(Number(n.notification_type))!;
    items.push({
      externalId: `${topicId}/${n.post_number}`,
      observedAt,
      url: `${base(ctx)}/t/${n.slug ?? topic?.slug ?? "-"}/${topicId}/${n.post_number}`,
      text: post ? cookedText(post.cooked) : String(n.data?.excerpt ?? ""),
      kind: kind === "mentioned" ? "mention" : "reply",
      author: from,
      meta: { threadId: String(topicId), from, notificationId: Number(n.id), notificationType: kind, topicId, postNumber: Number(n.post_number), postId: post?.id ?? null, topicTitle: topic?.title ?? n.data?.topic_title ?? null, bodyAvailable: !!post, read: !!n.read },
    });
  }
  const newest = take.length ? Number(take[take.length - 1].id) : lastId;
  return { items, cursor: { lastId: newest, pending: fresh.length - take.length }, usage: { reads } };
}

// ------------------------------------------------------------------------------------------------

export const discourseAdapter: ProviderAdapter = {
  id: "discourse",
  hostKeys: [HOST],
  operations: DISCOURSE_OPERATIONS,

  async execute(ctx, input) {
    if (input.operation === "discourse.topics.create") return createTopic(ctx, input);
    if (input.operation === "discourse.posts.reply") return reply(ctx, input);
    return failedResult("hard_refusal", `unknown operation ${input.operation}`);
  },

  reconcile,

  async read(ctx, input) {
    if (input.operation === "discourse.latest.read") return readLatest(ctx, input);
    if (input.operation === "discourse.notifications.read") return readNotifications(ctx, input);
    throw toError(input.operation, { class: "hard_refusal", message: `unknown operation ${input.operation}` });
  },

  /**
   * likes: the "like" post action count (the like action's id is read from /site.json post_action_types); replies:
   * reply_count; reads: the post's reads; views: the topic's views, for a topic's first post only. engagements =
   * likes + replies. Anything not reported is null.
   */
  async metrics(ctx, input) {
    const key = await ctx.credential(input.accountId);
    const observedAt = ctx.now().toISOString();
    const nulls = (id: string): MetricItem[] => ["likes", "replies", "reads", "views", "engagements"].map((metric) => ({ externalId: id, metric, value: null, observedAt }));
    if (!key) return { items: input.externalIds.flatMap(nulls) };
    const h = auth(key, input.externalAccountId);
    const site = await request(ctx, { hostKey: HOST, path: "/site.json", headers: h });
    const likeId: number | null = (okResponse(site)?.body?.post_action_types ?? []).find((t: any) => t.name_key === "like")?.id ?? null;
    const items: MetricItem[] = [];
    for (const id of input.externalIds) {
      if (!/^\d+$/.test(id)) {
        items.push(...nulls(id));
        continue;
      }
      const r = await request(ctx, { hostKey: HOST, path: `/posts/${id}.json`, headers: h });
      const p = okResponse(r)?.body;
      if (!p) {
        items.push(...nulls(id));
        continue;
      }
      const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
      const likes = likeId === null || !Array.isArray(p.actions_summary) ? null : (p.actions_summary.find((a: any) => a.id === likeId)?.count ?? 0);
      const replies = num(p.reply_count);
      let views: number | null = null;
      if (p.post_number === 1) {
        const t = await request(ctx, { hostKey: HOST, path: `/t/${p.topic_id}.json`, headers: h });
        views = num(okResponse(t)?.body?.views);
      }
      items.push(
        { externalId: id, metric: "likes", value: likes, observedAt },
        { externalId: id, metric: "replies", value: replies, observedAt },
        { externalId: id, metric: "reads", value: num(p.reads), observedAt },
        { externalId: id, metric: "views", value: views, observedAt },
        { externalId: id, metric: "engagements", value: likes !== null && replies !== null ? likes + replies : null, observedAt },
      );
    }
    return { items };
  },

  async probe(ctx, input) {
    const key = await ctx.credential(input.accountId);
    if (!key) return { ok: false, detail: "no credential for this account" };
    const r = await request(ctx, { hostKey: HOST, path: "/latest.json", query: { per_page: 1 }, headers: auth(key, input.externalAccountId) });
    if (okResponse(r)) return { ok: true, detail: `forum reachable; the key reads as ${input.externalAccountId} (write scope is shown by the key's grant)` };
    const f = failure(ctx, r);
    return { ok: false, detail: `${f.class}: ${f.message}` };
  },
};
