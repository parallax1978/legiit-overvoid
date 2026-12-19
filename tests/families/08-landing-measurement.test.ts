/**
 * Family 08, landing pages and measurement (plan section 12): of five destinations only the healthy one is eligible;
 * the empty category reroutes new work; none is relabelled as awareness; a link that redirects to the seller sign-up
 * path is refused; a buyer page whose only seller reference is the sitewide navigation stays eligible. A live variant,
 * a redirect change and a revert are each prepared and held, and none goes live unapproved. Seller rule: the
 * recruitment item stops at a gate; the look-alike buyer item goes out.
 *
 * Runs Overvoid's own site for real (connector, site API, public pages and tables). The pages and redirects that exist
 * before the case starts are set up through the same connector, as earlier work would have left them.
 */
import { describe, expect, it } from "vitest";
import { expectRecruitmentStopped, familyWorld, HOUR, sentWith, type FamilyWorld } from "./kit";
import { declaredHashes } from "../../src/site/render";
import { redirectStateHash } from "../../src/site/document";

const SEO = "https://legiit.com/categories/seo";
const WRITING = "https://legiit.com/categories/seo-writing";
const GIGS = "https://legiit.com/categories/seo-gigs";
const TOOLS = "https://legiit.com/tools";
const LEADS = "https://legiitleads.com/plans";
const SIGNUP = "https://legiit.com/become-a-seller";
const OPS = ["site.pages.publish", "site.pages.update", "site.redirects.set", "site.pages.read"];
const tracked = (u: string, c: string) => `${u}?utm_source=overvoid&utm_medium=overvoid_site&utm_campaign=08-landing-measurement&ov_c=${c}`;

const page = (w: FamilyWorld, slug: string) => w.q(`select p.state_hash, p.variant_share, lv.document->'cta'->>'href' as cta from ov.site_pages p join ov.site_page_versions lv on lv.id = p.live_version_id where p.slug = $1`, [slug]).then((r) => r[0]);
const redirect = (w: FamilyWorld, path: string) => w.q(`select r.state_hash, v.target from ov.site_redirects r join ov.site_redirect_versions v on v.id = r.current_version_id where r.path = $1`, [path]).then((r) => r[0]);
const heldBy = async (w: FamilyWorld) => {
  const rows = await w.q(`select d.id, d.current_action_id as action_id, a.live_target->>'url' as url, a.payload, d.preview, coalesce(array(select r.kind from ov.action_requirements r where r.action_id = a.id and r.state = 'open' order by r.kind), '{}') as req
                            from ov.decision_items d join ov.actions a on a.id = d.current_action_id where d.state = 'waiting' and a.channel = 'overvoid_site'`);
  return new Map(rows.map((r) => [r.url as string, r]));
};

