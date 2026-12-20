/**
 * Video jobs with the real ffmpeg: a 9:16 crop between timestamps with burned-in captions, and a text-only vertical
 * video, each checked by ffprobe and by reading the MP4 boxes. Skipped, with a message, where ffmpeg is absent.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NEUTRAL_KIT } from "@/media/brand";
import { mediaSpec, type VideoSpec } from "@/media/specs";
import { clipCaptions, ffmpegAvailable, ffmpegFromEnv, mp4Boxes, probe, readingSeconds, renderTextVideo, renderVerticalClip, validateVideo, READING_WPM } from "@/media/video";

const cfg = ffmpegFromEnv();
let haveFfmpeg = false;
try {
  execFileSync(cfg.ffmpeg, ["-hide_banner", "-version"], { stdio: "ignore" });
  execFileSync(cfg.ffprobe, ["-hide_banner", "-version"], { stdio: "ignore" });
  haveFfmpeg = true;
} catch {
  console.warn(`[media] ffmpeg/ffprobe not found (${cfg.ffmpeg}, ${cfg.ffprobe}): video tests skipped (they fail instead when OV_REQUIRE_MEDIA_TOOLS is set, as in CI). Set OV_FFMPEG_PATH and OV_FFPROBE_PATH to run them.`);
}

describe("video helpers (no ffmpeg needed)", () => {
  it("captions are the transcript segments overlapping the clip, clipped and shifted to start at zero", () => {
    const t = [{ start: 0, end: 2, text: "before" }, { start: 2, end: 5, text: "first" }, { start: 5, end: 9, text: "second" }, { start: 9, end: 12, text: "after" }];
    expect(clipCaptions(t, 3, 8)).toEqual([{ start: 0, end: 2, text: "first" }, { start: 2, end: 5, text: "second" }]);
  });

  it("reading time follows the cited reading rate", () => {
    expect(READING_WPM).toBe(238);
    expect(readingSeconds(["one two three four five six seven eight nine ten"])).toBe(Math.ceil((10 * 60) / 238));
  });

  it("a missing binary is reported, never faked", async () => {
    const r = await ffmpegAvailable({ ffmpeg: "/nonexistent/ffmpeg", ffprobe: "/nonexistent/ffprobe" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.detail).toMatch(/not available/);
  });

  it("reads MP4 box order and edit lists", () => {
    const box = (type: string, body: Buffer = Buffer.alloc(0)) => {
      const h = Buffer.alloc(8);
      h.writeUInt32BE(8 + body.length, 0);
      h.write(type, 4, "latin1");
      return Buffer.concat([h, body]);
    };
    const fast = Buffer.concat([box("ftyp"), box("moov", box("trak", box("mdia"))), box("mdat")]);
    expect(mp4Boxes(fast)).toEqual({ order: ["ftyp", "moov", "mdat"], hasEditList: false });
    const slow = Buffer.concat([box("ftyp"), box("mdat"), box("moov", box("trak", box("edts", box("elst"))))]);
    expect(mp4Boxes(slow)).toEqual({ order: ["ftyp", "mdat", "moov"], hasEditList: true });
  });
});

// Encoding is CPU-bound and shares the machine with the other suites, so these jobs get more than the default 5 s.
describe.skipIf(!haveFfmpeg && !process.env.OV_REQUIRE_MEDIA_TOOLS)("video jobs with ffmpeg", { timeout: 60_000 }, () => {
  let dir: string;
  let source: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "ov-media-test-"));
    source = join(dir, "source.mp4");
    // An owned synthetic source: a light 16:9 frame at 25 FPS with a 44.1 kHz tone, 8 seconds.
    execFileSync(cfg.ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=0xEEEEEE:size=1280x720:rate=25:duration=8", "-f", "lavfi", "-i", "sine=frequency=440:duration=8:sample_rate=44100", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", source]);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("cuts a 9:16 clip between timestamps with burned-in captions, validated by ffprobe", async () => {
    const spec = mediaSpec("instagram.reel") as VideoSpec;
    const transcript = [{ start: 0, end: 2.5, text: "Before the clip" }, { start: 2.5, end: 4.5, text: "What to check before you hire" }, { start: 4.5, end: 8, text: "Ask for a sample report first" }];
    const r = await renderVerticalClip(cfg, spec, { sourcePath: source, start: 2, end: 6, transcript });
    if (!r.ok) throw new Error(JSON.stringify(r.defects));
    const p = r.video.probe;
    expect(p.formatName).toMatch(/mp4/);
    expect(p.video).toMatchObject({ codec: "h264", width: 1080, height: 1920, pixFmt: "yuv420p", fps: 30 });
    expect(p.audio).toMatchObject({ codec: "aac", sampleRate: 48_000, channels: 2 });
    expect(Math.abs(p.duration - 4)).toBeLessThan(1 / 30 + 0.05);
    expect(r.video.hasAudio).toBe(true);
    expect(mp4Boxes(r.video.bytes)).toMatchObject({ hasEditList: false });
    expect(mp4Boxes(r.video.bytes).order.indexOf("moov")).toBeLessThan(mp4Boxes(r.video.bytes).order.indexOf("mdat"));
    expect(r.video.captions.map((c) => c.text)).toEqual(transcript.map((t) => t.text));
    expect(r.video.captions[0]).toMatchObject({ start: 0, end: 0.5 });
    expect(r.video.imageText).toEqual(transcript.map((t) => t.text));
    // The caption is burned into the frames: the band behind it is much darker than the same band of the source.
    const band = "crop=1080:300:0:1250,scale=108:30";
    const grab = (path: string, t: number, pre = "") => execFileSync(cfg.ffmpeg, ["-hide_banner", "-loglevel", "error", "-ss", String(t), "-i", path, "-frames:v", "1", "-vf", `${pre}${band}`, "-f", "rawvideo", "-pix_fmt", "gray", "-"]);
    const dark = (b: Buffer) => [...b].filter((v) => v < 80).length / b.length;
    const out = join(dir, "clip.mp4");
    writeFileSync(out, r.video.bytes);
    const captioned = dark(grab(out, 1.5));
    const plain = dark(grab(source, 3.5, "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,"));
    expect(captioned).toBeGreaterThan(plain + 0.15);
  });

  it("a transcript that misses the clip is a defect, never a caption-less clip", async () => {
    const spec = mediaSpec("instagram.reel") as VideoSpec;
    const r = await renderVerticalClip(cfg, spec, { sourcePath: source, start: 2, end: 6, transcript: [{ start: 7.9, end: 8, text: "x" }] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.defects[0]!.code).toBe("captions_missing");
  });

  it("refuses a clip range outside the source", async () => {
    const spec = mediaSpec("tiktok.video") as VideoSpec;
    const r = await renderVerticalClip(cfg, spec, { sourcePath: source, start: 6, end: 12, transcript: [{ start: 6, end: 12, text: "x" }] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.defects[0]!.code).toBe("clip_range");
  });

  it("renders a text-only vertical video with no audio stream, validated by ffprobe", async () => {
    const spec = mediaSpec("tiktok.video") as VideoSpec;
    const r = await renderTextVideo(cfg, spec, { layout: "checklist", headline: "Before you hire an SEO freelancer", sub: null, bullets: ["Ask for a sample audit", "Agree on the reporting"] }, NEUTRAL_KIT);
    if (!r.ok) throw new Error(JSON.stringify(r.defects));
    expect(r.video.probe.video).toMatchObject({ codec: "h264", width: 1080, height: 1920, pixFmt: "yuv420p", fps: 30 });
    expect(r.video.probe.audio).toBeNull();
    expect(r.video.hasAudio).toBe(false);
    expect(r.video.seconds).toBeCloseTo(Math.max(1, readingSeconds(r.video.imageText)), 1);
    expect(r.video.imageText).toEqual(["Before you hire an SEO freelancer", "Ask for a sample audit", "Agree on the reporting"]);
  });

  it("validation reports what the file is, against what the job intended", async () => {
    const spec = mediaSpec("instagram.reel") as VideoSpec;
    const r = await renderTextVideo(cfg, spec, { layout: "title", headline: "Hire with confidence", sub: null, bullets: [] }, NEUTRAL_KIT);
    if (!r.ok) throw new Error(JSON.stringify(r.defects));
    const codes = validateVideo({ ...spec, width: 720 }, r.video.bytes, r.video.probe, { audio: "present", seconds: 9 }).map((d) => d.code);
    expect(codes).toEqual(expect.arrayContaining(["video_dimensions", "video_audio", "video_duration"]));
    const again = await probe(cfg, join(dir, "missing.mp4")).catch((e) => e as Error);
    expect(again).toBeInstanceOf(Error);
  });
});
