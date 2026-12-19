/**
 * The bundled font and its metrics. Renders never use system fonts: resvg is given exactly these files and
 * `loadSystemFonts: false`, so the same input renders to the same bytes on every host with the same resvg build.
 *
 * Font: Inter 4.1 by The Inter Project Authors, SIL Open Font License 1.1 (src/media/fonts/LICENSE.txt), taken
 * from the official release https://github.com/rsms/inter/releases/download/v4.1/Inter-4.1.zip (read 2026-12-19,
 * zip sha256 9883fdd4a49d4fb66bd8177ba6625ef9a64aa45899767dde3d36aa425756b11e), files extras/ttf/Inter-Regular.ttf
 * (sha256 40d692fc…0c82) and extras/ttf/Inter-Bold.ttf (sha256 288316099b…947f), unmodified.
 *
 * Metrics are read here from the font's own tables (head, hhea, hmtx, cmap formats 4 and 12, OS/2) with no
 * dependency. Text is drawn with kerning off (`font-kerning: none`), so the advance widths read here are the
 * widths the renderer lays out.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

export type FontWeight = "regular" | "bold";

export const FONT_FAMILY = "Inter";
export const FONT_LICENCE = { name: "Inter 4.1", licence: "OFL-1.1", source: "https://github.com/rsms/inter/releases/download/v4.1/Inter-4.1.zip", readAt: "2026-12-19" } as const;

const FONT_FILE_NAMES: Record<FontWeight, string> = { regular: "Inter-Regular.ttf", bold: "Inter-Bold.ttf" };

/**
 * Absolute paths of the bundled font files, resolved from the project root when first read. That is the path Next.js
 * documents for reading project files from server code, and `outputFileTracingIncludes` in next.config.ts ships the
 * files with every server function. (A module-level `new URL(…, import.meta.url)` is rewritten by the bundler into a
 * value `fileURLToPath` rejects, which broke the production build.)
 */
export const FONT_FILES: Readonly<Record<FontWeight, string>> = {
  get regular() {
    return join(process.cwd(), "src", "media", "fonts", FONT_FILE_NAMES.regular);
  },
  get bold() {
    return join(process.cwd(), "src", "media", "fonts", FONT_FILE_NAMES.bold);
  },
};

export interface FontMetrics {
  unitsPerEm: number;
  ascender: number;
  descender: number; // negative, font units
  capHeight: number;
  /** Advance width in font units for a code point, or null when the font has no glyph for it. */
  advance(codePoint: number): number | null;
}

class TtfReader {
  constructor(private b: Buffer) {}
  u16 = (o: number) => this.b.readUInt16BE(o);
  i16 = (o: number) => this.b.readInt16BE(o);
  u32 = (o: number) => this.b.readUInt32BE(o);
}

export function parseFont(buf: Buffer): FontMetrics {
  const r = new TtfReader(buf);
  const numTables = r.u16(4);
  const tables = new Map<string, number>();
  for (let i = 0; i < numTables; i++) {
    const rec = 12 + i * 16;
    tables.set(buf.toString("latin1", rec, rec + 4), r.u32(rec + 8));
  }
  const need = (t: string) => {
    const o = tables.get(t);
    if (o === undefined) throw new Error(`font has no ${t} table`);
    return o;
  };
  const head = need("head");
  const unitsPerEm = r.u16(head + 18);
  const hhea = need("hhea");
  const ascender = r.i16(hhea + 4);
  const descender = r.i16(hhea + 6);
  const numberOfHMetrics = r.u16(hhea + 34);
  const hmtx = need("hmtx");
  const os2 = tables.get("OS/2");
  const capHeight = os2 !== undefined && r.u16(os2) >= 2 ? r.i16(os2 + 88) : Math.round(ascender * 0.7);

  // cmap: prefer format 12 (full Unicode), else format 4 (BMP).
  const cmap = need("cmap");
  const nSub = r.u16(cmap + 2);
  let f12: number | null = null;
  let f4: number | null = null;
  for (let i = 0; i < nSub; i++) {
    const pid = r.u16(cmap + 4 + i * 8);
    const eid = r.u16(cmap + 6 + i * 8);
    const off = cmap + r.u32(cmap + 8 + i * 8);
    const fmt = r.u16(off);
    if (fmt === 12 && ((pid === 3 && eid === 10) || pid === 0)) f12 ??= off;
    if (fmt === 4 && ((pid === 3 && eid === 1) || pid === 0)) f4 ??= off;
  }
  const glyphCache = new Map<number, number>();
  const glyphOf = (cp: number): number => {
    const hit = glyphCache.get(cp);
    if (hit !== undefined) return hit;
    let g = 0;
    if (f12 !== null) {
      const n = r.u32(f12 + 12);
      let lo = 0;
      let hi = n - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const g0 = f12 + 16 + mid * 12;
        const start = r.u32(g0);
        const end = r.u32(g0 + 4);
        if (cp < start) hi = mid - 1;
        else if (cp > end) lo = mid + 1;
        else {
          g = r.u32(g0 + 8) + (cp - start);
          break;
        }
      }
    } else if (f4 !== null && cp <= 0xffff) {
      const segX2 = r.u16(f4 + 6);
      const ends = f4 + 14;
      const starts = ends + segX2 + 2;
      const deltas = starts + segX2;
      const ranges = deltas + segX2;
      for (let s = 0; s < segX2 / 2; s++) {
        const end = r.u16(ends + s * 2);
        if (cp > end) continue;
        const start = r.u16(starts + s * 2);
        if (cp < start) break;
        const delta = r.i16(deltas + s * 2);
        const ro = r.u16(ranges + s * 2);
        if (ro === 0) g = (cp + delta) & 0xffff;
        else {
          const gi = r.u16(ranges + s * 2 + ro + (cp - start) * 2);
          g = gi === 0 ? 0 : (gi + delta) & 0xffff;
        }
        break;
      }
    }
    glyphCache.set(cp, g);
    return g;
  };
  return {
    unitsPerEm,
    ascender,
    descender,
    capHeight,
    advance(cp) {
      const g = glyphOf(cp);
      if (g === 0) return null;
      const idx = Math.min(g, numberOfHMetrics - 1);
      return r.u16(hmtx + idx * 4);
    },
  };
}

const loaded = new Map<FontWeight, FontMetrics>();
export function fontMetrics(weight: FontWeight): FontMetrics {
  let m = loaded.get(weight);
  if (!m) {
    m = parseFont(readFileSync(FONT_FILES[weight]));
    loaded.set(weight, m);
  }
  return m;
}

/** Characters with no glyph in the bundled font (rendering them would show a missing-glyph box). */
export function missingGlyphs(text: string, weight: FontWeight): string[] {
  const m = fontMetrics(weight);
  const out = new Set<string>();
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp === 0x20 || cp === 0xa0) continue;
    if (m.advance(cp) === null) out.add(ch);
  }
  return [...out];
}

/** Layout width in pixels of one line at a font size (sum of advances; kerning is off when drawn). */
export function textWidth(text: string, weight: FontWeight, sizePx: number): number {
  const m = fontMetrics(weight);
  let units = 0;
  for (const ch of text) units += m.advance(ch.codePointAt(0)!) ?? m.unitsPerEm; // a missing glyph is flagged elsewhere
  return (units * sizePx) / m.unitsPerEm;
}
