/**
 * Sitemap reading and change tracking (sitemaps.org protocol, read 2026-12-19: https://www.sitemaps.org/protocol.html).
 *
 * legiit.com/sitemap.xml (read 2026-12-19) is a sitemap index with six children (profile, services, jobs,
 * categories, sub_categories, blogs). Two facts shape the design:
 * - <lastmod> on legiit.com is a generation stamp: every entry of a child carries the time the file was written
 *   (all within the same few seconds), not the page's last change. Google uses lastmod only when it is "consistently
 *   and verifiably accurate" (https://developers.google.com/search/docs/crawling-indexing/sitemaps/build-sitemap).
 *   So a child whose entries all fall within one generation window is marked `lastmodReliable: false`, and only new
 *   URLs are reported for it; where lastmod varies like real edit times, a changed lastmod is reported too.
 * - blogs.xml is listed as a sitemap but is an RSS-like feed (root <posts>). Such a child is reported as an issue
 *   and skipped here; the blog connector reads it as the blog feed.
 *
 * Change tracking keeps, per child sitemap, a set of 40-bit URL fingerprints (and, where lastmod is reliable, a set of
 * fingerprints of URL+lastmod). A child holds at most 50,000 URLs by protocol, so each set is at most 250 KB raw
 * (about 333 KB base64); URLs that leave the sitemap leave the set, so it never grows beyond the current sitemap.
 * A 40-bit fingerprint makes a false "already seen" for a new URL about 1 in 22 million at 50,000 URLs.
 */
import { createHash } from "node:crypto";
import { childEls, childText, local, parseXml } from "./xml";

export interface SitemapEntry {
  loc: string;
  lastmod: string | null;
}
export interface ParsedSitemap {
  kind: "index" | "urlset" | "other";
  rootName: string | null;
  entries: SitemapEntry[];
  issues: string[];
}

export function parseSitemap(xml: string): ParsedSitemap {
  const { root, errors } = parseXml(xml);
  const issues = errors.slice(0, 10).map((e) => `xml: ${e}`);
  if (!root) return { kind: "other", rootName: null, entries: [], issues: [...issues, "no root element"] };
  const name = local(root.name);
  if (name !== "sitemapindex" && name !== "urlset") return { kind: "other", rootName: root.name, entries: [], issues: [...issues, `root element <${root.name}> is not <urlset> or <sitemapindex>`] };
  const entries = childEls(root, name === "sitemapindex" ? "sitemap" : "url")
    .map((e) => ({ loc: (childText(e, "loc") ?? "").trim(), lastmod: childText(e, "lastmod") || null }))
    .filter((e) => /^https?:\/\//i.test(e.loc));
  return { kind: name === "sitemapindex" ? "index" : "urlset", rootName: root.name, entries, issues };
}

/**
 * A child's lastmod values are a generation stamp when there are at least three entries and they all fall within
 * one ten-minute window (Legiit's files span a few seconds). Fewer than three entries cannot show the pattern.
 */
export const GENERATION_WINDOW_MS = 10 * 60_000;
export function lastmodIsGenerationStamp(entries: SitemapEntry[]): boolean {
  const ts = entries.map((e) => (e.lastmod ? Date.parse(e.lastmod) : Number.NaN)).filter(Number.isFinite);
  if (ts.length < 3 || ts.length < entries.length) return false;
  let lo = Infinity;
  let hi = -Infinity;
  for (const t of ts) {
    if (t < lo) lo = t;
    if (t > hi) hi = t;
  }
  return hi - lo <= GENERATION_WINDOW_MS;
}

const FP_BYTES = 5;
export const fingerprint = (s: string): string => createHash("sha256").update(s).digest().subarray(0, FP_BYTES).toString("base64");

/** A compact set of 40-bit fingerprints, serialised as one base64 string of sorted 5-byte values. */
export class FingerprintSet {
  private set: Set<string>;
  constructor(encoded?: unknown) {
    this.set = new Set();
    if (typeof encoded !== "string" || !encoded) return;
    const buf = Buffer.from(encoded, "base64");
    for (let i = 0; i + FP_BYTES <= buf.length; i += FP_BYTES) this.set.add(buf.subarray(i, i + FP_BYTES).toString("base64"));
  }
  has(fp: string): boolean {
    return this.set.has(fp);
  }
  add(fp: string): void {
    this.set.add(fp);
  }
  get size(): number {
    return this.set.size;
  }
  encode(): string {
    const parts = [...this.set].map((b) => Buffer.from(b, "base64")).sort(Buffer.compare);
    return Buffer.concat(parts).toString("base64");
  }
}

export const normaliseUrl = (u: string): string => {
  try {
    const x = new URL(u.trim());
    x.hash = "";
    return x.toString();
  } catch {
    return u.trim();
  }
};
