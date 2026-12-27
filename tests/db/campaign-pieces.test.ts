/**
 * How selection treats a campaign's pieces and one person's discussion (D-074).
 *
 * A campaign is a proposal: its pieces are written in full as private drafts, each in the form and on the channel its
 * plan chose (an article is an article, an email is an email, never a post on some other network), whatever the daily
 * limit for other previews, and they cannot be sent. Once a person approves the campaign, a piece is planned like any
 * other work on an account allowed to publish it. A declined campaign's pieces are not written.
 *
 * One person's request on a site Overvoid cannot answer on is not turned into a broadcast post: it is kept as evidence
 * with the reason recorded. Work held for want of a permission records exactly which operation it waits for.
 */
import { afterEach, describe, expect, it } from "vitest";
import { harness, fixtureAccount, type Harness } from "../support/harness";
import { simAdapters, simWorld } from "../support/sim-adapters";
import { coreHandlers } from "../../src/engine/handlers";
import { createModelDouble } from "../../packages/emulators/src/model-double";
import { oneDiscussion, planCampaignPiece, planPreview } from "../../src/families/kit";
import { CAMPAIGN_FORMS, campaignForm } from "../../src/families/campaign-forms";
import { familyById } from "../../src/families/registry";
import { strategyFor } from "../../src/engine/pipeline/brief-context";
import { insertOpportunity } from "../../src/engine/pipeline/discover";
import { EVIDENCE_RULE } from "../../src/families/evidence";
import { ADAPTERS } from "../../src/providers/registry";
import type { ProviderAdapter } from "../../src/providers/types";
import type { FamilyContext, OpportunityRow } from "../../src/families/types";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const DEST = "https://legiit.com/categories/seo";
/**
 * The real adapters' own declarations of the operations a campaign piece or a forum reply uses (channel, kinds, text
 * limits), on an adapter that can do nothing: selection and writing read the declaration, and nothing here is ever
 * sent, so a call to it is a test failure.
 */
