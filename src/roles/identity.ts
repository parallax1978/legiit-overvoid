/**
 * Which model actually answered (the user's model-selection pass, item 3; plan section 9, item 13).
 *
 * The provider reports the model it served on every response. That report is compared with the model requested:
 *
 *   verified    the same id (letter case aside), or the same id without the gateway's provider prefix
 *               ("acme/model-x" requested, "model-x" reported): the gateway names the model it was asked for.
 *   alias       an id the owner's configuration lists as a documented alias of the requested one (a dated snapshot id
 *               a provider serves under a moving name), each alias with the page that documents it.
 *   unverified  the response names no model. Recorded as such, never filled in with the id requested.
 *   mismatch    anything else: another model, another provider's model of the same name, or an id that merely starts
 *               with the requested one ("model-x-mini" for "model-x"). Its output is ineligible.
 *
 * There is no prefix or partial match: a longer id is a different model unless the configuration documents it.
 */
export type Identity = "verified" | "alias" | "unverified" | "mismatch";

/** model.aliases: requested model id -> the served ids its provider documents for it, with where that is documented. */
export type Aliases = Record<string, { served: string[]; source: string; readAt?: string }>;

const norm = (s: string) => s.trim().toLowerCase();

/** Check the owner's alias configuration (OV_MODEL_ALIASES, the model.aliases setting): every alias names its source. */
export function parseAliases(v: unknown): Aliases {
  if (v === null || v === undefined || v === "") return {};
  const raw = typeof v === "string" ? JSON.parse(v) : v;
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("model aliases: must map a requested model id to its documented served ids");
  const out: Aliases = {};
  for (const [requested, rec] of Object.entries(raw as Record<string, unknown>)) {
    const r = rec as { served?: unknown; source?: unknown; readAt?: unknown };
    if (!r || typeof r !== "object" || !Array.isArray(r.served) || !r.served.length || !r.served.every((x) => typeof x === "string" && x.trim())) throw new Error(`model aliases: ${requested} needs a non-empty list "served" of model ids`);
    if (typeof r.source !== "string" || !/^https?:\/\//.test(r.source.trim())) throw new Error(`model aliases: ${requested} needs "source", the provider page that documents the alias`);
    out[requested.trim()] = { served: r.served.map((x) => String(x).trim()), source: r.source.trim(), ...(typeof r.readAt === "string" ? { readAt: r.readAt } : {}) };
  }
  return out;
}

export function identityOf(requested: string, served: string | null | undefined, aliases: Aliases = {}): { identity: Identity; detail: string } {
  if (served === null || served === undefined || !served.trim()) return { identity: "unverified", detail: `the provider named no model for ${requested}` };
  const req = norm(requested);
  const got = norm(served);
  if (got === req) return { identity: "verified", detail: served };
  const slash = req.lastIndexOf("/");
  if (slash > 0 && !got.includes("/") && got === req.slice(slash + 1)) return { identity: "verified", detail: `${served} (reported without the provider prefix of ${requested})` };
  const documented = Object.entries(aliases).find(([k]) => norm(k) === req)?.[1];
  if (documented?.served.some((s) => norm(s) === got)) return { identity: "alias", detail: `${served}, a documented alias of ${requested} (${documented.source})` };
  return { identity: "mismatch", detail: `requested ${requested}, served ${served}` };
}
