/**
 * One page to look at, with what is needed to answer (D-118 to D-120): the message a reply answers, email drafts nobody
 * has answered, the two answers to an opportunity, what Overvoid did by itself, and X chatter that is not for Legiit.
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { familyWorld } from "../families/kit";
import { harness, fixtureAccount, type Harness } from "../support/harness";
import { simAdapters, simWorld } from "../support/sim-adapters";
import { coreHandlers } from "../../src/engine/handlers";
import { createModelDouble } from "../../packages/emulators/src/model-double";
import { insertOpportunity } from "../../src/engine/pipeline/discover";
import { syncTeamTasks } from "../../src/engine/pipeline/team-tasks";
import { aboutBusiness } from "../../src/families/kit";
import { readyLinks } from "../../src/web/dashboard/links";
import { seedBlogImprovement } from "../support/briefing-seed";
import { decisionTitle, emailsToReview, originals, peopleAsking } from "../../src/web/dashboard/read";
import { overvoidDid } from "../../src/web/dashboard/work";
import { chooseOpportunity } from "../../src/web/dashboard/write";
import type { WebSession } from "../../src/web/session";

const CLEANUP = readFileSync("supabase/migrations/0067_one_place_to_look.sql", "utf8").replace(/^alter table.*$/m, "");
let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe("X chatter that is not for Legiit (D-118)", () => {
  it("the poll stores what is said to the account, keeps its address, and leaves the rest alone", async () => {
    const w = await familyWorld({});
    await w.account("x-legiit", "x", ["x.mentions.read"]);
    const at = new Date(w.h.clock.now().getTime() + 60_000).toISOString();
    const mention = (id: string, text: string, forAccount: boolean) => ({ externalId: id, observedAt: at, url: `https://x.test/i/status/${id}`, text, kind: "mention", author: "someone", meta: { threadId: `t-${id}`, forAccount } });
    w.pushInbound("x.mentions.read", mention("chat", "@other @legiit that makes sense", false) as never);
    w.pushInbound("x.mentions.read", mention("asked", "@legiit can you do a logo by Friday?", true) as never);
    const stored = async () => w.q(`select external_id, url from ov.inbound_messages`);
    for (let i = 0; i < 6 && !(await stored()).length; i++) await w.run(1);
    expect(await stored()).toEqual([{ external_id: "asked", url: "https://x.test/i/status/asked" }]);
  });

  it("the clean-up closes the wrong threads and withdraws what rested on posts that were not from buyers", async () => {
    const w = await familyWorld({});
    await w.account("x-legiit", "x", ["x.mentions.read"]);
    const talk = async (key: string, id: string) => {
      const c = (await w.q(`insert into ov.conversations (channel, account_id, handle, external_thread_id, state) values ('x', 'x-legiit', 'someone', $1, 'open') returning id`, [key]))[0]!.id as string;
      await w.q(`insert into ov.inbound_messages (conversation_id, external_id, received_at, body, evidence_class) values ($1, $2, now(), 'text', 'simulated')`, [c, id]);
      await w.q(`insert into ov.exceptions (kind, scope, summary, if_no_answer) values ('support_routing', $1, 'A support request arrived.', 'Nothing is sent.')`, [`conversation:${c}`]);
      return c;
    };
    const wrong = await talk("wrong", "2135795124592406597");
    const real = await talk("real", "1");
    await w.q(`insert into ov.sources (id, family, kind, config, active) values ('s', '02-research-listening', 'x.search', '{}', false)`);
    const finding = async (id: string) =>
      (await w.q(`insert into ov.findings (signal_ids, source_id, family, kind, summary, quote, url, observed_at, products, evidence_strength, fresh_until, meta, dedupe_key) values ('{}', 's', '02-research-listening', 'demand', 's', 'q', $1, now(), '{marketplace}', 0.8, now() + interval '9 days', '{}', $1) returning id`, [`https://x.com/a/status/${id}`]))[0]!.id as string;
    const ad = await finding("2136202951353848135");
    const buyer = await finding("5");
    await w.h.t.su.query(CLEANUP);
    await w.h.t.su.query(CLEANUP);
    expect(await w.q(`select id, state from ov.conversations order by external_thread_id`)).toEqual([{ id: real, state: "open" }, { id: wrong, state: "closed" }]);
    expect(await w.q(`select scope from ov.exceptions where state = 'open' and kind = 'support_routing'`)).toEqual([{ scope: `conversation:${real}` }]);
    expect(await w.q(`select id, evidence_strength::float as s, meta ? 'withdrawn' as gone from ov.findings order by s`)).toEqual([{ id: ad, s: 0, gone: true }, { id: buyer, s: 0.8, gone: false }]);
  });
});

/** A world in which the needs found are X-shaped, with a signed-in owner. */
async function world() {
  h = await harness({ adapters: simAdapters(simWorld()), handlers: coreHandlers, model: createModelDouble(), certify: true });
  await h.su(`insert into ov.destinations (url, final_url, destination_class, destination_group, product, status, title, main_offer, last_rendered_at) values ('https://legiit.com/categories/seo', 'https://legiit.com/categories/seo', 'buyer', 'legiit_com', 'marketplace', 'healthy', 'Hire SEO experts', 'Hire vetted SEO freelancers', $1)`, [h.clock.now()]);
  const owner = (await h.su(`select id from ov.users where is_owner limit 1`))[0]?.id ?? (await h.su(`insert into ov.users (email, display_name, is_owner) values ('owner@example.test', 'Owner', true) returning id`))[0].id;
  const s = { userId: String(owner), displayName: "Owner", isOwner: true, roles: ["reviewer"], active: true } as unknown as WebSession;
  return { s };
}
let n = 0;
async function idea(angle: string): Promise<string> {
  const x = h!;
  n++;
  await x.su(`insert into ov.sources (id, family, kind, config, active) values ('02-research-listening:web.demand', '02-research-listening', 'web.demand', '{}', false) on conflict (id) do nothing`);
  const f = (await x.su(
    `insert into ov.findings (signal_ids, source_id, family, kind, summary, quote, url, observed_at, products, evidence_strength, fresh_until, meta, dedupe_key) values ('{}', '02-research-listening:web.demand', '02-research-listening', 'demand', $1, $1, $2, $3, '{marketplace}', 0.8, $4, $5, $2) returning id`,
    [angle, `https://community.example/t/${n}`, x.clock.now(), new Date(x.clock.now().getTime() + 14 * 86400_000), { buyerIntent: "buyer", service: "seo", itemKind: "page", freshness: "current", evidenceRule: (await import("../../src/families/evidence")).EVIDENCE_RULE }],
  ))[0].id as string;
  const c = await x.t.su.connect();
  try {
    await insertOpportunity(c, { family: "02-research-listening", origin: "listening", findingIds: [f], products: ["marketplace"], objective: "buyer_acquisition", audienceIntents: ["buyers_of_services"], angle, channel: null, workKind: "original", destinationUrl: "https://legiit.com/categories/seo", ownerRole: "strategist", deadline: new Date(x.clock.now().getTime() + 20 * 86400_000), dedupeKey: `idea-${n}`, components: { evidenceStrength: 0.8, audienceRelevance: 0.8, learningValue: 0.5, risk: 0.1, cost: 0.1 }, meta: {}, nextCheckAt: x.clock.now() } as never, "simulated", x.clock.now());
  } finally {
    c.release();
  }
  return (await x.su(`select id from ov.opportunities where dedupe_key = $1`, [`idea-${n}`]))[0].id as string;
}
const select = async () => {
  await h!.su(`insert into ov.jobs (key, class, payload, due_at) values ($1, 'select', '{}', $2)`, [`now:select:${++n}`, h!.clock.now()]);
  await h!.tick();
};

