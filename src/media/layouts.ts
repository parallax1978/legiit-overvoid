/**
 * Deterministic SVG layouts. Each layout places the designer's short texts (headline, sub, bullets) into fixed
 * regions of the canvas, fitted with the bundled font's metrics; colours come from the brand kit. The result is
 * the SVG, the fitted text blocks (for the validators) and every text drawn on the image, in reading order, so
 * the seller rule reads exactly what a viewer sees.
 *
 * Sizes are in units of the canvas width / 1080. The smallest text size is 34 units for body text and 40 for
 * headlines: about 12 and 14 CSS pixels when the image fills a 390-pixel-wide phone screen. These are our design
 * choices (no platform publishes a minimum), recorded here so a change is deliberate.
 */
import type { BrandKit } from "./brand";
import { over, toHex } from "./color";
import type { Defect } from "../families/types";
import { FONT_FAMILY } from "./font";
import { fitBlock, type Box, type FittedBlock, type TextBlockSpec } from "./text";

export type DesignLayout = "quote" | "stat" | "list" | "checklist" | "title";

/** What the designer role decides: a layout and short texts (DesignOut in src/roles/specs.ts). */
export interface Design {
  layout: DesignLayout;
  headline: string;
  sub: string | null;
  bullets: string[];
}

export interface LayoutResult {
  svg: string;
  width: number;
  height: number;
  blocks: FittedBlock[];
  defects: Defect[];
  /** Every text drawn on the image, in reading order. */
  imageText: string[];
}

export const MIN_BODY_UNITS = 34;
export const MIN_HEADLINE_UNITS = 40;
const LINE = 1.22; // at least Inter's ascender-to-descender band (1.21 em), so lines never overlap

const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const n = (v: number) => String(Math.round(v * 100) / 100);

function textSvg(b: FittedBlock): string {
  const weight = b.weight === "bold" ? 700 : 400;
  const attrs = `font-family="${FONT_FAMILY}" font-weight="${weight}" font-size="${n(b.size)}" fill="${b.color}" style="font-kerning:none"`;
  const parts: string[] = [];
  if (b.prefix) parts.push(`<text x="${n(b.box.x)}" y="${n(b.baselines[0]!)}" ${attrs}>${esc(b.prefix)}</text>`);
  b.lines.forEach((line, i) => {
    const x = b.align === "middle" ? b.box.x + b.box.w / 2 : b.box.x + b.indent;
    parts.push(`<text x="${n(x)}" y="${n(b.baselines[i]!)}" text-anchor="${b.align}" ${attrs}>${esc(line)}</text>`);
  });
  return parts.join("");
}

function shift(b: FittedBlock, dy: number): FittedBlock {
  return { ...b, box: { ...b.box, y: b.box.y + dy }, baselines: b.baselines.map((y) => Math.round((y + dy) * 100) / 100) };
}

interface StackItem {
  spec: Omit<TextBlockSpec, "box">;
  weight: number; // share of the area's height
}

/** Fit each item in its share of the area, then stack the fitted blocks (top, or centred as a group). */
function stack(area: Box, items: StackItem[], gap: number, valign: "top" | "center"): { blocks: FittedBlock[]; defects: Defect[] } {
  const total = items.reduce((a, i) => a + i.weight, 0);
  const room = area.h - gap * Math.max(0, items.length - 1);
  const fitted: FittedBlock[] = [];
  const defects: Defect[] = [];
  for (const it of items) {
    const h = Math.floor((room * it.weight) / total);
    const r = fitBlock({ ...it.spec, box: { x: area.x, y: 0, w: area.w, h } });
    if (r.ok) fitted.push(r.block);
    else defects.push(r.defect);
  }
  if (defects.length) return { blocks: [], defects };
  const used = fitted.reduce((a, b) => a + b.usedHeight, 0) + gap * Math.max(0, fitted.length - 1);
  let y = area.y + (valign === "center" ? Math.max(0, (area.h - used) / 2) : 0);
  const blocks = fitted.map((b) => {
    const placed = shift({ ...b, box: { ...b.box, h: b.usedHeight } }, y);
    y += b.usedHeight + gap;
    return placed;
  });
  return { blocks, defects };
}

