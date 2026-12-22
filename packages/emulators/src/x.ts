/**
 * X API v2 emulator, built from the documented request and response shapes on docs.x.com (read 2026-12-19; see
 * src/providers/x/adapter.ts SOURCES). It implements only what the documentation states:
 * - POST /2/tweets: text required unless media, at most 280 characters (non-Premium) counted as X counts them
 *   (docs.x.com/fundamentals/counting-characters and twitter-text config/v3.json, read 2026-12-22: NFC; every URL 23;
 *   U+0000–U+10FF, U+2000–U+200D, U+2010–U+201F and U+2032–U+2037 weigh 1, everything else 2); reply.in_reply_to_tweet_id;
 *   201 {data:{id,text,edit_history_post_ids}}; optional Idempotency-Key replayed within 24 hours.
 * - GET /2/tweets/search/recent (last 7 days, max_results 10–100, since_id, next_token).
 * - GET /2/users/{id}/tweets and /2/users/{id}/mentions (max_results 5–100, since_id, pagination_token).
 * - GET /2/tweets?ids= (1–100) and GET /2/tweets/{id} (404 resource-not-found when missing or deleted).
 * - Field selection through `post.fields` (the OpenAPI name); `fieldsParam` can be set to the older
 *   `tweet.fields` to exercise the adapter's fallback.
 * - public_metrics for any token; non_public_metrics only with the owner's user token for posts under 30 days.
 * - Errors as RFC 7807 problems; 429 with retry-after and x-rate-limit-* headers.
 * App-only tokens see only public posts; a post marked private is visible only to its author's user token.
 */
import { bearer, json, type EmulatedRequest, type EmulatedResponse } from "./router";


/** X's weighted length: every http(s) URL counts 23, light code points 1, all others 2 (the documented rule). */
function weightedLength(text: string): number {
  const light = [[0x0000, 0x10ff], [0x2000, 0x200d], [0x2010, 0x201f], [0x2032, 0x2037]];
  let n = 0;
  const rest = text.normalize("NFC").replace(/https?:\/\/[^\s<>"]*[^\s<>".,;:!?)\]'}]/gi, () => {
    n += 23;
    return "";
  });
  for (const ch of rest) {
    const cp = ch.codePointAt(0)!;
    n += light.some(([a, b]) => cp >= a! && cp <= b!) ? 1 : 2;
  }
  return n;
}
export interface XPostRecord {
  id: string;
  text: string;
  authorId: string;
  createdAt: string;
  conversationId: string;
  inReplyToUserId: string | null;
  inReplyToPostId: string | null;
  mentions: string[]; // user ids
  lang: string;
  public: boolean;
  deleted: boolean;
  metrics: { like_count: number; reply_count: number; retweet_count: number; quote_count: number; bookmark_count: number; impression_count: number };
  nonPublic: { url_link_clicks: number; user_profile_clicks: number; engagements: number };
}

export interface XUserRecord {
  id: string;
  username: string;
  followers: number;
}

export interface XEmulator {
  host: string;
  handle: (req: EmulatedRequest) => EmulatedResponse;
  users: Map<string, XUserRecord>;
  posts: Map<string, XPostRecord>;
  /** user token -> user id; app tokens see public posts only. */
  userTokens: Map<string, string>;
  appTokens: Set<string>;
  addUser(u: XUserRecord): void;
  /** Insert a post authored by someone (a listening item or an inbound mention). */
  seedPost(p: Partial<XPostRecord> & { text: string; authorId: string }): XPostRecord;
  /** Make the account's new posts invisible to the public (a delivered-not-public condition). */
  privateAuthors: Set<string>;
  fieldsParam: "post.fields" | "tweet.fields";
  rateLimit: { perWindow: number; windowSeconds: number };
  /** Pay-per-use credit balance in USD (GET /2/usage/credits): prepaid and free buckets; total = max(0, sum). */
  credits: { prepaid: number; free: number };
}

const problem = (status: number, type: string, title: string, detail: string, extra: Record<string, unknown> = {}): EmulatedResponse =>
  json(status, { type: `https://api.x.com/2/problems/${type}`, title, detail, status, ...extra }, { "content-type": "application/problem+json" });

