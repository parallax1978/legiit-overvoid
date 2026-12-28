/**
 * Contract tests: the real X adapter against the X emulator through the fetch router. The router's ledger is the
 * judge of what reached the provider, so a test can count external calls exactly.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createRouter, createXEmulator, type Router, type XEmulator } from "@overvoid/emulators";
import { xAdapter, X_OPERATIONS } from "@/providers/x";
import type { ProviderContext } from "@/providers/types";

const ME = "1000000001";
const OTHER = "1000000002";
const STRANGER = "1000000003";
const HOST = "x.emulator.local";

let now: Date;
let router: Router;
let x: XEmulator;
let creds: Record<string, string | null>;
let ctx: ProviderContext;

beforeEach(() => {
  now = new Date("2027-01-04T12:00:00Z");
  router = createRouter();
  x = createXEmulator({ now: () => now });
  router.register(HOST, x.handle);
  x.addUser({ id: ME, username: "legiit", followers: 5_000 });
  x.addUser({ id: OTHER, username: "agencyowner", followers: 300 });
  x.addUser({ id: STRANGER, username: "someone", followers: 40 });
  x.userTokens.set("user-token", ME);
  x.appTokens.add("app-token");
  creds = { "acct-x": "user-token", "app:x": "app-token" };
  ctx = { fetch: router.fetch, baseUrl: (k) => `https://${k}.emulator.local`, credential: async (id) => creds[id] ?? null, now: () => now };
});

const exec = (operation: string, payload: Record<string, unknown>, actionKey = "act-1") => xAdapter.execute(ctx, { operation, accountId: "acct-x", externalAccountId: ME, actionKey, payload });
const reconcile = (externalId: string | null, payload: Record<string, unknown>, actionKey = "act-1") => xAdapter.reconcile(ctx, { operation: "x.posts.create", accountId: "acct-x", externalAccountId: ME, actionKey, externalId, contentHash: "h", publicUrl: null, payload });

describe("X adapter: operation declarations", () => {
  it("tags every operation with spend effect, action kinds, restriction sources and documented endpoint", () => {
    for (const op of X_OPERATIONS) {
      expect(op.spendEffect).toBe("none");
      expect(op.restriction.sources.length).toBeGreaterThan(0);
      expect(op.endpoint.docs).toMatch(/^https:\/\/docs\.x\.com\//);
      expect(op.endpoint.url).toMatch(/^https:\/\/api\.x\.com\/2\//);
      if (!op.isRead) expect(op.actionKinds.length).toBeGreaterThan(0);
    }
    const reply = X_OPERATIONS.find((o) => o.id === "x.posts.reply")!;
    expect(reply.actionKinds).toEqual(["reply", "requested_item"]);
    expect(reply.restriction.conditions.join(" ")).toMatch(/engaged first/);
  });
});

describe("X adapter: publishing", () => {
  it("creates a post with exactly the text, an idempotency key and the user token, and verifies it by app-only lookup", async () => {
    const r = await exec("x.posts.create", { text: "How much should an SEO audit cost? https://legiit.com/categories/seo?ov_c=1" });
    expect(r.outcome).toBe("submitted");
    const posts = router.effects(HOST, "POST", "/2/tweets");
    expect(posts).toHaveLength(1);
    expect(posts[0]!.body).toEqual({ text: "How much should an SEO audit cost? https://legiit.com/categories/seo?ov_c=1" });
    const id = r.outcome === "submitted" ? r.externalId : "";
    const v = await reconcile(id, {});
    expect(v.state).toBe("verified");
    const lookup = router.ledger.at(-1)!;
    expect(lookup.path).toBe(`/2/tweets/${id}`);
  });

  it("a timeout after the post took effect is reported unknown, never resent, and reconciliation finds the one post", async () => {
    router.inject({ host: HOST, method: "POST", path: "/2/tweets", kind: "timeout_after_success" });
    const r = await exec("x.posts.create", { text: "A checklist for hiring a link builder" });
    expect(r.outcome).toBe("unknown");
    const v = await reconcile(null, { text: "A checklist for hiring a link builder" });
    expect(v.state).toBe("verified");
    expect(router.effects(HOST, "POST", "/2/tweets")).toHaveLength(1);
  });

  it("a 5xx on a write is unknown (it may have taken effect); not found afterwards stays not found", async () => {
    router.inject({ host: HOST, method: "POST", path: "/2/tweets", kind: "status", status: 503 });
    const r = await exec("x.posts.create", { text: "Post that never landed" });
    expect(r.outcome).toBe("unknown");
    const v = await reconcile(null, { text: "Post that never landed" });
    expect(v.state).toBe("not_found");
  });

  it("over-long text is a content defect from the provider, not a retry", async () => {
    const r = await exec("x.posts.create", { text: "a".repeat(281) });
    expect(r.outcome).toBe("failed");
    if (r.outcome === "failed") expect(r.failure.class).toBe("content_defect");
  });

  it("maps 429 with retry-after, 402 credits-depleted and 401 to their failure classes", async () => {
    router.inject({ host: HOST, method: "POST", path: "/2/tweets", kind: "status", status: 429, headers: { "retry-after": "42", "x-rate-limit-reset": String(Math.floor(now.getTime() / 1000) + 600) } });
    const a = await exec("x.posts.create", { text: "one" }, "k1");
    expect(a.outcome === "failed" && a.failure.class).toBe("rate_limited");
    expect(a.outcome === "failed" && a.failure.retryAfterSeconds).toBe(42);

    router.inject({ host: HOST, method: "POST", path: "/2/tweets", kind: "status", status: 402, body: { type: "https://api.x.com/2/problems/credits-depleted", title: "Credits depleted", detail: "No credits" } });
    const b = await exec("x.posts.create", { text: "two" }, "k2");
    expect(b.outcome === "failed" && b.failure.class).toBe("credits_exhausted");

    creds["acct-x"] = "revoked-token";
    const c = await exec("x.posts.create", { text: "three" }, "k3");
    expect(c.outcome === "failed" && c.failure.class).toBe("auth_expired");
    expect(router.effects(HOST, "POST")).toHaveLength(0);
  });

  it("a missing credential fails before any call", async () => {
    creds["acct-x"] = null;
    const r = await exec("x.posts.create", { text: "x" });
    expect(r.outcome === "failed" && r.failure.class).toBe("missing_credential");
    expect(router.ledger).toHaveLength(0);
  });

  it("the same action key replays the stored response (no second post)", async () => {
    const a = await exec("x.posts.create", { text: "Same post" }, "dup");
    const b = await exec("x.posts.create", { text: "Same post" }, "dup");
    expect(a.outcome === "submitted" && b.outcome === "submitted" && a.externalId === b.externalId).toBe(true);
    expect([...x.posts.values()].filter((p) => p.text === "Same post")).toHaveLength(1);
  });

  it("a post the public cannot see is delivered_not_public, never verified", async () => {
    x.privateAuthors.add(ME);
    const r = await exec("x.posts.create", { text: "Hidden" });
    const v = await reconcile(r.outcome === "submitted" ? r.externalId : null, {});
    expect(v.state).toBe("delivered_not_public");
  });

  it("without an app-only credential the post is confirmed but not verified", async () => {
    const r = await exec("x.posts.create", { text: "Unchecked" });
    creds["app:x"] = null;
    const v = await reconcile(r.outcome === "submitted" ? r.externalId : null, {});
    expect(v.state).toBe("submitted");
    // The reason names the token and where it is stored, so an action left unverified says what was missing.
    expect((v.evidence as { publicCheck?: string }).publicCheck).toMatch(/X app-only bearer token is stored \(Accounts → X → app-only bearer token\)/);
  });
});

describe("X adapter: replies follow X's engaged-first rule", () => {
  it("replies to a user who replied to the account", async () => {
    const mine = x.seedPost({ text: "Our post", authorId: ME });
    const theirs = x.seedPost({ text: "@legiit could you send the article?", authorId: OTHER, inReplyToUserId: ME, inReplyToPostId: mine.id, conversationId: mine.id, mentions: [ME] });
    const r = await exec("x.posts.reply", { text: "Here it is: https://legiit.com/blog/x", inReplyTo: theirs.id });
    expect(r.outcome).toBe("submitted");
    const sent = router.effects(HOST, "POST", "/2/tweets");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toEqual({ text: "Here it is: https://legiit.com/blog/x", reply: { in_reply_to_tweet_id: theirs.id } });
  });

  it("refuses to reply to someone who never engaged with the account (no call to create)", async () => {
    const stranger = x.seedPost({ text: "anyone know a good SEO freelancer", authorId: STRANGER });
    const r = await exec("x.posts.reply", { text: "Try Legiit", inReplyTo: stranger.id });
    expect(r.outcome === "failed" && r.failure.class).toBe("policy_denial");
    expect(router.effects(HOST, "POST")).toHaveLength(0);
  });

  it("refuses a reply without a target id", async () => {
    const r = await exec("x.posts.reply", { text: "Hello" });
    expect(r.outcome === "failed" && r.failure.class).toBe("policy_denial");
    expect(router.ledger).toHaveLength(0);
  });
});

describe("X adapter: reads", () => {
  it("recent search pages through results, maps authors and advances since_id", async () => {
    for (let i = 0; i < 120; i++) x.seedPost({ text: `need an seo audit for my store ${i}`, authorId: OTHER, metrics: { like_count: i, reply_count: 1, retweet_count: 0, quote_count: 0, bookmark_count: 0, impression_count: 100 + i } });
    x.seedPost({ text: "unrelated", authorId: OTHER });
    const r = await xAdapter.read!(ctx, { operation: "x.search.recent", accountId: "acct-x", externalAccountId: ME, cursor: {}, params: { query: "seo audit", maxItems: 110 } });
    expect(r.items).toHaveLength(110);
    const first = r.items[0] as any;
    expect(first.author).toBe("agencyowner");
    expect(first.url).toBe(`https://x.com/agencyowner/status/${first.externalId}`);
    expect(first.metrics.authorFollowers).toBe(300);
    expect(first.metrics.likes).toBe(119);
    const sinceId = (r.cursor as any).since_id;
    expect(sinceId).toBe(first.externalId);
    expect(router.ledger.filter((e) => e.path === "/2/tweets/search/recent")).toHaveLength(2);
    expect(router.ledger[0]!.query["post.fields"]).toContain("public_metrics");

    x.seedPost({ text: "another seo audit question", authorId: STRANGER });
    const again = await xAdapter.read!(ctx, { operation: "x.search.recent", accountId: "acct-x", externalAccountId: ME, cursor: r.cursor, params: { query: "seo audit", maxItems: 20 } });
    expect(again.items.map((i: any) => i.text)).toEqual(["another seo audit question"]);
  });

  it("falls back to the older fields parameter name if the API rejects the spec name", async () => {
    x.fieldsParam = "tweet.fields";
    x.seedPost({ text: "seo audit help", authorId: OTHER });
    const r = await xAdapter.read!(ctx, { operation: "x.search.recent", accountId: "acct-x", externalAccountId: ME, cursor: {}, params: { query: "seo audit" } });
    expect(r.items).toHaveLength(1);
  });

  it("mentions read returns only posts that mention or answer the account, with thread ids", async () => {
    const mine = x.seedPost({ text: "Our post", authorId: ME });
    x.seedPost({ text: "@legiit thanks", authorId: OTHER, mentions: [ME], inReplyToUserId: ME, inReplyToPostId: mine.id, conversationId: mine.id });
    x.seedPost({ text: "not about us", authorId: STRANGER });
    const r = await xAdapter.read!(ctx, { operation: "x.mentions.read", accountId: "acct-x", externalAccountId: ME, cursor: {}, params: {} });
    expect(r.items).toHaveLength(1);
    expect((r.items[0] as any).meta.threadId).toBe(mine.id);
    expect((r.items[0] as any).author).toBe("agencyowner");
  });

  it("says of each mention whether it is said to the account, not only that it holds its name (D-118)", async () => {
    const mine = x.seedPost({ text: "Our post", authorId: ME });
    x.seedPost({ text: "@legiit can you do a logo by Friday?", authorId: OTHER, mentions: [ME], inReplyToUserId: ME, inReplyToPostId: mine.id });
    x.seedPost({ text: "@someone @legiit that makes sense, a lot of people miss it", authorId: OTHER, mentions: [ME], inReplyToUserId: STRANGER, inReplyToPostId: "77" });
    x.seedPost({ text: "Go check your opening hours today with @legiit", authorId: STRANGER, mentions: [ME] });
    const r = await xAdapter.read!(ctx, { operation: "x.mentions.read", accountId: "acct-x", externalAccountId: ME, cursor: {}, params: {} });
    expect(Object.fromEntries(r.items.map((i: any) => [i.text.slice(0, 12), i.meta.forAccount]))).toEqual({ "@legiit can ": true, "@someone @le": false, "Go check you": false });
  });

  it("a first mentions read starts at the time it is given, so older mentions are not asked for (D-102)", async () => {
    x.seedPost({ text: "@legiit a question from long ago", authorId: OTHER, mentions: [ME], createdAt: "2025-03-01T10:00:00.000Z" });
    const fresh = x.seedPost({ text: "@legiit a question from today", authorId: OTHER, mentions: [ME] });
    const r = await xAdapter.read!(ctx, { operation: "x.mentions.read", accountId: "acct-x", externalAccountId: ME, cursor: {}, params: { since: "2027-01-01T00:00:00.000Z" } });
    expect(r.items.map((i) => (i as any).externalId)).toEqual([fresh.id]);
    expect(r.cursor).toEqual({ since_id: fresh.id });
  });

  it("history read uses the account's own posts without replies", async () => {
    x.seedPost({ text: "p1", authorId: ME, createdAt: "2026-12-20T00:00:00Z" });
    x.seedPost({ text: "reply", authorId: ME, inReplyToPostId: "1", inReplyToUserId: OTHER });
    const r = await xAdapter.read!(ctx, { operation: "x.users.posts", accountId: "acct-x", externalAccountId: ME, cursor: {}, params: { since: "2026-11-05T00:00:00Z" } });
    expect(r.items.map((i: any) => i.text)).toEqual(["p1"]);
  });

  it("a read failure throws with its failure class", async () => {
    router.inject({ host: HOST, path: "/2/tweets/search/recent", kind: "status", status: 503 });
    await expect(xAdapter.read!(ctx, { operation: "x.search.recent", accountId: "acct-x", externalAccountId: ME, cursor: {}, params: { query: "seo" } })).rejects.toMatchObject({ failure: { class: "transient" } });
  });
});

describe("X adapter: metrics", () => {
  it("reads public and owner-only metrics; unknown metrics are null, never zero", async () => {
    const p = x.seedPost({ text: "ours", authorId: ME, metrics: { like_count: 3, reply_count: 2, retweet_count: 1, quote_count: 0, bookmark_count: 1, impression_count: 400 }, nonPublic: { url_link_clicks: 7, user_profile_clicks: 1, engagements: 15 } });
    const m = await xAdapter.metrics!(ctx, { operation: "x.posts.create", accountId: "acct-x", externalAccountId: ME, externalIds: [p.id, "999"] });
    const get = (id: string, metric: string) => m.items.find((i) => i.externalId === id && i.metric === metric)?.value;
    expect(get(p.id, "impressions")).toBe(400);
    expect(get(p.id, "engagements")).toBe(15);
    expect(get(p.id, "clicks")).toBe(7);
    expect(get("999", "impressions")).toBeNull();
    // The read is the documented post lookup operation, with the owner-only metric fields.
    const spec = X_OPERATIONS.find((o) => o.id === "x.posts.lookup")!;
    expect(spec.readKind).toBe("metrics");
    const lookup = router.ledger.find((e) => e.method === spec.endpoint.method && e.path === "/2/tweets");
    expect(lookup?.query.ids).toContain(p.id);
  });

  it("falls back to public metrics for a post older than 30 days", async () => {
    const p = x.seedPost({ text: "old", authorId: ME, createdAt: "2026-11-01T00:00:00Z", metrics: { like_count: 1, reply_count: 1, retweet_count: 1, quote_count: 1, bookmark_count: 1, impression_count: 50 } });
    const m = await xAdapter.metrics!(ctx, { operation: "x.posts.create", accountId: "acct-x", externalAccountId: ME, externalIds: [p.id] });
    const get = (metric: string) => m.items.find((i) => i.metric === metric)?.value;
    expect(get("engagements")).toBe(5);
    expect(get("clicks")).toBeNull();
  });
});

describe("X adapter: probe", () => {
  it("is read-only", async () => {
    const r = await xAdapter.probe!(ctx, { operation: "x.posts.create", accountId: "acct-x", externalAccountId: ME });
    expect(r.ok).toBe(true);
    expect(router.ledger.every((e) => e.method === "GET")).toBe(true);
  });
});

describe("X adapter: pay-per-use credit balance", () => {
  it("reads the payer's total balance in USD with the app credential, and nothing without one", async () => {
    x.credits = { prepaid: 41.255, free: 5 };
    expect(await xAdapter.balance!(ctx)).toEqual({ amountMinor: 4626, currency: "USD", detail: "X API pay-per-use credits (GET /2/usage/credits, data.total_balance)" });
    // An overdrawn prepaid bucket: X clamps the spendable total at zero.
    x.credits = { prepaid: -3, free: 1 };
    expect((await xAdapter.balance!(ctx))!.amountMinor).toBe(0);
    creds["app:x"] = null;
    expect(await xAdapter.balance!(ctx)).toBeNull();
  });
});
