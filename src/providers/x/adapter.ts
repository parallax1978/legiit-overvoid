/**
 * X (formerly Twitter) API v2 adapter. Written against the first-party documentation on docs.x.com, read
 * 2026-12-19 (OpenAPI spec version 2.175 as shown on the pages). Every fact used here is cited in SOURCES; where
 * two first-party pages disagree, the OpenAPI operation page wins and the disagreement is noted.
 *
 * Authentication: writes use the account's OAuth 2.0 user-context token (scopes tweet.read, tweet.write,
 * users.read). Public verification uses the app-only bearer token ("app:x" in the vault): a post that an app-only
 * lookup returns is publicly visible, which is X's documented public status and needs no scraping of x.com (X
 * documents that non-API automation leads to suspension).
 */
import { saidToAccount } from "../../core/x-posts";
import type { FailureInfo } from "../../core/recovery";
import { executeOutcome, failureOf, missingCredential, okResponse, request, sha256Hex, statusOf, type HttpResult } from "../http";
import type { CreditBalance, DiscoveryItem, ExecuteResult, MetricItem, OperationSpec, ProviderAdapter, ProviderContext, ReadResult, ReconcileResult, Restriction } from "../types";

const READ_AT = "2026-12-19";
export const SOURCES = {
  createPost: "https://docs.x.com/x-api/posts/create-post.md",
  searchRecent: "https://docs.x.com/x-api/posts/search-recent-posts.md",
  searchIntro: "https://docs.x.com/x-api/posts/search/introduction.md",
  userPosts: "https://docs.x.com/x-api/users/get-posts.md",
  mentions: "https://docs.x.com/x-api/users/get-mentions.md",
  postsByIds: "https://docs.x.com/x-api/posts/get-posts-by-ids.md",
  postById: "https://docs.x.com/x-api/posts/get-post-by-id.md",
  metrics: "https://docs.x.com/x-api/fundamentals/metrics.md",
  rateLimits: "https://docs.x.com/x-api/fundamentals/rate-limits.md",
  pricing: "https://docs.x.com/x-api/getting-started/pricing.md",
  errors: "https://docs.x.com/x-api/fundamentals/response-codes-and-errors.md",
  guidelines: "https://docs.x.com/developer-guidelines.md",
  counting: "https://docs.x.com/fundamentals/counting-characters",
} as const;
const src = (url: string) => ({ url, readAt: READ_AT });

/**
 * Field selection parameter. The OpenAPI operation pages name it "post.fields"; the metrics page's curl examples
 * still use "tweet.fields". Reads try the spec name first and fall back once to the older name if the API rejects
 * the parameter (reads have no side effects, so the second attempt is safe).
 */
const FIELDS_PARAMS = ["post.fields", "tweet.fields"] as const;
const POST_FIELDS = "created_at,author_id,public_metrics,lang,conversation_id,in_reply_to_user_id,entities";
/** The writer's own name and description come with the post at no extra read, and tell an advertiser from a buyer (D-118). */
const USER_FIELDS = "username,name,description,public_metrics";

const AUTOMATION_CONDITIONS = [
  "The account shows X's 'Automated' profile label and discloses automation in its bio, linking to a human-managed account (Developer Guidelines).",
  "No identical content across multiple accounts (Developer Guidelines: spam / platform manipulation).",
  "Stay within the documented rate limits.",
];

const R_POST: Restriction = {
  summary: "Original posts through the official API are allowed for an automated account that follows X's automation rules.",
  automated: "allowed_with_conditions",
  conditions: AUTOMATION_CONDITIONS,
  sources: [src(SOURCES.guidelines), src(SOURCES.createPost)],
};
const R_REPLY: Restriction = {
  summary: "Automated replies, including AI-generated ones, are allowed without written approval only to users who engaged first, at most one reply per interaction. Replying to people because they mentioned a keyword is not allowed.",
  automated: "allowed_with_conditions",
  conditions: [...AUTOMATION_CONDITIONS, "Reply only if the user engaged first; max 1 reply per interaction.", "No auto-replies to keyword mentions (unsolicited interaction).", "Every reply is still held for review A before it is sent."],
  sources: [src(SOURCES.guidelines)],
  alternative: "Where X will not take a reply by API, the send fails with X's reason and the approved text stays in the decision record for the reviewer to post by hand; Overvoid counts nothing it did not post.",
};
const R_READ: Restriction = { summary: "Reads through the official API.", automated: "allowed", conditions: ["Stay within the documented rate limits."], sources: [src(SOURCES.rateLimits)] };

