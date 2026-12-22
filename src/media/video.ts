/**
 * Video jobs with ffmpeg, for owned or licensed media only:
 *  - a 9:16 clip cut between two timestamps of a source file, with captions burned in from transcript segments;
 *  - a text-only vertical video from a layout (no source footage, no audio).
 * Every output is checked with ffprobe and by reading its MP4 boxes before it is used: dimensions, duration, codec,
 * pixel format, frame rate, container, Fast Start, no edit lists, and audio present or absent as intended.
 *
 * Captions are drawn with the same bundled font and renderer as the image layouts (as transparent PNG overlays), so
 * no system font, fontconfig or libass is involved and their contrast is validated like any other text.
 *
 * The binaries are read from OV_FFMPEG_PATH and OV_FFPROBE_PATH, else the ones packed with the app (src/media/tools.ts),
 * else `ffmpeg` and `ffprobe` on PATH. When they are missing, `ffmpegAvailable` says so and nothing is produced: no placeholder file is ever returned.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Defect } from "../families/types";
import type { BrandKit } from "./brand";
import { captionLayout, verticalLayout, type Design, type LayoutResult } from "./layouts";
import { rasterize, sha256 } from "./render";
import { packedTools, unpackTools } from "./tools";
import type { VideoSpec } from "./specs";
import { validateLayout } from "./validate";

export interface FfmpegConfig {
  ffmpeg: string;
  ffprobe: string;
  /** Folder of the packed binaries the two paths are unpacked from, when the app brings its own. */
  packed?: string;
}

export function ffmpegFromEnv(env: Record<string, string | undefined> = process.env): FfmpegConfig {
  const named = { ffmpeg: env.OV_FFMPEG_PATH?.trim(), ffprobe: env.OV_FFPROBE_PATH?.trim() };
  if (!named.ffmpeg && !named.ffprobe) {
    const packed = packedTools();
    if (packed) return packed;
  }
  return { ffmpeg: named.ffmpeg || "ffmpeg", ffprobe: named.ffprobe || "ffprobe" };
}

export class FfmpegMissing extends Error {
  constructor(public binary: string, detail: string) {
    super(`${binary} is not available: ${detail}`);
  }
}

