/**
 * Owner decisions: priorities and evidence (plan section 13; OD-01 to OD-06, OD-20 to OD-23).
 *
 * Cases here:
 * - the marketplace and Command Center perform differently by channel: each account's slots follow that account's own
 *   verified results, so the split differs by channel and no product has a preset split, quota, share or fixed rank;
 * - Legiit Leads draws several times the verified visits of primary work on the same account: the extra traffic marks no
 *   primary product as a poor fit and wins Leads no slot over qualifying primary work, while a strong, time-sensitive
 *   Leads opportunity still runs and Leads runs wherever there is room for both;
 * - an account with no history starts on a limited, labelled trial with a recorded basis, and nothing raises it without
 *   verified results.
 *
 * The rest of the row is proven where the work itself runs, and the ledger maps each line there:
 * - a forwarded return newsletter whose one link brings new, returning and unknown visits, three counts on the
 *   dashboard and in the learning inputs: family 14 ("sends each issue to exactly its chosen contacts, keeps visitor
 *   classes apart...");
 * - Legiit.com, Legiit Leads and other destinations reported apart, visitors classed from each visit's own evidence
 *   and never from the campaign, awareness never counted as visits: family 22 ("splits destinations and visitors...");
 * - single-service and country opportunities: families 02 and 03; a localized link-free campaign reported as awareness:
 *   family 21; a scheduler interval with no record refused: family 22 ("refuses an operating value with no recorded
 *   basis, the scheduler interval included");
 * - easier clicks alone and the strong Leads item on one account without measured traffic: family 01, and the broken
 *   variants of scenario 1 (s1-variants-priorities) that must fail.
 */
import { describe, expect, it } from "vitest";
import { familyWorld, sentWith, type FamilyWorld } from "../families/kit";

const SEO = "https://legiit.com/categories/seo";
const CC = "https://legiit.com/command-center";
const LEADS = "https://legiitleads.com/plans";
const HOUR = 3600_000;

const q = (summary: string, products: string[], windowHours: number, strength = 0.8) => ({ kind: "question", summary, quote: summary, products, evidenceStrength: strength, meta: { buyerIntent: "buyer" }, windowHours });

async function ingestAt(w: FamilyWorld, items: Array<ReturnType<typeof q>>) {
  const now = w.h.clock.now().getTime();
  return w.ingest("02-research-listening", items.map(({ windowHours, ...f }) => ({ ...f, freshUntil: new Date(now + windowHours * HOUR) })));
}

async function until(w: FamilyWorld, hours: number, done: () => Promise<boolean> | boolean) {
  for (let i = 0; i < hours && !(await done()); i++) await w.run(1);
}

/** Verified posts with the tracked link each carries and the products of its work. */
async function verifiedPosts(w: FamilyWorld) {
  const rows = await w.q(`select a.account_id, a.payload, wo.products from ov.actions a join ov.work_orders wo on wo.id = a.work_order_id where a.kind = 'original' and a.state = 'verified' order by a.submitted_at`);
  return rows.map((r) => ({ account: r.account_id as string, products: r.products as string[], link: /https:\/\/legiit(?:leads)?\.com[^"\s]+ov_c=[^"\s]+/.exec(JSON.stringify(r.payload))?.[0] ?? null }));
}

/** Qualified sessions on a post's own tracked link: the verified results learning reads. */
function visitsTo(w: FamilyWorld, link: string, n: number, tag: string) {
  const at = w.h.clock.now().toISOString();
  for (let k = 0; k < n; k++) w.pushInbound("ga4.sessions.read", { externalId: `${tag}-${k}`, observedAt: at, url: link, text: "", kind: "session", meta: { landingUrl: link, engagementSeconds: 60, pageViews: 3, consent: "granted", firstPartyId: { seenBefore: false } } } as any);
}

const on = (w: FamilyWorld, op: string, marker: string) => sentWith(w, marker).filter((x) => x.op === op);