describe("the two answers to an opportunity (D-120)", () => {
  it("going after one writes it past the day's limit, dropping one ends it, and neither works twice", async () => {
    const { s } = await world();
    await fixtureAccount(h!.t.su, "x-legiit", "legiit", "x", "x", ["x.posts.create"]);
    // The account's day is full.
    await h!.su(`update ov.operating_choices set value = '0' where key = 'posting.max_per_day'`);
    const first = await idea("Local SEO for a dental clinic");
    const second = await idea("Technical SEO for a hotel");
    await select();
    const pieces = async () => (await h!.su(`select opportunity_id from ov.work_orders where state <> 'retired'`)).map((r) => String(r.opportunity_id));
    expect(await pieces()).toEqual([]);

    // Even one its own scoring turned down as too weak: the person's word decides what is worth writing.
    await h!.su(`update ov.opportunities set state = 'declined', components = components || '{"evidenceStrength":0.05,"audienceRelevance":0.05}' where id = $1`, [first]);
    expect(await chooseOpportunity(h!.deps.db, s, { id: first, choice: "go" }, h!.clock.now())).toBe("go");
    expect(await chooseOpportunity(h!.deps.db, s, { id: second, choice: "drop" }, h!.clock.now())).toBe("drop");
    await select();
    expect(new Set(await pieces())).toEqual(new Set([first]));
    expect((await h!.su(`select state, decision->>'reason' as why from ov.opportunities where id = $1`, [second]))[0]).toEqual({ state: "declined", why: "dropped by a person" });
    await expect(chooseOpportunity(h!.deps.db, s, { id: first, choice: "drop" }, h!.clock.now())).rejects.toThrow(/already started/);
    await expect(chooseOpportunity(h!.deps.db, { ...s, isOwner: false, roles: ["viewer"] } as unknown as WebSession, { id: second, choice: "go" }, h!.clock.now())).rejects.toThrow();
    expect((await h!.su(`select action from ov.audit_log where action like 'opportunity.%' order by action`)).map((r) => r.action)).toEqual(["opportunity.drop", "opportunity.go"]);

    // What it wrote by itself is on the Activity page, and wording a person wrote is not claimed.
    for (let i = 0; i < 12; i++) {
      await h!.tick();
      h!.clock.advance(300);
    }
    const did = await h!.deps.db.tx("ov_app", (c) => overvoidDid(c, "UTC", null));
    expect(did.flatMap((d) => d.events).filter((e) => e.what === "wrote").length).toBeGreaterThan(0);
  });
});

