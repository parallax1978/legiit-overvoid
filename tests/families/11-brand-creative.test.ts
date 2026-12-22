/**
 * Family 11, brand and creative (plan section 12): overflow is fixed; "100K+ businesses" is replaced by a verified
 * claim, in the copy and on the image; the platform-required dimensions and contrast pass; and the asset is used in
 * a verified send. Family 11 runs inside the production of every family's work: here an organic-social derivative
 * (family 09) needs an Instagram feed image, and a Facebook Page photo because that Page's own results favour
 * posts with an image (the image experiment). The designer's first attempt crowds the image and repeats the blocked
 * claim on it; the repair loop fixes both before anything is stored or sent. A recorded brand
 * kit is used for the renders; a later kit change with unreadable text colours produces no image at all. Seller
 * rule: the recruitment item stops at the intake gate; the look-alike buyer item goes out.
 */
import { describe, expect, it } from "vitest";
import { RESPONDERS } from "../../packages/emulators/src/model-double";
import { MEDIA_SPECS } from "../../src/media/specs";
import { imageInfo } from "../../src/media/validate";
import { MIN_CONTRAST } from "../../src/media/color";
import { dump, expectRecruitmentStopped, familyWorld, sentWith } from "./kit";

const SEO = "https://legiit.com/categories/seo";
const VIDEO = "https://www.youtube.com/watch?v=trusted-seo-freelancer";
const ORDERS = "Over one million orders on Legiit since 2018.";
const KIT = {
  id: "legiit-kit-1", label: "Legiit brand kit (recorded by staff)",
  colors: { background: "#FFFFFF", surface: "#EEF6F3", text: "#0B2A22", mutedText: "#25463D", accent: "#0B6E4F", onAccent: "#FFFFFF" },
  logo: null, wordmark: "Legiit",
};
// A later kit whose body text is light grey on white (about 2.8:1): below the WCAG minimum.
const LOW_CONTRAST_KIT = { ...KIT, id: "legiit-kit-2", label: "Legiit brand kit (light text)", colors: { ...KIT.colors, text: "#9A9A9A", mutedText: "#A5A5A5" } };

// The designer's first attempt for each image: the blocked claim in the headline, and more text than the card holds.
const CROWDED = {
  layout: "list",
  headline: "Trusted by 100K+ businesses: comprehensive implementation documentation for agencies",
  sub: "Characteristically comprehensive implementation documentation, internationalisation considerations, accessibility responsibilities",
  bullets: Array.from({ length: 6 }, () => "Internationalisation considerations, accessibility documentation duties"),
  factIds: [],
};

