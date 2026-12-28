import { describe, expect, it } from "vitest";
import { searchGaps, AI_PANEL, audienceOverlap, EVENT_SPEAKING, foundPageRelevance, judgeCreator, LEGIIT_CATALOG, PODCAST_SHOWS, sellerLinkFor, WEB_PROSPECTS, YOUTUBE_CREATORS, YOUTUBE_OWN, xQuery, youtubeQuery } from "./sources";
import { buyerAsks } from "./search-plan";
import { retentionNoise, retentionPeaks } from "@/providers/youtube/adapter";
import type { DiscoveryItem } from "@/providers/types";

const src = { id: "src-yt", kind: "youtube.own", family: "10-video-podcasts", account_id: "acc-yt", config: {}, cursor: {} } as any;

/** A falling retention curve with small alternating wobble, and optionally one real re-watch rise. */
function curve(withRise: boolean) {
  return Array.from({ length: 100 }, (_, k) => {
    const ratio = (k + 1) / 100;
    let watch = 0.9 - 0.004 * k + (k % 2 ? 0.006 : 0);
    if (withRise && k >= 40 && k <= 44) watch += 0.03 * (k - 39);
    return { ratio, watch, relative: 0.5 };
  });
}

function item(pts: ReturnType<typeof curve>, extra: Record<string, unknown> = {}): DiscoveryItem {
  return {
    externalId: "vid1",
    observedAt: "2027-01-01T00:00:00Z",
    url: "https://www.youtube.com/watch?v=vid1",
    text: "A video",
    kind: "video",
    author: null,
    metrics: { views: 10 },
    meta: { retentionPeaks: retentionPeaks(pts, 200), retentionNoise: retentionNoise(pts), sameAgeViews: [], ...extra },
  };
}

describe("YouTube own-channel findings", () => {
  it("ignores the curve's ordinary wobble and keeps a real re-watch rise", () => {
    const flat = curve(false);
    expect(retentionPeaks(flat, 200).length).toBeGreaterThan(10); // every wobble is a rise in the raw list
    expect(YOUTUBE_OWN.toFindings!([item(flat)], src, new Date("2027-01-10T00:00:00Z")).filter((f) => f.kind === "retention_peak")).toHaveLength(0);
    const peaks = YOUTUBE_OWN.toFindings!([item(curve(true))], src, new Date("2027-01-10T00:00:00Z")).filter((f) => f.kind === "retention_peak");
    expect(peaks).toHaveLength(1);
    expect(peaks[0]!.meta).toMatchObject({ videoId: "vid1", start: 78, end: 90 });
  });

  it("a video below its same-age baseline carries the live state hash and tags its metadata change needs", () => {
    const fs = YOUTUBE_OWN.toFindings!(
      [item(curve(false), { sameAgeViews: [500, 520, 480, 510, 495], title: "Old title", description: "d", tags: ["seo"], thumbnail: "https://i.ytimg.com/x.jpg", stateHash: "abc123" })],
      src,
      new Date("2027-01-10T00:00:00Z"),
    );
    const below = fs.find((f) => f.kind === "video_below_baseline");
    expect(below?.meta).toMatchObject({ stateHash: "abc123", tags: ["seo"], title: "Old title" });
  });
});

describe("partner candidates from public pages (family 17)", () => {
  const page = (text: string, extra: Record<string, unknown> = {}): DiscoveryItem => ({
    externalId: "p1", observedAt: "2027-01-04T12:00:00Z", url: "https://tool.example/partners", text, kind: "page", author: null,
    meta: { title: "Partner with Toolco", finalUrl: "https://tool.example/partners", links: [], acceptsPartners: true, partnerExcerpt: "Join our partner program.", contact: "partners@tool.example", contactType: "email", ...extra },
  });
  const findings = (pg: DiscoveryItem) => WEB_PROSPECTS.toFindings!([pg], { id: "web.prospects", config: {} }, new Date("2027-01-04T12:00:00Z"));
  it("is a candidate only where the page shows its audience overlaps Legiit's buyers, quoted", () => {
    const [f] = findings(page("Join our partner program. Toolco helps marketing agencies and small businesses report on SEO. 1200 Main Street, Austin, TX 78701"));
    expect(f).toMatchObject({ kind: "partner_candidate", meta: { overlapTerms: ["agencies", "small businesses", "SEO"], contact: "partners@tool.example" } });
    expect(f!.quote).toContain("Toolco helps marketing agencies and small businesses report on SEO.");
    expect((f!.meta as any).eligibility.status).toBe("eligible");
  });
  it("is not a candidate on the programme alone", () => {
    expect(findings(page("Join our partner program. We make garden furniture."))).toEqual([]);
  });
  it("names each audience term at most once and quotes the first sentence that shows one", () => {
    expect(audienceOverlap("We build tools. Built for agencies. Agencies and founders love it.")).toEqual({ terms: ["agencies", "startups"], quote: "Built for agencies." });
  });
});

