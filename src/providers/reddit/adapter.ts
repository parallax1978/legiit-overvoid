/**
 * Reddit adapter: listening (search) and inbound (inbox) reads; replies are disabled.
 *
 * Verification status (2026-12-19): Reddit's current developer pages could not be fetched (www.reddit.com/dev/api,
 * the Data API Terms and Responsible Builder Policy on redditinc.com, developers.reddit.com and the Reddit help
 * centre all refused the documentation fetcher). The only first-party pages read are Reddit's archived API and
 * OAuth2 wiki pages (github.com/reddit-archive, last updated 2017), which give the User-Agent rule, OAuth-only access
 * through https://oauth.reddit.com, the scopes, 60 requests per minute and the X-Ratelimit-* headers. Everything
 * else is marked `unconfirmed:` below.
 *
 * Because the current terms for automated posting could not be verified, `reddit.comments.reply` never calls
 * Reddit: execute returns setup_required with that reason, before any request. Reads are implemented against the
 * long-standing listing endpoints but their restriction is "unverified" until a person confirms the current Data
 * API terms for this use.
 *
 * User-Agent: Reddit asks for `<platform>:<app ID>:<version string> (by /u/<reddit username>)` and says "NEVER lie
 * about your user-agent". The username is a configured, non-personal value (the app's own Reddit account), passed in
 * params.uaUsername or to createRedditAdapter; no other identifying data is sent.
 */
import type { FailureInfo } from "../../core/recovery";
import { failureOf, missingCredential, okResponse, request, type HttpResult } from "../http";
import type { DiscoveryItem, ExecuteResult, OperationSpec, ProviderAdapter, ProviderContext, ReadResult, ReconcileResult, Restriction } from "../types";

const READ_AT = "2026-12-19";
export const SOURCES = {
  archivedApiWiki: "https://github.com/reddit-archive/reddit/wiki/API",
  archivedOAuth2Wiki: "https://github.com/reddit-archive/reddit/wiki/OAuth2",
} as const;
/** Current pages that could not be fetched on 2026-12-19 (listed so the handoff knows what to verify). */
export const UNREAD_SOURCES = {
  apiReference: "https://www.reddit.com/dev/api",
  dataApiTerms: "https://redditinc.com/policies/data-api-terms",
  developerPlatform: "https://developers.reddit.com/",
  helpCentre: "https://support.reddithelp.com/",
} as const;
const src = (url: string) => ({ url, readAt: READ_AT });

const HOST = "reddit";
const UA_NAME = /^[A-Za-z0-9_-]{3,20}$/;
/** Reddit's documented User-Agent form, built only from the configured app account name. */
export const userAgent = (username: string) => `server:legiit-overvoid:0.1 (by /u/${username})`;

const UNVERIFIED_NOTE = "Reddit's current Data API terms, Responsible Builder Policy and API reference could not be fetched on 2026-12-19; only the archived 2017 API and OAuth2 wiki pages were read.";
const R_READ: Restriction = {
  summary: `OAuth reads of public listings and the account's inbox. ${UNVERIFIED_NOTE} A person must confirm the current terms allow this use before it is enabled.`,
  automated: "unverified",
  conditions: [
    "OAuth only, through https://oauth.reddit.com; up to 60 requests per minute per OAuth client (archived figure).",
    "A unique, truthful User-Agent: <platform>:<app ID>:<version> (by /u/<reddit username>).",
    "Scopes: read (search), privatemessages (inbox).",
  ],
  sources: [src(SOURCES.archivedApiWiki), src(SOURCES.archivedOAuth2Wiki)],
};
const R_REPLY: Restriction = {
  summary: `Automated comment replies. ${UNVERIFIED_NOTE} Whether bots may post, and under what approval, is therefore unverified; execute stays behind setup_required and sends nothing.`,
  automated: "unverified",
  conditions: [
    "Execute refuses with setup_required until the current Reddit terms for automated posting are verified and the adapter is updated.",
    "Each subreddit's own rules are checked by the engine before any reply, in addition to Reddit's sitewide terms.",
    "Every reply is held for review A before it is sent.",
    "Scope submit; POST /api/comment with thing_id (archived API documentation; unconfirmed for today).",
  ],
  sources: [src(SOURCES.archivedApiWiki), src(SOURCES.archivedOAuth2Wiki)],
  alternative: "A person answers in Reddit by hand.",
};
const LIMIT = { note: "60 requests per minute per OAuth client (archived API wiki, 2017; current figure unverified). Headers X-Ratelimit-Used, X-Ratelimit-Remaining, X-Ratelimit-Reset (seconds to the end of the period).", source: src(SOURCES.archivedApiWiki) };