describe("family 11: brand and creative", () => {
  it("fixes overflow, replaces a blocked claim with a verified one, renders at the required size and contrast, and sends", async () => {
    const w = await familyWorld({
      media: true,
      model: { overrides: { designer: (i: any) => (i.repair ? RESPONDERS.designer!(i) : CROWDED) } },
    });
    await w.account("instagram-legiit", "instagram", ["instagram.media.publish"]);
    await w.account("facebook-legiit", "facebook", ["facebook.page.posts.create"]);
    for (const id of ["instagram-legiit", "facebook-legiit"]) await w.choice("posting.max_per_day", `account:${id}`, 8);
    await w.lesson("account:facebook-legiit", "image", true, "On this Page, posts with an image drew more qualified visits than text-only posts.");
    // Template fatigue on Instagram: the account's checklist cards fell behind its list cards, so new work uses list.
    await w.lesson("account:instagram-legiit", "layout", "list", "On this account, list cards drew more qualified engagement than checklist cards, which had declined.");
    await w.destination({ url: SEO, product: "marketplace" });
    await w.fact("orders.total", ORDERS);
    await w.h.su(`insert into ov.settings (key, value) values ('brand.kit', $1) on conflict (key) do update set value = excluded.value`, [KIT]);

    const r = await w.ingest("09-organic-social", [
      { kind: "new_long_form", summary: "Trusted by 100K+ businesses: LOOKALIKE-ELEVEN hire an SEO freelancer your clients will trust", products: ["marketplace"], url: VIDEO, meta: { longFormUrl: VIDEO, destinationUrl: SEO, buyerIntent: "buyer" } },
      { kind: "new_long_form", summary: "RECRUIT-ELEVEN Start selling your design services on Legiit and earn from your skills", products: ["marketplace"], url: `${VIDEO}-2`, meta: { longFormUrl: `${VIDEO}-2`, destinationUrl: SEO, buyerIntent: "unknown" } },
    ]);
    expect(r.retired).toBe(1);
    await expectRecruitmentStopped(w, "RECRUIT-ELEVEN");

    const verified = async () => w.q(`select a.id, a.state, wo.channel, wo.id as wo_id, wo.variant from ov.actions a join ov.work_orders wo on wo.id = a.work_order_id where wo.angle like '%LOOKALIKE-ELEVEN%' and a.state = 'verified' order by wo.channel`);
    for (let i = 0; i < 24 && (await verified()).length < 2; i++) await w.run(1);

    if (process.env.OV_FAMILY_DEBUG) console.log(await dump(w), JSON.stringify(await w.q(`select kind, detail from ov.defects`)).slice(0, 3000));
    // Used in a verified send on each network: the Facebook Page photo and the Instagram feed image.
    const sends = await verified();
    expect(sends.map((s) => s.channel)).toEqual(["facebook", "instagram"]);
    expect(sends.find((s) => s.channel === "facebook")!.variant.image).toBe(true);
    const posts = sentWith(w, "LOOKALIKE-ELEVEN");
    expect(posts.map((p) => p.op).sort()).toEqual(["facebook.page.posts.create", "instagram.media.publish"]);

    // The blocked claim reached nothing: not the copy, the title, the image or its alt text.
    expect(sentWith(w, /100K\+?\s*businesses/i)).toEqual([]);
    for (const p of posts) {
      const pl = p.payload as { text: string; imageText: string[]; media: Array<{ url: string; imageText: string[] }> };
      // Replaced by the verified claim, in the copy and on the image.
      expect(pl.text).toContain(ORDERS);
      expect(pl.media).toHaveLength(1);
      expect(pl.media[0]!.imageText.join(" ")).toContain(ORDERS.replace(/\.$/, ""));
    }

    // The copy's repair record says what was removed, and why.
    const versions = await w.q(`select wo.channel, v.quality from ov.asset_versions v join ov.assets a on a.id = v.asset_id join ov.work_orders wo on wo.id = a.work_order_id where wo.angle like '%LOOKALIKE-ELEVEN%' and v.quality_passed order by wo.channel`);
    expect(versions).toHaveLength(2);
    for (const v of versions) {
      expect(v.quality.repaired).toEqual(expect.arrayContaining([expect.objectContaining({ code: "blocked_claim", detail: expect.stringMatching(/^text: "100K\+ businesses" conflicts across sources/) })]));
      expect(v.quality.defects).toEqual([]);
    }

    // Each image: the overflow and the claim on the image were repaired; the file has the platform's exact size; every
    // text block's contrast, measured from the pixels, meets the WCAG minimum; it was drawn with the recorded kit, in
    // the layout the item tests.
    const images = await w.q(`select wo.channel, wo.variant, m.form, m.url, m.storage_key, m.width, m.height, m.content_type, m.validation, m.rights from ov.media_assets m join ov.work_orders wo on wo.id = m.work_order_id where wo.angle like '%LOOKALIKE-ELEVEN%' order by wo.channel`);
    expect(images.map((m) => m.form)).toEqual(["facebook.photo", "instagram.feed_image"]);
    for (const m of images) {
      const spec = MEDIA_SPECS[m.form as keyof typeof MEDIA_SPECS] as { width: number; height: number; contentTypes: string[] };
      const codes = (m.validation.repaired as Array<{ code: string; detail: string }>).map((d) => `${d.code} ${d.detail.split(":")[0]}`);
      expect(codes).toEqual(expect.arrayContaining(["text_overflow sub", "blocked_claim headline"]));
      expect(m.validation.design.headline).toBe(ORDERS);
      expect([m.width, m.height]).toEqual([spec.width, spec.height]);
      const bytes = await w.media.get(m.storage_key);
      expect(bytes).not.toBeNull();
      expect(imageInfo(bytes!)).toEqual({ contentType: m.content_type, width: spec.width, height: spec.height });
      expect(spec.contentTypes).toContain(m.content_type);
      expect(m.validation.contrast.length).toBeGreaterThan(0);
      for (const c of m.validation.contrast as Array<{ field: string; ratio: number }>) expect(c.ratio, c.field).toBeGreaterThanOrEqual(MIN_CONTRAST);
      expect(m.rights).toEqual(expect.arrayContaining([expect.objectContaining({ id: `kit:${KIT.id}`, kind: "brand_kit", basis: "recorded brand kit" })]));
      // A creative experiment: on Instagram the layout drawn is the arm the account's lesson chose.
      if (m.channel === "instagram") {
        expect(m.variant.layout).toBe("list");
        expect(m.validation.design.layout).toBe("list");
      }
    }
    // What was sent is the stored, validated image.
    for (const p of posts) {
      const url = (p.payload as { media: Array<{ url: string }> }).media[0]!.url;
      expect(images.map((m) => m.url)).toContain(url);
    }

    // A brand-kit change: future work is drawn with the new kit. This one's text colours fail the contrast minimum,
    // so no image is produced, the item is blocked with the measured reason, and nothing is sent.
    await w.h.su(`update ov.settings set value = $1 where key = 'brand.kit'`, [LOW_CONTRAST_KIT]);
    await w.ingest("09-organic-social", [
      { kind: "new_long_form", summary: "PALE-ELEVEN How to brief a freelance copywriter for a product launch", products: ["marketplace"], url: `${VIDEO}-3`, meta: { longFormUrl: `${VIDEO}-3`, destinationUrl: SEO, buyerIntent: "buyer" } },
    ]);
    const blocked = async () => w.q(`select wo.channel, wo.state from ov.work_orders wo where wo.angle like '%PALE-ELEVEN%' and wo.state = 'blocked' order by wo.channel`);
    for (let i = 0; i < 24 && (await blocked()).length < 2; i++) await w.run(1);
    expect((await blocked()).map((b) => b.channel)).toEqual(["facebook", "instagram"]);
    const pale = await w.q(`select d.detail from ov.defects d join ov.work_orders wo on wo.id::text = d.subject::text where wo.angle like '%PALE-ELEVEN%'`);
    expect(pale.length).toBe(2);
    for (const d of pale) expect(JSON.stringify(d.detail.defects)).toMatch(/contrast_low/);
    expect(sentWith(w, "PALE-ELEVEN")).toEqual([]);
    expect(await w.q(`select m.id from ov.media_assets m join ov.work_orders wo on wo.id = m.work_order_id where wo.angle like '%PALE-ELEVEN%'`)).toEqual([]);
  });

  it("sends the image back to the designer when the final review faults the words drawn on it, after the copy passed its own review (D-048)", async () => {
    // The designer's first image asks readers to order while the brief's call to action is to browse; only a design
    // asked for again from the review's finding drops it. The copy itself never carries the marker.
    const reviews: Array<{ marked: boolean; pass: boolean }> = [];
    const w = await familyWorld({
      media: true,
      model: {
        overrides: {
          designer: (i: any) => ((i.repair ?? []).some((d: any) => d.code === "cta_mismatch" && String(d.detail).startsWith("review: ")) ? RESPONDERS.designer!(i) : { ...(RESPONDERS.designer!(i) as any), sub: "IMAGE-CTA-ELEVEN Order one today" }),
          reviewer: (i: any) => {
            const r = RESPONDERS.reviewer!(i) as any;
            const marked = JSON.stringify(i.asset).includes("IMAGE-CTA-ELEVEN");
            const out: any = marked ? { pass: false, score: 0.4, defects: [...r.defects, { code: "cta_mismatch", detail: "the image asks readers to order; the brief asks them to browse" }] } : r;
            reviews.push({ marked, pass: out.pass });
            return out;
          },
        },
      },
    });
    await w.account("facebook-legiit", "facebook", ["facebook.page.posts.create"]);
    await w.choice("posting.max_per_day", "account:facebook-legiit", 8);
    await w.lesson("account:facebook-legiit", "image", true, "On this Page, posts with an image drew more qualified visits than text-only posts.");
    await w.destination({ url: SEO, product: "marketplace" });
    await w.fact("orders.total", ORDERS);
    await w.h.su(`insert into ov.settings (key, value) values ('brand.kit', $1) on conflict (key) do update set value = excluded.value`, [KIT]);
    await w.ingest("09-organic-social", [
      { kind: "new_long_form", summary: "REDESIGN-ELEVEN hire an SEO freelancer for a one-off technical audit", products: ["marketplace"], url: `${VIDEO}-4`, meta: { longFormUrl: `${VIDEO}-4`, destinationUrl: SEO, buyerIntent: "buyer" } },
    ]);
    const verified = async () => w.q(`select a.id, a.payload from ov.actions a join ov.work_orders wo on wo.id = a.work_order_id where wo.angle like '%REDESIGN-ELEVEN%' and a.state = 'verified'`);
    for (let i = 0; i < 24 && (await verified()).length < 1; i++) await w.run(1);
    if (process.env.OV_FAMILY_DEBUG) console.log(await dump(w), JSON.stringify(await w.q(`select kind, detail from ov.defects`)).slice(0, 3000));

    const [sent] = await verified();
    expect(sent).toBeDefined();
    const pl = sent!.payload as { media: Array<{ imageText: string[] }>; altText?: string | null };
    expect(JSON.stringify(pl)).not.toContain("IMAGE-CTA-ELEVEN");
    expect(sentWith(w, "IMAGE-CTA-ELEVEN")).toEqual([]);
    // The copy passed its own review unmarked; the first review of the image faulted it; the redesign passed.
    expect(reviews[0]).toEqual({ marked: false, pass: true });
    expect(reviews.some((r) => r.marked && !r.pass)).toBe(true);
    expect(reviews[reviews.length - 1]).toEqual({ marked: false, pass: true });
    const [v] = await w.q(`select v.quality, v.quality_passed from ov.asset_versions v join ov.assets a on a.id = v.asset_id join ov.work_orders wo on wo.id = a.work_order_id where wo.angle like '%REDESIGN-ELEVEN%'`);
    expect(v.quality_passed).toBe(true);
    expect(v.quality.repaired).toEqual(expect.arrayContaining([{ code: "cta_mismatch", detail: "review: the image asks readers to order; the brief asks them to browse" }]));
    expect(v.quality.repairs).toBeGreaterThanOrEqual(1);
    // Both designs were stored; the one sent is the redesign.
    const images = await w.q(`select m.url, m.image_text from ov.media_assets m join ov.work_orders wo on wo.id = m.work_order_id where wo.angle like '%REDESIGN-ELEVEN%'`);
    expect(images.length).toBeGreaterThanOrEqual(2);
    expect(images.some((m) => JSON.stringify(m.image_text).includes("IMAGE-CTA-ELEVEN"))).toBe(true);
    const sentImage = images.find((m) => m.url === (pl.media[0] as any).url);
    expect(JSON.stringify(sentImage?.image_text)).not.toContain("IMAGE-CTA-ELEVEN");
  });
});
