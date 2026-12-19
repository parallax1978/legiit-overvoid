/**
 * Media specifications per publishing form, from each platform's first-party documentation (URL and read date
 * beside every spec). `platform` restates what the documentation says; `choice` says which value inside a
 * documented range we render at, and why. Where a page documents no value, the spec says so and the choice is
 * labelled as ours; no limit is invented.
 *
 * `publishing` records whether an Overvoid adapter can publish this form today, so a spec that no adapter uses is
 * never mistaken for a working path.
 */
import type { ChannelId } from "../core/types";

export interface SourceRef {
  url: string;
  readAt: string;
}
const READ = "2026-12-19";
const s = (url: string): SourceRef => ({ url, readAt: READ });

export const MEDIA_SOURCES = {
  igUserMedia: s("https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/media.md"),
  igContentPublishing: s("https://developers.facebook.com/documentation/instagram-platform/content-publishing.md"),
  fbPagePhotos: s("https://developers.facebook.com/docs/graph-api/reference/page/photos"),
  threadsPosts: s("https://developers.facebook.com/documentation/threads/posts.md"),
  pinterestSpecs: s("https://help.pinterest.com/en/business/article/pinterest-product-specs"),
  youtubeShorts: s("https://support.google.com/youtube/answer/15424877"),
  youtubeThumbnails: s("https://support.google.com/youtube/answer/72431"),
  youtubeEncoding: s("https://support.google.com/youtube/answer/1722171"),
  youtubeThumbnailsSet: s("https://developers.google.com/youtube/v3/docs/thumbnails/set"),
  tiktokMedia: s("https://developers.tiktok.com/doc/content-posting-api-media-requirements"),
  tiktokTransfer: s("https://developers.tiktok.com/doc/content-posting-api-media-transfer-guide"),
  xMedia: s("https://docs.x.com/x-api/media/quickstart/best-practices.md"),
  linkedinImages: s("https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/images-api"),
  linkedinDocuments: s("https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/documents-api"),
  blueskyImages: s("https://raw.githubusercontent.com/bluesky-social/bsky/HEAD/lexicons/app/bsky/embed/images.json"),
} as const;

export type ImageContentType = "image/jpeg" | "image/png";
export type LayoutKind = "card" | "pin" | "thumbnail" | "vertical" | "carousel";

interface BaseSpec {
  id: string;
  channel: ChannelId;
  title: string;
  width: number;
  height: number;
  /** The platform's file size limit in bytes; null where the documentation states none. */
  maxBytes: number | null;
  /** Pixel-count limit where the platform states one instead of dimensions (exclusive). */
  maxPixelsExclusive?: number;
  platform: string;
  choice: string;
  sources: SourceRef[];
  publishing: { supported: boolean; operation: string | null; note: string };
}

export interface ImageSpec extends BaseSpec {
  kind: "image";
  /** Formats the platform accepts, in the order we try them (lossless first where accepted). */
  contentTypes: ImageContentType[];
  /** A PNG above this size is re-encoded as JPEG when JPEG is accepted (a platform recommendation, where one exists). */
  pngMaxBytes?: number;
  layout: LayoutKind;
}

export interface VideoSpec extends BaseSpec {
  kind: "video";
  container: "mp4";
  videoCodec: "h264";
  pixelFormat: "yuv420p";
  fps: number;
  /** Documented frame-rate bounds; null where the platform documents none. */
  minFps: number | null;
  maxFps: number | null;
  minSeconds: number | null;
  maxSeconds: number;
  /** Peak video bitrate we encode to (bits/s), never above the platform maximum where one is documented. */
  maxVideoBitrate: number;
  audio: { codec: "aac"; sampleRate: number; channels: 1 | 2; bitrate: number };
  /** moov before mdat ("Fast Start") and no edit lists, where the platform asks for them. */
  faststart: true;
  noEditLists: true;
  layout: "vertical";
}

export type MediaSpec = ImageSpec | VideoSpec;

const FEED_CANVAS = "1440 × 1800 (4:5)";
const FEED_CHOICE_NO_DIMS = `No dimensions are documented on the page read, so this is our labelled choice: the same ${FEED_CANVAS} canvas as the Instagram feed image, so one layout serves every feed.`;

