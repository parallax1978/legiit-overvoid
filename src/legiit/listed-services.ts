/**
 * The names of the individual services legiit.com lists, from its public services sitemap (D-067): what a buyer can
 * order there now, in the sellers' own words. The sitemap reader keeps them in its own state beside what it already
 * remembers of that file, so the list is as current as its last reading and needs no other request.
 *
 * Only the words of the service are kept, never whose it is: the list shows that Legiit has a service, and nothing
 * made from it names, links or promotes a seller.
 */
import { deflateRawSync, inflateRawSync } from "node:zlib";
import type pg from "pg";
import { namesExcludedBrand } from "../core/policy/exclusions";

/** The section of Legiit's sitemap index that lists services. */
export const SERVICES_SECTION = "services";

/** The words of a service from its URL (/<seller>/<service-name>[-<number>]); null for anything else. */
export function serviceName(url: string): string | null {
  let path: string[];
  try {
    path = new URL(url).pathname.split("/").filter(Boolean);
  } catch {
    return null;
  }
  if (path.length !== 2) return null;
  const name = path[1]!.toLowerCase().replace(/-\d{6,}$/, "").replace(/[^a-z0-9]+/g, " ").trim();
  return name || null;
}

export function encodeServices(urls: Iterable<string>): string {
  const names = new Set<string>();
  for (const u of urls) {
    const n = serviceName(u);
    if (n && !namesExcludedBrand(u)) names.add(n); // the excluded brand's listings are no evidence of anything here (OD-07)
  }
  return deflateRawSync([...names].sort().join("\n")).toString("base64");
}

export function decodeServices(encoded: string): string[] {
  return inflateRawSync(Buffer.from(encoded, "base64")).toString("utf8").split("\n").filter(Boolean);
}

/** The last list read in this process, by the time of its reading: it changes at most once per sitemap reading. */
let held: { readAt: string; names: string[] } | null = null;

/** The services listed at the sitemap's last complete reading; empty until there is one. */
export async function listedServices(c: pg.PoolClient): Promise<string[]> {
  const from = `ov.sources s cross join lateral jsonb_each(case when jsonb_typeof(s.cursor->'children') = 'object' then s.cursor->'children' else '{}'::jsonb end) x where s.kind = 'legiit.sitemap' and x.value ? 'services'`;
  const at = (await c.query(`select x.value->>'servicesAt' as at from ${from} order by 1 desc limit 1`)).rows[0]?.at as string | undefined;
  if (!at) return [];
  if (held?.readAt === at) return held.names;
  const row = (await c.query(`select x.value->>'services' as names from ${from} and x.value->>'servicesAt' = $1 limit 1`, [at])).rows[0];
  const names = decodeServices(String(row.names));
  held = { readAt: at, names };
  return names;
}
