import { describe, expect, it } from "vitest";
import { audienceOverlap, judgeCreator, LEGIIT_CATALOG, sellerLinkFor, WEB_PROSPECTS, YOUTUBE_CREATORS, YOUTUBE_OWN, youtubeQuery } from "./sources";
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
