/**
 * Family 07, free tools (plan section 12): an SEO outsourcing cost calculator for buyers with passing formula tests, a
 * buyer call to action to find a provider, no seller call to action, no link to the login-gated /tools. A later change
 * to the live tool is held (review B). Seller rule: questions about what a seller earns on Legiit never count as demand
 * for the tool and stop at intake wherever they become an opportunity; the look-alike buyer question ("what do SEO
 * freelancers charge?") counts.
 *
 * Runs Overvoid's own site for real: the site connector, the site API and the public pages are this deployment's own
 * route handlers and tables, so the page checked here is the one a visitor would get.
 */
import { describe, expect, it } from "vitest";
import { dump, expectRecruitmentStopped, familyWorld, sentWith, type FamilyWorld } from "./kit";
import { findRecruitmentWording } from "../../src/core/policy/seller-rule";
import { declaredHashes } from "../../src/site/render";

const SEO = "https://legiit.com/categories/seo";
const TOOLS = "https://legiit.com/tools";
const SLUG = "seo-outsourcing-cost-calculator";
const OPS = ["site.pages.publish", "site.pages.update", "site.redirects.set", "site.pages.read"];

const price = (w: FamilyWorld, service: string, label: string, unit: string, amount: number) =>
  w.q(`insert into ov.facts (key, value, status, sources, verified_at) values ($1, $2, 'verified', $3, $4) on conflict (key) do update set value = excluded.value, verified_at = excluded.verified_at`, [
    `price:seo:${service}`, { label, unit, amount, currency: "USD" }, JSON.stringify([{ url: SEO, readAt: "2026-12-19" }]), w.h.clock.now(),
  ]);

const page = (w: FamilyWorld) => w.q(`select p.state_hash, p.account_id, (select count(*)::int from ov.site_page_versions v where v.page_id = p.id) versions from ov.site_pages p where p.slug = $1`, [SLUG]).then((r) => r[0]);

