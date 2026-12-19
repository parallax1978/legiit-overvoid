/**
 * Rendering: SVG layout → pixels with resvg (bundled font files only, system fonts off) → PNG or JPEG bytes that
 * meet the form's spec. PNG comes from resvg; JPEG from jpeg-js (pure JavaScript), so both are byte-stable for the
 * same input and library versions. A form whose limits cannot be met is a defect, never a silently degraded file.
 */
import { createHash } from "node:crypto";
import { Resvg } from "@resvg/resvg-js";
import { encode as encodeJpegRaw } from "jpeg-js";
import type { Defect } from "../families/types";
import type { BrandKit } from "./brand";
import { FONT_FAMILY, FONT_FILES } from "./font";
import { carouselLayout, layoutFor, type Design, type LayoutResult } from "./layouts";
import { mediaSpec, type ImageContentType, type ImageSpec, type MediaFormId } from "./specs";
import { measureContrast, validateImage } from "./validate";

export interface Raster {
  png: Buffer;
  /** RGBA, row-major. */
  pixels: Buffer;
  width: number;
  height: number;
}

export function rasterize(svg: string): Raster {
  const r = new Resvg(svg, {
    font: { fontFiles: [FONT_FILES.regular, FONT_FILES.bold], loadSystemFonts: false, defaultFontFamily: FONT_FAMILY },
    logLevel: "off",
  });
  const img = r.render();
  return { png: img.asPng(), pixels: img.pixels, width: img.width, height: img.height };
}

/** JPEG qualities tried in order until the file fits the form's size limit (92 first: text edges stay clean). */
export const JPEG_QUALITIES = [92, 86, 80, 74, 68, 62] as const;

export function encodeJpeg(r: Raster, quality: number): Buffer {
  // The layouts paint an opaque background first, so the alpha channel is always 255 and can be ignored.
  return encodeJpegRaw({ width: r.width, height: r.height, data: r.pixels }, quality).data;
}

export const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");

export interface RenderedImage {
  formId: MediaFormId;
  bytes: Buffer;
  contentType: ImageContentType;
  width: number;
  height: number;
  sha256: string;
  /** JPEG quality used, or null for PNG. */
  quality: number | null;
  /** Every text drawn on the image, in reading order (checked by the seller rule). */
  imageText: string[];
  layout: LayoutResult;
  /** Contrast measured from the rendered pixels for every text block (each at least the WCAG minimum, or no image). */
  contrast: Array<{ field: string; ratio: number }>;
}

export type RenderResult = { ok: true; image: RenderedImage } | { ok: false; defects: Defect[] };

/** Choose the encoding: the first accepted format that fits the size limit (and the PNG recommendation, if any). */
export function encodeForSpec(spec: ImageSpec, r: Raster): { bytes: Buffer; contentType: ImageContentType; quality: number | null } | Defect {
  const limit = spec.maxBytes ?? Number.POSITIVE_INFINITY;
  let smallest = Number.POSITIVE_INFINITY;
  for (const ct of spec.contentTypes) {
    if (ct === "image/png") {
      const pngLimit = Math.min(limit, spec.pngMaxBytes ?? Number.POSITIVE_INFINITY);
      smallest = Math.min(smallest, r.png.length);
      if (r.png.length <= pngLimit) return { bytes: r.png, contentType: ct, quality: null };
      continue;
    }
    for (const q of JPEG_QUALITIES) {
      const jpg = encodeJpeg(r, q);
      smallest = Math.min(smallest, jpg.length);
      if (jpg.length <= limit) return { bytes: jpg, contentType: ct, quality: q };
    }
  }
  return { code: "image_too_large", detail: `${spec.id}: the smallest encoding is ${smallest} bytes; the limit is ${spec.maxBytes} bytes` };
}

function renderLayout(spec: ImageSpec, layout: LayoutResult): RenderResult {
  if (layout.defects.length) return { ok: false, defects: layout.defects };
  let raster: Raster;
  try {
    raster = rasterize(layout.svg);
  } catch (e) {
    return { ok: false, defects: [{ code: "render_failed", detail: `${spec.id}: ${String((e as Error)?.message ?? e).slice(0, 200)}` }] };
  }
  const enc = encodeForSpec(spec, raster);
  if ("code" in enc) return { ok: false, defects: [enc] };
  const defects = validateImage(spec, enc.bytes, enc.contentType, layout, raster);
  if (defects.length) return { ok: false, defects };
  return {
    ok: true,
    image: {
      formId: spec.id as MediaFormId, bytes: enc.bytes, contentType: enc.contentType, width: raster.width, height: raster.height, sha256: sha256(enc.bytes), quality: enc.quality, imageText: layout.imageText, layout,
      contrast: layout.blocks.map((b) => ({ field: b.field, ratio: Math.round(measureContrast(raster, b.box).ratio * 100) / 100 })),
    },
  };
}

function imageSpecOf(formId: MediaFormId): ImageSpec {
  const spec = mediaSpec(formId);
  if (spec.kind !== "image") throw new Error(`${formId} is not an image form`);
  return spec;
}

/** Render one image form from a design and a brand kit, validated against the form's spec. */
export function renderImageForm(formId: MediaFormId, design: Design, kit: BrandKit): RenderResult {
  const spec = imageSpecOf(formId);
  if (spec.layout === "carousel") return { ok: false, defects: [{ code: "form_unsupported", detail: `${formId} renders as a sequence; use renderCarousel` }] };
  return renderLayout(spec, layoutFor(spec.layout, design, kit, spec.width, spec.height));
}

/** Render a carousel: a cover and one slide per bullet, every slide validated against the slide spec. */
export function renderCarousel(formId: MediaFormId, design: Design, kit: BrandKit): { ok: true; slides: RenderedImage[] } | { ok: false; defects: Defect[] } {
  const spec = imageSpecOf(formId);
  const layouts = carouselLayout(design, kit, spec.width, spec.height);
  const slides: RenderedImage[] = [];
  const defects: Defect[] = [];
  layouts.forEach((l, i) => {
    const r = renderLayout(spec, l);
    if (r.ok) slides.push(r.image);
    else defects.push(...r.defects.map((d) => ({ ...d, detail: `slide ${i + 1}: ${d.detail}` })));
  });
  return defects.length ? { ok: false, defects } : { ok: true, slides };
}
