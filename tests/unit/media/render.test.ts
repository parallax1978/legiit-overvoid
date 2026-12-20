/**
 * Image media: every form renders at its exact dimensions in an accepted format within its size limit, text is
 * fitted with the bundled font (shrink and wrap, then a machine-readable overflow defect), contrast is measured,
 * renders are byte-stable, and every text drawn is returned for the seller rule.
 */
import { describe, expect, it } from "vitest";
import { Resvg } from "@resvg/resvg-js";
import { NEUTRAL_KIT, parseKit, kitContrast, type BrandKit } from "@/media/brand";
import { contrastRatio, MIN_CONTRAST } from "@/media/color";
import { FONT_FAMILY, FONT_FILES, missingGlyphs, textWidth } from "@/media/font";
import { cardLayout, layoutFor, MIN_HEADLINE_UNITS, type Design } from "@/media/layouts";
import { encodeForSpec, rasterize, renderCarousel, renderImageForm, sha256 } from "@/media/render";
import { MEDIA_FORM_IDS, MEDIA_SPECS, mediaSpec, type ImageSpec, type MediaFormId } from "@/media/specs";
import { cleanText, fitBlock, fitsFromDetail, wrap } from "@/media/text";
import { imageInfo, measureContrast, validateImage } from "@/media/validate";

const DESIGN: Design = {
  layout: "list",
  headline: "Hire a vetted SEO freelancer for your next site audit",
  sub: "Fixed prices and delivery dates up front",
  bullets: ["Compare reviews from real buyers", "Pay only when the order is delivered", "Message the seller before you order"],
};
const IMAGE_FORMS = MEDIA_FORM_IDS.filter((id) => mediaSpec(id).kind === "image");

describe("image forms", () => {
  it.each(IMAGE_FORMS.filter((id) => (MEDIA_SPECS[id] as ImageSpec).layout !== "carousel"))("%s renders at its exact size, format and limit", (id) => {
    const spec = mediaSpec(id) as ImageSpec;
    const r = renderImageForm(id, DESIGN, NEUTRAL_KIT);
    if (!r.ok) throw new Error(JSON.stringify(r.defects));
    const info = imageInfo(r.image.bytes)!;
    expect(info).toEqual({ contentType: r.image.contentType, width: spec.width, height: spec.height });
    expect(spec.contentTypes).toContain(info.contentType);
    if (spec.maxBytes !== null) expect(r.image.bytes.length).toBeLessThanOrEqual(spec.maxBytes);
    if (spec.maxPixelsExclusive) expect(spec.width * spec.height).toBeLessThan(spec.maxPixelsExclusive);
    if (spec.pngMaxBytes && info.contentType === "image/png") expect(r.image.bytes.length).toBeLessThanOrEqual(spec.pngMaxBytes);
    expect(r.image.sha256).toBe(sha256(r.image.bytes));
    // Every text drawn is returned, so the seller rule reads what a viewer sees.
    expect(r.image.imageText[0]).toBe(DESIGN.headline);
    if (spec.layout !== "thumbnail") expect(r.image.imageText).toEqual(expect.arrayContaining([DESIGN.sub, ...DESIGN.bullets]));
  });

  it("Instagram feed images are JPEG (the only format the API accepts)", () => {
    const r = renderImageForm("instagram.feed_image", DESIGN, NEUTRAL_KIT);
    expect(r.ok && r.image.contentType).toBe("image/jpeg");
  });

  it("a carousel is a cover plus one slide per bullet, every slide the same exact size", () => {
    const r = renderCarousel("instagram.carousel_slide", DESIGN, NEUTRAL_KIT);
    if (!r.ok) throw new Error(JSON.stringify(r.defects));
    expect(r.slides).toHaveLength(1 + DESIGN.bullets.length);
    for (const s of r.slides) expect(imageInfo(s.bytes)).toMatchObject({ width: 1440, height: 1800, contentType: "image/jpeg" });
    expect(r.slides[2]!.imageText).toEqual(expect.arrayContaining([DESIGN.bullets[1], `3/${1 + DESIGN.bullets.length}`]));
  }, 30_000); // several full-size JPEG renders: seconds of CPU, more when other suites share the machine

  it("renders are byte-stable (PNG and JPEG)", () => {
    for (const id of ["facebook.photo", "instagram.feed_image"] as MediaFormId[]) {
      const a = renderImageForm(id, DESIGN, NEUTRAL_KIT);
      const b = renderImageForm(id, DESIGN, NEUTRAL_KIT);
      expect(a.ok && b.ok).toBe(true);
      if (a.ok && b.ok) expect(a.image.sha256).toBe(b.image.sha256);
    }
  }, 30_000); // four full-size renders: about 2 s on an idle machine, over 6 s with other suites on the same CPUs

  it("uses only the bundled font: rendered glyphs stay inside the measured advance width", () => {
    const text = "Hire a vetted SEO freelancer";
    for (const weight of ["regular", "bold"] as const) {
      const size = 64;
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1400" height="200"><text x="10" y="120" font-family="${FONT_FAMILY}" font-weight="${weight === "bold" ? 700 : 400}" font-size="${size}" style="font-kerning:none">${text}</text></svg>`;
      const bbox = new Resvg(svg, { font: { fontFiles: [FONT_FILES.regular, FONT_FILES.bold], loadSystemFonts: false, defaultFontFamily: FONT_FAMILY } }).getBBox()!;
      const measured = textWidth(text, weight, size);
      expect(bbox.x + bbox.width).toBeLessThanOrEqual(10 + measured + 1);
      expect(bbox.width).toBeGreaterThan(measured * 0.95);
    }
  });
});

