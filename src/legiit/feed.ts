/**
 * Feed parsing for RSS 2.0 (https://www.rssboard.org/rss-specification), Atom (RFC 4287) and the Podcast Namespace
 * (`podcast:transcript`, https://github.com/Podcastindex-org/podcast-namespace/blob/main/docs/tags/transcript.md),
 * all read 2026-12-19. Tolerant of real-world defects, which are reported in `issues` rather than failing; Legiit's
 * own blog feed is one such case (see `parseFeed` notes).
 */
import { createHash } from "node:crypto";
import { child, childEls, childText, descendants, local, parseXml, prefix, textOf, type XmlElement } from "./xml";

export const PODCAST_NS = "https://podcastindex.org/namespace/1.0";
export const ATOM_NS = "http://www.w3.org/2005/Atom";

export interface FeedItem {
  guid: string;
  title: string;
  link: string | null;
  published: string | null; // ISO 8601
  publishedRaw: string | null;
  /** False when the feed gave a date without a time zone; it was then read as UTC. */
  publishedZoneStated: boolean | null;
  author: string | null;
  categories: string[];
  /** RSS description or Atom summary, as given (often HTML). */
  description: string;
  /** Full content where the feed carries it (content:encoded, Atom content). */
  contentHtml: string | null;
  enclosure: { url: string; type: string | null; length: number | null } | null;
  transcripts: Array<{ url: string; type: string | null; language: string | null; rel: string | null }>;
}

export interface ParsedFeed {
  format: "rss" | "atom" | "rdf" | "unknown";
  title: string | null;
  link: string | null;
  items: FeedItem[];
  issues: string[];
}