export function createXEmulator(opts: { now: () => Date; host?: string }): XEmulator {
  const host = opts.host ?? "x.emulator.local";
  const users = new Map<string, XUserRecord>();
  const posts = new Map<string, XPostRecord>();
  const userTokens = new Map<string, string>();
  const appTokens = new Set<string>();
  const privateAuthors = new Set<string>();
  const idem = new Map<string, { at: number; body: unknown }>();
  const windows = new Map<string, { start: number; count: number }>();
  let seq = 1_800_000_000_000_000_000n;
  const nextId = () => String((seq += 1n));

  const emu: XEmulator = {
    host, users, posts, userTokens, appTokens, privateAuthors, fieldsParam: "post.fields", rateLimit: { perWindow: 1_000_000, windowSeconds: 900 },
    credits: { prepaid: 0, free: 0 },
    addUser: (u) => void users.set(u.id, u),
    seedPost(p) {
      const id = p.id ?? nextId();
      const rec: XPostRecord = {
        id, text: p.text, authorId: p.authorId, createdAt: p.createdAt ?? opts.now().toISOString(), conversationId: p.conversationId ?? id,
        inReplyToUserId: p.inReplyToUserId ?? null, inReplyToPostId: p.inReplyToPostId ?? null, mentions: p.mentions ?? [], lang: p.lang ?? "en",
        public: p.public ?? true, deleted: p.deleted ?? false,
        metrics: p.metrics ?? { like_count: 0, reply_count: 0, retweet_count: 0, quote_count: 0, bookmark_count: 0, impression_count: 0 },
        nonPublic: p.nonPublic ?? { url_link_clicks: 0, user_profile_clicks: 0, engagements: 0 },
      };
      posts.set(id, rec);
      return rec;
    },
    handle: (req) => handle(req),
  };

  function auth(req: EmulatedRequest): { kind: "user"; userId: string } | { kind: "app" } | null {
    const t = bearer(req);
    if (!t) return null;
    if (appTokens.has(t)) return { kind: "app" };
    const u = userTokens.get(t);
    return u ? { kind: "user", userId: u } : null;
  }

  function limited(key: string): EmulatedResponse | null {
    const now = opts.now().getTime();
    const w = windows.get(key);
    const ws = emu.rateLimit.windowSeconds * 1000;
    if (!w || now - w.start >= ws) {
      windows.set(key, { start: now, count: 1 });
      return null;
    }
    w.count++;
    if (w.count <= emu.rateLimit.perWindow) return null;
    const reset = Math.ceil((w.start + ws) / 1000);
    const retry = Math.max(1, reset - Math.floor(now / 1000));
    return json(429, { type: "about:blank", title: "Too Many Requests", detail: "Rate limit exceeded", status: 429, limit_scope: "user", limit_window: "15m", limit: emu.rateLimit.perWindow, remaining: 0, reset, retry_after: retry }, { "retry-after": String(retry), "x-rate-limit-limit": String(emu.rateLimit.perWindow), "x-rate-limit-remaining": "0", "x-rate-limit-reset": String(reset) });
  }

  const visible = (p: XPostRecord, who: ReturnType<typeof auth>) => !p.deleted && (p.public && !privateAuthors.has(p.authorId) ? true : who?.kind === "user" && who.userId === p.authorId);

  function fields(req: EmulatedRequest): Set<string> | EmulatedResponse {
    const other = emu.fieldsParam === "post.fields" ? "tweet.fields" : "post.fields";
    if (req.url.searchParams.has(other)) return problem(400, "invalid-request", "Invalid Request", `The query parameter [${other}] is not one of [${emu.fieldsParam}, expansions, user.fields, max_results, since_id, until_id, start_time, end_time, pagination_token, next_token, sort_order, query, ids, exclude]`);
    return new Set((req.url.searchParams.get(emu.fieldsParam) ?? "").split(",").filter(Boolean));
  }

  class Refused {
    constructor(readonly res: EmulatedResponse) {}
  }
  function render(p: XPostRecord, f: Set<string>, who: ReturnType<typeof auth>): Record<string, unknown> | Refused {
    const out: Record<string, unknown> = { id: p.id, text: p.text, edit_history_post_ids: [p.id] };
    if (f.has("created_at")) out.created_at = p.createdAt;
    if (f.has("author_id")) out.author_id = p.authorId;
    if (f.has("lang")) out.lang = p.lang;
    if (f.has("conversation_id")) out.conversation_id = p.conversationId;
    if (f.has("in_reply_to_user_id") && p.inReplyToUserId) out.in_reply_to_user_id = p.inReplyToUserId;
    if (f.has("entities") && p.mentions.length) out.entities = { mentions: p.mentions.map((id) => ({ id, username: users.get(id)?.username ?? id })) };
    if (f.has("public_metrics")) out.public_metrics = { ...p.metrics };
    if (f.has("non_public_metrics")) {
      const ageDays = (opts.now().getTime() - Date.parse(p.createdAt)) / 86_400_000;
      if (who?.kind !== "user" || who.userId !== p.authorId || ageDays > 30) return new Refused(problem(400, "invalid-request", "Invalid Request", "non_public_metrics are available only with the owner's user context for posts created within the last 30 days"));
      out.non_public_metrics = { ...p.nonPublic, impression_count: p.metrics.impression_count };
    }
    return out;
  }

  function list(req: EmulatedRequest, who: ReturnType<typeof auth>, rows: XPostRecord[], range: [number, number], defaultMax: number | null): EmulatedResponse {
    const f = fields(req);
    if (!(f instanceof Set)) return f;
    const sp = req.url.searchParams;
    const max = sp.has("max_results") ? Number(sp.get("max_results")) : defaultMax ?? range[1];
    if (!Number.isInteger(max) || max < range[0] || max > range[1]) return problem(400, "invalid-request", "Invalid Request", `max_results must be between ${range[0]} and ${range[1]}`);
    const since = sp.get("since_id");
    const start = sp.get("start_time");
    let sorted = rows.filter((p) => visible(p, who)).filter((p) => (!since || BigInt(p.id) > BigInt(since)) && (!start || Date.parse(p.createdAt) >= Date.parse(start)));
    sorted = sorted.sort((a, b) => (BigInt(b.id) > BigInt(a.id) ? 1 : -1));
    const tok = sp.get("pagination_token") ?? sp.get("next_token");
    const offset = tok ? Number(Buffer.from(tok, "base64url").toString()) : 0;
    const page = sorted.slice(offset, offset + max);
    const data: unknown[] = [];
    for (const p of page) {
      const r = render(p, f, who);
      if (r instanceof Refused) return r.res;
      data.push(r);
    }
    const meta: Record<string, unknown> = { result_count: page.length };
    if (page.length) {
      meta.newest_id = page[0]!.id;
      meta.oldest_id = page.at(-1)!.id;
    }
    if (offset + max < sorted.length) meta.next_token = Buffer.from(String(offset + max)).toString("base64url");
    const body: Record<string, unknown> = { meta };
    if (data.length) body.data = data;
    if (sp.get("expansions")?.split(",").includes("author_id")) {
      const uf = new Set((sp.get("user.fields") ?? "").split(","));
      body.includes = { users: [...new Set(page.map((p) => p.authorId))].map((id) => users.get(id)).filter(Boolean).map((u) => ({ id: u!.id, name: u!.username, username: u!.username, ...(uf.has("public_metrics") ? { public_metrics: { followers_count: u!.followers, following_count: 0, tweet_count: 0, listed_count: 0 } } : {}) })) };
    }
    return json(200, body);
  }

  function handle(req: EmulatedRequest): EmulatedResponse {
    const who = auth(req);
    if (!who) return problem(401, "unauthorized", "Unauthorized", "Invalid or missing authentication credentials");
    const rl = limited(`${who.kind === "user" ? who.userId : "app"}:${req.method}:${req.url.pathname.replace(/\d{5,}/g, ":id")}`);
    if (rl) return rl;
    const path = req.url.pathname;

    if (req.method === "GET" && path === "/2/usage/credits") {
      // https://docs.x.com/x-api/usage/get-usage-credits: the payer's credit balance in USD, total clamped at zero.
      const { prepaid, free } = emu.credits;
      return json(200, { data: { total_balance: Math.max(0, prepaid + free), prepaid_balance: prepaid, free_balance: free, free_grants: free > 0 ? [{ amount: free }] : [] } });
    }

    if (req.method === "POST" && path === "/2/tweets") {
      if (who.kind !== "user") return problem(403, "unsupported-authentication", "Unsupported Authentication", "Authenticating with OAuth 2.0 Application-Only is forbidden for this endpoint.", { provided_auth_type: "OAuth2ApplicationOnly", supported_auth_types: ["OAuth2UserContext", "OAuth1UserContext"] });
      const key = req.headers.get("idempotency-key");
      if (key) {
        const prior = idem.get(`${who.userId}:${key}`);
        if (prior && opts.now().getTime() - prior.at < 86_400_000) return json(201, prior.body, { "idempotency-replayed": "true" });
      }
      const b = req.body ?? {};
      const allowed = new Set(["text", "reply", "reply_settings", "quote_tweet_id", "media", "poll", "geo", "community_id", "for_super_followers_only", "nullcast", "direct_message_deep_link", "card_uri", "edit_options", "made_with_ai", "paid_partnership", "share_with_followers"]);
      const extra = Object.keys(b).filter((k) => !allowed.has(k));
      if (extra.length) return problem(400, "invalid-request", "Invalid Request", `Unknown field(s): ${extra.join(", ")}`);
      if (typeof b.text !== "string" || !b.text.length) return problem(400, "invalid-request", "Invalid Request", "text is required unless media is provided");
      if (weightedLength(b.text) > 280) return problem(400, "invalid-request", "Invalid Request", "Text exceeds 280 characters");
      if (b.quote_tweet_id) return problem(403, "client-forbidden", "Client Forbidden", "Quote-posting requires an Enterprise plan", { reason: "client-not-enrolled" });
      let inReplyToUserId: string | null = null;
      let conversationId: string | null = null;
      if (b.reply) {
        const target = posts.get(String(b.reply.in_reply_to_tweet_id ?? ""));
        if (!target || target.deleted) return problem(400, "invalid-request", "Invalid Request", "in_reply_to_tweet_id does not exist");
        inReplyToUserId = target.authorId;
        conversationId = target.conversationId;
      }
      const rec = emu.seedPost({ text: b.text, authorId: who.userId, inReplyToUserId, inReplyToPostId: b.reply?.in_reply_to_tweet_id ?? null, conversationId: conversationId ?? undefined, public: true });
      const body = { data: { id: rec.id, text: rec.text, edit_history_post_ids: [rec.id] } };
      if (key) idem.set(`${who.userId}:${key}`, { at: opts.now().getTime(), body });
      return json(201, body);
    }

    if (req.method === "GET" && path === "/2/tweets/search/recent") {
      const q = (req.url.searchParams.get("query") ?? "").trim();
      if (!q) return problem(400, "invalid-request", "Invalid Request", "The 'query' parameter is required.");
      if (q.length > 512) return problem(400, "invalid-request", "Invalid Request", "query exceeds 512 characters");
      const st = req.url.searchParams.get("start_time");
      if (st && opts.now().getTime() - Date.parse(st) > 7 * 86_400_000) return problem(400, "invalid-request", "Invalid Request", "start_time must be within the last 7 days");
      const words = q.toLowerCase().split(/\s+/).filter((w) => w && !w.startsWith("-") && !w.includes(":"));
      const weekAgo = opts.now().getTime() - 7 * 86_400_000;
      const rows = [...posts.values()].filter((p) => Date.parse(p.createdAt) >= weekAgo && words.every((w) => p.text.toLowerCase().includes(w.replace(/^"|"$/g, ""))));
      return list(req, who, rows, [10, 100], 10);
    }

    const userPosts = /^\/2\/users\/(\d+)\/(tweets|mentions)$/.exec(path);
    if (req.method === "GET" && userPosts) {
      const [, uid, what] = userPosts;
      const exclude = new Set((req.url.searchParams.get("exclude") ?? "").split(","));
      const rows = [...posts.values()].filter((p) => (what === "tweets" ? p.authorId === uid && !(exclude.has("replies") && p.inReplyToPostId) : p.authorId !== uid && (p.mentions.includes(uid!) || p.inReplyToUserId === uid)));
      return list(req, who, rows, [5, 100], null);
    }

    if (req.method === "GET" && path === "/2/tweets") {
      const ids = (req.url.searchParams.get("ids") ?? "").split(",").filter(Boolean);
      if (!ids.length || ids.length > 100) return problem(400, "invalid-request", "Invalid Request", "ids must hold 1 to 100 ids");
      const f = fields(req);
      if (!(f instanceof Set)) return f;
      const data: unknown[] = [];
      const errors: unknown[] = [];
      for (const id of ids) {
        const p = posts.get(id);
        if (!p || !visible(p, who)) {
          errors.push({ value: id, detail: `Could not find tweet with ids: [${id}].`, title: "Not Found Error", resource_type: "tweet", parameter: "ids", resource_id: id, type: "https://api.x.com/2/problems/resource-not-found" });
          continue;
        }
        const r = render(p, f, who);
        if (r instanceof Refused) return r.res;
        data.push(r);
      }
      return json(200, { ...(data.length ? { data } : {}), ...(errors.length ? { errors } : {}) });
    }

    const one = /^\/2\/tweets\/(\d+)$/.exec(path);
    if (req.method === "GET" && one) {
      const p = posts.get(one[1]!);
      if (!p || p.deleted) return problem(404, "resource-not-found", "Not Found Error", `Could not find tweet with id: [${one[1]}].`, { resource_type: "tweet" });
      if (!visible(p, who)) return json(200, { errors: [{ value: p.id, detail: `Sorry, you are not authorized to see the Tweet with id: [${p.id}].`, title: "Authorization Error", resource_type: "tweet", resource_id: p.id, type: "https://api.x.com/2/problems/not-authorized-for-resource" }] });
      const f = fields(req);
      if (!(f instanceof Set)) return f;
      const r = render(p, f, who);
      if (r instanceof Refused) return r.res;
      return json(200, { data: r });
    }

    return problem(404, "resource-not-found", "Not Found", `No route for ${req.method} ${path}`);
  }

  return emu;
}
