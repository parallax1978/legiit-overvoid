/**
 * Contract tests: the real Reddit adapter against the Reddit emulator through the fetch router. Replies are
 * disabled (current terms unverified), so the write tests prove that nothing reaches Reddit.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../../packages/emulators/src/router";
import { createRedditEmulator, type RedditEmulator } from "../../../packages/emulators/src/reddit";
import { createRedditAdapter, HOSTS, REDDIT_OPERATIONS, redditAdapter, redditUserAgent } from "@/providers/reddit";
import type { ProviderContext } from "@/providers/types";

const HOST = "reddit.emulator.local";
const UA_NAME = "overvoid_app";

let now: Date;
let router: Router;
let rd: RedditEmulator;
let creds: Record<string, string | null>;
let ctx: ProviderContext;
const t = (iso: string) => Date.parse(iso) / 1000;

beforeEach(() => {
  now = new Date("2027-01-04T12:00:00Z");
  router = createRouter();
  rd = createRedditEmulator({ now: () => now });
  router.register(HOST, rd.handle);
  rd.tokens.set("made-up-app-token", { user: null, scopes: new Set(["read"]) });
  rd.tokens.set("made-up-user-token", { user: "testbrand", scopes: new Set(["read", "privatemessages", "identity"]) });
  creds = { "app:reddit": "made-up-app-token", "acct-rd": "made-up-user-token" };
  ctx = { fetch: router.fetch, baseUrl: (k) => `https://${k}.emulator.local`, credential: async (id) => creds[id] ?? null, now: () => now };
});

const search = (params: Record<string, unknown>, cursor: Record<string, unknown> = {}) => redditAdapter.read!(ctx, { operation: "reddit.search.read", accountId: null, externalAccountId: null, cursor, params: { uaUsername: UA_NAME, ...params } });

describe("Reddit adapter: operation declarations", () => {
  it("marks everything unverified and keeps replies behind setup_required", () => {
    expect(HOSTS).toEqual({ reddit: "https://oauth.reddit.com" });
    for (const op of REDDIT_OPERATIONS) {
      expect(op).toMatchObject({ channel: "reddit", spendEffect: "none" });
      expect(op.restriction.automated).toBe("unverified");
      expect(op.restriction.sources.every((s) => s.readAt === "2026-12-19" && s.url.startsWith("https://github.com/reddit-archive/"))).toBe(true);
      expect(op.endpoint.url).toMatch(/^https:\/\/oauth\.reddit\.com\//);
    }
    const reply = REDDIT_OPERATIONS.find((o) => o.id === "reddit.comments.reply")!;
    expect(reply.actionKinds).toEqual(["reply"]);
    expect(reply.restriction.conditions.join(" ")).toMatch(/subreddit's own rules are checked by the engine/);
    expect(REDDIT_OPERATIONS.find((o) => o.id === "reddit.search.read")!.readKind).toBe("discovery");
    expect(REDDIT_OPERATIONS.find((o) => o.id === "reddit.inbox.read")!.readKind).toBe("inbound");
  });
});

describe("Reddit adapter: replies are disabled", () => {
  it("execute returns setup_required and sends nothing; reconcile finds nothing; probe makes no call", async () => {
    const r = await redditAdapter.execute(ctx, { operation: "reddit.comments.reply", accountId: "acct-rd", externalAccountId: "testbrand", actionKey: "a", payload: { inReplyTo: "t1_abc", text: "Thanks!" } });
    expect(r.outcome === "failed" && r.failure.class).toBe("setup_required");
    expect(r.outcome === "failed" && r.failure.message).toMatch(/could not be fetched/);
    expect((await redditAdapter.reconcile(ctx, { operation: "reddit.comments.reply", accountId: "acct-rd", externalAccountId: "testbrand", actionKey: "a", externalId: null, contentHash: "h", publicUrl: null, payload: {} })).state).toBe("not_found");
    expect((await redditAdapter.probe!(ctx, { operation: "reddit.comments.reply", accountId: "acct-rd", externalAccountId: "testbrand" })).ok).toBe(false);
    expect(router.ledger).toHaveLength(0);
  });
});

describe("Reddit adapter: listening", () => {
  it("searches within subreddits with the documented User-Agent and maps items", async () => {
    rd.seedPost({ subreddit: "smallbusiness", title: "Where do you hire a logo designer?", selftext: "Budget is small", author: "owner42", score: 12, num_comments: 7, created_utc: t("2027-01-04T10:00:00Z") });
    rd.seedPost({ subreddit: "graphic_design", title: "logo designer portfolio tips", created_utc: t("2027-01-04T11:00:00Z") });
    rd.seedPost({ subreddit: "cooking", title: "logo designer cake", created_utc: t("2027-01-04T11:30:00Z") });
    const r = await search({ query: "logo designer", subreddits: ["smallbusiness", "r/graphic_design"] });
    expect(r.items.map((i: any) => i.meta.subreddit)).toEqual(["graphic_design", "smallbusiness"]);
    const item = r.items[1] as any;
    expect(item).toMatchObject({ kind: "post", author: "owner42", metrics: { score: 12, comments: 7 } });
    expect(item.url).toMatch(/^https:\/\/www\.reddit\.com\/r\/smallbusiness\/comments\//);
    expect(item.externalId).toMatch(/^t3_/);
    const q = router.ledger[0]!;
    expect(q.path).toBe("/r/smallbusiness+graphic_design/search");
    expect(q.query).toMatchObject({ q: "logo designer", restrict_sr: "on", sort: "new", limit: "100" });
    expect(rd.userAgents).toEqual([redditUserAgent(UA_NAME)]);
    expect(redditUserAgent(UA_NAME)).toBe("server:legiit-overvoid:0.1 (by /u/overvoid_app)");
    expect(r.cursor.since).toBe(t("2027-01-04T11:00:00Z"));
  });

  it("searches site-wide with an app token, pages with after, and stops at the cursor", async () => {
    for (let i = 0; i < 150; i++) rd.seedPost({ subreddit: "freelance", title: `need seo help ${i}`, created_utc: t("2027-01-03T00:00:00Z") + i * 60 });
    const first = await search({ query: "seo help", maxItems: 1000 });
    expect(first.items).toHaveLength(150);
    expect(router.ledger.map((e) => e.path)).toEqual(["/search", "/search"]);
    expect(router.ledger[1]!.query.after).toMatch(/^t3_/);
    rd.seedPost({ subreddit: "freelance", title: "need seo help again", created_utc: t("2027-01-04T11:59:00Z") });
    const second = await search({ query: "seo help" }, first.cursor);
    expect(second.items.map((i: any) => i.text)).toEqual(["need seo help again"]);
  });

  it("reports missing counts as null", async () => {
    const p = rd.seedPost({ subreddit: "freelance", title: "seo question", created_utc: t("2027-01-04T09:00:00Z") });
    delete (p as any).num_comments;
    const r = await search({ query: "seo question" });
    expect((r.items[0] as any).metrics).toEqual({ score: 1, comments: null });
  });

  it("requires a configured User-Agent name and a credential, with no call", async () => {
    await expect(redditAdapter.read!(ctx, { operation: "reddit.search.read", accountId: null, externalAccountId: null, cursor: {}, params: { query: "seo" } })).rejects.toMatchObject({ failure: { class: "setup_required" } });
    creds = {};
    await expect(search({ query: "seo" })).rejects.toMatchObject({ failure: { class: "missing_credential" } });
    expect(router.ledger).toHaveLength(0);
  });

  it("maps 429 with X-Ratelimit-Reset and 401", async () => {
    rd.rateLimit.perMinute = 0;
    now = new Date("2027-01-04T12:00:15Z");
    await expect(search({ query: "seo" })).rejects.toMatchObject({ failure: { class: "rate_limited", retryAfterSeconds: 45 } });
    rd.rateLimit.perMinute = 60;
    creds["app:reddit"] = "made-up-expired";
    await expect(search({ query: "seo" })).rejects.toMatchObject({ failure: { class: "auth_expired" } });
  });
});

describe("Reddit adapter: inbox", () => {
  it("reads comment replies and messages with the user token and moves the cursor", async () => {
    rd.inbox.set("testbrand", [
      { kind: "t1", data: { name: "t1_aa", id: "aa", body: "Thanks for the tip", author: "owner42", subreddit: "smallbusiness", context: "/r/smallbusiness/comments/x/y/aa/?context=3", parent_id: "t1_zz", link_id: "t3_x", created_utc: t("2027-01-04T10:00:00Z") } },
      { kind: "t4", data: { name: "t4_bb", id: "bb", subject: "question", body: "Do you have a list?", author: "someone", created_utc: t("2027-01-04T11:00:00Z") } },
    ]);
    const read = (cursor: Record<string, unknown>) => redditAdapter.read!(ctx, { operation: "reddit.inbox.read", accountId: "acct-rd", externalAccountId: "testbrand", cursor, params: { uaUsername: UA_NAME } });
    const first = await read({});
    expect(first.items.map((i: any) => [i.kind, i.externalId])).toEqual([["message", "t4_bb"], ["reply", "t1_aa"]]);
    expect((first.items[1] as any).url).toBe("https://www.reddit.com/r/smallbusiness/comments/x/y/aa/?context=3");
    const second = await read(first.cursor);
    expect(second.items).toHaveLength(0);
    expect(router.ledger.every((e) => e.method === "GET")).toBe(true);
  });
});

describe("Reddit adapter: probe", () => {
  it("reads one listing item with a configured adapter and never writes", async () => {
    const configured = createRedditAdapter({ uaUsername: UA_NAME });
    expect((await configured.probe!(ctx, { operation: "reddit.search.read", accountId: "acct-rd", externalAccountId: "testbrand" })).ok).toBe(true);
    expect((await redditAdapter.probe!(ctx, { operation: "reddit.search.read", accountId: "acct-rd", externalAccountId: "testbrand" })).ok).toBe(false);
    expect(router.ledger).toHaveLength(1);
    expect(router.ledger[0]!.method).toBe("GET");
  });
});