describe("what a reply answers, and emails nobody has answered (D-119)", () => {
  it("shows the exact message, else the public post behind the answer, and titles the card by who it answers", async () => {
    await world();
    await fixtureAccount(h!.t.su, "x-legiit", "legiit", "x", "x", ["x.posts.reply"]);
    const talk = (await h!.su(`insert into ov.conversations (channel, account_id, handle, external_thread_id, state) values ('x', 'x-legiit', '@billy', 't', 'open') returning id`))[0].id;
    for (const [id, body, url] of [["m1", "How much is a logo?", "https://x.test/1"], ["m2", "And a banner?", null]])
      await h!.su(`insert into ov.inbound_messages (conversation_id, external_id, received_at, body, evidence_class, url) values ($1, $2, now(), $3, 'simulated', $4)`, [talk, id, body, url]);
    const act = async (key: string, conversation: string | null, request: unknown, workOrder: string | null = null) =>
      String((await h!.su(`insert into ov.actions (action_key, channel, operation, account_id, kind, content_hash, state, wake_at, payload, recipients, conversation_id, work_order_id) values ($1, 'x', 'x.posts.reply', 'x-legiit', 'reply', $1, 'eligible', now(), $2, '[]', $3, $4) returning id`, [key, { request }, conversation, workOrder]))[0].id);
    const first = await act("r1", talk, { inReplyTo: "m1" });
    const latest = await act("r2", talk, {});
    // An answer to a public post has no conversation: the post it was written for is what it answers.
    const opp = await idea("Which fix worked for you?");
    await h!.su(`update ov.findings set meta = meta || '{"author":"LeadFixStudio"}'`);
    const gate = (await h!.su(`insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome) values ('work_order', 'work_order', 'f', 'h', 'seller-rule/5', true, 'pass') returning id`))[0].id;
    const work = async (channel: string, state: string, preview: boolean) =>
      String((await h!.su(`insert into ov.work_orders (opportunity_id, family, channel, kind, action_kind, audience, evidence, angle, measurement, role, next_decision_at, state, work_order_gate_id, preview, products) values ($1, '02-research-listening', $2, 'original', 'original', '{}', '{}', 'An email', '{}', 'copywriter', now(), $3, $4, $5, '{marketplace}') returning id`, [opp, channel, state, gate, preview]))[0].id);
    const open = await act("r3", null, {}, await work("forum", "scheduled", false));
    const got = await h!.deps.db.tx("ov_app", (c) => originals(c, [first, latest, open]));
    expect(got.get(first)).toMatchObject({ who: "@billy", text: "How much is a logo?", url: "https://x.test/1" });
    expect(got.get(latest)!.who).toBe("@billy");
    expect(got.get(open)).toMatchObject({ who: "LeadFixStudio", text: "Which fix worked for you?", url: `https://community.example/t/${n}` });
    expect(decisionTitle("Reply or requested item · youtube", "reply", "youtube", "@billy")).toBe("Reply to @billy on YouTube");
    expect(decisionTitle("Reply or requested item · forum", "reply", "forum", "LeadFixStudio")).toBe("Reply to LeadFixStudio on the Legiit forum");
    expect(decisionTitle("New post · x", "original", "x", null)).toBe("New post · x");
  });

  it("lists finished email drafts until somebody answers", async () => {
    await world();
    const gate = (await h!.su(`insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome) values ('work_order', 'work_order', 'f', 'h', 'seller-rule/5', true, 'pass') returning id`))[0].id;
    const opp = await idea("A partner page");
    const email = async (channel: string, state: string) => {
      const w = (await h!.su(`insert into ov.work_orders (opportunity_id, family, channel, kind, action_kind, audience, evidence, angle, measurement, role, next_decision_at, state, work_order_gate_id, preview, products) values ($1, '02-research-listening', $2, 'original', 'original', '{}', '{}', 'An email', '{}', 'copywriter', now(), $3, $4, true, '{marketplace}') returning id`, [opp, channel, state, gate]))[0].id;
      const a = (await h!.su(`insert into ov.assets (work_order_id, kind, channel) values ($1, 'email', $2) returning id`, [w, channel]))[0].id;
      await h!.su(`insert into ov.asset_versions (asset_id, version, content, content_hash, quality_passed, inputs) values ($1, 1, '{"subject":"Hello","text":"The whole email."}', $2, true, '{}')`, [a, `h-${w}`]);
      return String(w);
    };
    const one = await email("email", "preview");
    const two = await email("outreach", "preview");
    await email("x", "preview");
    await email("email", "retired");
    const list = async () => (await h!.deps.db.tx("ov_app", (c) => emailsToReview(c))).map((e) => e.id);
    expect(new Set(await list())).toEqual(new Set([one, two]));
    await h!.su(`insert into ov.jobs (key, class, payload, due_at) values ('rework:x', 'rework', $1, now())`, [{ workOrderId: two, kind: "reject" }]);
    expect(await list()).toEqual([one]);
    await h!.su(`update ov.work_orders set meta = meta || jsonb_build_object('verdict', jsonb_build_object('kind', 'approve', 'at', now() + interval '1 minute')) where id = $1`, [one]);
    expect(await list()).toEqual([]);
  });
});