describe("pages discovery finds without a staff list", () => {
  const at = "2027-01-04T12:00:00Z";
  const found = { via: "ai_panel_cited", from: "05-ai-search:ai.panel:ai-openai", signal: null, context: "Where can I hire someone for seo?", foundAt: at };
  const page = (text: string, meta: Record<string, unknown> = {}): DiscoveryItem => ({
    externalId: `https://guide.example/list#${text.length}`, observedAt: at, url: "https://guide.example/list", text, kind: "page", author: null,
    meta: { title: "A list", finalUrl: "https://guide.example/list", links: [], isResourceList: true, listExcerpt: "Five vendors", contact: "editor@guide.example", contactType: "email", ...meta },
  });
  const read = (pg: DiscoveryItem) => WEB_PROSPECTS.toFindings!([pg], { id: "web.prospects", config: {} }, new Date(at));

  it("takes the pages an answer engine cited, then those it consulted, for the prospect readers, under the panel question", () => {
    const answer: DiscoveryItem = { externalId: "a1", observedAt: at, url: "https://guide.example/list", text: "Answer.", kind: "answer", meta: { question: "Where can I hire someone for seo?", citedUrls: ["https://guide.example/list"], consultedUrls: ["https://show.example/", 42] } };
    expect(AI_PANEL.pages!(answer)).toEqual([
      { url: "https://guide.example/list", for: "web.prospects", via: "ai_panel_cited", context: "Where can I hire someone for seo?" },
      { url: "https://show.example/", for: "web.prospects", via: "ai_panel_consulted", context: "Where can I hire someone for seo?" },
    ]);
  });

  it("sends a prospect page that invites guests or speakers in its own words on to the show and event readers", () => {
    expect(WEB_PROSPECTS.pages!(page("A podcast.", { acceptsGuests: true, guestInvitationExcerpt: "We are now booking guests." }))).toEqual([{ url: "https://guide.example/list", for: "podcast.shows", via: "page_invites_guests", context: "We are now booking guests." }]);
    expect(WEB_PROSPECTS.pages!(page("A summit.", { acceptsSpeakers: true, speakerInvitationExcerpt: "Our call for speakers is open." }))).toEqual([{ url: "https://guide.example/list", for: "events.speaking", via: "page_invites_speakers", context: "Our call for speakers is open." }]);
    expect(WEB_PROSPECTS.pages!(page("A list of vendors."))).toEqual([]);
  });

  it("finds relevance only in the page's own words: Legiit, a verified category, or a buyer audience, each once", () => {
    expect(foundPageRelevance("Where agencies hire SEO help. Legiit is one option.", ["SEO", "Writing & Translation"])).toEqual({ terms: ["Legiit", "SEO", "agencies"], quote: "Legiit is one option." });
    expect(foundPageRelevance("Our writing & translation partners.", ["Writing & Translation"]).terms).toEqual(["Writing & Translation"]);
    expect(foundPageRelevance("The best hiking trails near Boise.", ["SEO"])).toEqual({ terms: [], quote: "" });
  });

  it("takes up a found page only where its own words make it relevant, and records where it was found", () => {
    const relevant = foundPageRelevance("Vendors for SEO agencies.", ["SEO"]);
    expect(read(page("The best hiking trails.", { found, relevance: { terms: [], quote: "" } }))).toEqual([]);
    const [f] = read(page("Vendors for SEO agencies.", { found, relevance: relevant }));
    expect(f).toMatchObject({ kind: "resource_page_omits_legiit", meta: { found, relevance: relevant } });
    // A page linking to an old Legiit address is about Legiit whatever else it says.
    expect(read(page("The best hiking trails.", { found, relevance: { terms: [], quote: "" }, links: ["https://blog.legiit.net/post"] })).map((x) => x.kind)).toEqual(["dead_link_old_host"]);
    // A staff-listed page is read as listed: no relevance is asked of it, and nothing is added to its finding.
    const [listed] = read(page("The best hiking trails."));
    expect(listed!.kind).toBe("resource_page_omits_legiit");
    expect(listed!.meta).not.toHaveProperty("found");
  });

  it("holds found show and event pages to the same test", () => {
    const show = (meta: Record<string, unknown>) => page("A weekly podcast. We are now booking guests.", { acceptsGuests: true, guestInvitationExcerpt: "We are now booking guests.", ...meta });
    const event = (meta: Record<string, unknown>) => page("A conference. Our call for speakers is open.", { acceptsSpeakers: true, speakerInvitationExcerpt: "Our call for speakers is open.", ...meta });
    const none = { found, relevance: { terms: [], quote: "" } };
    const some = { found, relevance: { terms: ["agencies"], quote: "For agencies." } };
    expect(PODCAST_SHOWS.toFindings!([show(none)], { id: "podcast.shows", config: {} }, new Date(at))).toEqual([]);
    expect(PODCAST_SHOWS.toFindings!([show(some)], { id: "podcast.shows", config: {} }, new Date(at))[0]).toMatchObject({ kind: "podcast_guest_invitation", meta: some });
    expect(EVENT_SPEAKING.toFindings!([event(none)], { id: "events.speaking", config: {} }, new Date(at))).toEqual([]);
    expect(EVENT_SPEAKING.toFindings!([event(some)], { id: "events.speaking", config: {} }, new Date(at))[0]).toMatchObject({ kind: "speaking_invitation", meta: some });
  });
});

