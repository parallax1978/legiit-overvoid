/**
 * Bluesky / AT Protocol adapter. Written against first-party documentation read 2026-12-19: the Bluesky protocol
 * docs (docs.bsky.app now redirects to bsky.network/docs), the Bluesky HTTP API reference (endpoints.bsky.app, its
 * OpenAPI document openapi.bluesky-app.json), the canonical app.bsky.feed.post Lexicon in the bluesky-social/bsky
 * repository, and the AT Protocol specs on atproto.com. Every fact used is cited in SOURCES.
 *
 * Hosts: writes and authenticated reads go to the account's PDS (the Entryway https://bsky.social forwards to the
 * account's PDS, and "most application requests can be sent to either the Entryway or the PDS"). Public reads go to
 * the public AppView https://public.api.bsky.app, which needs no token; a post that the public AppView returns is
 * publicly visible, which is how a post is verified (no scraping of bsky.app).
 *
 * Authentication: an app password from the vault (ctx.credential(accountId)) is exchanged for a short-lived access
 * JWT with com.atproto.server.createSession at the start of each adapter call. The JWT lives only in a local
 * variable for that call and is never stored, logged or returned. The docs allow app passwords for single-purpose
 * applications such as bots ("Applications with their own end-user login flow should implement OAuth. Single-purpose
 * applications such as bots or command-line tools may use app password authentication instead.").
 *
 * Record keys: app.bsky.feed.post uses record key type "tid". The TID spec says TID generators should take the
 * timestamp from a local clock and keep the stream increasing; a hash-derived (deterministic) TID would break that
 * guidance, so the adapter lets the PDS assign the rkey and reconciles a lost response by listing the account's own
 * post records (com.atproto.repo.listRecords on the PDS, which needs no AppView indexing) and matching exact text.
 */
import type { FailureInfo } from "../../core/recovery";
import { executeOutcome, failureOf, missingCredential, okResponse, request, statusOf, type HttpResult } from "../http";
import type { DiscoveryItem, ExecuteResult, MetricItem, OperationSpec, ProviderAdapter, ProviderContext, ReadResult, ReconcileResult, Restriction } from "../types";

const READ_AT = "2026-12-19";
export const SOURCES = {
  posts: "https://bsky.network/docs/about-bluesky-content/posts",
  creatingPost: "https://bsky.network/docs/bluesky-api/creating-a-post",
  richText: "https://bsky.network/docs/about-bluesky-content/post-richtext",
  postLexicon: "https://raw.githubusercontent.com/bluesky-social/bsky/HEAD/lexicons/app/bsky/feed/post.json",
  httpReference: "https://endpoints.bsky.app/openapi.bluesky-app.json",
  rateLimits: "https://bsky.network/docs/rate-limits",
  guidelines: "https://bsky.network/docs/developer-guidelines",
  visibility: "https://bsky.network/docs/about-bluesky-content/visibility-preferences",
  hostsAndAuth: "https://bsky.network/docs/api-directory",
  entryway: "https://bsky.network/docs/entryway",
  oauth: "https://bsky.network/docs/oauth-client",
  xrpc: "https://atproto.com/specs/xrpc",
  recordKey: "https://atproto.com/specs/record-key",
  tid: "https://atproto.com/specs/tid",
} as const;
const src = (url: string) => ({ url, readAt: READ_AT });

const PDS = "bsky_pds";
const APPVIEW = "bsky_appview";
const POST_COLLECTION = "app.bsky.feed.post";
/** The account-level label Bluesky publishes when the author hides posts from logged-out users. */
const NO_UNAUTHENTICATED = "!no-unauthenticated";
/** app.bsky.feed.post text: maxGraphemes 300, maxLength 3000 (UTF-8 bytes), both apply. */
const MAX_GRAPHEMES = 300;
const MAX_BYTES = 3_000;