function declarationsOnly(): ProviderAdapter {
  const wanted = ["blog.posts.create", "site.pages.publish", "getresponse.newsletters.send", "linkedin.org.posts.create", "discourse.topics.create", "discourse.posts.reply"];
  const operations = ADAPTERS.flatMap((a) => a.operations).filter((o) => wanted.includes(o.id));
  expect(operations.map((o) => o.id).sort()).toEqual([...wanted].sort());
  const never = async () => {
    throw new Error("a declaration-only adapter is never called");
  };
  return { id: "declared", hostKeys: [], operations, execute: never, reconcile: never, read: never, metrics: never, probe: never } as unknown as ProviderAdapter;
}
const start = async (onCall?: (call: { roleId: string; prompt: string }) => void) => {
  const w = simWorld();
  h = await harness({ adapters: [...simAdapters(w), declarationsOnly()], handlers: coreHandlers, model: createModelDouble(onCall ? { onCall } : {}), certify: true });
  await h.su(`insert into ov.destinations (url, final_url, destination_class, destination_group, product, status, title, main_offer, last_rendered_at) values ($1, $1, 'buyer', 'legiit_com', 'marketplace', 'healthy', 'Hire SEO freelancers', 'SEO services', $2)`, [DEST, h.clock.now()]);
  return w;
};
let n = 0;
const run = async (cls: string) => h!.su(`insert into ov.jobs (key, class, payload, due_at) values ($1, $2, '{}', $3)`, [`now:${cls}:${h!.clock.now().toISOString()}`, cls, h!.clock.now()]);
const pulses = async (k: number, until?: () => Promise<boolean>) => {
  for (let i = 0; i < k; i++) {
    if (until && i % 6 === 0 && (await until())) return;
    await h!.tick();
    h!.clock.advance(300);
  }
};
async function finding(quote: string, meta: Record<string, unknown> = {}, url?: string) {
  n++;
  const at = h!.clock.now();
  await h!.su(`insert into ov.sources (id, family, kind, config, active) values ('02-research-listening:web.demand', '02-research-listening', 'web.demand', '{}', false) on conflict (id) do nothing`);
  const rows = await h!.su(
    `insert into ov.findings (signal_ids, source_id, family, kind, summary, quote, url, observed_at, products, evidence_strength, fresh_until, meta, dedupe_key)
     values ('{}', '02-research-listening:web.demand', '02-research-listening', 'demand', $1, $2, $3, $4, '{marketplace}', 0.8, $5, $6, $7) returning id`,
    [quote.slice(0, 80), quote, url ?? `https://community.example/t/need-${n}/${n}`, at, new Date(at.getTime() + 14 * 86400_000), { buyerIntent: "buyer", service: "local seo", itemKind: "page", freshness: "current", evidenceRule: EVIDENCE_RULE, ...meta }, `need-${n}`],
  );
  return String(rows[0].id);
}
async function campaign(state = "ready") {
  const strategy = await h!.su(
    `insert into ov.strategies (version, body, input_hash, reason, evidence_class, state) values ((select coalesce(max(version), 0) + 1 from ov.strategies), '{"summary":"Win owners who pay retainers","themes":[]}', $1, 'first', 'simulated', 'approved') returning id`,
    [`hash-${++n}`],
  );
  const rows = await h!.su(
    `insert into ov.campaigns (key, strategy_id, product, title, state, seed, proposal, inputs, evidence_class) values ($1, $4, 'marketplace', 'The retainer you never signed', $2, '{}', $3, '{}', 'simulated') returning id`,
    [`c-${++n}`, state, { concept: { name: "No retainer", idea: "Pay for the deliverable, not the meeting", line: "Buy the work, skip the retainer", approach: "proof", register: "dry" }, customer: "An owner who pays an agency monthly", problem: "They cannot say what last month's fee bought", positioning: { statement: "A Legiit order pays for a deliverable", alternatives: [] }, assets: [] }, strategy[0].id],
  );
  return String(rows[0].id);
}
/** A campaign piece as the campaign planner inserts it: through the real intake gate, with the meta contract. */
async function piece(campaignId: string, form: string, channel: string, findingIds: string[], angle = "What a monthly SEO retainer buys, line by line") {
  const key = `piece-${++n}`;
  const now = h!.clock.now();
  const c = await h!.t.su.connect();
  try {
    const out = await insertOpportunity(
      c,
      {
        family: "01-virtual-cmo", origin: "strategy", findingIds, products: ["marketplace"], objective: "buyer_acquisition", audienceIntents: ["buyers_of_services"], angle, workKind: "original", channel: channel as never,
        destinationUrl: DEST, nextCheckAt: now, ownerRole: "strategist", dedupeKey: key, components: { evidenceStrength: 0.8, audienceRelevance: 0.8 },
        meta: { campaignId, campaignKey: "no-retainer", assetKey: key, themeId: "th-1", form, purpose: "Explain the difference to a reader comparing options", campaignAsset: true },
      },
      "simulated",
      now,
    );
    expect(out).toBe("inserted");
  } finally {
    c.release();
  }
  return (await h!.su(`select id from ov.opportunities where dedupe_key = $1`, [key]))[0].id as string;
}
const orders = async () => (await h!.su(`select w.opportunity_id, w.preview, w.state, w.account_id, w.channel, w.form, w.operation, w.action_kind from ov.work_orders w order by w.created_at, w.id`)) as any[];

