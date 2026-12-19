/**
 * Contract tests: the real TikTok adapter against the TikTok emulator through the fetch router.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../../packages/emulators/src/router";
import { createTikTokEmulator, type TikTokEmulator } from "../../../packages/emulators/src/tiktok";
import { HOSTS, TIKTOK_OPERATIONS, tiktokAdapter } from "@/providers/tiktok";
import { publicPostIds } from "@/providers/tiktok/adapter";
import type { ProviderContext } from "@/providers/types";

const HOST = "tiktok.emulator.local";
const OPEN_ID = "-000testopenid000";
const VIDEO = "https://media.example-cdn.test/verified/clip-1.mp4";

let now: Date;
let router: Router;
let tt: TikTokEmulator;
let creds: Record<string, string | null>;
let ctx: ProviderContext;

beforeEach(() => {
  now = new Date("2027-01-04T12:00:00Z");
  router = createRouter();
  tt = createTikTokEmulator({ now: () => now });
  router.register(HOST, tt.handle);
  tt.tokens.set("act.made-up-token", { openId: OPEN_ID, scopes: new Set(["video.publish", "video.list"]) });
  tt.addCreator({ openId: OPEN_ID, username: "testbrand", nickname: "Test Brand", privateAccount: true });
  tt.client.verifiedPrefixes = ["https://media.example-cdn.test/verified/"];
  creds = { "acct-tt": "act.made-up-token" };
  ctx = { fetch: router.fetch, baseUrl: (k) => `https://${k}.emulator.local`, credential: async (id) => creds[id] ?? null, now: () => now };
});

const exec = (payload: Record<string, unknown>) => tiktokAdapter.execute(ctx, { operation: "tiktok.video.publish", accountId: "acct-tt", externalAccountId: OPEN_ID, actionKey: "act-1", payload });
const reconcile = (externalId: string | null, payload: Record<string, unknown>) => tiktokAdapter.reconcile(ctx, { operation: "tiktok.video.publish", accountId: "acct-tt", externalAccountId: OPEN_ID, actionKey: "act-1", externalId, contentHash: "h", publicUrl: null, payload });
const inits = () => router.effects(HOST, "POST", "/v2/post/publish/video/init/");
const audited = () => {
  tt.client.audited = true;
  tt.creators.get(OPEN_ID)!.privateAccount = false;
};

describe("TikTok adapter: operation declarations", () => {
  it("records the audit restriction and the inbox alternative", () => {
    expect(HOSTS).toEqual({ tiktok: "https://open.tiktokapis.com" });
    const pub = TIKTOK_OPERATIONS.find((o) => o.id === "tiktok.video.publish")!;
    expect(pub).toMatchObject({ channel: "tiktok", spendEffect: "none", actionKinds: ["original"], verification: "provider_read", isRead: false });
    expect(pub.restriction.automated).toBe("not_allowed");
    expect(pub.restriction.alternative).toMatch(/inbox.*never counted as delivered/s);
    expect(pub.restriction.conditions.join(" ")).toMatch(/SELF_ONLY/);
    expect(pub.textLimit?.maxChars).toBe(2_200);
    expect(pub.limits?.perDay).toBe(15);
    const q = TIKTOK_OPERATIONS.find((o) => o.id === "tiktok.video.query")!;
    expect(q).toMatchObject({ isRead: true, readKind: "metrics", spendEffect: "none" });
    for (const op of TIKTOK_OPERATIONS) {
      expect(op.endpoint.url).toMatch(/^https:\/\/open\.tiktokapis\.com\/v2\//);
      expect(op.endpoint.docs).toMatch(/^https:\/\/developers\.tiktok\.com\/doc\//);
      expect(op.restriction.sources.every((s) => s.readAt === "2026-12-19")).toBe(true);
    }
  });
});

describe("TikTok adapter: unaudited client", () => {
  it("queries creator info, sends every safety field explicitly, and a SELF_ONLY post is delivered_not_public", async () => {
    const r = await exec({ videoUrl: VIDEO, title: "How we brief a video editor #tips", privacyLevel: "SELF_ONLY" });
    expect(r.outcome).toBe("submitted");
    expect(router.ledger.map((e) => e.path)).toEqual(["/v2/post/publish/creator_info/query/", "/v2/post/publish/video/init/"]);
    expect(inits()).toHaveLength(1);
    expect(inits()[0]!.body).toEqual({
      post_info: { privacy_level: "SELF_ONLY", title: "How we brief a video editor #tips", disable_comment: false, disable_duet: false, disable_stitch: false, brand_organic_toggle: true, brand_content_toggle: false, is_aigc: true },
      source_info: { source: "PULL_FROM_URL", video_url: VIDEO },
    });
    const v = await reconcile(r.outcome === "submitted" ? r.externalId : null, { privacyLevel: "SELF_ONLY" });
    expect(v.state).toBe("delivered_not_public");
  });

  it("an unaudited client asking for public visibility gets setup_required", async () => {
    tt.creators.get(OPEN_ID)!.privateAccount = false;
    const r = await exec({ videoUrl: VIDEO, privacyLevel: "PUBLIC_TO_EVERYONE" });
    expect(r.outcome === "failed" && r.failure.class).toBe("setup_required");
    expect(inits()).toHaveLength(0);
  });

  it("a lost response for a private post stays unknown, never not_found", async () => {
    router.inject({ host: HOST, method: "POST", path: "/v2/post/publish/video/init/", kind: "timeout_after_success" });
    const r = await exec({ videoUrl: VIDEO, title: "Private draft", privacyLevel: "SELF_ONLY" });
    expect(r.outcome).toBe("unknown");
    expect((await reconcile(null, { title: "Private draft", privacyLevel: "SELF_ONLY" })).state).toBe("unknown");
    expect(inits()).toHaveLength(1);
  });
});

describe("TikTok adapter: audited client", () => {
  it("verifies only with publicaly_available_post_id, keeping every digit of the int64 id", async () => {
    audited();
    const r = await exec({ videoUrl: VIDEO, title: "Logo brief checklist", privacyLevel: "PUBLIC_TO_EVERYONE" });
    const v = await reconcile(r.outcome === "submitted" ? r.externalId : null, { privacyLevel: "PUBLIC_TO_EVERYONE" });
    expect(v.state).toBe("verified");
    const id = [...tt.videos.keys()][0]!;
    expect(id.length).toBeGreaterThan(16);
    expect(v.state === "verified" && v.externalId).toBe(id);
    expect(v.state === "verified" && v.publicUrl).toBe(`https://www.tiktok.com/@testbrand/video/${id}`);
  });

  it("keeps processing and moderation as submitted, and followers-only as delivered_not_public", async () => {
    audited();
    tt.processingFetches = 1;
    const a = await exec({ videoUrl: VIDEO, privacyLevel: "PUBLIC_TO_EVERYONE" });
    const id = a.outcome === "submitted" ? a.externalId : null;
    expect((await reconcile(id, { privacyLevel: "PUBLIC_TO_EVERYONE" })).state).toBe("submitted");
    tt.moderationPending = true;
    expect((await reconcile(id, { privacyLevel: "PUBLIC_TO_EVERYONE" })).state).toBe("submitted");

    tt.processingFetches = 0;
    const b = await exec({ videoUrl: VIDEO, privacyLevel: "MUTUAL_FOLLOW_FRIENDS" });
    expect((await reconcile(b.outcome === "submitted" ? b.externalId : null, { privacyLevel: "MUTUAL_FOLLOW_FRIENDS" })).state).toBe("delivered_not_public");
  });

  it("a timeout after success is unknown; reconcile finds exactly one public video by title", async () => {
    audited();
    router.inject({ host: HOST, method: "POST", path: "/v2/post/publish/video/init/", kind: "timeout_after_success" });
    const r = await exec({ videoUrl: VIDEO, title: "Three ways to brief a designer", privacyLevel: "PUBLIC_TO_EVERYONE" });
    expect(r.outcome).toBe("unknown");
    // TikTok processes the pulled video; once public it is listed.
    for (const p of tt.publishes.values()) await reconcile(p.publishId, { privacyLevel: "PUBLIC_TO_EVERYONE" });
    const v = await reconcile(null, { title: "Three ways to brief a designer", privacyLevel: "PUBLIC_TO_EVERYONE" });
    expect(v.state).toBe("verified");
    expect(inits()).toHaveLength(1);
  });

  it("a 5xx on init is unknown", async () => {
    audited();
    router.inject({ host: HOST, method: "POST", path: "/v2/post/publish/video/init/", kind: "status", status: 500, body: { data: {}, error: { code: "internal_error", message: "x", log_id: "1" } } });
    expect((await exec({ videoUrl: VIDEO, privacyLevel: "PUBLIC_TO_EVERYONE" })).outcome).toBe("unknown");
  });
});

describe("TikTok adapter: validation and errors", () => {
  it("requires an explicit privacy level and a URL, with no call", async () => {
    const a = await exec({ videoUrl: VIDEO });
    expect(a.outcome === "failed" && a.failure.class).toBe("policy_denial");
    const b = await exec({ privacyLevel: "SELF_ONLY" });
    expect(b.outcome === "failed" && b.failure.class).toBe("content_defect");
    const c = await exec({ videoUrl: VIDEO, privacyLevel: "SELF_ONLY", paidPartnership: true });
    expect(c.outcome === "failed" && c.failure.class).toBe("content_defect");
    expect(router.ledger).toHaveLength(0);
  });

  it("refuses a privacy level the creator does not offer, after creator info only", async () => {
    tt.creators.get(OPEN_ID)!.privacyOptions = ["SELF_ONLY"];
    const r = await exec({ videoUrl: VIDEO, privacyLevel: "FOLLOWER_OF_CREATOR" });
    expect(r.outcome === "failed" && r.failure.class).toBe("policy_denial");
    expect(inits()).toHaveLength(0);
  });

  it("honours the creator's disabled interactions and maximum duration", async () => {
    Object.assign(tt.creators.get(OPEN_ID)!, { commentDisabled: true, maxDurationSec: 60 });
    await exec({ videoUrl: VIDEO, privacyLevel: "SELF_ONLY", disableComment: false });
    expect(inits()[0]!.body.post_info.disable_comment).toBe(true);
    const r = await exec({ videoUrl: VIDEO, privacyLevel: "SELF_ONLY", durationSec: 90 });
    expect(r.outcome === "failed" && r.failure.class).toBe("content_defect");
  });

  it("a missing credential fails with no call", async () => {
    creds = {};
    const r = await exec({ videoUrl: VIDEO, privacyLevel: "SELF_ONLY" });
    expect(r.outcome === "failed" && r.failure.class).toBe("missing_credential");
    expect(router.ledger).toHaveLength(0);
  });

  it("maps the daily cap reported with HTTP 200 on creator info, before any init", async () => {
    tt.creators.get(OPEN_ID)!.postsToday = 15;
    const r = await exec({ videoUrl: VIDEO, privacyLevel: "SELF_ONLY" });
    expect(r.outcome === "failed" && r.failure.class).toBe("rate_limited");
    expect(r.outcome === "failed" && r.failure.retryAfterSeconds).toBe(86_400);
    expect(router.ledger.filter((e) => e.path === "/v2/post/publish/video/init/")).toHaveLength(0);
  });

  it("maps 429, 401, a missing scope and an unverified URL", async () => {
    tt.limits.initPerMinute = 0;
    const a = await exec({ videoUrl: VIDEO, privacyLevel: "SELF_ONLY" });
    expect(a.outcome === "failed" && a.failure).toMatchObject({ class: "rate_limited", retryAfterSeconds: 60 });
    tt.limits.initPerMinute = 6;

    const b = await exec({ videoUrl: "https://elsewhere.example.test/clip.mp4", privacyLevel: "SELF_ONLY" });
    expect(b.outcome === "failed" && b.failure.class).toBe("setup_required");

    tt.tokens.get("act.made-up-token")!.scopes.delete("video.publish");
    const c = await exec({ videoUrl: VIDEO, privacyLevel: "SELF_ONLY" });
    expect(c.outcome === "failed" && c.failure.class).toBe("setup_required");

    creds["acct-tt"] = "act.unknown-token";
    const d = await exec({ videoUrl: VIDEO, privacyLevel: "SELF_ONLY" });
    expect(d.outcome === "failed" && d.failure.class).toBe("auth_expired");
    expect(inits()).toHaveLength(0);
  });
});

describe("TikTok adapter: metrics and probe", () => {
  it("reads counts for public video ids and nulls everything else", async () => {
    audited();
    const r = await exec({ videoUrl: VIDEO, privacyLevel: "PUBLIC_TO_EVERYONE" });
    const v = await reconcile(r.outcome === "submitted" ? r.externalId : null, { privacyLevel: "PUBLIC_TO_EVERYONE" });
    const id = v.state === "verified" ? v.externalId! : "";
    Object.assign(tt.videos.get(id)!.counts, { view_count: 1_200, like_count: 80, comment_count: 9, share_count: 4 });
    const publishId = r.outcome === "submitted" ? r.externalId : "";
    const { items } = await tiktokAdapter.metrics!(ctx, { operation: "tiktok.video.query", accountId: "acct-tt", externalAccountId: OPEN_ID, externalIds: [id, publishId] });
    const val = (x: string, m: string) => items.find((i) => i.externalId === x && i.metric === m)?.value;
    expect(val(id, "views")).toBe(1_200);
    expect(val(id, "engagements")).toBe(93);
    expect(val(id, "impressions")).toBeNull();
    expect(items.filter((i) => i.externalId === publishId).every((i) => i.value === null)).toBe(true);
  });

  it("probe reads creator info and never posts", async () => {
    const p = await tiktokAdapter.probe!(ctx, { operation: "tiktok.video.publish", accountId: "acct-tt", externalAccountId: OPEN_ID });
    expect(p.ok).toBe(true);
    expect(router.ledger.map((e) => e.path)).toEqual(["/v2/post/publish/creator_info/query/"]);
    expect(tt.publishes.size).toBe(0);
  });

  it("reads int64 ids from raw text", () => {
    expect(publicPostIds('{"data":{"publicaly_available_post_id":[7450000000000000123]}}', [7450000000000000000])).toEqual(["7450000000000000123"]);
    expect(publicPostIds("{}", undefined)).toEqual([]);
  });
});
