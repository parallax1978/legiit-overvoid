/**
 * From a buyer's need to finished work without any earlier campaign, and private previews while no account is connected
 * (OD-13, OD-28; D-055): real demand is written, checked and reviewed in full, names no account, is refused by the
 * database as an action, counts as no delivery and teaches nothing; when an account is granted the same need is planned
 * again from the start and goes out by itself.
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { harness, fixtureAccount, type Harness } from "../support/harness";
import { simAdapters, simWorld } from "../support/sim-adapters";
import { coreHandlers } from "../../src/engine/handlers";
import { createModelDouble } from "../../packages/emulators/src/model-double";
import { destinationFor, planPreview, servicePageFor } from "../../src/families/kit";
import { familyById } from "../../src/families/registry";
import { needOf, SOCIAL_NEEDS } from "../../src/families/sources";
import { previews } from "../../src/web/dashboard/read";
import { insertOpportunity } from "../../src/engine/pipeline/discover";
import { EVIDENCE_RULE } from "../../src/families/evidence";
import type { FamilyContext, OpportunityRow } from "../../src/families/types";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const DEST = "https://legiit.com/categories/seo";
const start = async () => {
  const w = simWorld();
  h = await harness({ adapters: simAdapters(w), handlers: coreHandlers, model: createModelDouble(), certify: true });
  await h.su(`insert into ov.destinations (url, final_url, destination_class, destination_group, product, status, title, main_offer, last_rendered_at) values ($1, $1, 'buyer', 'legiit_com', 'marketplace', 'healthy', 'Hire SEO freelancers', 'SEO services', $2)`, [DEST, h.clock.now()]);
  return w;
};
let n = 0;
/** What the web reader records for one buyer's page, through the family's own path from finding to opportunity. */
async function need(service: string, quote: string, at = h!.clock.now()) {
  n++;
  const url = `https://community.example/t/need-${n}/${n}`;
  await h!.su(`insert into ov.sources (id, family, kind, config, active) values ('02-research-listening:web.demand', '02-research-listening', 'web.demand', '{}', false) on conflict (id) do nothing`);
  await h!.su(
    `insert into ov.findings (signal_ids, source_id, family, kind, summary, quote, url, observed_at, products, evidence_strength, fresh_until, meta, dedupe_key)
     values ('{}', '02-research-listening:web.demand', '02-research-listening', 'demand', $1, $2, $3, $4, '{marketplace}', 0.8, $5, $6, $7)`,
    [`A buyer needs help with ${service}`, quote, url, at, new Date(at.getTime() + 14 * 86400_000), { buyerIntent: "buyer", service, itemKind: "page", freshness: "current", evidenceRule: EVIDENCE_RULE }, `need-${n}`],
  );
  return url;
}
const run = async (cls: string) => h!.su(`insert into ov.jobs (key, class, payload, due_at) values ($1, $2, '{}', $3)`, [`now:${cls}:${h!.clock.now().toISOString()}`, cls, h!.clock.now()]);
const pulses = async (k: number, until?: () => Promise<boolean>) => {
  for (let i = 0; i < k; i++) {
    if (until && i % 12 === 0 && (await until())) return;
    await h!.tick();
    h!.clock.advance(300);
  }
};
/** An opportunity through the real intake (its seller gate included), as discovery makes one from the needs recorded so far. */
const scored = async (angle: string, meta: Record<string, unknown> = {}) => {
  const now = h!.clock.now();
  const ids = (await h!.su(`select id from ov.findings`)).map((r) => String(r.id));
  const key = `opp-${++n}`;
  const c = await h!.t.su.connect();
  try {
    expect(await insertOpportunity(c, { family: "02-research-listening", origin: ids.length ? "listening" : "calendar_roll", findingIds: ids, products: ["marketplace"], objective: "buyer_acquisition", audienceIntents: ["buyers_of_services"], angle, workKind: "original", destinationUrl: DEST, deadline: new Date(now.getTime() + 20 * 86400_000), nextCheckAt: now, ownerRole: "strategist", dedupeKey: key, components: { evidenceStrength: 0.8, audienceRelevance: 0.8, learningValue: 0.5, risk: 0.1, cost: 0.1 }, meta } as never, "simulated", now)).toBe("inserted");
  } finally {
    c.release();
  }
  return (await h!.su(`select id from ov.opportunities where dedupe_key = $1`, [key]))[0].id as string;
};

