/**
 * Contract tests: the real Bluesky adapter against the Bluesky emulator (PDS and public AppView) through the fetch
 * router. The router's ledger is the judge of what reached the provider.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../../packages/emulators/src/router";
import { createBlueskyEmulator, type BlueskyEmulator } from "../../../packages/emulators/src/bluesky";
import { blueskyAdapter, BLUESKY_OPERATIONS, HOSTS } from "@/providers/bluesky";
import { graphemeLength, linkFacets } from "@/providers/bluesky/adapter";
import type { ProviderContext } from "@/providers/types";

const ME = "did:plc:testaccountaaaaaaaaaaaa";
const OTHER = "did:plc:otheraccountbbbbbbbbbbb";
const STRANGER = "did:plc:strangercccccccccccccccc";
const PDS = "bsky_pds.emulator.local";
const APPVIEW = "bsky_appview.emulator.local";

let now: Date;
let router: Router;
let bsky: BlueskyEmulator;
let creds: Record<string, string | null>;
let ctx: ProviderContext;

beforeEach(() => {
  now = new Date("2027-01-04T12:00:00Z");
  router = createRouter();
  bsky = createBlueskyEmulator({ now: () => now });
  router.register(PDS, bsky.handle);
  router.register(APPVIEW, bsky.handleAppView);
  bsky.addAccount({ did: ME, handle: "testbrand.bsky.social", appPassword: "abcd-efgh-ijkl-mnop" });
  bsky.addAccount({ did: OTHER, handle: "agencyowner.bsky.social" });
  bsky.addAccount({ did: STRANGER, handle: "someone.bsky.social" });
  creds = { "acct-bsky": "abcd-efgh-ijkl-mnop" };
  ctx = { fetch: router.fetch, baseUrl: (k) => `https://${k}.emulator.local`, credential: async (id) => creds[id] ?? null, now: () => now };
});

const exec = (operation: string, payload: Record<string, unknown>) => blueskyAdapter.execute(ctx, { operation, accountId: "acct-bsky", externalAccountId: "testbrand.bsky.social", actionKey: "act-1", payload });
const reconcile = (operation: string, externalId: string | null, payload: Record<string, unknown>) => blueskyAdapter.reconcile(ctx, { operation, accountId: "acct-bsky", externalAccountId: "testbrand.bsky.social", actionKey: "act-1", externalId, contentHash: "h", publicUrl: null, payload });
const creates = () => router.effects(PDS, "POST", "/xrpc/com.atproto.repo.createRecord");
const tick = (ms: number) => (now = new Date(now.getTime() + ms));

describe("Bluesky adapter: operation declarations", () => {
  it("tags every operation and documents both hosts", () => {
    expect(HOSTS).toEqual({ bsky_pds: "https://bsky.social", bsky_appview: "https://public.api.bsky.app" });
    expect(blueskyAdapter.hostKeys).toEqual(["bsky_pds", "bsky_appview"]);
    for (const op of BLUESKY_OPERATIONS) {
      expect(op.channel).toBe("bluesky");
      expect(op.spendEffect).toBe("none");
      expect(op.restriction.sources.length).toBeGreaterThan(0);
      for (const s of op.restriction.sources) expect(s.readAt).toBe("2026-12-19");
      expect(op.endpoint.url).toMatch(/^https:\/\/(bsky\.social|public\.api\.bsky\.app)\/xrpc\//);
      if (op.isRead) expect(op.readKind).toBeTruthy();
      else {
        expect(op.actionKinds.length).toBeGreaterThan(0);
        expect(op.verification).toBe("public_fetch");
        expect(op.textLimit?.maxChars).toBe(300);
      }
    }
    expect(BLUESKY_OPERATIONS.find((o) => o.id === "bluesky.posts.create")!.actionKinds).toEqual(["original"]);
    expect(BLUESKY_OPERATIONS.find((o) => o.id === "bluesky.posts.reply")!.actionKinds).toEqual(["reply", "requested_item"]);
    expect(BLUESKY_OPERATIONS.find((o) => o.id === "bluesky.search.posts")!.readKind).toBe("discovery");
    expect(BLUESKY_OPERATIONS.find((o) => o.id === "bluesky.notifications.read")!.readKind).toBe("inbound");
  });
});

describe("Bluesky adapter: rich text", () => {
  it("counts graphemes, not code units", () => {
    expect(graphemeLength("👩‍👩‍👧 ok")).toBe(4);
  });
  it("builds link facets with UTF-8 byte offsets and strips trailing punctuation", () => {
    const text = "Café ☕ guide: https://legiit.com/seo?ov_c=1.";
    const [f] = linkFacets(text);
    const bytes = new TextEncoder().encode(text);
    expect(f!.features).toEqual([{ $type: "app.bsky.richtext.facet#link", uri: "https://legiit.com/seo?ov_c=1" }]);
    expect(new TextDecoder().decode(bytes.slice(f!.index.byteStart, f!.index.byteEnd))).toBe("https://legiit.com/seo?ov_c=1");
  });
});

describe("Bluesky adapter: publishing", () => {
  it("opens a session, creates one post record with exact fields, and verifies it on the public AppView", async () => {
    const text = "Pricing an SEO audit? https://legiit.com/categories/seo?ov_c=1";
    const r = await exec("bluesky.posts.create", { text, langs: ["en"] });
    expect(r.outcome).toBe("submitted");
    const posts = creates();
    expect(posts).toHaveLength(1);
    expect(posts[0]!.body).toEqual({
      repo: ME, collection: "app.bsky.feed.post", validate: true,
      record: { $type: "app.bsky.feed.post", text, createdAt: now.toISOString(), langs: ["en"], facets: [{ index: { byteStart: 22, byteEnd: 62 }, features: [{ $type: "app.bsky.richtext.facet#link", uri: "https://legiit.com/categories/seo?ov_c=1" }] }] },
    });
    expect(posts[0]!.body.rkey).toBeUndefined();
    const id = r.outcome === "submitted" ? r.externalId : "";
    expect(id).toMatch(new RegExp(`^at://${ME}/app\\.bsky\\.feed\\.post/[234567a-z]{13}$`));
    if (r.outcome === "submitted") expect(r.publicUrl).toMatch(/^https:\/\/bsky\.app\/profile\/testbrand\.bsky\.social\/post\//);
    expect(JSON.stringify(r)).not.toContain("emu-access");

    const v = await reconcile("bluesky.posts.create", id, { text });
    expect(v.state).toBe("verified");
    const last = router.ledger.at(-1)!;
    expect(last.host).toBe(APPVIEW);
    expect(last.path).toBe("/xrpc/app.bsky.feed.getPosts");
  });

  it("rejects text over 300 graphemes before any call", async () => {
    const r = await exec("bluesky.posts.create", { text: "a".repeat(301) });
    expect(r.outcome === "failed" && r.failure.class).toBe("content_defect");
    expect(router.ledger).toHaveLength(0);
  });

  it("a timeout after the write took effect is unknown; reconcile finds exactly one record by exact text and never resends", async () => {
    router.inject({ host: PDS, method: "POST", path: "/xrpc/com.atproto.repo.createRecord", kind: "timeout_after_success" });
    const text = "A checklist for buying a logo design https://legiit.com/categories/logo-design";
    const r = await exec("bluesky.posts.create", { text });
    expect(r.outcome).toBe("unknown");
    const v = await reconcile("bluesky.posts.create", null, { text });
    expect(v.state).toBe("verified");
    expect(v.state === "verified" && v.externalId).toMatch(/^at:\/\//);
    expect(creates()).toHaveLength(1);
    expect(router.ledger.filter((e) => e.method === "POST" && e.path === "/xrpc/com.atproto.repo.createRecord")).toHaveLength(1);
  });

  it("a 5xx on the write is unknown, and reconcile reports not_found when nothing was written", async () => {
    router.inject({ host: PDS, method: "POST", path: "/xrpc/com.atproto.repo.createRecord", kind: "status", status: 502 });
    const r = await exec("bluesky.posts.create", { text: "Hello" });
    expect(r.outcome).toBe("unknown");
    expect((await reconcile("bluesky.posts.create", null, { text: "Hello" })).state).toBe("not_found");
  });

  it("an account that hides posts from logged-out users is delivered_not_public", async () => {
    bsky.accounts.get(ME)!.labels.push("!no-unauthenticated");
    const r = await exec("bluesky.posts.create", { text: "Visible only to signed-in users" });
    const v = await reconcile("bluesky.posts.create", r.outcome === "submitted" ? r.externalId : null, { text: "x" });
    expect(v.state).toBe("delivered_not_public");
  });

  it("a record the AppView has not indexed yet stays submitted", async () => {
    bsky.holdIndexing = true;
    const r = await exec("bluesky.posts.create", { text: "Fresh post" });
    expect((await reconcile("bluesky.posts.create", r.outcome === "submitted" ? r.externalId : null, {})).state).toBe("submitted");
  });

  it("a missing credential fails with no call", async () => {
    creds = {};
    const r = await exec("bluesky.posts.create", { text: "Hello" });
    expect(r.outcome === "failed" && r.failure.class).toBe("missing_credential");
    expect(router.ledger).toHaveLength(0);
  });

  it("maps a 429 with Retry-After to rate_limited", async () => {
    router.inject({ host: PDS, method: "POST", path: "/xrpc/com.atproto.repo.createRecord", kind: "status", status: 429, headers: { "retry-after": "120" }, body: { error: "RateLimitExceeded", message: "Rate Limit Exceeded" } });
    const r = await exec("bluesky.posts.create", { text: "Hello" });
    expect(r.outcome === "failed" && r.failure.class).toBe("rate_limited");
    expect(r.outcome === "failed" && r.failure.retryAfterSeconds).toBe(120);
  });

  it("enforces the documented hourly write points in the emulator", async () => {
    bsky.limits.pointsPerHour = 3;
    expect((await exec("bluesky.posts.create", { text: "one" })).outcome).toBe("submitted");
    const r = await exec("bluesky.posts.create", { text: "two" });
    expect(r.outcome === "failed" && r.failure.class).toBe("rate_limited");
    expect(r.outcome === "failed" && r.failure.retryAfterSeconds).toBe(3_600);
  });

  it("maps a rejected app password, an expired token and a takedown", async () => {
    creds["acct-bsky"] = "wrong-pass-word-0000";
    const a = await exec("bluesky.posts.create", { text: "Hello" });
    expect(a.outcome === "failed" && a.failure.class).toBe("auth_expired");
    expect(creates()).toHaveLength(0);

    creds["acct-bsky"] = "abcd-efgh-ijkl-mnop";
    router.inject({ host: PDS, method: "POST", path: "/xrpc/com.atproto.repo.createRecord", kind: "status", status: 400, body: { error: "ExpiredToken", message: "Token has expired" } });
    const b = await exec("bluesky.posts.create", { text: "Hello" });
    expect(b.outcome === "failed" && b.failure.class).toBe("auth_expired");

    bsky.accounts.get(ME)!.status = "takendown";
    const c = await exec("bluesky.posts.create", { text: "Hello" });
    expect(c.outcome === "failed" && c.failure.class).toBe("hard_refusal");
  });
});

describe("Bluesky adapter: replies", () => {
  it("replies to someone who answered the account, with root and parent strong refs", async () => {
    const mine = await exec("bluesky.posts.create", { text: "What do you check before hiring a copywriter?" });
    const myUri = mine.outcome === "submitted" ? mine.externalId : "";
    tick(60_000);
    const theirs = bsky.seedPost({ did: OTHER, text: "Portfolio first, always.", replyTo: myUri });
    tick(60_000);
    const r = await exec("bluesky.posts.reply", { text: "Agreed, and a short paid test.", inReplyTo: theirs.uri });
    expect(r.outcome).toBe("submitted");
    const body = creates().at(-1)!.body;
    const root = bsky.records.get(myUri)!;
    expect(body.record.reply).toEqual({ root: { uri: root.uri, cid: root.cid }, parent: { uri: theirs.uri, cid: theirs.cid } });
    expect((await reconcile("bluesky.posts.reply", null, { text: "Agreed, and a short paid test.", inReplyTo: theirs.uri })).state).toBe("verified");
  });

  it("replies to a mention", async () => {
    const theirs = bsky.seedPost({ did: OTHER, text: "Asking @testbrand.bsky.social about logo pricing", mentions: [ME] });
    const r = await exec("bluesky.posts.reply", { text: "Happy to help.", inReplyTo: theirs.uri });
    expect(r.outcome).toBe("submitted");
    expect(creates().at(-1)!.body.record.reply).toEqual({ root: { uri: theirs.uri, cid: theirs.cid }, parent: { uri: theirs.uri, cid: theirs.cid } });
  });

  it("refuses to reply to a post that did not engage with the account, before any write", async () => {
    const theirs = bsky.seedPost({ did: STRANGER, text: "Looking for SEO help" });
    const r = await exec("bluesky.posts.reply", { text: "We can help", inReplyTo: theirs.uri });
    expect(r.outcome === "failed" && r.failure.class).toBe("policy_denial");
    expect(creates()).toHaveLength(0);
  });
});

describe("Bluesky adapter: reads", () => {
  it("searches the public AppView without a session and pages forward with a cursor", async () => {
    bsky.seedPost({ did: OTHER, text: "Need a freelance video editor for a product launch", counts: { likeCount: 4 } });
    tick(1_000);
    bsky.seedPost({ did: STRANGER, text: "Any video editor recommendations?" });
    const first = await blueskyAdapter.read!(ctx, { operation: "bluesky.search.posts", accountId: null, externalAccountId: null, cursor: {}, params: { query: "video editor" } });
    expect(first.items).toHaveLength(2);
    expect(router.ledger.every((e) => e.host === APPVIEW && e.method === "GET")).toBe(true);
    const item = first.items[0] as any;
    expect(item.url).toMatch(/^https:\/\/bsky\.app\/profile\//);
    expect(item.metrics.likes).toBe(0);
    expect(first.cursor.since).toBe(now.toISOString());
    tick(1_000);
    bsky.seedPost({ did: OTHER, text: "Still looking for a video editor" });
    const second = await blueskyAdapter.read!(ctx, { operation: "bluesky.search.posts", accountId: null, externalAccountId: null, cursor: first.cursor, params: { query: "video editor" } });
    expect(second.items.map((i: any) => i.text)).toEqual(["Still looking for a video editor"]);
  });

  it("reports unknown counts as null, never zero", async () => {
    const p = bsky.seedPost({ did: OTHER, text: "video editor wanted" });
    const counts = p.counts as any;
    delete counts.quoteCount;
    const r = await blueskyAdapter.read!(ctx, { operation: "bluesky.search.posts", accountId: null, externalAccountId: null, cursor: {}, params: { query: "video editor" } });
    expect((r.items[0] as any).metrics.quotes).toBeNull();
  });

  it("reads replies and mentions as inbound, newest first, and stops at the cursor", async () => {
    const mine = await exec("bluesky.posts.create", { text: "Question for agencies" });
    const myUri = mine.outcome === "submitted" ? mine.externalId : "";
    tick(1_000);
    bsky.seedPost({ did: OTHER, text: "Our answer", replyTo: myUri });
    tick(1_000);
    bsky.seedPost({ did: STRANGER, text: "cc @testbrand.bsky.social", mentions: [ME] });
    const first = await blueskyAdapter.read!(ctx, { operation: "bluesky.notifications.read", accountId: "acct-bsky", externalAccountId: "testbrand.bsky.social", cursor: {}, params: {} });
    expect(first.items.map((i: any) => i.kind)).toEqual(["mention", "reply"]);
    const q = router.ledger.find((e) => e.path === "/xrpc/app.bsky.notification.listNotifications")!;
    expect(q.query.reasons).toBeDefined();
    tick(1_000);
    bsky.seedPost({ did: OTHER, text: "One more thought", replyTo: myUri });
    const second = await blueskyAdapter.read!(ctx, { operation: "bluesky.notifications.read", accountId: "acct-bsky", externalAccountId: "testbrand.bsky.social", cursor: first.cursor, params: {} });
    expect(second.items.map((i: any) => i.text)).toEqual(["One more thought"]);
  });

  it("throws a read failure with a failure class", async () => {
    router.inject({ host: APPVIEW, path: "/xrpc/app.bsky.feed.searchPosts", kind: "status", status: 429, headers: { "retry-after": "30" }, body: { error: "RateLimitExceeded", message: "Rate Limit Exceeded" } });
    await expect(blueskyAdapter.read!(ctx, { operation: "bluesky.search.posts", accountId: null, externalAccountId: null, cursor: {}, params: { query: "seo" } })).rejects.toMatchObject({ failure: { class: "rate_limited", retryAfterSeconds: 30 } });
  });
});

describe("Bluesky adapter: metrics and probe", () => {
  it("returns counts, author-only views from 100, and null for impressions and unknown posts", async () => {
    const a = bsky.seedPost({ did: ME, text: "popular", counts: { likeCount: 10, repostCount: 2, replyCount: 3, quoteCount: 1, bookmarkCount: 4 }, views: 250 });
    const b = bsky.seedPost({ did: ME, text: "quiet", views: 40 });
    const missing = `at://${ME}/app.bsky.feed.post/2222222222222`;
    const { items } = await blueskyAdapter.metrics!(ctx, { operation: "bluesky.posts.lookup", accountId: "acct-bsky", externalAccountId: "testbrand.bsky.social", externalIds: [a.uri, b.uri, missing] });
    const val = (id: string, m: string) => items.find((i) => i.externalId === id && i.metric === m)?.value;
    expect(val(a.uri, "likes")).toBe(10);
    expect(val(a.uri, "engagements")).toBe(16);
    expect(val(a.uri, "saves")).toBe(4);
    expect(val(a.uri, "views")).toBe(250);
    expect(val(a.uri, "impressions")).toBeNull();
    expect(val(b.uri, "views")).toBeNull();
    expect(items.filter((i) => i.externalId === missing).every((i) => i.value === null)).toBe(true);
  });

  it("probe opens a session and reads, and never writes content", async () => {
    const p = await blueskyAdapter.probe!(ctx, { operation: "bluesky.posts.create", accountId: "acct-bsky", externalAccountId: "testbrand.bsky.social" });
    expect(p.ok).toBe(true);
    expect(router.ledger.filter((e) => e.method !== "GET").map((e) => e.path)).toEqual(["/xrpc/com.atproto.server.createSession"]);
    expect(creates()).toHaveLength(0);
    expect(bsky.records.size).toBe(0);
  });
});