const R_POST: Restriction = {
  summary: "Original posts through the PDS repository API are allowed. All atproto data is public; an author can ask apps to hide their posts from logged-out users, which Bluesky publishes as the !no-unauthenticated account label.",
  automated: "allowed_with_conditions",
  conditions: [
    "Follow the Bluesky Developer Guidelines: no spam, no automated or bulk interactions that notify users (messages, follows, likes, replies).",
    "Stay within the per-account content write limits (5,000 points per hour, 35,000 per day; a create costs 3 points).",
    "createSession is limited to 30 per 5 minutes and 300 per day per account; the adapter opens one session per call.",
    "Posts carry no mention facets (mentions notify users); links are annotated with link facets.",
  ],
  sources: [src(SOURCES.guidelines), src(SOURCES.rateLimits), src(SOURCES.posts), src(SOURCES.oauth)],
};
const R_REPLY: Restriction = {
  summary: "Bluesky's Developer Guidelines define automated or bulk interactions that notify a user, including replies, as spam. A reply is allowed only as an individual answer to someone who replied to or mentioned the account first, approved by a person.",
  automated: "allowed_with_conditions",
  conditions: [
    "Reply only to a post that answers or mentions the account (engaged first); checked by the adapter on the target post.",
    "One reply per interaction, never in bulk; every reply is held for review A before it is sent.",
    ...R_POST.conditions.slice(1, 3),
  ],
  sources: [src(SOURCES.guidelines), src(SOURCES.posts), src(SOURCES.rateLimits)],
  alternative: "Where the target did not engage first, a person can answer by hand in the Bluesky app.",
};
const R_READ: Restriction = {
  summary: "Public app.bsky reads through the public AppView or the account's PDS.",
  automated: "allowed",
  conditions: ["Overall PDS API requests are limited to 3,000 per 5 minutes per IP; the public AppView has 'generous' limits."],
  sources: [src(SOURCES.rateLimits), src(SOURCES.hostsAndAuth)],
};

const RATE_SRC = src(SOURCES.rateLimits);
const TEXT_LIMIT = { maxChars: MAX_GRAPHEMES, source: src(SOURCES.postLexicon) };

export const BLUESKY_OPERATIONS: OperationSpec[] = [
  {
    id: "bluesky.posts.create", provider: "bluesky", channel: "bluesky", title: "Publish an original post", spendEffect: "none", actionKinds: ["original"], verification: "public_fetch", isRead: false,
    restriction: R_POST,
    endpoint: { method: "POST", url: "https://bsky.social/xrpc/com.atproto.repo.createRecord", docs: SOURCES.httpReference },
    limits: { perHour: 1_666, perDay: 11_666, note: "Per account: 5,000 points per hour and 35,000 per day; CREATE = 3 points (so at most 1,666 records per hour, 11,666 per day). Text: 300 graphemes and 3,000 UTF-8 bytes.", source: RATE_SRC },
    textLimit: TEXT_LIMIT,
  },
  {
    id: "bluesky.posts.reply", provider: "bluesky", channel: "bluesky", title: "Reply to a post (held for review A)", spendEffect: "none", actionKinds: ["reply", "requested_item"], verification: "public_fetch", isRead: false,
    restriction: R_REPLY,
    endpoint: { method: "POST", url: "https://bsky.social/xrpc/com.atproto.repo.createRecord", docs: SOURCES.httpReference },
    limits: { perHour: 1_666, perDay: 11_666, note: "Shares the per-account content write limits with original posts.", source: RATE_SRC },
    textLimit: TEXT_LIMIT,
  },
  {
    id: "bluesky.search.posts", provider: "bluesky", channel: "bluesky", title: "Listen: post search", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "discovery",
    restriction: R_READ,
    endpoint: { method: "GET", url: "https://bsky.social/xrpc/app.bsky.feed.searchPosts", docs: SOURCES.httpReference },
    limits: { note: "limit 1–100 per page (default 25); 'may require authentication for some service providers', so the adapter searches through the account's PDS when it has a session.", source: src(SOURCES.httpReference) },
  },
  {
    id: "bluesky.notifications.read", provider: "bluesky", channel: "bluesky", title: "Inbound replies and mentions", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "inbound",
    restriction: R_READ,
    endpoint: { method: "GET", url: "https://bsky.social/xrpc/app.bsky.notification.listNotifications", docs: SOURCES.httpReference },
    limits: { note: "Requires auth; limit 1–100 (default 50); filtered by reasons reply and mention.", source: src(SOURCES.httpReference) },
  },
  {
    id: "bluesky.posts.lookup", provider: "bluesky", channel: "bluesky", title: "Post metrics and public verification", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "metrics",
    restriction: R_READ,
    endpoint: { method: "GET", url: "https://public.api.bsky.app/xrpc/app.bsky.feed.getPosts", docs: SOURCES.httpReference },
    limits: { note: "Up to 25 AT-URIs per call. viewCount is returned only to the authenticated author and omitted below 100.", source: src(SOURCES.httpReference) },
  },
];

