/**
 * What services on Legiit start at, read from Legiit's own category pages each time a page is checked (D-123): the
 * true figures price pages and guides state. A figure is kept only for a page that shows enough priced services to
 * say something, with the day it was read, and is replaced at every reading.
 */
import type pg from "pg";

/** The service a category page sells, from its address, in words. */
function serviceSaid(url: string): string | null {
  const parts = new URL(url).pathname.split("/").filter(Boolean);
  if (parts[0] !== "categories" || parts.length < 2) return null;
  return parts.at(-1)!.replace(/-/g, " ").replace(/\b(?:seo|ppc|ai|gbp|ui|ux)\b/gi, (w) => w.toUpperCase());
}

/** Fewer priced services than this say nothing about a kind of work. */
const ENOUGH = 8;
const usd = (n: number) => `$${Number.isInteger(n) ? n.toLocaleString("en-US") : n.toFixed(2)}`;

export const priceKey = (url: string): string => `price:${new URL(url).pathname.replace("/categories/", "").replace(/\/$/, "")}`;

export function priceStatement(service: string, prices: readonly number[], at: Date): string | null {
  const list = prices.filter((n) => Number.isFinite(n) && n > 0).toSorted((a, b) => a - b);
  if (list.length < ENOUGH) return null;
  const half = list[Math.ceil(list.length / 2) - 1]!;
  const day = at.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  return `On ${day}, the first ${list.length} ${service} listings shown on Legiit started at ${usd(list[0]!)} to ${usd(list.at(-1)!)}, and half of them started at ${usd(half)} or less.`;
}

/** Keeps the page's prices as a verified fact with its source. A page that shows too few leaves the last reading. */
export async function savePrices(c: pg.PoolClient, url: string, prices: unknown, now: Date): Promise<boolean> {
  const service = serviceSaid(url);
  if (!service || !Array.isArray(prices)) return false;
  const statement = priceStatement(service, prices.map(Number), now);
  if (!statement) return false;
  await c.query(
    `insert into ov.facts (key, value, status, sources, verified_at) values ($1, $2, 'verified', $3, $4)
     on conflict (key) do update set value = excluded.value, status = 'verified', sources = excluded.sources, verified_at = excluded.verified_at`,
    [priceKey(url), { statement, source: url }, JSON.stringify([{ url, readAt: now.toISOString() }]), now],
  );
  return true;
}
