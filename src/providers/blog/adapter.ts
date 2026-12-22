/**
 * Legiit blog connector.
 *
 * Writes (blog.posts.create, blog.posts.update) use the REST contract Overvoid defines for Legiit's developers in
 * docs/contracts/blog-api.md: **contract defined by Overvoid, awaiting Legiit implementation**. Legiit has no blog
 * API today, so both operations are declared `automated: "unverified"` with the alternative "CMS-ready export,
 * recorded as assisted" until Legiit ships the contract and a probe succeeds against it.
 *
 * - create: a draft with Overvoid's externalRef, then publish at the revision the create returned. Both calls carry
 *   idempotency keys derived from the action key, so a retry never makes a second post.
 * - update (modify_published, only after review B): the approved revision travels in liveTarget.stateHash. The live
 *   post is read first; if its revision is not the approved one, nothing is written (policy_denial). The PUT carries
 *   the same revision in If-Match, so a change that lands between the read and the write is refused by the server.
 * - Verification is a signed-out fetch of the public post URL: it must not end on the not-found page, must declare
 *   the post's canonical URL and must show the body.
 *
 * Read (blog.posts.read) asks the same contract for the current revision, title and body of given published posts
 * (GET /posts?url=). A change to a published post is prepared only against such a read.
 *
 * Read (blog.feed.read) uses the blog feed legiit.com publishes today: https://legiit.com/blogs.xml, listed in the
 * sitemap index, in an RSS-like shape (root <posts><rss><channel>, full HTML body in <description>, zone-less
 * pubDate). It needs no account. With an account whose token reaches the blog API, each reported post also carries
 * its API id and revision (meta.postId, meta.stateHash), which a later update needs.
 */
import { createHash } from "node:crypto";
import type { FailureInfo } from "../../core/recovery";
import { executeOutcome, failureOf, missingCredential, okResponse, request, sha256Hex, type HttpResult } from "../http";
import type { DiscoveryItem, ExecuteResult, OperationSpec, ProviderAdapter, ProviderContext, ReadResult, ReconcileResult, Restriction } from "../types";
import { Crawler, crawlerUserAgent, crawlFailure, isLegiitUrl, LEGIIT_HOST_MAPS, LIMITS } from "../../legiit/crawl";
import { parseFeed } from "../../legiit/feed";
import { countLinksTo, extractPage, parseHtml, plainText } from "../../legiit/html";
import { FingerprintSet, fingerprint } from "../../legiit/sitemap";

const READ_AT = "2026-12-19";
export const SOURCES = {
  contract: "docs/contracts/blog-api.md",
  legiitFeed: "https://legiit.com/blogs.xml",
  legiitSitemap: "https://legiit.com/sitemap.xml",
  legiitRobots: "https://legiit.com/robots.txt",
  rss: "https://www.rssboard.org/rss-specification",
  sitemapsProtocol: "https://www.sitemaps.org/protocol.html",
} as const;
const src = (url: string) => ({ url, readAt: READ_AT });

export const CONTRACT_STATUS = "contract defined by Overvoid, awaiting Legiit implementation";
const API = "blog";

const R_CONTRACT: Restriction = {
  summary: `Legiit has no blog API today; this connector implements the contract in docs/contracts/blog-api.md (${CONTRACT_STATUS}). Automated publishing stays unverified until Legiit implements it and a probe succeeds.`,
  automated: "unverified",
  conditions: [
    "Only against Legiit's own implementation of the contract, with a token scoped to the blog collection.",
    "Changes to published posts only after review B; the approved revision is sent as If-Match and nothing is written if the live post changed.",
  ],
  sources: [src(SOURCES.contract)],
  alternative: "CMS-ready export, recorded as assisted",
};
const R_FEED: Restriction = {
  summary: "Signed-out read of the blog feed Legiit publishes on its own site (listed in its sitemap index). robots.txt (\"User-agent: * / Disallow:\") allows it and is honoured on every call.",
  automated: "allowed_with_conditions",
  conditions: ["robots.txt honoured (RFC 9309).", "One request per call; conditional GET when the site sends ETag or Last-Modified.", "Generic crawler User-Agent."],
  sources: [src(SOURCES.legiitRobots), src(SOURCES.legiitSitemap), src(SOURCES.legiitFeed)],
};