interface Session { accessJwt: string; did: string; handle: string }
interface StrongRef { uri: string; cid: string }
interface PostRecord { $type?: string; text?: string; createdAt?: string; langs?: string[]; facets?: Array<{ index: { byteStart: number; byteEnd: number }; features: Array<{ $type?: string; did?: string; uri?: string }> }>; reply?: { root: StrongRef; parent: StrongRef } }
interface PostView { uri: string; cid: string; author: { did: string; handle: string; labels?: Array<{ val: string }> }; record: PostRecord; indexedAt: string; likeCount?: number; repostCount?: number; replyCount?: number; quoteCount?: number; bookmarkCount?: number; viewCount?: number; labels?: Array<{ val: string }> }

/** XRPC query strings: an array parameter is repeated (atproto XRPC spec), so the adapter builds the string itself. */
function qs(params: Record<string, string | number | boolean | string[] | null | undefined>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === "") continue;
    for (const one of Array.isArray(v) ? v : [v]) parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(one))}`);
  }
  return parts.length ? `?${parts.join("&")}` : "";
}
const xrpcGet = (ctx: ProviderContext, hostKey: string, nsid: string, params: Parameters<typeof qs>[0], token?: string | null) => request(ctx, { hostKey, path: `/xrpc/${nsid}${qs(params)}`, token: token ?? null });

/** AT-URI → bsky.app permalink. */
export function postUrl(uri: string, handle?: string | null): string {
  const m = /^at:\/\/([^/]+)\/app\.bsky\.feed\.post\/([^/?#]+)$/.exec(uri);
  return m ? `https://bsky.app/profile/${handle || m[1]}/post/${m[2]}` : uri;
}
const parseAtUri = (uri: string) => /^at:\/\/(did:[a-z]+:[A-Za-z0-9._:%-]+)\/(app\.bsky\.feed\.post)\/([A-Za-z0-9._~:-]{1,512})$/.exec(uri);

export function graphemeLength(text: string): number {
  let n = 0;
  for (const _ of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)) n++;
  return n;
}

/**
 * Link facets with UTF-8 byte offsets (start inclusive, end exclusive), following the docs' reference parser:
 * explicit http(s) URLs only (bare domains would need the TLD list), trailing punctuation stripped. No mention
 * facets: mentions notify users.
 */
export function linkFacets(text: string): NonNullable<PostRecord["facets"]> {
  const enc = new TextEncoder();
  const byteAt = (i: number) => enc.encode(text.slice(0, i)).byteLength;
  const out: NonNullable<PostRecord["facets"]> = [];
  const re = /(^|\s|\()(https?:\/\/\S+)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    let uri = m[2]!;
    const start = m.index + m[1]!.length;
    if (/[.,;!?]$/.test(uri)) uri = uri.slice(0, -1);
    if (uri.endsWith(")") && !uri.includes("(")) uri = uri.slice(0, -1);
    out.push({ index: { byteStart: byteAt(start), byteEnd: byteAt(start + uri.length) }, features: [{ $type: "app.bsky.richtext.facet#link", uri }] });
  }
  return out;
}

function refine(status: number, body: any): Partial<FailureInfo> | null {
  const e = String(body?.error ?? "");
  if (e === "ExpiredToken" || e === "InvalidToken" || e === "AuthMissing" || e === "AuthenticationRequired" || status === 401) return { class: "auth_expired", message: `Bluesky rejected the credential (${e || status}). Create a new app password for the account.` };
  if (e === "AccountTakedown") return { class: "hard_refusal", message: "Bluesky reports the account is taken down." };
  if (e === "AuthFactorTokenRequired") return { class: "setup_required", message: "The account requires an email sign-in code; use an app password, which signs in without one." };
  if (e === "RecordNotFound") return { class: "not_found", message: "The record does not exist." };
  if (e === "BlockedActor" || e === "BlockedByActor") return { class: "policy_denial", message: `Bluesky reports a block (${e}).` };
  return null;
}
const fail = (ctx: ProviderContext, r: HttpResult) => failureOf(ctx, r, { refine });
function readFailure(ctx: ProviderContext, r: HttpResult): Error {
  const f = fail(ctx, r);
  return Object.assign(new Error(`bluesky read failed: ${f.class}: ${f.message}`), { failure: f });
}