const BULLET = "•\u00a0";
const CHECK = "✓\u00a0";

function headlineSpec(text: string, u: number, maxUnits: number, color: string, bg: string, align: "start" | "middle" = "start"): Omit<TextBlockSpec, "box"> {
  return { field: "headline", text, weight: "bold", maxSize: Math.round(maxUnits * u), minSize: Math.round(MIN_HEADLINE_UNITS * u), lineHeight: LINE, color, background: bg, align };
}
function bodySpec(field: string, text: string, u: number, maxUnits: number, color: string, bg: string, align: "start" | "middle" = "start", prefix?: string): Omit<TextBlockSpec, "box"> {
  return { field, text, weight: "regular", maxSize: Math.round(maxUnits * u), minSize: Math.round(MIN_BODY_UNITS * u), lineHeight: LINE, color, background: bg, align, ...(prefix ? { prefix } : {}) };
}

/** Brand mark at the bottom: the kit's logo, else its wordmark, else nothing (the neutral kit has neither). */
function footer(kit: BrandKit, W: number, H: number, u: number, m: number, textColor: string, bg: string): { svg: string; blocks: FittedBlock[]; defects: Defect[]; height: number } {
  const h = Math.round(72 * u);
  if (kit.logo) {
    const lh = Math.round(56 * u);
    const lw = Math.round((kit.logo.width / kit.logo.height) * lh);
    return { svg: `<image x="${m}" y="${H - m - lh}" width="${lw}" height="${lh}" href="${kit.logo.dataUri}" preserveAspectRatio="xMinYMid meet"/>`, blocks: [], defects: [], height: h };
  }
  if (kit.wordmark) {
    const r = fitBlock({ field: "wordmark", text: kit.wordmark, weight: "bold", box: { x: m, y: H - m - h, w: W - 2 * m, h }, maxSize: Math.round(40 * u), minSize: Math.round(MIN_BODY_UNITS * u), lineHeight: LINE, color: textColor, background: bg, align: "start" });
    return r.ok ? { svg: textSvg(r.block), blocks: [r.block], defects: [], height: h } : { svg: "", blocks: [], defects: [r.defect], height: h };
  }
  return { svg: "", blocks: [], defects: [], height: 0 };
}