export const BLOG_OPERATIONS: OperationSpec[] = [
  {
    id: "blog.posts.create", provider: "blog", channel: "legiit_blog", title: "Publish an original blog post", spendEffect: "none", actionKinds: ["original"], verification: "public_fetch", isRead: false,
    restriction: R_CONTRACT,
    endpoint: { method: "POST", url: "https://legiit.com/api/overvoid/blog/v1/posts", docs: SOURCES.contract },
  },
  {
    id: "blog.posts.update", provider: "blog", channel: "legiit_blog", title: "Change a published blog post (review B)", spendEffect: "none", actionKinds: ["modify_published"], verification: "public_fetch", isRead: false,
    restriction: R_CONTRACT,
    endpoint: { method: "PUT", url: "https://legiit.com/api/overvoid/blog/v1/posts/{id}", docs: SOURCES.contract },
  },
  {
    id: "blog.posts.read", provider: "blog", channel: "legiit_blog", title: "Read published posts with their current revision", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "discovery",
    restriction: {
      summary: `Reads the current revision, title and body of Legiit's own published posts through the contract in docs/contracts/blog-api.md (${CONTRACT_STATUS}).`,
      automated: "allowed_with_conditions",
      conditions: ["Only against Legiit's own implementation of the contract, with a token scoped to the blog collection (blog.posts:read is enough)."],
      sources: [src(SOURCES.contract)],
    },
    endpoint: { method: "GET", url: "https://legiit.com/api/overvoid/blog/v1/posts", docs: SOURCES.contract },
  },
  {
    id: "blog.feed.read", provider: "blog", channel: "legiit_blog", title: "Read the published blog (inventory)", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "discovery",
    restriction: R_FEED,
    endpoint: { method: "GET", url: SOURCES.legiitFeed, docs: SOURCES.rss },
    limits: { note: "blogs.xml is listed as a sitemap, so the sitemap size bound (50MB uncompressed) is used as the read limit; it was 29MB on 2026-12-19.", source: src(SOURCES.sitemapsProtocol) },
  },
];

// ------------------------------------------------------------------------------------------------
// Helpers

interface ApiPost {
  id: string;
  status: "draft" | "published";
  slug: string;
  url: string | null;
  canonicalUrl?: string | null;
  title: string;
  body: string;
  format: "html" | "markdown";
  revision: string;
  externalRef?: string | null;
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);
const enc = encodeURIComponent;
const failed = (cls: FailureInfo["class"], message: string): ExecuteResult => ({ outcome: "failed", failure: { class: cls, message } });

/** Error codes of the contract that need a class other than the HTTP default. */
function refine(status: number, body: any): Partial<FailureInfo> | null {
  const code = body?.error?.code;
  if (status === 403 && code === "insufficient_scope") return { class: "setup_required", message: "the blog token lacks the scope for this call" };
  if (status === 409 && code === "slug_taken") return { class: "content_defect", message: "the slug is used by another post" };
  if (status === 412) return { class: "policy_denial", message: `the post changed since the approved revision (now ${body?.error?.currentRevision ?? "unknown"}); nothing was written`, ...(body?.error?.currentRevision ? { liveStateHash: String(body.error.currentRevision) } : {}) };
  if (status === 422 && code === "idempotency_key_reused") return { class: "hard_refusal", message: "idempotency key reused with a different request" };
  if (status === 428) return { class: "hard_refusal", message: "the server requires If-Match" };
  return null;
}

/** Overvoid's reference for a post, derived from the action key: "ov-" + 40 hex characters. */
export async function externalRefFor(actionKey: string): Promise<string> {
  return `ov-${(await sha256Hex(`blog:${actionKey}`)).slice(0, 40)}`;
}

const looksLikeHtml = (s: string) => /<\/?(?:p|h[1-6]|a|ul|ol|li|div|br|strong|em|img|blockquote|table)\b[^>]*>/i.test(s);
const formatOf = (p: Record<string, any>, body: string): "html" | "markdown" => (p.format === "html" || p.format === "markdown" ? p.format : looksLikeHtml(body) ? "html" : "markdown");

