/**
 * Reddit OAuth API emulator for reads (search listings and the inbox). Built from Reddit's archived API and OAuth2
 * wiki pages (read 2026-12-19; Reddit's current reference could not be fetched, see
 * src/providers/reddit/adapter.ts). Only these behaviours are emulated:
 * - Bearer tokens on https://oauth.reddit.com (401 for an unknown token), scopes read and privatemessages
 *   (403 when the scope is missing).
 * - Listings {kind:"Listing", data:{after, before, children:[{kind, data}]}} with t3 posts, t1 comment replies and t4
 *   messages; `after` paging by fullname; sort=new; limit up to 100. (unconfirmed: current parameter names.)
 * - 60 requests per minute per token with X-Ratelimit-Used / -Remaining / -Reset (seconds to the end of the period),
 *   429 when exceeded.
 * - Every User-Agent is recorded so tests can check what was sent.
 * Posting is not emulated: the adapter never posts.
 */
import { bearer, json, type EmulatedRequest, type EmulatedResponse } from "./router";

export interface RedditPost {
  name: string;
  id: string;
  subreddit: string;
  title: string;
  selftext: string;
  author: string;
  score: number;
  num_comments: number;
  created_utc: number;
  permalink: string;
  url: string;
}

export interface RedditInboxItem {
  kind: "t1" | "t4";
  data: Record<string, unknown> & { name: string; created_utc: number };
}

export interface RedditEmulator {
  host: string;
  handle: (req: EmulatedRequest) => EmulatedResponse;
  /** token -> account name (null for an application-only token) and scopes */
  tokens: Map<string, { user: string | null; scopes: Set<string> }>;
  posts: RedditPost[];
  inbox: Map<string, RedditInboxItem[]>;
  userAgents: string[];
  rateLimit: { perMinute: number };
  seedPost(p: Partial<RedditPost> & { subreddit: string; title: string; created_utc: number }): RedditPost;
}

export function createRedditEmulator(opts: { now: () => Date; host?: string }): RedditEmulator {
  const host = opts.host ?? "reddit.emulator.local";
  const windows = new Map<string, { start: number; used: number }>();
  let seq = 1_000;

  const listing = <T>(children: T[], after: string | null) => ({ kind: "Listing", data: { after, before: null, dist: children.length, children } });
  const page = <T extends { data: { name: string } }>(list: T[], qp: URLSearchParams) => {
    const limit = Math.min(100, Math.max(1, Number(qp.get("limit") ?? 25) || 25));
    const after = qp.get("after");
    const start = after ? list.findIndex((x) => x.data.name === after) + 1 : 0;
    const slice = list.slice(start, start + limit);
    return listing(slice, start + limit < list.length && slice.length ? slice.at(-1)!.data.name : null);
  };

  const handle = (req: EmulatedRequest): EmulatedResponse => {
    emu.userAgents.push(req.headers.get("user-agent") ?? "");
    const t = bearer(req);
    const tok = t ? emu.tokens.get(t) : undefined;
    if (!tok) return json(401, { message: "Unauthorized", error: 401 });
    const nowS = opts.now().getTime() / 1000;
    const w = windows.get(t!) && nowS - windows.get(t!)!.start < 60 ? windows.get(t!)! : { start: Math.floor(nowS / 60) * 60, used: 0 };
    w.used++;
    windows.set(t!, w);
    const reset = String(Math.max(0, Math.ceil(w.start + 60 - nowS)));
    const rl = { "x-ratelimit-used": String(w.used), "x-ratelimit-remaining": String(Math.max(0, emu.rateLimit.perMinute - w.used)), "x-ratelimit-reset": reset };
    if (w.used > emu.rateLimit.perMinute) return json(429, { message: "Too Many Requests", error: 429 }, rl);
    const path = req.url.pathname;
    const qp = req.url.searchParams;

    const search = /^(?:\/r\/([A-Za-z0-9_+]+))?\/search$/.exec(path);
    if (search && req.method === "GET") {
      if (!tok.scopes.has("read")) return json(403, { message: "Forbidden", error: 403 }, rl);
      const q = (qp.get("q") ?? "").toLowerCase();
      const subs = search[1] && ["on", "true", "1"].includes(qp.get("restrict_sr") ?? "") ? search[1].toLowerCase().split("+") : null;
      const list = emu.posts
        .filter((p) => (p.title + " " + p.selftext).toLowerCase().includes(q))
        .filter((p) => !subs || subs.includes(p.subreddit.toLowerCase()))
        .sort((a, b) => b.created_utc - a.created_utc)
        .map((p) => ({ kind: "t3", data: { ...p, subreddit_name_prefixed: `r/${p.subreddit}` } }));
      return json(200, page(list, qp), rl);
    }

    if (path === "/message/inbox" && req.method === "GET") {
      if (!tok.user || !tok.scopes.has("privatemessages")) return json(403, { message: "Forbidden", error: 403 }, rl);
      const list = [...(emu.inbox.get(tok.user) ?? [])].sort((a, b) => b.data.created_utc - a.data.created_utc);
      return json(200, page(list, qp), rl);
    }
    return json(404, { message: "Not Found", error: 404 }, rl);
  };

  const emu: RedditEmulator = {
    host, handle, tokens: new Map(), posts: [], inbox: new Map(), userAgents: [], rateLimit: { perMinute: 60 },
    seedPost(p) {
      const id = (seq++).toString(36);
      const post: RedditPost = {
        name: `t3_${id}`, id, selftext: "", author: "someone", score: 1, num_comments: 0, permalink: `/r/${p.subreddit}/comments/${id}/post/`, url: `https://www.reddit.com/r/${p.subreddit}/comments/${id}/post/`, ...p,
      };
      emu.posts.push(post);
      return post;
    },
  };
  return emu;
}