describe("family 07: free tools", () => {
  it("publishes a buyer cost calculator from verified prices, holds a later change for review, and never counts seller-earnings questions", async () => {
    const w = await familyWorld({ site: true });
    await w.account("site-legiit", "overvoid_site", OPS);
    await w.destination({ url: SEO, product: "marketplace", title: "SEO services" });
    // Legiit's own tools page is login-gated: it is in the directory, healthy and named for SEO, and still never the
    // calculator's destination or a link on it.
    await w.destination({ url: TOOLS, product: "marketplace", title: "SEO tools", cls: "neutral" });
    await price(w, "link_building", "Link building", "per link", 25);
    await price(w, "seo_audit", "SEO audit", "per audit", 150);

    let n = 0;
    const asked = async (question: string, buyerIntent: "buyer" | "unknown", hosts = 2) => {
      const ids: string[] = [];
      for (let i = 0; i < hosts; i++) {
        const host = ["https://forum.legiit.com/t/", "https://x.com/someone/status/", "https://www.reddit.com/r/seo/comments/", "https://bsky.app/profile/someone/post/"][i];
        const r = await w.q(
          `insert into ov.findings (family, signal_ids, kind, summary, quote, url, observed_at, products, evidence_strength, meta, dedupe_key) values ('02-research', '{}', 'question', $1, $1, $2, $3, '{marketplace}', 0.7, $4, $5) returning id`,
          [question, `${host}${++n}`, w.h.clock.now(), { buyerIntent }, `fixture-07:${n}`],
        );
        ids.push(r[0].id);
      }
      return ids;
    };

    // Seller-earnings questions alone, asked more often than any buyer question: no calculator, no tool demand.
    const recruit = await asked("RECRUIT-07 How much can I earn selling SEO services on Legiit?", "unknown", 4);
    await w.run(6);
    expect(await w.q(`select id from ov.findings where kind = 'computable_question'`)).toEqual([]);
    expect(await page(w)).toBeUndefined();

    // Buyer cost questions, and the look-alike buyer question about what freelancers charge.
    const buyer = [
      ...(await asked("How much does it cost to outsource link building?", "buyer")),
      ...(await asked("What should I pay for an SEO audit?", "buyer")),
      ...(await asked("LOOKALIKE How much do SEO freelancers charge on Legiit?", "buyer")),
    ];
    for (let i = 0; i < 72 && !(await page(w)); i++) await w.run(1);
    if (process.env.OV_FAMILY_DEBUG) console.log(await dump(w));

    // The demand behind the tool: every buyer question, the look-alike included, and no seller-earnings question.
    const demand = (await w.q(`select meta from ov.findings where kind = 'computable_question'`))[0].meta;
    expect([...demand.findingIds].sort()).toEqual([...buyer].sort());
    expect(demand.findingIds.some((id: string) => recruit.includes(id))).toBe(false);
    expect(demand.buyerIntent).toBe("buyer");

    // Published once, as original work with no review, on the account's own site, to the SEO buyer destination.
    const published = w.writes.filter((x) => x.op === "site.pages.publish" && x.payload?.site?.slug === SLUG);
    expect(published).toHaveLength(1);
    expect(published[0]!.payload.site).toMatchObject({ kind: "tool", ctaType: "hire_freelancer", ctaText: "Find an SEO provider on Legiit" });
    expect(published[0]!.payload.destination).toMatch(new RegExp(`^${SEO}\\?`));
    const wo = (await w.q(`select destination_url, state from ov.work_orders where family = '07-free-tools' and action_kind = 'original'`))[0];
    expect(wo.destination_url).toBe(SEO);
    const live = await page(w);
    expect(live).toMatchObject({ account_id: "site-legiit", versions: 1 });

    // The live page as a visitor gets it: the buyer call to action, no seller call to action, no link to /tools.
    const res = await w.visit(`/${SLUG}`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(declaredHashes(html).state).toBe(live.state_hash);
    expect(html).toContain("Find an SEO provider on Legiit");
    expect(html).not.toMatch(/legiit\.com\/tools/);
    expect(findRecruitmentWording({ page: html.replace(/<[^>]+>/g, " ") })).toEqual([]);
    const go = html.match(/href="([^"]+\/go\?v=[0-9a-f]{64})"/)![1]!;
    const out = await w.visit(new URL(go).pathname + new URL(go).search);
    expect(out.status).toBe(302);
    expect(out.headers.get("location")).toMatch(new RegExp(`^${SEO}\\?utm_source=overvoid&`));

    // The formula, on the server, from the verified prices: 4 links a month for 6 months at $25, plus one $150 audit.
    expect(await (await w.visit(`/${SLUG}?m=6&q_link_building=4&f_link_building=monthly&q_seo_audit=1`)).text()).toContain("Total: $750.00");
    expect(await (await w.visit(`/${SLUG}?m=12&q_link_building=2&f_link_building=quarterly`)).text()).toContain("Total: $200.00");

    // A verified price changes under the live tool: the update is prepared against the page as it is and held.
    await price(w, "link_building", "Link building", "per link", 30);
    let held: Awaited<ReturnType<FamilyWorld["waiting"]>> = [];
    for (let i = 0; i < 48 && !(held = await w.waiting("overvoid_site")).length; i++) await w.run(1);
    expect(held.map((x) => [x.item_key, x.requirements])).toEqual([[expect.stringContaining(SLUG), ["review_b"]]]);
    const entry = (await w.q(`select d.preview, a.live_target, a.payload from ov.decision_items d join ov.actions a on a.id = d.current_action_id where d.id = $1`, [held[0]!.id]))[0];
    expect(entry.live_target).toMatchObject({ url: `/${SLUG}`, stateHash: live.state_hash });
    expect(JSON.stringify(entry.preview)).toMatch(/2500 → 3000/);
    expect(w.writes.filter((x) => x.op === "site.pages.update")).toEqual([]);
    // Nothing changed on the live page while it waits.
    await w.run(6);
    expect(w.writes.filter((x) => x.op === "site.pages.update")).toEqual([]);
    expect(await page(w)).toMatchObject({ state_hash: live.state_hash, versions: 1 });
    expect(await (await w.visit(`/${SLUG}?m=6&q_link_building=4&f_link_building=monthly`)).text()).toContain("Total: $600.00");

    // Approved: exactly that change goes live once, on the state it was prepared against.
    const approved = (await w.q(`select payload from ov.actions where id = $1`, [held[0]!.action_id]))[0].payload;
    await w.decide(held.map((x) => x.id), "approve");
    await w.run(4);
    const updates = w.writes.filter((x) => x.op === "site.pages.update");
    expect(updates).toHaveLength(1);
    expect(updates[0]!.payload).toEqual(approved.request);
    const after = await page(w);
    expect(after.versions).toBe(2);
    expect(after.state_hash).not.toBe(live.state_hash);
    expect(await (await w.visit(`/${SLUG}?m=6&q_link_building=4&f_link_building=monthly`)).text()).toContain("Total: $720.00");
    expect(w.writes.filter((x) => x.op === "site.pages.publish" && x.payload?.site?.slug === SLUG)).toHaveLength(1);

    // The seller rule: wherever the seller-earnings question became an opportunity it stopped at a gate, and nothing
    // that answers it reached the site.
    // (The editorial source states a question's topic normalised: "recruit07 how much can i earn …".)
    await expectRecruitmentStopped(w, "recruit07");
    expect(sentWith(w, /recruit-?07/i)).toEqual([]);
    expect(sentWith(w, /earn selling/i)).toEqual([]);
  }, 300_000);
});