describe("private previews (D-055)", () => {
  it("writes the best needs in full while no account is connected, sends nothing, then plans the need again on a granted account", async () => {
    const w = await start();
    const url = await need("local seo", "We need to hire someone for local SEO for our dental clinic, who do you recommend?");
    const opp = await scored("Answer a buyer who needs local SEO for a dental clinic", { sourceUrl: url });
    await run("select");
    await pulses(12);
    const wo = (await h!.su(`select id, preview, state, account_id, channel, audience_gate_id from ov.work_orders`)) as any[];
    expect(wo).toMatchObject([{ preview: true, state: "preview", account_id: null, channel: "x" }]);
    expect(wo[0].audience_gate_id).not.toBeNull();
    expect((await h!.su(`select state from ov.opportunities where id = $1`, [opp]))[0].state).toBe("scored");
    const av = (await h!.su(`select v.id, v.content, v.quality_passed from ov.asset_versions v`)) as any[];
    expect(av.length).toBeGreaterThan(0);
    expect(av.at(-1).quality_passed).toBe(true);
    expect(await h!.su(`select count(*)::int n from ov.actions`)).toEqual([{ n: 0 }]);
    expect(w.writes).toEqual([]);
    expect(await h!.su(`select (select count(*) from ov.lesson_applications)::int + (select count(*) from ov.lesson_explorations)::int as n`)).toEqual([{ n: 0 }]);
    // The database itself refuses to turn it into something sendable, by any path.
    await expect(h!.su(`update ov.work_orders set preview = false where id = $1`, [wo[0].id])).rejects.toThrow(/private preview/);
    await expect(h!.su(`update ov.work_orders set account_id = 'x-legiit' where id = $1`, [wo[0].id])).rejects.toThrow();
    // What the team reads: the need in the buyer's words, its page, the text and what is missing.
    const seen = await h!.t.su.connect().then(async (c) => { try { return await previews(c); } finally { c.release(); } });
    expect(seen[0]).toMatchObject({ ready: true, channelName: "X", sourceUrl: url, missing: "No X account is connected and granted." });
    expect(seen[0]!.quote).toContain("local SEO for our dental clinic");
    expect(seen[0]!.text!.length).toBeGreaterThan(20);

    // The same need is not written a second time while nothing changed.
    await run("select");
    await pulses(6);
    expect((await h!.su(`select count(*)::int n from ov.work_orders`))[0].n).toBe(1);

    // An account is granted: the need is planned from the start, checked and sent once, and the preview stays as it was.
    await fixtureAccount(h!.t.su, "x-legiit", "legiit", "x", "simx", ["x.posts.create", "x.users.posts"]);
    await run("calibrate");
    await h!.su(`update ov.opportunities set next_check_at = $1 where id = $2`, [h!.clock.now(), opp]);
    await run("select");
    await pulses(600, async () => (await h!.su(`select count(*)::int n from ov.actions where state in ('verified', 'measured')`))[0].n > 0);
    await pulses(24);
    const live = (await h!.su(`select w.preview, a.state, a.asset_version_id from ov.work_orders w join ov.actions a on a.work_order_id = w.id`)) as any[];
    expect(live.length).toBe(1);
    expect(live[0].preview).toBe(false);
    expect(["verified", "measured"]).toContain(live[0].state);
    expect(live[0].asset_version_id).not.toBe(av.at(-1).id);
    expect(w.writes.filter((x) => x.op === "x.posts.create").length).toBe(1);
    expect((await h!.su(`select state from ov.work_orders where preview`)).map((r: any) => r.state)).toEqual(["preview"]);
    // Neither the preview's version nor its work order can be attached to an action.
    const row = (await h!.su(`select id from ov.actions`))[0] as any;
    await expect(h!.su(`update ov.actions set asset_version_id = $1 where id = $2`, [av.at(-1).id, row.id])).rejects.toThrow(/private preview can never be sent/);
    await expect(h!.su(`update ov.actions set work_order_id = $1 where id = $2`, [wo[0].id, row.id])).rejects.toThrow(/private preview can never be sent/);
  }, 120_000);

  it("keeps to the recorded daily ceiling, best first, and makes none without that record", async () => {
    await start();
    for (const s of ["wordpress speed", "link building", "logo design", "video editing", "email copy"]) await scored(`A buyer needs ${s} from a dependable provider`);
    await run("select");
    await pulses(20);
    expect((await h!.su(`select count(*)::int n from ov.work_orders where preview`))[0].n).toBe(3);
    // The two that found the day full are looked at again when its first place opens, not a day after they were passed over (D-122).
    const left = (await h!.su(`select o.next_check_at as at, (select min(created_at) from ov.work_orders where preview) as first from ov.opportunities o where o.state = 'scored' and o.angle like 'A buyer needs%' and not exists (select 1 from ov.work_orders w where w.opportunity_id = o.id)`)) as any[];
    expect(left.length).toBe(2);
    for (const x of left) expect(x.at.getTime()).toBeLessThanOrEqual(x.first.getTime() + 86400_000 + 1000);
    await h!.close();
    await start();
    await h!.su(`update ov.operating_choices set superseded_at = created_at where key = 'preview.max_per_day'`);
    await scored("A buyer needs a bookkeeper for a small shop");
    await run("select");
    await pulses(6);
    expect((await h!.su(`select count(*)::int n from ov.work_orders`))[0].n).toBe(0);
  }, 120_000);

  it("writes the first email to past customers with no mailing list and no permission, once, and sends nothing (D-106)", async () => {
    const w = await start();
    const start_ = "https://legiit.com/command-center/start";
    await h!.su(`insert into ov.destinations (url, final_url, destination_class, destination_group, product, status, title, main_offer, last_rendered_at) values ($1, $1, 'buyer', 'legiit_com', 'command_center', 'healthy', 'Command Center', 'Command Center free trial', $2)`, [start_, h!.clock.now()]);
    const emails = () => h!.su(`select w.id, w.state, w.preview, w.account_id, w.form, w.destination_url from ov.work_orders w where w.channel = 'email'`) as Promise<any[]>;
    await pulses(60, async () => (await emails()).some((x) => x.state === "preview"));
    expect(await emails()).toMatchObject([{ state: "preview", preview: true, account_id: null, form: "newsletter", destination_url: start_ }]);
    const seen = await h!.t.su.connect().then(async (c) => { try { return await previews(c); } finally { c.release(); } });
    expect(seen.find((p) => p.channel === "email")!.text!.length).toBeGreaterThan(20);
    // It is something to read, not a request for a permission, and it is written once.
    const opp = (await h!.su(`select state, decision from ov.opportunities where family = '14-email'`)) as any[];
    expect(opp.length).toBe(1);
    expect(opp[0].decision.needs).toBeUndefined();
    expect(opp[0].decision.reason).toMatch(/draft to read/);
    h!.clock.advance(10 * 86400);
    await pulses(30);
    expect((await emails()).length).toBe(1);
    expect(await h!.su(`select count(*)::int n from ov.actions where channel = 'email'`)).toEqual([{ n: 0 }]);
    expect(w.writes.filter((x) => x.op.startsWith("getresponse"))).toEqual([]);
  }, 120_000);

  it.each([["nobody"], ["list"], ["segment"]])("saves the finished email in GetResponse as a draft, once, and sends nothing, with who gets it chosen as: %s (D-113, D-115, D-116)", async (who) => {
    const w = await start();
    await h!.su(`insert into ov.destinations (url, final_url, destination_class, destination_group, product, status, title, main_offer, last_rendered_at) values ('https://legiit.com/command-center/start', 'https://legiit.com/command-center/start', 'buyer', 'legiit_com', 'command_center', 'healthy', 'Command Center', 'Start a free trial', ov.now()) on conflict do nothing`);
    await run("discovery_reconcile");
    const ready = async () => ((await h!.su(`select count(*)::int n from ov.work_orders where channel = 'email' and state = 'preview'`)) as any[])[0].n > 0;
    await pulses(60, ready);
    expect(await ready()).toBe(true);
    // Nothing is saved without the permission.
    await run("select");
    await pulses(2);
    expect(await h!.su(`select count(*)::int n from ov.actions where channel = 'email'`)).toEqual([{ n: 0 }]);
    await fixtureAccount(h!.t.su, "gr", "legiit", "email", "getresponse", ["getresponse.drafts.save"]);
    if (who !== "nobody") await h!.su(`insert into ov.audiences (id, name, kind, intents, seller_only, account_id, lists) values ('sellers', 'Sellers', 'list', '{existing_sellers}', true, 'gr', '{campaign:sell}'), ('customers', 'Customers', 'list', '{existing_customers}', false, 'gr', '{campaign:cust}')`);
    if (who === "segment") await h!.su(`insert into ov.audiences (id, name, kind, intents, seller_only, account_id, lists) values ('segment-lapsed', 'Lapsed customers', 'list', '{existing_customers}', false, 'gr', '{segment:LAPSED}')`);
    for (let i = 0; i < 3; i++) {
      await run("select");
      await pulses(3);
    }
    const acts = (await h!.su(`select a.operation, a.kind, a.state, a.payload->'request' as request, a.work_order_id from ov.actions a where a.channel = 'email' order by a.created_at`)) as any[];
    const first = acts[0];
    expect(first).toMatchObject({ operation: "getresponse.drafts.save", kind: "internal", state: "verified", work_order_id: null, request: who === "nobody" ? { choose: true } : who === "segment" ? { segmentId: "LAPSED" } : { campaignIds: ["cust"], segment: { name: expect.stringContaining("Customers, no click since ") } } });
    if (who !== "list") expect(Object.keys(first.request).sort()).toEqual([who === "nobody" ? "choose" : "segmentId", "subject", "text"].sort());
    expect(new Set(acts.map((a) => a.operation))).toEqual(new Set(["getresponse.drafts.save"]));
    expect(new Set(acts.map((a) => a.request.text)).size).toBe(acts.length);
    expect(w.writes.map((x) => x.op)).toEqual(acts.map(() => "getresponse.drafts.save"));
  }, 120_000);

  it("writes a first email to a site before any mailbox may send it, one per page, and sends nothing (D-107)", async () => {
    const w = await start();
    const page = "https://example-agency.com/freelance-platforms";
    const raise = async (family: string, key: string) => {
      const now = h!.clock.now();
      const c = await h!.t.su.connect();
      try {
        expect(await insertOpportunity(c, { family, origin: "prospects", findingIds: [], products: ["marketplace"], objective: "buyer_acquisition", audienceIntents: ["buyers_of_services"], angle: "Freelance platforms compared mentions Legiit without a link", workKind: "cold_outreach", destinationUrl: DEST, mentionTarget: page, deadline: new Date(now.getTime() + 20 * 86400_000), nextCheckAt: now, ownerRole: "strategist", dedupeKey: key, components: { evidenceStrength: 0.8, audienceRelevance: 0.8, learningValue: 0.5, risk: 0.1, cost: 0.1 }, meta: { contact: "editor@example-agency.com", pageUrl: page, eligibility: { status: "eligible" }, sequenceKind: "cold_outreach" } } as never, "simulated", now)).toBe("inserted");
      } finally {
        c.release();
      }
    };
    await raise("15-outreach", "o-1");
    await raise("16-digital-pr", "o-2");
    const drafts = () => h!.su(`select w.state, w.preview, w.account_id, w.form, w.meta->'recipients' as recipients, w.meta->'blocked' as blocked from ov.work_orders w where w.channel = 'outreach'`) as Promise<any[]>;
    await run("select");
    await pulses(20);
    expect(await drafts()).toMatchObject([{ state: "preview", preview: true, account_id: null, form: "email", recipients: [] }]);
    const seen = await h!.t.su.connect().then(async (c) => { try { return await previews(c); } finally { c.release(); } });
    expect(seen.find((p) => p.channel === "outreach")).toMatchObject({ ready: true, sourceUrl: page });
    await h!.su(`update ov.opportunities set next_check_at = $1`, [h!.clock.now()]);
    await run("select");
    await pulses(12);
    expect((await drafts()).length).toBe(1);
    expect(await h!.su(`select count(*)::int n from ov.actions where channel = 'outreach'`)).toEqual([{ n: 0 }]);
    expect(w.writes.filter((x) => x.op.startsWith("gmail"))).toEqual([]);
  }, 120_000);

  it("builds the free calculator as a private page before the site may publish it (D-107)", async () => {
    const w = await start();
    for (const [k, label, unit, amount] of [["link_building", "Link building", "per link", 25], ["seo_audit", "SEO audit", "per audit", 150]] as const)
      await h!.su(`insert into ov.facts (key, value, status, sources, verified_at) values ($1, $2, 'verified', $3, $4)`, [`price:seo:${k}`, { label, unit, amount, currency: "USD" }, JSON.stringify([{ url: DEST, readAt: "2026-12-19" }]), h!.clock.now()]);
    const now = h!.clock.now();
    const c = await h!.t.su.connect();
    try {
      expect(await insertOpportunity(c, { family: "07-free-tools", origin: "questions", findingIds: [], products: ["marketplace"], objective: "buyer_acquisition", audienceIntents: ["buyers_of_services"], angle: "SEO outsourcing cost calculator for buyers", workKind: "original", channel: "overvoid_site", destinationUrl: DEST, deadline: new Date(now.getTime() + 20 * 86400_000), nextCheckAt: now, ownerRole: "strategist", dedupeKey: "tool-1", components: { evidenceStrength: 0.8, audienceRelevance: 0.8, learningValue: 0.5, risk: 0.1, cost: 0.1 }, meta: {} } as never, "simulated", now)).toBe("inserted");
    } finally {
      c.release();
    }
    await run("select");
    await pulses(20);
    const made = (await h!.su(`select w.state, w.preview, w.account_id, w.form, w.meta->'request'->'site'->>'kind' as kind, w.meta->'blocked' as blocked from ov.work_orders w where w.channel = 'overvoid_site'`)) as any[];
    expect(made).toMatchObject([{ state: "preview", preview: true, account_id: null, form: "landing_page", kind: "tool" }]);
    expect(await h!.su(`select count(*)::int n from ov.actions where channel = 'overvoid_site'`)).toEqual([{ n: 0 }]);
    expect(w.writes.filter((x) => x.op.startsWith("site."))).toEqual([]);
  }, 120_000);

  it("writes an article from a search buyers make and Legiit does not win (D-109)", async () => {
    await start();
    await h!.su(`insert into ov.facts (key, value, status, sources) values ('category:guest-posts', $1, 'verified', '[]')`, [{ name: "guest posts", url: "https://legiit.com/categories/seo/guest-posts", level: "subcategory" }]);
    await h!.su(`insert into ov.sources (id, family, kind, config, active) values ('04-seo:gsc.pages:t', '04-seo', 'gsc.pages', '{}', false)`);
    for (const [i, [q, shown]] of ([["guest post service", 900], ["buy guest posts", 400], ["guest post jobs", 5000]] as const).entries())
      await h!.su(`insert into ov.signals (source_id, external_id, observed_at, payload, hash, evidence_class, extraction) values ('04-seo:gsc.pages:t', $1, $2, $3, $1, 'simulated', 'done')`, [`d${i}`, h!.clock.now(), { kind: "search_demand", text: q, url: "https://legiit.com/", metrics: { impressions: shown, clicks: 0, position: 24 } }]);
    await h!.su(`insert into ov.sources (id, family, kind, config, active, next_run_at) values ('06-editorial:editorial.gaps', '06-editorial', 'editorial.gaps', '{}', true, $1) on conflict (id) do update set active = true, next_run_at = $1`, [h!.clock.now()]);
    const made = () => h!.su(`select w.channel, w.form, w.state, w.preview, w.account_id, o.angle, o.family from ov.work_orders w join ov.opportunities o on o.id = w.opportunity_id where o.family = '06-editorial'`);
    await pulses(60, async () => (await made())[0]?.state === "preview");
    const rows = await made();
    expect(rows).toEqual([{ channel: "legiit_blog", form: "article", state: "preview", preview: true, account_id: null, angle: "Article: guest post service", family: "06-editorial" }]);
    expect(await h!.su(`select 1 from ov.actions`)).toEqual([]);
  }, 60_000);

  it("makes up to ten a day once the owner's raise is applied, and the raise changes nothing else (D-111)", async () => {
    await start();
    const sql = readFileSync(new URL("../../supabase/migrations/0065_ten_drafts_a_day.sql", import.meta.url), "utf8");
    const others = () => h!.su(`select id, value, superseded_at from ov.operating_choices where key <> 'preview.max_per_day' order by id`);
    const before = await others();
    await h!.su(sql);
    await h!.su(sql);
    expect(await h!.su(`select version, value, superseded_at is null as current from ov.operating_choices where key = 'preview.max_per_day' order by version`)).toEqual([{ version: 1, value: 3, current: false }, { version: 2, value: 10, current: true }]);
    expect(await others()).toEqual(before);
    for (const s of ["wordpress speed", "link building", "logo design", "video editing", "email copy"]) await scored(`A buyer needs ${s} from a dependable provider`);
    await run("select");
    await pulses(20);
    expect((await h!.su(`select count(*)::int n from ov.work_orders where preview`))[0].n).toBe(5);
  }, 120_000);

  it("gives every channel its own places for the day: a full one never holds another back (D-123, replaces D-110)", async () => {
    await start();
    for (const s of ["wordpress speed", "link building", "logo design", "video editing", "email copy"]) await scored(`A buyer needs ${s} from a dependable provider`);
    // One article idea that ranks below all five posts.
    await h!.su(`insert into ov.findings (signal_ids, family, kind, summary, quote, url, observed_at, products, evidence_strength, meta, dedupe_key) values ('{}', '06-editorial', 'content_gap', 'Buyers search Google for "guest post service"', 'q', 'https://legiit.com/categories/seo', $1, '{marketplace}', 0.6, $2, 'gap-1')`, [h!.clock.now(), { topic: "guest post service", buyerIntent: "buyer" }]);
    const fam = familyById("06-editorial")!;
    const row = (await h!.su(`select * from ov.findings where dedupe_key = 'gap-1'`))[0] as any;
    const [d] = fam.fromFindings({ now: h!.clock.now(), granted: [], destinations: [{ url: DEST, product: "marketplace", group: "legiit_com", status: "healthy", destinationClass: "buyer", title: "SEO" }] } as FamilyContext, [row]);
    await h!.deps.db.tx("ov_app", (c) => insertOpportunity(c, d!, "simulated", h!.clock.now()));
    await run("score");
    await pulses(4);
    await run("select");
    await pulses(20);
    const channels = ((await h!.su(`select channel from ov.work_orders where preview`)) as any[]).map((r) => r.channel).sort();
    expect(channels).toEqual(["legiit_blog", "x", "x", "x"]);
  }, 120_000);

  it("previews only original Legiit work with a healthy page: never a reply, an outreach message, a change or a personal identity", () => {
    const ctx: FamilyContext = { now: new Date(), granted: [], destinations: [{ url: DEST, product: "marketplace", group: "legiit_com", status: "healthy", destinationClass: "buyer", title: "SEO" }] };
    const opp = { id: "1", family: "02-research-listening", origin: "listening", products: ["marketplace"], objective: "buyer_acquisition", audience_intents: ["buyers_of_services"], angle: "a", channel: null, account_id: null, destination_url: DEST, mention_target: null, locale: null, deadline: null, work_kind: "original", meta: {}, evidence_class: "simulated" } as unknown as OpportunityRow;
    const plan = familyById("02-research-listening")!.plan;
    expect(planPreview(plan, ctx, opp)).toMatchObject({ channel: "x", accountId: null, actionKind: "original", destinationUrl: DEST });
    for (const o of [{ ...opp, work_kind: "reply" }, { ...opp, work_kind: "cold_outreach" }, { ...opp, work_kind: "modify_published" }, { ...opp, meta: { identity: "chris_personal" } }]) expect(planPreview(plan, ctx, o as OpportunityRow)).toBeNull();
    expect(planPreview(plan, { ...ctx, destinations: [] }, { ...opp, destination_url: null, meta: { awaitingDestination: ["marketplace"] } } as unknown as OpportunityRow)).toBeNull();
  });
});

