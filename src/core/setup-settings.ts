/**
 * Setup settings: the non-secret values an owner or operator records on the dashboard that the engine reads from
 * ov.settings: Settings → Brand and sender for the sender and the brand kit, Accounts → AI providers and models for the answer panel.
 * Credentials never go here: keys and tokens are entered on an integration's own screen, into the vault.
 * - outreach.sender: the sender identity cold outreach carries in the lines each recipient's rules require (name,
 *   postal address, opt-out address; contact-eligibility.ts). Needed only where outreach runs.
 * - ai.panel.models: the model each answer surface is asked with for the AI answer panel (family 05), whose cited and
 *   consulted pages feed page discovery. Needed only where an answer engine is connected; a surface without one asks
 *   nothing.
 * - brand.kit.legiit: the colours, name and logo Legiit's images and videos are drawn with (src/media/brand.ts). Until
 *   it is recorded they are drawn in neutral greys without a name.
 */
import { z } from "zod";
import { BrandKitSchema, kitContrast } from "../media/brand";

/** The answer surfaces the ai_answers adapter can ask (its account's external id names the surface). */
export const ANSWER_SURFACES = ["openai", "anthropic", "perplexity"] as const;
export type AnswerSurface = (typeof ANSWER_SURFACES)[number];

/** Where an owner records these, as the dashboard names it. Exceptions and adapter failures point here. */
export const SETUP_PATH = "Settings → Brand and sender";
export const PANEL_PATH = "Accounts → AI providers and models → Questions for answer engines";

export type SetupSettingKey = "outreach.sender" | "ai.panel.models" | "brand.kit.legiit";

const optional = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));

export const SenderZ = z.object({
  name: z.string().trim().min(1, "the sender's name is required").max(200),
  postalAddress: optional(500),
  replyAddress: optional(254).refine((v) => v === null || z.email().safeParse(v).success, "the reply address must be an email address"),
});
export type SenderSetting = z.infer<typeof SenderZ>;

// A model id is a short name. A value shaped like a provider key is refused so a key pasted into the wrong box is not
// stored in plain settings (keys go on the integration's own screen, into the vault).
const KEY_SHAPE = /^(sk-|sk_|pplx-|xai-|AIza)|^[A-Za-z0-9_-]{48,}$/;
const ModelIdZ = z
  .string()
  .trim()
  .min(1, "a model id is required")
  .max(120)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:/@+-]*$/, "a model id is letters, digits and . _ : / @ + -")
  .refine((v) => !KEY_SHAPE.test(v), "that looks like an API key: keys go in the API key box of the integration, never in a setting");

export const PanelModelsZ = z
  .record(z.string(), ModelIdZ)
  .superRefine((o, ctx) => {
    const unknown = Object.keys(o).filter((k) => !(ANSWER_SURFACES as readonly string[]).includes(k));
    if (unknown.length) ctx.addIssue({ code: "custom", message: `unknown answer surface ${unknown.join(", ")}; expected ${ANSWER_SURFACES.join(", ")}` });
    if (!Object.keys(o).length) ctx.addIssue({ code: "custom", message: "name a model for at least one answer surface" });
  });
export type PanelModelsSetting = Partial<Record<AnswerSurface, string>>;

/** A person's kit is never the placeholder, and every text on it must be readable. */
export const LegiitKitZ = BrandKitSchema.superRefine((k, ctx) => {
  if (k.neutralDefault) ctx.addIssue({ code: "custom", message: "this is the placeholder, not a brand kit" });
  for (const p of kitContrast(k)) if (!p.passes) ctx.addIssue({ code: "custom", message: `${p.pair} is too faint to read (${p.ratio.toFixed(1)}:1)` });
});

export interface SetupSettingDef {
  key: SetupSettingKey;
  title: string;
  /** What reads it, and therefore when it is needed at all. */
  neededFor: string;
  help: string;
  schema: z.ZodType<unknown>;
}

export const SETUP_SETTINGS: ReadonlyArray<SetupSettingDef> = [
  {
    key: "outreach.sender",
    title: "Outreach sender identity",
    neededFor: "cold outreach and its follow-ups (needed before the first one is drafted when outreach is a channel you grant)",
    help: "The name, postal address and reply address cold messages carry where the recipient's rules require them. Not secret.",
    schema: SenderZ,
  },
  {
    key: "ai.panel.models",
    title: "Answer-panel models",
    neededFor: "the AI answer panel and the pages it finds (optional: only where an answer engine is connected and granted)",
    help: "One line per answer surface: surface = model id, for a model of that surface that answers with its web search tool. The surface's API key goes on its own card under Accounts.",
    schema: PanelModelsZ,
  },
  {
    key: "brand.kit.legiit",
    title: "Legiit brand kit",
    neededFor: "images and videos in Legiit's own look (without it they are drawn in neutral greys with no name or logo; text posts do not use it)",
    help: "The boxes start with the colours legiit.com itself uses; change what is wrong and save. The logo is a PNG or JPEG. Nothing is used until you save.",
    schema: LegiitKitZ,
  },
];

export const setupSetting = (key: string): SetupSettingDef | undefined => SETUP_SETTINGS.find((d) => d.key === key);

/** Validate a value for a setup setting; the problems name the field. */
export function parseSetupSetting(key: SetupSettingKey, value: unknown): { ok: true; value: unknown } | { ok: false; errors: string[] } {
  const def = setupSetting(key);
  if (!def) return { ok: false, errors: ["unknown setting"] };
  const r = def.schema.safeParse(value);
  if (r.success) return { ok: true, value: r.data };
  return { ok: false, errors: r.error.issues.map((i) => `${i.path.length ? `${i.path.join(".")}: ` : ""}${i.message}`) };
}

/** The dashboard's model lines ("openai = model-id", one per line; blank lines ignored) as a setting value. */
export function parsePanelModelLines(text: string): { ok: true; value: Record<string, string> } | { ok: false; errors: string[] } {
  const out: Record<string, string> = {};
  const errors: string[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line) return;
    const m = /^([A-Za-z]+)\s*[=:]\s*(.+)$/.exec(line);
    if (!m) return void errors.push(`Line ${i + 1}: write surface = model id`);
    const surface = m[1]!.toLowerCase();
    if (surface in out) return void errors.push(`Line ${i + 1}: ${surface} is named twice`);
    out[surface] = m[2]!.trim();
  });
  return errors.length ? { ok: false, errors } : { ok: true, value: out };
}

/** The recorded models per surface, as the panel reads them (a malformed record reads as none). */
export function recordedPanelModels(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => typeof v === "string" && v.trim())
      .map(([k, v]) => [k.toLowerCase(), String(v).trim()]),
  );
}