describe("text fitting", () => {
  const base = { field: "headline", weight: "bold" as const, maxSize: 120, minSize: 40, lineHeight: 1.22, color: "#111827", background: "#FFFFFF", align: "start" as const };

  it("shrinks and wraps moderate overflow instead of failing", () => {
    const text = "A practical checklist before you hire an SEO freelancer for a site audit";
    expect(wrap(text, "bold", 120, 900)!.length * 120 * 1.22).toBeGreaterThan(400); // does not fit at the maximum size
    const r = fitBlock({ ...base, text, box: { x: 0, y: 0, w: 900, h: 400 } });
    if (!r.ok) throw new Error(r.defect.detail);
    expect(r.block.size).toBeLessThan(120);
    expect(r.block.size).toBeGreaterThanOrEqual(40);
    expect(r.block.lines.length).toBeGreaterThan(1);
    expect(r.block.lines.join(" ")).toBe(text);
    for (const l of r.block.lines) expect(textWidth(l, "bold", r.block.size)).toBeLessThanOrEqual(900);
    expect(r.block.usedHeight).toBeLessThanOrEqual(400);
  });

  it("reports overflow it cannot fix as a defect naming the field and a character budget; the budget then fits", () => {
    const long = "Everything a small business should check before hiring an SEO freelancer, from audits and keyword research to reporting, pricing, delivery times and reviews from other buyers";
    const box = { x: 0, y: 0, w: 900, h: 150 };
    const r = fitBlock({ ...base, text: long, box });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.defect.code).toBe("text_overflow");
    expect(r.defect.detail).toMatch(/^headline: \d+ characters do not fit in \d+ line\(s\) at the minimum 40px; about \d+ fit$/);
    const budget = fitsFromDetail(r.defect.detail)!;
    expect(budget).toBeLessThan(long.length);
    const cut = long.slice(0, budget + 1).replace(/\s+\S*$/, "");
    expect(fitBlock({ ...base, text: cut, box }).ok).toBe(true);
  });

  it("a layout with an overlong headline fails with the defect, never a truncated image", () => {
    const r = renderImageForm("pinterest.pin", { ...DESIGN, headline: "word ".repeat(200).trim() }, NEUTRAL_KIT);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.defects.map((d) => d.code)).toContain("text_overflow");
  });

  it("missing glyphs and empty text are defects; control and bidi characters are removed", () => {
    expect(missingGlyphs("Hire 🙂", "regular")).toEqual(["🙂"]);
    const r = fitBlock({ ...base, text: "Hire 🙂", box: { x: 0, y: 0, w: 900, h: 300 } });
    expect(!r.ok && r.defect.code).toBe("glyph_missing");
    expect(fitBlock({ ...base, text: "  ", box: { x: 0, y: 0, w: 900, h: 300 } })).toMatchObject({ ok: false, defect: { code: "text_empty" } });
    expect(cleanText("a\u202Eb\u0007c\n d")).toBe("a b c d");
  });

  it("escapes text in the SVG", () => {
    const l = cardLayout({ ...DESIGN, headline: `Fees & "terms" <b>` }, NEUTRAL_KIT, 1440, 1800);
    expect(l.svg).toContain("Fees &amp; &quot;terms&quot; &lt;b&gt;");
    expect(l.svg).not.toContain("<b>");
  });
});

