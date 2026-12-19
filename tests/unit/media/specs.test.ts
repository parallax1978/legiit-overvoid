/**
 * Media specs: every value is sourced (first-party URL and read date), the chosen value lies inside the documented
 * range, and a form no adapter publishes is marked as such.
 */
import { describe, expect, it } from "vitest";
import { INSTAGRAM_CAROUSEL_MAX_ITEMS, LINKEDIN_DOCUMENT, MEDIA_FORM_IDS, MEDIA_SPECS, mediaSpec } from "@/media/specs";
import { mediaPlanFor, mediaRequestFields, headlineFrom, rightsOf, sourceRightsDefect, withMedia } from "@/media/pipeline";
import type { MediaEntry } from "@/media/entry";

describe("media specs", () => {
  it.each(MEDIA_FORM_IDS)("%s is sourced and internally consistent", (id) => {
    const s = mediaSpec(id);
    expect(s.id).toBe(id);
    expect(s.sources.length).toBeGreaterThan(0);
    for (const src of s.sources) {
      expect(src.url).toMatch(/^https:\/\//);
      expect(src.readAt).toBe("2026-12-19");
    }
    expect(s.platform.length).toBeGreaterThan(20);
    expect(s.choice.length).toBeGreaterThan(20);
    expect(s.width).toBeGreaterThan(0);
    expect(s.height).toBeGreaterThan(0);
    if (s.publishing.supported) expect(s.publishing.operation).toMatch(/\./);
    else expect(s.publishing.operation).toBeNull();
    if (s.kind === "video") {
      if (s.minFps !== null) expect(s.fps).toBeGreaterThanOrEqual(s.minFps);
      if (s.maxFps !== null) expect(s.fps).toBeLessThanOrEqual(s.maxFps);
      expect(s.width).toBeLessThanOrEqual(1920);
      expect(s.audio.sampleRate).toBe(48_000);
    } else {
      expect(s.contentTypes.length).toBeGreaterThan(0);
    }
  });

  it("documented values are kept as documented", () => {
    expect(MEDIA_SPECS["instagram.feed_image"]).toMatchObject({ width: 1440, height: 1800, maxBytes: 8 * 1024 * 1024, contentTypes: ["image/jpeg"] });
    expect(MEDIA_SPECS["pinterest.pin"]).toMatchObject({ width: 1000, height: 1500 });
    expect(MEDIA_SPECS["youtube.thumbnail"]).toMatchObject({ width: 3840, height: 2160 });
    expect(MEDIA_SPECS["youtube.short"]).toMatchObject({ maxSeconds: 180, minFps: null, maxFps: null });
    expect(MEDIA_SPECS["tiktok.video"]).toMatchObject({ maxSeconds: 600, minFps: 23, maxFps: 60 });
    expect(MEDIA_SPECS["linkedin.image"]).toMatchObject({ maxBytes: null, maxPixelsExclusive: 36_152_320 });
    expect(MEDIA_SPECS["bluesky.image"].maxBytes).toBe(2_000_000);
    expect(INSTAGRAM_CAROUSEL_MAX_ITEMS).toBe(20);
    expect(LINKEDIN_DOCUMENT.maxPages).toBe(300);
  });
});

describe("media plan and request mapping", () => {
  const wo = (operation: string, channel: string, meta: Record<string, unknown> = {}, role = "copywriter") => ({ id: "w", role, operation, channel, angle: "a", account_id: null, meta });

  it("maps operations to forms; Facebook and Threads when their image arm or the work order asks; replies never", () => {
    expect(mediaPlanFor(wo("instagram.media.publish", "instagram"))).toEqual({ formId: "instagram.feed_image", kind: "image" });
    expect(mediaPlanFor(wo("instagram.media.publish", "instagram", { vertical: true }))).toEqual({ formId: "instagram.reel", kind: "video" });
    expect(mediaPlanFor(wo("tiktok.video.publish", "tiktok"))).toEqual({ formId: "tiktok.video", kind: "video" });
    expect(mediaPlanFor(wo("youtube.videos.insert", "youtube"))).toEqual({ formId: "youtube.short", kind: "video" });
    expect(mediaPlanFor(wo("pinterest.pins.create", "pinterest"))).toEqual({ formId: "pinterest.pin", kind: "image" });
    expect(mediaPlanFor(wo("youtube.videos.update", "youtube"))).toBeNull();
    expect(mediaPlanFor(wo("youtube.videos.update", "youtube", { newThumbnail: true }))).toEqual({ formId: "youtube.thumbnail", kind: "image" });
    expect(mediaPlanFor(wo("facebook.page.posts.create", "facebook"))).toBeNull();
    expect(mediaPlanFor(wo("facebook.page.posts.create", "facebook", { mediaForm: "facebook.photo" }))).toEqual({ formId: "facebook.photo", kind: "image" });
    expect(mediaPlanFor({ ...wo("facebook.page.posts.create", "facebook"), variant: { image: true } })).toEqual({ formId: "facebook.photo", kind: "image" });
    expect(mediaPlanFor({ ...wo("facebook.page.posts.create", "facebook"), variant: { image: false } })).toBeNull();
    expect(mediaPlanFor({ ...wo("threads.posts.create", "threads"), variant: { image: true } })).toEqual({ formId: "threads.image", kind: "image" });
    expect(mediaPlanFor({ ...wo("threads.replies.create", "threads", {}, "responder"), variant: { image: true } })).toBeNull();
    expect(mediaPlanFor(wo("x.posts.create", "x", { mediaForm: "x.image" }))).toBeNull(); // no adapter publishes it
    expect(mediaPlanFor(wo("instagram.comments.reply", "instagram", {}, "responder"))).toBeNull();
  });

  const entry: MediaEntry = { url: "https://media.overvoid.test/media/a.mp4", type: "video", width: 1080, height: 1920, contentType: "video/mp4", mimeType: "video/mp4", sha256: "a".repeat(64), bytes: 10, rights: [{ id: "a".repeat(64), licensed: true, kind: "own_render", holder: "x", basis: "owned" }], form: "tiktok.video", store: "memory", key: "media/a.mp4", origin: "clip", seconds: 12.2, hasAudio: true, imageText: [], captions: [{ start: 0, end: 1, text: "Hello" }, { start: 1, end: 2, text: "there" }], kit: { id: "neutral-default", neutralDefault: true } };

  it("fills the fields each adapter reads", () => {
    expect(mediaRequestFields("tiktok.video.publish", [entry])).toMatchObject({ videoUrl: entry.url, durationSec: 13 });
    expect(mediaRequestFields("pinterest.pins.create", [entry])).toMatchObject({ imageUrl: entry.url });
    expect(mediaRequestFields("youtube.videos.update", [entry])).toMatchObject({ thumbnailUrl: entry.url });
    expect(mediaRequestFields("facebook.page.posts.create", [entry])).toMatchObject({ link: null, media: [entry] });
    expect(mediaRequestFields("threads.posts.create", [entry])).toMatchObject({ link: null });
    expect(mediaRequestFields("instagram.media.publish", [])).toEqual({});
  });

  it("content carries the media, its on-image text and captions; rights merge by id", () => {
    const c = withMedia({ channel: "tiktok", form: "vertical_video", title: null, text: "t", links: [] }, [entry]);
    expect(c.media).toEqual([entry]);
    expect(c.captions).toBe("Hello there");
    expect(rightsOf([entry, entry])).toHaveLength(1);
    expect(headlineFrom({ title: null, text: "Hire an SEO freelancer today. More text https://legiit.com #seo" })).toBe("Hire an SEO freelancer today.");
  });

  it("source rights: owned or licensed, holder and recorder named, unexpired, not revoked", () => {
    const now = new Date("2027-01-04T12:00:00Z");
    const ok = { holder: "Legiit", basis: "owned", recordedBy: "owner@example.test", recordedAt: "2027-01-01" };
    expect(sourceRightsDefect({ rights: ok, revoked_at: null }, now)).toBeNull();
    expect(sourceRightsDefect({ rights: ok, revoked_at: now }, now)?.code).toBe("rights_revoked");
    expect(sourceRightsDefect({ rights: { ...ok, basis: "found online" }, revoked_at: null }, now)?.code).toBe("rights_missing");
    expect(sourceRightsDefect({ rights: { ...ok, basis: "licensed" }, revoked_at: null }, now)?.code).toBe("rights_missing");
    expect(sourceRightsDefect({ rights: { ...ok, recordedBy: "" }, revoked_at: null }, now)?.code).toBe("rights_missing");
    expect(sourceRightsDefect({ rights: { ...ok, expiresAt: "2026-12-31" }, revoked_at: null }, now)?.code).toBe("rights_expired");
  });
});
