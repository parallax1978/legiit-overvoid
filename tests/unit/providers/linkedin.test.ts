/**
 * Contract tests: the real LinkedIn adapter against the LinkedIn emulator through the fetch router.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../../packages/emulators/src/router";
import { createLinkedInEmulator, type LinkedInEmulator } from "../../../packages/emulators/src/linkedin";
import { HOSTS, LINKEDIN_OPERATIONS, LINKEDIN_VERSION, linkedinAdapter } from "@/providers/linkedin";
import { encodeUrn, escapeLittle, littleToPlain } from "@/providers/linkedin/adapter";
import type { ProviderContext } from "@/providers/types";

const ORG = "urn:li:organization:1000001";
const OTHER_ORG = "urn:li:organization:1000002";
const ADMIN = "urn:li:person:testadmin01";
const MEMBER = "urn:li:person:member02";
const HOST = "linkedin.emulator.local";

let now: Date;
let router: Router;
let li: LinkedInEmulator;
let creds: Record<string, string | null>;
let ctx: ProviderContext;

beforeEach(() => {
  now = new Date("2027-01-04T12:00:00Z");
  router = createRouter();
  li = createLinkedInEmulator({ now: () => now });
  router.register(HOST, li.handle);
  li.tokens.set("li-admin-token", ADMIN);
  li.roles.set(`${ADMIN}|${ORG}`, "ADMINISTRATOR");
  creds = { "acct-li": "li-admin-token" };
  ctx = { fetch: router.fetch, baseUrl: (k) => `https://${k}.emulator.local`, credential: async (id) => creds[id] ?? null, now: () => now };
});

const exec = (operation: string, payload: Record<string, unknown>) => linkedinAdapter.execute(ctx, { operation, accountId: "acct-li", externalAccountId: "1000001", actionKey: "act-1", payload });
const reconcile = (operation: string, externalId: string | null, payload: Record<string, unknown>) => linkedinAdapter.reconcile(ctx, { operation, accountId: "acct-li", externalAccountId: "1000001", actionKey: "act-1", externalId, contentHash: "h", publicUrl: null, payload });
const read = (cursor: Record<string, unknown> = {}) => linkedinAdapter.read!(ctx, { operation: "linkedin.org.comments.read", accountId: "acct-li", externalAccountId: "1000001", cursor, params: {} });
const tick = (ms: number) => (now = new Date(now.getTime() + ms));
const postCreates = () => router.effects(HOST, "POST", "/rest/posts");
const commentCreates = () => router.effects(HOST, "POST", "/rest/socialActions/");

describe("LinkedIn adapter: operation declarations", () => {
  it("tags every operation and pins a LinkedIn-Version", () => {
    expect(HOSTS).toEqual({ linkedin: "https://api.linkedin.com" });
    expect(LINKEDIN_VERSION).toMatch(/^\d{6}$/);
    for (const op of LINKEDIN_OPERATIONS) {
      expect(op.channel).toBe("linkedin");
      expect(op.spendEffect).toBe("none");
      expect(op.endpoint.url).toMatch(/^https:\/\/api\.linkedin\.com\/rest\//);
      expect(op.endpoint.docs).toMatch(/^https:\/\/learn\.microsoft\.com\/en-us\/linkedin\//);
      expect(op.restriction.sources.length).toBeGreaterThan(0);
      expect(op.restriction.conditions.join(" ")).toMatch(/Community Management API access is vetted/);
      if (op.isRead) expect(op.readKind).toBeTruthy();
      else expect(op.verification).toBe("provider_read");
    }
    const byId = (id: string) => LINKEDIN_OPERATIONS.find((o) => o.id === id)!;
    expect(byId("linkedin.org.posts.create").actionKinds).toEqual(["original"]);
    expect(byId("linkedin.org.posts.create").restriction.alternative).toMatch(/Articles, Newsletters and Group posts have no documented API/);
    expect(byId("linkedin.org.comments.reply").actionKinds).toEqual(["reply", "requested_item"]);
    expect(byId("linkedin.org.comments.read").readKind).toBe("inbound");
    expect(byId("linkedin.org.comments.read").restriction.conditions.join(" ")).toMatch(/48 hours/);
  });
});

describe("LinkedIn adapter: little text", () => {
  it("escapes reserved characters, keeps hashtags and never creates a mention", () => {
    const text = "Save time (really) on #SEO audits @ scale_now";
    const esc = escapeLittle(text);
    expect(esc).toBe("Save time \\(really\\) on #SEO audits \\@ scale\\_now");
    expect(littleToPlain(esc)).toBe(text);
    expect(littleToPlain("Tips for {hashtag|\\#|SEO} buyers")).toBe("Tips for #SEO buyers");
  });
  it("encodes compound URNs for paths", () => {
    expect(encodeUrn("urn:li:comment:(urn:li:activity:1,2)")).toBe("urn%3Ali%3Acomment%3A%28urn%3Ali%3Aactivity%3A1%2C2%29");
  });
});

describe("LinkedIn adapter: posts", () => {
  it("creates one PUBLIC, PUBLISHED main-feed post with the version headers, then verifies it in the READER view", async () => {
    const r = await exec("linkedin.org.posts.create", { text: "What to check before hiring a logo designer https://legiit.com/categories/logo-design" });
    expect(r.outcome).toBe("submitted");
    const posts = postCreates();
    expect(posts).toHaveLength(1);
    expect(posts[0]!.body).toEqual({
      author: ORG, commentary: "What to check before hiring a logo designer https://legiit.com/categories/logo-design", visibility: "PUBLIC",
      distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] }, lifecycleState: "PUBLISHED", isReshareDisabledByAuthor: false,
    });
    expect(li.requests.every((q) => q.version === LINKEDIN_VERSION && q.restli === "2.0.0")).toBe(true);
    const id = r.outcome === "submitted" ? r.externalId : "";
    expect(id).toMatch(/^urn:li:share:\d+$/);
    if (r.outcome === "submitted") expect(r.publicUrl).toBe(`https://www.linkedin.com/feed/update/${id}/`);
    const v = await reconcile("linkedin.org.posts.create", id, {});
    expect(v.state).toBe("verified");
    expect(router.ledger.at(-1)!.query.viewContext).toBe("READER");
  });

  it("sends article content with an explicit title (LinkedIn does not scrape URLs)", async () => {
    await exec("linkedin.org.posts.create", { text: "New guide", article: { source: "https://legiit.com/blog/guide", title: "Buying SEO services" } });
    expect(postCreates()[0]!.body.content).toEqual({ article: { source: "https://legiit.com/blog/guide", title: "Buying SEO services" } });
    const bad = await exec("linkedin.org.posts.create", { text: "New guide", article: { source: "https://legiit.com/blog/guide" } });
    expect(bad.outcome === "failed" && bad.failure.class).toBe("content_defect");
  });

  it("a timeout after success is unknown; reconcile finds the post by exact commentary without resending", async () => {
    router.inject({ host: HOST, method: "POST", path: "/rest/posts", kind: "timeout_after_success" });
    const text = "Five questions to ask a copywriter (before you order)";
    expect((await exec("linkedin.org.posts.create", { text })).outcome).toBe("unknown");
    const v = await reconcile("linkedin.org.posts.create", null, { text });
    expect(v.state).toBe("verified");
    expect(postCreates()).toHaveLength(1);
    const finder = li.requests.find((q) => q.method === "GET" && q.path === "/rest/posts")!;
    expect(finder.restliMethod).toBe("FINDER");
  });

  it("a 5xx is unknown, and reconcile reports not_found when nothing was created", async () => {
    router.inject({ host: HOST, method: "POST", path: "/rest/posts", kind: "status", status: 503 });
    expect((await exec("linkedin.org.posts.create", { text: "Hello" })).outcome).toBe("unknown");
    expect((await reconcile("linkedin.org.posts.create", null, { text: "Hello" })).state).toBe("not_found");
  });

  it("maps lifecycle states: DRAFT is delivered_not_public, PUBLISH_REQUESTED submitted, PUBLISH_FAILED failed", async () => {
    for (const [state, expected] of [["DRAFT", "delivered_not_public"], ["PUBLISH_REQUESTED", "submitted"], ["PUBLISH_FAILED", "failed"]] as const) {
      li.nextLifecycle = state;
      const r = await exec("linkedin.org.posts.create", { text: `Post ${state}` });
      expect((await reconcile("linkedin.org.posts.create", r.outcome === "submitted" ? r.externalId : null, {})).state).toBe(expected);
    }
  });

  it("a missing credential fails with no call", async () => {
    creds = {};
    const r = await exec("linkedin.org.posts.create", { text: "Hello" });
    expect(r.outcome === "failed" && r.failure.class).toBe("missing_credential");
    expect(router.ledger).toHaveLength(0);
  });

  it("maps a daily 429 without a reset header to rate_limited until midnight UTC", async () => {
    li.limits.perMemberPerDay = 1;
    expect((await exec("linkedin.org.posts.create", { text: "one" })).outcome).toBe("submitted");
    const r = await exec("linkedin.org.posts.create", { text: "two" });
    expect(r.outcome === "failed" && r.failure.class).toBe("rate_limited");
    expect(r.outcome === "failed" && r.failure.retryAfterSeconds).toBe(12 * 3600);
  });

  it("uses Retry-After when LinkedIn sends one", async () => {
    router.inject({ host: HOST, method: "POST", path: "/rest/posts", kind: "status", status: 429, headers: { "retry-after": "90" }, body: { status: 429, code: "TOO_MANY_REQUESTS", message: "throttled" } });
    const r = await exec("linkedin.org.posts.create", { text: "Hello" });
    expect(r.outcome === "failed" && r.failure.retryAfterSeconds).toBe(90);
  });

  it("maps 401, an inactive version (426) and a missing Page role (403)", async () => {
    creds["acct-li"] = "made-up-expired-token";
    const a = await exec("linkedin.org.posts.create", { text: "Hello" });
    expect(a.outcome === "failed" && a.failure.class).toBe("auth_expired");

    creds["acct-li"] = "li-admin-token";
    li.versions = new Set(["202612"]);
    const b = await exec("linkedin.org.posts.create", { text: "Hello" });
    expect(b.outcome === "failed" && b.failure.class).toBe("setup_required");
    expect(b.outcome === "failed" && b.failure.status).toBe(426);

    li.versions = new Set([LINKEDIN_VERSION]);
    li.roles.delete(`${ADMIN}|${ORG}`);
    const c = await exec("linkedin.org.posts.create", { text: "Hello" });
    expect(c.outcome === "failed" && c.failure.class).toBe("setup_required");
    expect(postCreates()).toHaveLength(0);
  });
});

describe("LinkedIn adapter: comment replies", () => {
  it("answers a member's comment on the Page's post as the organization, and reconciles it", async () => {
    const post = li.seedPost({ author: ORG, commentary: "Which service should we cover next?" });
    const comment = li.seedComment({ actor: MEMBER, on: post.id, text: "Video editing, please" });
    const r = await exec("linkedin.org.comments.reply", { text: "Noted, thank you!", inReplyTo: comment.commentUrn, object: post.id });
    expect(r.outcome).toBe("submitted");
    const writes = commentCreates();
    expect(writes).toHaveLength(1);
    expect(writes[0]!.path).toBe(`/rest/socialActions/${encodeUrn(comment.commentUrn)}/comments`);
    expect(writes[0]!.body).toEqual({ actor: ORG, object: post.id, message: { text: "Noted, thank you!" }, parentComment: comment.commentUrn });
    const id = r.outcome === "submitted" ? r.externalId : "";
    expect(id).toMatch(/^urn:li:comment:\(urn:li:activity:\d+,\d+\)$/);
    const payload = { text: "Noted, thank you!", inReplyTo: comment.commentUrn, object: post.id };
    expect((await reconcile("linkedin.org.comments.reply", id, payload)).state).toBe("verified");
    expect((await reconcile("linkedin.org.comments.reply", null, payload)).state).toBe("verified");
    expect(commentCreates()).toHaveLength(1);
  });

  it("refuses comments that are the Page's own or on another Page's post, before any write", async () => {
    const post = li.seedPost({ author: ORG, commentary: "Our post" });
    const own = li.seedComment({ actor: ORG, on: post.id, text: "Our own note" });
    const a = await exec("linkedin.org.comments.reply", { text: "x", inReplyTo: own.commentUrn, object: post.id });
    expect(a.outcome === "failed" && a.failure.class).toBe("policy_denial");
    li.roles.set(`${ADMIN}|${OTHER_ORG}`, "ADMINISTRATOR");
    const foreign = li.seedPost({ author: OTHER_ORG, commentary: "Another Page" });
    const c = li.seedComment({ actor: MEMBER, on: foreign.id, text: "Hi" });
    const b = await exec("linkedin.org.comments.reply", { text: "x", inReplyTo: c.commentUrn, object: foreign.id });
    expect(b.outcome === "failed" && b.failure.class).toBe("policy_denial");
    expect(commentCreates()).toHaveLength(0);
  });

  it("maps the one-minute comment throttle to rate_limited for 60 seconds", async () => {
    li.limits.commentsPerMinute = 0;
    const post = li.seedPost({ author: ORG, commentary: "Post" });
    const comment = li.seedComment({ actor: MEMBER, on: post.id, text: "Question" });
    const r = await exec("linkedin.org.comments.reply", { text: "Answer", inReplyTo: comment.commentUrn, object: post.id });
    expect(r.outcome === "failed" && r.failure.class).toBe("rate_limited");
    expect(r.outcome === "failed" && r.failure.retryAfterSeconds).toBe(60);
  });
});

describe("LinkedIn adapter: inbound comments", () => {
  it("reads members' comments and nested replies on the Page's posts, skips the Page's own, and moves the cursor", async () => {
    const post = li.seedPost({ author: ORG, commentary: "Ask us anything about buying design work" });
    tick(1_000);
    const top = li.seedComment({ actor: MEMBER, on: post.id, text: "How long does a logo take?" });
    tick(1_000);
    li.seedComment({ actor: ORG, on: top.commentUrn, text: "Usually a few days." });
    tick(1_000);
    li.seedComment({ actor: MEMBER, on: top.commentUrn, text: "Thanks! And revisions?" });
    const first = await read();
    expect(first.items.map((i: any) => [i.kind, i.text])).toEqual([["reply", "Thanks! And revisions?"], ["comment", "How long does a logo take?"]]);
    const item = first.items[0] as any;
    expect(item.meta.object).toBe(post.id);
    expect(item.meta.parentComment).toBe(top.commentUrn);
    expect(item.url).toBe(`https://www.linkedin.com/feed/update/${post.id}/`);
    expect(router.ledger.every((e) => e.method === "GET")).toBe(true);
    tick(1_000);
    li.seedComment({ actor: MEMBER, on: post.id, text: "Another question" });
    const second = await read(first.cursor);
    expect(second.items.map((i: any) => i.text)).toEqual(["Another question"]);
  });

  it("throws a classified read failure", async () => {
    li.roles.delete(`${ADMIN}|${ORG}`);
    await expect(read()).rejects.toMatchObject({ failure: { class: "setup_required" } });
  });
});

describe("LinkedIn adapter: metrics and probe", () => {
  it("reads share statistics with a Rest.li List, applies the documented zero for absent posts, and nulls what it cannot read", async () => {
    const a = li.seedPost({ author: ORG, commentary: "a" });
    const b = li.seedPost({ author: ORG, commentary: "b" });
    li.stats.set(a.id, { impressionCount: 900, uniqueImpressionsCount: 700, clickCount: 30, likeCount: 12, commentCount: 3, shareCount: 2, engagement: 0.052 });
    const comment = "urn:li:comment:(urn:li:activity:1,2)";
    const { items } = await linkedinAdapter.metrics!(ctx, { operation: "linkedin.org.shares.statistics", accountId: "acct-li", externalAccountId: "1000001", externalIds: [a.id, b.id, comment] });
    const val = (id: string, m: string) => items.find((i) => i.externalId === id && i.metric === m)?.value;
    expect(val(a.id, "impressions")).toBe(900);
    expect(val(a.id, "engagements")).toBe(47);
    expect(val(b.id, "impressions")).toBe(0);
    expect(val(comment, "impressions")).toBeNull();
    const q = router.ledger.at(-1)!;
    expect(q.query.shares).toBe(`List(${a.id},${b.id})`);

    router.inject({ host: HOST, path: "/rest/organizationalEntityShareStatistics", kind: "status", status: 500 });
    const failed = await linkedinAdapter.metrics!(ctx, { operation: "linkedin.org.shares.statistics", accountId: "acct-li", externalAccountId: "1000001", externalIds: [a.id] });
    expect(failed.items.every((i) => i.value === null)).toBe(true);
  });

  it("probe only reads", async () => {
    const p = await linkedinAdapter.probe!(ctx, { operation: "linkedin.org.posts.create", accountId: "acct-li", externalAccountId: "1000001" });
    expect(p.ok).toBe(true);
    const s = await linkedinAdapter.probe!(ctx, { operation: "linkedin.org.shares.statistics", accountId: "acct-li", externalAccountId: "1000001" });
    expect(s.ok).toBe(true);
    expect(router.ledger.every((e) => e.method === "GET")).toBe(true);
    expect(li.posts.size).toBe(0);
  });
});