describe("contrast and kits", () => {
  it("the neutral kit passes 4.5:1 for every pair its layouts use, and is labelled as a placeholder", () => {
    expect(kitContrast(NEUTRAL_KIT).every((p) => p.passes)).toBe(true);
    expect(NEUTRAL_KIT.neutralDefault).toBe(true);
    expect(NEUTRAL_KIT.label).toMatch(/placeholder/i);
  });

  it("low-contrast text is a defect", () => {
    const pale: BrandKit = { ...NEUTRAL_KIT, id: "pale", neutralDefault: false, colors: { ...NEUTRAL_KIT.colors, mutedText: "#B0B0B0" } };
    expect(contrastRatio("#B0B0B0", "#FFFFFF")).toBeLessThan(MIN_CONTRAST);
    const r = renderImageForm("threads.image", DESIGN, pale);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.defects).toEqual(expect.arrayContaining([expect.objectContaining({ code: "contrast_low", detail: expect.stringMatching(/^sub: #B0B0B0 on #FFFFFF is 2\.\d\d:1; at least 4\.5:1/) })]));
  });

  it("contrast is also measured from the rendered pixels", () => {
    const l = layoutFor("card", DESIGN, NEUTRAL_KIT, 1440, 1800);
    const raster = rasterize(l.svg);
    const head = l.blocks.find((b) => b.field === "headline")!;
    const m = measureContrast(raster, head.box);
    expect(m.background.toLowerCase()).toBe("#ffffff");
    expect(m.text.toLowerCase()).toBe("#111827");
    expect(m.ratio).toBeCloseTo(contrastRatio("#111827", "#FFFFFF"), 2);
  });

  it("validators catch wrong dimensions, a mislabelled format and an oversized file", () => {
    const l = layoutFor("card", DESIGN, NEUTRAL_KIT, 1440, 1800);
    const raster = rasterize(l.svg);
    const pin = mediaSpec("pinterest.pin") as ImageSpec;
    const codes = validateImage(pin, raster.png, "image/jpeg", l, raster).map((d) => d.code);
    expect(codes).toEqual(expect.arrayContaining(["image_dimensions", "image_format"]));
    const tiny: ImageSpec = { ...(mediaSpec("bluesky.image") as ImageSpec), maxBytes: 1000 };
    expect(validateImage(tiny, raster.png, "image/png", l, raster).map((d) => d.code)).toContain("image_too_large");
  });

  it("a PNG above the platform's PNG recommendation is sent as JPEG; a file no encoding fits is a defect", () => {
    const fb = mediaSpec("facebook.photo") as ImageSpec;
    const w = 64;
    const pixels = Buffer.alloc(w * w * 4, 255);
    const big = { png: Buffer.alloc(fb.pngMaxBytes! + 1), pixels, width: w, height: w };
    const enc = encodeForSpec(fb, big);
    expect("contentType" in enc && enc.contentType).toBe("image/jpeg");
    const none = encodeForSpec({ ...fb, maxBytes: 10 }, big);
    expect("code" in none && none.code).toBe("image_too_large");
  });

  it("a recorded kit with a logo renders; an invalid kit is refused with the reason", () => {
    const logoPng = rasterize(`<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="#1F2937"/></svg>`).png;
    const kit = parseKit({ id: "test-kit", label: "Test kit", colors: NEUTRAL_KIT.colors, logo: { dataUri: `data:image/png;base64,${logoPng.toString("base64")}`, width: 40, height: 20 } });
    expect(kit.ok).toBe(true);
    if (kit.ok) expect(renderImageForm("instagram.feed_image", DESIGN, kit.kit).ok).toBe(true);
    expect(parseKit({ id: "x", label: "x", colors: { ...NEUTRAL_KIT.colors, text: "red" } }).ok).toBe(false);
    expect(parseKit({ id: "x", label: "x", colors: NEUTRAL_KIT.colors, logo: { dataUri: "https://example.com/logo.png", width: 1, height: 1 } }).ok).toBe(false);
  });

  it("minimum text sizes are stated in canvas units", () => {
    expect(MIN_HEADLINE_UNITS).toBeGreaterThanOrEqual(40);
  });
});