describe("demand reaches original posts without an earlier campaign (family 09)", () => {
  it("two buyers asking for the same service become one post; one buyer, or a seller's offer, does not", async () => {
    await start();
    await need("wordpress maintenance", "I need someone to maintain my WordPress site every month.");
    await need("logo design", "Looking for a designer for our logo.");
    const c = await h!.t.su.connect();
    try {
      expect(await SOCIAL_NEEDS.compute!(c, { id: "s", config: {} } as never, h!.clock.now(), {} as never)).toEqual([]);
      await need("WordPress maintenance", "Who can take over WordPress maintenance for our shop?");
      await need("logo design", "I am a freelance designer, how do I start selling logo design and get my first clients on Legiit?");
      const out = await SOCIAL_NEEDS.compute!(c, { id: "s", config: {} } as never, h!.clock.now(), {} as never);
      expect(out.map((f) => f.kind)).toEqual(["recurring_need"]);
      expect(out[0]!.meta).toMatchObject({ service: "wordpress maintenance", buyerIntent: "buyer" });
      expect((out[0]!.meta!.sources as string[]).length).toBe(2);
      // The public angle claims nothing about how many asked or when.
      expect(out[0]!.summary).toBe("What to settle before hiring someone for wordpress maintenance");
      const ctx: FamilyContext = { now: h!.clock.now(), granted: [{ accountId: "b", identity: "legiit", channel: "bluesky", operation: "bluesky.posts.create", status: "verified_live" }], destinations: [{ url: DEST, product: "marketplace", group: "legiit_com", status: "healthy", destinationClass: "buyer", title: "SEO" }] };
      const fam = familyById("09-organic-social")!;
      const opps = fam.fromFindings(ctx, [{ id: "00000000-0000-0000-0000-000000000001", kind: out[0]!.kind, summary: out[0]!.summary, quote: out[0]!.quote, url: out[0]!.url, observed_at: out[0]!.observedAt, products: out[0]!.products, evidence_strength: out[0]!.evidenceStrength, meta: out[0]!.meta ?? {}, fresh_until: null } as never]);
      expect(opps[0]).toMatchObject({ family: "09-organic-social", workKind: "original", destinationUrl: DEST });
      const drafts = fam.plan(ctx, { ...opps[0]!, id: "1", audience_intents: opps[0]!.audienceIntents, destination_url: opps[0]!.destinationUrl, account_id: null, mention_target: null, work_kind: "original", meta: opps[0]!.meta ?? {}, evidence_class: "simulated" } as never);
      expect(drafts).toMatchObject([{ accountId: "b", channel: "bluesky", actionKind: "original" }]);
    } finally {
      c.release();
    }
  });
});