export const X_OPERATIONS: OperationSpec[] = [
  {
    id: "x.posts.create", provider: "x", channel: "x", title: "Publish an original post", spendEffect: "none", actionKinds: ["original"], verification: "provider_read", isRead: false,
    restriction: R_POST,
    endpoint: { method: "POST", url: "https://api.x.com/2/tweets", docs: SOURCES.createPost },
    limits: { per15Min: 100, perDay: 10_000, note: "Per user 100 per 15 minutes; per app 10,000 per 24 hours. Metered: $0.015 per post, $0.200 per post with a URL.", source: src(SOURCES.rateLimits) },
    textLimit: { maxChars: 280, source: src(SOURCES.createPost), rule: "x_weighted", ruleSource: { url: SOURCES.counting, readAt: "2026-12-22" } },
  },
  {
    id: "x.posts.reply", provider: "x", channel: "x", title: "Reply to a post (held for review A)", spendEffect: "none", actionKinds: ["reply", "requested_item"], verification: "provider_read", isRead: false,
    restriction: R_REPLY,
    endpoint: { method: "POST", url: "https://api.x.com/2/tweets", docs: SOURCES.createPost },
    limits: { per15Min: 100, perDay: 10_000, note: "Shares the create-post limits.", source: src(SOURCES.rateLimits) },
    textLimit: { maxChars: 280, source: src(SOURCES.createPost), rule: "x_weighted", ruleSource: { url: SOURCES.counting, readAt: "2026-12-22" } },
  },
  {
    id: "x.search.recent", provider: "x", channel: "x", title: "Listen: recent search (last 7 days)", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "discovery",
    restriction: R_READ,
    endpoint: { method: "GET", url: "https://api.x.com/2/tweets/search/recent", docs: SOURCES.searchRecent },
    limits: { per15Min: 450, note: "Per app 450 per 15 minutes, per user 300; 10–100 results per page; 512-character query. Metered: $0.005 per post read; pay-per-use capped at 3 million post reads per billing cycle.", source: src(SOURCES.rateLimits) },
  },
  {
    id: "x.users.posts", provider: "x", channel: "x", title: "Own posts (history and calibration)", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "history",
    restriction: R_READ,
    endpoint: { method: "GET", url: "https://api.x.com/2/users/{id}/tweets", docs: SOURCES.userPosts },
    limits: { per15Min: 900, note: "Per user 900 per 15 minutes. Owned read: $0.001 per post when {id} is the authenticated app owner.", source: src(SOURCES.rateLimits) },
  },
  {
    id: "x.mentions.read", provider: "x", channel: "x", title: "Inbound mentions and replies", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "inbound",
    restriction: R_READ,
    endpoint: { method: "GET", url: "https://api.x.com/2/users/{id}/mentions", docs: SOURCES.mentions },
    limits: { per15Min: 300, note: "Per user 300 per 15 minutes.", source: src(SOURCES.rateLimits) },
  },
  {
    id: "x.posts.lookup", provider: "x", channel: "x", title: "Post metrics", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "metrics",
    restriction: R_READ,
    endpoint: { method: "GET", url: "https://api.x.com/2/tweets?ids=", docs: SOURCES.postsByIds },
    limits: { per15Min: 5_000, note: "Up to 100 ids per call. Non-public metrics only for own posts created within the last 30 days.", source: src(SOURCES.metrics) },
  },
];

const HOST = "x";
const APP_CREDENTIAL = "app:x";

interface XPost { id: string; text: string; created_at?: string; author_id?: string; lang?: string; conversation_id?: string; in_reply_to_user_id?: string; public_metrics?: Record<string, number>; non_public_metrics?: Record<string, number>; entities?: { mentions?: Array<{ id?: string; username?: string }> } }
interface XUser { id: string; username: string; name?: string; description?: string; public_metrics?: Record<string, number> }

const permalink = (id: string, username?: string | null) => `https://x.com/${username || "i/web"}/status/${id}`;

