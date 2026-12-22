/**
 * The video tools the deployed app carries with it. A serverless host has no ffmpeg, so the build packs the static
 * ffmpeg and ffprobe builds of `@ffmpeg-installer/linux-x64` and `@ffprobe-installer/linux-x64` (GPL, run as separate
 * programs; their checksums are in the lockfile) into `media-tools/` (scripts/pack-media-tools.ts). They travel
 * compressed because a function may hold 250 MB unpacked (https://vercel.com/docs/functions/limitations, read
 * 2026-12-22) and the two take 147 MB; next.config.ts gives them only to the function that runs jobs. The first video
 * on an instance unpacks them to its temporary folder, later ones reuse them.
 */
import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";

export const TOOLS = ["ffmpeg", "ffprobe"] as const;
export const PACKED_DIR = "media-tools";

const unpackedDir = () => path.join(tmpdir(), "overvoid-media-tools");

/** The packed tools and where they will be once unpacked, or null when this build carries none. */
export function packedTools(dir = path.join(/*turbopackIgnore: true*/ process.cwd(), PACKED_DIR)): { ffmpeg: string; ffprobe: string; packed: string } | null {
  if (!TOOLS.every((t) => existsSync(path.join(/*turbopackIgnore: true*/ dir, `${t}.gz`)))) return null;
  return { ffmpeg: path.join(unpackedDir(), "ffmpeg"), ffprobe: path.join(unpackedDir(), "ffprobe"), packed: dir };
}

const RUNNING = Symbol.for("overvoid.media-tools.unpacking");
type Shared = { [RUNNING]?: Promise<void> };

/** Unpack both tools once per instance. Each appears under its name only when complete, so a stopped run leaves nothing usable by mistake. */
export function unpackTools(from: string): Promise<void> {
  const g = globalThis as Shared;
  g[RUNNING] ??= (async () => {
    await mkdir(unpackedDir(), { recursive: true });
    for (const t of TOOLS) {
      const to = path.join(unpackedDir(), t);
      if (existsSync(to)) continue;
      const part = `${to}.${randomUUID()}.part`;
      try {
        await pipeline(createReadStream(path.join(/*turbopackIgnore: true*/ from, `${t}.gz`)), createGunzip(), createWriteStream(part, { mode: 0o755 }));
        await rename(part, to);
      } catch (e) {
        await rm(part, { force: true });
        throw e;
      }
    }
  })();
  g[RUNNING].then(
    () => delete g[RUNNING],
    () => delete g[RUNNING],
  );
  return g[RUNNING];
}
