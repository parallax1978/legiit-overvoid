/**
 * Brand kit: the colours, optional logo and optional wordmark the layouts draw with. It is a record (setting
 * `brand.kit.<identity>`, else `brand.kit`), never a marketing value written into code. Until a person records
 * Legiit's kit, the neutral default below is used, and every rendered item says so in its rights record.
 *
 * Logos are accepted only as a PNG or JPEG data URI: a layout never references a file or a remote address, so a
 * render cannot read anything outside its own input.
 */
import { z } from "zod";
import type pg from "pg";
import { one } from "../db/pool";
import { contrastRatio, MIN_CONTRAST } from "./color";
import { imageInfo } from "./validate";

const Hex = z.string().regex(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/);
export const BrandKitSchema = z.object({
  id: z.string().min(1).max(80),
  label: z.string().min(1).max(200),
  /** True only for the built-in placeholder kit. */
  neutralDefault: z.boolean().default(false),
  colors: z.object({
    background: Hex,
    surface: Hex,
    text: Hex,
    mutedText: Hex,
    accent: Hex,
    onAccent: Hex,
  }),
  logo: z
    .object({
      dataUri: z.string().max(2_000_000).regex(/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/),
      width: z.number().int().positive().max(4000),
      height: z.number().int().positive().max(4000),
    })
    .nullable()
    .default(null),
  /** Short text shown as the brand mark when there is no logo (for example the brand's name); null shows none. */
  wordmark: z.string().max(40).nullable().default(null),
});
export type BrandKit = z.infer<typeof BrandKitSchema>;

/** Placeholder kit: neutral greys, no logo, no wordmark. Not Legiit's brand; replace it by recording `brand.kit`. */
export const NEUTRAL_KIT: BrandKit = {
  id: "neutral-default",
  label: "Neutral default kit (placeholder, not Legiit's brand; record the real kit in setting brand.kit)",
  neutralDefault: true,
  colors: { background: "#FFFFFF", surface: "#F2F4F7", text: "#111827", mutedText: "#374151", accent: "#1F2937", onAccent: "#FFFFFF" },
  logo: null,
  wordmark: null,
};

/**
 * What the dashboard's form starts with for Legiit: the colours legiit.com's own style sheets use for buttons, text and
 * page (main and custom style sheets, read 2026-12-22). A suggestion only: a person looks at it and saves it.
 */
export const LEGIIT_SUGGESTION = { name: "Legiit", accent: "#8A12DC", text: "#18181B", background: "#FFFFFF" };

/**
 * A kit from what a person enters: three colours, the name and perhaps a logo. The other colours follow from them: the
 * panel colour is the background with a little of the text in it, quieter text is the text with a little of the
 * background, and text on the main colour is whichever of the two can be read there.
 */
export function brandKitFrom(input: { name: string; accent: string; text: string; background: string; logo: Buffer | BrandKit["logo"] }): BrandKit {
  let logo = input.logo instanceof Uint8Array ? null : input.logo;
  if (input.logo instanceof Uint8Array) {
    const info = imageInfo(input.logo);
    if (!info) throw new Error("the logo must be a PNG or JPEG image");
    logo = { dataUri: `data:${info.contentType};base64,${input.logo.toString("base64")}`, width: info.width, height: info.height };
  }
  const { name, accent, text, background } = input;
  const valid = [accent, text, background].every((x) => /^#[0-9a-fA-F]{6}$/.test(x));
  return {
    id: "legiit", label: `${name} brand kit`, neutralDefault: false, wordmark: name || null, logo,
    colors: {
      background, text, accent,
      surface: valid ? mix(background, text, 0.05) : background,
      mutedText: valid ? mix(text, background, 0.2) : text,
      onAccent: valid && contrastRatio(text, accent) > contrastRatio(background, accent) ? text : background,
    },
  };
}

/** `share` of `b` mixed into `a`, both #rrggbb. */
const mix = (a: string, b: string, share: number): string =>
  `#${[1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - share) + parseInt(b.slice(i, i + 2), 16) * share).toString(16).padStart(2, "0")).join("")}`.toUpperCase();

export type KitResult = { ok: true; kit: BrandKit } | { ok: false; detail: string };

export function parseKit(value: unknown): KitResult {
  const p = BrandKitSchema.safeParse(value);
  if (!p.success) return { ok: false, detail: p.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ").slice(0, 300) };
  return { ok: true, kit: p.data };
}

/** The kit for an identity: `brand.kit.<identity>`, then `brand.kit`, then the neutral default (labelled as such). */
export async function loadBrandKit(c: pg.PoolClient, identity: string | null): Promise<KitResult> {
  const keys = identity ? [`brand.kit.${identity}`, "brand.kit"] : ["brand.kit"];
  for (const key of keys) {
    const row = await one(c, `select value from ov.settings where key = $1`, [key]);
    if (row?.value) {
      const r = parseKit(row.value);
      return r.ok ? r : { ok: false, detail: `setting ${key} is not a valid brand kit: ${r.detail}` };
    }
  }
  return { ok: true, kit: NEUTRAL_KIT };
}

/** The text-on-background pairs a kit's layouts use, with their WCAG contrast. */
export function kitContrast(kit: BrandKit): Array<{ pair: string; ratio: number; passes: boolean }> {
  const c = kit.colors;
  const pairs: Array<[string, string, string]> = [
    ["text on background", c.text, c.background],
    ["mutedText on background", c.mutedText, c.background],
    ["text on surface", c.text, c.surface],
    ["mutedText on surface", c.mutedText, c.surface],
    ["onAccent on accent", c.onAccent, c.accent],
  ];
  return pairs.map(([pair, fg, bg]) => {
    const ratio = contrastRatio(fg, bg);
    return { pair, ratio, passes: ratio >= MIN_CONTRAST };
  });
}