describe("Legiit catalog feed (family 18)", () => {
  const at = "2027-01-04T12:00:00Z";
  const svc = (meta: Record<string, unknown>): DiscoveryItem => ({
    externalId: `service:${String(meta.serviceId ?? "x")}@1`, observedAt: at, url: "https://legiit.com/alice/seo-audit", text: "SEO audit by alice", kind: "service", author: "alice",
    meta: { serviceId: "alice-seo-audit", title: "SEO audit by alice", active: true, sellerId: "s-alice", sellerUsername: "alice", verifiedSeller: true, refCode: "alice7", contact: "Alice@Sellers.example ", consent: true, audiences: [{ url: "https://www.youtube.com/@alice", platform: "youtube", followers: 12400 }], linkParam: "ref", ...meta },
  });
  const read = (items: DiscoveryItem[]) => LEGIIT_CATALOG.toFindings!(items, { id: "catalog-src", config: {} }, new Date(at));
  it("opens a pack for a verified, consenting seller who lists an audience, linking their own service with their parameter", () => {
    const [f] = read([svc({})]);
    expect(f).toMatchObject({ kind: "verified_seller_audience", url: "https://legiit.com/alice/seo-audit", products: ["marketplace"], meta: { sellerLink: "https://legiit.com/alice/seo-audit?ref=alice7", contact: "alice@sellers.example", record: "catalog:catalog-src:s-alice" } });
    expect(f!.quote).toContain("youtube https://www.youtube.com/@alice (12,400 followers as Legiit records it)");
  });
  it("opens nothing for a seller the record does not show as verified, without consent, without an audience, or for an inactive service", () => {
    expect(read([svc({ verifiedSeller: false }), svc({ consent: false }), svc({ contact: null }), svc({ audiences: [] }), svc({ active: false })])).toEqual([]);
  });
  it("links the plain service page when the programme defines no parameter, and a new link is a new pack", () => {
    const [plain] = read([svc({ linkParam: null })]);
    expect(plain!.meta!.sellerLink).toBe("https://legiit.com/alice/seo-audit");
    const [ref] = read([svc({})]);
    expect(plain!.dedupeKey).not.toBe(ref!.dedupeKey);
    expect(sellerLinkFor("https://legiit.com/a/b?x=1", "ref", "c9")).toBe("https://legiit.com/a/b?x=1&ref=c9");
  });
  it("records a programme version once", () => {
    const p: DiscoveryItem = { externalId: "programme:3", observedAt: at, url: "https://legiit.com/affiliates", text: "Terms", kind: "programme", author: null, meta: { version: "3", linkParam: "ref" } };
    expect(read([p])).toMatchObject([{ kind: "programme_terms", meta: { version: "3", linkParam: "ref" }, dedupeKey: "catalog-src:programme:3" }]);
  });
});

