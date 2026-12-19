/**
 * LinkedIn Community Management API emulator (Posts, Comments, Organization Share Statistics), built from the
 * documented shapes on Microsoft Learn (read 2026-12-19; see src/providers/linkedin/adapter.ts SOURCES).
 *
 * Documented behaviour only:
 * - Every request needs `LinkedIn-Version` (400 VERSION_MISSING without it, 426 NONEXISTENT_VERSION for an inactive
 *   version) and a bearer token (401 EMPTY_ACCESS_TOKEN / INVALID_ACCESS_TOKEN). Error bodies are
 *   {status, code, message}.
 * - POST /rest/posts: author, commentary, visibility, distribution and lifecycleState (only PUBLISHED on create);
 *   201 with the post URN in `x-restli-id`. The member needs a posting role on the Page (403 ACCESS_DENIED).
 * - GET /rest/posts/{urn}?viewContext=READER returns only published posts viewable by a general audience; AUTHOR
 *   returns any of the Page's posts. GET /rest/posts?q=author finder (count, start, sortBy).
 * - POST /rest/socialActions/{target}/comments: actor, object, message.text, parentComment; 201 with `x-restli-id`
 *   and the comment body. GET .../comments (start, count, paging) and .../comments/{id}. A short-term one-minute
 *   throttle on comment creation answers 429.
 * - GET /rest/organizationalEntityShareStatistics?q=organizationalEntity with shares=List(...) / ugcPosts=List(...):
 *   elements only for posts with statistics (others "can be assumed to have counts of 0").
 * - Daily per-member limits answer 429 without a reset header (limits reset at midnight UTC).
 * `nextLifecycle` and `nextVisibility` let a test make the Page's next post land in another documented state.
 */
import { bearer, json, type EmulatedRequest, type EmulatedResponse } from "./router";

export interface LiPost {
  id: string;
  activity: string;
  author: string;
  commentary: string;
  visibility: string;
  lifecycleState: string;
  distribution: { feedDistribution: string; targetEntities: unknown[]; thirdPartyDistributionChannels: unknown[] };
  content?: unknown;
  createdAt: number;
  lastModifiedAt: number;
  publishedAt?: number;
  isReshareDisabledByAuthor: boolean;
}

export interface LiComment {
  id: string;
  commentUrn: string;
  actor: string;
  object: string;
  /** The entity the comment was made on: a post URN, or a comment URN for a nested reply. */
  target: string;
  parentComment?: string;
  message: { text: string };
  created: { actor: string; time: number };
}

export interface LinkedInEmulator {
  host: string;
  handle: (req: EmulatedRequest) => EmulatedResponse;
  versions: Set<string>;
  /** token -> member URN */
  tokens: Map<string, string>;
  /** `${member}|${org}` -> role */
  roles: Map<string, string>;
  posts: Map<string, LiPost>;
  comments: Map<string, LiComment>;
  /** post URN -> totalShareStatistics */
  stats: Map<string, Record<string, number>>;
  /** Every request's method, path and the headers the adapter must send. */
  requests: Array<{ method: string; path: string; version: string | null; restli: string | null; restliMethod: string | null }>;
  nextLifecycle: string | null;
  nextVisibility: string | null;
  limits: { perMemberPerDay: number; commentsPerMinute: number };
  /** A comment by a member on a post or on another comment. */
  seedComment(c: { actor: string; on: string; text: string; time?: number }): LiComment;
  /** A post on the Page created elsewhere (e.g. by hand). */
  seedPost(p: { author: string; commentary: string; createdAt?: number; lifecycleState?: string; visibility?: string }): LiPost;
}

const fail = (status: number, code: string, message: string, headers: Record<string, string> = {}) => json(status, { status, code, message }, headers);
const POST_ROLES = new Set(["ADMINISTRATOR", "CONTENT_ADMIN", "DIRECT_SPONSORED_CONTENT_POSTER"]);

