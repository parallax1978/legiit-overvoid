/**
 * Contract tests: the real YouTube adapter against the YouTube emulator through the fetch router. The router's ledger
 * is the judge of what reached the provider, so a test can count external calls exactly.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../../packages/emulators/src/router";
import { createYoutubeEmulator, type YoutubeEmulator, type YoutubeVideoRecord } from "../../../packages/emulators/src/youtube";
import { youtubeAdapter, YOUTUBE_OPERATIONS, HOSTS } from "@/providers/youtube";
import { secondsUntilPacificMidnight, snippetState, uploadMarker, watchUrl, youtubeStateHash, retentionPeaks } from "@/providers/youtube/adapter";
import type { ProviderContext } from "@/providers/types";

const ME = "UCmychannel0000000000000";
const AGENCY = "UCagencychannel000000001";
const HIDDEN = "UChiddensubs000000000002";
const VIEWER = "UCviewer0000000000000003";
const HOST = "youtube.emulator.local";
const AHOST = "youtubeanalytics.emulator.local";
const MEDIA = "media.emulator.local";

let now: Date;
let router: Router;
let yt: YoutubeEmulator;
let creds: Record<string, string | null>;
let ctx: ProviderContext;

beforeEach(() => {
  now = new Date("2027-01-04T12:00:00Z"); // 04:00 Pacific (PST, UTC-8)
  router = createRouter();
  yt = createYoutubeEmulator({ now: () => now });
  router.register(HOST, yt.handle);
  router.register(AHOST, yt.handle);
  router.register(MEDIA, (req) =>
    req.url.pathname === "/clip.mp4" ? { status: 200, body: "FAKE-MP4-BYTES-0123456789", headers: { "content-type": "video/mp4" } } : req.url.pathname === "/thumb.jpg" ? { status: 200, body: "JPEG-IMAGE-DATA", headers: { "content-type": "image/jpeg" } } : { status: 404, body: "missing" },
  );
  yt.addChannel({ id: ME, title: "Legiit", subscribers: 9_000 });
  yt.addChannel({ id: AGENCY, title: "Agency Growth", subscribers: 12_000, description: "SEO help for agencies. Business: hello@agencygrowth.example", country: "US", customUrl: "@agencygrowth" });
  yt.addChannel({ id: HIDDEN, title: "Quiet Channel", subscribers: 700, hiddenSubscriberCount: true });
  yt.addChannel({ id: VIEWER, title: "A Viewer" });
  yt.tokens.set("yt-user-token", ME);
  yt.tokens.set("viewer-token", VIEWER);
  yt.apiKeys.add("yt-api-key");
  creds = { "acct-yt": "yt-user-token", "app:youtube": "yt-api-key" };
  ctx = { fetch: router.fetch, baseUrl: (k) => `https://${k}.emulator.local`, credential: async (id) => creds[id] ?? null, now: () => now };
});

const exec = (operation: string, payload: Record<string, unknown>, actionKey = "act-1") => youtubeAdapter.execute(ctx, { operation, accountId: "acct-yt", externalAccountId: ME, actionKey, payload });
const reconcile = (operation: string, externalId: string | null, payload: Record<string, unknown>, actionKey = "act-1") =>
  youtubeAdapter.reconcile(ctx, { operation, accountId: "acct-yt", externalAccountId: ME, actionKey, externalId, contentHash: "h", publicUrl: null, payload });
const read = (operation: string, params: Record<string, unknown> = {}, cursor: Record<string, unknown> = {}) => youtubeAdapter.read!(ctx, { operation, accountId: "acct-yt", externalAccountId: ME, cursor, params });
const failureClass = (r: Awaited<ReturnType<typeof exec>>) => (r.outcome === "failed" ? r.failure.class : r.outcome);
const UPLOAD = { title: "How to hire an SEO freelancer", text: "A buyer's checklist for hiring SEO help. https://legiit.com/categories/seo", media: [{ url: "https://media.emulator.local/clip.mp4" }] };
const daysFrom = (start: string, views: number[]) => views.map((v, i) => ({ day: new Date(Date.parse(`${start}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10), views: v }));

describe("YouTube adapter: operation declarations", () => {
  it("declares exactly the operations the system references, each fully tagged", () => {
    expect(YOUTUBE_OPERATIONS.map((o) => o.id).sort()).toEqual(["youtube.channel.history", "youtube.channel.videos", "youtube.comments.read", "youtube.comments.reply", "youtube.live.upcoming", "youtube.search.list", "youtube.videos.insert", "youtube.videos.update"]);
    for (const op of YOUTUBE_OPERATIONS) {
      expect(op.channel).toBe("youtube");
      expect(op.spendEffect).toBe("none");
      expect(op.restriction.sources.length).toBeGreaterThan(0);
      for (const s of op.restriction.sources) expect(s).toEqual({ url: expect.stringMatching(/^https:\/\/developers\.google\.com\/youtube\//), readAt: "2026-12-19" });
      expect(op.endpoint.docs).toMatch(/^https:\/\/developers\.google\.com\/youtube\//);
      expect(op.endpoint.url).toMatch(/^https:\/\/(youtube|youtubeanalytics)\.googleapis\.com\//);
      expect(op.limits?.source.url).toMatch(/^https:\/\/developers\.google\.com\/youtube\//);
      if (op.isRead) {
        expect(op.verification).toBe("none");
        expect(op.actionKinds).toEqual([]);
      } else {
        expect(op.verification).toBe("provider_read");
        expect(op.actionKinds.length).toBeGreaterThan(0);
      }
    }
    const by = Object.fromEntries(YOUTUBE_OPERATIONS.map((o) => [o.id, o]));
    expect(by["youtube.search.list"]!.readKind).toBe("discovery");
    expect(by["youtube.channel.videos"]!.readKind).toBe("discovery");
    expect(by["youtube.channel.history"]!.readKind).toBe("history");
    expect(by["youtube.comments.read"]!.readKind).toBe("inbound");
    expect(by["youtube.live.upcoming"]!.readKind).toBe("discovery");
    expect(by["youtube.videos.insert"]!.actionKinds).toEqual(["original"]);
    expect(by["youtube.videos.update"]!.actionKinds).toEqual(["modify_published"]);
    expect(by["youtube.comments.reply"]!.actionKinds).toEqual(["reply", "requested_item"]);
    expect(by["youtube.search.list"]!.limits?.perDay).toBe(100);
    expect(by["youtube.videos.insert"]!.limits?.perDay).toBe(100);
    expect(by["youtube.live.upcoming"]!.limits?.perDay).toBe(100); // the search.list bucket, shared with youtube.search.list
    expect(by["youtube.live.upcoming"]!.restriction.automated).toBe("allowed_with_conditions");
    expect(by["youtube.search.list"]!.restriction.conditions.join(" ")).toMatch(/derived/);
    expect(HOSTS).toEqual({ youtube: "https://youtube.googleapis.com", youtubeAnalytics: "https://youtubeanalytics.googleapis.com" });
    expect(youtubeAdapter.hostKeys).toEqual(["youtube", "youtubeAnalytics"]);
  });

  it("computes the quota reset at the next midnight Pacific Time, across daylight saving", () => {
    expect(secondsUntilPacificMidnight(new Date("2027-01-04T12:00:00Z"))).toBe(20 * 3600); // PST
    expect(secondsUntilPacificMidnight(new Date("2027-07-01T12:00:00Z"))).toBe(19 * 3600); // PDT
  });
});

describe("YouTube adapter: uploads (videos.insert, resumable)", () => {
  it("opens a resumable session with explicit privacy and audience fields, sends the bytes once, and verifies by signed-out lookup", async () => {
    const r = await exec("youtube.videos.insert", UPLOAD);
    expect(r.outcome).toBe("submitted");
    const id = r.outcome === "submitted" ? r.externalId : "";
    expect(r.outcome === "submitted" && r.publicUrl).toBe(watchUrl(id));

    const init = router.effects(HOST, "POST", "/upload/youtube/v3/videos");
    expect(init).toHaveLength(1);
    expect(init[0]!.query).toEqual({ uploadType: "resumable", part: "snippet,status" });
    expect(init[0]!.body).toEqual({ snippet: { title: UPLOAD.title, description: UPLOAD.text, tags: [await uploadMarker("act-1")] }, status: { privacyStatus: "public", selfDeclaredMadeForKids: false } });
    const put = router.effects(HOST, "PUT", "/upload/youtube/v3/videos");
    expect(put).toHaveLength(1);
    expect(put[0]!.query.upload_id).toBeTruthy();
    expect(yt.videos.size).toBe(1);
    expect(yt.videos.get(id)!.selfDeclaredMadeForKids).toBe(false);

    const v = await reconcile("youtube.videos.insert", id, UPLOAD);
    expect(v.state).toBe("verified");
    const lookup = router.ledger.at(-1)!;
    expect(lookup.path).toBe("/youtube/v3/videos");
    expect(lookup.query.key).toBe("yt-api-key");
  });

  it("sends the declared disclosures and the requested privacy status", async () => {
    await exec("youtube.videos.insert", { ...UPLOAD, privacyStatus: "unlisted", containsSyntheticMedia: true, hasPaidProductPlacement: false, tags: ["seo", "hiring"], categoryId: "27" });
    const init = router.effects(HOST, "POST", "/upload/youtube/v3/videos")[0]!;
    expect(init.query.part).toBe("snippet,status,paidProductPlacementDetails");
    expect(init.body.status).toEqual({ privacyStatus: "unlisted", selfDeclaredMadeForKids: false, containsSyntheticMedia: true });
    expect(init.body.paidProductPlacementDetails).toEqual({ hasPaidProductPlacement: false });
    expect(init.body.snippet.tags).toEqual(["seo", "hiring", await uploadMarker("act-1")]);
    expect(init.body.snippet.categoryId).toBe("27");
  });

  it("an upload the public cannot see is delivered_not_public, never verified", async () => {
    const unlisted = await exec("youtube.videos.insert", { ...UPLOAD, privacyStatus: "unlisted" }, "a1");
    const a = await reconcile("youtube.videos.insert", unlisted.outcome === "submitted" ? unlisted.externalId : null, UPLOAD, "a1");
    expect(a.state).toBe("delivered_not_public");
    expect(a.evidence.privacyStatus).toBe("unlisted");

    yt.lockUploadsPrivate = true; // private whatever was requested (unaudited-project lock, creator settings)
    const locked = await exec("youtube.videos.insert", UPLOAD, "a2");
    const b = await reconcile("youtube.videos.insert", locked.outcome === "submitted" ? locked.externalId : null, UPLOAD, "a2");
    expect(b.state).toBe("delivered_not_public");
    expect(b.evidence.privacyStatus).toBe("private");

    yt.lockUploadsPrivate = false;
    yt.uploadOutcome = "failed";
    const broken = await exec("youtube.videos.insert", UPLOAD, "a3");
    const c = await reconcile("youtube.videos.insert", broken.outcome === "submitted" ? broken.externalId : null, UPLOAD, "a3");
    expect(c.state).toBe("delivered_not_public");
    expect(c.evidence).toMatchObject({ uploadStatus: "failed", failureReason: "conversion" });
  });

  it("a video still processing, or without an API key for the signed-out check, is confirmed but not verified", async () => {
    yt.uploadOutcome = "uploaded";
    const p = await exec("youtube.videos.insert", UPLOAD, "b1");
    expect((await reconcile("youtube.videos.insert", p.outcome === "submitted" ? p.externalId : null, UPLOAD, "b1")).state).toBe("submitted");
    yt.uploadOutcome = "processed";
    const q = await exec("youtube.videos.insert", UPLOAD, "b2");
    creds["app:youtube"] = null;
    expect((await reconcile("youtube.videos.insert", q.outcome === "submitted" ? q.externalId : null, UPLOAD, "b2")).state).toBe("submitted");
  });

  it("a timeout after the bytes took effect is unknown, never resent, and reconciliation finds the one video by its tag", async () => {
    router.inject({ host: HOST, method: "PUT", path: "/upload/youtube/v3/videos", kind: "timeout_after_success" });
    const r = await exec("youtube.videos.insert", UPLOAD);
    expect(r.outcome).toBe("unknown");
    const v = await reconcile("youtube.videos.insert", null, UPLOAD);
    expect(v.state).toBe("verified");
    expect(v.evidence.matchedOn).toBe("reconciliation tag");
    expect(router.effects(HOST, "PUT", "/upload/youtube/v3/videos")).toHaveLength(1);
    expect(router.effects(HOST, "POST", "/upload/youtube/v3/videos")).toHaveLength(1);
    expect(yt.videos.size).toBe(1);
  });

  it("a 5xx on the bytes is unknown; when nothing was created reconciliation says not found", async () => {
    router.inject({ host: HOST, method: "PUT", path: "/upload/youtube/v3/videos", kind: "status", status: 503 });
    const r = await exec("youtube.videos.insert", UPLOAD);
    expect(r.outcome).toBe("unknown");
    expect((await reconcile("youtube.videos.insert", null, UPLOAD)).state).toBe("not_found");
  });

  it("a failure to open the session is an ordinary failure (no video exists without the bytes)", async () => {
    router.inject({ host: HOST, method: "POST", path: "/upload/youtube/v3/videos", kind: "timeout_before" });
    const r = await exec("youtube.videos.insert", UPLOAD);
    expect(failureClass(r)).toBe("transient");
    expect(router.ledger.some((e) => e.method === "PUT")).toBe(false);
  });

  it("maps quotaExceeded to rate_limited until midnight Pacific, and 401, scopes and the channel upload limit to their classes", async () => {
    yt.quota.uploadCallsPerDay = 0;
    const a = await exec("youtube.videos.insert", UPLOAD, "q1");
    expect(failureClass(a)).toBe("rate_limited");
    expect(a.outcome === "failed" && a.failure.retryAfterSeconds).toBe(20 * 3600);

    yt.quota.uploadCallsPerDay = 100;
    yt.uploadsPerChannelPerDay = 0;
    const b = await exec("youtube.videos.insert", UPLOAD, "q2");
    expect(failureClass(b)).toBe("rate_limited");
    expect(b.outcome === "failed" && b.failure.retryAfterSeconds).toBe(86_400);

    yt.uploadsPerChannelPerDay = Number.POSITIVE_INFINITY;
    yt.readOnlyTokens.add("yt-user-token");
    expect(failureClass(await exec("youtube.videos.insert", UPLOAD, "q3"))).toBe("setup_required");

    creds["acct-yt"] = "revoked-token";
    expect(failureClass(await exec("youtube.videos.insert", UPLOAD, "q4"))).toBe("auth_expired");
    expect(router.effects(HOST, "PUT")).toHaveLength(0);
    expect(yt.videos.size).toBe(0);
  });

  it("a missing credential fails before any call; invalid metadata fails before any download or call", async () => {
    creds["acct-yt"] = null;
    expect(failureClass(await exec("youtube.videos.insert", UPLOAD))).toBe("missing_credential");
    creds["acct-yt"] = "yt-user-token";
    expect(failureClass(await exec("youtube.videos.insert", { ...UPLOAD, title: "x".repeat(101) }))).toBe("content_defect");
    expect(failureClass(await exec("youtube.videos.insert", { ...UPLOAD, title: "Use <b>bold</b>" }))).toBe("content_defect");
    expect(failureClass(await exec("youtube.videos.insert", { ...UPLOAD, media: [] }))).toBe("content_defect");
    expect(failureClass(await exec("youtube.videos.insert", { ...UPLOAD, privacyStatus: "friends" }))).toBe("content_defect");
    expect(router.ledger).toHaveLength(0);
  });
});

describe("YouTube adapter: metadata changes (videos.update, review B)", () => {
  let video: YoutubeVideoRecord;
  let approved: string;
  beforeEach(async () => {
    video = yt.seedVideo({ channelId: ME, title: "Old title", description: "Old description", tags: ["seo", "hiring"], categoryId: "27", defaultLanguage: "en" });
    approved = await youtubeStateHash({ title: "Old title", description: "Old description", tags: ["seo", "hiring"] });
  });
  const change = () => ({ title: "New title", text: "New description", liveTarget: { assetId: video.id, url: watchUrl(video.id), stateHash: approved }, thumbnailUrl: "https://media.emulator.local/thumb.jpg" });

  it("re-reads the live target, writes the snippet with categoryId and carried tags, sets the thumbnail, and verifies by read-back", async () => {
    const r = await exec("youtube.videos.update", change());
    expect(r.outcome === "submitted" && r.externalId).toBe(video.id);
    const writes = router.effects(HOST, "PUT", "/youtube/v3/videos");
    expect(writes).toHaveLength(1);
    expect(writes[0]!.query).toEqual({ part: "snippet" });
    expect(writes[0]!.body).toEqual({ id: video.id, snippet: { title: "New title", description: "New description", tags: ["seo", "hiring"], categoryId: "27", defaultLanguage: "en" } });
    const thumbs = router.effects(HOST, "POST", "/upload/youtube/v3/thumbnails/set");
    expect(thumbs).toHaveLength(1);
    expect(thumbs[0]!.query).toEqual({ videoId: video.id });
    expect(yt.videos.get(video.id)!.thumbnailVersion).toBe(1);
    const v = await reconcile("youtube.videos.update", video.id, change());
    expect(v.state).toBe("verified");
  });

  it("refuses to write when the live target changed since approval", async () => {
    yt.videos.get(video.id)!.title = "Edited by hand";
    const r = await exec("youtube.videos.update", change());
    expect(failureClass(r)).toBe("policy_denial");
    expect(r.outcome === "failed" && r.failure.message).toBe("live target changed since approval");
    expect(router.effects(HOST, "PUT")).toHaveLength(0);
    expect(router.effects(HOST, "POST")).toHaveLength(0);
    expect(yt.videos.get(video.id)!.title).toBe("Edited by hand");
  });

  it("a refused thumbnail leaves the approved snippet live; the retry sets only the thumbnail", async () => {
    yt.noCustomThumbnails.add(ME);
    const a = await exec("youtube.videos.update", change());
    expect(failureClass(a)).toBe("hard_refusal");
    expect(a.outcome === "failed" && a.failure.message).toMatch(/are live; the thumbnail was not set/);
    yt.noCustomThumbnails.delete(ME);
    const b = await exec("youtube.videos.update", change());
    expect(b.outcome).toBe("submitted");
    expect(router.effects(HOST, "PUT", "/youtube/v3/videos")).toHaveLength(1);
    expect(router.effects(HOST, "POST", "/upload/youtube/v3/thumbnails/set")).toHaveLength(1);
  });

  it("a lost thumbnail response leaves the thumbnail unconfirmed (unknown), never verified", async () => {
    router.inject({ host: HOST, method: "POST", path: "/upload/youtube/v3/thumbnails/set", kind: "timeout_after_success" });
    expect((await exec("youtube.videos.update", change())).outcome).toBe("unknown");
    expect((await reconcile("youtube.videos.update", null, change())).state).toBe("unknown");
    // Without a thumbnail the read-back alone decides.
    const { thumbnailUrl: _drop, ...noThumb } = change();
    expect((await reconcile("youtube.videos.update", null, noThumb)).state).toBe("verified");
  });

  it("maps a 429 thumbnail refusal with Retry-After to rate_limited", async () => {
    router.inject({ host: HOST, method: "POST", path: "/upload/youtube/v3/thumbnails/set", kind: "status", status: 429, headers: { "retry-after": "120" }, body: { error: { code: 429, message: "The user has uploaded too many thumbnails recently.", errors: [{ reason: "uploadRateLimitExceeded", domain: "youtube.thumbnail", message: "x" }] } } });
    const r = await exec("youtube.videos.update", change());
    expect(failureClass(r)).toBe("rate_limited");
    expect(r.outcome === "failed" && r.failure.retryAfterSeconds).toBe(120);
  });
});

describe("YouTube adapter: replies (comments.insert, review A)", () => {
  let thread: ReturnType<YoutubeEmulator["seedComment"]>;
  beforeEach(() => {
    const v = yt.seedVideo({ channelId: ME, title: "Hiring a link builder" });
    thread = yt.seedComment({ videoId: v.id, authorChannelId: VIEWER, textOriginal: "Do you have a guide for vetting link builders?" });
  });
  const reply = () => ({ text: "Yes, here it is: https://legiit.com/blog/vetting-link-builders", inReplyTo: thread.id });

  it("posts exactly the reply text under the parent and verifies it on the public thread", async () => {
    const r = await exec("youtube.comments.reply", reply());
    expect(r.outcome).toBe("submitted");
    const sent = router.effects(HOST, "POST", "/youtube/v3/comments");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.query).toEqual({ part: "snippet" });
    expect(sent[0]!.body).toEqual({ snippet: { parentId: thread.id, textOriginal: reply().text } });
    expect(r.outcome === "submitted" && r.publicUrl).toMatch(/&lc=/);
    const v = await reconcile("youtube.comments.reply", r.outcome === "submitted" ? r.externalId : null, reply());
    expect(v.state).toBe("verified");
    expect(v.evidence.signedOutLookup).toBe("reply listed in the public thread");
  });

  it("a timeout after the reply took effect is unknown; reconciliation finds exactly one reply by its text", async () => {
    router.inject({ host: HOST, method: "POST", path: "/youtube/v3/comments", kind: "timeout_after_success" });
    expect((await exec("youtube.comments.reply", reply())).outcome).toBe("unknown");
    const v = await reconcile("youtube.comments.reply", null, reply());
    expect(v.state).toBe("verified");
    expect(router.effects(HOST, "POST", "/youtube/v3/comments")).toHaveLength(1);
  });

  it("a reply held for review is delivered_not_public", async () => {
    yt.newReplyModeration = "heldForReview";
    const r = await exec("youtube.comments.reply", reply());
    const v = await reconcile("youtube.comments.reply", r.outcome === "submitted" ? r.externalId : null, reply());
    expect(v.state).toBe("delivered_not_public");
  });

  it("maps parentCommentNotFound, operationNotSupported and a missing target", async () => {
    expect(failureClass(await exec("youtube.comments.reply", { ...reply(), inReplyTo: "UgNoSuchComment" }))).toBe("not_found");
    const child = yt.seedComment({ videoId: thread.videoId, parentId: thread.id, authorChannelId: VIEWER, textOriginal: "me too" });
    expect(failureClass(await exec("youtube.comments.reply", { ...reply(), inReplyTo: child.id }))).toBe("hard_refusal");
    const before = router.ledger.length;
    expect(failureClass(await exec("youtube.comments.reply", { text: "hello" }))).toBe("policy_denial");
    expect(router.ledger).toHaveLength(before);
    expect(router.effects(HOST, "POST")).toHaveLength(0);
  });
});

describe("YouTube adapter: reads", () => {
  it("search maps videos with views, subscribers, the channel's recent views and the documented paid-placement field", async () => {
    const baseline = [100, 120, 90, 110, 105, 95];
    baseline.forEach((views, i) => yt.seedVideo({ channelId: AGENCY, title: `Weekly update ${i}`, views, publishedAt: `2026-12-${String(10 + i).padStart(2, "0")}T00:00:00Z` }));
    const outlier = yt.seedVideo({ channelId: AGENCY, title: "SEO audit checklist for small stores", description: "Everything we check in an SEO audit, step by step.", views: 5_000, likes: 200, comments: 40, hasPaidProductPlacement: false, publishedAt: "2026-12-30T00:00:00Z" });
    const sponsored = yt.seedVideo({ channelId: HIDDEN, title: "Our SEO audit tool review", views: 300, hasPaidProductPlacement: true });
    yt.seedVideo({ channelId: HIDDEN, title: "Unrelated cooking video", views: 50 });

    const r = await read("youtube.search.list", { query: "seo audit" });
    expect(r.items).toHaveLength(2);
    const a = r.items.find((i: any) => i.externalId === outlier.id) as any;
    expect(a).toMatchObject({ kind: "video", url: watchUrl(outlier.id), author: "Agency Growth", metrics: { views: 5_000, likes: 200, comments: 40 } });
    expect(a.text).toMatch(/^SEO audit checklist for small stores\n\nEverything we check/);
    expect(a.meta).toMatchObject({ channelId: AGENCY, channelTitle: "Agency Growth", subscribers: 12_000, sponsored: false, topic: null, channelDescription: "SEO help for agencies. Business: hello@agencygrowth.example", channelCountry: "US", channelUrl: "https://www.youtube.com/@agencygrowth" });
    expect([...a.meta.channelRecentViews].sort()).toEqual([...baseline].sort());
    const b = r.items.find((i: any) => i.externalId === sponsored.id) as any;
    expect(b.meta.subscribers).toBeNull();
    expect(b.meta).toMatchObject({ channelDescription: "", channelCountry: null, channelUrl: `https://www.youtube.com/channel/${HIDDEN}` });
    expect(b.meta.sponsored).toBe(true);
    expect(b.meta.channelRecentViews).toEqual([50]);

    const search = router.ledger.filter((e) => e.path === "/youtube/v3/search");
    expect(search).toHaveLength(1);
    expect(search[0]!.query).toMatchObject({ part: "snippet", q: "seo audit", type: "video", maxResults: "50" });
    expect(router.ledger.filter((e) => e.path === "/youtube/v3/channels")).toHaveLength(1);
    expect(router.ledger.every((e) => e.method === "GET")).toBe(true);
  });

  it("search omits `sponsored` when the API returns no paid-placement value, and pages up to maxItems", async () => {
    for (let i = 0; i < 60; i++) yt.seedVideo({ channelId: AGENCY, title: `seo audit tips ${i}`, views: i });
    const r = await read("youtube.search.list", { query: "seo audit", maxItems: 55 });
    expect(r.items).toHaveLength(55);
    expect("sponsored" in ((r.items[0] as any).meta as object)).toBe(false);
    expect(router.ledger.filter((e) => e.path === "/youtube/v3/search")).toHaveLength(2);
  });

  it("a search refused for quota throws rate_limited until midnight Pacific; other failures keep their class", async () => {
    yt.quota.searchCallsPerDay = 0;
    await expect(read("youtube.search.list", { query: "seo" })).rejects.toMatchObject({ failure: { class: "rate_limited", retryAfterSeconds: 20 * 3600 } });
    yt.quota.searchCallsPerDay = 100;
    router.inject({ host: HOST, path: "/youtube/v3/search", kind: "status", status: 503 });
    await expect(read("youtube.search.list", { query: "seo" })).rejects.toMatchObject({ failure: { class: "transient" } });
    creds["acct-yt"] = null;
    await expect(read("youtube.search.list", { query: "seo" })).rejects.toMatchObject({ failure: { class: "missing_credential" } });
  });

  it("own videos carry same-age views from day-level Analytics, retention peaks, and the live-target state hash", async () => {
    const retention = Array.from({ length: 100 }, (_, k) => {
      const i = k + 1;
      const base = (n: number) => 1 - 0.007 * n;
      const w = i > 40 && i <= 45 ? base(40) + 0.04 * (i - 40) : base(i);
      return { ratio: i / 100, audienceWatchRatio: w, relativeRetentionPerformance: 0.6 };
    });
    const fresh = yt.seedVideo({ channelId: ME, title: "Fresh upload", description: "About hiring", tags: ["hiring"], publishedAt: "2027-01-01T10:00:00Z", views: 900, durationSeconds: 200, daily: daysFrom("2027-01-01", [300, 300, 300]), retention });
    const older = [
      yt.seedVideo({ channelId: ME, title: "Older 1", publishedAt: "2026-12-01T18:00:00Z", daily: daysFrom("2026-12-01", [10, 10, 10, 10, 10]) }),
      yt.seedVideo({ channelId: ME, title: "Older 2", publishedAt: "2026-12-02T18:00:00Z", daily: daysFrom("2026-12-02", [20, 20, 20, 20]) }),
      yt.seedVideo({ channelId: ME, title: "Older 3", publishedAt: "2026-12-03T18:00:00Z", daily: daysFrom("2026-12-03", [30, 30, 30, 30]) }),
    ];
    const r = await read("youtube.channel.videos");
    expect(r.items).toHaveLength(4);
    const item = r.items.find((i: any) => i.externalId === fresh.id) as any;
    expect(item.metrics.views).toBe(900);
    expect(item.meta.ageDays).toBe(3);
    expect([...item.meta.sameAgeViews].sort((a: number, b: number) => a - b)).toEqual([30, 60, 90]);
    expect(item.meta.retentionPeaks).toHaveLength(1);
    expect(item.meta.retentionPeaks[0]).toMatchObject({ startSeconds: 80, endSeconds: 90, relativeRetentionPerformance: 0.6 });
    expect(item.meta.retentionPeaks[0].relative).toBeCloseTo(0.92 / 0.72, 3);
    expect(item.meta.stateHash).toBe(await youtubeStateHash(snippetState({ title: "Fresh upload", description: "About hiring", tags: ["hiring"] })));
    expect(item.meta).toMatchObject({ title: "Fresh upload", description: "About hiring", analytics: "ok" });
    expect(item.meta.thumbnail).toMatch(/^https:\/\/i\.ytimg\.com\/vi\//);
    expect(older.length).toBe(3);

    const reports = router.ledger.filter((e) => e.host === AHOST);
    expect(reports.every((e) => e.path === "/v2/reports" && e.query.ids === "channel==MINE" && (e.query.filters ?? "").startsWith("video=="))).toBe(true);
    expect(reports.find((e) => e.query.dimensions === "elapsedVideoTimeRatio" && e.query.filters === `video==${fresh.id}`)?.query.metrics).toBe("audienceWatchRatio,relativeRetentionPerformance");
    expect(reports.filter((e) => e.query.dimensions === "day")).toHaveLength(4);
  });

  it("without the Analytics scope, own videos still come back with the dependent fields empty", async () => {
    yt.seedVideo({ channelId: ME, title: "One", daily: daysFrom("2027-01-01", [1]) });
    yt.noAnalyticsTokens.add("yt-user-token");
    const r = await read("youtube.channel.videos");
    expect(r.items).toHaveLength(1);
    expect((r.items[0] as any).meta).toMatchObject({ sameAgeViews: [], retentionPeaks: [], analytics: "unavailable: setup_required" });
  });

  it("history lists the account's uploads since a date, including non-public ones with their status", async () => {
    yt.seedVideo({ channelId: ME, title: "New public", publishedAt: "2026-12-20T00:00:00Z", views: 40 });
    yt.seedVideo({ channelId: ME, title: "New private", publishedAt: "2026-12-21T00:00:00Z", privacyStatus: "private" });
    yt.seedVideo({ channelId: ME, title: "Too old", publishedAt: "2026-10-01T00:00:00Z" });
    yt.seedVideo({ channelId: AGENCY, title: "Not ours", publishedAt: "2026-12-22T00:00:00Z" });
    const r = await read("youtube.channel.history", { since: "2026-12-01T00:00:00Z" });
    expect(r.items.map((i: any) => i.text).sort()).toEqual(["New private", "New public"]);
    const priv = r.items.find((i: any) => i.text === "New private") as any;
    expect(priv).toMatchObject({ kind: "video", observedAt: "2026-12-21T00:00:00Z", meta: { privacyStatus: "private" } });
  });

  it("comments read returns new threads and replies on own videos (all replies, not only the first five), skips the account's own, and advances the cursor", async () => {
    const v = yt.seedVideo({ channelId: ME, title: "Our video" });
    const c1 = yt.seedComment({ videoId: v.id, authorChannelId: VIEWER, textOriginal: "Great tips", publishedAt: "2027-01-02T00:00:00Z" });
    yt.seedComment({ videoId: v.id, parentId: c1.id, authorChannelId: ME, textOriginal: "Thanks!", publishedAt: "2027-01-02T01:00:00Z" });
    for (let i = 0; i < 7; i++) yt.seedComment({ videoId: v.id, parentId: c1.id, authorChannelId: VIEWER, textOriginal: `follow-up ${i}`, publishedAt: `2027-01-02T0${2 + i}:00:00Z` });
    yt.seedComment({ videoId: v.id, authorChannelId: VIEWER, textOriginal: "How much does an audit cost?", publishedAt: "2027-01-03T00:00:00Z" });
    const elsewhere = yt.seedVideo({ channelId: AGENCY, title: "Not ours" });
    yt.seedComment({ videoId: elsewhere.id, authorChannelId: VIEWER, textOriginal: "elsewhere" });

    const r = await read("youtube.comments.read");
    const texts = r.items.map((i: any) => i.text);
    expect(texts).toHaveLength(9);
    expect(texts).not.toContain("Thanks!");
    expect(texts).not.toContain("elsewhere");
    const followUp = r.items.find((i: any) => i.text === "follow-up 6") as any;
    expect(followUp).toMatchObject({ kind: "reply", author: "A Viewer", meta: { threadId: c1.id, videoId: v.id, parentId: c1.id, authorChannelId: VIEWER } });
    expect((r.items.find((i: any) => i.text === "Great tips") as any).kind).toBe("comment");
    expect(router.ledger.some((e) => e.path === "/youtube/v3/comments" && e.query.parentId === c1.id)).toBe(true);
    expect(r.cursor).toEqual({ since: "2027-01-03T00:00:00.000Z" });

    now = new Date("2027-01-05T12:00:00Z");
    yt.seedComment({ videoId: v.id, parentId: c1.id, authorChannelId: VIEWER, textOriginal: "one more question", publishedAt: "2027-01-05T10:00:00Z" });
    const again = await read("youtube.comments.read", {}, r.cursor);
    expect(again.items.map((i: any) => i.text)).toEqual(["one more question"]);
  });

  it("a failed page fails the whole comments read, so the cursor never skips comments that were not read", async () => {
    const v = yt.seedVideo({ channelId: ME, title: "Our video" });
    const c1 = yt.seedComment({ videoId: v.id, authorChannelId: VIEWER, textOriginal: "Great tips", publishedAt: "2027-01-02T00:00:00Z" });
    for (let i = 0; i < 7; i++) yt.seedComment({ videoId: v.id, parentId: c1.id, authorChannelId: VIEWER, textOriginal: `follow-up ${i}`, publishedAt: `2027-01-02T0${2 + i}:00:00Z` });
    router.inject({ host: HOST, method: "GET", path: "/youtube/v3/comments", kind: "status", status: 503 });
    await expect(read("youtube.comments.read")).rejects.toMatchObject({ failure: { class: "transient" } });
    const r = await read("youtube.comments.read");
    expect(r.items).toHaveLength(8);
  });

  it("retention peaks are the rises of audienceWatchRatio from a trough to the next local maximum", () => {
    const peaks = retentionPeaks([{ ratio: 0.25, watch: 0.5, relative: 0.4 }, { ratio: 0.5, watch: 0.75, relative: 0.7 }, { ratio: 0.75, watch: 0.6, relative: 0.5 }, { ratio: 1, watch: 0.3, relative: 0.5 }], 100);
    expect(peaks).toEqual([{ startSeconds: 25, endSeconds: 50, relative: 1.5, audienceWatchRatio: 0.75, relativeRetentionPerformance: 0.7 }]);
  });
});

describe("YouTube adapter: scheduled live streams (youtube.live.upcoming)", () => {
  const scheduled = (title: string, scheduledStartTime: string | null, extra: Partial<YoutubeVideoRecord> = {}) => yt.seedVideo({ channelId: ME, title, liveBroadcastContent: "upcoming", liveStreamingDetails: { scheduledStartTime }, ...extra });

  it("lists the channel's upcoming live streams with their scheduled times; live, completed and unscheduled ones are not returned", async () => {
    const long = "Bring your questions about hiring SEO help. ".repeat(60);
    const later = scheduled("Live Q&A: hiring an SEO freelancer", "2027-01-12T17:00:00Z", { description: long, liveStreamingDetails: { scheduledStartTime: "2027-01-12T17:00:00Z", scheduledEndTime: "2027-01-12T18:00:00Z" } });
    const sooner = scheduled("Office hours", "2027-01-06T16:00:00Z");
    yt.seedVideo({ channelId: ME, title: "Live now", liveBroadcastContent: "live", liveStreamingDetails: { scheduledStartTime: "2027-01-04T11:00:00Z", actualStartTime: "2027-01-04T11:02:00Z" } });
    yt.seedVideo({ channelId: ME, title: "Last week's stream", liveStreamingDetails: { scheduledStartTime: "2026-12-28T17:00:00Z", actualStartTime: "2026-12-28T17:01:00Z", actualEndTime: "2026-12-28T18:00:00Z" } });
    scheduled("Upcoming without a time", null);
    yt.seedVideo({ channelId: ME, title: "An ordinary upload" });
    scheduled("Another channel's stream", "2027-01-07T16:00:00Z", { channelId: AGENCY });

    const r = await read("youtube.live.upcoming");
    const base = { observedAt: now.toISOString(), kind: "scheduled_live" };
    expect(r.items).toEqual([
      { ...base, externalId: `${sooner.id}@2027-01-06T16:00:00Z`, url: watchUrl(sooner.id), text: "Office hours", meta: { videoId: sooner.id, title: "Office hours", description: "", channelId: ME, channelTitle: "Legiit", scheduledStartTime: "2027-01-06T16:00:00Z", scheduledEndTime: null, liveBroadcastContent: "upcoming" } },
      { ...base, externalId: `${later.id}@2027-01-12T17:00:00Z`, url: watchUrl(later.id), text: "Live Q&A: hiring an SEO freelancer", meta: { videoId: later.id, title: "Live Q&A: hiring an SEO freelancer", description: long.slice(0, 2000), channelId: ME, channelTitle: "Legiit", scheduledStartTime: "2027-01-12T17:00:00Z", scheduledEndTime: "2027-01-12T18:00:00Z", liveBroadcastContent: "upcoming" } },
    ]);
    expect(r.cursor).toEqual({ readAt: now.toISOString() });
    expect(r.usage).toEqual({ reads: 2 });

    const search = router.ledger.filter((e) => e.path === "/youtube/v3/search");
    expect(search).toHaveLength(1);
    expect(search[0]!.query).toEqual({ part: "snippet", channelId: ME, type: "video", eventType: "upcoming", maxResults: "50" });
    const lookups = router.ledger.filter((e) => e.path === "/youtube/v3/videos");
    expect(lookups).toHaveLength(1);
    expect(lookups[0]!.query.part).toBe("snippet,liveStreamingDetails");
    expect(lookups[0]!.query.id!.split(",")).toHaveLength(3); // the two scheduled streams and the one without a time
    expect(router.ledger.some((e) => e.path === "/youtube/v3/channels")).toBe(false);
    expect(router.ledger.every((e) => e.method === "GET")).toBe(true);
  });

  it("judges each video by its current state, so a stream that went live or ended after the search is skipped", async () => {
    const starting = scheduled("Starting now", "2027-01-04T12:00:00Z");
    const cancelled = scheduled("Ended early", "2027-01-05T12:00:00Z");
    const kept = scheduled("Next week", "2027-01-11T15:00:00Z");
    router.register(HOST, (req) => {
      if (req.url.pathname === "/youtube/v3/videos") {
        Object.assign(yt.videos.get(starting.id)!, { liveBroadcastContent: "live", liveStreamingDetails: { scheduledStartTime: "2027-01-04T12:00:00Z", actualStartTime: "2027-01-04T12:00:05Z" } });
        Object.assign(yt.videos.get(cancelled.id)!, { liveBroadcastContent: "none", liveStreamingDetails: { scheduledStartTime: "2027-01-05T12:00:00Z", actualStartTime: "2027-01-04T12:00:05Z", actualEndTime: "2027-01-04T12:01:00Z" } });
      }
      return yt.handle(req);
    });
    const r = await read("youtube.live.upcoming");
    expect(r.items.map((i: any) => i.meta.videoId)).toEqual([kept.id]);
    expect(router.ledger.find((e) => e.path === "/youtube/v3/videos")!.query.id!.split(",").sort()).toEqual([starting.id, cancelled.id, kept.id].sort());
  });

  it("pages search results up to maxItems, looks the videos up 50 at a time, and returns them in scheduled order", async () => {
    for (let i = 0; i < 60; i++) scheduled(`Weekly live ${i}`, new Date(Date.parse("2027-03-01T17:00:00Z") - i * 86_400_000).toISOString());
    const r = await read("youtube.live.upcoming", { maxItems: 55 });
    expect(r.items).toHaveLength(55);
    const search = router.ledger.filter((e) => e.path === "/youtube/v3/search");
    expect(search.map((e) => [e.query.maxResults, typeof e.query.pageToken])).toEqual([["50", "undefined"], ["5", "string"]]);
    expect(router.ledger.filter((e) => e.path === "/youtube/v3/videos").map((e) => e.query.id!.split(",").length)).toEqual([50, 5]);
    expect(r.usage).toEqual({ reads: 4 });
    const starts = r.items.map((i: any) => Date.parse(String(i.meta.scheduledStartTime)));
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
  });

  it("without a stored channel id, finds the account's own channel with channels.list mine=true", async () => {
    const s = scheduled("Office hours", "2027-01-06T16:00:00Z");
    const r = await youtubeAdapter.read!(ctx, { operation: "youtube.live.upcoming", accountId: "acct-yt", externalAccountId: null, cursor: {}, params: {} });
    expect(r.items.map((i: any) => i.meta.videoId)).toEqual([s.id]);
    expect(router.ledger[0]!).toMatchObject({ path: "/youtube/v3/channels", query: { mine: "true" } });
    expect(router.ledger[1]!).toMatchObject({ path: "/youtube/v3/search", query: { channelId: ME, type: "video", eventType: "upcoming" } });
    expect(r.usage).toEqual({ reads: 3 });
  });

  it("maps a rejected token to auth_expired and a used-up search quota to rate_limited; a missing credential makes no call", async () => {
    scheduled("Office hours", "2027-01-06T16:00:00Z");
    creds["acct-yt"] = "revoked-token";
    await expect(read("youtube.live.upcoming")).rejects.toMatchObject({ failure: { class: "auth_expired" } });
    creds["acct-yt"] = "yt-user-token";
    yt.quota.searchCallsPerDay = 0;
    await expect(read("youtube.live.upcoming")).rejects.toMatchObject({ failure: { class: "rate_limited", retryAfterSeconds: 20 * 3600 } });
    creds["acct-yt"] = null;
    const before = router.ledger.length;
    await expect(read("youtube.live.upcoming")).rejects.toMatchObject({ failure: { class: "missing_credential" } });
    expect(router.ledger).toHaveLength(before);
  });

  it("the emulator answers search filter combinations as the errors page documents", async () => {
    const own = scheduled("Private rehearsal", "2027-01-06T16:00:00Z", { privacyStatus: "private" });
    const search = async (query: Record<string, string>, token: string | null = "yt-user-token") => {
      const res = await router.fetch(`https://${HOST}/youtube/v3/search?${new URLSearchParams({ part: "snippet", ...query })}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
      const body = (await res.json()) as any;
      return { status: res.status, reason: body?.error?.errors?.[0]?.reason ?? null, ids: ((body?.items ?? []) as any[]).map((i) => i.id.videoId) };
    };
    expect(await search({ channelId: ME, eventType: "upcoming" })).toMatchObject({ status: 400, reason: "badRequest" }); // eventType needs type=video
    expect(await search({ forMine: "true", type: "video", eventType: "upcoming" })).toMatchObject({ status: 400, reason: "badRequest" }); // forMine with a video filter
    expect(await search({ forMine: "true", type: "video", channelId: ME })).toMatchObject({ status: 400, reason: "badRequest" });
    expect(await search({ forMine: "true", type: "video", key: "yt-api-key" }, null)).toMatchObject({ status: 403, reason: "forbidden" });
    expect(await search({ forMine: "true", type: "video" })).toEqual({ status: 200, reason: null, ids: [own.id] });
    expect(await search({ channelId: ME, type: "video", eventType: "upcoming" })).toEqual({ status: 200, reason: null, ids: [] }); // private: not in a channel search
  });
});

describe("YouTube adapter: metrics", () => {
  it("reads Analytics totals per video; engagements sum likes, comments and shares; unknown is null, never zero", async () => {
    const v = yt.seedVideo({ channelId: ME, title: "Measured", publishedAt: "2027-01-01T10:00:00Z", daily: [{ day: "2027-01-01", views: 100, likes: 5, comments: 2, shares: 1, minutes: 250 }, { day: "2027-01-02", views: 50, likes: 1, comments: 0, shares: 1, minutes: 125 }] });
    const quiet = yt.seedVideo({ channelId: ME, title: "No data yet", publishedAt: "2027-01-04T10:00:00Z" });
    const m = await youtubeAdapter.metrics!(ctx, { operation: "youtube.videos.insert", accountId: "acct-yt", externalAccountId: ME, externalIds: [v.id, quiet.id, "nosuchvideo"] });
    const get = (id: string, metric: string) => m.items.find((i) => i.externalId === id && i.metric === metric)?.value;
    expect(get(v.id, "views")).toBe(150);
    expect(get(v.id, "likes")).toBe(6);
    expect(get(v.id, "engagements")).toBe(6 + 2 + 2);
    expect(get(v.id, "watch_time_minutes")).toBe(375);
    expect(get(v.id, "average_view_seconds")).toBe(150);
    expect(get(v.id, "ctr")).toBeNull();
    expect(get(v.id, "impressions")).toBeNull();
    expect(get(quiet.id, "views")).toBeNull();
    expect(get("nosuchvideo", "views")).toBeNull();
    const reports = router.ledger.filter((e) => e.host === AHOST);
    expect(reports[0]!.query).toMatchObject({ ids: "channel==MINE", filters: `video==${v.id}`, startDate: "2027-01-01", endDate: "2027-01-04", metrics: "views,likes,comments,shares,estimatedMinutesWatched,averageViewDuration" });
  });

  it("reply metrics read the comment's likes; other metrics are null", async () => {
    const v = yt.seedVideo({ channelId: ME, title: "V" });
    const c = yt.seedComment({ videoId: v.id, authorChannelId: ME, textOriginal: "ours", likeCount: 4 });
    const m = await youtubeAdapter.metrics!(ctx, { operation: "youtube.comments.reply", accountId: "acct-yt", externalAccountId: ME, externalIds: [c.id] });
    expect(m.items).toEqual([expect.objectContaining({ metric: "likes", value: 4 }), expect.objectContaining({ metric: "replies", value: null })]);
  });
});

describe("YouTube adapter: probe", () => {
  it("is read-only and checks the channel the token belongs to", async () => {
    const a = await youtubeAdapter.probe!(ctx, { operation: "youtube.videos.insert", accountId: "acct-yt", externalAccountId: ME });
    expect(a.ok).toBe(true);
    const b = await youtubeAdapter.probe!(ctx, { operation: "youtube.channel.videos", accountId: "acct-yt", externalAccountId: ME });
    expect(b.ok).toBe(true);
    expect(router.ledger.some((e) => e.host === AHOST)).toBe(true);
    const c = await youtubeAdapter.probe!(ctx, { operation: "youtube.videos.insert", accountId: "acct-yt", externalAccountId: AGENCY });
    expect(c.ok).toBe(false);
    expect(router.ledger.every((e) => e.method === "GET")).toBe(true);
    expect(router.ledger.every((e) => !e.tookEffect)).toBe(true);
  });
});