/** Exchange the app password for an access JWT. Nothing is written, so a lost response here is a plain failure. */
async function openSession(ctx: ProviderContext, accountId: string | null, identifier: string | null): Promise<{ session: Session } | { failure: FailureInfo }> {
  if (!accountId || !identifier) return { failure: missingCredential(accountId) };
  const password = await ctx.credential(accountId);
  if (!password) return { failure: missingCredential(accountId) };
  const r = await request(ctx, { hostKey: PDS, path: "/xrpc/com.atproto.server.createSession", method: "POST", json: { identifier, password } });
  if (r.kind === "transport") return { failure: { class: "transient", message: `session: ${r.error}: ${r.detail}` } };
  const ok = okResponse(r);
  if (!ok) return { failure: fail(ctx, r) };
  const b = ok.body ?? {};
  if (!b.accessJwt || !b.did) return { failure: { class: "transient", message: "createSession answered without a session" } };
  if (b.active === false) return { failure: { class: "hard_refusal", message: `Bluesky reports the account is not active (${b.status ?? "no reason given"}).` } };
  return { session: { accessJwt: String(b.accessJwt), did: String(b.did), handle: String(b.handle ?? b.did) } };
}

async function publicPosts(ctx: ProviderContext, uris: string[]): Promise<{ posts: PostView[] } | { error: HttpResult }> {
  const r = await xrpcGet(ctx, APPVIEW, "app.bsky.feed.getPosts", { uris });
  const ok = okResponse(r);
  return ok ? { posts: (ok.body?.posts ?? []) as PostView[] } : { error: r };
}

const labelled = (p: PostView, val: string) => (p.author.labels ?? []).some((l) => l.val === val) || (p.labels ?? []).some((l) => l.val === val);

function toItem(p: PostView, kind: string, observedAt?: string): DiscoveryItem {
  const n = (x: unknown) => (typeof x === "number" ? x : null);
  return {
    externalId: p.uri,
    observedAt: observedAt ?? p.indexedAt,
    url: postUrl(p.uri, p.author.handle),
    text: String(p.record?.text ?? ""),
    kind,
    author: p.author.handle ?? p.author.did,
    metrics: { likes: n(p.likeCount), reposts: n(p.repostCount), replies: n(p.replyCount), quotes: n(p.quoteCount), saves: n(p.bookmarkCount) },
    meta: { did: p.author.did, cid: p.cid, langs: p.record?.langs ?? null, createdAt: p.record?.createdAt ?? null, threadId: p.record?.reply?.root?.uri ?? p.uri, replyParent: p.record?.reply?.parent?.uri ?? null, replyRoot: p.record?.reply?.root?.uri ?? null },
  };
}

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.floor(Number.isFinite(n) ? n : lo)));

