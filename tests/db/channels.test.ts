/**
 * What one pass over every channel found broken (D-110): Legiit's own new articles were never promoted, an article
 * Overvoid wrote was never handed to the people who run the blog, batch-read analytics raised a false tracking alarm
 * that nothing closed, and private drafts could all go to one channel.
 */
import { afterEach, describe, expect, it } from "vitest";
import { harness, fixtureAccount, type Harness } from "../support/harness";
import { simAdapters, simWorld } from "../support/sim-adapters";
import { seedOpportunity, seedTicket } from "../support/briefing-seed";
import { coreHandlers } from "../../src/engine/handlers";
import { createModelDouble } from "../../packages/emulators/src/model-double";
import { DERIVATIVES, NEWSLETTER_MATERIAL, OPS_HEALTH } from "../../src/families/sources";
import { familyById } from "../../src/families/registry";
import { syncTeamTasks } from "../../src/engine/pipeline/team-tasks";
import type { FamilyContext, FindingRow } from "../../src/families/types";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});
const DAY = 86_400_000;
const start = async () => {
  h = await harness({ adapters: simAdapters(simWorld()), handlers: coreHandlers, model: createModelDouble(), certify: true });
  await h.su(`insert into ov.sources (id, family, kind, config, active) values ('04-seo:blog.inventory', '04-seo', 'blog.inventory', '{}', false) on conflict (id) do nothing`);
};
const post = (slug: string, title: string, publishedDaysAgo: number, body = "<p>How to pick a provider.</p>") =>
  h!.su(`insert into ov.signals (source_id, external_id, observed_at, hash, payload) values ('04-seo:blog.inventory', $1, $2, $1, $3)`, [
    `${slug}:${publishedDaysAgo}`, h!.clock.now(),
    JSON.stringify({ kind: "post", url: `https://legiit.com/blog/${slug}`, text: title, meta: { published: new Date(h!.clock.now().getTime() - publishedDaysAgo * DAY).toISOString(), change: "new_or_changed", body } }),
  ]);
const compute = (kind: typeof DERIVATIVES, id: string) => h!.deps.db.tx("ov_app", (c) => kind.compute!(c, { id, config: {} } as never, h!.clock.now(), { env: "test" } as never));

describe("Legiit's own new articles are promoted, whoever posted them", () => {
  it("takes the week's new ones, never an old one somebody edited or one that recruits sellers", async () => {
    await start();
    await post("what-agencies-should-sell", "What SEO Agencies Should Sell In 2027", 3);
    await post("old-guide", "An Old Guide Somebody Edited", 400);
    await post("start-selling", "How To Start Selling Your Services On Legiit", 1, "<p>Become a seller on Legiit and earn money freelancing.</p>");
    const found = (await compute(DERIVATIVES, "09-organic-social:derivatives")) as any[];
    expect(found.map((x) => [x.kind, x.url, x.meta.buyerIntent])).toEqual([["new_long_form", "https://legiit.com/blog/what-agencies-should-sell", "unknown"]]);
    expect(found[0].quote).toBe("How to pick a provider.");

    await h!.su(`insert into ov.audiences (id, account_id, name, kind, intents, lists, seller_only) values ('past', $1, 'Past customers', 'list', '{existing_customers}', '{L1}', false)`, [await mail()]);
    const issue = (await compute(NEWSLETTER_MATERIAL, "14-email:newsletter.material")) as any[];
    expect(issue.length).toBeGreaterThan(0);
    for (const x of issue) expect(x.meta.items.map((i: any) => i.url)).toEqual(["https://legiit.com/blog/what-agencies-should-sell"]);

    // The post leads to the article itself, after the page was checked.
    const f = { ...found[0], id: "f1", family: "09-organic-social" } as unknown as FindingRow;
    const make = (urls: string[]) => familyById("09-organic-social")!.fromFindings({ now: h!.clock.now(), destinations: urls.map((url) => ({ url, product: null, group: "legiit_com", status: "healthy", destinationClass: "buyer", title: null })), directoryProducts: [], servicePages: [], servicesListed: [], accounts: [], facts: new Map(), prices: [] } as unknown as FamilyContext, [f]);
    const [before] = make([]);
    expect(before!.destinationUrl).toBeNull();
    expect(before!.registerDestinations).toEqual([{ url: f.url, product: null, destinationClass: "buyer" }]);
    expect(before!.meta).toMatchObject({ exactDestination: f.url, awaitingDestination: ["marketplace"] });
    const [after] = make([f.url]);
    expect(after!.destinationUrl).toBe(f.url);
    expect(after!.meta!.awaitingDestination).toBeUndefined();
  }, 60_000);
});

const mail = async () => {
  await fixtureAccount(h!.t.su, "gr-legiit", "legiit", "email", "simgr", ["getresponse.newsletters.send"]);
  return "gr-legiit";
};

