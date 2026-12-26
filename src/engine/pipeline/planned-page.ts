/**
 * Where a campaign's piece sends its reader (D-092).
 *
 * The planner is given the product's verified pages and says in its own words where buyers should land ("...into
 * visits to https://legiit.com/categories/seo"). Until 2026-12-26 that was read by nobody: every piece of a campaign
 * was given the product's own page, so a campaign about buying link placements sent its readers to the marketplace's
 * front page while its plan named the SEO category.
 */
const PAGE_IN_TEXT = /https?:\/\/[^\s<>"')\]]+/gi;
/** A page address as two spellings of it compare: without the full stop that ended its sentence or a closing slash. */
const pageKey = (u: string): string => u.replace(/[.,;:!?]+$/, "").replace(/\/+$/, "").toLowerCase();
function pagesIn(v: unknown, out: string[] = []): string[] {
  if (typeof v === "string") out.push(...(v.match(PAGE_IN_TEXT) ?? []));
  else if (Array.isArray(v)) for (const x of v) pagesIn(x, out);
  else if (v && typeof v === "object") for (const x of Object.values(v)) pagesIn(x, out);
  return out;
}

/**
 * The page a campaign's plan names for one of its pieces. The piece's own purpose and angle come first; where they
 * name no page, the one page the whole plan names. Only a page in `verified` (the directory's healthy buyer pages of
 * the product) counts, spelled as the directory spells it: an address the plan made up, or one that is not healthy
 * now, is never linked. Null when the plan names no such page, or names several and the piece none: the product's
 * own page is then used, as for any other piece.
 */
export function plannedPage(verified: readonly string[], proposal: unknown, assetKey: string | null): string | null {
  const spelled = new Map(verified.map((u) => [pageKey(u), u]));
  const known = (found: string[]) => [...new Set(found.map((u) => spelled.get(pageKey(u))).filter((u): u is string => !!u))];
  const assets = (proposal as { assets?: Array<{ key?: string; purpose?: string; angle?: string }> } | null)?.assets;
  const asset = Array.isArray(assets) ? assets.find((a) => a?.key === assetKey) : null;
  const own = known(pagesIn([asset?.purpose, asset?.angle]));
  if (own.length) return own[0]!;
  const all = known(pagesIn(proposal));
  return all.length === 1 ? all[0]! : null;
}
