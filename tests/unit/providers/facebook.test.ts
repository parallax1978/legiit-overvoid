/**
 * Contract tests: the real Facebook Page adapter against the Facebook Graph emulator through the fetch router.
 * The router's ledger is the judge of what reached the provider.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../../packages/emulators/src/router";
import { createFacebookEmulator, type FacebookEmulator } from "../../../packages/emulators/src/facebook";
import { facebookAdapter, FACEBOOK_OPERATIONS, FACEBOOK_GROUPS_RESTRICTION, HOSTS } from "@/providers/facebook";
import { graphRefine, graphUsageResetSeconds } from "@/providers/facebook/adapter";
import type { DiscoveryItem, ProviderContext } from "@/providers/types";

const PAGE = "1100000000001";
const OTHER_PAGE = "1100000000002";
const HOST = "graph.emulator.local";

let now: Date;
let router: Router;
let fb: FacebookEmulator;
let creds: Record<string, string | null>;
let ctx: ProviderContext;

beforeEach(() => {
  now = new Date("2027-01-04T12:00:00Z");
  router = createRouter();
  fb = createFacebookEmulator({ now: () => now });
  router.register(HOST, fb.handle);
  fb.addPage({ id: PAGE, name: "Test Marketplace", followers: 2_000 });
  fb.addPage({ id: OTHER_PAGE, name: "Other Page", followers: 10 });
  fb.pageTokens.set("page-token", PAGE);
  fb.appTokens.add("app-token");
  creds = { "acct-fb": "page-token", "app:facebook": "app-token" };
  ctx = { fetch: router.fetch, baseUrl: (k) => `https://${k}.emulator.local`, credential: async (id) => creds[id] ?? null, now: () => now };
});

const exec = (operation: string, payload: Record<string, unknown>, actionKey = "act-1") => facebookAdapter.execute(ctx, { operation, accountId: "acct-fb", externalAccountId: PAGE, actionKey, payload });
const reconcile = (operation: string, externalId: string | null, payload: Record<string, unknown>) => facebookAdapter.reconcile(ctx, { operation, accountId: "acct-fb", externalAccountId: PAGE, actionKey: "act-1", externalId, contentHash: "h", publicUrl: null, payload });
const read = async (input: Parameters<NonNullable<typeof facebookAdapter.read>>[1]) => {
  const r = await facebookAdapter.read!(ctx, input);
  return { ...r, items: r.items as DiscoveryItem[] };
};
const later = (ms: number) => (now = new Date(now.getTime() + ms));

describe("Facebook adapter: operation declarations", () => {
  it("tags every operation with spend effect, action kinds, verification, restriction sources and documented endpoint", () => {
    expect(HOSTS.graph).toBe("https://graph.facebook.com/v27.0");
    for (const op of FACEBOOK_OPERATIONS) {
      expect(op.provider).toBe("facebook");
      expect(op.channel).toBe("facebook");
      expect(op.spendEffect).toBe("none");
      expect(op.restriction.sources.length).toBeGreaterThan(0);
      expect(op.restriction.sources.every((s) => s.readAt === "2026-12-19" && s.url.startsWith("https://developers.facebook.com/"))).toBe(true);
      expect(op.endpoint.url).toMatch(/^https:\/\/graph\.facebook\.com\/v27\.0\//);
      expect(op.endpoint.docs).toMatch(/^https:\/\/developers\.facebook\.com\//);
      if (op.isRead) {
        expect(op.actionKinds).toEqual([]);
        expect(op.verification).toBe("none");
        expect(op.readKind).toBeDefined();
      } else {
        expect(op.actionKinds.length).toBeGreaterThan(0);
        expect(op.verification).toBe("provider_read");
      }
    }
    const byId = Object.fromEntries(FACEBOOK_OPERATIONS.map((o) => [o.id, o]));
    expect(byId["facebook.page.posts.create"]!.actionKinds).toEqual(["original"]);
    expect(byId["facebook.page.comments.reply"]!.actionKinds).toEqual(["reply", "requested_item"]);
    expect(byId["facebook.page.comments.read"]!.readKind).toBe("inbound");
    expect(byId["facebook.page.posts.history"]!.readKind).toBe("history");
    expect(byId["facebook.page.posts.create"]!.restriction.conditions.join(" ")).toMatch(/pages_manage_posts/);
    expect(FACEBOOK_GROUPS_RESTRICTION.automated).toBe("not_allowed");
  });
});

describe("Facebook adapter: publishing", () => {
  it("publishes a feed post with exactly the message, link and published=true, and verifies it with the app token", async () => {
    const r = await exec("facebook.page.posts.create", { text: "How to brief a logo designer", link: "https://legiit.com/categories/logo-design?ov_c=7" });
    expect(r.outcome).toBe("submitted");
    const posts = router.effects(HOST, "POST");
    expect(posts).toHaveLength(1);
    expect(posts[0]!.path).toBe(`/${PAGE}/feed`);
    expect(posts[0]!.body).toEqual({ message: "How to brief a logo designer", link: "https://legiit.com/categories/logo-design?ov_c=7", published: "true" });
    const id = r.outcome === "submitted" ? r.externalId : "";
    expect(r.outcome === "submitted" && r.publicUrl).toBe(`https://www.facebook.com/${id}`);
    const v = await reconcile("facebook.page.posts.create", id, {});
    expect(v.state).toBe("verified");
    if (v.state === "verified") expect(v.publicUrl).toBe(`https://www.facebook.com/${id}`);
    const publicRead = router.ledger.at(-1)!;
    expect(publicRead.path).toBe(`/${id}`);
  });

  it("publishes a photo post through /photos with caption and returns the Page post id", async () => {
    const r = await exec("facebook.page.posts.create", { text: "Our new guide", media: [{ url: "https://cdn.example.com/guide.jpg" }] });
    expect(r.outcome).toBe("submitted");
    const sent = router.effects(HOST, "POST");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.path).toBe(`/${PAGE}/photos`);
    expect(sent[0]!.body).toEqual({ url: "https://cdn.example.com/guide.jpg", caption: "Our new guide", published: "true" });
    expect(r.outcome === "submitted" && r.externalId.startsWith(`${PAGE}_`)).toBe(true);
  });

  it("a timeout after the post took effect is unknown, never resent, and reconciliation finds the one post by exact message", async () => {
    router.inject({ host: HOST, method: "POST", path: `/${PAGE}/feed`, kind: "timeout_after_success" });
    const r = await exec("facebook.page.posts.create", { text: "Five questions to ask a web developer" });
    expect(r.outcome).toBe("unknown");
    const v = await reconcile("facebook.page.posts.create", null, { text: "Five questions to ask a web developer" });
    expect(v.state).toBe("verified");
    expect(router.effects(HOST, "POST", `/${PAGE}/feed`)).toHaveLength(1);
  });

  it("a 5xx on a write is unknown; when nothing landed, reconciliation reports not_found", async () => {
    router.inject({ host: HOST, method: "POST", path: `/${PAGE}/feed`, kind: "status", status: 500, body: { error: { message: "An unknown error has occurred.", type: "OAuthException", code: 1 } } });
    const r = await exec("facebook.page.posts.create", { text: "Never landed" });
    expect(r.outcome).toBe("unknown");
    const v = await reconcile("facebook.page.posts.create", null, { text: "Never landed" });
    expect(v.state).toBe("not_found");
    expect(router.effects(HOST, "POST")).toHaveLength(0);
  });

  it("a post created while the app is in Development mode is delivered_not_public, never verified", async () => {
    fb.developmentMode = true;
    const r = await exec("facebook.page.posts.create", { text: "Seen by app roles only" });
    expect(r.outcome).toBe("submitted");
    const v = await reconcile("facebook.page.posts.create", r.outcome === "submitted" ? r.externalId : null, {});
    expect(v.state).toBe("delivered_not_public");
    // Once the app is Live, the same post is visible to non-role viewers.
    fb.developmentMode = false;
    const v2 = await reconcile("facebook.page.posts.create", r.outcome === "submitted" ? r.externalId : null, {});
    expect(v2.state).toBe("verified");
  });

  it("an unpublished or non-public post is delivered_not_public from the owner read alone", async () => {
    const p = fb.seedPost({ pageId: PAGE, message: "Restricted audience", privacy: "SELF" });
    const v = await reconcile("facebook.page.posts.create", p.id, {});
    expect(v.state).toBe("delivered_not_public");
  });

  it("without an app access token, or when the app token lacks access, the post is confirmed but not verified", async () => {
    const r = await exec("facebook.page.posts.create", { text: "Unchecked" });
    const id = r.outcome === "submitted" ? r.externalId : null;
    creds["app:facebook"] = null;
    expect((await reconcile("facebook.page.posts.create", id, {})).state).toBe("submitted");
    creds["app:facebook"] = "app-token";
    fb.appTokenLacksAccess = true;
    expect((await reconcile("facebook.page.posts.create", id, {})).state).toBe("submitted");
  });

  it("a missing credential fails before any call", async () => {
    creds["acct-fb"] = null;
    const r = await exec("facebook.page.posts.create", { text: "x" });
    expect(r.outcome === "failed" && r.failure.class).toBe("missing_credential");
    expect(router.ledger).toHaveLength(0);
  });

  it("refuses empty content and a photo with a separate link before any call", async () => {
    const a = await exec("facebook.page.posts.create", { text: "  " });
    expect(a.outcome === "failed" && a.failure.class).toBe("content_defect");
    const b = await exec("facebook.page.posts.create", { text: "x", link: "https://legiit.com", media: [{ url: "https://cdn.example.com/a.jpg" }] });
    expect(b.outcome === "failed" && b.failure.class).toBe("content_defect");
    expect(router.ledger).toHaveLength(0);
  });

  it("maps Graph errors: 190 -> auth_expired, 200 -> setup_required, 506 -> content_defect, 80001 -> rate_limited with the BUC regain time", async () => {
    creds["acct-fb"] = "revoked-token";
    const a = await exec("facebook.page.posts.create", { text: "one" });
    expect(a.outcome === "failed" && a.failure.class).toBe("auth_expired");

    creds["acct-fb"] = "page-token";
    fb.tokensWithoutPublish.add("page-token");
    const b = await exec("facebook.page.posts.create", { text: "two" });
    expect(b.outcome === "failed" && b.failure.class).toBe("setup_required");
    fb.tokensWithoutPublish.clear();

    await exec("facebook.page.posts.create", { text: "same text" });
    const c = await exec("facebook.page.posts.create", { text: "same text" });
    expect(c.outcome === "failed" && c.failure.class).toBe("content_defect");

    fb.bucCallsLeft = 0;
    fb.bucRegainMinutes = 17;
    const d = await exec("facebook.page.posts.create", { text: "three" });
    expect(d.outcome === "failed" && d.failure.class).toBe("rate_limited");
    expect(d.outcome === "failed" && d.failure.retryAfterSeconds).toBe(17 * 60);
    expect(router.effects(HOST, "POST")).toHaveLength(1);
  });

  it("maps an HTTP 429 with retry-after and a bare HTTP 401 to their classes", async () => {
    router.inject({ host: HOST, method: "POST", path: `/${PAGE}/feed`, kind: "status", status: 429, headers: { "retry-after": "90" }, body: { error: { message: "(#4) Application request limit reached", type: "OAuthException", code: 4 } } });
    const a = await exec("facebook.page.posts.create", { text: "a" });
    expect(a.outcome === "failed" && a.failure.class).toBe("rate_limited");
    expect(a.outcome === "failed" && a.failure.retryAfterSeconds).toBe(90);
    router.inject({ host: HOST, method: "POST", path: `/${PAGE}/feed`, kind: "status", status: 401, body: "unauthorized" });
    const b = await exec("facebook.page.posts.create", { text: "b" });
    expect(b.outcome === "failed" && b.failure.class).toBe("auth_expired");
  });

  it("graph helpers: X-Business-Use-Case-Usage takes the longest wait; X-App-Usage sets none; 4/17/32/613 are rate limits; 10 is setup", () => {
    const h = new Headers({ "x-business-use-case-usage": JSON.stringify({ a: [{ estimated_time_to_regain_access: 3 }], b: [{ estimated_time_to_regain_access: 9 }] }), "x-app-usage": JSON.stringify({ call_count: 100 }) });
    expect(graphUsageResetSeconds(h)).toBe(540);
    expect(graphUsageResetSeconds(new Headers({ "x-app-usage": JSON.stringify({ call_count: 100 }) }))).toBeNull();
    for (const code of [4, 17, 32, 613]) expect(graphRefine(400, { error: { code } })?.class).toBe("rate_limited");
    expect(graphRefine(403, { error: { code: 10 } })?.class).toBe("setup_required");
    expect(graphRefine(400, { error: { code: 368 } })?.class).toBe("hard_refusal");
    expect(graphRefine(400, { error: { code: 100, error_subcode: 33 } })?.class).toBe("not_found");
  });
});

describe("Facebook adapter: comment replies", () => {
  it("replies to a comment with exactly the message and verifies the reply", async () => {
    const post = fb.seedPost({ pageId: PAGE, message: "Our post" });
    const c = fb.seedComment({ postId: post.id, message: "Can you send the pricing guide?", fromId: "2200000000001", fromName: "A Buyer" });
    const r = await exec("facebook.page.comments.reply", { text: "Here it is: https://legiit.com/blog/pricing", inReplyTo: c.id });
    expect(r.outcome).toBe("submitted");
    const sent = router.effects(HOST, "POST");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.path).toBe(`/${c.id}/comments`);
    expect(sent[0]!.body).toEqual({ message: "Here it is: https://legiit.com/blog/pricing" });
    const v = await reconcile("facebook.page.comments.reply", r.outcome === "submitted" ? r.externalId : null, { inReplyTo: c.id });
    expect(v.state).toBe("verified");
  });

  it("a lost reply response is reconciled by the Page's exact text under the comment, with one effect", async () => {
    const post = fb.seedPost({ pageId: PAGE, message: "Our post" });
    const c = fb.seedComment({ postId: post.id, message: "Question?", fromId: "2200000000001", fromName: "A Buyer" });
    router.inject({ host: HOST, method: "POST", path: `/${c.id}/comments`, kind: "timeout_after_success" });
    const r = await exec("facebook.page.comments.reply", { text: "Answer.", inReplyTo: c.id });
    expect(r.outcome).toBe("unknown");
    const v = await reconcile("facebook.page.comments.reply", null, { text: "Answer.", inReplyTo: c.id });
    expect(v.state).toBe("verified");
    expect(router.effects(HOST, "POST")).toHaveLength(1);
  });

  it("refuses a reply without a target before any call", async () => {
    const r = await exec("facebook.page.comments.reply", { text: "Hello" });
    expect(r.outcome === "failed" && r.failure.class).toBe("policy_denial");
    expect(router.ledger).toHaveLength(0);
  });
});

describe("Facebook adapter: reads", () => {
  it("inbound read returns new comments by others with thread ids and advances the cursor", async () => {
    const p1 = fb.seedPost({ pageId: PAGE, message: "Post one", createdTime: "2027-01-01T10:00:00+0000" });
    const p2 = fb.seedPost({ pageId: PAGE, message: "Post two", createdTime: "2027-01-02T10:00:00+0000" });
    const top = fb.seedComment({ postId: p1.id, message: "Do you have a guide?", fromId: "2200000000001", fromName: "A Buyer", createdTime: "2027-01-03T09:00:00+0000" });
    fb.seedComment({ postId: p1.id, parentId: top.id, message: "Thanks!", fromId: PAGE, fromName: "Test Marketplace", createdTime: "2027-01-03T09:05:00+0000" });
    const reply = fb.seedComment({ postId: p1.id, parentId: top.id, message: "Following up", fromId: "2200000000002", fromName: "Another Buyer", createdTime: "2027-01-03T09:10:00+0000" });
    const r = await read({ operation: "facebook.page.comments.read", accountId: "acct-fb", externalAccountId: PAGE, cursor: {}, params: {} });
    expect(r.items.map((i) => i.text)).toEqual(["Do you have a guide?", "Following up"]);
    const first = r.items[0]!;
    expect(first.kind).toBe("comment");
    expect(first.author).toBe("A Buyer");
    expect(first.meta).toMatchObject({ threadId: p1.id, commentId: top.id, postId: p1.id });
    expect(r.items[1]!.meta).toMatchObject({ threadId: top.id, commentId: reply.id });
    expect(r.cursor).toEqual({ since: "2027-01-03T09:10:00.000Z" });
    const commentsRead = router.ledger.find((e) => e.path.endsWith("/comments"))!;
    expect(commentsRead.query.filter).toBe("stream");

    fb.seedComment({ postId: p2.id, message: "New question", fromId: "2200000000003", fromName: "Third Buyer", createdTime: "2027-01-04T08:00:00+0000" });
    const again = await read({ operation: "facebook.page.comments.read", accountId: "acct-fb", externalAccountId: PAGE, cursor: r.cursor, params: {} });
    expect(again.items.map((i) => i.text)).toEqual(["New question"]);
    expect(router.ledger.filter((e) => e.path === `/${p1.id}/comments`)).toHaveLength(1);
  });

  it("history read pages through the Page's published posts with the after cursor", async () => {
    for (let i = 0; i < 130; i++) fb.seedPost({ pageId: PAGE, message: `post ${i}`, createdTime: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString().replace(".000Z", "+0000") });
    fb.seedPost({ pageId: PAGE, message: "draft", isPublished: false });
    const r = await read({ operation: "facebook.page.posts.history", accountId: "acct-fb", externalAccountId: PAGE, cursor: {}, params: {} });
    expect(r.items).toHaveLength(130);
    expect(r.items[0]!.text).toBe("post 129");
    expect(r.items.some((i) => i.text === "draft")).toBe(false);
    const calls = router.ledger.filter((e) => e.path === `/${PAGE}/published_posts`);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.query.after).toBeTruthy();
  });

  it("a read failure throws with its failure class", async () => {
    creds["acct-fb"] = "revoked-token";
    await expect(read({ operation: "facebook.page.posts.history", accountId: "acct-fb", externalAccountId: PAGE, cursor: {}, params: {} })).rejects.toMatchObject({ failure: { class: "auth_expired" } });
    creds["acct-fb"] = null;
    await expect(read({ operation: "facebook.page.comments.read", accountId: "acct-fb", externalAccountId: PAGE, cursor: {}, params: {} })).rejects.toMatchObject({ failure: { class: "missing_credential" } });
  });
});

describe("Facebook adapter: metrics", () => {
  it("reads current post insights, comments and shares; unknown metrics are null, never zero", async () => {
    const p = fb.seedPost({ pageId: PAGE, message: "measured", shares: 2, insights: { post_media_view: 900, post_total_media_view_unique: 700, post_reactions_by_type_total: { like: 10, love: 2 }, post_clicks: 31 } });
    fb.seedComment({ postId: p.id, message: "nice", fromId: "2200000000001", fromName: "A Buyer" });
    const bare = fb.seedPost({ pageId: PAGE, message: "no data yet" });
    later(60_000);
    const m = await facebookAdapter.metrics!(ctx, { operation: "facebook.page.posts.create", accountId: "acct-fb", externalAccountId: PAGE, externalIds: [p.id, bare.id, "999"] });
    const get = (id: string, metric: string) => m.items.find((i) => i.externalId === id && i.metric === metric)?.value;
    expect(get(p.id, "impressions")).toBe(900);
    expect(get(p.id, "views")).toBe(900);
    expect(get(p.id, "reach")).toBe(700);
    expect(get(p.id, "likes")).toBe(10);
    expect(get(p.id, "reactions")).toBe(12);
    expect(get(p.id, "comments")).toBe(1);
    expect(get(p.id, "shares")).toBe(2);
    expect(get(p.id, "engagements")).toBe(15);
    expect(get(p.id, "clicks")).toBe(31);
    expect(get(bare.id, "impressions")).toBeNull();
    expect(get(bare.id, "shares")).toBeNull();
    expect(get(bare.id, "engagements")).toBeNull();
    expect(get("999", "impressions")).toBeNull();
    expect(router.ledger.find((e) => e.path.endsWith("/insights"))!.query.metric).toBe("post_media_view,post_total_media_view_unique,post_reactions_by_type_total,post_clicks");
  });
});

describe("Facebook adapter: probe", () => {
  it("is read-only", async () => {
    const r = await facebookAdapter.probe!(ctx, { operation: "facebook.page.posts.create", accountId: "acct-fb", externalAccountId: PAGE });
    expect(r.ok).toBe(true);
    expect(router.ledger.length).toBeGreaterThan(0);
    expect(router.ledger.every((e) => e.method === "GET")).toBe(true);
  });
});