export const blueskyAdapter: ProviderAdapter = {
  id: "bluesky",
  hostKeys: [PDS, APPVIEW],
  operations: BLUESKY_OPERATIONS,

  async execute(ctx, input): Promise<ExecuteResult> {
    if (input.operation !== "bluesky.posts.create" && input.operation !== "bluesky.posts.reply") return { outcome: "failed", failure: { class: "policy_denial", message: `unknown write operation ${input.operation}` } };
    if (!(await ctx.credential(input.accountId))) return { outcome: "failed", failure: missingCredential(input.accountId) };
    const text = String(input.payload.text ?? "").trim();
    if (!text) return { outcome: "failed", failure: { class: "content_defect", message: "empty post text" } };
    const graphemes = graphemeLength(text);
    const bytes = new TextEncoder().encode(text).byteLength;
    if (graphemes > MAX_GRAPHEMES || bytes > MAX_BYTES) return { outcome: "failed", failure: { class: "content_defect", message: `post text is ${graphemes} graphemes / ${bytes} bytes; Bluesky allows ${MAX_GRAPHEMES} graphemes and ${MAX_BYTES} bytes` } };
    let target: string | null = null;
    if (input.operation === "bluesky.posts.reply") {
      target = String(input.payload.inReplyTo ?? "");
      if (!parseAtUri(target)) return { outcome: "failed", failure: { class: "policy_denial", message: "a Bluesky reply needs the AT-URI of the post it answers" } };
    }

    const opened = await openSession(ctx, input.accountId, input.externalAccountId);
    if ("failure" in opened) return { outcome: "failed", failure: opened.failure };
    const { session } = opened;

    const record: PostRecord & { $type: string } = { $type: POST_COLLECTION, text, createdAt: ctx.now().toISOString() };
    const facets = linkFacets(text);
    if (facets.length) record.facets = facets;
    if (Array.isArray(input.payload.langs) && input.payload.langs.length) record.langs = (input.payload.langs as unknown[]).map(String).slice(0, 3);

    if (target) {
      // Reply refs come from the parent: its strong ref, and its own root (or itself when it is top-level).
      const got = await publicPosts(ctx, [target]);
      if ("error" in got) return { outcome: "failed", failure: { class: "transient", message: `could not read the post being answered (${statusOf(got.error)})` } };
      const parent = got.posts[0];
      if (!parent) return { outcome: "failed", failure: { class: "not_found", message: "the post being answered is not visible on the public AppView" } };
      if (!engagedFirst(parent, session.did)) return { outcome: "failed", failure: { class: "policy_denial", message: "Bluesky's guidelines treat automated replies as spam; the adapter replies only to posts that answer or mention the account" } };
      const parentRef = { uri: parent.uri, cid: parent.cid };
      record.reply = { root: parent.record?.reply?.root ?? parentRef, parent: parentRef };
    }

    const r = await request(ctx, { hostKey: PDS, path: "/xrpc/com.atproto.repo.createRecord", method: "POST", token: session.accessJwt, json: { repo: session.did, collection: POST_COLLECTION, validate: true, record } });
    return executeOutcome(ctx, r, (b) => ({ externalId: typeof b?.uri === "string" ? b.uri : null, publicUrl: typeof b?.uri === "string" ? postUrl(b.uri, session.handle) : null }), { refine });
  },

  async reconcile(ctx, input): Promise<ReconcileResult> {
    let uri = input.externalId;
    if (!uri) {
      // The response was lost: list the account's own post records on its PDS (no auth, no AppView lag) and match
      // the exact text (and, for a reply, the parent).
      const repo = input.externalAccountId;
      const text = String(input.payload.text ?? "").trim();
      const parent = input.operation === "bluesky.posts.reply" ? String(input.payload.inReplyTo ?? "") : null;
      const r = await xrpcGet(ctx, PDS, "com.atproto.repo.listRecords", { repo, collection: POST_COLLECTION, limit: 100 });
      const ok = okResponse(r);
      if (!ok) return { state: "unknown", evidence: { reason: "listRecords failed", status: statusOf(r) } };
      const hit = ((ok.body?.records ?? []) as Array<{ uri: string; cid: string; value: PostRecord }>).find((x) => String(x.value?.text ?? "").trim() === text && (!parent || x.value?.reply?.parent?.uri === parent));
      if (!hit) return { state: "not_found", evidence: { searched: "own post records (latest 100) on the PDS", matchedOn: parent ? "exact text and parent" : "exact text" } };
      uri = hit.uri;
    }
    const parts = parseAtUri(uri);
    if (!parts) return { state: "unknown", evidence: { reason: "not a post AT-URI", externalId: uri } };
    const got = await publicPosts(ctx, [uri]);
    if ("error" in got) return { state: "unknown", evidence: { externalId: uri, publicAppView: statusOf(got.error) } };
    const post = got.posts[0];
    if (post) {
      if (labelled(post, NO_UNAUTHENTICATED)) return { state: "delivered_not_public", evidence: { externalId: uri, label: NO_UNAUTHENTICATED, meaning: "the author hides posts from logged-out users" } };
      return { state: "verified", externalId: uri, publicUrl: postUrl(uri, post.author.handle), evidence: { externalId: uri, cid: post.cid, method: "public AppView getPosts without authentication" } };
    }
    // Not (yet) on the public AppView: the repository record tells whether it exists at all.
    const rec = await xrpcGet(ctx, PDS, "com.atproto.repo.getRecord", { repo: parts[1]!, collection: POST_COLLECTION, rkey: parts[3]! });
    const recOk = okResponse(rec);
    if (recOk) return { state: "submitted", evidence: { externalId: uri, cid: recOk.body?.cid ?? null, publicCheck: "record exists in the repository; not yet returned by the public AppView" } };
    if (rec.kind === "response" && rec.status === 400 && rec.body?.error === "RecordNotFound") return { state: "not_found", evidence: { externalId: uri, getRecord: "RecordNotFound" } };
    return { state: "unknown", evidence: { externalId: uri, getRecord: statusOf(rec) } };
  },

  async read(ctx, input): Promise<ReadResult> {
    if (input.operation === "bluesky.search.posts") {
      const q = String(input.params.query ?? "").trim();
      const cursor = input.cursor as { since?: string; boundary?: string[] };
      if (!q) return { items: [], cursor, usage: { reads: 0 } };
      const maxItems = clamp(Number(input.params.maxItems ?? 100), 1, 1_000);
      // Search "may require authentication for some service providers": use the account's PDS when possible.
      let token: string | null = null;
      if (input.accountId) {
        const opened = await openSession(ctx, input.accountId, input.externalAccountId);
        if ("failure" in opened) throw Object.assign(new Error(`bluesky read: ${opened.failure.message}`), { failure: opened.failure });
        token = opened.session.accessJwt;
      }
      const host = token ? PDS : APPVIEW;
      const boundary = new Set(cursor.boundary ?? []);
      const items: DiscoveryItem[] = [];
      let page: string | undefined;
      let reads = 0;
      for (;;) {
        const r = await xrpcGet(ctx, host, "app.bsky.feed.searchPosts", { q: q.slice(0, 1_000), sort: "latest", limit: clamp(maxItems - items.length, 1, 100), since: cursor.since, cursor: page, lang: input.params.lang ? String(input.params.lang) : undefined }, token);
        const ok = okResponse(r);
        if (!ok) {
          if (!items.length) throw readFailure(ctx, r);
          break;
        }
        const posts = (ok.body?.posts ?? []) as PostView[];
        reads += posts.length;
        for (const p of posts) if (!boundary.has(p.uri)) items.push(toItem(p, p.record?.reply ? "reply" : "post"));
        page = ok.body?.cursor;
        if (!page || !posts.length || items.length >= maxItems) break;
      }
      const newest = items.reduce<string | null>((a, i) => (!a || i.observedAt > a ? i.observedAt : a), null);
      return { items: items.slice(0, maxItems), cursor: newest ? { since: newest, boundary: items.filter((i) => i.observedAt === newest).map((i) => i.externalId) } : cursor, usage: { reads } };
    }

    if (input.operation === "bluesky.notifications.read") {
      const cursor = input.cursor as { seenAt?: string };
      const opened = await openSession(ctx, input.accountId, input.externalAccountId);
      if ("failure" in opened) throw Object.assign(new Error(`bluesky read: ${opened.failure.message}`), { failure: opened.failure });
      const maxItems = clamp(Number(input.params.maxItems ?? 200), 1, 1_000);
      const items: DiscoveryItem[] = [];
      let page: string | undefined;
      let reads = 0;
      let newest: string | null = null;
      outer: for (;;) {
        const r = await xrpcGet(ctx, PDS, "app.bsky.notification.listNotifications", { reasons: ["reply", "mention"], limit: 50, cursor: page }, opened.session.accessJwt);
        const ok = okResponse(r);
        if (!ok) {
          if (!items.length) throw readFailure(ctx, r);
          break;
        }
        const list = (ok.body?.notifications ?? []) as Array<{ uri: string; cid: string; author: PostView["author"]; reason: string; record: PostRecord; indexedAt: string; reasonSubject?: string }>;
        reads += list.length;
        for (const n of list) {
          if (cursor.seenAt && n.indexedAt <= cursor.seenAt) break outer;
          newest ??= n.indexedAt;
          if (n.reason !== "reply" && n.reason !== "mention") continue;
          if (n.author?.did === opened.session.did) continue;
          const item = toItem({ uri: n.uri, cid: n.cid, author: n.author, record: n.record, indexedAt: n.indexedAt }, n.reason);
          item.meta = { ...item.meta, reasonSubject: n.reasonSubject ?? null };
          delete item.metrics;
          items.push(item);
          if (items.length >= maxItems) break outer;
        }
        page = ok.body?.cursor;
        if (!page || !list.length) break;
      }
      return { items, cursor: { seenAt: newest ?? cursor.seenAt }, usage: { reads } };
    }

    if (input.operation === "bluesky.posts.lookup") {
      const uris = (Array.isArray(input.params.uris) ? input.params.uris : []).map(String).filter((u) => parseAtUri(u));
      const items: DiscoveryItem[] = [];
      for (let i = 0; i < uris.length; i += 25) {
        const got = await publicPosts(ctx, uris.slice(i, i + 25));
        if ("error" in got) throw readFailure(ctx, got.error);
        items.push(...got.posts.map((p) => toItem(p, "post")));
      }
      return { items, cursor: {}, usage: { reads: items.length } };
    }
    throw new Error(`bluesky: unknown read operation ${input.operation}`);
  },

  async metrics(ctx, input): Promise<{ items: MetricItem[] }> {
    const observedAt = ctx.now().toISOString();
    const names = ["impressions", "views", "engagements", "likes", "reposts", "replies", "saves"];
    const unknown = (id: string): MetricItem[] => names.map((metric) => ({ externalId: id, metric, value: null, observedAt }));
    const ids = input.externalIds.filter((u) => parseAtUri(u));
    // viewCount is returned only in authenticated responses to the post's author; without a session the public
    // AppView still gives the interaction counts.
    let token: string | null = null;
    if (ids.length && (await ctx.credential(input.accountId))) {
      const opened = await openSession(ctx, input.accountId, input.externalAccountId);
      if ("session" in opened) token = opened.session.accessJwt;
    }
    const got = new Map<string, PostView>();
    for (let i = 0; i < ids.length; i += 25) {
      const chunk = ids.slice(i, i + 25);
      const r = token ? await xrpcGet(ctx, PDS, "app.bsky.feed.getPosts", { uris: chunk }, token) : await xrpcGet(ctx, APPVIEW, "app.bsky.feed.getPosts", { uris: chunk });
      for (const p of (okResponse(r)?.body?.posts ?? []) as PostView[]) got.set(p.uri, p);
    }
    const items: MetricItem[] = [];
    for (const id of input.externalIds) {
      const p = got.get(id);
      if (!p) {
        items.push(...unknown(id));
        continue;
      }
      const v = (x: unknown) => (typeof x === "number" ? x : null);
      const parts = [p.likeCount, p.repostCount, p.replyCount, p.quoteCount];
      items.push(
        // Bluesky reports no impression or reach figure.
        { externalId: id, metric: "impressions", value: null, observedAt },
        // viewCount: approximate views, author-only, omitted below 100 (so absent stays unknown, never zero).
        { externalId: id, metric: "views", value: v(p.viewCount), observedAt },
        // engagements = likes + reposts + replies + quotes.
        { externalId: id, metric: "engagements", value: parts.every((x) => typeof x === "number") ? parts.reduce<number>((a, x) => a + (x as number), 0) : null, observedAt },
        { externalId: id, metric: "likes", value: v(p.likeCount), observedAt },
        { externalId: id, metric: "reposts", value: v(p.repostCount), observedAt },
        { externalId: id, metric: "replies", value: v(p.replyCount), observedAt },
        // Bookmarks are Bluesky's private saves; quote posts are counted only inside engagements.
        { externalId: id, metric: "saves", value: v(p.bookmarkCount), observedAt },
      );
    }
    return { items };
  },

  async probe(ctx, input) {
    // Read-only: opens a session (no content is written) and reads the account's own author feed.
    const opened = await openSession(ctx, input.accountId, input.externalAccountId);
    if ("failure" in opened) return { ok: false, detail: `${opened.failure.class}: ${opened.failure.message}` };
    const r = await xrpcGet(ctx, PDS, "app.bsky.feed.getAuthorFeed", { actor: opened.session.did, limit: 1 }, opened.session.accessJwt);
    if (okResponse(r)) return { ok: true, detail: "app password accepted and the account's feed is readable" };
    const f = fail(ctx, r);
    return { ok: false, detail: `${f.class}: ${f.message}` };
  },
};

/** True when the post answers one of the account's posts or mentions the account; never for the account's own post. */
function engagedFirst(p: PostView, me: string): boolean {
  if (p.author.did === me) return false;
  const answersMe = [p.record?.reply?.parent?.uri, p.record?.reply?.root?.uri].some((u) => typeof u === "string" && u.startsWith(`at://${me}/`));
  const mentionsMe = (p.record?.facets ?? []).some((f) => f.features.some((x) => x.$type === "app.bsky.richtext.facet#mention" && x.did === me));
  return answersMe || mentionsMe;
}