/** Plain words of a body in either format, for matching against the public page. */
export function bodyWords(body: string, format: "html" | "markdown"): string[] {
  const text =
    format === "html"
      ? plainText(parseHtml(body))
      : body
          .replace(/```[\s\S]*?```/g, " ")
          .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
          .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
          .replace(/^\s{0,3}(?:#{1,6}|[-*+]|\d+\.|>)\s+/gm, "")
          .replace(/[*_`~]/g, "");
  return norm(text).split(" ").filter(Boolean);
}
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

async function token(ctx: ProviderContext, accountId: string | null): Promise<string | null> {
  return accountId ? ctx.credential(accountId) : null;
}

async function getPost(ctx: ProviderContext, tok: string, id: string): Promise<HttpResult> {
  return request(ctx, { hostKey: API, path: `/posts/${enc(id)}`, token: tok });
}

async function findPost(ctx: ProviderContext, tok: string, by: { externalRef?: string; url?: string }): Promise<{ post: ApiPost | null; r: HttpResult }> {
  const r = await request(ctx, { hostKey: API, path: "/posts", token: tok, query: by.externalRef ? { externalRef: by.externalRef } : { url: by.url } });
  const posts = okResponse(r)?.body?.posts;
  return { post: Array.isArray(posts) && posts.length ? (posts[0] as ApiPost) : null, r };
}

/**
 * Signed-out check of the public page. Verified only when the page is reachable at the post's URL (not redirected
 * to the not-found page), declares the canonical URL and shows the expected body.
 */
async function publicCheck(ctx: ProviderContext, post: ApiPost, expected: { body: string; format: "html" | "markdown" }): Promise<ReconcileResult> {
  const url = post.url;
  if (!url) return { state: "delivered_not_public", evidence: { postId: post.id, status: post.status, reason: "the post has no public URL" } };
  const crawler = new Crawler(ctx, { userAgent: crawlerUserAgent(), maps: LEGIIT_HOST_MAPS });
  const r = await crawler.get(url, { maxBytes: LIMITS.htmlBytes.value });
  const base = { postId: post.id, revision: post.revision, publicUrl: url };
  if (r.kind === "transport") return { state: "submitted", evidence: { ...base, publicCheck: `unreachable (${r.error})` } };
  if (r.kind === "skipped") return { state: "submitted", evidence: { ...base, publicCheck: `not fetched: ${r.reason}` } };
  if (r.status !== 200 || r.finalUrl !== url) return { state: "delivered_not_public", evidence: { ...base, httpStatus: r.status, finalUrl: r.finalUrl, redirectChain: r.redirectChain, reason: "the public URL does not serve the post" } };
  const page = extractPage(r.text, r.finalUrl);
  const expectedCanonical = post.canonicalUrl ?? url;
  const canonicalOk = page.canonical === expectedCanonical;
  const want = bodyWords(expected.body, expected.format).slice(0, 12).join(" ");
  const bodyOk = !!want && ` ${norm(page.text)} `.includes(` ${want} `);
  const evidence = { ...base, httpStatus: r.status, finalUrl: r.finalUrl, canonical: page.canonical, expectedCanonical, canonicalOk, bodyMatched: bodyOk, bodySample: want, title: page.title, checkedAt: ctx.now().toISOString() };
  if (canonicalOk && bodyOk) return { state: "verified", evidence, publicUrl: url, externalId: post.id };
  return { state: "delivered_not_public", evidence: { ...evidence, reason: !bodyOk ? "the public page does not show the expected body" : "the public page does not declare the post's canonical URL" } };
}

// ------------------------------------------------------------------------------------------------
// Writes

async function createPost(ctx: ProviderContext, input: { accountId: string; actionKey: string; payload: Record<string, any> }): Promise<ExecuteResult> {
  const p = input.payload;
  const title = str(p.title);
  const body = str(p.text) ?? str(p.body);
  if (!title || !body) return failed("content_defect", "a blog post needs a title and a body");
  const tok = await token(ctx, input.accountId);
  if (!tok) return { outcome: "failed", failure: missingCredential(input.accountId) };
  const ref = await externalRefFor(input.actionKey);
  const draft: Record<string, unknown> = { status: "draft", title, body, format: formatOf(p, body), externalRef: ref };
  if (str(p.slug)) draft.slug = p.slug;
  if (str(p.excerpt)) draft.excerpt = p.excerpt;
  if (Array.isArray(p.categories)) draft.categories = p.categories.map(String);
  const c = await request(ctx, { hostKey: API, path: "/posts", method: "POST", token: tok, headers: { "idempotency-key": `${ref}:create` }, json: draft });
  const created = executeOutcome(ctx, c, (b) => ({ externalId: b?.post?.id ? String(b.post.id) : null }), { refine });
  if (created.outcome !== "submitted") return created;
  const post = (c as Extract<HttpResult, { kind: "response" }>).body.post as ApiPost;
  const pub = await request(ctx, { hostKey: API, path: `/posts/${enc(post.id)}/publish`, method: "POST", token: tok, headers: { "idempotency-key": `${ref}:publish` }, json: { expectedRevision: post.revision } });
  const out = executeOutcome(ctx, pub, (b) => (b?.post?.status === "published" ? { externalId: String(b.post.id), publicUrl: b.post.url ?? null } : null), { refine });
  if (out.outcome === "failed") return { outcome: "failed", failure: { ...out.failure, message: `${out.failure.message}; draft ${post.id} exists and is not public` } };
  return out;
}

interface Change {
  title?: string;
  body?: string;
  format?: "html" | "markdown";
  excerpt?: string;
  categories?: string[];
}
function changeOf(p: Record<string, any>): Change {
  const c: Change = {};
  if (str(p.title)) c.title = p.title;
  const body = str(p.text) ?? str(p.body);
  if (body) {
    c.body = body;
    c.format = formatOf(p, body);
  }
  if (typeof p.excerpt === "string") c.excerpt = p.excerpt;
  if (Array.isArray(p.categories)) c.categories = p.categories.map(String);
  return c;
}

async function resolvePostId(ctx: ProviderContext, tok: string, p: Record<string, any>): Promise<{ id: string | null; r: HttpResult | null }> {
  if (str(p.postId)) return { id: String(p.postId), r: null };
  const url = str(p.liveTarget?.url);
  if (!url) return { id: null, r: null };
  const { post, r } = await findPost(ctx, tok, { url });
  return { id: post?.id ?? null, r };
}

async function updatePost(ctx: ProviderContext, input: { accountId: string; actionKey: string; payload: Record<string, any> }): Promise<ExecuteResult> {
  const p = input.payload;
  const expected = str(p.liveTarget?.stateHash);
  if (!expected) return failed("policy_denial", "a change to a published post needs the approved revision (liveTarget.stateHash); nothing was written");
  const change = changeOf(p);
  if (!Object.keys(change).length) return failed("content_defect", "the change names no field to update");
  const tok = await token(ctx, input.accountId);
  if (!tok) return { outcome: "failed", failure: missingCredential(input.accountId) };
  const { id, r: lookup } = await resolvePostId(ctx, tok, p);
  if (!id) {
    if (lookup && !okResponse(lookup)) return { outcome: "failed", failure: failureOf(ctx, lookup, { refine }) };
    return failed("not_found", "no blog post matches the live target");
  }
  const cur = await getPost(ctx, tok, id);
  const live = okResponse(cur)?.body?.post as ApiPost | undefined;
  if (!live) return { outcome: "failed", failure: failureOf(ctx, cur, { refine }) };
  if (live.revision !== expected) return { outcome: "failed", failure: { class: "policy_denial", message: `the live post changed since approval (approved revision ${expected}, live revision ${live.revision}); nothing was written`, liveStateHash: live.revision } };
  const ref = await externalRefFor(input.actionKey);
  const put = await request(ctx, { hostKey: API, path: `/posts/${enc(id)}`, method: "PUT", token: tok, headers: { "if-match": `"${expected}"`, "idempotency-key": `${ref}:update` }, json: change });
  return executeOutcome(ctx, put, (b) => (b?.post?.id ? { externalId: String(b.post.id), publicUrl: b.post.url ?? null } : null), { refine });
}

// ------------------------------------------------------------------------------------------------
// Reconcile (never resends)

async function reconcileCreate(ctx: ProviderContext, input: { accountId: string; actionKey: string; externalId: string | null; payload: Record<string, any> }): Promise<ReconcileResult> {
  const tok = await token(ctx, input.accountId);
  if (!tok) return { state: "unknown", evidence: { reason: "no credential to look the post up" } };
  let post: ApiPost | null;
  let r: HttpResult;
  const ref = await externalRefFor(input.actionKey);
  if (input.externalId) {
    r = await getPost(ctx, tok, input.externalId);
    post = (okResponse(r)?.body?.post as ApiPost | undefined) ?? null;
  } else {
    ({ post, r } = await findPost(ctx, tok, { externalRef: ref }));
  }
  if (!post) {
    if (r.kind === "response" && (r.status === 404 || okResponse(r))) return { state: "not_found", evidence: { externalRef: ref, externalId: input.externalId } };
    return { state: "unknown", evidence: { reason: `lookup failed: ${r.kind === "response" ? r.status : r.error}` } };
  }
  if (post.status !== "published") return { state: "delivered_not_public", evidence: { postId: post.id, status: post.status, externalRef: ref, reason: "the draft exists but was not published" } };
  const body = str(input.payload.text) ?? str(input.payload.body) ?? post.body;
  return publicCheck(ctx, post, { body, format: formatOf(input.payload, body) });
}

async function reconcileUpdate(ctx: ProviderContext, input: { accountId: string; externalId: string | null; payload: Record<string, any> }): Promise<ReconcileResult> {
  const tok = await token(ctx, input.accountId);
  if (!tok) return { state: "unknown", evidence: { reason: "no credential to look the post up" } };
  const p = input.payload;
  let id = input.externalId;
  if (!id) {
    const res = await resolvePostId(ctx, tok, p);
    if (!res.id) return res.r && !okResponse(res.r) ? { state: "unknown", evidence: { reason: "lookup failed" } } : { state: "not_found", evidence: { liveTarget: p.liveTarget ?? null } };
    id = res.id;
  }
  const r = await getPost(ctx, tok, id);
  const post = okResponse(r)?.body?.post as ApiPost | undefined;
  if (!post) return r.kind === "response" && r.status === 404 ? { state: "not_found", evidence: { postId: id } } : { state: "unknown", evidence: { reason: `read failed: ${r.kind === "response" ? r.status : r.error}` } };
  const change = changeOf(p);
  const applied = (change.title === undefined || change.title === post.title) && (change.body === undefined || change.body === post.body);
  const expected = str(p.liveTarget?.stateHash);
  if (!applied) {
    if (post.revision === expected) return { state: "not_found", evidence: { postId: id, revision: post.revision, reason: "the post is still at the approved revision; the change was not applied" } };
    return { state: "failed", evidence: { postId: id, revision: post.revision, approvedRevision: expected, reason: "the post is at another revision and does not carry the approved change" } };
  }
  return publicCheck(ctx, post, { body: change.body ?? post.body, format: change.format ?? post.format });
}

// ------------------------------------------------------------------------------------------------
// Feed read

const toError = (f: FailureInfo, operation = "blog.feed.read"): Error => Object.assign(new Error(`${operation} failed: ${f.class}: ${f.message}`), { failure: f });

/**
 * The current revision, title and body of the given posts. `cursor.checked` records when each page that taught nothing
 * new was asked for (the API knows no published post there, or it is at the revision already stored), so a run does not
 * ask for it again at once. A refused token or a limit ends the read with what it has, or fails it when it has nothing.
 */
async function readPosts(ctx: ProviderContext, input: { accountId: string | null; cursor: Record<string, unknown>; params: Record<string, unknown> }): Promise<ReadResult<DiscoveryItem>> {
  const op = "blog.posts.read";
  const tok = await token(ctx, input.accountId);
  if (!tok) throw toError(missingCredential(input.accountId ?? "blog"), op);
  const max = typeof input.params.maxItems === "number" && input.params.maxItems >= 1 ? Math.floor(input.params.maxItems) : Number.POSITIVE_INFINITY;
  const urls = (Array.isArray(input.params.urls) ? input.params.urls : []).filter((u): u is string => typeof u === "string" && isLegiitUrl(u)).slice(0, max);
  const observedAt = ctx.now().toISOString();
  const checked: Record<string, string> = { ...(input.cursor.checked as Record<string, string> | undefined) };
  const revisions: Record<string, string> = { ...(input.cursor.revisions as Record<string, string> | undefined) };
  const items: DiscoveryItem[] = [];
  let reads = 0;
  let missing = 0;
  for (const url of urls) {
    reads++;
    const { post, r } = await findPost(ctx, tok, { url });
    if (!okResponse(r)) {
      const failure = failureOf(ctx, r, { refine });
      if (!items.length && !missing) throw toError(failure, op);
      break;
    }
    if (!post || post.status !== "published") {
      checked[url] = observedAt;
      missing++;
      continue;
    }
    if (revisions[url] === post.revision) checked[url] = observedAt;
    else delete checked[url];
    revisions[url] = post.revision;
    items.push({
      externalId: `${url}#${post.revision}`,
      observedAt,
      url,
      text: post.title,
      kind: "post",
      author: null,
      meta: { title: post.title, body: post.body, format: post.format, postId: post.id, stateHash: post.revision, internalLinks: post.format === "html" ? countLinksTo(post.body, url) : null },
    });
  }
  return { items, cursor: { checked, revisions, readAt: observedAt }, usage: { reads } };
}

async function readFeed(ctx: ProviderContext, input: { accountId: string | null; cursor: Record<string, unknown>; params: Record<string, unknown> }): Promise<ReadResult<DiscoveryItem>> {
  const p = input.params;
  const feedUrl = typeof p.feedUrl === "string" && isLegiitUrl(p.feedUrl) ? p.feedUrl : SOURCES.legiitFeed;
  const max = typeof p.maxItems === "number" && p.maxItems >= 1 ? Math.floor(p.maxItems) : Number.POSITIVE_INFINITY;
  const crawler = new Crawler(ctx, { userAgent: crawlerUserAgent(p.contactUrl), maps: LEGIIT_HOST_MAPS });
  const prevCursor = input.cursor;
  const conditional: Record<string, string> = {};
  if (typeof prevCursor.etag === "string") conditional["if-none-match"] = prevCursor.etag;
  if (typeof prevCursor.lastModified === "string") conditional["if-modified-since"] = prevCursor.lastModified;
  const observedAt = ctx.now().toISOString();
  const r = await crawler.get(feedUrl, { maxBytes: LIMITS.sitemapBytes.value, accept: "application/rss+xml,application/xml,text/xml;q=0.9,*/*;q=0.5", headers: conditional });
  if (r.kind === "ok" && r.status === 304 && prevCursor.seen) return { items: [], cursor: { ...prevCursor, readAt: observedAt }, usage: { reads: crawler.requests } };
  if (r.kind !== "ok" || r.status < 200 || r.status >= 300) throw toError(crawlFailure(ctx, r));
  const feed = parseFeed(r.text);
  if (feed.format === "unknown") throw toError({ class: "content_defect", message: `${feedUrl} is not a feed: ${feed.issues.join("; ").slice(0, 200)}` });
  const issues = [...feed.issues];
  if (r.truncated) issues.push(`cut at ${LIMITS.sitemapBytes.value} bytes; posts after the cut are not seen`);
  const old = new FingerprintSet(prevCursor.seen);
  const seen = new FingerprintSet();
  const fresh: DiscoveryItem[] = [];
  let pending = 0;
  const ordered = [...feed.items].sort((a, b) => (b.published ?? "").localeCompare(a.published ?? ""));
  for (const it of ordered) {
    if (!it.link) continue;
    const body = it.contentHtml ?? (it.description || null);
    const contentHash = createHash("sha256").update(`${it.title}\n${body ?? ""}`).digest("hex").slice(0, 32);
    const fp = fingerprint(`${it.link} ${contentHash}`);
    if (old.has(fp)) {
      seen.add(fp);
      continue;
    }
    if (fresh.length >= max) {
      pending++;
      continue;
    }
    seen.add(fp);
    fresh.push({
      externalId: `${it.link}#${contentHash.slice(0, 12)}`,
      observedAt,
      url: it.link,
      text: it.title,
      kind: "post",
      author: it.author,
      meta: {
        feedUrl,
        body,
        internalLinks: body === null ? null : countLinksTo(body, it.link),
        contentHash,
        categories: it.categories,
        published: it.published,
        publishedZoneStated: it.publishedZoneStated,
        change: prevCursor.seen ? "new_or_changed" : "inventory",
        postId: null,
        stateHash: null,
      },
    });
  }
  // With a blog API token, each reported post also carries its API id and revision (needed by a later update).
  const lookupErrors: string[] = [];
  let apiReads = 0;
  const tok = await token(ctx, input.accountId);
  if (tok) {
    for (const item of fresh) {
      apiReads++;
      const { post, r: lr } = await findPost(ctx, tok, { url: item.url });
      if (post) Object.assign(item.meta!, { postId: post.id, stateHash: post.revision });
      else if (!okResponse(lr)) {
        lookupErrors.push(`${item.url}: ${failureOf(ctx, lr, { refine }).class}`);
        if (lr.kind === "response" && (lr.status === 401 || lr.status === 403 || lr.status === 429)) break;
      }
    }
  }
  // Defects in the feed itself (RSS 2.0 shape, dates, nesting) are reported once per change as a feed_issue item,
  // which family 04 tickets for Legiit's developers. Our own size cut is not a feed defect.
  const feedDefects = feed.issues.slice(0, 20);
  const prevDefects = Array.isArray(prevCursor.feedDefects) ? (prevCursor.feedDefects as string[]) : null;
  const defectItems: DiscoveryItem[] =
    feedDefects.length && JSON.stringify(feedDefects) !== JSON.stringify(prevDefects)
      ? [{ externalId: `${feedUrl}#defects#${createHash("sha256").update(feedDefects.join("\n")).digest("hex").slice(0, 12)}`, observedAt, url: feedUrl, text: `Feed defects in ${feedUrl}`, kind: "feed_issue", meta: { feedUrl, issues: feedDefects } }]
      : [];
  return {
    items: [...fresh, ...defectItems],
    cursor: { seen: seen.encode(), readAt: observedAt, pending, issues: issues.slice(0, 20), feedDefects, lookupErrors: lookupErrors.slice(0, 20), etag: r.headers.get("etag"), lastModified: r.headers.get("last-modified"), feedTitle: feed.title },
    usage: { reads: crawler.requests + apiReads },
  };
}

// ------------------------------------------------------------------------------------------------

export const blogAdapter: ProviderAdapter = {
  id: "blog",
  hostKeys: [API, "legiit"],
  operations: BLOG_OPERATIONS,

  async execute(ctx, input) {
    if (input.operation === "blog.posts.create") return createPost(ctx, input);
    if (input.operation === "blog.posts.update") return updatePost(ctx, input);
    return failed("hard_refusal", `unknown operation ${input.operation}`);
  },

  async reconcile(ctx, input) {
    if (input.operation === "blog.posts.create") return reconcileCreate(ctx, input);
    if (input.operation === "blog.posts.update") return reconcileUpdate(ctx, input);
    return { state: "failed", evidence: { reason: `unknown operation ${input.operation}` } };
  },

  async read(ctx, input) {
    if (input.operation === "blog.feed.read") return readFeed(ctx, input);
    if (input.operation === "blog.posts.read") return readPosts(ctx, input);
    throw toError({ class: "hard_refusal", message: `unknown operation ${input.operation}` });
  },

  async probe(ctx, input) {
    if (input.operation === "blog.feed.read") {
      const crawler = new Crawler(ctx, { userAgent: crawlerUserAgent(), maps: LEGIIT_HOST_MAPS });
      const r = await crawler.get(SOURCES.legiitFeed, { maxBytes: 64 * 1024, accept: "application/rss+xml,application/xml,text/xml;q=0.9,*/*;q=0.5" });
      if (r.kind === "ok" && r.status === 200 && /^\s*(?:<\?xml|<posts|<rss|<feed)/i.test(r.text)) return { ok: true, detail: "blog feed reachable" };
      const f = r.kind === "ok" && r.status === 200 ? { class: "content_defect", message: "the feed URL did not return XML" } : crawlFailure(ctx, r);
      return { ok: false, detail: `${f.class}: ${f.message}` };
    }
    // Read-only: a lookup that matches nothing proves the endpoint exists and the token can read. The write scope
    // is shown only by the token's grant (the contract offers no scope introspection).
    const tok = await token(ctx, input.accountId);
    if (!tok) return { ok: false, detail: "no credential for the blog API" };
    const { r } = await findPost(ctx, tok, { externalRef: "ov-probe-0000000000000000000000000000000000000000" });
    if (okResponse(r)) return { ok: true, detail: `blog API reachable and readable (${CONTRACT_STATUS}; write scope not checkable read-only)` };
    const f = failureOf(ctx, r, { refine });
    return { ok: false, detail: `${f.class}: ${f.message}` };
  },
};