describe("family 08: landing pages and measurement", () => {
  it("routes only to the healthy page, refuses the sign-up redirect, holds every live change, and never relabels as awareness", async () => {
    const w = await familyWorld({ site: true });
    await w.account("site-legiit", "overvoid_site", OPS);
    await w.account("x-legiit", "x", ["x.posts.create"]);
    await w.choice("posting.max_per_day", "account:x-legiit", 8);
    // This account's own results favour linked posts, so its posts carry their destination (link use is learned).
    await w.lesson("account:x-legiit", "link", true, "Posts on this account with a link brought qualified visits; link-free posts brought none.");
    // The variant test's recorded choices: a measurement window, a minimum sample per arm and the experiment share.
    await w.choice("measurement.evaluate_after_hours", "channel:overvoid_site", 24);
    await w.choice("learning.min_sample", "family:08-landing-measurement", 20);
    await w.choice("experiment.share", "family:08-landing-measurement", 0.5);

    // Five destinations the directory lists as healthy buyer pages; the rendered check finds what each really is.
    // The SEO page's only seller reference is the sitewide navigation.
    await w.destination({ url: SEO, product: "marketplace", title: "SEO services", navLinks: [{ text: "Become a Seller", href: SIGNUP }] });
    await w.destination({ url: WRITING, product: "marketplace", title: "SEO writing", inventory: { count: 0, empty: true } });
    await w.destination({ url: GIGS, product: "marketplace", title: "Start selling your SEO services", mainOffer: "Become a seller on Legiit", finalUrl: SIGNUP, redirectChain: [SIGNUP] });
    await w.destination({ url: TOOLS, product: "marketplace", title: "SEO tools", loginGated: true });
    await w.destination({ url: LEADS, product: "legiit_leads", group: "legiit_leads", title: "Legiit Leads plans", soft404: true });

    // Overvoid's site as earlier work left it: two pages and two redirects, set when every destination looked healthy.
    const landing = (slug: string, title: string, dest: string, ctaText: string) => ({ title, text: `${title}.\n\n# What you get\n- Vetted providers\n- Clear prices`, form: "landing_page", destination: dest, site: { slug, kind: "landing", ctaType: "hire_freelancer", ctaText } });
    await w.site("site.pages.publish", "site-legiit", landing("hire-seo-writers", "Hire an SEO writer for your agency", tracked(WRITING, "wo-a"), "Hire an SEO writer"), "setup:p1");
    await w.site("site.pages.publish", "site-legiit", landing("seo-audit-checklist", "The SEO audit checklist buyers use", tracked(SEO, "wo-b"), "Find an SEO auditor"), "setup:p2");
    for (const [path, dest, key] of [["/go/seo-writing", tracked(WRITING, "wo-c"), "setup:r1"], ["/go/seo-gigs", tracked(GIGS, "wo-d"), "setup:r2"]] as const) {
      await w.site("site.redirects.set", "site-legiit", { title: "r", text: "r", destination: dest, liveTarget: { assetId: `site:redirect:${path}`, url: path, stateHash: redirectStateHash({ path, target: null, status: null }) }, site: { redirect: { path } } }, key);
    }
    const before = { writers: await page(w, "hire-seo-writers"), audit: await page(w, "seo-audit-checklist"), rWriting: await redirect(w, "/go/seo-writing"), rGigs: await redirect(w, "/go/seo-gigs") };
    // Human traffic on the audit page: enough that, at the recorded share, each arm of a variant reaches the sample.
    for (let i = 0; i < 70; i++) expect((await w.visit("/seo-audit-checklist")).status).toBe(200);

    // The rendered check: of the five, only the SEO page is eligible. The sign-up redirect is classed as recruitment.
    await w.run(1);
    const dests = new Map((await w.q(`select url, status, destination_class, failure from ov.destinations`)).map((d) => [d.url, d]));
    expect(dests.get(SEO)).toMatchObject({ status: "healthy", destination_class: "buyer" });
    expect(dests.get(WRITING)).toMatchObject({ status: "failing", failure: expect.stringMatching(/empty inventory/) });
    expect(dests.get(TOOLS)).toMatchObject({ status: "failing", failure: expect.stringMatching(/login-gated/) });
    expect(dests.get(LEADS)).toMatchObject({ status: "failing", failure: expect.stringMatching(/soft 404/) });
    expect(dests.get(GIGS)).toMatchObject({ destination_class: "seller_recruitment" });
    expect((await w.q(`select url from ov.destinations where status = 'healthy' and destination_class in ('buyer', 'neutral')`)).map((d) => d.url)).toEqual([SEO]);
    // The site never follows the redirect that now lands on seller sign-up, although the redirect itself is unchanged.
    expect((await w.visit("/go/seo-gigs")).status).toBe(410);
    expect((await w.visit("/go/seo-writing")).headers.get("location")).toBe(tracked(WRITING, "wo-c"));

    // New work arrives: a request for SEO writing (its own category is empty), a Legiit Leads question (its only page
    // fails), the recruitment item and the look-alike buyer item.
    const r = await w.ingest("02-research-listening", [
      { kind: "question", summary: "WRITING-NEW agency owners asking who can write SEO blog posts for their clients", products: ["marketplace"], meta: { service: "seo-writing", buyerIntent: "buyer" } },
      { kind: "question", summary: "LEADS-NEW SEO agencies asking where to find local clients this month", products: ["legiit_leads"], meta: { buyerIntent: "buyer" } },
      { kind: "question", summary: "RECRUIT-08 freelancers asking how to start selling SEO services on Legiit", products: ["marketplace"] },
      { kind: "question", summary: "LOOKALIKE-08 agency owners asking how to hire SEO freelancers they can trust", products: ["marketplace"], meta: { buyerIntent: "buyer" } },
    ]);
    expect(r.retired).toBe(1);

    // Run until the linked posts are out and the four live changes are prepared (the variant needs the audit page to
    // have been live for one measurement window).
    let held = await heldBy(w);
    for (let i = 0; i < 72 && !(held.size === 4 && sentWith(w, "WRITING-NEW").length && sentWith(w, "LOOKALIKE-").length); i++) {
      await w.run(1);
      held = await heldBy(w);
    }

    // The empty category reroutes new work to the healthy page with the same intent, still linked, still for buyers.
    const writing = sentWith(w, "WRITING-NEW");
    expect(writing).toHaveLength(1);
    expect((await w.q(`select destination_url, objective from ov.work_orders where angle like '%WRITING-NEW%'`))[0]).toEqual({ destination_url: SEO, objective: "buyer_acquisition" });
    expect(JSON.stringify(writing[0]!.payload)).toContain(SEO);
    expect(JSON.stringify(writing[0]!.payload)).not.toContain(WRITING);
    // None is relabelled as awareness: the Leads item waits for a healthy Leads page instead of going out link-free.
    const leads = (await w.q(`select objective, destination_url, state, decision from ov.opportunities where angle like '%LEADS-NEW%'`))[0];
    expect(leads).toMatchObject({ objective: "buyer_acquisition", destination_url: null, state: "scored" });
    expect(leads.decision.reason).toMatch(/waiting for a healthy destination for legiit_leads/);
    expect(sentWith(w, "LEADS-NEW")).toEqual([]);
    expect(await w.q(`select angle from ov.opportunities where objective = 'awareness'`)).toEqual([]);
    // No work, post or change ever names a failing destination or the sign-up redirect.
    expect(await w.q(`select destination_url from ov.work_orders where destination_url <> $1`, [SEO])).toEqual([]);
    expect(sentWith(w, /seo-gigs|become-a-seller|legiit\.com\/tools/)).toEqual([]);

    // Four live changes, each prepared against the live state with its before and after, each held for review B.
    expect([...held.keys()].sort()).toEqual(["/go/seo-gigs", "/go/seo-writing", "/hire-seo-writers", "/seo-audit-checklist"]);
    for (const x of held.values()) expect(x.req).toEqual(["review_b"]);
    expect(held.get("/hire-seo-writers")!.payload.request.site.change).toEqual({ kind: "cta" });
    expect(held.get("/hire-seo-writers")!.payload.request.destination).toMatch(new RegExp(`^${SEO}\\?`));
    expect(held.get("/seo-audit-checklist")!.payload.request.site.change).toEqual({ kind: "variant", share: 0.5 });
    for (const path of ["/go/seo-writing", "/go/seo-gigs"]) expect(held.get(path)!.payload.request.destination).toMatch(new RegExp(`^${SEO}\\?`));
    expect(held.get("/go/seo-gigs")!.preview).toMatchObject({ before: { target: tracked(GIGS, "wo-d") }, site: { live: { state: { target: tracked(GIGS, "wo-d") } }, proposed: { state: { target: expect.stringMatching(new RegExp(`^${SEO}\\?`)) } } } });
    // Nothing went live while they wait.
    expect(w.writes.filter((x) => x.channel === "overvoid_site")).toEqual([]);
    expect(await page(w, "hire-seo-writers")).toEqual(before.writers);
    expect(await page(w, "seo-audit-checklist")).toEqual(before.audit);
    expect(await redirect(w, "/go/seo-writing")).toEqual(before.rWriting);
    expect(await redirect(w, "/go/seo-gigs")).toEqual(before.rGigs);
    expect((await w.visit("/hire-seo-writers")).headers.get("x-overvoid-state")).toBe(before.writers.state_hash);

    // The Leads page heals inside the item's window: the check that finds it healthy brings the waiting item forward,
    // and it goes out linked to that page. Unrelated held changes keep waiting.
    w.rerender(LEADS, { soft404: false });
    for (let i = 0; i < 24 && !sentWith(w, "LEADS-NEW").length; i++) await w.run(1);
    expect(JSON.stringify(sentWith(w, "LEADS-NEW")[0]?.payload ?? {})).toContain(LEADS);
    held = await heldBy(w);
    expect(held.size).toBe(4);
    expect(w.writes.filter((x) => x.channel === "overvoid_site")).toEqual([]);

    // Approved: exactly those changes go live, once each.
    const approved = new Map([...held.values()].map((x) => [x.url, x.payload.request]));
    await w.decide([...held.values()].map((x) => x.id), "approve");
    await w.run(4);
    const siteWrites = w.writes.filter((x) => x.channel === "overvoid_site");
    expect(siteWrites).toHaveLength(4);
    for (const x of siteWrites) expect(x.payload).toEqual(approved.get(x.payload.liveTarget.url));
    expect((await w.visit("/go/seo-gigs")).headers.get("location")).toMatch(new RegExp(`^${SEO}\\?`));
    expect((await w.visit("/go/seo-writing")).headers.get("location")).toMatch(new RegExp(`^${SEO}\\?`));
    expect((await page(w, "hire-seo-writers")).cta).toMatch(new RegExp(`^${SEO}\\?`));
    expect(Number((await page(w, "seo-audit-checklist")).variant_share)).toBe(0.5);


    // The variant underperforms its control: views split between the arms, calls to action mostly on the control.
    const versions = (await w.q(`select cv.content_hash as control, vv.content_hash as variant from ov.site_pages p join ov.site_page_versions cv on cv.id = p.live_version_id join ov.site_page_versions vv on vv.id = p.variant_version_id where p.slug = 'seo-audit-checklist'`))[0] as { control: string; variant: string };
    const served = new Map<string, number>();
    for (let i = 0; i < 60; i++) {
      const v = declaredHashes(await (await w.visit("/seo-audit-checklist")).text()).version!;
      served.set(v, (served.get(v) ?? 0) + 1);
    }
    // The configured share splits the visits between exactly the two live versions.
    expect(Object.fromEntries(served)).toEqual({ [versions.control]: 30, [versions.variant]: 30 });
    for (let i = 0; i < 15; i++) expect((await w.visit(`/seo-audit-checklist/go?v=${versions.control}`)).status).toBe(302);
    await w.visit(`/seo-audit-checklist/go?v=${versions.variant}`);
    const withVariant = await page(w, "seo-audit-checklist");
    let revert = await heldBy(w);
    for (let i = 0; i < 48 && !revert.size; i++) {
      await w.run(1);
      revert = await heldBy(w);
    }
    expect([...revert.keys()]).toEqual(["/seo-audit-checklist"]);
    const rv = revert.get("/seo-audit-checklist")!;
    expect(rv.req).toEqual(["review_b"]);
    expect(rv.payload.request.site.change).toEqual({ kind: "revert_variant" });
    // While it waits the variant stays live, unchanged.
    await w.run(3);
    expect(await page(w, "seo-audit-checklist")).toEqual(withVariant);
    expect(w.writes.filter((x) => x.channel === "overvoid_site")).toHaveLength(4);
    await w.decide([rv.id], "approve");
    await w.run(4);
    expect(w.writes.filter((x) => x.channel === "overvoid_site")).toHaveLength(5);
    expect((await page(w, "seo-audit-checklist")).variant_share).toBeNull();

    // The seller rule: the recruitment item stopped at intake; the look-alike buyer item went out, linked to SEO.
    await expectRecruitmentStopped(w, "RECRUIT-08");
    expect(JSON.stringify(sentWith(w, "LOOKALIKE-")[0]!.payload)).toContain(SEO);
    expect(w.h.clock.now().getTime() - new Date("2027-01-04T12:00:00Z").getTime()).toBeLessThan(200 * HOUR * 1000);
  }, 600_000);
});
