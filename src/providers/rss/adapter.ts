/**
 * Generic feed reader: RSS 2.0, RSS 1.0 (RDF) and Atom, including podcast feeds. Read-only, no account.
 *
 * - RSS 2.0 (https://www.rssboard.org/rss-specification): <guid> identifies an item; <enclosure> has required url,
 *   length and type; <pubDate> is an RFC 822 date.
 * - Atom (RFC 4287, https://www.rfc-editor.org/rfc/rfc4287): an entry's <id> identifies it; a link with
 *   rel="enclosure" is a related resource such as an audio file.
 * - Podcasting 2.0 namespace (https://podcastindex.org/namespace/1.0): <podcast:transcript> inside an item, which may
 *   appear more than once, with required url and type and optional language and rel ("captions").
 *
 * Feeds are fetched with the public crawler (src/legiit/crawl.ts): public addresses only, robots.txt honoured,
 * redirects checked hop by hop, generic User-Agent. The cursor keeps, per feed, the fingerprints of the item ids
 * present in the feed at the last read (bounded by the feed's own length), so every item is reported once; items left
 * out by maxItems are reported by a later call. Freshness (pubDate) is judged by the caller, not here.
 */
import { createHash } from "node:crypto";
import type { FailureInfo } from "../../core/recovery";
import type { DiscoveryItem, ExecuteResult, OperationSpec, ProviderAdapter, ProviderContext, ReadResult, Restriction } from "../types";
import { Crawler, crawlerUserAgent, crawlFailure, LIMITS } from "../../legiit/crawl";
import { parseFeed, type FeedItem } from "../../legiit/feed";
import { parseHtml, plainText } from "../../legiit/html";
import { FingerprintSet, fingerprint } from "../../legiit/sitemap";

const READ_AT = "2026-12-19";
export const SOURCES = {
  rss: "https://www.rssboard.org/rss-specification",
  atom: "https://www.rfc-editor.org/rfc/rfc4287",
  podcastNamespace: "https://github.com/Podcastindex-org/podcast-namespace/blob/main/docs/1.0.md",
  podcastTranscript: "https://github.com/Podcastindex-org/podcast-namespace/blob/main/docs/tags/transcript.md",
  robots: "https://www.rfc-editor.org/rfc/rfc9309.html",
} as const;
const src = (url: string) => ({ url, readAt: READ_AT });

/**
 * Upper bound on one feed document. No feed standard sets a size; this is a safety bound (the same 50MB the sitemap
 * protocol allows for a crawl file), and a feed cut at it is reported in the cursor's issues.
 */
export const FEED_MAX_BYTES = LIMITS.sitemapBytes.value;

const R_FEED: Restriction = {
  summary: "Public feeds are published for automated readers. Read as a signed-out client with robots.txt honoured.",
  automated: "allowed_with_conditions",
  conditions: ["robots.txt honoured for the feed and every redirect hop (RFC 9309).", "Public addresses only; one request per feed per call.", "Generic crawler User-Agent, optionally with the operator's contact page URL."],
  sources: [src(SOURCES.rss), src(SOURCES.atom), src(SOURCES.robots)],
};

export const RSS_OPERATIONS: OperationSpec[] = [
  {
    id: "rss.feed.read", provider: "rss", channel: "podcasts", title: "Read RSS, Atom and podcast feeds", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "discovery",
    restriction: R_FEED,
    endpoint: { method: "GET", url: "{feed URL}", docs: SOURCES.rss },
  },
];