export function createLinkedInEmulator(opts: { now: () => Date; host?: string }): LinkedInEmulator {
  const host = opts.host ?? "linkedin.emulator.local";
  const posts = new Map<string, LiPost>();
  const comments = new Map<string, LiComment>();
  const calls = new Map<string, number>(); // `${member}|${yyyy-mm-dd}` -> count
  const commentTimes = new Map<string, number[]>();
  let seq = 7_100_000_000_000_000_000n;
  const nextNum = () => String((seq += 1n));

  const canPost = (member: string, org: string) => POST_ROLES.has(emu.roles.get(`${member}|${org}`) ?? "");
  const isAdmin = (member: string, org: string) => emu.roles.get(`${member}|${org}`) === "ADMINISTRATOR";
  const nowMs = () => opts.now().getTime();

  const postBody = (p: LiPost) => ({
    id: p.id, author: p.author, commentary: p.commentary, visibility: p.visibility, lifecycleState: p.lifecycleState, distribution: p.distribution,
    ...(p.content ? { content: p.content } : {}), createdAt: p.createdAt, lastModifiedAt: p.lastModifiedAt, ...(p.publishedAt ? { publishedAt: p.publishedAt } : {}), isReshareDisabledByAuthor: p.isReshareDisabledByAuthor,
  });
  const commentBody = (c: LiComment) => {
    const nested = [...comments.values()].filter((x) => x.target === c.commentUrn).length;
    return { id: c.id, commentUrn: c.commentUrn, actor: c.actor, object: c.object, ...(c.parentComment ? { parentComment: c.parentComment } : {}), message: c.message, created: c.created, lastModified: c.created, commentsSummary: { aggregatedTotalComments: nested, totalFirstLevelComments: nested } };
  };
  const activityOf = (target: string): string | null => {
    const post = posts.get(target);
    if (post) return post.activity;
    const c = comments.get(target);
    return c ? (/^urn:li:comment:\((urn:li:activity:\d+),/.exec(c.commentUrn)?.[1] ?? null) : null;
  };

  const addComment = (actor: string, target: string, text: string, time: number, parentComment?: string): LiComment => {
    const object = posts.has(target) ? target : comments.get(target)!.object;
    const id = nextNum();
    const c: LiComment = { id, commentUrn: `urn:li:comment:(${activityOf(target)},${id})`, actor, object, target, ...(parentComment ? { parentComment } : {}), message: { text }, created: { actor, time } };
    comments.set(c.commentUrn, c);
    return c;
  };
  const addPost = (author: string, commentary: string, extra: Partial<LiPost> = {}): LiPost => {
    const id = `urn:li:share:${nextNum()}`;
    const t = extra.createdAt ?? nowMs();
    const p: LiPost = {
      id, activity: `urn:li:activity:${nextNum()}`, author, commentary, visibility: extra.visibility ?? "PUBLIC", lifecycleState: extra.lifecycleState ?? "PUBLISHED",
      distribution: extra.distribution ?? { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
      content: extra.content, createdAt: t, lastModifiedAt: t, publishedAt: (extra.lifecycleState ?? "PUBLISHED") === "PUBLISHED" ? t : undefined, isReshareDisabledByAuthor: extra.isReshareDisabledByAuthor ?? false,
    };
    posts.set(id, p);
    return p;
  };

  const paged = <T>(list: T[], qp: URLSearchParams, def: number) => {
    const start = Number(qp.get("start") ?? 0) || 0;
    const count = Number(qp.get("count") ?? def) || def;
    return { elements: list.slice(start, start + count), paging: { start, count, total: list.length, links: [] } };
  };

  const handle = (req: EmulatedRequest): EmulatedResponse => {
    const path = req.url.pathname;
    const qp = req.url.searchParams;
    const version = req.headers.get("linkedin-version");
    emu.requests.push({ method: req.method, path, version, restli: req.headers.get("x-restli-protocol-version"), restliMethod: req.headers.get("x-restli-method") });
    if (!version) return fail(400, "VERSION_MISSING", "A version must be present. Please specify a version by adding the LinkedIn-Version header.");
    if (!emu.versions.has(version)) return fail(426, "NONEXISTENT_VERSION", `Requested version ${version} is not active`);
    const t = bearer(req);
    if (!t) return fail(401, "EMPTY_ACCESS_TOKEN", "Empty oauth2 access token");
    const member = emu.tokens.get(t);
    if (!member) return fail(401, "INVALID_ACCESS_TOKEN", "Invalid access token");
    const day = `${member}|${opts.now().toISOString().slice(0, 10)}`;
    const used = (calls.get(day) ?? 0) + 1;
    if (used > emu.limits.perMemberPerDay) return fail(429, "TOO_MANY_REQUESTS", "Resource level throttle MEMBER DAY limit for calls to this resource is reached.");
    calls.set(day, used);

    // POST /rest/posts
    if (path === "/rest/posts" && req.method === "POST") {
      const b = req.body ?? {};
      for (const f of ["author", "visibility", "distribution", "lifecycleState"]) if (b[f] === undefined) return fail(422, "MISSING_FIELD", `Field /${f} is required`);
      if (!/^urn:li:organization:\d+$/.test(b.author)) return fail(400, "INVALID_URN_TYPE", "Invalid author URN");
      if (b.lifecycleState !== "PUBLISHED") return fail(422, "INVALID_VALUE_FOR_FIELD", "Field /lifecycleState only PUBLISHED is accepted on create");
      if (!["PUBLIC", "CONNECTIONS", "LOGGED_IN", "CONTAINER"].includes(b.visibility)) return fail(422, "INVALID_VALUE_FOR_FIELD", "Field /visibility is invalid");
      if (!["MAIN_FEED", "NONE"].includes(b.distribution?.feedDistribution)) return fail(422, "INVALID_VALUE_FOR_FIELD", "Field /distribution/feedDistribution is invalid");
      if (typeof b.commentary === "string" && !b.commentary.trim() && !b.content) return fail(422, "INVALID_VALUE_BLANK_FIELD", "Field /commentary must not be blank");
      if (!canPost(member, b.author)) return fail(403, "ACCESS_DENIED", "Not enough permissions to access: partnerApiPostsExternal.CREATE");
      const p = addPost(b.author, String(b.commentary ?? ""), { visibility: emu.nextVisibility ?? b.visibility, lifecycleState: emu.nextLifecycle ?? "PUBLISHED", distribution: b.distribution, content: b.content, isReshareDisabledByAuthor: !!b.isReshareDisabledByAuthor });
      emu.nextLifecycle = null;
      emu.nextVisibility = null;
      return { status: 201, headers: { "x-restli-id": p.id, "x-linkedin-id": p.id } };
    }

    // GET /rest/posts?q=author (finder)
    if (path === "/rest/posts" && req.method === "GET") {
      if (qp.get("q") !== "author") return fail(400, "INVALID_PARAM", "Unsupported finder");
      const author = qp.get("author") ?? "";
      if (!canPost(member, author) && !isAdmin(member, author)) return fail(403, "ACCESS_DENIED", "Not enough permissions to access: partnerApiPostsExternal.FINDER-author");
      const reader = (qp.get("viewContext") ?? "READER") === "READER";
      const key = qp.get("sortBy") === "CREATED" ? "createdAt" : "lastModifiedAt";
      const list = [...posts.values()].filter((p) => p.author === author && (!reader || (p.lifecycleState === "PUBLISHED" && p.visibility === "PUBLIC"))).sort((a, b) => b[key] - a[key] || (a.id < b.id ? 1 : -1));
      return json(200, { ...paged(list.map(postBody), qp, 10) });
    }

    // GET /rest/posts/{urn}
    const one = /^\/rest\/posts\/([^/]+)$/.exec(path);
    if (one && req.method === "GET") {
      const p = posts.get(decodeURIComponent(one[1]!));
      if (!p) return fail(404, "NOT_FOUND", "Post not found");
      if ((qp.get("viewContext") ?? "READER") === "READER") {
        if (p.lifecycleState !== "PUBLISHED" || p.visibility !== "PUBLIC") return fail(404, "NOT_FOUND", "Post not found");
      } else if (!canPost(member, p.author) && !isAdmin(member, p.author)) return fail(403, "ACCESS_DENIED", "Not enough permissions to access: partnerApiPostsExternal.GET");
      return json(200, postBody(p));
    }

    // /rest/socialActions/{target}/comments[/{id}]
    const sa = /^\/rest\/socialActions\/([^/]+)\/comments(?:\/(\d+))?$/.exec(path);
    if (sa) {
      const target = decodeURIComponent(sa[1]!);
      const exists = posts.has(target) || comments.has(target);
      if (!exists) return fail(404, "NOT_FOUND", "Target entity not found");
      if (req.method === "POST" && !sa[2]) {
        const b = req.body ?? {};
        if (!b.actor || !b.object || typeof b.message?.text !== "string") return fail(422, "MISSING_FIELD", "Fields actor, object and message are required");
        if (!posts.has(b.object)) return fail(400, "INVALID_URN_TYPE", "object must be a share or ugcPost URN");
        if (String(b.actor).startsWith("urn:li:organization:") && !canPost(member, b.actor)) return fail(403, "ACCESS_DENIED", "Not enough permissions to access: partnerApiSocialActions.CREATE");
        if (comments.has(target) && b.parentComment !== target) return fail(422, "INVALID_VALUE_FOR_FIELD", "parentComment must be the comment being answered");
        const recent = (commentTimes.get(member) ?? []).filter((x) => x > nowMs() - 60_000);
        if (recent.length >= emu.limits.commentsPerMinute) return fail(429, "TOO_MANY_REQUESTS", "Comment create throttled for member; exceeded short term 1 minute rate limit");
        recent.push(nowMs());
        commentTimes.set(member, recent);
        const c = addComment(b.actor, target, b.message.text, nowMs(), comments.has(target) ? target : undefined);
        return { status: 201, body: commentBody(c), headers: { "x-restli-id": c.id } };
      }
      if (req.method === "GET" && sa[2]) {
        const c = [...comments.values()].find((x) => x.id === sa[2] && x.target === target);
        return c ? json(200, commentBody(c)) : fail(404, "NOT_FOUND", "Comment not found");
      }
      if (req.method === "GET") {
        const list = [...comments.values()].filter((c) => c.target === target).sort((a, b) => b.created.time - a.created.time);
        return json(200, paged(list.map(commentBody), qp, 10));
      }
    }

    // GET /rest/organizationalEntityShareStatistics
    if (path === "/rest/organizationalEntityShareStatistics" && req.method === "GET") {
      if (qp.get("q") !== "organizationalEntity") return fail(400, "INVALID_PARAM", "Unsupported finder");
      const org = qp.get("organizationalEntity") ?? "";
      if (!isAdmin(member, org)) return fail(403, "ACCESS_DENIED", "Not enough permissions to access: organizationalEntityShareStatistics.FINDER-organizationalEntity");
      const raw = req.url.search;
      const listOf = (name: string) => {
        const m = new RegExp(`[?&]${name}=List\\(([^)]*)\\)`).exec(raw);
        return m ? m[1]!.split(",").filter(Boolean).map(decodeURIComponent) : [];
      };
      const shares = listOf("shares");
      const ugc = listOf("ugcPosts");
      if (!shares.length && !ugc.length) {
        const total: Record<string, number> = {};
        for (const p of posts.values()) if (p.author === org) for (const [k, v] of Object.entries(emu.stats.get(p.id) ?? {})) total[k] = (total[k] ?? 0) + v;
        return json(200, { elements: [{ organizationalEntity: org, totalShareStatistics: total }], paging: { start: 0, count: 10, links: [] } });
      }
      const elements = [...shares.map((id) => ({ id, key: "share" })), ...ugc.map((id) => ({ id, key: "ugcPost" }))]
        .filter((x) => posts.get(x.id)?.author === org && emu.stats.has(x.id))
        .map((x) => ({ organizationalEntity: org, [x.key]: x.id, totalShareStatistics: emu.stats.get(x.id) }));
      return json(200, { elements, paging: { start: 0, count: 10, links: [] } });
    }
    return fail(404, "NOT_FOUND", `No resource ${req.method} ${path}`);
  };

  const emu: LinkedInEmulator = {
    host, handle, versions: new Set(["202611"]), tokens: new Map(), roles: new Map(), posts, comments, stats: new Map(), requests: [],
    nextLifecycle: null, nextVisibility: null, limits: { perMemberPerDay: 100_000, commentsPerMinute: 1_000 },
    seedComment(c) {
      if (!posts.has(c.on) && !comments.has(c.on)) throw new Error(`seedComment: unknown target ${c.on}`);
      return addComment(c.actor, c.on, c.text, c.time ?? nowMs(), comments.has(c.on) ? c.on : undefined);
    },
    seedPost(p) {
      return addPost(p.author, p.commentary, { createdAt: p.createdAt, lifecycleState: p.lifecycleState, visibility: p.visibility });
    },
  };
  return emu;
}