describe("one need is raised once, with what was really asked for (family 09)", () => {
  it("comes back only after 30 days and only when at least two buyers asked since", async () => {
    await start();
    const c = await h!.t.su.connect();
    const compute = () => SOCIAL_NEEDS.compute!(c, { id: "s", config: {} } as never, h!.clock.now(), {} as never);
    const record = async () => {
      const out = await compute();
      for (const f of out) await h!.su(`insert into ov.findings (signal_ids, source_id, family, kind, summary, quote, url, observed_at, products, evidence_strength, fresh_until, meta, dedupe_key) values ('{}', '02-research-listening:web.demand', '09-organic-social', $1, $2, $3, $4, $5, '{marketplace}', 0.9, $5, $6, $7)`, [f.kind, f.summary, f.quote, f.url, f.observedAt, f.meta, f.dedupeKey]);
      return out.map((f) => f.meta!.need);
    };
    try {
      await need("bookkeeping", "Can anyone recommend a bookkeeper for a small shop?");
      await need("bookkeeping", "We need to hire bookkeeping help before the tax year ends.");
      expect(await record()).toEqual(["service:bookkeeping"]);
      // The turn of a month changes nothing: the same two buyers never make a second post.
      h!.clock.advance(9 * 86400);
      expect(await record()).toEqual([]);
      await need("bookkeeping", "Who does bookkeeping for restaurants?");
      expect(await record()).toEqual([]);
      // Thirty-one days on, one buyer asked inside the window: not a need. A second one makes it one again.
      h!.clock.advance(22 * 86400);
      expect(await record()).toEqual([]);
      await need("bookkeeping", "Looking for bookkeeping help with invoices.");
      expect(await record()).toEqual(["service:bookkeeping"]);
    } finally {
      c.release();
    }
  });

  it("an agency that wants software is not told how to hire for a service its text mentions", () => {
    const row = (products: string[], service: string | null) => ({ products, quote: "", summary: "", meta: { service } }) as never;
    expect(needOf(row(["command_center"], "web design"))).toMatchObject({ key: "agency_software", service: null });
    expect(needOf(row(["legiit_leads"], "seo"))).toMatchObject({ key: "leads", service: null });
    expect(needOf(row(["marketplace"], "Web Design"))).toMatchObject({ key: "service:web design", angle: "What to settle before hiring someone for web design" });
    expect(needOf(row(["marketplace"], null))).toBeNull();
  });
});

