/**
 * Text fitting with the bundled font's own metrics: greedy word wrap, then shrink in fixed steps down to a minimum
 * size. Text that still does not fit is a machine-readable defect naming the field and roughly how many characters
 * do fit, so the designer can shorten exactly that field. Nothing is ever truncated or hidden.
 */
import { fontMetrics, missingGlyphs, textWidth, type FontWeight } from "./font";
import type { Defect } from "../families/types";

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TextBlockSpec {
  /** Designer field this text came from (headline, sub, bullets.0, …): repair defects name it. */
  field: string;
  text: string;
  weight: FontWeight;
  box: Box;
  maxSize: number;
  minSize: number;
  /** Line advance as a multiple of the font size. */
  lineHeight: number;
  color: string;
  /** The solid colour directly behind the text (contrast is checked against it). */
  background: string;
  align: "start" | "middle";
  /** Optional mark drawn before the first line (a bullet); continuation lines hang at the same indent. */
  prefix?: string;
}

export interface FittedBlock {
  field: string;
  text: string;
  lines: string[];
  size: number;
  weight: FontWeight;
  box: Box;
  /** Baseline y of each line. */
  baselines: number[];
  /** Height actually used, from the box top. */
  usedHeight: number;
  /** Bullet mark drawn at the box's left edge on the first line, and the indent every line starts at. */
  prefix: string;
  indent: number;
  color: string;
  background: string;
  align: "start" | "middle";
}

export type FitResult = { ok: true; block: FittedBlock } | { ok: false; defect: Defect };

/** Remove control characters and collapse whitespace (text never carries layout of its own). */
export function cleanText(t: string): string {
  let out = "";
  for (const ch of t) {
    const cp = ch.codePointAt(0)!;
    const layoutChar = cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f) || (cp >= 0x200b && cp <= 0x200f) || (cp >= 0x2028 && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069);
    out += layoutChar ? " " : ch;
  }
  return out.replace(/\s+/g, " ").trim();
}

/** Greedy wrap at a width; null when a single word is wider than the line. */
export function wrap(text: string, weight: FontWeight, size: number, width: number): string[] | null {
  const words = text.split(" ").filter(Boolean);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const candidate = cur ? `${cur} ${w}` : w;
    if (textWidth(candidate, weight, size) <= width) {
      cur = candidate;
      continue;
    }
    if (!cur) return null; // the word alone does not fit
    lines.push(cur);
    cur = w;
    if (textWidth(w, weight, size) > width) return null;
  }
  if (cur) lines.push(cur);
  return lines;
}

const STEP_FRACTION = 0.04; // shrink in steps of 4% of the maximum size (at least 1 px)

export function fitBlock(spec: TextBlockSpec): FitResult {
  const text = cleanText(spec.text);
  if (!text) return { ok: false, defect: { code: "text_empty", detail: `${spec.field}: no text to place` } };
  const missing = missingGlyphs(text + (spec.prefix ?? ""), spec.weight);
  if (missing.length) return { ok: false, defect: { code: "glyph_missing", detail: `${spec.field}: the bundled font has no glyph for ${missing.map((c) => JSON.stringify(c)).join(", ")}; remove or replace these characters` } };
  const step = Math.max(1, Math.round(spec.maxSize * STEP_FRACTION));
  // The steps end on the minimum size itself, so text that fits only there is placed, never reported as overflow.
  const sizes: number[] = [];
  for (let s = spec.maxSize; s > spec.minSize; s -= step) sizes.push(s);
  sizes.push(spec.minSize);
  for (const size of sizes) {
    const prefix = spec.prefix ?? "";
    const indent = prefix ? textWidth(prefix, spec.weight, size) : 0;
    const lines = wrap(text, spec.weight, size, spec.box.w - indent);
    if (!lines) continue;
    const lineAdvance = size * spec.lineHeight;
    const used = lines.length * lineAdvance;
    if (used > spec.box.h) continue;
    // Each line's ascender-to-descender band (the font's own hhea metrics) is centred in its line advance, so every
    // glyph inside those metrics stays inside the box when the line height is at least the band's height.
    const m = fontMetrics(spec.weight);
    const asc = (m.ascender / m.unitsPerEm) * size;
    const band = ((m.ascender - m.descender) / m.unitsPerEm) * size;
    const first = spec.box.y + (lineAdvance - band) / 2 + asc;
    const baselines = lines.map((_, i) => Math.round((first + i * lineAdvance) * 100) / 100);
    return { ok: true, block: { field: spec.field, text, lines, size, weight: spec.weight, box: spec.box, baselines, usedHeight: used, prefix, indent, color: spec.color, background: spec.background, align: spec.align } };
  }
  return { ok: false, defect: { code: "text_overflow", detail: overflowDetail(spec, text) } };
}

/**
 * "headline: 132 characters do not fit in 3 lines at 48px; about 95 fit". The budget is measured, not estimated: the
 * longest run of whole words from the start that wraps into the box at the minimum size, after the bullet's indent.
 * It is therefore always below the text's own length, and a text cut to it fits.
 */
function overflowDetail(spec: TextBlockSpec, text: string): string {
  const size = spec.minSize;
  const maxLines = Math.max(1, Math.floor(spec.box.h / (size * spec.lineHeight)));
  const indent = spec.prefix ? textWidth(spec.prefix, spec.weight, size) : 0;
  const words = text.split(" ").filter(Boolean);
  let fits = 0;
  for (let k = 1; k <= words.length; k++) {
    const t = words.slice(0, k).join(" ");
    const lines = wrap(t, spec.weight, size, spec.box.w - indent);
    if (!lines || lines.length * size * spec.lineHeight > spec.box.h) break;
    fits = [...t].length;
  }
  return `${spec.field}: ${[...text].length} characters do not fit in ${maxLines} line(s) at the minimum ${size}px; about ${Math.max(1, fits)} fit`;
}

/** The character budget a repair should aim for, read back from an overflow defect. */
export function fitsFromDetail(detail: string): number | null {
  const m = /about (\d+) fit/.exec(detail);
  return m ? Number(m[1]) : null;
}