describe("YouTube creators (family 19)", () => {
  const at = "2027-01-04T12:00:00Z";
  const video = (o: { title: string; desc?: string; views?: number; own?: number[]; subs?: number; country?: string | null; sponsored?: boolean }): DiscoveryItem => ({
    externalId: `v-${o.title.length}`, observedAt: at, url: `https://www.youtube.com/watch?v=v${o.title.length}`, text: o.title, kind: "video", author: "Creator",
    metrics: { views: o.views ?? 900 },
    meta: { channelId: "UC1", channelTitle: "Creator", subscribers: o.subs ?? 1800, channelRecentViews: o.own ?? [400, 500, 600, 700], channelDescription: o.desc ?? "", channelCountry: o.country === undefined ? "US" : o.country, channelUrl: "https://www.youtube.com/@creator", ...(o.sponsored ? { sponsored: true } : {}) },
  });
  const read = (items: DiscoveryItem[]) => YOUTUBE_CREATORS.toFindings!(items, { id: "yt-creators", config: {} }, new Date(at));

  it("judges a small channel on its quoted buyer audience, its fit and its own baseline, never its size", () => {
    const j = judgeCreator(video({ title: "How to hire an SEO freelancer without getting burned", desc: "I help small business owners and agencies buy marketing that works. Business: hello@smallbiz.example" }));
    expect(j.overlap.terms).toEqual(["agencies", "small businesses", "SEO"]);
    expect(j.fit).toBe("buyer_problem");
    expect(j.audienceRelevance).toBeCloseTo(0.9);
    expect(j.quality.ratio).toBeCloseTo(900 / 600); // median as the shared helper computes it
    expect(j.quality.evidenceStrength).toBeGreaterThan(0.6);
    const big = judgeCreator(video({ title: "Best gaming mouse 2027", desc: "Tech reviews and gaming setups. Business: biz@gamer.example", views: 2_000_000, own: [900_000, 1_100_000, 1_000_000], subs: 4_200_000 }));
    expect(big.overlap.terms).toEqual([]);
    expect(big.audienceRelevance).toBe(0.2);
  });
  it("reads quality against the creator's own uploads, and too few uploads as a limited trial", () => {
    expect(judgeCreator(video({ title: "x", views: 100, own: [400, 500, 600] })).quality.evidenceStrength).toBe(0.35);
    expect(judgeCreator(video({ title: "x", own: [400] })).quality).toMatchObject({ evidenceStrength: 0.45, n: 1 });
  });
  it("reads cost from what the creator says about paid work", () => {
    const paid = judgeCreator(video({ title: "x", desc: "Sponsorships from $1,500 per video. Paid partnerships only." }));
    expect(paid.cost).toMatchObject({ paidOnly: true, publishedRate: { amountMinor: 150000, currency: "USD" } });
    expect(paid.risk).toBeGreaterThan(0.6);
    expect(judgeCreator(video({ title: "x", desc: "Dedicated integration: $800." })).cost).toMatchObject({ paidOnly: false, publishedRate: { amountMinor: 80000 } });
  });
  it("takes the address the creator published for business and the channel's declared country", () => {
    const [f] = read([video({ title: "How to hire an SEO freelancer", desc: "For agencies. Business inquiries: Collabs@Creator.example" })]);
    expect(f).toMatchObject({ kind: "creator_candidate", meta: { contact: "collabs@creator.example", country: "US", overlapTerms: ["agencies", "SEO"] }, dedupeKey: "yt-creators:creator:UC1" });
    expect((f!.meta as any).eligibility.countryBasis).toMatch(/declared country/);
    // No declared country and nothing on the page: eligibility unknown, so the family never uses the address.
    const [g] = read([video({ title: "How to hire an SEO freelancer", desc: "For agencies. collabs@creator.example", country: null })]);
    expect((g!.meta as any).eligibility.status).toBe("unknown");
    expect(read([video({ title: "x", sponsored: true })])).toEqual([]);
  });
  it("writes listening queries in YouTube's own OR syntax", () => {
    expect(youtubeQuery('"hire seo" OR "need seo" OR "seo recommendations"')).toBe('"hire seo"|"need seo"|"seo recommendations"');
  });
});