describe("a campaign's pieces (D-074)", () => {
  it("are written as private drafts in their own form and on their own channel, outside the daily limit, and are never sendable", async () => {
    const w = await start();
    const f = await finding("We pay an agency every month and I could not tell you what we got for it.", { signal: "problem", who: "owner of a small online shop", wants: "to know what the monthly fee buys" });
    const cid = await campaign("ready");
    const article = await piece(cid, "article", "legiit_blog", [f]);
    const email = await piece(cid, "newsletter", "email", [f], "The invoice test: what did last month's retainer deliver?");
    const page = await piece(cid, "landing_page", "overvoid_site", [f], "Buy the deliverable, skip the retainer");
    const post = await piece(cid, "post", "linkedin", [f], "An agency retainer pays for activity");
    const topic = await piece(cid, "topic", "forum", [f], "What did your last retainer actually deliver?");
    await run("select");
    await pulses(40, async () => (await h!.su(`select count(*)::int n from ov.work_orders where state = 'preview'`))[0].n >= 5);
    const made = await orders();
    // Five pieces, although the recorded daily limit for other previews is three.
    expect(made.length).toBe(5);
    const by = (id: string) => made.find((m) => m.opportunity_id === id);
    expect(by(article)).toMatchObject({ preview: true, state: "preview", account_id: null, channel: "legiit_blog", form: "article", operation: "blog.posts.create" });
    expect(by(email)).toMatchObject({ preview: true, state: "preview", account_id: null, channel: "email", form: "newsletter", operation: "getresponse.newsletters.send", action_kind: "original" });
    expect(by(page)).toMatchObject({ preview: true, state: "preview", channel: "overvoid_site", form: "landing_page", operation: "site.pages.publish" });
    expect(by(post)).toMatchObject({ preview: true, state: "preview", channel: "linkedin", form: "post" });
    expect(by(topic)).toMatchObject({ preview: true, state: "preview", channel: "forum", form: "topic" });
    // Every piece is finished work: a checked version, with a title where its form carries one (an email's subject line).
    const versions = (await h!.su(`select w.form, v.content, v.quality_passed from ov.asset_versions v join ov.assets a on a.id = v.asset_id join ov.work_orders w on w.id = a.work_order_id order by v.created_at`)) as any[];
    for (const form of ["article", "newsletter", "landing_page", "topic"]) {
      const v = versions.filter((x) => x.form === form).at(-1);
      expect(v?.quality_passed).toBe(true);
      expect(String(v.content.title ?? "").length).toBeGreaterThan(3);
    }
    // Nothing was sent, and the opportunities say why they are drafts.
    expect(w.writes).toEqual([]);
    expect(await h!.su(`select count(*)::int n from ov.actions`)).toEqual([{ n: 0 }]);
    const opp = (await h!.su(`select state, decision from ov.opportunities where id = $1`, [article]))[0] as any;
    expect(opp.state).toBe("scored");
    expect(opp.decision.reason).toMatch(/private draft: its campaign is a proposal/);
    // A second pass writes nothing twice.
    await h!.su(`update ov.opportunities set next_check_at = $1`, [h!.clock.now()]);
    await run("select");
    await pulses(8);
    expect((await orders()).length).toBe(5);
  }, 180_000);

  it("link to the verified page their plan names, and their writers read the plan's research in words, never its ids (D-092)", async () => {
    const prompts: Array<{ roleId: string; prompt: string }> = [];
    await start((call) => prompts.push({ roleId: call.roleId, prompt: call.prompt }));
    // The product's own page, which every piece of a campaign was given until now, beside the page the plan names.
    const FRONT = "https://legiit.com/marketplace";
    await h!.su(`insert into ov.destinations (url, final_url, destination_class, destination_group, product, status, title, main_offer, last_rendered_at) values ($1, $1, 'buyer', 'legiit_com', 'marketplace', 'healthy', 'Marketplace', 'Services', $2)`, [FRONT, h!.clock.now()]);
    const quote = "Looking to buy guest posts on quality home improvement blogs, ideally New Jersey-focused.";
    // A statement the plan does not cite, kept before the cited one: the strategist reads the cited one first.
    const other = await finding("Does anyone have a list of blogs that accept guest posts about gardening?", { signal: "buying_request", who: "a gardener", wants: "blogs that take guest posts" }, "https://forum.example/t/gardening-blogs/7");
    const f = await finding(quote, { signal: "buying_request", who: "a site owner on a forum", wants: "guest posts for one niche and one place" }, "https://forum.example/t/wtb-guest-posts/41");
    const cid = await campaign("ready");
    const article = { key: "placement-article", form: "article", channel: "legiit_blog", sell: "soft", approach: "teach", angle: "How to buy a guest post for one niche and one place: what to write in your brief and what to check before ordering.", purpose: "Give the e1 buyer a checklist and send them to https://legiit.com/categories/seo." };
    // A piece whose own angle cites an id, and whose purpose names no page: the plan as a whole names one.
    const page = { key: "placement-page", form: "landing_page", channel: "overvoid_site", sell: "direct", approach: "plain", angle: "Write your brief in a few lines, using the e1 request (home improvement, New Jersey) as the worked example.", purpose: "Convert buyers who already know what placement they want." };
    await h!.su(`update ov.campaigns set proposal = proposal || $2::jsonb, inputs = $3 where id = $1`, [
      cid,
      JSON.stringify({ customer: "Site owners buying placements, like the forum poster in e1", problem: "They cannot see price or fit before they ask (s5)", assets: [article, page] }),
      {
        evidence: [{ id: "e1", findingId: f, product: "marketplace", signal: "buying_request", speaker: "a site owner on a forum", wants: "guest posts for one niche and one place", quote, url: "https://forum.example/t/wtb-guest-posts/41", observed: "2026-12-23T10:00:00.000Z" }],
        search: [{ id: "s5", query: "buy backlinks", impressions: 5147, clicks: 71, position: 2, page: "https://legiit.com/categories/seo/backlinks", source: "search console", product: "marketplace" }],
        facts: [],
      },
    ]);
    // The strategy numbers what it cites on its own (D-093): the same forum request is its e7, the gardener's question
    // its e9, which the plan was not given, and the same search its s2 with the figures of the day it was written.
    await h!.su(`update ov.strategies set body = $2, inputs = $3 where id = (select strategy_id from ov.campaigns where id = $1)`, [
      cid,
      JSON.stringify({
        summary: "Win site owners who buy placements",
        positioning: [{ product: "marketplace", statement: "Placements with the price shown before ordering, which is what e7 asks for.", factIds: [] }],
        audiences: [{ id: "au-1", product: "marketplace", who: "Site owners buying placements, as in e7 and e9", problem: "They ask in public where to buy (Search row s2)", motivation: "A placement that fits their niche", objections: [], evidenceIds: ["e7"] }],
        themes: [{ id: "th-1", product: "marketplace", audienceId: "au-1", status: "pursue", title: "Niche placements", insight: "e7 is a direct request for one niche and one place.", why: "", evidenceIds: ["e7"] }],
      }),
      JSON.stringify({
        evidence: [
          { id: "e7", findingId: f, product: "marketplace", signal: "buying_request", speaker: "a site owner on a forum", wants: "guest posts for one niche and one place", quote, url: "https://forum.example/t/wtb-guest-posts/41", observed: "2026-12-23T10:00:00.000Z" },
          { id: "e9", findingId: other, product: "marketplace", signal: "buying_request", speaker: "a gardener", wants: "blogs that take guest posts", quote: "Does anyone have a list of blogs that accept guest posts about gardening?", url: "https://forum.example/t/gardening-blogs/7", observed: "2026-12-22T10:00:00.000Z" },
        ],
        search: [{ id: "s2", query: "buy backlinks", impressions: 5131, clicks: 69, position: 2, page: "https://legiit.com/categories/seo/backlinks", source: "search console" }],
        facts: [],
      }),
    ]);
    // The pieces as they were stored before the rule: with the product's own page, and the planner's ids as written.
    const stored = async (a: typeof article) => {
      const c = await h!.t.su.connect();
      try {
        const out = await insertOpportunity(
          c,
          {
            family: "01-virtual-cmo", origin: "strategy", findingIds: [other, f], products: ["marketplace"], objective: "buyer_acquisition", audienceIntents: ["buyers_of_services"], angle: a.angle, workKind: "original", channel: a.channel as never,
            destinationUrl: FRONT, nextCheckAt: h!.clock.now(), ownerRole: "strategist", dedupeKey: `campaign:c:${a.key}`, components: { evidenceStrength: 0.8, audienceRelevance: 0.8 },
            meta: { campaignId: cid, campaignKey: "c", assetKey: a.key, themeId: "th-1", form: a.form, purpose: a.purpose, campaignAsset: true },
          },
          "simulated",
          h!.clock.now(),
        );
        expect(out).toBe("inserted");
      } finally {
        c.release();
      }
    };
    await stored(article);
    await stored(page);
    await run("select");
    await pulses(40, async () => (await h!.su(`select count(*)::int n from ov.work_orders where state in ('preview', 'blocked')`))[0].n >= 2);
    const made = (await h!.su(`select w.id, w.form, w.state, w.destination_url, w.angle, o.destination_url as opportunity_page from ov.work_orders w join ov.opportunities o on o.id = w.opportunity_id`)) as any[];
    const wo = (form: string) => made.find((m) => m.form === form);
    // Each piece and its record carry the page the plan names; the stored angle stays as the planner wrote it.
    expect(wo("article")).toMatchObject({ state: "preview", destination_url: DEST, opportunity_page: DEST, angle: article.angle });
    expect(wo("landing_page")).toMatchObject({ destination_url: DEST, opportunity_page: DEST, angle: page.angle });
    const versions = (await h!.su(`select a.work_order_id, v.quality_passed, v.content from ov.asset_versions v join ov.assets a on a.id = v.asset_id order by v.created_at`)) as any[];
    const written = versions.filter((v) => v.work_order_id === wo("article").id).at(-1);
    expect(written.quality_passed).toBe(true);
    expect(JSON.stringify(written.content)).toContain("legiit.com/categories/seo");
    expect(JSON.stringify(versions.map((v) => v.content))).not.toContain("legiit.com/marketplace");
    // What the strategist and the writer were given: words where the plan cites, never its ids.
    const given = (role: string, about: string) => prompts.filter((x) => x.roleId === role && x.prompt.includes(about)).map((x) => x.prompt);
    for (const role of ["strategist", "copywriter"]) {
      const read = given(role, "what to check before ordering");
      expect(read.length).toBeGreaterThan(0);
      for (const prompt of read) {
        expect(prompt).not.toMatch(/\be1\b|\bs5\b/);
        expect(prompt).toContain("like the forum poster in statement 1");
        expect(prompt).toContain("Give the statement 1 buyer a checklist");
        // Nothing of the strategy's own numbering reaches either of them: its e7, e9 and s2 mean nothing here.
        expect(prompt).not.toMatch(/\be7\b|\be9\b|\bs2\b/);
      }
    }
    // The strategist is also given the strategy's own sentences, in the plan's numbering: the strategy's e7 is the
    // plan's statement 1, its s2 the plan's search figure 5, and its e9, which the plan was not given, is named as the
    // strategy's, so it cannot be taken for a line of the plan.
    for (const prompt of given("strategist", "what to check before ordering")) {
      expect(prompt).toContain("which is what statement 1 asks for");
      expect(prompt).toContain("as in statement 1 and statement 9 in the strategy");
      expect(prompt).toContain("where to buy (search figure 5)");
      expect(prompt).toContain("Niche placements: statement 1 is a direct request for one niche and one place.");
    }
    // The writer reads the cited lines beside the text: the buyer's own words, and the search with its figures.
    for (const prompt of given("copywriter", "what to check before ordering")) {
      expect(prompt).toContain("Statement 1: “Looking to buy guest posts on quality home improvement blogs, ideally New Jersey-focused.”");
      expect(prompt).toContain("Search figure 5: People search for “buy backlinks”: shown 5,147 times, clicked 71 times, average position 2");
    }
    // The strategist's input keeps the shape its model test covered: no research lines. The statement the text cites
    // comes first in its evidence, marked with its number beside who was speaking.
    for (const prompt of given("strategist", "what to check before ordering")) {
      expect(prompt).not.toContain("Search figure 5");
      expect(prompt).not.toContain("Statement 1:");
      expect(prompt).toContain("a site owner on a forum (statement 1)");
      expect(prompt).toContain("a gardener");
      expect(prompt).not.toContain("a gardener (");
      expect(prompt.indexOf("ideally New Jersey-focused")).toBeLessThan(prompt.indexOf("guest posts about gardening"));
    }
    // The second piece's angle reached its roles in the same words. The stand-in writer repeats its angle, label and
    // all; a piece that shows a label fails its own check, is sent back, and never becomes a draft.
    const second = given("strategist", "Write your brief in a few lines");
    expect(second.length).toBeGreaterThan(0);
    expect(second[0]).toContain("using the statement 1 request (home improvement, New Jersey) as the worked example");
    expect(second[0]).not.toMatch(/\be1\b/);
    expect(wo("landing_page").state).toBe("blocked");
    expect(versions.filter((v) => v.work_order_id === wo("landing_page").id).every((v) => v.quality_passed === false)).toBe(true);
    const sentBack = (await h!.su(`select defects from ov.role_runs where role_id = 'copywriter' and status = 'defects'`)) as any[];
    expect(sentBack.length).toBeGreaterThan(0);
    expect(sentBack.every((r) => r.defects.some((d: any) => d.code === "reference_label" && d.detail === "statement 1"))).toBe(true);
    // A piece that belongs to no campaign has no plan's numbering: it reads the strategy's sentences in the strategy's
    // own words, and still no id.
    const c = await h!.t.su.connect();
    try {
      const alone = await strategyFor(c, { products: ["marketplace"], evidence_class: "simulated", angle: null }, { meta: { themeId: "th-1" } });
      expect(alone.campaign).toBeNull();
      expect(alone.strategy).toEqual({
        positioning: "Placements with the price shown before ordering, which is what statement 7 asks for.",
        audience: "Site owners buying placements, as in statements 7 and 9. Their problem: They ask in public where to buy (search figure 2). What they want: A placement that fits their niche",
        theme: "Niche placements: statement 7 is a direct request for one niche and one place.",
      });
    } finally {
      c.release();
    }
  }, 180_000);

  it("stay drafts on a granted account until a person approves the campaign, then go out as planned work in their own form", async () => {
    const w = await start();
    const f = await finding("Our agency sends a report every month and nothing changes.", { signal: "problem" });
    const cid = await campaign("ready");
    const post = await piece(cid, "post", "x", [f], "A report is not a result");
    await fixtureAccount(h!.t.su, "x-legiit", "legiit", "x", "simx", ["x.posts.create", "x.users.posts"]);
    await run("calibrate");
    await run("select");
    await pulses(30, async () => (await h!.su(`select count(*)::int n from ov.work_orders where state = 'preview'`))[0].n >= 1);
    expect(await orders()).toMatchObject([{ opportunity_id: post, preview: true, account_id: null, channel: "x", form: "post" }]);
    expect(w.writes.filter((x) => x.op === "x.posts.create")).toEqual([]);

    await h!.su(`update ov.campaigns set state = 'approved' where id = $1`, [cid]);
    await h!.su(`update ov.opportunities set next_check_at = $1 where id = $2`, [h!.clock.now(), post]);
    await run("select");
    await pulses(600, async () => (await h!.su(`select count(*)::int n from ov.actions where state in ('verified', 'measured')`))[0].n > 0);
    const live = (await orders()).filter((m) => !m.preview);
    expect(live).toMatchObject([{ opportunity_id: post, account_id: "x-legiit", channel: "x", form: "post", operation: "x.posts.create", action_kind: "original" }]);
    expect(w.writes.filter((x) => x.op === "x.posts.create").length).toBe(1);
    // The private draft stays what it was.
    expect((await orders()).filter((m) => m.preview).map((m) => m.state)).toEqual(["preview"]);
  }, 180_000);

  it("are not written for a declined campaign, nor in a form or on a channel outside the table", async () => {
    await start();
    const f = await finding("We need someone for local SEO.", { signal: "buying_request" });
    const declined = await campaign("declined");
    const gone = await piece(declined, "article", "legiit_blog", [f]);
    const ready = await campaign("ready");
    const video = await piece(ready, "video", "youtube", [f], "A film about retainers");
    const meta = await piece(ready, "post", "facebook", [f], "A post for a network nobody asked for");
    await run("select");
    await pulses(12);
    expect(await orders()).toEqual([]);
    expect((await h!.su(`select state, decision->>'reason' as reason from ov.opportunities where id = $1`, [gone]))[0]).toEqual({ state: "retired", reason: "its campaign was declined" });
    for (const id of [video, meta]) expect((await h!.su(`select decision->>'reason' as reason from ov.opportunities where id = $1`, [id]))[0].reason).toMatch(/^not ready: /);
  }, 120_000);

  it("names one operation per form, never a network the owner has not asked for", () => {
    expect(CAMPAIGN_FORMS.map((x) => x.channel).filter((c) => ["facebook", "instagram", "threads", "bluesky"].includes(c))).toEqual([]);
    expect(new Set(CAMPAIGN_FORMS.map((x) => `${x.form}:${x.channel}`)).size).toBe(CAMPAIGN_FORMS.length);
    expect(campaignForm("newsletter", "email")).toMatchObject({ operation: "getresponse.newsletters.send", kind: "newsletter" });
    expect(campaignForm("article", "x")).toBeUndefined();
    const ctx: FamilyContext = { now: new Date(), granted: [{ accountId: "gr", identity: "legiit", channel: "email", operation: "getresponse.newsletters.send", status: "verified_live" }], destinations: [{ url: DEST, product: "marketplace", group: "legiit_com", status: "healthy", destinationClass: "buyer", title: "SEO" }] };
    const opp = { id: "1", family: "01-virtual-cmo", origin: "strategy", products: ["marketplace"], objective: "buyer_acquisition", audience_intents: ["buyers_of_services"], angle: "a", channel: "email", account_id: null, destination_url: DEST, mention_target: null, work_kind: "original", meta: { campaignAsset: true, campaignId: "c", form: "newsletter" } } as unknown as OpportunityRow;
    // On a granted account an email to the list is planned as a newsletter (the kind its operation carries).
    expect(planCampaignPiece(ctx, opp)).toMatchObject([{ channel: "email", accountId: "gr", operation: "getresponse.newsletters.send", form: "newsletter", actionKind: "newsletter" }]);
    expect(planCampaignPiece(ctx, { ...opp, channel: "x" } as OpportunityRow)).toEqual([]);
  });
});

