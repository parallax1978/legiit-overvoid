/**
 * LinkedIn organization Page adapter (Community Management API). Written against Microsoft Learn's LinkedIn
 * Marketing documentation read 2026-12-19: Posts API and its schema, little text format, Comments API, Organization
 * Share Statistics, versioning, Community Management overview and app review, rate limits, error responses and
 * restricted uses. Every fact used is cited in SOURCES.
 *
 * Every call goes to https://api.linkedin.com/rest with the `LinkedIn-Version` header (YYYYMM, pinned below to the
 * newest version listed on the versioning page) and `X-Restli-Protocol-Version: 2.0.0`. URNs in paths and query
 * values are URL-encoded, including the parentheses of compound URNs; Rest.li `List(...)` values keep their
 * parentheses and commas, so those query strings are built by hand.
 *
 * Access: the Community Management API is a vetted product (Development tier, then Standard tier after a screencast
 * review). The member token in the vault must belong to an ADMINISTRATOR, CONTENT_ADMIN or
 * DIRECT_SPONSORED_CONTENT_POSTER of the Page. LinkedIn documents no API for publishing Articles or Newsletters or
 * for posting in Groups, so the adapter has no such operation.
 */
import type { FailureInfo } from "../../core/recovery";
import { executeOutcome, failureOf, missingCredential, okResponse, request, statusOf, type HttpResult } from "../http";
import type { DiscoveryItem, ExecuteResult, MetricItem, OperationSpec, ProviderAdapter, ProviderContext, ReadResult, ReconcileResult, Restriction } from "../types";

const READ_AT = "2026-12-19";
const LEARN = "https://learn.microsoft.com/en-us/linkedin";
export const SOURCES = {
  postsApi: `${LEARN}/marketing/community-management/shares/posts-api`,
  postSchema: `${LEARN}/marketing/community-management/shares/post-api-schema`,
  littleText: `${LEARN}/marketing/community-management/shares/little-text-format`,
  sharesOverview: `${LEARN}/marketing/community-management/shares`,
  commentsApi: `${LEARN}/marketing/community-management/shares/comments-api`,
  shareStatistics: `${LEARN}/marketing/community-management/organizations/share-statistics`,
  versioning: `${LEARN}/marketing/versioning`,
  overview: `${LEARN}/marketing/community-management/community-management-overview`,
  appReview: `${LEARN}/marketing/community-management-app-review`,
  rateLimits: `${LEARN}/shared/api-guide/concepts/rate-limits`,
  errors: `${LEARN}/marketing/error-responses`,
  restrictedUses: `${LEARN}/marketing/restricted-use-cases`,
  pagination: `${LEARN}/shared/api-guide/concepts/pagination`,
  refreshTokens: `${LEARN}/shared/authentication/programmatic-refresh-tokens`,
} as const;
const src = (url: string) => ({ url, readAt: READ_AT });

/** Newest LinkedIn-Version on the versioning page (2026-12-19). Versions are supported for at least one year. */
export const LINKEDIN_VERSION = "202611";
const HOST = "linkedin";
const HEADERS = { "linkedin-version": LINKEDIN_VERSION, "x-restli-protocol-version": "2.0.0" } as const;
const FINDER = { ...HEADERS, "x-restli-method": "FINDER" } as const;

