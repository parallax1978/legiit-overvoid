/**
 * Part of `pnpm build`: compress the static ffmpeg and ffprobe builds into `media-tools/`, which travels with the
 * function that runs jobs (src/media/tools.ts says why). Where the packages are not installed (another operating
 * system) it says so and leaves the build alone: video work then waits with its reason, and everything else runs.
 */
import { createReadStream, createWriteStream, existsSync, statSync } from "node:fs";
import { mkdir, open, rename } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import { PACKED_DIR, TOOLS } from "../src/media/tools";

const ROOT = path.join(import.meta.dirname, "..");
const require = createRequire(import.meta.url);

/** The unpacked size a gzip file records in its last four bytes. */
async function sizeInside(gz: string): Promise<number> {
  const f = await open(gz);
  try {
    const b = Buffer.alloc(4);
    await f.read(b, 0, 4, (await f.stat()).size - 4);
    return b.readUInt32LE(0);
  } finally {
    await f.close();
  }
}

async function main(): Promise<void> {
  const out = path.join(ROOT, PACKED_DIR);
  await mkdir(out, { recursive: true });
  for (const tool of TOOLS) {
    let from: string;
    try {
      from = path.join(path.dirname(require.resolve(`@${tool}-installer/linux-x64/package.json`)), tool);
    } catch {
      console.log(`media tools: ${tool} has no build for this system; videos wait where the app runs without it`);
      continue;
    }
    const to = path.join(out, `${tool}.gz`);
    if (existsSync(to) && (await sizeInside(to)) === statSync(from).size) continue;
    await pipeline(createReadStream(from), createGzip({ level: 6 }), createWriteStream(`${to}.part`));
    await rename(`${to}.part`, to);
    console.log(`media tools: packed ${tool}, ${(statSync(to).size / 1e6).toFixed(1)} MB`);
  }
}

await main();
