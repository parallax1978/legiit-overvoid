/**
 * Contract tests: the real Instagram adapter against the Instagram emulator through the fetch router.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../../packages/emulators/src/router";
import { createInstagramEmulator, type InstagramEmulator } from "../../../packages/emulators/src/instagram";
import { instagramAdapter, INSTAGRAM_OPERATIONS, INSTAGRAM_CONTAINER_POLL, HOSTS } from "@/providers/instagram";
import type { DiscoveryItem, ProviderContext } from "@/providers/types";

const IG = "17841400000000001";
const HOST = "instagram.emulator.local";
const IMAGE = [{ url: "https://cdn.example.com/guide.jpg" }];

let now: Date;
let router: Router;
let ig: InstagramEmulator;
let creds: Record<string, string | null>;
let ctx: ProviderContext;
const poll = { ...INSTAGRAM_CONTAINER_POLL };

beforeEach(() => {
  now = new Date("2027-01-04T12:00:00Z");
  router = createRouter();
  ig = createInstagramEmulator({ now: () => now });
  router.register(HOST, ig.handle);
  ig.addUser({ id: IG, username: "test_marketplace", followers: 3_000 });
  ig.tokens.set("ig-token", IG);
  creds = { "acct-ig": "ig-token" };
  ctx = { fetch: router.fetch, baseUrl: (k) => `https://${k}.emulator.local`, credential: async (id) => creds[id] ?? null, now: () => now };
  INSTAGRAM_CONTAINER_POLL.intervalMs = 0;
});
afterEach(() => Object.assign(INSTAGRAM_CONTAINER_POLL, poll));

const exec = (operation: string, payload: Record<string, unknown>) => instagramAdapter.execute(ctx, { operation, accountId: "acct-ig", externalAccountId: IG, actionKey: "act-1", payload });
const reconcile = (operation: string, externalId: string | null, payload: Record<string, unknown>) => instagramAdapter.reconcile(ctx, { operation, accountId: "acct-ig", externalAccountId: IG, actionKey: "act-1", externalId, contentHash: "h", publicUrl: null, payload });
const read = async (input: Parameters<NonNullable<typeof instagramAdapter.read>>[1]) => {
  const r = await instagramAdapter.read!(ctx, input);
  return { ...r, items: r.items as DiscoveryItem[] };
};

describe("Instagram adapter: operation declarations", () => {
  it("tags every operation and records the documented publishing limit", () => {
    expect(HOSTS.instagram).toBe("https://graph.facebook.com/v27.0");
    expect(INSTAGRAM_CONTAINER_POLL).toBeDefined();
    for (const op of INSTAGRAM_OPERATIONS) {
      expect(op.provider).toBe("instagram");
      expect(op.channel).toBe("instagram");
      expect(op.spendEffect).toBe("none");
      expect(op.restriction.sources.length).toBeGreaterThan(0);
      expect(op.restriction.sources.every((s) => s.readAt === "2026-12-19")).toBe(true);
      expect(op.endpoint.url).toMatch(/^https:\/\/graph\.facebook\.com\/v27\.0\//);
      if (op.isRead) expect(op.verification).toBe("none");
      else expect(op.actionKinds.length).toBeGreaterThan(0);
    }
    const byId = Object.fromEntries(INSTAGRAM_OPERATIONS.map((o) => [o.id, o]));
    expect(byId["instagram.media.publish"]!.actionKinds).toEqual(["original"]);
    expect(byId["instagram.media.publish"]!.limits?.perDay).toBe(50);
    expect(byId["instagram.media.publish"]!.textLimit?.maxChars).toBe(2_200);
    expect(byId["instagram.media.publish"]!.restriction.conditions.join(" ")).toMatch(/clickable links/);
    expect(byId["instagram.comments.reply"]!.actionKinds).toEqual(["reply", "requested_item"]);
    expect(byId["instagram.comments.read"]!.readKind).toBe("inbound");
  });
});

describe("Instagram adapter: publishing", () => {
  it("checks the quota, creates one container, waits for FINISHED, publishes once, and verifies through Business Discovery", async () => {
    const r = await exec("instagram.media.publish", { text: "Five things to check before hiring a video editor", media: IMAGE });
    expect(r.outcome).toBe("submitted");
    const writes = router.effects(HOST, "POST");
    expect(writes.map((w) => w.path)).toEqual([`/${IG}/media`, `/${IG}/media_publish`]);
    expect(writes[0]!.body).toEqual({ image_url: "https://cdn.example.com/guide.jpg", caption: "Five things to check before hiring a video editor" });
    const containerId = [...ig.containers.keys()][0]!;
    expect(writes[1]!.body).toEqual({ creation_id: containerId });
    expect(router.ledger[0]!.path).toBe(`/${IG}/content_publishing_limit`);
    const v = await reconcile("instagram.media.publish", r.outcome === "submitted" ? r.externalId : null, {});
    expect(v.state).toBe("verified");
    if (v.state === "verified") expect(v.publicUrl).toMatch(/^https:\/\/www\.instagram\.com\/p\//);
    expect(router.ledger.some((e) => e.query.fields?.startsWith("business_discovery.username(test_marketplace)"))).toBe(true);
  });

  it("publishes a reel with media_type=REELS after the container finishes processing", async () => {
    ig.containerChecksBeforeFinished = 2;
    const r = await exec("instagram.media.publish", { text: "A short walkthrough", media: [{ url: "https://cdn.example.com/walkthrough.mp4", type: "video" }] });
    expect(r.outcome).toBe("submitted");
    expect(router.effects(HOST, "POST")[0]!.body).toEqual({ media_type: "REELS", video_url: "https://cdn.example.com/walkthrough.mp4", caption: "A short walkthrough" });
    expect(router.ledger.filter((e) => e.query.fields === "status_code,status")).toHaveLength(3);
  });

  it("a container that is not FINISHED within the bound is never published: outcome unknown", async () => {
    ig.containerChecksBeforeFinished = 99;
    const r = await exec("instagram.media.publish", { text: "Slow video", media: [{ url: "https://cdn.example.com/slow.mp4", type: "video" }] });
    expect(r.outcome).toBe("unknown");
    expect(router.ledger.filter((e) => e.query.fields === "status_code,status")).toHaveLength(INSTAGRAM_CONTAINER_POLL.maxChecks);
    expect(router.effects(HOST, "POST", `/${IG}/media_publish`)).toHaveLength(0);
    expect((await reconcile("instagram.media.publish", null, { text: "Slow video" })).state).toBe("not_found");
  });

  it("a container that fails processing is a content defect and is not published", async () => {
    ig.containerError = true;
    const r = await exec("instagram.media.publish", { text: "Bad image", media: IMAGE });
    expect(r.outcome === "failed" && r.failure.class).toBe("content_defect");
    expect(router.effects(HOST, "POST", `/${IG}/media_publish`)).toHaveLength(0);
  });

  it("a timeout after publish took effect is unknown, never resent, and reconciliation finds the one media by exact caption", async () => {
    router.inject({ host: HOST, method: "POST", path: `/${IG}/media_publish`, kind: "timeout_after_success" });
    const r = await exec("instagram.media.publish", { text: "Checklist for a website relaunch", media: IMAGE });
    expect(r.outcome).toBe("unknown");
    const v = await reconcile("instagram.media.publish", null, { text: "Checklist for a website relaunch" });
    expect(v.state).toBe("verified");
    expect(router.effects(HOST, "POST", `/${IG}/media_publish`)).toHaveLength(1);
    expect(ig.media.size).toBe(1);
  });

  it("an account Business Discovery does not return (age-gated) is delivered_not_public", async () => {
    ig.users.get(IG)!.ageGated = true;
    const r = await exec("instagram.media.publish", { text: "Age-gated", media: IMAGE });
    const v = await reconcile("instagram.media.publish", r.outcome === "submitted" ? r.externalId : null, {});
    expect(v.state).toBe("delivered_not_public");
  });

  it("without Business Discovery permissions the media is confirmed but not verified", async () => {
    const r = await exec("instagram.media.publish", { text: "Unchecked", media: IMAGE });
    ig.tokensWithoutDiscovery.add("ig-token");
    const v = await reconcile("instagram.media.publish", r.outcome === "submitted" ? r.externalId : null, {});
    expect(v.state).toBe("submitted");
  });

  it("a used-up quota is rate_limited before any container is created", async () => {
    ig.quotaTotal = 1;
    expect((await exec("instagram.media.publish", { text: "first", media: IMAGE })).outcome).toBe("submitted");
    const r = await exec("instagram.media.publish", { text: "second", media: IMAGE });
    expect(r.outcome === "failed" && r.failure.class).toBe("rate_limited");
    expect(router.effects(HOST, "POST").filter((e) => e.path === `/${IG}/media`)).toHaveLength(1);
  });

  it("refuses posts without media and over-long captions before any call; a missing credential makes no call", async () => {
    expect((await exec("instagram.media.publish", { text: "text only" })).outcome).toBe("failed");
    const long = await exec("instagram.media.publish", { text: "a".repeat(2_201), media: IMAGE });
    expect(long.outcome === "failed" && long.failure.class).toBe("content_defect");
    const tags = await exec("instagram.media.publish", { text: Array.from({ length: 31 }, (_, i) => `#tag${i}`).join(" "), media: IMAGE });
    expect(tags.outcome === "failed" && tags.failure.class).toBe("content_defect");
    creds["acct-ig"] = null;
    const r = await exec("instagram.media.publish", { text: "x", media: IMAGE });
    expect(r.outcome === "failed" && r.failure.class).toBe("missing_credential");
    expect(router.ledger).toHaveLength(0);
  });

  it("maps Instagram errors: spam suspicion is a refusal, the daily limit and BUC 80002 are rate limits, 190 is auth", async () => {
    router.inject({ host: HOST, method: "POST", path: `/${IG}/media_publish`, kind: "status", status: 400, body: { error: { message: "We restrict certain activity to protect our community.", type: "OAuthException", code: 4, error_subcode: 2207051 } } });
    const a = await exec("instagram.media.publish", { text: "a", media: IMAGE });
    expect(a.outcome === "failed" && a.failure.class).toBe("hard_refusal");

    router.inject({ host: HOST, method: "POST", path: `/${IG}/media_publish`, kind: "status", status: 400, body: { error: { message: "You reached maximum number of posts", type: "OAuthException", code: 9, error_subcode: 2207042 } } });
    const b = await exec("instagram.media.publish", { text: "b", media: IMAGE });
    expect(b.outcome === "failed" && b.failure.class).toBe("rate_limited");

    ig.bucCallsLeft = 0;
    ig.bucRegainMinutes = 5;
    const c = await exec("instagram.media.publish", { text: "c", media: IMAGE });
    expect(c.outcome === "failed" && c.failure.class).toBe("rate_limited");
    expect(c.outcome === "failed" && c.failure.retryAfterSeconds).toBe(300);
    ig.bucCallsLeft = null;

    creds["acct-ig"] = "expired-token";
    const d = await exec("instagram.media.publish", { text: "d", media: IMAGE });
    expect(d.outcome === "failed" && d.failure.class).toBe("auth_expired");
    expect(router.effects(HOST, "POST", `/${IG}/media_publish`)).toHaveLength(0);
  });

  it("maps a 429 with retry-after to rate_limited", async () => {
    router.inject({ host: HOST, method: "GET", path: `/${IG}/content_publishing_limit`, kind: "status", status: 429, headers: { "retry-after": "120" } });
    const r = await exec("instagram.media.publish", { text: "x", media: IMAGE });
    expect(r.outcome === "failed" && r.failure.class).toBe("rate_limited");
    expect(r.outcome === "failed" && r.failure.retryAfterSeconds).toBe(120);
  });
});

describe("Instagram adapter: comment replies", () => {
  it("replies to a top-level comment with exactly the message and verifies it", async () => {
    const m = ig.seedMedia({ igId: IG, caption: "Our post" });
    const c = ig.seedComment({ mediaId: m.id, text: "Where is the checklist?", fromId: "17841400000000002", username: "a_buyer" });
    const r = await exec("instagram.comments.reply", { text: "Link is in our profile.", inReplyTo: c.id });
    expect(r.outcome).toBe("submitted");
    const sent = router.effects(HOST, "POST");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.path).toBe(`/${c.id}/replies`);
    expect(sent[0]!.query).toEqual({ message: "Link is in our profile." });
    expect((await reconcile("instagram.comments.reply", r.outcome === "submitted" ? r.externalId : null, { inReplyTo: c.id })).state).toBe("verified");
  });

  it("a reply to a reply is posted to its top-level comment; a hidden comment is refused without a write", async () => {
    const m = ig.seedMedia({ igId: IG, caption: "Our post" });
    const top = ig.seedComment({ mediaId: m.id, text: "Question", fromId: "17841400000000002", username: "a_buyer" });
    const nested = ig.seedComment({ mediaId: m.id, parentId: top.id, text: "Same question", fromId: "17841400000000003", username: "b_buyer" });
    const r = await exec("instagram.comments.reply", { text: "Answer", inReplyTo: nested.id });
    expect(r.outcome).toBe("submitted");
    expect(router.effects(HOST, "POST")[0]!.path).toBe(`/${top.id}/replies`);
    const hidden = ig.seedComment({ mediaId: m.id, text: "spam", fromId: "17841400000000004", username: "c_user", hidden: true });
    const h = await exec("instagram.comments.reply", { text: "no", inReplyTo: hidden.id });
    expect(h.outcome === "failed" && h.failure.class).toBe("policy_denial");
    expect(router.effects(HOST, "POST")).toHaveLength(1);
  });

  it("a lost reply response is reconciled by exact text under the top-level comment, with one effect", async () => {
    const m = ig.seedMedia({ igId: IG, caption: "Our post" });
    const c = ig.seedComment({ mediaId: m.id, text: "Q", fromId: "17841400000000002", username: "a_buyer" });
    router.inject({ host: HOST, method: "POST", path: `/${c.id}/replies`, kind: "timeout_after_success" });
    expect((await exec("instagram.comments.reply", { text: "A", inReplyTo: c.id })).outcome).toBe("unknown");
    expect((await reconcile("instagram.comments.reply", null, { text: "A", inReplyTo: c.id })).state).toBe("verified");
    expect(router.effects(HOST, "POST")).toHaveLength(1);
  });
});

describe("Instagram adapter: reads and metrics", () => {
  it("inbound read returns new comments and replies by others with thread ids and advances the cursor", async () => {
    const m = ig.seedMedia({ igId: IG, caption: "Our post", timestamp: "2027-01-01T10:00:00+0000" });
    const top = ig.seedComment({ mediaId: m.id, text: "Is this for agencies?", fromId: "17841400000000002", username: "a_buyer", timestamp: "2027-01-02T10:00:00+0000" });
    ig.seedComment({ mediaId: m.id, parentId: top.id, text: "Yes.", fromId: IG, username: "test_marketplace", timestamp: "2027-01-02T10:05:00+0000" });
    const reply = ig.seedComment({ mediaId: m.id, parentId: top.id, text: "Thanks", fromId: "17841400000000002", username: "a_buyer", timestamp: "2027-01-02T10:10:00+0000" });
    const r = await read({ operation: "instagram.comments.read", accountId: "acct-ig", externalAccountId: IG, cursor: {}, params: {} });
    expect(r.items.map((i) => i.text)).toEqual(["Is this for agencies?", "Thanks"]);
    expect(r.items[0]!.meta).toMatchObject({ threadId: m.id, commentId: top.id, mediaId: m.id });
    expect(r.items[1]!.meta).toMatchObject({ threadId: top.id, commentId: reply.id, parentId: top.id });
    expect(r.items[0]!.author).toBe("a_buyer");
    expect(r.cursor).toEqual({ since: "2027-01-02T10:10:00.000Z" });
    const again = await read({ operation: "instagram.comments.read", accountId: "acct-ig", externalAccountId: IG, cursor: r.cursor, params: {} });
    expect(again.items).toHaveLength(0);
  });

  it("a read failure throws with its failure class", async () => {
    creds["acct-ig"] = "expired-token";
    await expect(read({ operation: "instagram.comments.read", accountId: "acct-ig", externalAccountId: IG, cursor: {}, params: {} })).rejects.toMatchObject({ failure: { class: "auth_expired" } });
  });

  it("maps media insights to metrics; unavailable metrics are null; an unsupported metric falls back per metric", async () => {
    const m = ig.seedMedia({ igId: IG, caption: "measured", insights: { views: 1_200, reach: 800, likes: 40, comments: 5, shares: 3, saved: 9, total_interactions: 57 } });
    const bare = ig.seedMedia({ igId: IG, caption: "fresh" });
    const out = await instagramAdapter.metrics!(ctx, { operation: "instagram.media.publish", accountId: "acct-ig", externalAccountId: IG, externalIds: [m.id, bare.id] });
    const get = (id: string, metric: string) => out.items.find((i) => i.externalId === id && i.metric === metric)?.value;
    expect(get(m.id, "views")).toBe(1_200);
    expect(get(m.id, "impressions")).toBe(1_200);
    expect(get(m.id, "reach")).toBe(800);
    expect(get(m.id, "engagements")).toBe(57);
    expect(get(m.id, "saves")).toBe(9);
    expect(get(m.id, "reposts")).toBeNull();
    expect(get(m.id, "clicks")).toBeNull();
    expect(get(bare.id, "views")).toBeNull();
    // The read is the documented media insights operation.
    const spec = INSTAGRAM_OPERATIONS.find((o) => o.id === "instagram.media.insights")!;
    expect(spec.readKind).toBe("metrics");
    expect(router.ledger.some((e) => e.method === spec.endpoint.method && e.path === `/${m.id}/insights`)).toBe(true);

    router.inject({ host: HOST, method: "GET", path: `/${m.id}/insights`, kind: "status", status: 400, body: { error: { message: "(#100) metric not supported", type: "OAuthException", code: 100 } } });
    const again = await instagramAdapter.metrics!(ctx, { operation: "instagram.media.publish", accountId: "acct-ig", externalAccountId: IG, externalIds: [m.id] });
    expect(again.items.find((i) => i.metric === "likes")?.value).toBe(40);
  });

  it("probe is read-only", async () => {
    const r = await instagramAdapter.probe!(ctx, { operation: "instagram.media.publish", accountId: "acct-ig", externalAccountId: IG });
    expect(r.ok).toBe(true);
    expect(router.ledger.every((e) => e.method === "GET")).toBe(true);
  });
});