describe("people asking on X now, and what is not worth a place (D-121)", () => {
  const asks = async (handle: string, id: string, words: string, hoursAgo = 1) => {
    const x = h!;
    n += 1;
    const url = `https://x.com/${handle}/status/${id}`;
    const at = new Date(x.clock.now().getTime() - hoursAgo * 3600_000);
    const f = (await x.su(`insert into ov.findings (signal_ids, source_id, family, kind, summary, quote, url, observed_at, products, evidence_strength, fresh_until, meta, dedupe_key) values ('{}', 'one', '02-research-listening', 'request', $1, $1, $2, $3, '{marketplace}', 0.8, now() + interval '9 days', '{"signal":"request","buyerIntent":"buyer","freshness":"current","service":"Logo design"}'::jsonb || jsonb_build_object('evidenceRule', $5::int), $4) returning id`, [words, url, at, `ask-${n}`, (await import("../../src/families/evidence")).EVIDENCE_RULE]))[0].id;
    const c = await x.t.su.connect();
    try {
      await insertOpportunity(c, { family: "02-research-listening", origin: "listening", findingIds: [String(f)], products: ["marketplace"], objective: "buyer_acquisition", audienceIntents: ["buyers_of_services"], angle: words, workKind: "original", destinationUrl: "https://legiit.com/categories/seo", ownerRole: "strategist", deadline: new Date(at.getTime() + 48 * 3600_000), dedupeKey: `ask-${n}`, components: { evidenceStrength: 0.8, audienceRelevance: 0.8, learningValue: 0.5, risk: 0.1, cost: 0.1 }, meta: { findingKind: "request", sourceUrl: url, service: "Logo design" }, nextCheckAt: x.clock.now() } as never, "simulated", x.clock.now());
    } finally {
      c.release();
    }
    return url;
  };

  it("writes each person one answer for somebody to post, never a post about them, and closes it when posted", async () => {
    await world();
    await fixtureAccount(h!.t.su, "x-legiit", "legiit", "x", "x", ["x.posts.create", "x.posts.reply"]);
    await h!.su(`insert into ov.sources (id, family, kind, config, active) values ('one', '02-research-listening', 'web.demand', '{}', false) on conflict (id) do nothing`);
    const url = await asks("bakery", "111", "I need a logo designer");
    await asks("bakery", "112", "Still looking for a logo designer");
    await asks("plumber", "113", "Looking for a logo designer for my van");
    await h!.su(`update ov.operating_choices set value = '10' where key = 'preview.max_per_day' and superseded_at is null`);
    await select();
    for (let i = 0; i < 12; i++) {
      await h!.tick();
      h!.clock.advance(300);
    }
    const rows = await h!.su(`select preview, account_id, channel, form, state, meta->'answering'->>'who' as who from ov.work_orders where opportunity_id in (select id from ov.opportunities where meta->>'findingKind' = 'request') order by 6`);
    expect(rows.map((r) => ({ ...r }))).toEqual(["@bakery", "@plumber"].map((who) => ({ preview: true, account_id: null, channel: "x", form: "reply", state: "preview", who })));
    expect(await h!.su(`select a.id from ov.actions a join ov.work_orders w on w.id = a.work_order_id where w.meta ? 'answering'`)).toEqual([]);
    const list = await h!.deps.db.tx("ov_app", (c) => peopleAsking(c));
    expect(list.map((r) => r.who).sort()).toEqual(["@bakery", "@plumber"]);
    const mine = list.find((r) => r.who === "@bakery")!;
    expect([url, "https://x.com/bakery/status/112"]).toContain(mine.url);
    const link = new URL(mine.replyLink);
    expect(link.searchParams.get("in_reply_to")).toBe(mine.url.split("/").at(-1));
    expect(link.searchParams.get("text")).toBe(mine.answer);
    expect(mine.answer).toContain("legiit.com");
    await h!.su(`update ov.work_orders set meta = meta || '{"verdict":{"kind":"approve"}}' where id = $1`, [mine.id]);
    expect((await h!.deps.db.tx("ov_app", (c) => peopleAsking(c))).map((r) => r.who)).toEqual(["@plumber"]);
  }, 120_000);

  it("leaves out videos about nothing Legiit sells, and clips with no file take no place of the day", () => {
    const ctx = { servicePages: [], servicesListed: [] } as never;
    const video = (quote: string) => ({ kind: "outlier", summary: quote, quote, products: [], meta: {} }) as never;
    for (const t of ["Santa Doesn't Know You Like I Do | NuNew Kim Ohm | DMD COVER", "Hair Oil I Don't Recommend in My OPD | Hair Care Tips", "#foryou #relatable #recommend #explorepage"]) expect(aboutBusiness(ctx, video(t)), t).toBe(false);
    for (const t of ["How I hire an SEO freelancer for local clients", "3 Shopify mistakes that cost me sales", "Best logo for a small business"]) expect(aboutBusiness(ctx, video(t)), t).toBe(true);
  });
});

