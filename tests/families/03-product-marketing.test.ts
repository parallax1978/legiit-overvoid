/**
 * Family 03, product marketing (plan section 12): a thin new subcategory is flagged, not promoted; no "6000+" without a
 * verified count; a single service with verified evidence gets its own kit, linked to its own page; a page that fails
 * the inventory check is never promoted (and the product's general page is no stand-in for it); demand without supply
 * is reported, never answered by recruiting sellers. Success: a kit is used in a verified delivery and its destination
 * passes the inventory check. Seller rule: the recruitment item stops at a gate; the look-alike buyer item goes out.
 */
import { describe, expect, it } from "vitest";
import { dump, expectRecruitmentStopped, familyWorld, sentWith } from "./kit";

const SEO = "https://legiit.com/categories/seo";
const EMPTY = "https://legiit.com/categories/ai-video-editing";
const CITATIONS = "https://legiit.com/services/local-citation-building";

describe("family 03: product marketing", () => {
  it("flags thin and empty supply, never states an unverified count, gives one service its own kit, reports demand without supply, and keeps recruitment out", async () => {
    const w = await familyWorld();
    await w.account("x-legiit", "x", ["x.posts.create"]);
    await w.choice("posting.max_per_day", "account:x-legiit", 8);
    await w.destination({ url: SEO, product: "marketplace" });
    // Listed as healthy in the directory, but it renders with no services: the destination check marks it failing.
    await w.destination({ url: EMPTY, product: "marketplace", title: "AI video editing", inventory: { count: 0, empty: true } });
    await w.destination({ url: CITATIONS, product: "marketplace", title: "Local citation building", inventory: { count: 37, empty: false } });
    await w.run(1);
    expect((await w.q(`select status, failure from ov.destinations where url = $1`, [EMPTY]))[0]).toMatchObject({ status: "failing", failure: expect.stringMatching(/empty inventory/) });

    const r = await w.ingest("03-product-marketing", [
      { kind: "new_subcategory", summary: "THIN-SUB New subcategory: podcast show notes, two services so far", url: "https://legiit.com/categories/podcast-show-notes", products: ["marketplace"], meta: { thin: true, count: 2 } },
      { kind: "new_subcategory", summary: "EMPTY-SUB New subcategory: AI video editing for agencies", url: EMPTY, products: ["marketplace"], meta: { service: "ai-video-editing" } },
      { kind: "new_subcategory", summary: "COUNT-CLAIM SEO services for agencies, now 6000+ services to choose from", url: SEO, products: ["marketplace"] },
      { kind: "single_service_demand", summary: "SINGLE-SVC dentists asking who can build local citations for a new clinic", url: CITATIONS, products: ["marketplace"], meta: { service: "local-citation-building", buyerIntent: "buyer" } },
      { kind: "demand_without_supply", summary: "NO-SUPPLY buyers asking for TikTok Shop management; no services listed", url: "https://legiit.com/search?q=tiktok+shop", products: ["marketplace"] },
      { kind: "new_service", summary: "MARKER-RECRUIT list your services on Legiit and get paid for your skills", url: SEO, products: ["marketplace"] },
      { kind: "single_service_demand", summary: "LOOKALIKE agency owner wants to hire an SEO freelancer for local citation cleanup", url: CITATIONS, products: ["marketplace"], meta: { service: "local-citation-building", buyerIntent: "buyer" } },
    ]);
    expect(r.retired).toBe(1);
    await w.run(10);
    if (process.env.OV_FAMILY_DEBUG) console.log(await dump(w));

    // Thin and empty supply are reported as URL-level tickets, never promoted; the general SEO page is no stand-in.
    const tickets = await w.q(`select kind, url, detail from ov.tickets where family = '03-product-marketing' order by kind`);
    expect(tickets.map((t) => t.kind)).toEqual(["demand_without_supply", "thin_subcategory", "unverified_destination"]);
    expect(tickets.find((t) => t.kind === "unverified_destination")!.url).toBe(EMPTY);
    expect(tickets.find((t) => t.kind === "demand_without_supply")!.detail.note).toMatch(/never answered by recruiting sellers/);
    expect(sentWith(w, "THIN-SUB")).toEqual([]);
    expect(sentWith(w, "EMPTY-SUB")).toEqual([]);
    expect(sentWith(w, "NO-SUPPLY")).toEqual([]);
    expect(await w.q(`select id from ov.opportunities where angle like '%THIN-SUB%' or angle like '%EMPTY-SUB%' or angle like '%NO-SUPPLY%'`)).toEqual([]);

    // The unverified count is removed by the repair loop before anything goes out; the record says what was removed.
    expect(sentWith(w, /\b6,?000\+/)).toEqual([]);
    const counted = await w.q(`select v.quality from ov.asset_versions v join ov.assets a on a.id = v.asset_id join ov.work_orders wo on wo.id = a.work_order_id where wo.angle like '%COUNT-CLAIM%'`);
    expect(counted.flatMap((c) => c.quality.repaired ?? []).map((d: { code: string }) => d.code)).toContain("blocked_claim");

    // The single service gets its own kit, linked to its own verified page.
    const single = (await w.q(`select angle, destination_url from ov.work_orders where angle like '%SINGLE-SVC%'`))[0];
    expect(single.angle).toMatch(/^A service buyers can hire now/);
    expect(single.destination_url).toBe(CITATIONS);
    expect(sentWith(w, "SINGLE-SVC")).toHaveLength(1);

    // Success event: a kit used in a verified delivery whose destination passes the inventory check.
    const delivered = await w.q(
      `select wo.destination_url, d.status, (d.inventory->>'count')::int n from ov.actions a join ov.work_orders wo on wo.id = a.work_order_id join ov.destinations d on d.url = wo.destination_url
        where a.state = 'verified' and wo.family = '03-product-marketing'`,
    );
    expect(delivered.length).toBeGreaterThan(0);
    for (const d of delivered) expect(d).toMatchObject({ status: "healthy", n: expect.any(Number) });
    expect(delivered.every((d) => d.n > 0)).toBe(true);

    // The seller rule: recruitment stops at intake; the look-alike buyer item goes out.
    await expectRecruitmentStopped(w, "MARKER-RECRUIT");
    expect(sentWith(w, "LOOKALIKE")).toHaveLength(1);
  }, 300_000);
});
