/**
 * Colour contrast as WCAG 2.2 defines it (https://www.w3.org/TR/WCAG22/, read 2026-12-19): relative luminance with
 * the sRGB threshold 0.04045, contrast ratio (L1 + 0.05) / (L2 + 0.05).
 *
 * Threshold applied: 4.5:1 for every piece of on-image and caption text, whatever its size. WCAG 2.2 SC 1.4.3
 * (Contrast, Minimum, level AA) requires 4.5:1 for text and allows 3:1 only for large-scale text (18 point, or 14
 * point bold). Images are shown scaled down in feeds by a factor the platform decides, so a size that is large on
 * the canvas cannot be shown to stay large on screen; the 3:1 exception is therefore not taken.
 */
export const MIN_CONTRAST = 4.5;
export const CONTRAST_SOURCE = { url: "https://www.w3.org/TR/WCAG22/#contrast-minimum", readAt: "2026-12-19" } as const;

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

/** Parses #rgb or #rrggbb (the only colour forms a brand kit may use). */
export function parseHex(hex: string): Rgb {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) throw new Error(`not a #rgb or #rrggbb colour: ${hex}`);
  const h = m[1]!.length === 3 ? [...m[1]!].map((c) => c + c).join("") : m[1]!;
  return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16) };
}

export const toHex = (c: Rgb) => `#${[c.r, c.g, c.b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("")}`;

function channel(v: number): number {
  const s = v / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(c: Rgb): number {
  return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
}

export function contrastRatio(a: Rgb | string, b: Rgb | string): number {
  const la = relativeLuminance(typeof a === "string" ? parseHex(a) : a);
  const lb = relativeLuminance(typeof b === "string" ? parseHex(b) : b);
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/** A colour with opacity composited over a backdrop (sRGB space, as the renderer composites). */
export function over(fg: Rgb, alpha: number, backdrop: Rgb): Rgb {
  return { r: fg.r * alpha + backdrop.r * (1 - alpha), g: fg.g * alpha + backdrop.g * (1 - alpha), b: fg.b * alpha + backdrop.b * (1 - alpha) };
}
