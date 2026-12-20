/**
 * Builds the developer handoff zip (docs/LEGIIT-OVERVOID-DEVELOPER-HANDOFF.md, section 2):
 * dist/legiit-overvoid-developer-handoff.zip. Deterministic: files in a fixed order, a fixed timestamp, deflate, so
 * the same inputs give the same bytes. It holds the handoff document, the Legiit-side contracts with their OpenAPI
 * files, schemas, fixtures and checker, and the tracking tag; MANIFEST.txt lists each file with its size and SHA-256.
 * Before writing, every file is scanned for credential-shaped values (scripts/secret-scan.ts) and the build stops if
 * one is found. `--check` rebuilds in memory and verifies the archive reads back to the same files.
 *
 * Usage: pnpm handoff:zip [--check]
 */
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";
import { scanText } from "./secret-scan";

const ROOT = path.join(import.meta.dirname, "..");
const OUT = path.join(ROOT, "dist", "legiit-overvoid-developer-handoff.zip");
/** 2026-12-20 00:00 local DOS time: a fixed stamp so the archive is reproducible. */
const DOS_TIME = 0;
const DOS_DATE = ((2026 - 1980) << 9) | (12 << 5) | 20;

/** [path in the zip, path in the repository]. */
export function handoffFiles(): Array<[string, string]> {
  const files: Array<[string, string]> = [["LEGIIT-OVERVOID-DEVELOPER-HANDOFF.md", "docs/LEGIIT-OVERVOID-DEVELOPER-HANDOFF.md"]];
  for (const f of ["catalog-feed.md", "blog-api.md", "placements-api.md"]) files.push([`contracts/${f}`, `docs/contracts/${f}`]);
  const walk = (dir: string): string[] =>
    readdirSync(path.join(ROOT, dir))
      .sort()
      .flatMap((n) => {
        const rel = `${dir}/${n}`;
        return statSync(path.join(ROOT, rel)).isDirectory() ? walk(rel) : [rel];
      });
  for (const sub of ["openapi", "schemas", "fixtures", "tools"]) for (const rel of walk(`docs/contracts/${sub}`)) files.push([rel.slice("docs/".length), rel]);
  files.push(["tracking-tag/README.md", "packages/tracking-tag/README.md"], ["tracking-tag/overvoid-tag.min.js", "packages/tracking-tag/release/overvoid-tag.min.js"]);
  return files;
}

function u16(n: number) {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n);
  return b;
}
function u32(n: number) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0);
  return b;
}

/** A zip archive (deflate, UTF-8 names, no extra fields, no zip64: every file here is far below 4 GiB). */
export function zip(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, "utf8");
    const packed = deflateRawSync(e.data, { level: 9 });
    const crc = crc32(e.data);
    const common = [u16(20), u16(0x0800), u16(8), u16(DOS_TIME), u16(DOS_DATE), u32(crc), u32(packed.length), u32(e.data.length), u16(name.length), u16(0)];
    const header = Buffer.concat([u32(0x04034b50), ...common, name]);
    local.push(header, packed);
    central.push(Buffer.concat([u32(0x02014b50), u16(20), ...common, u16(0), u16(0), u16(0), u32(0), u32(offset), name]));
    offset += header.length + packed.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(entries.length), u16(entries.length), u32(dir.length), u32(offset), u16(0)]);
  return Buffer.concat([...local, dir, end]);
}

/** Reads back an archive written by zip(): name and contents of each entry, with each CRC checked. */
export function unzip(buf: Buffer): Array<{ name: string; data: Buffer }> {
  const endAt = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (endAt < 0) throw new Error("no end of central directory");
  const count = buf.readUInt16LE(endAt + 10);
  let p = buf.readUInt32LE(endAt + 16);
  const out: Array<{ name: string; data: Buffer }> = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("bad central directory entry");
    const crc = buf.readUInt32LE(p + 16);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const at = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    const localName = buf.readUInt16LE(at + 26);
    const localExtra = buf.readUInt16LE(at + 28);
    const packedSize = buf.readUInt32LE(at + 18);
    const start = at + 30 + localName + localExtra;
    const data = inflateRawSync(buf.subarray(start, start + packedSize));
    if (data.length !== size || crc32(data) !== crc) throw new Error(`${name}: contents do not match the recorded size or CRC`);
    out.push({ name, data });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

export function buildHandoff(): { archive: Buffer; manifest: string; files: number } {
  const entries = handoffFiles().map(([name, rel]) => ({ name, data: readFileSync(path.join(ROOT, rel)) }));
  const leaks = entries.flatMap((e) => scanText(e.name, e.data.toString("utf8")));
  if (leaks.length) throw new Error(`credential-shaped values in the handoff files; nothing was written:\n${leaks.join("\n")}`);
  const manifest = [
    "Legiit Overvoid developer handoff",
    "Built by `pnpm handoff:zip` from the Overvoid repository. Each line: SHA-256, size in bytes, path.",
    "",
    ...entries.map((e) => `${createHash("sha256").update(e.data).digest("hex")}  ${String(e.data.length).padStart(7)}  ${e.name}`),
    "",
  ].join("\n");
  return { archive: zip([{ name: "MANIFEST.txt", data: Buffer.from(manifest, "utf8") }, ...entries]), manifest, files: entries.length + 1 };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { archive, files } = buildHandoff();
  const back = unzip(archive);
  if (back.length !== files) throw new Error(`the archive reads back ${back.length} files, expected ${files}`);
  if (process.argv.includes("--check")) {
    console.log(`handoff zip builds and reads back: ${files} files, ${archive.length} bytes`);
  } else {
    mkdirSync(path.dirname(OUT), { recursive: true });
    writeFileSync(OUT, archive);
    console.log(`wrote ${path.relative(ROOT, OUT)}: ${files} files, ${archive.length} bytes`);
  }
}