/** X error bodies are RFC 7807 problems with a `type` URL; the legacy shape is `{errors:[{code,message}]}`. */
function refine(status: number, body: any): Partial<FailureInfo> | null {
  const type = String(body?.type ?? body?.errors?.[0]?.type ?? "");
  const tail = type.split("/").pop() ?? "";
  if (status === 402 || tail === "credits-depleted") return { class: "credits_exhausted", message: "X reports the API credits are used up (credits-depleted)." };
  if (tail === "usage-capped" || tail === "spend-cap-reached") return { class: "credits_exhausted", message: `X reports a usage or spend cap (${tail}).` };
  if (tail === "client-forbidden") return { class: "setup_required", message: `X refused the app (${body?.reason ?? "client-forbidden"}).` };
  if (tail === "missing-scopes") return { class: "setup_required", message: `The X connection lacks scopes: ${(body?.missing_scopes ?? []).join(", ") || "unknown"}. Reconnect with tweet.read, tweet.write and users.read.` };
  if (tail === "unsupported-authentication") return { class: "setup_required", message: "X does not accept this kind of token for the operation." };
  if (tail === "resource-not-found") return { class: "not_found", message: "X reports the post does not exist or was deleted." };
  if (status === 401) return { class: "auth_expired", message: "X rejected the access token (401)." };
  return null;
}

async function idempotencyKey(actionKey: string): Promise<string> {
  // 1–255 printable ASCII characters, no spaces (create-post page).
  return `ov-${(await sha256Hex(actionKey)).slice(0, 48)}`;
}

/** Reads: try the spec's field parameter name, then the older one if the API rejects the parameter. */
async function readWithFields(ctx: ProviderContext, token: string, path: string, query: Record<string, string | number | undefined>): Promise<HttpResult> {
  let last: HttpResult | null = null;
  for (const name of FIELDS_PARAMS) {
    const r = await request(ctx, { hostKey: HOST, path, token, query: { ...query, [name]: POST_FIELDS } });
    last = r;
    const rejectedParam = r.kind === "response" && r.status === 400 && JSON.stringify(r.body ?? "").includes(name);
    if (!rejectedParam) return r;
  }
  return last!;
}

function toItem(p: XPost, users: Map<string, XUser>, kind: string): DiscoveryItem {
  const author = p.author_id ? users.get(p.author_id) : undefined;
  const m = p.public_metrics ?? {};
  return {
    externalId: p.id,
    observedAt: p.created_at ?? new Date(0).toISOString(),
    url: permalink(p.id, author?.username),
    text: p.text,
    kind,
    author: author?.username ?? p.author_id ?? null,
    metrics: {
      likes: m.like_count ?? null,
      replies: m.reply_count ?? null,
      reposts: m.retweet_count ?? m.repost_count ?? null,
      quotes: m.quote_count ?? null,
      bookmarks: m.bookmark_count ?? null,
      impressions: m.impression_count ?? null,
      authorFollowers: author?.public_metrics?.followers_count ?? null,
    },
    meta: { lang: p.lang ?? null, authorId: p.author_id ?? null, threadId: p.conversation_id ?? p.id, conversationId: p.conversation_id ?? null, inReplyToUserId: p.in_reply_to_user_id ?? null, about: [author?.name, author?.description].filter(Boolean).join(". ") || null },
  };
}

function usersOf(body: any): Map<string, XUser> {
  return new Map(((body?.includes?.users ?? []) as XUser[]).map((u) => [u.id, u]));
}

async function paged(ctx: ProviderContext, token: string, path: string, query: Record<string, string | number | undefined>, maxItems: number, kind: string): Promise<{ items: DiscoveryItem[]; newestId: string | null; error: HttpResult | null; handles: Map<string, string> }> {
  const items: DiscoveryItem[] = [];
  /** Account id to name, from the posts' own mentions. */
  const handles = new Map<string, string>();
  let newestId: string | null = null;
  let next: string | undefined;
  for (;;) {
    const r = await readWithFields(ctx, token, path, { ...query, pagination_token: next });
    const ok = okResponse(r);
    if (!ok) return { items, newestId, error: r, handles };
    const body = ok.body ?? {};
    newestId ??= body.meta?.newest_id ?? null;
    const users = usersOf(body);
    for (const p of (body.data ?? []) as XPost[]) {
      items.push(toItem(p, users, kind));
      for (const m of p.entities?.mentions ?? []) if (m.id && m.username) handles.set(m.id, m.username);
    }
    next = body.meta?.next_token;
    if (!next || items.length >= maxItems) return { items: items.slice(0, maxItems), newestId, error: null, handles };
  }
}

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.floor(n)));