describe("a buyer who names a service is sent to that service's page", () => {
  const pages = { servicePages: [{ name: "seo", url: "/seo", level: "category" }, { name: "local seo", url: "/seo/local-seo", level: "subcategory" }, { name: "logo design", url: "/design/logo-design", level: "subcategory" }, { name: "design", url: "/design", level: "category" }, { name: "writing", url: "/writing", level: "category" }] };
  it("takes the most specific category whose every word was asked for, else none", () => {
    expect(servicePageFor(pages, "local SEO for a dental clinic")).toBe("/seo/local-seo");
    expect(servicePageFor(pages, "Shopify SEO freelancer")).toBe("/seo");
    expect(servicePageFor(pages, "logo designer")).toBe("/design/logo-design");
    expect(servicePageFor(pages, "blog writer")).toBe("/writing");
    expect(servicePageFor(pages, "wedding photography")).toBeNull();
    expect(servicePageFor(pages, null)).toBeNull();
  });
  it("without a page of its own, links the product's page and never another service's category", () => {
    const at = (url: string, title: string) => ({ url, product: "marketplace", group: "legiit_com", status: "healthy", destinationClass: "buyer", title });
    const ctx = (d: unknown[]) => ({ now: new Date(), granted: [], destinations: d, ...pages }) as unknown as FamilyContext;
    const seo = at("/seo", "SEO services"), general = at("/marketplace", "Marketplace");
    expect(destinationFor(ctx([seo, general]), ["marketplace"], "wedding photography")).toBe("/marketplace");
    expect(destinationFor(ctx([seo, general]), ["marketplace"], null)).toBe("/marketplace");
    expect(destinationFor(ctx([seo]), ["marketplace"], "wedding photography")).toBeNull();
    expect(destinationFor(ctx([seo, general]), ["marketplace"], "seo")).toBe("/seo");
  });
});