describe("a finished article reaches the people who run the blog", () => {
  it("becomes one task, and closes by itself with the article's address once it is on the blog", async () => {
    await start();
    const opp = await seedOpportunity(h!.t.su, { key: "gap", family: "06-editorial", angle: "How to hire an SEO agency", products: ["marketplace"], now: h!.clock.now(), finding: { kind: "content_gap", summary: "Buyers search Google for \"hire seo agency\"", url: "https://legiit.com/categories/seo", meta: { impressions: 1200 } } });
    const wo = (await h!.su(`insert into ov.work_orders (opportunity_id, family, channel, kind, audience, evidence, measurement, role, next_decision_at, work_order_gate_id, state, form, action_kind, preview, angle, created_at) select $1, '06-editorial', 'legiit_blog', 'original', '{}', '{}', '{}', 'copywriter', $2, (select id from ov.seller_gate_records limit 1), 'preview', 'article', 'original', true, 'x', $2 returning id`, [opp, h!.clock.now()]))[0].id;
    const asset = (await h!.su(`insert into ov.assets (work_order_id, kind, channel) values ($1, 'article', 'legiit_blog') returning id`, [wo]))[0].id;
    await h!.su(`insert into ov.asset_versions (asset_id, version, content, content_hash) values ($1, 1, $2, 'h')`, [asset, JSON.stringify({ title: "How To Hire An SEO Agency Without Wasting Money", text: "..." })]);
    const sync = () => h!.deps.db.tx("ov_app", (c) => syncTeamTasks(c, h!.clock.now(), { env: {}, evidenceClass: "simulated" }));
    const mine = () => h!.su(`select title, state, department, body, verification from ov.team_tasks where source->>'kind' = 'article'`) as Promise<any[]>;
    await sync();
    await sync();
    const [t, ...more] = await mine();
    expect(more).toEqual([]);
    expect(t).toMatchObject({ title: "Post this article on the Legiit blog: How To Hire An SEO Agency Without Wasting Money", state: "open", department: "writer" });
    expect(t.body.urls[0].url).toBe(`/work/${wo}`);

    h!.clock.advance(3 * 86_400);
    await post("something-else", "What Logo Design Costs", 0);
    await sync();
    expect((await mine())[0].state).toBe("open");
    await post("hire-an-seo-agency", "How to Hire an SEO Agency (Without Wasting Money)", 1);
    await sync();
    const done = (await mine())[0];
    expect(done.state).not.toBe("open");
    expect(JSON.stringify(done.verification)).toContain("https://legiit.com/blog/hire-an-seo-agency");
  }, 60_000);
});

describe("the missing-visits alarm", () => {
  it("counts silence only up to the last reading of the analytics, and closes once visits arrive again", async () => {
    await start();
    const now = h!.clock.now().getTime();
    await h!.su(`insert into ov.capability_status (operation, account_id, status) values ('clicky.visitors.read', '', 'verified_live') on conflict do nothing`);
    // 60 events an hour, all brought by a reading that ended two hours ago.
    await h!.su(`insert into ov.events_raw (event_id, received_at, payload, source) select 'e' || i, $1::timestamptz - (i || ' minutes')::interval, '{}', 'test' from generate_series(0, 2000) i`, [new Date(now - 2 * 3_600_000)]);
    await h!.su(`insert into ov.jobs (key, class, payload, due_at, state, updated_at) values ('v1', 'visits_collect', '{}', $1, 'succeeded', $1::timestamptz + interval '6 minutes')`, [new Date(now - 2 * 3_600_000)]);
    const alarms = async () => ((await compute(OPS_HEALTH, "22-operations:ops.health")) as any[]).filter((x) => x.kind === "tracking_loss").length;
    expect(await alarms()).toBe(0);
    // A later reading that brought nothing is a real silence.
    await h!.su(`insert into ov.jobs (key, class, payload, due_at, state, updated_at) values ('v2', 'visits_collect', '{}', $1, 'succeeded', $1)`, [new Date(now)]);
    expect(await alarms()).toBe(1);

    await seedTicket(h!.t.su, { kind: "tracking_loss", url: "", at: new Date(now) });
    const sync = () => h!.deps.db.tx("ov_app", (c) => syncTeamTasks(c, h!.clock.now(), { env: {}, evidenceClass: "simulated" }));
    const state = async () => (await h!.su(`select state from ov.tickets where kind = 'tracking_loss'`))[0].state;
    await sync();
    expect(await state()).toBe("open");
    await h!.su(`insert into ov.events_raw (event_id, received_at, payload, source) values ('later', $1, '{}', 'test')`, [new Date(now + 60_000)]);
    h!.clock.advance(3600);
    await sync();
    expect(await state()).toBe("resolved");
  }, 60_000);
});