function finish(W: number, H: number, background: string, decor: string[], blocks: FittedBlock[], defects: Defect[]): LayoutResult {
  const body = blocks.map(textSvg).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="${background}"/>${decor.join("")}${body}</svg>`;
  return { svg, width: W, height: H, blocks, defects, imageText: blocks.map((b) => b.lines.join(" ")) };
}

function designItems(d: Design, u: number, c: BrandKit["colors"], bg: string, align: "start" | "middle", scale = 1): StackItem[] {
  const items: StackItem[] = [];
  const hlMax: Record<DesignLayout, number> = { title: 120, list: 92, checklist: 92, quote: 100, stat: 150 };
  const hlWeight: Record<DesignLayout, number> = { title: 3, list: 2, checklist: 2, quote: 3, stat: 2.5 };
  items.push({ spec: headlineSpec(d.layout === "quote" ? `“${d.headline}”` : d.headline, u, hlMax[d.layout] * scale, c.text, bg, align), weight: hlWeight[d.layout] });
  if (d.sub) items.push({ spec: bodySpec("sub", d.sub, u, 54 * scale, c.mutedText, bg, align), weight: d.layout === "stat" ? 1.5 : d.layout === "title" ? 1.2 : 1 });
  d.bullets.forEach((b, i) => items.push({ spec: bodySpec(`bullets.${i}`, b, u, 52 * scale, c.text, bg, "start", d.layout === "checklist" ? CHECK : BULLET), weight: 1 }));
  return items;
}

/** Feed card (Instagram, Facebook, Threads, X, LinkedIn, Bluesky canvases). */
export function cardLayout(d: Design, kit: BrandKit, W: number, H: number): LayoutResult {
  const u = W / 1080;
  const m = Math.round(72 * u);
  const c = kit.colors;
  const f = footer(kit, W, H, u, m, c.text, c.background);
  const top = m + Math.round(56 * u);
  const area: Box = { x: m, y: top, w: W - 2 * m, h: H - top - m - f.height - (f.height ? Math.round(24 * u) : 0) };
  const s = stack(area, designItems(d, u, c, c.background, "start"), Math.round(36 * u), "center");
  const decor = [`<rect x="${m}" y="${m}" width="${Math.round(120 * u)}" height="${Math.round(12 * u)}" fill="${c.accent}"/>`, f.svg];
  return finish(W, H, c.background, decor, [...s.blocks, ...f.blocks], [...s.defects, ...f.defects]);
}

/** Pin: headline on an accent band, the rest below on the background. */
export function pinLayout(d: Design, kit: BrandKit, W: number, H: number): LayoutResult {
  const u = W / 1080;
  const m = Math.round(72 * u);
  const c = kit.colors;
  const band = Math.round(H * 0.42);
  const head = stack({ x: m, y: m, w: W - 2 * m, h: band - 2 * m }, [{ spec: headlineSpec(d.headline, u, 120, c.onAccent, c.accent), weight: 1 }], 0, "center");
  const f = footer(kit, W, H, u, m, c.text, c.background);
  const rest: StackItem[] = [];
  if (d.sub) rest.push({ spec: bodySpec("sub", d.sub, u, 56, c.mutedText, c.background), weight: 1.2 });
  d.bullets.forEach((b, i) => rest.push({ spec: bodySpec(`bullets.${i}`, b, u, 52, c.text, c.background, "start", d.layout === "checklist" ? CHECK : BULLET), weight: 1 }));
  const restArea: Box = { x: m, y: band + m, w: W - 2 * m, h: H - band - 2 * m - f.height };
  const body = rest.length ? stack(restArea, rest, Math.round(32 * u), "top") : { blocks: [], defects: [] };
  const decor = [`<rect x="0" y="0" width="${W}" height="${band}" fill="${c.accent}"/>`, f.svg];
  return finish(W, H, c.background, decor, [...head.blocks, ...body.blocks, ...f.blocks], [...head.defects, ...body.defects, ...f.defects]);
}

/** Video thumbnail: the headline alone, large, on the accent colour (sub and bullets are not drawn). */
export function thumbnailLayout(d: Design, kit: BrandKit, W: number, H: number): LayoutResult {
  const u = H / 1080; // a landscape canvas is scaled by its height
  const m = Math.round(96 * u);
  const c = kit.colors;
  const s = stack({ x: m, y: m, w: Math.round(W * 0.78) - m, h: H - 2 * m }, [{ spec: headlineSpec(d.headline, u, 170, c.onAccent, c.accent), weight: 1 }], 0, "center");
  const decor = [`<rect x="${m}" y="${H - m - Math.round(18 * u)}" width="${Math.round(220 * u)}" height="${Math.round(18 * u)}" fill="${c.onAccent}"/>`];
  return finish(W, H, c.accent, decor, s.blocks, s.defects);
}

/**
 * Vertical cover (9:16) for a text-only video or a Short/Reel cover. Text stays inside a safe area: 220 units from
 * the top, 420 from the bottom and 160 from the right, where the apps draw their own controls and captions. These
 * margins are our design choice; the platforms' documentation read gives none.
 */
export function verticalLayout(d: Design, kit: BrandKit, W: number, H: number): LayoutResult {
  const u = W / 1080;
  const c = kit.colors;
  const left = Math.round(72 * u);
  const area: Box = { x: left, y: Math.round(220 * u), w: W - left - Math.round(160 * u), h: H - Math.round(220 * u) - Math.round(420 * u) };
  const s = stack(area, designItems(d, u, c, c.background, "start", 1.05), Math.round(40 * u), "center");
  const decor = [`<rect x="${left}" y="${area.y - Math.round(48 * u)}" width="${Math.round(120 * u)}" height="${Math.round(12 * u)}" fill="${c.accent}"/>`];
  return finish(W, H, c.background, decor, s.blocks, s.defects);
}

/**
 * Carousel: a cover slide (headline and sub), then one slide per bullet, each numbered "k/n". Every slide is the
 * same size, so no platform crops one to another's ratio.
 */
export function carouselLayout(d: Design, kit: BrandKit, W: number, H: number): LayoutResult[] {
  const u = W / 1080;
  const m = Math.round(72 * u);
  const c = kit.colors;
  const total = 1 + d.bullets.length;
  const slide = (k: number, items: StackItem[], bg: string, fg: string): LayoutResult => {
    const counter = fitBlock({ field: "counter", text: `${k}/${total}`, weight: "regular", box: { x: W - m - Math.round(200 * u), y: m - Math.round(10 * u), w: Math.round(200 * u), h: Math.round(64 * u) }, maxSize: Math.round(MIN_BODY_UNITS * u), minSize: Math.round(MIN_BODY_UNITS * u), lineHeight: LINE, color: fg, background: bg, align: "start" });
    const f = footer(kit, W, H, u, m, fg, bg);
    const top = m + Math.round(80 * u);
    const s = stack({ x: m, y: top, w: W - 2 * m, h: H - top - m - f.height }, items, Math.round(36 * u), "center");
    const blocks = [...s.blocks, ...f.blocks, ...(counter.ok ? [counter.block] : [])];
    return finish(W, H, bg, [f.svg], blocks, [...s.defects, ...f.defects, ...(counter.ok ? [] : [counter.defect])]);
  };
  const cover: StackItem[] = [{ spec: headlineSpec(d.headline, u, 120, c.onAccent, c.accent), weight: 3 }];
  if (d.sub) cover.push({ spec: bodySpec("sub", d.sub, u, 56, c.onAccent, c.accent), weight: 1.2 });
  const out = [slide(1, cover, c.accent, c.onAccent)];
  d.bullets.forEach((b, i) => out.push(slide(i + 2, [{ spec: { ...bodySpec(`bullets.${i}`, b, u, 88, c.text, c.background), weight: "bold" as const, minSize: Math.round(MIN_HEADLINE_UNITS * u) }, weight: 1 }], c.background, c.mutedText)));
  return out;
}

/** Burned-in caption: white text on a dark box, transparent elsewhere (overlaid on video frames). */
export function captionLayout(text: string, W: number, boxH: number): LayoutResult {
  const u = W / 1080;
  const m = Math.round(72 * u);
  const pad = Math.round(24 * u);
  const r = fitBlock({ field: "caption", text, weight: "bold", box: { x: m + pad, y: pad, w: W - 2 * m - 2 * pad, h: boxH - 2 * pad }, maxSize: Math.round(56 * u), minSize: Math.round(MIN_HEADLINE_UNITS * u), lineHeight: LINE, color: CAPTION_TEXT, background: CAPTION_BOX_WORST_CASE, align: "middle" });
  if (!r.ok) return { svg: "", width: W, height: boxH, blocks: [], defects: [r.defect], imageText: [] };
  const b = r.block;
  const h = b.usedHeight + 2 * pad;
  const top = boxH - h;
  const placed = shift({ ...b, box: { ...b.box, h: b.usedHeight } }, top);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${boxH}" viewBox="0 0 ${W} ${boxH}"><rect x="${m}" y="${n(top)}" width="${W - 2 * m}" height="${n(h)}" rx="${Math.round(16 * u)}" fill="#000000" fill-opacity="${CAPTION_BOX_OPACITY}"/>${textSvg(placed)}</svg>`;
  return { svg, width: W, height: boxH, blocks: [placed], defects: [], imageText: [placed.lines.join(" ")] };
}

export const CAPTION_TEXT = "#FFFFFF";
export const CAPTION_BOX_OPACITY = 0.78;
/** The caption box over the brightest possible frame (white): the lowest contrast the caption can have. */
export const CAPTION_BOX_WORST_CASE = toHex(over({ r: 0, g: 0, b: 0 }, CAPTION_BOX_OPACITY, { r: 255, g: 255, b: 255 }));

export function layoutFor(kind: "card" | "pin" | "thumbnail" | "vertical", d: Design, kit: BrandKit, W: number, H: number): LayoutResult {
  switch (kind) {
    case "card":
      return cardLayout(d, kit, W, H);
    case "pin":
      return pinLayout(d, kit, W, H);
    case "thumbnail":
      return thumbnailLayout(d, kit, W, H);
    case "vertical":
      return verticalLayout(d, kit, W, H);
  }
}
