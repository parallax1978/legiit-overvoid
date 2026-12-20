/**
 * Legiit's category directory, kept from its own sitemap (plan section 2: today's facts are seed hints, re-verified;
 * the directory stores source and date per fact).
 *
 * The categories and sub_categories sitemaps list every category page Legiit publishes. Each listed URL is recorded
 * as a verified fact `category:<slug>` or `category:<slug>/<sub>`, with the sitemap as its source and the time of
 * the reading. A category no longer listed in a complete reading of its sitemap stops being verified, so nothing
 * built from it (listening queries, AI-panel questions) outlives the page. The sitemaps carry no names, so a
 * category's name is the words of its URL slug; nothing else is assumed about it.
 */
import type pg from "pg";
import type { DiscoveryItem } from "../providers/types";

export interface CategoryRef {
  key: string;
  name: string;
  level: "category" | "subcategory";
  parent: string | null;
  path: string;
}

const LISTING = /^\/categories\/([a-z0-9]+(?:-[a-z0-9]+)*)(?:\/([a-z0-9]+(?:-[a-z0-9]+)*))?\/?$/i;

const words = (slug: string) => slug.toLowerCase().split("-").filter(Boolean).join(" ");

export function categoryFromUrl(url: string): CategoryRef | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const m = LISTING.exec(u.pathname);
  if (!m) return null;
  const cat = m[1]!.toLowerCase();
  const sub = m[2]?.toLowerCase() ?? null;
  return { key: `category:${sub ? `${cat}/${sub}` : cat}`, name: words(sub ?? cat), level: sub ? "subcategory" : "category", parent: sub ? words(cat) : null, path: u.pathname };
}

/**
 * Records the listing items a sitemap read returned (`kind: "listing"`, one per listed URL of a directory section).
 * Runs in the discovery job's own transaction, on everything the read returned this cycle.
 */
export async function applyCategoryListing(c: pg.PoolClient, reading: ReadonlyArray<DiscoveryItem>, now: Date): Promise<{ recorded: number; delisted: number }> {
  const listed = reading.filter((i) => i.kind === "listing");
  const bySitemap = new Map<string, { complete: boolean; keys: string[] }>();
  let recorded = 0;
  for (const it of listed) {
    const sitemap = String(it.meta?.sitemap ?? "");
    if (!sitemap.startsWith("https://")) continue;
    const group = bySitemap.get(sitemap) ?? { complete: true, keys: [] };
    group.complete &&= it.meta?.complete === true;
    bySitemap.set(sitemap, group);
    const cat = categoryFromUrl(it.url);
    if (!cat) continue;
    group.keys.push(cat.key);
    const r = await c.query(
      `insert into ov.facts (key, value, status, sources, verified_at, note) values ($1, $2, 'verified', $3, $4, $5)
       on conflict (key) do update set value = excluded.value, status = 'verified', sources = excluded.sources, verified_at = excluded.verified_at, note = excluded.note
       where ov.facts.status <> 'blocked'`,
      [cat.key, { name: cat.name, level: cat.level, parent: cat.parent, url: it.url }, JSON.stringify([{ url: sitemap, readAt: it.observedAt, value: it.url }]), now, `listed in ${sitemap}`],
    );
    recorded += r.rowCount ?? 0;
  }
  let delisted = 0;
  for (const [sitemap, g] of bySitemap) {
    if (!g.complete) continue; // a cut or partial reading proves nothing about what is missing from it
    const r = await c.query(
      `update ov.facts set status = 'unverified', note = $3 where key like 'category:%' and status = 'verified' and sources->0->>'url' = $1 and not (key = any($2::text[]))`,
      [sitemap, g.keys, `no longer listed in ${sitemap} at ${now.toISOString()}`],
    );
    delisted += r.rowCount ?? 0;
  }
  return { recorded, delisted };
}