const ACCESS_CONDITIONS = [
  "Community Management API access is vetted: the Development tier (500 calls per app and 100 per member per day) comes first; the Standard tier needs a screencast of each use case and test credentials.",
  "Only registered legal organizations with a commercial use case qualify; a super admin of the Page verifies the app, and the Community Management API must be the app's only product.",
  "The connected member must be an ADMINISTRATOR, CONTENT_ADMIN or DIRECT_SPONSORED_CONTENT_POSTER of the Page.",
];
const R_POST: Restriction = {
  summary: "Organization posts through the Posts API are allowed once the app has Community Management API access and the member has a posting role on the Page. LinkedIn documents no API for Articles, Newsletters or Group posts.",
  automated: "allowed_with_conditions",
  conditions: [...ACCESS_CONDITIONS, "Permission w_organization_social.", "Posts carry no @-mentions (mentions notify members)."],
  sources: [src(SOURCES.postsApi), src(SOURCES.overview), src(SOURCES.appReview), src(SOURCES.sharesOverview)],
  alternative: "Articles, Newsletters and Group posts have no documented API: a person publishes them in LinkedIn by hand (assisted, never counted as delivered).",
};
const R_REPLY: Restriction = {
  summary: "Comments on the Page's own posts can be answered as the organization through the Comments API.",
  automated: "allowed_with_conditions",
  conditions: [
    ...ACCESS_CONDITIONS,
    "Permission w_organization_social_feed.",
    "Only answers a comment someone else left on one of the Page's own posts (engaged first); checked by the adapter.",
    "Comment creation has a short-term one-minute throttle.",
  ],
  sources: [src(SOURCES.commentsApi), src(SOURCES.overview), src(SOURCES.appReview)],
};
const R_READ: Restriction = {
  summary: "Comments on the Page's posts can be read with r_organization_social_feed; LinkedIn limits how member data may be stored and used.",
  automated: "allowed_with_conditions",
  conditions: [
    ...ACCESS_CONDITIONS,
    "Permission r_organization_social_feed (comments) and r_organization_social (posts).",
    "Member social activity data may be stored for at most 48 hours and profile data for at most 24 hours.",
    "Member data is used only to manage the Page, shown only to people associated with the Page, and never used for sales or lead generation.",
  ],
  sources: [src(SOURCES.commentsApi), src(SOURCES.restrictedUses), src(SOURCES.overview)],
};
const R_STATS: Restriction = {
  summary: "Organic share statistics for the Page's posts.",
  automated: "allowed_with_conditions",
  conditions: [...ACCESS_CONDITIONS.slice(0, 2), "Permission rw_organization_admin; the member must be an ADMINISTRATOR of the Page.", "Organic statistics only, rolling 12 months."],
  sources: [src(SOURCES.shareStatistics), src(SOURCES.overview)],
};
const DAILY = { perDay: 100, note: "Development tier: 500 calls per app and 100 per member per day. Standard-tier limits are per application and per member, reset at midnight UTC, and shown only in the Developer Portal.", source: src(SOURCES.appReview) };

export const LINKEDIN_OPERATIONS: OperationSpec[] = [
  {
    id: "linkedin.org.posts.create", provider: "linkedin", channel: "linkedin", title: "Publish an organization post", spendEffect: "none", actionKinds: ["original"], verification: "provider_read", isRead: false,
    restriction: R_POST,
    endpoint: { method: "POST", url: "https://api.linkedin.com/rest/posts", docs: SOURCES.postsApi },
    limits: DAILY,
  },
  {
    id: "linkedin.org.comments.reply", provider: "linkedin", channel: "linkedin", title: "Answer a comment on a Page post (held for review A)", spendEffect: "none", actionKinds: ["reply", "requested_item"], verification: "provider_read", isRead: false,
    restriction: R_REPLY,
    endpoint: { method: "POST", url: "https://api.linkedin.com/rest/socialActions/{commentUrn}/comments", docs: SOURCES.commentsApi },
    limits: { ...DAILY, note: `${DAILY.note} Comment creation also has a short-term one-minute throttle.`, source: src(SOURCES.commentsApi) },
  },
  {
    id: "linkedin.org.comments.read", provider: "linkedin", channel: "linkedin", title: "Inbound comments on Page posts", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "inbound",
    restriction: R_READ,
    endpoint: { method: "GET", url: "https://api.linkedin.com/rest/socialActions/{postUrn}/comments", docs: SOURCES.commentsApi },
    limits: DAILY,
  },
  {
    id: "linkedin.org.shares.statistics", provider: "linkedin", channel: "linkedin", title: "Organic post statistics", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "metrics",
    restriction: R_STATS,
    endpoint: { method: "GET", url: "https://api.linkedin.com/rest/organizationalEntityShareStatistics", docs: SOURCES.shareStatistics },
    limits: DAILY,
  },
];