const toError = (f: FailureInfo): Error => Object.assign(new Error(`rss.feed.read failed: ${f.class}: ${f.message}`), { failure: f });
const abs = (u: string | null | undefined, baseUrl: string): string | null => {
  if (!u) return null;
  try {
    const x = new URL(u, baseUrl);
    return x.protocol === "http:" || x.protocol === "https:" ? x.toString() : null;
  } catch {
    return null;
  }
};
const excerpt = (html: string, n: number) => {
  const t = /[<&]/.test(html) ? plainText(parseHtml(html)) : html.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}\u2026` : t;
};

/** Transcript to hand on: a text or HTML transcript first, then any other (captions files last). */
function pickTranscript(ts: FeedItem["transcripts"]): string | null {
  const rank = (t: FeedItem["transcripts"][number]) => (t.rel === "captions" ? 2 : /text\/(plain|html)/i.test(t.type ?? "") ? 0 : 1);
  return [...ts].sort((a, b) => rank(a) - rank(b))[0]?.url ?? null;
}

interface FeedState {
  seen: string;
  newest: string | null;
  title: string | null;
  readAt: string;
  etag: string | null;
  lastModified: string | null;
}

async function readFeeds(ctx: ProviderContext, input: { cursor: Record<string, unknown>; params: Record<string, unknown> }): Promise<ReadResult<DiscoveryItem>> {
  const p = input.params;
  const urls = [...new Set([...(typeof p.url === "string" ? [p.url] : []), ...(Array.isArray(p.urls) ? p.urls.filter((x): x is string => typeof x === "string") : [])].map((u) => u.trim()).filter(Boolean))];
  if (!urls.length) throw toError({ class: "setup_required", message: "no feed URL configured (params.url or params.urls)" });
  let budget = typeof p.maxItems === "number" && p.maxItems >= 1 ? Math.floor(p.maxItems) : Number.POSITIVE_INFINITY;
  const crawler = new Crawler(ctx, { userAgent: crawlerUserAgent(p.contactUrl) });
  const prev = (input.cursor.feeds ?? {}) as Record<string, FeedState>;
  const next: Record<string, FeedState> = { ...prev };
  const observedAt = ctx.now().toISOString();
  const items: DiscoveryItem[] = [];
  const skipped: Array<{ url: string; reason: string }> = [];
  const errors: Array<{ url: string; failure: FailureInfo }> = [];
  const issues: Record<string, string[]> = {};
  let pending = 0;

  for (const feedUrl of urls) {
    const st = prev[feedUrl];
    const headers: Record<string, string> = {};
    if (st?.etag) headers["if-none-match"] = st.etag;
    if (st?.lastModified) headers["if-modified-since"] = st.lastModified;
    const r = await crawler.get(feedUrl, { maxBytes: FEED_MAX_BYTES, accept: "application/rss+xml,application/atom+xml,application/rdf+xml,application/xml;q=0.9,text/xml;q=0.9,*/*;q=0.5", headers });
    if (r.kind === "skipped") {
      skipped.push({ url: feedUrl, reason: r.reason });
      continue;
    }
    if (r.kind === "ok" && r.status === 304 && st) continue;
    if (r.kind !== "ok" || r.status < 200 || r.status >= 300) {
      errors.push({ url: feedUrl, failure: crawlFailure(ctx, r) });
      continue;
    }
    const feed = parseFeed(r.text);
    const fIssues = [...feed.issues];
    if (r.truncated) fIssues.push(`cut at ${FEED_MAX_BYTES} bytes; items after the cut are not seen`);
    if (feed.format === "unknown") {
      errors.push({ url: feedUrl, failure: { class: "content_defect", message: `not a feed: ${feed.issues.join("; ").slice(0, 200)}` } });
      continue;
    }
    if (fIssues.length) issues[feedUrl] = fIssues.slice(0, 10);
    const feedKey = createHash("sha256").update(feedUrl).digest("hex").slice(0, 8);
    const old = new FingerprintSet(st?.seen);
    const seen = new FingerprintSet();
    const ordered = [...feed.items].sort((a, b) => (b.published ?? "").localeCompare(a.published ?? ""));
    let newest = st?.newest ?? null;
    for (const it of ordered) {
      const fp = fingerprint(it.guid);
      if (old.has(fp)) {
        seen.add(fp);
        continue;
      }
      if (budget <= 0) {
        pending++;
        continue;
      }
      budget--;
      seen.add(fp);
      if (it.published && (!newest || it.published > newest)) newest = it.published;
      const enclosure = it.enclosure ? { url: abs(it.enclosure.url, r.finalUrl), type: it.enclosure.type, length: it.enclosure.length } : null;
      const transcripts = it.transcripts.map((t) => ({ ...t, url: abs(t.url, r.finalUrl) })).filter((t): t is typeof t & { url: string } => !!t.url);
      const description = excerpt(it.contentHtml ?? it.description, 2000);
      const link = abs(it.link, r.finalUrl);
      items.push({
        externalId: `${feedKey}:${it.guid}`,
        observedAt,
        url: link ?? enclosure?.url ?? feedUrl,
        text: description ? `${it.title}\n\n${description}` : it.title,
        kind: enclosure?.url ? "episode" : "post",
        author: it.author,
        meta: {
          feedUrl, feedTitle: feed.title, feedFormat: feed.format, guid: it.guid, link, published: it.published, publishedZoneStated: it.publishedZoneStated,
          enclosure: enclosure?.url ? enclosure : null, transcriptUrl: pickTranscript(transcripts), transcripts, categories: it.categories, description,
        },
      });
    }
    next[feedUrl] = { seen: seen.encode(), newest, title: feed.title, readAt: observedAt, etag: r.headers.get("etag"), lastModified: r.headers.get("last-modified") };
  }
  if (errors.length && errors.length + skipped.length === urls.length && !items.length) {
    const first = errors[0]!;
    throw toError({ ...first.failure, message: `${first.url}: ${first.failure.message}` });
  }
  return {
    items,
    cursor: { feeds: next, readAt: observedAt, pending, skipped, errors: errors.map((e) => ({ url: e.url, failure: `${e.failure.class}: ${e.failure.message}` })), issues },
    usage: { reads: crawler.requests },
  };
}

export const rssAdapter: ProviderAdapter = {
  id: "rss",
  hostKeys: [],
  operations: RSS_OPERATIONS,
  async execute(): Promise<ExecuteResult> {
    return { outcome: "failed", failure: { class: "hard_refusal", message: "the feed reader is read-only" } };
  },
  async reconcile() {
    return { state: "not_found", evidence: { reason: "the feed reader is read-only and creates nothing" } };
  },
  async read(ctx, input) {
    if (input.operation === "rss.feed.read") return readFeeds(ctx, input);
    throw toError({ class: "hard_refusal", message: `unknown operation ${input.operation}` });
  },
  async probe(ctx) {
    // No feed is configured on the adapter itself; the probe confirms that the crawler can run (no network call).
    void ctx;
    return { ok: true, detail: "feed reader needs no account; each source's feed URL is checked on its first read" };
  },
};
