/**
 * Contract tests: the feed reader against the feed emulator through the fetch router (RSS 2.0 with the podcast
 * namespace, Atom, robots.txt, failures).
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../../packages/emulators/src/router";
import { createRssEmulator, type RssEmulator } from "../../../packages/emulators/src/rss";
import { rssAdapter, RSS_OPERATIONS } from "@/providers/rss";
import type { DiscoveryItem, ProviderContext, ReadResult } from "@/providers/types";

const HOST = "feeds.example.org";
const FEED = `https://${HOST}/show.xml`;
const ATOM = `https://${HOST}/blog.atom`;

let router: Router;
let feeds: RssEmulator;
let ctx: ProviderContext;

beforeEach(() => {
  const now = new Date("2026-12-19T12:00:00Z");
  router = createRouter();
  feeds = createRssEmulator({ now: () => now, host: HOST });
  router.register(HOST, feeds.handle);
  feeds.addFeed("/show.xml", {
    format: "rss", title: "Agency Growth Show", link: `https://${HOST}/show`,
    items: [
      { guid: "ep-41", title: "Pricing retainers", link: `https://${HOST}/show/41`, pubDate: "Mon, 14 Dec 2026 08:00:00 GMT", description: "<p>How agencies <b>price</b> retainers.</p>", enclosure: { url: "/audio/41.mp3", type: "audio/mpeg", length: 31_000_000 }, transcripts: [{ url: `https://${HOST}/t/41.vtt`, type: "text/vtt", rel: "captions" }, { url: `https://${HOST}/t/41.txt`, type: "text/plain", language: "en" }], categories: ["Business"] },
      { guid: "ep-42", title: "Hiring freelancers for SEO", link: `https://${HOST}/show/42`, pubDate: "Thu, 17 Dec 2026 08:00:00 GMT", description: "Guest talks audits.", enclosure: { url: `https://${HOST}/audio/42.mp3`, type: "audio/mpeg", length: 28_000_000 } },
      { guid: "ep-40", title: "Show notes only", link: `https://${HOST}/show/40`, pubDate: "Mon, 07 Dec 2026 08:00:00 GMT", description: "No audio this week." },
    ],
  });
  feeds.addFeed("/blog.atom", { format: "atom", title: "Studio blog", link: `https://${HOST}/blog`, items: [{ guid: "urn:uuid:1", title: "Case study", link: `https://${HOST}/blog/case`, pubDate: "2026-12-18T10:00:00Z", description: "A short summary.", author: "Studio" }] });
  ctx = { fetch: router.fetch, baseUrl: (k) => `https://${k}.emulator.local`, credential: async () => null, now: () => now };
});

const read = (params: Record<string, unknown>, cursor: Record<string, unknown> = {}) => rssAdapter.read!(ctx, { operation: "rss.feed.read", accountId: null, externalAccountId: null, cursor, params }) as Promise<ReadResult<DiscoveryItem>>;

describe("rss.feed.read", () => {
  it("is fully tagged", () => {
    expect(RSS_OPERATIONS).toHaveLength(1);
    expect(RSS_OPERATIONS[0]).toMatchObject({ id: "rss.feed.read", provider: "rss", channel: "podcasts", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "discovery" });
    expect(RSS_OPERATIONS[0]!.restriction.automated).toBe("allowed_with_conditions");
    for (const s of RSS_OPERATIONS[0]!.restriction.sources) expect(s.readAt).toBe("2026-12-19");
  });

  it("maps RSS items newest first, with enclosure, transcript and a per-feed cursor", async () => {
    const r = await read({ url: FEED });
    expect(r.items.map((i) => i.meta?.guid)).toEqual(["ep-42", "ep-41", "ep-40"]);
    const ep41 = r.items[1]!;
    expect(ep41).toMatchObject({ kind: "episode", url: `https://${HOST}/show/41`, text: "Pricing retainers\n\nHow agencies price retainers." });
    expect(ep41.externalId).toMatch(/^[0-9a-f]{8}:ep-41$/);
    expect(ep41.meta).toMatchObject({ enclosure: { url: `https://${HOST}/audio/41.mp3`, type: "audio/mpeg", length: 31_000_000 }, transcriptUrl: `https://${HOST}/t/41.txt`, published: "2026-12-14T08:00:00.000Z", publishedZoneStated: true, categories: ["Business"], feedTitle: "Agency Growth Show" });
    expect((ep41.meta!.transcripts as unknown[]).length).toBe(2);
    expect(r.items[2]!.kind).toBe("post");
    expect(r.items[2]!.meta!.enclosure).toBeNull();
    expect(router.ledger.map((e) => e.path)).toEqual(["/robots.txt", "/show.xml"]);
    expect(r.usage.reads).toBe(2);

    expect((await read({ url: FEED }, r.cursor)).items).toEqual([]);
    feeds.feeds.get("/show.xml")!.items.push({ guid: "ep-43", title: "New episode", pubDate: "Fri, 18 Dec 2026 08:00:00 GMT", enclosure: { url: `https://${HOST}/audio/43.mp3`, type: "audio/mpeg", length: 1 } });
    const next = await read({ url: FEED }, r.cursor);
    expect(next.items.map((i) => i.meta?.guid)).toEqual(["ep-43"]);
  });

  it("reads Atom feeds and several feeds in one call, within maxItems; the rest come later", async () => {
    const a = await read({ urls: [FEED, ATOM], maxItems: 2 });
    expect(a.items.map((i) => i.meta?.guid)).toEqual(["ep-42", "ep-41"]);
    expect(a.cursor.pending).toBe(2);
    const b = await read({ urls: [FEED, ATOM], maxItems: 5 }, a.cursor);
    expect(b.items.map((i) => i.meta?.guid)).toEqual(["ep-40", "urn:uuid:1"]);
    expect(b.items[1]).toMatchObject({ kind: "post", author: "Studio", url: `https://${HOST}/blog/case` });
  });

  it("honours robots.txt and refuses non-public addresses, without fetching", async () => {
    feeds.addFeed("/private/feed.xml", { format: "rss", title: "x", link: "x", items: [] });
    const r = await read({ urls: [`https://${HOST}/private/feed.xml`, "http://10.0.0.5/feed.xml", "file:///etc/passwd", FEED] });
    expect((r.cursor.skipped as Array<{ url: string }>).map((s) => s.url)).toEqual([`https://${HOST}/private/feed.xml`, "http://10.0.0.5/feed.xml", "file:///etc/passwd"]);
    expect(router.ledger.map((e) => e.path)).toEqual(["/robots.txt", "/show.xml"]);
    expect(r.items).toHaveLength(3);
  });

  it("read failures carry the failure class (429 with reset, not a feed)", async () => {
    router.inject({ host: HOST, path: "/show.xml", kind: "status", status: 429, headers: { "retry-after": "90" } });
    const err = await read({ url: FEED }).catch((e) => e);
    expect(err.failure).toMatchObject({ class: "rate_limited", retryAfterSeconds: 90 });
    feeds.addFeed("/page.html", { format: "rss", title: "", link: "", items: [], raw: "<!doctype html><html><body>hello</body></html>" });
    const bad = await read({ url: `https://${HOST}/page.html` }).catch((e) => e);
    expect(bad.failure.class).toBe("content_defect");
  });

  it("with no feed configured, the read fails as setup_required with no call", async () => {
    const err = await read({ maxItems: 5 }).catch((e) => e);
    expect(err.failure.class).toBe("setup_required");
    expect(router.ledger).toHaveLength(0);
  });

  it("is read-only and the probe makes no write", async () => {
    expect((await rssAdapter.execute(ctx, { operation: "rss.feed.read", accountId: "", externalAccountId: "", actionKey: "k", payload: {} })).outcome).toBe("failed");
    expect((await rssAdapter.probe!(ctx, { operation: "rss.feed.read", accountId: "", externalAccountId: "" })).ok).toBe(true);
    expect(router.ledger.every((e) => e.method === "GET")).toBe(true);
  });
});