export const MEDIA_SPECS = {
  "instagram.feed_image": {
    id: "instagram.feed_image", kind: "image", channel: "instagram", title: "Instagram feed image",
    width: 1440, height: 1800, maxBytes: 8 * 1024 * 1024, contentTypes: ["image/jpeg"], layout: "card",
    platform: "JPEG only (extended JPEG such as MPO and JPS not supported); 8 MB maximum; aspect ratio within 4:5 to 1.91:1; width 320 to 1440 (scaled outside that range); sRGB; media on a publicly reachable server.",
    choice: "Width 1440 is the largest width Instagram keeps without scaling; 4:5 is the tallest ratio inside the documented range, which gives on-image text the most room. 8 MB is read as 8 × 1024 × 1024 bytes; our renders are far below it.",
    sources: [MEDIA_SOURCES.igUserMedia, MEDIA_SOURCES.igContentPublishing],
    publishing: { supported: true, operation: "instagram.media.publish", note: "payload.media[0] with type image" },
  },
  "instagram.carousel_slide": {
    id: "instagram.carousel_slide", kind: "image", channel: "instagram", title: "Instagram carousel slide",
    width: 1440, height: 1800, maxBytes: 8 * 1024 * 1024, contentTypes: ["image/jpeg"], layout: "carousel",
    platform: "Each item follows the feed image rules; up to 20 images or videos; all carousel images are cropped to the first image's ratio (default 1:1).",
    choice: "Every slide uses the feed canvas (1440 × 1800, 4:5), so no slide is cropped to the first one's ratio.",
    sources: [MEDIA_SOURCES.igUserMedia, MEDIA_SOURCES.igContentPublishing],
    publishing: { supported: false, operation: null, note: "The Instagram adapter publishes payload.media[0] only (an image or a reel); carousel containers are not wired." },
  },
  "instagram.reel": {
    id: "instagram.reel", kind: "video", channel: "instagram", title: "Instagram reel",
    width: 1080, height: 1920, maxBytes: 300 * 1024 * 1024, container: "mp4", videoCodec: "h264", pixelFormat: "yuv420p", fps: 30, minFps: 23, maxFps: 60, minSeconds: 3, maxSeconds: 15 * 60,
    maxVideoBitrate: 8_000_000, audio: { codec: "aac", sampleRate: 48_000, channels: 2, bitrate: 128_000 }, faststart: true, noEditLists: true, layout: "vertical",
    platform: "MOV or MP4, no edit lists, moov atom at the front; HEVC or H264, progressive, closed GOP, 4:2:0; 23–60 FPS; at most 1920 columns; aspect 0.01:1 to 10:1 with 9:16 recommended; VBR at most 25 Mbps; AAC at most 48 kHz, mono or stereo, 128 kbps; 3 seconds to 15 minutes; 300 MB maximum.",
    choice: "9:16 as recommended at 1080 × 1920 (1080 columns, under 1920); 30 FPS inside 23–60; H.264 peak 8 Mbps (under the 25 Mbps maximum; YouTube's 1080p SDR recommendation, so one encode serves every vertical form); AAC 48 kHz stereo 128 kbps when the clip has sound.",
    sources: [MEDIA_SOURCES.igUserMedia],
    publishing: { supported: true, operation: "instagram.media.publish", note: "payload.media[0] with type video (media_type REELS)" },
  },
  "facebook.photo": {
    id: "facebook.photo", kind: "image", channel: "facebook", title: "Facebook Page photo",
    width: 1440, height: 1800, maxBytes: 10 * 1024 * 1024, contentTypes: ["image/png", "image/jpeg"], pngMaxBytes: 1024 * 1024, layout: "card",
    platform: "JPEG, BMP, PNG, GIF or TIFF; files cannot exceed 10 MB; for PNG, not exceeding 1 MB is recommended; no required dimensions (Facebook resizes); the photo must be at a public URL.",
    choice: `${FEED_CHOICE_NO_DIMS} PNG keeps text sharp and is used while it stays within the 1 MB recommendation; above that the image is JPEG.`,
    sources: [MEDIA_SOURCES.fbPagePhotos],
    publishing: { supported: true, operation: "facebook.page.posts.create", note: "payload.media[0]; a photo post carries no separate link field, the link stays in the caption" },
  },
  "threads.image": {
    id: "threads.image", kind: "image", channel: "threads", title: "Threads image post",
    width: 1440, height: 1800, maxBytes: 8 * 1024 * 1024, contentTypes: ["image/png", "image/jpeg"], layout: "card",
    platform: "JPEG and PNG; 8 MB maximum; aspect ratio limit 10:1; minimum width 320; images above 4096 × 4096 are scaled down; sRGB.",
    choice: `Inside every documented bound. ${FEED_CHOICE_NO_DIMS}`,
    sources: [MEDIA_SOURCES.threadsPosts],
    publishing: { supported: true, operation: "threads.posts.create", note: "payload.media[0]; link_attachment only on text posts, so the link stays in the text" },
  },
  "threads.video": {
    id: "threads.video", kind: "video", channel: "threads", title: "Threads video post",
    width: 1080, height: 1920, maxBytes: 1024 * 1024 * 1024, container: "mp4", videoCodec: "h264", pixelFormat: "yuv420p", fps: 30, minFps: 23, maxFps: 60, minSeconds: null, maxSeconds: 300,
    maxVideoBitrate: 8_000_000, audio: { codec: "aac", sampleRate: 48_000, channels: 2, bitrate: 128_000 }, faststart: true, noEditLists: true, layout: "vertical",
    platform: "MOV or MP4, no edit lists, moov atom at the front; HEVC or H264, progressive, closed GOP, 4:2:0; 23–60 FPS; at most 1920 columns; aspect 0.01:1 to 10:1 with 9:16 recommended; VBR at most 100 Mbps; AAC at most 48 kHz, mono or stereo, 128 kbps; longer than 0 seconds and at most 300 seconds; 1 GB maximum.",
    choice: "Same encode as the Instagram reel (9:16, 1080 × 1920, 30 FPS, H.264 peak 8 Mbps), inside every Threads bound.",
    sources: [MEDIA_SOURCES.threadsPosts],
    publishing: { supported: true, operation: "threads.posts.create", note: "payload.media[0] with type video" },
  },
  "pinterest.pin": {
    id: "pinterest.pin", kind: "image", channel: "pinterest", title: "Pinterest standard Pin",
    width: 1000, height: 1500, maxBytes: 20 * 1024 * 1024, contentTypes: ["image/png", "image/jpeg"], layout: "pin",
    platform: "PNG or JPEG; maximum 20 MB on desktop (32 MB in app); 2:3 recommended, or 1000 × 1500 pixels; Pins taller than 2:3 may be cut off.",
    choice: "The recommended 1000 × 1500 (2:3); the lower 20 MB desktop limit is applied.",
    sources: [MEDIA_SOURCES.pinterestSpecs],
    publishing: { supported: true, operation: "pinterest.pins.create", note: "payload.imageUrl; a person still chooses each Pin (payload.chosenBy), as Pinterest's guidelines require" },
  },
  "youtube.thumbnail": {
    id: "youtube.thumbnail", kind: "image", channel: "youtube", title: "YouTube video thumbnail",
    width: 3840, height: 2160, maxBytes: 50 * 1000 * 1000, contentTypes: ["image/png", "image/jpeg"], layout: "thumbnail",
    platform: "JPG or PNG; videos 3840 × 2160 with a minimum width of 640; 16:9 recommended; at most 50 MB (desktop; mobile also 50 MB for video thumbnails); custom thumbnails need a verified account. thumbnails.set accepts image/jpeg, image/png or application/octet-stream up to 50 MiB.",
    choice: "The documented 3840 × 2160 (16:9). The smaller of the two size limits (50 MB = 50,000,000 bytes) is applied.",
    sources: [MEDIA_SOURCES.youtubeThumbnails, MEDIA_SOURCES.youtubeThumbnailsSet],
    publishing: { supported: true, operation: "youtube.videos.update", note: "payload.thumbnailUrl (thumbnails.set after the approved metadata change; review B)" },
  },
  "youtube.short": {
    id: "youtube.short", kind: "video", channel: "youtube", title: "YouTube Short",
    width: 1080, height: 1920, maxBytes: 256 * 1024 * 1024 * 1024, container: "mp4", videoCodec: "h264", pixelFormat: "yuv420p", fps: 30, minFps: null, maxFps: null, minSeconds: null, maxSeconds: 180,
    maxVideoBitrate: 8_000_000, audio: { codec: "aac", sampleRate: 48_000, channels: 2, bitrate: 128_000 }, faststart: true, noEditLists: true, layout: "vertical",
    platform: "A Short is square or vertical and up to three minutes (uploads after 2024-10-15). Recommended encoding: MP4, no edit lists, moov atom at the front; H.264, progressive, 4:2:0; same frame rate as recorded; 1080p SDR 8 Mbps at 24–30 FPS; AAC-LC (or the RFC 6716 audio codec) at 48 kHz. videos.insert accepts video/* up to 256 GiB.",
    choice: "1080 × 1920 vertical, 30 FPS (a clip keeps its source rate when it lies in 23–60), H.264 peak 8 Mbps as recommended for 1080p, AAC-LC 48 kHz. No minimum length is documented, so none is applied.",
    sources: [MEDIA_SOURCES.youtubeShorts, MEDIA_SOURCES.youtubeEncoding],
    publishing: { supported: true, operation: "youtube.videos.insert", note: "payload.media[0] with an https URL and contentType" },
  },
  "tiktok.video": {
    id: "tiktok.video", kind: "video", channel: "tiktok", title: "TikTok video (Direct Post, PULL_FROM_URL)",
    width: 1080, height: 1920, maxBytes: 4 * 1024 * 1024 * 1024, container: "mp4", videoCodec: "h264", pixelFormat: "yuv420p", fps: 30, minFps: 23, maxFps: 60, minSeconds: null, maxSeconds: 600,
    maxVideoBitrate: 8_000_000, audio: { codec: "aac", sampleRate: 48_000, channels: 2, bitrate: 128_000 }, faststart: true, noEditLists: true, layout: "vertical",
    platform: "MP4 (recommended), WebM or MOV; H.264 (recommended), H.265, VP8 or VP9; 23–60 FPS; 360 to 4096 pixels for both height and width; at most 10 minutes (each creator's own maximum is read from creator_info); at most 4 GB. PULL_FROM_URL needs an https URL on a verified domain or URL prefix, with no redirects.",
    choice: "MP4 and H.264 as recommended; 1080 × 1920 (9:16) inside 360–4096; 30 FPS inside 23–60. The creator's own maximum duration is checked by the adapter at publish time.",
    sources: [MEDIA_SOURCES.tiktokMedia, MEDIA_SOURCES.tiktokTransfer],
    publishing: { supported: true, operation: "tiktok.video.publish", note: "payload.videoUrl (and durationSec); the media host must be verified with TikTok" },
  },
  "x.image": {
    id: "x.image", kind: "image", channel: "x", title: "X image",
    width: 1440, height: 1800, maxBytes: 5 * 1024 * 1024, contentTypes: ["image/png", "image/jpeg"], layout: "card",
    platform: "JPG, PNG, GIF or WEBP; at most 5 MB. The media best-practices page gives no image dimensions (its dimension bounds are for video).",
    choice: FEED_CHOICE_NO_DIMS,
    sources: [MEDIA_SOURCES.xMedia],
    publishing: { supported: false, operation: null, note: "The X adapter creates text posts only; media upload is not wired." },
  },
  "linkedin.image": {
    id: "linkedin.image", kind: "image", channel: "linkedin", title: "LinkedIn image",
    width: 1440, height: 1800, maxBytes: null, maxPixelsExclusive: 36_152_320, contentTypes: ["image/png", "image/jpeg"], layout: "card",
    platform: "JPG, GIF or PNG with fewer than 36,152,320 pixels; uploaded through images?action=initializeUpload. No file size limit is stated on the page.",
    choice: `${FEED_CHOICE_NO_DIMS} The documented limit is in pixels (this canvas has 2,592,000); no byte limit is applied because none is documented.`,
    sources: [MEDIA_SOURCES.linkedinImages],
    publishing: { supported: false, operation: null, note: "The LinkedIn adapter does not upload images (article thumbnails only by existing image URN)." },
  },
  "bluesky.image": {
    id: "bluesky.image", kind: "image", channel: "bluesky", title: "Bluesky image",
    width: 1440, height: 1800, maxBytes: 2_000_000, contentTypes: ["image/png", "image/jpeg"], layout: "card",
    platform: "app.bsky.embed.images: up to 4 images; each blob image/*, maxSize 2,000,000 bytes (formerly 1 MB); alt text required; aspect ratio may be declared.",
    choice: FEED_CHOICE_NO_DIMS,
    sources: [MEDIA_SOURCES.blueskyImages],
    publishing: { supported: false, operation: null, note: "The Bluesky adapter posts text only; blob upload is not wired." },
  },
} as const satisfies Record<string, MediaSpec>;

export type MediaFormId = keyof typeof MEDIA_SPECS;
export const MEDIA_FORM_IDS = Object.keys(MEDIA_SPECS) as MediaFormId[];

export function mediaSpec(id: MediaFormId): MediaSpec {
  return MEDIA_SPECS[id] as MediaSpec;
}

/** LinkedIn document posts (a carousel as a PDF): file type and size limits as documented. */
export const LINKEDIN_DOCUMENT = {
  platform: "PPT, PPTX, DOC, DOCX or PDF; at most 100 MB and 300 pages.",
  maxBytes: 100 * 1024 * 1024,
  maxPages: 300,
  sources: [MEDIA_SOURCES.linkedinDocuments],
  publishing: { supported: false, operation: null, note: "The LinkedIn adapter does not upload documents." },
} as const;

/** Instagram carousels: at most 20 items (content publishing and IG User media references). */
export const INSTAGRAM_CAROUSEL_MAX_ITEMS = 20;
