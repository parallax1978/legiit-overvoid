/**
 * Feed host emulator for tests and simulation: serves RSS 2.0 (https://www.rssboard.org/rss-specification) and Atom
 * (RFC 4287) feeds, with the Podcasting 2.0 namespace (https://podcastindex.org/namespace/1.0) for
 * <podcast:transcript>, plus a robots.txt. Feeds are plain public files: there is no authentication, and nothing
 * here can be written to. Unknown paths answer 404.
 */
import type { EmulatedRequest, EmulatedResponse } from "./router";

export interface FeedEpisode {
  guid: string;
  title: string;
  link?: string | null;
  description?: string;
  /** RFC 822 date for RSS, RFC 3339 for Atom (written as given). */
  pubDate: string;
  author?: string | null;
  enclosure?: { url: string; type: string; length: number } | null;
  transcripts?: Array<{ url: string; type: string; language?: string; rel?: string }>;
  categories?: string[];
}
export interface EmulatedFeed {
  format: "rss" | "atom";
  title: string;
  link: string;
  items: FeedEpisode[];
  /** Raw document served instead of the generated one (malformed feeds, HTML pages). */
  raw?: string;
}

export interface RssEmulator {
  host: string;
  handle: (req: EmulatedRequest) => EmulatedResponse;
  feeds: Map<string, EmulatedFeed>;
  robotsTxt: string | null;
  addFeed(path: string, feed: EmulatedFeed): EmulatedFeed;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function rss(f: EmulatedFeed): string {
  const items = f.items
    .map(
      (i) => `    <item>
      <title>${esc(i.title)}</title>
      ${i.link ? `<link>${esc(i.link)}</link>` : ""}
      <guid isPermaLink="false">${esc(i.guid)}</guid>
      <pubDate>${esc(i.pubDate)}</pubDate>
      ${i.author ? `<author>${esc(i.author)}</author>` : ""}
      ${(i.categories ?? []).map((c) => `<category>${esc(c)}</category>`).join("")}
      <description><![CDATA[${i.description ?? ""}]]></description>
      ${i.enclosure ? `<enclosure url="${esc(i.enclosure.url)}" length="${i.enclosure.length}" type="${esc(i.enclosure.type)}"/>` : ""}
      ${(i.transcripts ?? []).map((t) => `<podcast:transcript url="${esc(t.url)}" type="${esc(t.type)}"${t.language ? ` language="${esc(t.language)}"` : ""}${t.rel ? ` rel="${esc(t.rel)}"` : ""}/>`).join("\n      ")}
    </item>`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:podcast="https://podcastindex.org/namespace/1.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>${esc(f.title)}</title>
    <link>${esc(f.link)}</link>
    <description>${esc(f.title)}</description>
${items}
  </channel>
</rss>`;
}

function atom(f: EmulatedFeed): string {
  const entries = f.items
    .map(
      (i) => `  <entry>
    <id>${esc(i.guid)}</id>
    <title>${esc(i.title)}</title>
    <updated>${esc(i.pubDate)}</updated>
    <published>${esc(i.pubDate)}</published>
    ${i.link ? `<link rel="alternate" href="${esc(i.link)}"/>` : ""}
    ${i.enclosure ? `<link rel="enclosure" href="${esc(i.enclosure.url)}" type="${esc(i.enclosure.type)}" length="${i.enclosure.length}"/>` : ""}
    ${i.author ? `<author><name>${esc(i.author)}</name></author>` : ""}
    <summary>${esc(i.description ?? "")}</summary>
  </entry>`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>${esc(f.title)}</title>
  <id>${esc(f.link)}</id>
  <updated>${esc(f.items[0]?.pubDate ?? "2026-01-01T00:00:00Z")}</updated>
  <link rel="alternate" href="${esc(f.link)}"/>
${entries}
</feed>`;
}

export function createRssEmulator(opts: { now: () => Date; host?: string }): RssEmulator {
  const host = opts.host ?? "rss.emulator.local";
  const feeds = new Map<string, EmulatedFeed>();
  const emu: RssEmulator = {
    host,
    feeds,
    robotsTxt: "User-agent: *\nDisallow: /private/\n",
    addFeed(path, feed) {
      feeds.set(path, feed);
      return feed;
    },
    handle(req): EmulatedResponse {
      if (req.method !== "GET" && req.method !== "HEAD") return { status: 405, body: "method not allowed", headers: { allow: "GET, HEAD", "content-type": "text/plain" } };
      const path = req.url.pathname;
      if (path === "/robots.txt") return emu.robotsTxt === null ? { status: 404, body: "not found", headers: { "content-type": "text/plain" } } : { status: 200, body: emu.robotsTxt, headers: { "content-type": "text/plain; charset=utf-8" } };
      const f = feeds.get(path);
      if (!f) return { status: 404, body: "not found", headers: { "content-type": "text/plain" } };
      if (f.raw !== undefined) return { status: 200, body: f.raw, headers: { "content-type": "text/html; charset=utf-8" } };
      return { status: 200, body: f.format === "rss" ? rss(f) : atom(f), headers: { "content-type": f.format === "rss" ? "application/rss+xml; charset=utf-8" : "application/atom+xml; charset=utf-8" } };
    },
  };
  return emu;
}