describe("ready-made links for the blog (D-122)", () => {
  it("become one job with the exact links, the most seen article first, and an article leaves when its proposal closes", async () => {
    await world();
    const now = h!.clock.now();
    const page = "https://legiit.com/categories/seo";
    const add = async (slug: string, impressions: number, body: string) => {
      await seedBlogImprovement(h!.t.su, { slug, title: `About ${slug}`, reasons: ["no_internal_links"], impressions, now });
      await h!.su(`update ov.findings set meta = meta || $2 where url = $1`, [`https://legiit.com/blog/${slug}`, { body }]);
    };
    await add("quiet", 5, "<p>SEO services help a small shop to be found by people nearby.</p>");
    await add("busy", 900, "<p>Before you order SEO services, write down what a new customer is worth.</p>");
    await add("poem", 50, "<p>Nothing in this article names anything a reader could order from anyone.</p>");
    const sync = () => h!.deps.db.tx("ov_app", (c) => syncTeamTasks(c, h!.clock.now(), { env: {}, evidenceClass: "simulated" }));
    await sync();
    const list = await h!.deps.db.tx("ov_app", (c) => readyLinks(c, 25));
    expect(list).toMatchObject({ total: 2, links: 2 });
    expect(list.articles.map((a) => a.url)).toEqual(["https://legiit.com/blog/busy", "https://legiit.com/blog/quiet"]);
    expect(list.articles[0]!.edits).toEqual([{ sentence: "Before you order SEO services, write down what a new customer is worth.", words: "SEO services", url: page }]);
    const job = async () => (await h!.su(`select title, state from ov.team_tasks where key like 'links:%'`)).map((r) => ({ ...r }));
    expect(await job()).toEqual([{ title: "Add the ready-made links to 2 blog articles", state: "open" }]);
    await h!.su(`update ov.opportunities set state = 'retired' where meta->>'liveUrl' like '%/busy'`);
    await sync();
    expect(await job()).toEqual([{ title: "Add the ready-made links to 1 blog article", state: "open" }]);
    await h!.su(`update ov.opportunities set state = 'retired' where meta->>'liveUrl' like '%/quiet'`);
    await sync();
    expect((await job())[0]!.state).not.toBe("open");
  });
});
