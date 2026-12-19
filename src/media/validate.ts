/**
 * Validators for rendered images. Every check reads the produced bytes or pixels, not the intent: dimensions and
 * format from the file header, size from the byte count, text bounds from the bundled font's metrics, and contrast
 * from the rendered pixels behind and inside each text block. Findings are machine-readable defects.
 */
import type { Defect } from "../families/types";
import { contrastRatio, MIN_CONTRAST, parseHex, toHex, type Rgb } from "./color";
import { textWidth } from "./font";
import type { LayoutResult } from "./layouts";
import type { Raster } from "./render";
import type { ImageContentType, ImageSpec } from "./specs";
import type { Box } from "./text";

export interface ImageInfo {
  contentType: ImageContentType;
  width: number;
  height: number;
}

/** Format and dimensions from the file itself (PNG IHDR, JPEG start-of-frame); null when neither. */
export function imageInfo(b: Buffer): ImageInfo | null {
  if (b.length >= 24 && b.readUInt32BE(0) === 0x89504e47 && b.readUInt32BE(4) === 0x0d0a1a0a && b.toString("latin1", 12, 16) === "IHDR") {
    return { contentType: "image/png", width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let o = 2;
    while (o + 9 < b.length) {
      if (b[o] !== 0xff) return null;
      const marker = b[o + 1]!;
      if (marker === 0xff) {
        o += 1;
        continue;
      }
      const len = b.readUInt16BE(o + 2);
      // SOF0–SOF15 except DHT (C4), JPG (C8) and DAC (CC).
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { contentType: "image/jpeg", height: b.readUInt16BE(o + 5), width: b.readUInt16BE(o + 7) };
      }
      o += 2 + len;
    }
  }
  return null;
}

/**
 * Contrast measured from pixels: the most common colour in the block's box is its background; the pixel with the
 * greatest contrast against it is the text colour (strokes at our minimum sizes are several pixels wide, so solid
 * text pixels exist). Pixels with transparency are composited over `backdrop` first.
 */
export function measureContrast(r: Raster, box: Box, backdrop = "#FFFFFF"): { ratio: number; background: string; text: string } {
  const p = parseHex(backdrop);
  const bd = [p.r, p.g, p.b];
  const x0 = Math.max(0, Math.floor(box.x));
  const y0 = Math.max(0, Math.floor(box.y));
  const x1 = Math.min(r.width, Math.ceil(box.x + box.w));
  const y1 = Math.min(r.height, Math.ceil(box.y + box.h));
  const counts = new Map<number, number>();
  const at = (i: number): number => {
    const a = r.pixels[i + 3]! / 255;
    const ch = (k: number) => Math.round(r.pixels[i + k]! * a + bd[k]! * (1 - a));
    return (ch(0) << 16) | (ch(1) << 8) | ch(2);
  };
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const c = at((y * r.width + x) * 4);
      counts.set(c, (counts.get(c) ?? 0) + 1);
    }
  }
  let bg = 0;
  let best = -1;
  for (const [c, nPx] of counts) if (nPx > best) [bg, best] = [c, nPx];
  const rgb = (c: number): Rgb => ({ r: (c >> 16) & 255, g: (c >> 8) & 255, b: c & 255 });
  const bgRgb = rgb(bg);
  let text = bg;
  let ratio = 1;
  for (const c of counts.keys()) {
    const cr = contrastRatio(rgb(c), bgRgb);
    if (cr > ratio) [ratio, text] = [cr, c];
  }
  const bgHex = toHex(bgRgb);
  return { ratio, background: bgHex, text: toHex(rgb(text)) };
}

const inside = (b: Box, w: number, h: number) => b.x >= 0 && b.y >= 0 && b.x + b.w <= w + 0.01 && b.y + b.h <= h + 0.01;

/** Defects of a rendered image against its form's spec and the layout that produced it. */
export function validateImage(spec: ImageSpec, bytes: Buffer, contentType: ImageContentType, layout: LayoutResult, raster: Raster | null, backdrop?: string): Defect[] {
  const out: Defect[] = [];
  const info = imageInfo(bytes);
  if (!info) out.push({ code: "image_format", detail: `${spec.id}: the file is neither PNG nor JPEG` });
  else {
    if (info.contentType !== contentType) out.push({ code: "image_format", detail: `${spec.id}: the file is ${info.contentType} but is labelled ${contentType}` });
    if (!spec.contentTypes.includes(info.contentType)) out.push({ code: "image_format", detail: `${spec.id}: ${info.contentType} is not accepted (${spec.contentTypes.join(", ")})` });
    if (info.width !== spec.width || info.height !== spec.height) out.push({ code: "image_dimensions", detail: `${spec.id}: ${info.width} × ${info.height}; the form needs ${spec.width} × ${spec.height}` });
    if (spec.maxPixelsExclusive !== undefined && info.width * info.height >= spec.maxPixelsExclusive) out.push({ code: "image_too_large", detail: `${spec.id}: ${info.width * info.height} pixels; the limit is fewer than ${spec.maxPixelsExclusive}` });
  }
  if (spec.maxBytes !== null && bytes.length > spec.maxBytes) out.push({ code: "image_too_large", detail: `${spec.id}: ${bytes.length} bytes; the limit is ${spec.maxBytes}` });
  out.push(...validateLayout(layout, raster, backdrop));
  return out;
}

/** Text bounds and contrast for every fitted block of a layout. */
export function validateLayout(layout: LayoutResult, raster: Raster | null, backdrop?: string): Defect[] {
  const out: Defect[] = [...layout.defects];
  for (const b of layout.blocks) {
    if (!inside(b.box, layout.width, layout.height)) out.push({ code: "text_outside", detail: `${b.field}: the text box leaves the ${layout.width} × ${layout.height} canvas` });
    const avail = b.box.w - b.indent;
    const widest = Math.max(...b.lines.map((l) => textWidth(l, b.weight, b.size)));
    if (widest > avail + 0.5) out.push({ code: "text_overflow", detail: `${b.field}: a line is ${Math.ceil(widest)}px wide in a ${Math.floor(avail)}px box` });
    if (b.usedHeight > b.box.h + 0.5) out.push({ code: "text_overflow", detail: `${b.field}: ${Math.ceil(b.usedHeight)}px of text in a ${Math.floor(b.box.h)}px box` });
    const declared = contrastRatio(b.color, b.background);
    if (declared < MIN_CONTRAST) {
      out.push({ code: "contrast_low", detail: `${b.field}: ${b.color} on ${b.background} is ${declared.toFixed(2)}:1; at least ${MIN_CONTRAST}:1 is required (WCAG 2.2, 1.4.3)` });
      continue;
    }
    if (raster) {
      const m = measureContrast(raster, b.box, backdrop);
      if (m.ratio < MIN_CONTRAST) out.push({ code: "contrast_low", detail: `${b.field}: measured ${m.text} on ${m.background} is ${m.ratio.toFixed(2)}:1; at least ${MIN_CONTRAST}:1 is required (WCAG 2.2, 1.4.3)` });
    }
  }
  return out;
}