export const REDDIT_OPERATIONS: OperationSpec[] = [
  {
    id: "reddit.search.read", provider: "reddit", channel: "reddit", title: "Listen: search posts", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "discovery",
    restriction: R_READ,
    // unconfirmed: GET /search and /r/{subreddits}/search (q, restrict_sr, sort, limit, after) from the long-standing API reference, which could not be fetched.
    endpoint: { method: "GET", url: "https://oauth.reddit.com/search", docs: UNREAD_SOURCES.apiReference },
    limits: LIMIT,
  },
  {
    id: "reddit.comments.reply", provider: "reddit", channel: "reddit", title: "Reply to a comment or post (disabled: terms unverified)", spendEffect: "none", actionKinds: ["reply"], verification: "public_fetch", isRead: false,
    restriction: R_REPLY,
    // unconfirmed: POST /api/comment (thing_id, text).
    endpoint: { method: "POST", url: "https://oauth.reddit.com/api/comment", docs: UNREAD_SOURCES.apiReference },
    limits: LIMIT,
  },
  {
    id: "reddit.inbox.read", provider: "reddit", channel: "reddit", title: "Inbound replies and messages", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "inbound",
    restriction: R_READ,
    // unconfirmed: GET /message/inbox (limit, after).
    endpoint: { method: "GET", url: "https://oauth.reddit.com/message/inbox", docs: UNREAD_SOURCES.apiReference },
    limits: LIMIT,
  },
];

const POSTING_DISABLED: FailureInfo = { class: "setup_required", message: `Reddit replies are disabled: ${UNVERIFIED_NOTE} Verify the current terms for automated posting, then update the adapter.` };

function readFailure(ctx: ProviderContext, r: HttpResult): Error {
  const f = failureOf(ctx, r);
  return Object.assign(new Error(`reddit read failed: ${f.class}: ${f.message}`), { failure: f });
}
const setupError = (message: string) => Object.assign(new Error(`reddit read: ${message}`), { failure: { class: "setup_required", message } satisfies FailureInfo });

interface Thing { kind: string; data: Record<string, any> }
const num = (x: unknown) => (typeof x === "number" ? x : null);
const SUB = /^[A-Za-z0-9_]{2,21}$/;

function toItem(t: Thing): DiscoveryItem | null {
  const d = t.data ?? {};
  const created = num(d.created_utc);
  if (!d.name || created === null) return null;
  const observedAt = new Date(created * 1000).toISOString();
  if (t.kind === "t3") {
    return {
      externalId: String(d.name), observedAt, url: `https://www.reddit.com${d.permalink ?? ""}`, text: [d.title, d.selftext].filter((x) => typeof x === "string" && x).join("\n\n"), kind: "post", author: d.author ?? null,
      metrics: { score: num(d.score), comments: num(d.num_comments) },
      meta: { subreddit: d.subreddit ?? null, title: d.title ?? null, linkUrl: d.url ?? null, threadId: d.name },
    };
  }
  if (t.kind === "t1") {
    return {
      externalId: String(d.name), observedAt, url: `https://www.reddit.com${d.context ?? d.permalink ?? ""}`, text: String(d.body ?? ""), kind: "reply", author: d.author ?? null,
      meta: { subreddit: d.subreddit ?? null, parentId: d.parent_id ?? null, linkTitle: d.link_title ?? null, threadId: d.link_id ?? d.parent_id ?? null },
    };
  }
  if (t.kind === "t4") {
    return { externalId: String(d.name), observedAt, url: `https://www.reddit.com/message/messages/${d.id ?? ""}`, text: String(d.body ?? ""), kind: "message", author: d.author ?? null, meta: { subject: d.subject ?? null, threadId: d.first_message_name ?? d.name } };
  }
  return null;
}