describe("one person's discussion (D-074)", () => {
  it("is kept as evidence with the reason recorded, instead of a broadcast post about their thread", async () => {
    await start();
    const single = await finding("Who can fix the add-to-cart button on our Shopify store this week?", { signal: "buying_request", who: "owner of a Shopify store", wants: "the add-to-cart button fixed this week" }, "https://community.shopify.example/t/add-to-cart/9");
    const now = h!.clock.now();
    const c = await h!.t.su.connect();
    try {
      await insertOpportunity(c, { family: "02-research-listening", origin: "listening", findingIds: [single], products: ["marketplace"], objective: "buyer_acquisition", audienceIntents: ["buyers_of_services"], angle: "Answer a store owner whose add-to-cart button is broken", workKind: "original", destinationUrl: DEST, nextCheckAt: now, ownerRole: "strategist", dedupeKey: "one-thread", components: { evidenceStrength: 0.8, audienceRelevance: 0.8 }, meta: { sourceUrl: "https://community.shopify.example/t/add-to-cart/9" } }, "simulated", now);
    } finally {
      c.release();
    }
    await run("select");
    await pulses(12);
    expect(await orders()).toEqual([]);
    const o = (await h!.su(`select state, decision from ov.opportunities where dedupe_key = 'one-thread'`))[0] as any;
    expect(o.state).toBe("scored");
    expect(o.decision.reason).toMatch(/^kept as evidence: one person's request on community\.shopify\.example/);
  }, 120_000);

  it("is told from a subject by who is speaking, how many spoke and where", () => {
    const f = (signal: string | undefined, url: string) => ({ url, meta: signal ? { signal } : {} });
    expect(oneDiscussion([f("buying_request", "https://news.ycombinator.example/item?id=1")])).toBe(true);
    expect(oneDiscussion([f("problem", "https://reddit.example/r/x/1")])).toBe(true);
    // No signal recorded (an older reading), several sources, a statement that is not a request, or Legiit's own pages: a subject.
    expect(oneDiscussion([f(undefined, "https://reddit.example/r/x/1")])).toBe(false);
    expect(oneDiscussion([f("problem", "https://a.example/1"), f("problem", "https://b.example/2")])).toBe(false);
    expect(oneDiscussion([f("news", "https://a.example/1")])).toBe(false);
    expect(oneDiscussion([f("question", "https://forum.legiit.com/t/1")])).toBe(false);
  });
});

describe("what held work waits for", () => {
  it("records the exact operation a permission is missing for, and leaves Meta and Bluesky out of previews", async () => {
    await start();
    const f = await finding("Which providers do good link building? Several of us are asking.");
    const now = h!.clock.now();
    const c = await h!.t.su.connect();
    try {
      // A reply needs an account allowed to reply; nothing is granted here.
      await insertOpportunity(c, { family: "12-community", origin: "forum", findingIds: [f], products: ["marketplace"], objective: "buyer_acquisition", audienceIntents: ["buyers_of_services"], angle: "Answer the link building question on the forum", workKind: "reply", channel: "forum", nextCheckAt: now, ownerRole: "responder", dedupeKey: "needs-reply", components: { evidenceStrength: 0.8, audienceRelevance: 0.8 }, meta: { topicId: "t1" } }, "simulated", now);
    } finally {
      c.release();
    }
    await run("select");
    await pulses(6);
    const o = (await h!.su(`select state, decision from ov.opportunities where dedupe_key = 'needs-reply'`))[0] as any;
    expect(o.decision.reason).toBe("not ready: no granted channel or verified destination");
    expect(o.decision.needs.operations.map((x: any) => x.operation)).toContain("discourse.posts.reply");
    expect(o.decision.needs.destination).toBe(false);

    const ctx: FamilyContext = { now: new Date(), granted: [], destinations: [{ url: DEST, product: "marketplace", group: "legiit_com", status: "healthy", destinationClass: "buyer", title: "SEO" }] };
    const opp = { id: "1", family: "09-organic-social", origin: "listening", products: ["marketplace"], objective: "buyer_acquisition", audience_intents: ["buyers_of_services"], angle: "a", channel: null, account_id: null, destination_url: DEST, mention_target: null, work_kind: "original", meta: {} } as unknown as OpportunityRow;
    const plan = familyById("09-organic-social")!.plan;
    // With nothing connected the earlier order stands; a channel Legiit has an account on comes first.
    expect(planPreview(plan, ctx, opp)?.channel).toBe("x");
    expect(planPreview(plan, ctx, opp, ["linkedin"])?.channel).toBe("linkedin");
    expect(["facebook", "threads", "instagram", "bluesky"]).not.toContain(planPreview(plan, ctx, opp, ["facebook", "threads", "bluesky"])?.channel);
  }, 120_000);
});
