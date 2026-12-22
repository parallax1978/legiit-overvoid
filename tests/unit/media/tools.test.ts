/**
 * The video tools packed with the app (src/media/tools.ts): found only when both are there, unpacked once however many
 * jobs ask at the same moment, and a damaged pack leaves nothing behind that could be run. The packed files here are
 * two tiny scripts; `pnpm build` packs the real ones and tests/unit/media/video.test.ts renders with them when present.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { packedTools, unpackTools } from "@/media/tools";
import { ffmpegAvailable, ffmpegFromEnv } from "@/media/video";

let dir: string;
let packed: string;
const before = process.env.TMPDIR;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ov-tools-"));
  packed = join(dir, "packed");
  mkdirSync(packed);
  mkdirSync(join(dir, "tmp"));
  process.env.TMPDIR = join(dir, "tmp"); // os.tmpdir() reads it on every call
});
afterEach(() => {
  if (before === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = before;
  rmSync(dir, { recursive: true, force: true });
});
const pack = (tool: string, body: string | Buffer) => writeFileSync(join(packed, `${tool}.gz`), typeof body === "string" ? gzipSync(body) : body);

/** Answers what the app asks of ffmpeg before it uses it: that it runs and has both encoders. */
const FFMPEG = "#!/bin/sh\necho 'libx264 aac'\n";

describe("packed video tools", () => {
  it("are used only when both are packed, and paths set by name win", () => {
    pack("ffmpeg", "#!/bin/sh\n");
    expect(packedTools(packed)).toBeNull();
    pack("ffprobe", "#!/bin/sh\n");
    expect(packedTools(packed)).toMatchObject({ packed, ffmpeg: join(dir, "tmp", "overvoid-media-tools", "ffmpeg") });
    expect(ffmpegFromEnv({ OV_FFMPEG_PATH: "/opt/ffmpeg", OV_FFPROBE_PATH: "/opt/ffprobe" })).toEqual({ ffmpeg: "/opt/ffmpeg", ffprobe: "/opt/ffprobe" });
  });

  it("unpack once for all jobs that ask, ready to run", async () => {
    pack("ffmpeg", FFMPEG);
    pack("ffprobe", "#!/bin/sh\nexit 0\n");
    const cfg = packedTools(packed)!;
    await Promise.all([unpackTools(packed), unpackTools(packed), unpackTools(packed)]);
    expect(readdirSync(join(dir, "tmp", "overvoid-media-tools")).sort()).toEqual(["ffmpeg", "ffprobe"]);
    expect((await ffmpegAvailable(cfg)).ok).toBe(true);
  });

  it("a damaged pack is reported and leaves nothing to run; a good one works afterwards", async () => {
    pack("ffmpeg", Buffer.from("not a gzip file"));
    pack("ffprobe", "#!/bin/sh\nexit 0\n");
    const cfg = packedTools(packed)!;
    expect((await ffmpegAvailable(cfg)).ok).toBe(false);
    expect(existsSync(cfg.ffmpeg)).toBe(false);
    expect(readdirSync(join(dir, "tmp", "overvoid-media-tools"))).toEqual([]);
    pack("ffmpeg", FFMPEG);
    expect((await ffmpegAvailable(cfg)).ok).toBe(true);
  });
});