/** Parse an RFC 822 / RFC 3339 date. A date with no zone (e.g. "2022-01-13 17:45:39") is read as UTC and flagged. */
export function parseFeedDate(raw: string | null): { iso: string | null; zoneStated: boolean | null } {
  if (!raw) return { iso: null, zoneStated: null };
  const s = raw.trim();
  const noZone = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/.exec(s);
  if (noZone) {
    const t = Date.parse(`${noZone[1]}T${noZone[2]}Z`);
    return { iso: Number.isFinite(t) ? new Date(t).toISOString() : null, zoneStated: false };
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const t = Date.parse(`${s}T00:00:00Z`);
    return { iso: Number.isFinite(t) ? new Date(t).toISOString() : null, zoneStated: false };
  }
  const t = Date.parse(s);
  return { iso: Number.isFinite(t) ? new Date(t).toISOString() : null, zoneStated: Number.isFinite(t) ? true : null };
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

function namespacePrefixes(...els: Array<XmlElement | undefined>): Map<string, string> {
  const out = new Map<string, string>(); // namespace URI -> prefix
  for (const el of els) {
    if (!el) continue;
    for (const [k, v] of Object.entries(el.attrs)) if (k.startsWith("xmlns:")) out.set(v.trim().replace(/\/+$/, ""), k.slice(6).toLowerCase());
  }
  return out;
}

/**
 * Parse a feed document. Legiit's blog feed (https://legiit.com/blogs.xml, read 2026-12-19) is not standard RSS:
 * its root is <posts> wrapping <rss><channel>, each item's <category> holds nested <item><name> elements, and
 * <pubDate> is "YYYY-MM-DD HH:MM:SS" with no time zone. Items are therefore taken only as direct children of the
 * channel, categories from either form, and zone-less dates are read as UTC with `publishedZoneStated: false`.
 */
export function parseFeed(xml: string): ParsedFeed {
  const { root, errors } = parseXml(xml);
  const issues = errors.slice(0, 20).map((e) => `xml: ${e}`);
  if (!root) return { format: "unknown", title: null, link: null, items: [], issues: [...issues, "no root element"] };
  const rootName = local(root.name);
  if (rootName === "feed") return parseAtom(root, issues);
  const channel = rootName === "channel" ? root : descendants(root, "channel")[0];
  if (rootName !== "rss" && rootName !== "rdf") issues.push(`root element is <${root.name}>, not <rss>`);
  if (!channel) return { format: "unknown", title: null, link: null, items: [], issues: [...issues, "no <channel> element"] };
  const ns = namespacePrefixes(root, ...descendants(root, "rss"), channel);
  const podcastPrefix = ns.get(PODCAST_NS) ?? "podcast";
  let itemEls = childEls(channel, "item");
  if (!itemEls.length && rootName === "rdf") itemEls = childEls(root, "item");
  let zoneless = 0;
  let nestedCategoryItems = 0;
  const items: FeedItem[] = itemEls.map((it) => {
    const title = childText(it, "title") ?? "";
    const link = childText(it, "link") || null;
    const guidEl = child(it, "guid");
    const pubRaw = childText(it, "pubdate") ?? childText(it, "date");
    const d = parseFeedDate(pubRaw);
    if (d.zoneStated === false) zoneless++;
    const categories: string[] = [];
    for (const c of childEls(it, "category")) {
      const nested = childEls(c, "item");
      if (nested.length) {
        nestedCategoryItems++;
        for (const n of nested) {
          const name = childText(n, "name") ?? textOf(n).trim();
          if (name) categories.push(name);
        }
      } else {
        const t = textOf(c).trim();
        if (t) categories.push(t);
      }
    }
    const enc = child(it, "enclosure");
    const transcripts = childEls(it, "transcript")
      .filter((t) => (prefix(t.name) ?? "") === podcastPrefix)
      .map((t) => ({ url: t.attrs.url ?? "", type: t.attrs.type ?? null, language: t.attrs.language ?? null, rel: t.attrs.rel ?? null }))
      .filter((t) => !!t.url);
    const encoded = it.children.find((c): c is XmlElement => typeof c !== "string" && local(c.name) === "encoded" && prefix(c.name) === (ns.get("http://purl.org/rss/1.0/modules/content") ?? "content"));
    const guidText = guidEl ? textOf(guidEl).trim() : "";
    return {
      guid: guidText || link || `sha256:${sha(`${title}\n${pubRaw ?? ""}`).slice(0, 32)}`,
      title,
      link: link ?? (guidEl && guidEl.attrs.isPermaLink !== "false" && /^https?:\/\//.test(guidText) ? guidText : null),
      published: d.iso,
      publishedRaw: pubRaw,
      publishedZoneStated: d.zoneStated,
      author: childText(it, "author") ?? childText(it, "creator"),
      categories,
      description: childText(it, "description") ?? "",
      contentHtml: encoded ? textOf(encoded) : null,
      enclosure: enc?.attrs.url ? { url: enc.attrs.url, type: enc.attrs.type ?? null, length: Number.isFinite(Number(enc.attrs.length)) ? Number(enc.attrs.length) : null } : null,
      transcripts,
    };
  });
  if (zoneless) issues.push(`${zoneless} item date(s) without a time zone (not RFC 822); read as UTC`);
  const bareCreators = itemEls.filter((it) => it.children.some((x) => typeof x !== "string" && local(x.name) === "creator" && !prefix(x.name))).length;
  if (bareCreators) issues.push(`${bareCreators} <creator> element(s) without the Dublin Core namespace (dc:creator)`);
  if (nestedCategoryItems) issues.push(`${nestedCategoryItems} <category> element(s) contain nested <item> elements`);
  return { format: rootName === "rdf" ? "rdf" : "rss", title: childText(channel, "title"), link: childText(channel, "link"), items, issues };
}

function parseAtom(feed: XmlElement, issues: string[]): ParsedFeed {
  const ns = namespacePrefixes(feed);
  const podcastPrefix = ns.get(PODCAST_NS) ?? "podcast";
  const linkOf = (el: XmlElement, rel: string) => childEls(el, "link").find((l) => (l.attrs.rel ?? "alternate") === rel);
  const items: FeedItem[] = childEls(feed, "entry").map((e) => {
    const pubRaw = childText(e, "published") ?? childText(e, "updated");
    const d = parseFeedDate(pubRaw);
    const enc = linkOf(e, "enclosure");
    const content = child(e, "content");
    const author = child(e, "author");
    return {
      guid: childText(e, "id") || linkOf(e, "alternate")?.attrs.href || `sha256:${sha(`${childText(e, "title")}\n${pubRaw ?? ""}`).slice(0, 32)}`,
      title: childText(e, "title") ?? "",
      link: linkOf(e, "alternate")?.attrs.href ?? null,
      published: d.iso,
      publishedRaw: pubRaw,
      publishedZoneStated: d.zoneStated,
      author: author ? childText(author, "name") : null,
      categories: childEls(e, "category").map((c) => c.attrs.term ?? c.attrs.label ?? "").filter(Boolean),
      description: childText(e, "summary") ?? "",
      contentHtml: content ? textOf(content) : null,
      enclosure: enc?.attrs.href ? { url: enc.attrs.href, type: enc.attrs.type ?? null, length: Number.isFinite(Number(enc.attrs.length)) ? Number(enc.attrs.length) : null } : null,
      transcripts: childEls(e, "transcript")
        .filter((t) => (prefix(t.name) ?? "") === podcastPrefix)
        .map((t) => ({ url: t.attrs.url ?? "", type: t.attrs.type ?? null, language: t.attrs.language ?? null, rel: t.attrs.rel ?? null }))
        .filter((t) => !!t.url),
    };
  });
  return { format: "atom", title: childText(feed, "title"), link: linkOf(feed, "alternate")?.attrs.href ?? null, items, issues };
}