function run(bin: string, args: string[], timeoutMs: number): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "EACCES") return reject(new FfmpegMissing(bin, String(code)));
        return reject(new Error(`${bin} failed: ${String(stderr || err.message).trim().split("\n").slice(-3).join(" | ").slice(0, 400)}`));
      }
      resolve({ stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

/** Both binaries answer `-version` (and the encoder we need is built in). */
export async function ffmpegAvailable(cfg: FfmpegConfig): Promise<{ ok: true; version: string } | { ok: false; detail: string }> {
  try {
    if (cfg.packed) await unpackTools(cfg.packed);
    const v = await run(cfg.ffmpeg, ["-hide_banner", "-version"], 15_000);
    await run(cfg.ffprobe, ["-hide_banner", "-version"], 15_000);
    const enc = await run(cfg.ffmpeg, ["-hide_banner", "-encoders"], 15_000);
    if (!/\blibx264\b/.test(enc.stdout)) return { ok: false, detail: `${cfg.ffmpeg} has no libx264 encoder` };
    if (!/\baac\b/.test(enc.stdout)) return { ok: false, detail: `${cfg.ffmpeg} has no aac encoder` };
    return { ok: true, version: v.stdout.split("\n")[0]!.slice(0, 120) };
  } catch (e) {
    return { ok: false, detail: String((e as Error).message ?? e).slice(0, 300) };
  }
}

export interface ProbeResult {
  formatName: string;
  duration: number;
  sizeBytes: number;
  video: { codec: string; profile: string | null; width: number; height: number; pixFmt: string; fps: number; fieldOrder: string | null } | null;
  audio: { codec: string; sampleRate: number; channels: number } | null;
}

const rate = (r: string | undefined): number => {
  if (!r) return 0;
  const [a, b] = r.split("/").map(Number);
  return b ? a! / b : Number(a);
};

export async function probe(cfg: FfmpegConfig, path: string): Promise<ProbeResult> {
  const { stdout } = await run(cfg.ffprobe, ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", path], 60_000);
  const j = JSON.parse(stdout) as { format?: Record<string, any>; streams?: Array<Record<string, any>> };
  const v = j.streams?.find((s) => s.codec_type === "video");
  const a = j.streams?.find((s) => s.codec_type === "audio");
  return {
    formatName: String(j.format?.format_name ?? ""),
    duration: Number(j.format?.duration ?? v?.duration ?? 0),
    sizeBytes: Number(j.format?.size ?? 0),
    video: v ? { codec: String(v.codec_name), profile: v.profile ?? null, width: Number(v.width), height: Number(v.height), pixFmt: String(v.pix_fmt), fps: rate(v.avg_frame_rate) || rate(v.r_frame_rate), fieldOrder: v.field_order ?? null } : null,
    audio: a ? { codec: String(a.codec_name), sampleRate: Number(a.sample_rate), channels: Number(a.channels) } : null,
  };
}

/** Top-level MP4 box order and whether any edit list exists (read from the file, independent of ffprobe). */
export function mp4Boxes(b: Buffer): { order: string[]; hasEditList: boolean } {
  const order: string[] = [];
  let hasEditList = false;
  const CONTAINERS = new Set(["moov", "trak", "edts", "mdia", "minf", "stbl"]);
  const walk = (start: number, end: number, depth: number) => {
    let o = start;
    while (o + 8 <= end) {
      let size = b.readUInt32BE(o);
      const type = b.toString("latin1", o + 4, o + 8);
      let header = 8;
      if (size === 1 && o + 16 <= end) {
        size = Number(b.readBigUInt64BE(o + 8));
        header = 16;
      } else if (size === 0) size = end - o;
      if (size < header) break;
      if (depth === 0) order.push(type);
      if (type === "elst") hasEditList = true;
      if (CONTAINERS.has(type)) walk(o + header, Math.min(end, o + size), depth + 1);
      o += size;
    }
  };
  walk(0, b.length, 0);
  return { order, hasEditList };
}

export interface VideoExpectation {
  audio: "present" | "absent";
  /** Expected duration in seconds (checked to within one frame plus encoder padding). */
  seconds: number;
}

/** Defects of an encoded video against its spec and what the job intended. */
export function validateVideo(spec: VideoSpec, bytes: Buffer, p: ProbeResult, want: VideoExpectation): Defect[] {
  const out: Defect[] = [];
  const d = (code: string, detail: string) => out.push({ code, detail: `${spec.id}: ${detail}` });
  if (!/\bmp4\b/.test(p.formatName)) d("video_container", `container is ${p.formatName}; MP4 is required`);
  if (!p.video) d("video_stream", "no video stream");
  else {
    if (p.video.codec !== spec.videoCodec) d("video_codec", `codec ${p.video.codec}; ${spec.videoCodec} is required`);
    if (p.video.pixFmt !== spec.pixelFormat) d("video_pixel_format", `pixel format ${p.video.pixFmt}; ${spec.pixelFormat} is required`);
    if (p.video.width !== spec.width || p.video.height !== spec.height) d("video_dimensions", `${p.video.width} × ${p.video.height}; the form needs ${spec.width} × ${spec.height}`);
    if (Math.abs(p.video.fps - spec.fps) > 0.01) d("video_frame_rate", `${p.video.fps.toFixed(3)} FPS; we encode at ${spec.fps}`);
    if (spec.minFps !== null && p.video.fps < spec.minFps) d("video_frame_rate", `${p.video.fps} FPS is below the platform minimum ${spec.minFps}`);
    if (spec.maxFps !== null && p.video.fps > spec.maxFps) d("video_frame_rate", `${p.video.fps} FPS is above the platform maximum ${spec.maxFps}`);
    if (p.video.fieldOrder && p.video.fieldOrder !== "progressive" && p.video.fieldOrder !== "unknown") d("video_interlaced", `field order ${p.video.fieldOrder}; progressive is required`);
  }
  if (spec.minSeconds !== null && p.duration < spec.minSeconds) d("video_too_short", `${p.duration.toFixed(2)} s; the minimum is ${spec.minSeconds} s`);
  if (p.duration > spec.maxSeconds) d("video_too_long", `${p.duration.toFixed(2)} s; the maximum is ${spec.maxSeconds} s`);
  // One frame of tolerance plus AAC priming (1024 samples at 48 kHz ≈ 21 ms) at either end.
  const tolerance = 1 / spec.fps + 0.05;
  if (Math.abs(p.duration - want.seconds) > tolerance) d("video_duration", `${p.duration.toFixed(3)} s; the job asked for ${want.seconds.toFixed(3)} s`);
  if (want.audio === "absent" && p.audio) d("video_audio", "an audio stream is present but none was intended");
  if (want.audio === "present") {
    if (!p.audio) d("video_audio", "no audio stream, but the source has sound");
    else {
      if (p.audio.codec !== spec.audio.codec) d("video_audio", `audio codec ${p.audio.codec}; ${spec.audio.codec} is required`);
      if (p.audio.sampleRate !== spec.audio.sampleRate) d("video_audio", `audio at ${p.audio.sampleRate} Hz; ${spec.audio.sampleRate} Hz is required`);
      if (p.audio.channels !== spec.audio.channels) d("video_audio", `${p.audio.channels} audio channel(s); ${spec.audio.channels} expected`);
    }
  }
  if (spec.maxBytes !== null && bytes.length > spec.maxBytes) d("video_too_large", `${bytes.length} bytes; the limit is ${spec.maxBytes}`);
  const boxes = mp4Boxes(bytes);
  const moov = boxes.order.indexOf("moov");
  const mdat = boxes.order.indexOf("mdat");
  if (spec.faststart && (moov < 0 || mdat < 0 || moov > mdat)) d("video_faststart", `the moov box must come before mdat (order: ${boxes.order.join(", ")})`);
  if (spec.noEditLists && boxes.hasEditList) d("video_edit_list", "the file contains an edit list (elst)");
  return out;
}

export interface TranscriptSegment {
  start: number;
  end: number;
  text: string;
}

export interface RenderedVideo {
  bytes: Buffer;
  contentType: "video/mp4";
  width: number;
  height: number;
  seconds: number;
  sha256: string;
  hasAudio: boolean;
  /** Text burned into the frames (captions, or the layout's text), in order: checked by the seller rule. */
  imageText: string[];
  /** Caption segments relative to the start of the output. */
  captions: TranscriptSegment[];
  probe: ProbeResult;
  /** Wall-clock seconds spent in ffmpeg and ffprobe. */
  renderSeconds: number;
}

export type VideoResult = { ok: true; video: RenderedVideo } | { ok: false; defects: Defect[] };

/** Encoder settings shared by every output (see VideoSpec.choice for why these values). */
function encodeArgs(spec: VideoSpec): string[] {
  const peak = Math.round(spec.maxVideoBitrate / 1000);
  return [
    "-c:v", "libx264", "-profile:v", "high", "-preset", "medium", "-crf", "20",
    "-maxrate", `${peak}k`, "-bufsize", `${peak * 2}k`,
    "-pix_fmt", spec.pixelFormat, "-r", String(spec.fps), "-g", String(spec.fps * 2), "-flags", "+cgop",
    "-movflags", "+faststart", "-use_editlist", "0", "-map_metadata", "-1", "-fflags", "+bitexact", "-f", "mp4",
  ];
}

/** Generous wall-clock bound for one encode (a safety stop for a hung process, not a quality setting). */
const encodeTimeoutMs = (seconds: number) => 120_000 + seconds * 4_000;

/**
 * Reading time for on-screen text: 238 words per minute, the mean silent reading rate for English non-fiction in
 * Brysbaert (2019), "How many words do we read per minute? A review and meta-analysis of reading rate", Journal of
 * Memory and Language 109, 104047 (https://doi.org/10.1016/j.jml.2019.104047; abstract read 2026-12-19 from the
 * PsyArXiv record https://psyarxiv.org/xynwg: "238 words per minute (wpm) for non-fiction"). The video lasts at
 * least that long.
 */
export const READING_WPM = 238;
export function readingSeconds(texts: string[]): number {
  const words = texts.join(" ").split(/\s+/).filter(Boolean).length;
  return Math.ceil((words * 60) / READING_WPM);
}

async function withWorkDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "ov-media-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function finishVideo(cfg: FfmpegConfig, spec: VideoSpec, out: string, want: VideoExpectation, extra: { imageText: string[]; captions: TranscriptSegment[]; t0: number }): Promise<VideoResult> {
  const bytes = await readFile(out);
  const p = await probe(cfg, out);
  const defects = validateVideo(spec, bytes, p, want);
  if (defects.length) return { ok: false, defects };
  return {
    ok: true,
    video: { bytes, contentType: "video/mp4", width: spec.width, height: spec.height, seconds: p.duration, sha256: sha256(bytes), hasAudio: !!p.audio, imageText: extra.imageText, captions: extra.captions, probe: p, renderSeconds: (Date.now() - extra.t0) / 1000 },
  };
}

/** A text-only vertical video: the vertical layout held for its reading time, no audio. */
export async function renderTextVideo(cfg: FfmpegConfig, spec: VideoSpec, design: Design, kit: BrandKit): Promise<VideoResult> {
  const layout = verticalLayout(design, kit, spec.width, spec.height);
  if (layout.defects.length) return { ok: false, defects: layout.defects };
  const raster = rasterize(layout.svg);
  const defects = validateLayout(layout, raster);
  if (defects.length) return { ok: false, defects };
  const seconds = Math.min(spec.maxSeconds, Math.max(spec.minSeconds ?? 1, readingSeconds(layout.imageText)));
  const t0 = Date.now();
  return withWorkDir(async (dir) => {
    const still = join(dir, "frame.png");
    const out = join(dir, "out.mp4");
    await writeFile(still, raster.png);
    await run(cfg.ffmpeg, ["-hide_banner", "-nostdin", "-y", "-loop", "1", "-framerate", String(spec.fps), "-t", String(seconds), "-i", still, "-an", ...encodeArgs(spec), "-tune", "stillimage", out], encodeTimeoutMs(seconds));
    return finishVideo(cfg, spec, out, { audio: "absent", seconds }, { imageText: layout.imageText, captions: [], t0 });
  });
}

/** Caption overlays sit above the bottom 420 units of the frame, where the apps draw their own controls. */
const CAPTION_BOTTOM_UNITS = 420;
const CAPTION_BOX_UNITS = 420;

export interface ClipRequest {
  /** Path of the source file on local disk (fetched from the media store by the caller). */
  sourcePath: string;
  start: number;
  end: number;
  /** Transcript segments in source time; those overlapping [start, end) are burned in. */
  transcript: TranscriptSegment[];
}

/** Captions for a clip: the transcript segments that overlap it, clipped to it and shifted to start at zero. */
export function clipCaptions(transcript: TranscriptSegment[], start: number, end: number): TranscriptSegment[] {
  return transcript
    .filter((s) => s.end > start && s.start < end && s.text.trim())
    .map((s) => ({ start: Math.max(0, s.start - start), end: Math.min(end, s.end) - start, text: s.text.trim() }))
    .sort((a, b) => a.start - b.start);
}

/** Cut a 9:16 clip between two timestamps of an owned source and burn in its captions. */
export async function renderVerticalClip(cfg: FfmpegConfig, spec: VideoSpec, req: ClipRequest): Promise<VideoResult> {
  const t0 = Date.now();
  const src = await probe(cfg, req.sourcePath);
  if (!src.video) return { ok: false, defects: [{ code: "source_unusable", detail: "the source has no video stream" }] };
  if (!(req.start >= 0 && req.end > req.start)) return { ok: false, defects: [{ code: "clip_range", detail: `start ${req.start} s and end ${req.end} s do not form a range` }] };
  if (req.end > src.duration + 0.01) return { ok: false, defects: [{ code: "clip_range", detail: `the clip ends at ${req.end} s; the source lasts ${src.duration.toFixed(2)} s` }] };
  const seconds = Math.round((req.end - req.start) * 1000) / 1000;
  if (spec.minSeconds !== null && seconds < spec.minSeconds) return { ok: false, defects: [{ code: "video_too_short", detail: `${spec.id}: the clip is ${seconds} s; the minimum is ${spec.minSeconds} s` }] };
  if (seconds > spec.maxSeconds) return { ok: false, defects: [{ code: "video_too_long", detail: `${spec.id}: the clip is ${seconds} s; the maximum is ${spec.maxSeconds} s` }] };
  const captions = clipCaptions(req.transcript, req.start, req.end);
  if (!captions.length) return { ok: false, defects: [{ code: "captions_missing", detail: "no transcript segment covers the clip; record the source's transcript so captions can be burned in" }] };

  const u = spec.width / 1080;
  const boxH = Math.round(CAPTION_BOX_UNITS * u);
  const y = spec.height - Math.round(CAPTION_BOTTOM_UNITS * u) - boxH;
  const overlays: Array<{ layout: LayoutResult; png: Buffer; seg: TranscriptSegment }> = [];
  for (const seg of captions) {
    const layout = captionLayout(seg.text, spec.width, boxH);
    if (layout.defects.length) return { ok: false, defects: layout.defects.map((d) => ({ ...d, detail: `caption at ${seg.start.toFixed(1)} s: ${d.detail}` })) };
    const raster = rasterize(layout.svg);
    // Worst case for white caption text: the frame behind the box is white.
    const defects = validateLayout(layout, raster, "#FFFFFF");
    if (defects.length) return { ok: false, defects };
    overlays.push({ layout, png: raster.png, seg });
  }
  const hasAudio = !!src.audio;
  return withWorkDir(async (dir) => {
    const inputs: string[] = ["-ss", String(req.start), "-to", String(req.end), "-i", req.sourcePath];
    for (let i = 0; i < overlays.length; i++) {
      const f = join(dir, `cap${i}.png`);
      await writeFile(f, overlays[i]!.png);
      inputs.push("-i", f);
    }
    const chain = [`[0:v]scale=${spec.width}:${spec.height}:force_original_aspect_ratio=increase:flags=lanczos,crop=${spec.width}:${spec.height},setsar=1,fps=${spec.fps}[v0]`];
    overlays.forEach((o, i) => {
      const a = o.seg.start.toFixed(3);
      const b = o.seg.end.toFixed(3);
      chain.push(`[v${i}][${i + 1}:v]overlay=0:${y}:enable='between(t,${a},${b})':eof_action=repeat[v${i + 1}]`);
    });
    const out = join(dir, "out.mp4");
    const audioArgs = hasAudio ? ["-map", "0:a:0", "-c:a", "aac", "-b:a", String(spec.audio.bitrate), "-ar", String(spec.audio.sampleRate), "-ac", String(spec.audio.channels)] : ["-an"];
    await run(cfg.ffmpeg, ["-hide_banner", "-nostdin", "-y", ...inputs, "-filter_complex", chain.join(";"), "-map", `[v${overlays.length}]`, ...audioArgs, ...encodeArgs(spec), "-t", String(seconds), out], encodeTimeoutMs(seconds));
    return finishVideo(cfg, spec, out, { audio: hasAudio ? "present" : "absent", seconds }, { imageText: overlays.map((o) => o.layout.imageText.join(" ")), captions, t0 });
  });
}