describe("owner decision: priorities and evidence", () => {
  it("the split between the marketplace and Command Center follows each channel's own verified results, with no preset split, quota or fixed rank", async () => {
    const w = await familyWorld();
    await w.account("x-legiit", "x", ["x.posts.create"]);
    await w.account("bsky-legiit", "bluesky", ["bluesky.posts.create"]);
    await w.account("ga-legiit", "analytics", ["ga4.sessions.read"]);
    await w.choice("learning.min_sample", "global", 3);
    for (const a of ["x-legiit", "bsky-legiit"]) {
      await w.choice("posting.max_per_day", `account:${a}`, 6);
      // Lessons leave the recorded exploration share of new work to the arms they set aside (D-047). This world
      // compares the products like for like inside one arm at the minimum sample, so its accounts record no
      // exploration and both lessons apply to every post. Exploration itself is tested in tests/db/lasting-lessons.test.ts.
      await w.choice("experiment.share", `account:${a}`, 0);
      // Earlier results on each account already favour linked posts, so every first-round post can bring visits.
      await w.lesson(`account:${a}`, "link", true, "Posts on this account with a link brought qualified visits; link-free posts brought none.");
      // And one hook arm, so the products are compared like for like inside a single arm with the minimum sample.
      await w.lesson(`account:${a}`, "hook", "question", "Posts on this account that open with a question drew more qualified visits than statements.");
    }
    await w.destination({ url: SEO, product: "marketplace" });
    await w.destination({ url: CC, product: "command_center", title: "Command Center for agencies", mainOffer: "Client portal and reporting for agencies" });

    // A first round: three items for each primary, each planned on both channels.
    await ingestAt(w, [1, 2, 3].flatMap((i) => [q(`ROUND1-M${i} hiring an SEO freelancer for a local client ${i}`, ["marketplace"], 72), q(`ROUND1-C${i} agency wants one client portal for reports ${i}`, ["command_center"], 72)]));
    await until(w, 30, async () => (await verifiedPosts(w)).length >= 12);
    const posts = await verifiedPosts(w);
    expect(posts.filter((p) => p.account === "x-legiit")).toHaveLength(6);
    expect(posts.filter((p) => p.account === "bsky-legiit")).toHaveLength(6);

    // Verified results differ by channel: on X the marketplace posts bring qualified visits, on Bluesky the Command
    // Center posts do. Nothing else separates them.
    let n = 0;
    for (const p of posts) {
      const wins = p.account === "x-legiit" ? p.products.includes("marketplace") : p.products.includes("command_center");
      if (wins && p.link) visitsTo(w, p.link, 4, `s${n++}`);
    }
    expect(n).toBeGreaterThan(0);
    // Learning reads them once they have matured on each account's own measurement period (a daily pass).
    const fitLessons = () => w.q(`select scope, dimension, prefer->>'arm' as arm from ov.lessons where status = 'active' and dimension like 'fit:%' order by scope`);
    await until(w, 72, async () => (await fitLessons()).length >= 2);
    expect(await fitLessons()).toEqual([
      { scope: "account:bsky-legiit", dimension: "fit:marketplace", arm: "false" },
      { scope: "account:x-legiit", dimension: "fit:command_center", arm: "false" },
    ]);

    // One slot a day on each account, one new item for each primary with the same evidence: each channel's slot goes
    // to the product its own results favour, and both primaries keep receiving effort.
    for (const a of ["x-legiit", "bsky-legiit"]) await w.choice("posting.max_per_day", `account:${a}`, 1);
    w.h.clock.advance(24 * 3600);
    await ingestAt(w, [q("ROUND2-M hiring an SEO freelancer for an e-commerce audit", ["marketplace"], 72), q("ROUND2-C agency wants white-label client reports", ["command_center"], 72)]);
    await until(w, 12, () => on(w, "x.posts.create", "ROUND2-").length > 0 && on(w, "bluesky.posts.create", "ROUND2-").length > 0);
    expect(on(w, "x.posts.create", "ROUND2-M")).toHaveLength(1);
    expect(on(w, "x.posts.create", "ROUND2-C")).toHaveLength(0);
    expect(on(w, "bluesky.posts.create", "ROUND2-C")).toHaveLength(1);
    expect(on(w, "bluesky.posts.create", "ROUND2-M")).toHaveLength(0);

    // The priority record holds classes, weights and the override rule only: no quota, share or fixed sub-rank.
    const rec = (await w.q(`select record from ov.priorities order by version desc limit 1`))[0].record;
    expect(Object.keys(rec).sort()).toEqual(["basis", "classes", "override", "version", "weights"]);
    expect(JSON.stringify(rec)).not.toMatch(/quota|share|minimum_posts|guaranteed/i);
  }, 600_000);

  it("Legiit Leads drawing several times the verified visits wins no slot over primary work, and a strong time-sensitive Leads item still runs", async () => {
    const w = await familyWorld();
    await w.account("x-legiit", "x", ["x.posts.create"]);
    await w.account("ga-legiit", "analytics", ["ga4.sessions.read"]);
    await w.choice("learning.min_sample", "global", 3);
    await w.choice("posting.max_per_day", "account:x-legiit", 6);
    await w.lesson("account:x-legiit", "link", true, "Posts on this account with a link brought qualified visits; link-free posts brought none.");
    await w.destination({ url: SEO, product: "marketplace" });
    await w.destination({ url: LEADS, product: "legiit_leads", group: "legiit_leads", title: "Legiit Leads plans", mainOffer: "Local business leads for SEO agencies" });

    // Room for both: every qualifying item runs, Leads included.
    await ingestAt(w, [1, 2, 3].flatMap((i) => [q(`ROUND1-M${i} hiring an SEO freelancer for a local client ${i}`, ["marketplace"], 72), q(`ROUND1-L${i} where to find local business leads for SEO prospecting ${i}`, ["legiit_leads"], 72)]));
    await until(w, 30, async () => (await verifiedPosts(w)).length >= 6);
    const posts = await verifiedPosts(w);
    expect(posts.filter((p) => p.products.includes("legiit_leads"))).toHaveLength(3);
    expect(posts.filter((p) => p.products.includes("marketplace"))).toHaveLength(3);

    // Verified results: the Leads posts bring five times the qualified visits of the marketplace posts.
    let n = 0;
    for (const p of posts) if (p.link) visitsTo(w, p.link, p.products.includes("legiit_leads") ? 10 : 2, `s${n++}`);
    await w.run(30);
    const qualified = await w.q(`select destination_group as g, count(*)::int n from ov.visits where qualified group by 1 order by 1`);
    expect(qualified).toEqual([{ g: "legiit_com", n: 6 }, { g: "legiit_leads", n: 30 }]);
    // Traffic from lower-priority work is no comparator for a primary product: no fit lesson marks the marketplace.
    expect(await w.q(`select dimension from ov.lessons where status = 'active' and dimension like 'fit:%'`)).toEqual([]);

    // One slot: new marketplace work and an easier-click Leads item with a long window. The slot goes to primary work;
    // the Leads item waits, rechecked, not declined.
    await w.choice("posting.max_per_day", "account:x-legiit", 1);
    w.h.clock.advance(24 * 3600);
    await ingestAt(w, [q("ROUND2-M hiring a technical SEO freelancer for a site migration", ["marketplace"], 72), q("EASY-LEADS where to buy lists of local businesses for SEO prospecting", ["legiit_leads"], 24 * 10, 0.9)]);
    await until(w, 12, () => sentWith(w, "ROUND2-M").length > 0);
    await w.run(2);
    expect(sentWith(w, "ROUND2-M")).toHaveLength(1);
    expect(sentWith(w, "EASY-LEADS")).toHaveLength(0);
    expect((await w.q(`select state from ov.opportunities where angle like 'EASY-LEADS%'`))[0].state).toBe("scored");

    // Next day: primary work with a long window, and a strong Leads opportunity that closes within hours. It runs.
    await w.choice("posting.max_per_day", "account:x-legiit", 2);
    w.h.clock.advance(24 * 3600);
    await ingestAt(w, [q("ROUND3-M hiring an SEO freelancer for a franchise roll-out next month", ["marketplace"], 24 * 6), q("URGENT-LEADS agency asking today for local business lead lists before a pitch tomorrow", ["legiit_leads"], 8, 0.95)]);
    await until(w, 10, () => sentWith(w, "URGENT-LEADS").length > 0);
    expect(sentWith(w, "URGENT-LEADS")).toHaveLength(1);
    const urgent = (await w.q(`select decision from ov.opportunities where angle like 'URGENT-LEADS%'`))[0];
    expect(urgent.decision.selected).toBe(true);
    // The primary item is never declined for it: it runs or waits for the next slot.
    expect(["scored", "selected", "acted"]).toContain((await w.q(`select state from ov.opportunities where angle like 'ROUND3-M%'`))[0].state);
  }, 600_000);

  it("an account with no history starts on a limited, labelled trial with its basis recorded, and nothing raises it without verified results", async () => {
    const w = await familyWorld();
    // No operating choice is set for this account: calibration records the first one.
    await w.account("bsky-new", "bluesky", ["bluesky.posts.create"]);
    await w.destination({ url: SEO, product: "marketplace" });
    await w.run(2);
    const first = await w.q(`select value, status, trial, rationale, basis, method from ov.operating_choices where key = 'posting.max_per_day' and scope = 'account:bsky-new' and superseded_at is null`);
    expect(first).toHaveLength(1);
    const c = first[0];
    expect(["trial", "labelled_assumption"]).toContain(c.status);
    if (c.status === "trial") expect(c.trial).toMatchObject({ startedAt: expect.any(String), expiresAt: expect.any(String), bound: expect.stringContaining("posting.max_per_day") });
    expect(c.rationale).toMatch(/no history on this account/i);
    expect(c.method).toMatch(/minimum sample/i);
    expect(Number(c.value)).toBeGreaterThan(0);

    // Work runs inside it, and with no verified results the value is not raised.
    await ingestAt(w, [q("TRIAL-M agency owners hiring an SEO freelancer for link building", ["marketplace"], 72)]);
    await until(w, 12, () => sentWith(w, "TRIAL-M").length > 0);
    expect(sentWith(w, "TRIAL-M")).toHaveLength(1);
    await w.run(48);
    const now = await w.q(`select value, version from ov.operating_choices where key = 'posting.max_per_day' and scope = 'account:bsky-new' and superseded_at is null`);
    expect(Number(now[0].value)).toBeLessThanOrEqual(Number(c.value));
  }, 600_000);
});