export function createRedditAdapter(opts: { uaUsername?: string } = {}): ProviderAdapter {
  const ua = (params: Record<string, unknown>): string | null => {
    const name = String(params.uaUsername ?? opts.uaUsername ?? "");
    return UA_NAME.test(name) ? userAgent(name) : null;
  };

  async function listing(ctx: ProviderContext, token: string, agent: string, path: string, since: number, maxItems: number): Promise<{ items: DiscoveryItem[]; reads: number }> {
    const items: DiscoveryItem[] = [];
    let after: string | null = null;
    let reads = 0;
    for (let page = 0; page < 10; page++) {
      const r = await request(ctx, { hostKey: HOST, path: `${path}${after ? `&after=${encodeURIComponent(after)}` : ""}`, token, headers: { "user-agent": agent } });
      const ok = okResponse(r);
      if (!ok) {
        if (!items.length) throw readFailure(ctx, r);
        break;
      }
      const children = (ok.body?.data?.children ?? []) as Thing[];
      reads += children.length;
      let reachedCursor = false;
      for (const c of children) {
        const it = toItem(c);
        if (!it) continue;
        if (Date.parse(it.observedAt) / 1000 <= since) {
          reachedCursor = true;
          break;
        }
        items.push(it);
        if (items.length >= maxItems) break;
      }
      after = ok.body?.data?.after ?? null;
      if (reachedCursor || !after || items.length >= maxItems) break;
    }
    return { items, reads };
  }

  return {
    id: "reddit",
    hostKeys: [HOST],
    operations: REDDIT_OPERATIONS,

    async execute(_ctx, input): Promise<ExecuteResult> {
      if (input.operation === "reddit.comments.reply") return { outcome: "failed", failure: POSTING_DISABLED };
      return { outcome: "failed", failure: { class: "policy_denial", message: `unknown write operation ${input.operation}` } };
    },

    async reconcile(_ctx, input): Promise<ReconcileResult> {
      // Execute never sends anything, so there is nothing to find.
      return { state: "not_found", evidence: { reason: "Reddit replies are disabled; nothing was sent", operation: input.operation } };
    },

    async read(ctx, input): Promise<ReadResult> {
      const agent = ua(input.params);
      if (!agent) throw setupError("a configured Reddit account name for the User-Agent (params.uaUsername) is required");
      const since = Number((input.cursor as { since?: number }).since ?? 0);
      const maxItems = Math.max(1, Math.min(1_000, Math.floor(Number(input.params.maxItems ?? 100)) || 100));

      if (input.operation === "reddit.search.read") {
        const q = String(input.params.query ?? "").trim();
        if (!q) return { items: [], cursor: input.cursor, usage: { reads: 0 } };
        const token = (input.accountId ? await ctx.credential(input.accountId) : null) ?? (await ctx.credential("app:reddit"));
        if (!token) throw Object.assign(new Error("reddit read: no credential"), { failure: missingCredential(input.accountId ?? "app:reddit") });
        const subs = (Array.isArray(input.params.subreddits) ? input.params.subreddits : []).map((s) => String(s).replace(/^\/?r\//, "")).filter((s) => SUB.test(s));
        const base = subs.length ? `/r/${subs.join("+")}/search` : "/search";
        const path = `${base}?q=${encodeURIComponent(q.slice(0, 512))}${subs.length ? "&restrict_sr=on" : ""}&sort=new&limit=100&type=link`;
        const { items, reads } = await listing(ctx, token, agent, path, since, maxItems);
        const newest = items.reduce((m, i) => Math.max(m, Date.parse(i.observedAt) / 1000), since);
        return { items, cursor: { since: newest }, usage: { reads } };
      }

      if (input.operation === "reddit.inbox.read") {
        if (!input.accountId) throw Object.assign(new Error("reddit read: the inbox needs the account"), { failure: missingCredential(null) });
        const token = await ctx.credential(input.accountId);
        if (!token) throw Object.assign(new Error("reddit read: no credential"), { failure: missingCredential(input.accountId) });
        const { items, reads } = await listing(ctx, token, agent, "/message/inbox?limit=100", since, maxItems);
        const newest = items.reduce((m, i) => Math.max(m, Date.parse(i.observedAt) / 1000), since);
        return { items, cursor: { since: newest }, usage: { reads } };
      }
      throw new Error(`reddit: unknown read operation ${input.operation}`);
    },

    async probe(ctx, input) {
      if (input.operation === "reddit.comments.reply") return { ok: false, detail: `setup_required: ${POSTING_DISABLED.message}` };
      const agent = ua({});
      if (!agent) return { ok: false, detail: "setup_required: no Reddit account name configured for the User-Agent" };
      const token = (await ctx.credential(input.accountId)) ?? (await ctx.credential("app:reddit"));
      if (!token) return { ok: false, detail: "missing_credential" };
      // Read-only: one listing item.
      const path = input.operation === "reddit.inbox.read" ? "/message/inbox?limit=1" : "/search?q=freelance&sort=new&limit=1&type=link";
      const r = await request(ctx, { hostKey: HOST, path, token, headers: { "user-agent": agent } });
      if (okResponse(r)) return { ok: true, detail: "listing readable with this token" };
      const f = failureOf(ctx, r);
      return { ok: false, detail: `${f.class}: ${f.message}` };
    },
  };
}

/** Default instance: the User-Agent account name comes from each read's params.uaUsername. */
export const redditAdapter = createRedditAdapter();
