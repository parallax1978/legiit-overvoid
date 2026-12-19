import { describe, expect, it } from "vitest";
import { audienceOverlap, WEB_PROSPECTS, YOUTUBE_OWN } from "./sources";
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