function readFailure(ctx: ProviderContext, r: HttpResult): Error {
  const f = failureOf(ctx, r, { resetIsEpoch: true, refine });
  return Object.assign(new Error(`x read failed: ${f.class}: ${f.message}`), { failure: f });
}

export const xAdapter: ProviderAdapter = {
  id: "x",
  hostKeys: [HOST],
  operations: X_OPERATIONS,

  async execute(ctx, input): Promise<ExecuteResult> {
    if (input.operation !== "x.posts.create" && input.operation !== "x.posts.reply") return { outcome: "failed", failure: { class: "policy_denial", message: `unknown write operation ${input.operation}` } };
    const token = await ctx.credential(input.accountId);
    if (!token) return { outcome: "failed", failure: missingCredential(input.accountId) };
    const text = String(input.payload.text ?? "").trim();
    if (!text) return { outcome: "failed", failure: { class: "content_defect", message: "empty post text" } };
    const body: Record<string, unknown> = { text };
    if (input.operation === "x.posts.reply") {
      const target = String(input.payload.inReplyTo ?? "");
      if (!/^[0-9]{1,19}$/.test(target)) return { outcome: "failed", failure: { class: "policy_denial", message: "an X reply needs the id of the post it answers" } };
      // X permits automated replies only to users who engaged first. Confirm it on the target itself.
      const engaged = await engagedFirst(ctx, token, target, input.externalAccountId);
      if (engaged === "error") return { outcome: "failed", failure: { class: "transient", message: "could not read the post being answered" } };
      if (!engaged) return { outcome: "failed", failure: { class: "policy_denial", message: "X allows automated replies only to users who engaged with the account first" } };
      body.reply = { in_reply_to_tweet_id: target };
    }
    const r = await request(ctx, { hostKey: HOST, path: "/2/tweets", method: "POST", token, json: body, headers: { "idempotency-key": await idempotencyKey(input.actionKey) } });
    return executeOutcome(ctx, r, (b) => ({ externalId: b?.data?.id ?? null, publicUrl: b?.data?.id ? permalink(b.data.id) : null }), { resetIsEpoch: true, refine });
  },

  async reconcile(ctx, input): Promise<ReconcileResult> {
    let id = input.externalId;
    if (!id) {
      // The response was lost: look for the post on the account's own timeline by its exact text.
      const token = await ctx.credential(input.accountId);
      if (!token) return { state: "unknown", evidence: { reason: "no credential to search the account's posts" } };
      const text = String(input.payload.text ?? "").trim();
      const r = await readWithFields(ctx, token, `/2/users/${encodeURIComponent(input.externalAccountId)}/tweets`, { max_results: 20 });
      const ok = okResponse(r);
      if (!ok) return { state: "unknown", evidence: { reason: "timeline read failed", status: statusOf(r) } };
      const hit = ((ok.body?.data ?? []) as XPost[]).find((p) => p.text.trim() === text);
      if (!hit) return { state: "not_found", evidence: { searched: "own timeline, latest 20 posts", matchedOn: "exact text" } };
      id = hit.id;
    }
    // Public status: an app-only lookup returns only what the public can see.
    const app = await ctx.credential(APP_CREDENTIAL);
    if (!app) return { state: "submitted", evidence: { externalId: id, publicCheck: "no X app-only bearer token is stored (Accounts → X → app-only bearer token), so public status was not checked" } };
    const r = await readWithFields(ctx, app, `/2/tweets/${encodeURIComponent(id)}`, {});
    if (r.kind === "response" && r.status === 404) return { state: "not_found", evidence: { externalId: id, appOnlyLookup: 404 } };
    const ok = okResponse(r);
    if (!ok) return { state: "unknown", evidence: { externalId: id, appOnlyLookup: statusOf(r) } };
    const post = ok.body?.data as XPost | undefined;
    if (!post?.id) {
      const problem = ok.body?.errors?.[0];
      return { state: problem ? "delivered_not_public" : "unknown", evidence: { externalId: id, appOnlyLookup: 200, problem: problem?.type ?? null } };
    }
    return { state: "verified", externalId: post.id, publicUrl: permalink(post.id), evidence: { externalId: post.id, appOnlyLookup: 200, method: "app-only post lookup (public visibility)" } };
  },

  async read(ctx, input): Promise<ReadResult> {
    const token = await ctx.credential(input.accountId ?? APP_CREDENTIAL);
    if (!token) throw Object.assign(new Error("x read: no credential"), { failure: missingCredential(input.accountId) });
    const cursor = input.cursor as { since_id?: string };
    if (input.operation === "x.search.recent") {
      const query = String(input.params.query ?? "").trim();
      if (!query) return { items: [], cursor, usage: { reads: 0 } };
      const maxItems = clamp(Number(input.params.maxItems ?? 100), 10, 1_000);
      const r = await paged(ctx, token, "/2/tweets/search/recent", { query: query.slice(0, 512), max_results: clamp(maxItems, 10, 100), since_id: cursor.since_id, sort_order: "recency", expansions: "author_id", "user.fields": USER_FIELDS }, maxItems, "post");
      if (r.error && !r.items.length) throw readFailure(ctx, r.error);
      return { items: r.items, cursor: { since_id: r.newestId ?? cursor.since_id }, usage: { reads: r.items.length } };
    }
    if (input.operation === "x.mentions.read") {
      if (!input.externalAccountId) return { items: [], cursor, usage: { reads: 0 } };
      // A first read (no place saved yet) starts at the time the caller gives, so mentions written before it are
      // neither returned nor billed (D-102). Once a place is saved the read goes on from there.
      const from = !cursor.since_id && input.params.since ? new Date(String(input.params.since)) : null;
      const startTime = from && from > new Date("2010-11-06T00:00:00Z") ? from.toISOString().replace(/\.\d{3}Z$/, "Z") : undefined;
      const r = await paged(ctx, token, `/2/users/${encodeURIComponent(input.externalAccountId)}/mentions`, { max_results: 100, since_id: cursor.since_id, start_time: startTime, expansions: "author_id", "user.fields": USER_FIELDS }, 500, "mention");
      if (r.error && !r.items.length) throw readFailure(ctx, r.error);
      // X lists every post with the account's name in it. Which of them are said to the account is told here (D-118).
      const me = input.externalAccountId;
      const items = r.items.map((it) => ({ ...it, meta: { ...it.meta, forAccount: saidToAccount({ text: it.text, author: it.author ?? null, authorId: it.meta?.authorId as string | null, inReplyToUserId: it.meta?.inReplyToUserId as string | null }, { id: me, handle: r.handles.get(me) ?? null }) } }));
      return { items, cursor: { since_id: r.newestId ?? cursor.since_id }, usage: { reads: r.items.length } };
    }
    if (input.operation === "x.users.posts") {
      if (!input.externalAccountId) return { items: [], cursor, usage: { reads: 0 } };
      const since = input.params.since ? new Date(String(input.params.since)) : null;
      const startTime = since && since > new Date("2010-11-06T00:00:00Z") ? since.toISOString() : undefined;
      const r = await paged(ctx, token, `/2/users/${encodeURIComponent(input.externalAccountId)}/tweets`, { max_results: 100, start_time: startTime, exclude: "retweets,replies" }, clamp(Number(input.params.maxItems ?? 800), 5, 3_200), "post");
      if (r.error && !r.items.length) throw readFailure(ctx, r.error);
      return { items: r.items, cursor: {}, usage: { reads: r.items.length } };
    }
    throw new Error(`x: unknown read operation ${input.operation}`);
  },

  async balance(ctx): Promise<CreditBalance | null> {
    // Pay-per-use credits are the developer account's (the payer's), so the app credential reads them.
    // https://docs.x.com/x-api/usage/get-usage-credits: data.total_balance, USD, max(0, prepaid + free).
    const token = await ctx.credential(APP_CREDENTIAL);
    if (!token) return null;
    const r = await request(ctx, { hostKey: HOST, path: "/2/usage/credits", token });
    const ok = okResponse(r);
    if (!ok) throw readFailure(ctx, r);
    const v = ok.body?.data?.total_balance;
    if (typeof v !== "number" || !Number.isFinite(v)) throw new Error("x credits: the response carries no numeric data.total_balance");
    return { amountMinor: Math.round(v * 100), currency: "USD", detail: "X API pay-per-use credits (GET /2/usage/credits, data.total_balance)" };
  },

  async metrics(ctx, input): Promise<{ items: MetricItem[] }> {
    const token = await ctx.credential(input.accountId);
    const observedAt = ctx.now().toISOString();
    const unknown = (id: string): MetricItem[] => ["impressions", "engagements", "likes", "replies", "reposts", "quotes", "bookmarks", "clicks"].map((metric) => ({ externalId: id, metric, value: null, observedAt }));
    if (!token || !input.externalIds.length) return { items: input.externalIds.flatMap(unknown) };
    const items: MetricItem[] = [];
    for (let i = 0; i < input.externalIds.length; i += 100) {
      const ids = input.externalIds.slice(i, i + 100);
      // Non-public metrics (clicks) exist only for own posts under 30 days old; fall back to public metrics.
      let ok = okResponse(await request(ctx, { hostKey: HOST, path: "/2/tweets", token, query: { ids: ids.join(","), "post.fields": "public_metrics,non_public_metrics,created_at" } }));
      if (!ok || (ok.body?.errors?.length && !ok.body?.data?.length)) ok = okResponse(await readWithFields(ctx, token, "/2/tweets", { ids: ids.join(",") }));
      if (!ok) {
        items.push(...ids.flatMap(unknown));
        continue;
      }
      const got = new Map(((ok.body?.data ?? []) as XPost[]).map((p) => [p.id, p]));
      for (const id of ids) {
        const p = got.get(id);
        if (!p) {
          items.push(...unknown(id));
          continue;
        }
        const m = p.public_metrics ?? {};
        const n = p.non_public_metrics ?? {};
        const v = (x: number | undefined) => (typeof x === "number" ? x : null);
        const interactions = [m.like_count, m.reply_count, m.retweet_count ?? m.repost_count, m.quote_count, m.bookmark_count];
        items.push(
          { externalId: id, metric: "impressions", value: v(m.impression_count ?? n.impression_count), observedAt },
          // Public interactions summed; X's own non-public "engagements" (which also counts clicks) is preferred when present.
          { externalId: id, metric: "engagements", value: v(n.engagements) ?? (interactions.every((x) => typeof x === "number") ? interactions.reduce<number>((a, x) => a + (x as number), 0) : null), observedAt },
          { externalId: id, metric: "likes", value: v(m.like_count), observedAt },
          { externalId: id, metric: "replies", value: v(m.reply_count), observedAt },
          { externalId: id, metric: "reposts", value: v(m.retweet_count ?? m.repost_count), observedAt },
          { externalId: id, metric: "quotes", value: v(m.quote_count), observedAt },
          { externalId: id, metric: "bookmarks", value: v(m.bookmark_count), observedAt },
          { externalId: id, metric: "clicks", value: v(n.url_link_clicks), observedAt },
        );
      }
    }
    return { items };
  },

  async probe(ctx, input) {
    // Read-only: no test posts. Confirms the token works against the account's own timeline.
    const token = await ctx.credential(input.accountId);
    if (!token) return { ok: false, detail: "no credential for this account" };
    const r = await readWithFields(ctx, token, `/2/users/${encodeURIComponent(input.externalAccountId)}/tweets`, { max_results: 5 });
    if (okResponse(r)) return { ok: true, detail: "own-timeline read succeeded (write scope is confirmed by the connection's granted scopes)" };
    const f = failureOf(ctx, r, { resetIsEpoch: true, refine });
    return { ok: false, detail: `${f.class}: ${f.message}` };
  },
};

/** True when the target post answers or mentions the account; "error" when it could not be read. */
async function engagedFirst(ctx: ProviderContext, token: string, targetId: string, me: string): Promise<boolean | "error"> {
  const r = await readWithFields(ctx, token, `/2/tweets/${encodeURIComponent(targetId)}`, {});
  const p = okResponse(r)?.body?.data as XPost | undefined;
  if (!p) return "error";
  if (p.author_id === me) return false;
  return p.in_reply_to_user_id === me || (p.entities?.mentions ?? []).some((m) => m.id === me);
}