/** URL-encode a URN for a path or query value, including the parentheses of compound URNs. */
export const encodeUrn = (urn: string) => encodeURIComponent(urn).replace(/\(/g, "%28").replace(/\)/g, "%29");
export function orgUrn(externalAccountId: string): string {
  const s = String(externalAccountId).trim();
  return /^\d+$/.test(s) ? `urn:li:organization:${s}` : s;
}
const permalink = (urn: string) => `https://www.linkedin.com/feed/update/${urn}/`;
const POST_URN = /^urn:li:(share|ugcPost):\d+$/;
/** urn:li:comment:(urn:li:activity:123,456) -> { parent: "urn:li:activity:123", id: "456" } */
export function parseCommentUrn(urn: string): { parent: string; id: string } | null {
  const m = /^urn:li:comment:\((urn:li:[A-Za-z]+:\d+),(\d+)\)$/.exec(urn);
  return m ? { parent: m[1]!, id: m[2]! } : null;
}

/**
 * little text format: the reserved characters | { } @ [ ] ( ) < > # \ * _ ~ are escaped with a backslash. A `#word`
 * hashtag is kept as a hashtag element; `@` is always escaped, so no member or organization is mentioned.
 */
export function escapeLittle(text: string): string {
  return text.replace(/[|{}@[\]()<>#\\*_~]/g, (c, i: number) => (c === "#" && /[\p{L}\p{N}_]/u.test(text[i + 1] ?? "") && (i === 0 || /\s/.test(text[i - 1]!)) ? "#" : `\\${c}`));
}
/** Commentary as LinkedIn returns it (hashtag templates, escapes) back to plain text, for exact matching. */
export function littleToPlain(s: string): string {
  return String(s ?? "")
    .replace(/\{hashtag\|\\?#\|([^}]+)\}/g, "#$1")
    .replace(/\\([|{}@[\]()<>#\\*_~])/g, "$1");
}

function refine(status: number, body: any): Partial<FailureInfo> | null {
  const code = String(body?.code ?? "");
  const msg = String(body?.message ?? "");
  if (status === 426 || code === "NONEXISTENT_VERSION") return { class: "setup_required", message: `LinkedIn-Version ${LINKEDIN_VERSION} is not active any more; the adapter must move to a current version. ${msg}`.trim() };
  if (code === "VERSION_MISSING") return { class: "setup_required", message: "LinkedIn requires the LinkedIn-Version header." };
  if (status === 401) return { class: "auth_expired", message: `LinkedIn rejected the access token (${code || 401}). Reconnect the Page admin account.` };
  if (status === 403) return { class: "setup_required", message: `LinkedIn denied access (${code || 403}): the app needs Community Management API access with the right permission, and the member needs a Page role. ${msg}`.slice(0, 300) };
  if (status === 409) return { class: "transient", message: "LinkedIn reported a conflicting concurrent change." };
  return null;
}
/** LinkedIn documents no reset header: a short-term comment throttle lasts a minute, daily limits reset at midnight UTC. */
function withReset(ctx: ProviderContext, f: FailureInfo): FailureInfo {
  if (f.class !== "rate_limited" || (f.retryAfterSeconds ?? null) !== null) return f;
  if (/1 minute|short term/i.test(f.message)) return { ...f, retryAfterSeconds: 60 };
  const n = ctx.now();
  const midnight = Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate() + 1);
  return { ...f, retryAfterSeconds: Math.ceil((midnight - n.getTime()) / 1000) };
}
const fail = (ctx: ProviderContext, r: HttpResult) => withReset(ctx, failureOf(ctx, r, { refine }));
function readFailure(ctx: ProviderContext, r: HttpResult): Error {
  const f = fail(ctx, r);
  return Object.assign(new Error(`linkedin read failed: ${f.class}: ${f.message}`), { failure: f });
}
function outcome(ctx: ProviderContext, r: HttpResult, onOk: Parameters<typeof executeOutcome>[2]): ExecuteResult {
  const out = executeOutcome(ctx, r, onOk, { refine });
  return out.outcome === "failed" ? { outcome: "failed", failure: withReset(ctx, out.failure) } : out;
}

interface Post { id?: string; author: string; commentary?: string; visibility?: string; lifecycleState?: string; distribution?: { feedDistribution?: string }; createdAt?: number; publishedAt?: number }
interface Comment { id?: string; commentUrn?: string; actor: string; object?: string; parentComment?: string; message?: { text?: string }; created?: { time?: number }; commentsSummary?: { aggregatedTotalComments?: number } }

const getPost = (ctx: ProviderContext, token: string, urn: string, viewContext: "READER" | "AUTHOR") => request(ctx, { hostKey: HOST, path: `/rest/posts/${encodeUrn(urn)}?viewContext=${viewContext}`, token, headers: HEADERS });
const listComments = (ctx: ProviderContext, token: string, target: string, start: number, count: number) => request(ctx, { hostKey: HOST, path: `/rest/socialActions/${encodeUrn(target)}/comments?start=${start}&count=${count}`, token, headers: HEADERS });
const findPosts = (ctx: ProviderContext, token: string, org: string, count: number, sortBy: "CREATED" | "LAST_MODIFIED") => request(ctx, { hostKey: HOST, path: `/rest/posts?author=${encodeUrn(org)}&q=author&count=${count}&sortBy=${sortBy}&viewContext=AUTHOR`, token, headers: FINDER });

/** Public state of a post: READER context returns only published posts viewable by a general audience. */
async function postState(ctx: ProviderContext, token: string, urn: string): Promise<ReconcileResult> {
  const reader = await getPost(ctx, token, urn, "READER");
  const rOk = okResponse(reader);
  const isPublic = (p: Post) => p.lifecycleState === "PUBLISHED" && p.visibility === "PUBLIC" && (p.distribution?.feedDistribution ?? "MAIN_FEED") === "MAIN_FEED";
  if (rOk && isPublic(rOk.body as Post)) return { state: "verified", externalId: urn, publicUrl: permalink(urn), evidence: { externalId: urn, viewContext: "READER", lifecycleState: "PUBLISHED", visibility: "PUBLIC" } };
  const authorView = rOk ? reader : await getPost(ctx, token, urn, "AUTHOR");
  const author = okResponse(authorView);
  if (!author) {
    if (authorView.kind === "response" && authorView.status === 404) return { state: "not_found", evidence: { externalId: urn } };
    return { state: "unknown", evidence: { externalId: urn, status: statusOf(authorView) } };
  }
  const p = author.body as Post;
  const evidence = { externalId: urn, lifecycleState: p.lifecycleState ?? null, visibility: p.visibility ?? null, feedDistribution: p.distribution?.feedDistribution ?? null };
  if (p.lifecycleState === "PUBLISH_FAILED") return { state: "failed", evidence };
  if (p.lifecycleState === "PUBLISH_REQUESTED") return { state: "submitted", evidence };
  if (p.lifecycleState === "DRAFT" || p.visibility !== "PUBLIC" || p.distribution?.feedDistribution === "NONE") return { state: "delivered_not_public", evidence };
  return { state: "submitted", evidence: { ...evidence, publicCheck: "published but not yet returned in the READER view" } };
}

export const linkedinAdapter: ProviderAdapter = {
  id: "linkedin",
  hostKeys: [HOST],
  operations: LINKEDIN_OPERATIONS,

  async execute(ctx, input): Promise<ExecuteResult> {
    const token = await ctx.credential(input.accountId);
    if (!token) return { outcome: "failed", failure: missingCredential(input.accountId) };
    const org = orgUrn(input.externalAccountId);
    if (!/^urn:li:organization:\d+$/.test(org)) return { outcome: "failed", failure: { class: "setup_required", message: "the LinkedIn account id must be the Page's organization id or URN" } };
    const text = String(input.payload.text ?? "").trim();
    if (!text) return { outcome: "failed", failure: { class: "content_defect", message: "empty text" } };

    if (input.operation === "linkedin.org.posts.create") {
      const body: Record<string, unknown> = {
        author: org,
        commentary: escapeLittle(text),
        visibility: "PUBLIC",
        distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
        lifecycleState: "PUBLISHED",
        isReshareDisabledByAuthor: false,
      };
      const a = input.payload.article as { source?: string; title?: string; description?: string; thumbnail?: string } | undefined;
      if (a) {
        // Article posts: LinkedIn does not scrape the URL, so title (and optionally description / image URN) are sent.
        if (!a.source || !/^https?:\/\//.test(a.source) || !a.title) return { outcome: "failed", failure: { class: "content_defect", message: "an article post needs source (URL) and title" } };
        body.content = { article: { source: a.source, title: a.title, ...(a.description ? { description: a.description } : {}), ...(a.thumbnail && a.thumbnail.startsWith("urn:li:image:") ? { thumbnail: a.thumbnail } : {}) } };
      }
      const r = await request(ctx, { hostKey: HOST, path: "/rest/posts", method: "POST", token, headers: HEADERS, json: body });
      return outcome(ctx, r, (_b, h) => {
        const id = h.get("x-restli-id");
        return { externalId: id, publicUrl: id ? permalink(id) : null };
      });
    }

    if (input.operation === "linkedin.org.comments.reply") {
      const parentUrn = String(input.payload.inReplyTo ?? "");
      const parsed = parseCommentUrn(parentUrn);
      if (!parsed) return { outcome: "failed", failure: { class: "content_defect", message: "a LinkedIn reply needs the URN of the comment it answers" } };
      const object = String(input.payload.object ?? (POST_URN.test(parsed.parent) ? parsed.parent : ""));
      if (!POST_URN.test(object)) return { outcome: "failed", failure: { class: "content_defect", message: "a LinkedIn reply needs the URN of the Page post the comment is on (payload.object)" } };
      // Engaged first: the post is the Page's own, and the comment was written by someone else.
      const post = await getPost(ctx, token, object, "AUTHOR");
      const pOk = okResponse(post);
      if (!pOk) return { outcome: "failed", failure: fail(ctx, post) };
      if ((pOk.body as Post).author !== org) return { outcome: "failed", failure: { class: "policy_denial", message: "the adapter only answers comments on the Page's own posts" } };
      // A top-level comment is read under the post; a nested reply under its top-level comment (payload.parentComment).
      const top = input.payload.parentComment ? String(input.payload.parentComment) : null;
      const c = await request(ctx, { hostKey: HOST, path: `/rest/socialActions/${encodeUrn(top ?? object)}/comments/${parsed.id}`, token, headers: HEADERS });
      const cOk = okResponse(c);
      if (!cOk) return { outcome: "failed", failure: fail(ctx, c) };
      if ((cOk.body as Comment).actor === org) return { outcome: "failed", failure: { class: "policy_denial", message: "the comment being answered is the Page's own" } };
      // unconfirmed: LinkedIn nests comments one level deep, so an answer to a nested reply goes under its top-level comment.
      const under = top ?? parentUrn;
      const r = await request(ctx, { hostKey: HOST, path: `/rest/socialActions/${encodeUrn(under)}/comments`, method: "POST", token, headers: HEADERS, json: { actor: org, object, message: { text }, parentComment: under } });
      return outcome(ctx, r, (b, h) => {
        const urn = typeof b?.commentUrn === "string" ? b.commentUrn : h.get("x-restli-id") ? `urn:li:comment:(${parsed.parent},${h.get("x-restli-id")})` : null;
        return { externalId: urn, publicUrl: permalink(object) };
      });
    }
    return { outcome: "failed", failure: { class: "policy_denial", message: `unknown write operation ${input.operation}` } };
  },

  async reconcile(ctx, input): Promise<ReconcileResult> {
    const token = await ctx.credential(input.accountId);
    if (!token) return { state: "unknown", evidence: { reason: "no credential to reconcile with" } };
    const org = orgUrn(input.externalAccountId);
    const text = String(input.payload.text ?? "").trim();

    if (input.operation === "linkedin.org.posts.create") {
      let urn = input.externalId;
      if (!urn) {
        // No idempotency key is documented: look for the exact commentary among the Page's newest posts.
        const r = await findPosts(ctx, token, org, 20, "CREATED");
        const ok = okResponse(r);
        if (!ok) return { state: "unknown", evidence: { reason: "post finder failed", status: statusOf(r) } };
        const hit = ((ok.body?.elements ?? []) as Post[]).find((p) => littleToPlain(p.commentary ?? "").trim() === text);
        if (!hit?.id) return { state: "not_found", evidence: { searched: "the Page's 20 newest posts (AUTHOR view)", matchedOn: "exact commentary" } };
        urn = hit.id;
      }
      return postState(ctx, token, urn);
    }

    if (input.operation === "linkedin.org.comments.reply") {
      const parentUrn = String(input.payload.inReplyTo ?? "");
      const parsed = parseCommentUrn(parentUrn);
      const object = String(input.payload.object ?? (parsed && POST_URN.test(parsed.parent) ? parsed.parent : ""));
      if (!parsed || !POST_URN.test(object)) return { state: "unknown", evidence: { reason: "reply target is not a comment URN on a post" } };
      // Replies to a comment are listed under that comment.
      let found: Comment | null = null;
      for (let start = 0; start < 1_000 && !found; start += 100) {
        const r = await listComments(ctx, token, input.payload.parentComment ? String(input.payload.parentComment) : parentUrn, start, 100);
        const ok = okResponse(r);
        if (!ok) return { state: "unknown", evidence: { reason: "comment list failed", status: statusOf(r) } };
        const els = (ok.body?.elements ?? []) as Comment[];
        found = els.find((c) => (input.externalId ? c.commentUrn === input.externalId : c.actor === org && String(c.message?.text ?? "").trim() === text)) ?? null;
        if (els.length < 100) break;
      }
      if (!found) return { state: "not_found", evidence: { searched: `replies under ${parentUrn}`, matchedOn: input.externalId ? "comment URN" : "actor and exact text" } };
      const post = await postState(ctx, token, object);
      const evidence = { externalId: found.commentUrn ?? input.externalId, object, postState: post.state };
      if (post.state === "verified") return { state: "verified", externalId: found.commentUrn ?? input.externalId ?? undefined, publicUrl: permalink(object), evidence };
      if (post.state === "delivered_not_public") return { state: "delivered_not_public", evidence };
      return { state: "submitted", evidence };
    }
    return { state: "unknown", evidence: { reason: `unknown operation ${input.operation}` } };
  },

  async read(ctx, input): Promise<ReadResult> {
    if (input.operation !== "linkedin.org.comments.read") throw new Error(`linkedin: unknown read operation ${input.operation}`);
    if (!input.accountId || !input.externalAccountId) throw Object.assign(new Error("linkedin read needs the Page account"), { failure: missingCredential(input.accountId) });
    const token = await ctx.credential(input.accountId);
    if (!token) throw Object.assign(new Error("linkedin read: no credential"), { failure: missingCredential(input.accountId) });
    const org = orgUrn(input.externalAccountId);
    const since = Number((input.cursor as { since?: number }).since ?? 0);
    const postsToScan = Math.max(1, Math.min(100, Math.floor(Number(input.params.postsToScan ?? 10)) || 10));
    let reads = 0;

    const posts = await findPosts(ctx, token, org, postsToScan, "LAST_MODIFIED");
    const pOk = okResponse(posts);
    if (!pOk) throw readFailure(ctx, posts);
    const postList = ((pOk.body?.elements ?? []) as Post[]).filter((p) => p.id);
    reads += postList.length;

    const items: DiscoveryItem[] = [];
    let newest = since;
    const collect = async (target: string, object: string, depth: number): Promise<void> => {
      for (let start = 0; start < 1_000; start += 100) {
        const r = await listComments(ctx, token, target, start, 100);
        const ok = okResponse(r);
        if (!ok) throw readFailure(ctx, r);
        const els = (ok.body?.elements ?? []) as Comment[];
        reads += els.length;
        for (const c of els) {
          const t = Number(c.created?.time ?? 0);
          if (c.actor !== org && t > since && c.commentUrn) {
            newest = Math.max(newest, t);
            items.push({
              externalId: c.commentUrn, observedAt: new Date(t).toISOString(), url: permalink(object), text: String(c.message?.text ?? ""), kind: depth === 0 ? "comment" : "reply", author: c.actor,
              meta: { object, parentComment: depth === 0 ? null : target, threadId: object, retention: "member social activity: keep at most 48 hours" },
            });
          }
          if (depth === 0 && c.commentUrn && (c.commentsSummary?.aggregatedTotalComments ?? 0) > 0) await collect(c.commentUrn, object, 1);
        }
        const total = Number(ok.body?.paging?.total ?? NaN);
        if (els.length < 100 || (Number.isFinite(total) && start + 100 >= total)) break;
      }
    };
    for (const p of postList) await collect(p.id!, p.id!, 0);
    items.sort((a, b) => (a.observedAt < b.observedAt ? 1 : -1));
    return { items, cursor: { since: newest }, usage: { reads } };
  },

  async metrics(ctx, input): Promise<{ items: MetricItem[] }> {
    const observedAt = ctx.now().toISOString();
    const names = ["impressions", "clicks", "likes", "comments", "shares", "engagements"] as const;
    const nulls = (id: string): MetricItem[] => names.map((metric) => ({ externalId: id, metric, value: null, observedAt }));
    const posts = input.externalIds.filter((id) => POST_URN.test(id));
    const items: MetricItem[] = input.externalIds.filter((id) => !POST_URN.test(id)).flatMap(nulls);
    const token = posts.length ? await ctx.credential(input.accountId) : null;
    if (!token) return { items: [...items, ...posts.flatMap(nulls)] };
    const org = orgUrn(input.externalAccountId);
    for (let i = 0; i < posts.length; i += 20) {
      const chunk = posts.slice(i, i + 20);
      const shares = chunk.filter((u) => u.startsWith("urn:li:share:"));
      const ugc = chunk.filter((u) => u.startsWith("urn:li:ugcPost:"));
      const list = (xs: string[]) => `List(${xs.map(encodeUrn).join(",")})`;
      const q = `?q=organizationalEntity&organizationalEntity=${encodeUrn(org)}${shares.length ? `&shares=${list(shares)}` : ""}${ugc.length ? `&ugcPosts=${list(ugc)}` : ""}`;
      const r = await request(ctx, { hostKey: HOST, path: `/rest/organizationalEntityShareStatistics${q}`, token, headers: HEADERS });
      const ok = okResponse(r);
      if (!ok) {
        items.push(...chunk.flatMap(nulls));
        continue;
      }
      const byId = new Map<string, Record<string, number>>();
      for (const e of (ok.body?.elements ?? []) as Array<{ share?: string; ugcPost?: string; totalShareStatistics?: Record<string, number> }>) {
        const id = e.share ?? e.ugcPost;
        if (id) byId.set(id, e.totalShareStatistics ?? {});
      }
      for (const id of chunk) {
        // "Shares ... not returned in the list of elements can be assumed to have counts of 0" (Share Statistics docs).
        const s = byId.get(id) ?? { impressionCount: 0, clickCount: 0, likeCount: 0, commentCount: 0, shareCount: 0 };
        const n = (x: unknown) => (typeof x === "number" ? x : null);
        const parts = [s.clickCount, s.likeCount, s.commentCount, s.shareCount].map(n);
        items.push(
          { externalId: id, metric: "impressions", value: n(s.impressionCount), observedAt },
          { externalId: id, metric: "clicks", value: n(s.clickCount), observedAt },
          { externalId: id, metric: "likes", value: n(s.likeCount), observedAt },
          { externalId: id, metric: "comments", value: n(s.commentCount), observedAt },
          { externalId: id, metric: "shares", value: n(s.shareCount), observedAt },
          // engagements = clicks + likes + comments + shares (LinkedIn's own `engagement` is a rate over impressions).
          { externalId: id, metric: "engagements", value: parts.every((x) => x !== null) ? (parts as number[]).reduce((a, x) => a + x, 0) : null, observedAt },
        );
      }
    }
    return { items };
  },

  async probe(ctx, input) {
    // Read-only: one finder call (or a lifetime statistics read for the metrics operation).
    const token = await ctx.credential(input.accountId);
    if (!token) return { ok: false, detail: "missing_credential" };
    const org = orgUrn(input.externalAccountId);
    const r =
      input.operation === "linkedin.org.shares.statistics"
        ? await request(ctx, { hostKey: HOST, path: `/rest/organizationalEntityShareStatistics?q=organizationalEntity&organizationalEntity=${encodeUrn(org)}`, token, headers: HEADERS })
        : await findPosts(ctx, token, org, 1, "LAST_MODIFIED");
    if (okResponse(r)) return { ok: true, detail: `LinkedIn-Version ${LINKEDIN_VERSION} accepted; the Page is readable with this token` };
    const f = fail(ctx, r);
    return { ok: false, detail: `${f.class}: ${f.message}` };
  },
};