describe("articles from the searches Legiit does not win (D-109)", () => {
  const page = (name: string, path: string) => ({ name, url: `https://legiit.com/categories/${path}`, level: "subcategory" });
  const services = [page("guest posts", "seo/guest-posts"), page("logo design", "graphics-design/logo-design"), page("backlinks", "seo/backlinks"), page("make money online", "freelancing/make-money-online")];
  const seen = (query: string, impressions: number, at = "https://legiit.com/") => ({ query, impressions, position: 24, page: at, observedAt: "2026-12-27T00:00:00Z" });
  const gaps = (list: ReturnType<typeof seen>[], posts: Array<{ title: string; url: string }> = []) => searchGaps(list, services, posts).map((g) => [g.service.name, g.searches.map((s) => s.query)]);

  it("makes one per service, most searched first", () => {
    expect(gaps([seen("logo design services", 50), seen("buy guest posts", 100), seen("guest post service", 300)])).toEqual([["guest posts", ["guest post service", "buy guest posts"]], ["logo design", ["logo design services"]]]);
  });

  it("leaves out people who are not buying, Legiit's own name and services it does not have", () => {
    for (const q of ["logo design jobs", "free logo design services", "how to sell guest posts", "logo design course price", "best logo design software", "legiit guest post service", "legit guest post service", "best make money online", "guest posts", "hire a plumber"]) expect(gaps([seen(q, 100)]), q).toEqual([]);
  });

  it("writes nothing where a post already answers the search, and a post that only shares the word is no answer", () => {
    expect(gaps([seen("buy backlinks", 100)], [{ title: "How to Buy Backlinks Without Getting Burned", url: "https://legiit.com/blog/x" }])).toEqual([]);
    expect(gaps([seen("buy backlinks", 100, "https://legiit.com/blog/x")])).toEqual([]);
    expect(gaps([seen("buy backlinks", 100)], [{ title: "What Backlinks Are", url: "https://legiit.com/blog/x" }])).toEqual([["backlinks", ["buy backlinks"]]]);
  });
});

describe("what is searched on X (D-110)", () => {
  it("asks for the person who does the work, in words people write, and only posts a person started", () => {
    expect(buyerAsks("video")).toContain(`"need a video editor"`);
    expect(buyerAsks("SEO")).toContain(`"know a good SEO`);
    expect(buyerAsks("translation")).toBe(`"need help with translation" OR "someone for translation" OR "hire someone for translation"`);
    for (const none of ["other", "by us for us"]) expect(buyerAsks(none)).toBeNull();
    // X takes 512 characters, and a cut query would end inside a phrase.
    for (const c of ["seo", "graphics design", "internet marketing", "video", "audio services", "programming technology", "virtual assistant", "writing", "ecommerce", "ai marketplace", "tiktok marketing", "linkedin marketing", "consulting"]) {
      const q = xQuery(buyerAsks(c));
      expect(q.length, c).toBeLessThanOrEqual(512);
      expect(q).toMatch(/^\(".*"\) -is:retweet -is:reply -from:cmwalker -from:legiitcom$/);
    }
    expect(xQuery("")).toBe("");
  });
});
