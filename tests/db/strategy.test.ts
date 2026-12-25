/**
 * The marketing strategy job: written from records only, rewritten only when something it rests on changed, and made
 * to matter (its research questions are searched, its needs become assignments, its campaign seeds become campaigns).
 * The deterministic model double stands in for the model throughout.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createModelDouble, RESPONDERS } from "@overvoid/emulators";
import { fixtureAccount, harness, type Harness } from "../support/harness";
import { buyerSays, FACTS, runNow, runQueued, seedBuyers, seedKnowledge } from "../support/strategy-world";
import { coreHandlers } from "../../src/engine/handlers";
import { syncSources } from "../../src/engine/pipeline/sources-sync";
import { requestStrategy } from "../../src/engine/pipeline/strategy";
import { EVIDENCE_RULE } from "../../src/families/evidence";
import { LANES, OPEN_COMMUNITIES } from "../../src/families/search-plan";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

type Answer = (input: any) => any;
/** A harness whose model is the double, certified; `seen` collects what the marketing lead was given. */
async function boot(opts: { cmo?: Answer; model?: null; certify?: boolean } = {}) {
  const seen: any[] = [];
  const model = opts.model === null ? null : createModelDouble({ overrides: { cmo: (i: any) => (seen.push(i), (opts.cmo ?? RESPONDERS.cmo!)(i)) } });
  h = await harness({ adapters: [], handlers: coreHandlers, model, certify: opts.certify ?? true });
  return { h, model, seen };
}
const strategies = () => h!.su<Record<string, any>>(`select * from ov.strategies order by version`);
const calls = (model: { calls: number } | null) => model?.calls ?? 0;

/** Verified facts, healthy pages, four marketplace buyers and two for Command Center. */
async function world() {
  await seedKnowledge(h!);
  return seedBuyers(h!);
}

describe("the marketing strategy", () => {
  it("is written from the facts and buyer statements on record, and is stored with what every id stood for", async () => {
    const { model, seen } = await boot();
    const ids = await world();
    const ran = await runNow(h!, "strategy");
    expect(ran.state).toBe("succeeded");
    expect(ran.result).toMatchObject({ version: 1, trigger: "first", campaigns: ["marketplace-buyers", "command_center-buyers"] });
    expect(calls(model)).toBe(1);

    // What the marketing lead was given: records only.
    const given = seen[0];
    expect(given.today).toBe("2027-01-04");
    expect(given.priorities).toMatch(/Legiit marketplace and Legiit Command Center are the primary priorities/);
    expect(given.priorities).toMatch(/Legiit Leads is a distant third/);
    expect(given.priorities).toMatch(/never recruits freelancers or sellers/);
    expect(given.products.map((p: any) => [p.id, p.priority])).toEqual([["marketplace", "primary"], ["command_center", "primary"], ["legiit_leads", "distant_third"]]);
    const cc = given.products[1];
    expect(cc.facts.map((f: any) => f.statement)).toEqual(["Command Center reads a business's website and recommends what to do next.", "Command Center is free to try for 7 days."]);
    expect(cc.destinations).toEqual(["https://legiit.com/command-center/start"]);
    expect(given.evidence).toHaveLength(6);
    expect(given.evidence.find((e: any) => e.product === "command_center")).toMatchObject({ signal: "problem", speaker: "a business owner doing everything alone", wants: "to be told the next step" });
    expect(given.search).toEqual([]);
    // Nothing has gone out and nothing is measured: said so, never as zero visits.
    expect(given.results).toMatchObject({ published: 0, attributedVisits: null });
    expect(given.results.note).toMatch(/Visits are not measured yet/);
    expect(given.results.note).toMatch(/Buyer statements on record: Legiit marketplace 4, Legiit Command Center 2/);
    expect(given.channels.find((c: any) => c.channel === "legiit_blog").state).toBe("needs_developer");
    expect(given.previous).toBeNull();

    const [s] = await strategies();
    expect(s).toMatchObject({ version: 1, reason: "First strategy: none existed yet.", evidence_class: "simulated" });
    expect(s!.input_hash).toMatch(/^[0-9a-f]{64}$/);
    expect((await h!.su(`select role_id from ov.role_runs where id = $1`, [s!.role_run_id]))[0]).toMatchObject({ role_id: "cmo" });
    // Every id the strategy cites can be followed back to a record.
    const inputs = s!.inputs;
    expect(inputs.trigger).toBe("first");
    expect(inputs.evidenceAvailable).toEqual({ marketplace: 4, command_center: 2 });
    const findingOf = Object.fromEntries(inputs.evidence.map((e: any) => [e.id, e.findingId]));
    const theme = s!.body.themes.find((t: any) => t.product === "command_center");
    expect(theme.evidenceIds.map((id: string) => findingOf[id]).sort()).toEqual([...ids.command_center!].sort());
    expect(inputs.facts.find((f: any) => f.key === "claim.command-center")).toMatchObject({ product: "command_center", source: "https://cc.legiit.com/" });
    expect(s!.body.positioning.find((p: any) => p.product === "command_center").factIds.every((id: string) => inputs.facts.some((f: any) => f.id === id && f.product === "command_center"))).toBe(true);
  });

  it("a fact read on a product's own site belongs to that product, also where its words do not name it", async () => {
    const { seen } = await boot();
    // Recorded by a person from two pages, under keys made from the sentences (no product in the key or in the words).
    await seedKnowledge(h!, [
      ...FACTS,
      { key: "claim.the-business-plan-is-free-for-seven-days", statement: "The Business plan is free for seven days.", url: "https://cc.legiit.com/" },
      { key: "claim.every-order-shows-its-price-first", statement: "Every order shows its price first.", url: "https://legiit.com/about" },
    ]);
    await seedBuyers(h!);
    expect((await runNow(h!, "strategy")).result).toMatchObject({ version: 1 });
    const facts = (id: string) => seen[0].products.find((p: any) => p.id === id).facts.map((f: any) => f.statement);
    expect(facts("command_center")).toContain("The Business plan is free for seven days.");
    expect(facts("marketplace")).not.toContain("The Business plan is free for seven days.");
    expect(facts("marketplace")).toContain("Every order shows its price first.");
    const [s] = await strategies();
    expect(s!.inputs.facts.find((f: any) => f.key === "claim.the-business-plan-is-free-for-seven-days")).toMatchObject({ product: "command_center", source: "https://cc.legiit.com/" });
  });

  it("one product's volume does not crowd another's evidence out", async () => {
    const { seen } = await boot();
    await seedKnowledge(h!);
    // Command Center's two buyers spoke first; then seventy marketplace buyers, all more recent.
    const old = new Date(h!.clock.now().getTime() - 20 * 86400_000);
    const cc = [await buyerSays(h!, "command_center", "I do not know what to fix first on my website.", { at: old }), await buyerSays(h!, "command_center", "Tired of juggling five AI tools to plan my marketing.", { at: old })];
    for (let i = 0; i < 70; i++) await buyerSays(h!, "marketplace", `Looking to hire help for task number ${i} in our shop.`);
    expect((await runNow(h!, "strategy")).result).toMatchObject({ version: 1 });
    const given = seen[0];
    expect(given.evidence).toHaveLength(60);
    expect(given.evidence.filter((e: any) => e.product === "command_center")).toHaveLength(2);
    const [s] = await strategies();
    expect(s!.inputs.evidence.filter((e: any) => cc.includes(e.findingId))).toHaveLength(2);
    // The count on record is the whole count, not the part shown.
    expect(s!.inputs.evidenceAvailable).toEqual({ marketplace: 70, command_center: 2 });
  });

  it("reads only what a person said: what Overvoid worked out from its own records is never a buyer statement, and never new evidence", async () => {
    const { model, seen } = await boot();
    await seedKnowledge(h!);
    // Findings made by code. Each is marked "for buyers", which says whom the work is for, not who spoke.
    let n = 0;
    const computed = async (source: string, kind: string, summary: string, quote: string) => {
      const [family, sourceKind] = source.split(":") as [string, string];
      await h!.su(`insert into ov.sources (id, family, kind, config, active) values ($1, $2, $3, '{}', false) on conflict (id) do nothing`, [source, family, sourceKind]);
      await h!.su(
        `insert into ov.findings (signal_ids, source_id, family, kind, summary, quote, url, observed_at, products, evidence_strength, meta, dedupe_key, created_at)
         values ('{}', $1, $2, $3, $4, $5, $6, $7, '{marketplace}', 0.9, '{"buyerIntent": "buyer"}', $8, $7)`,
        [source, family, kind, summary, quote, `https://records.example/${++n}`, h!.clock.now(), `computed-${n}`],
      );
    };
    const own = async () => {
      await computed("09-organic-social:derivatives", "new_long_form", "New video: how to hire an SEO freelancer your clients will trust", "How to hire an SEO freelancer your clients will trust");
      await computed("01-virtual-cmo:results.review", "result_above_baseline", "Worked on x: hiring a designer", "Three things to settle before you hire a designer.");
      await computed("19-creators:youtube.creators", "creator_candidate", "A channel for shop owners", "Weekly videos for people who run a shop.");
    };
    await own();
    // With nothing a person said, there is nothing to build on, whatever is marked for buyers.
    expect((await runNow(h!, "strategy")).result).toEqual({ skipped: "no statement from a prospective buyer is on record yet, so there is nothing to build a strategy on" });
    expect(calls(model)).toBe(0);

    const said = await seedBuyers(h!);
    // A need two of those buyers voiced, as family 09 records it: it repeats the first one's words under today's date.
    await computed("09-organic-social:social.needs", "recurring_need", "What to settle before hiring someone for seo", "Looking to hire an SEO person for a dental practice.");
    expect((await runNow(h!, "strategy")).result).toMatchObject({ version: 1 });
    const spoken = [...said.marketplace, ...said.command_center].sort();
    expect(seen[0].evidence).toHaveLength(6);
    const [s] = await strategies();
    expect(s!.inputs.evidence.map((e: any) => e.findingId).sort()).toEqual(spoken);
    expect(s!.inputs.evidenceAvailable).toEqual({ marketplace: 4, command_center: 2 });
    expect(JSON.stringify(seen[0].evidence)).not.toMatch(/clients will trust|settle before you hire|run a shop/);

    // Any number of such findings later is not new evidence: the strategy stands and no model is asked.
    h!.clock.advance(3600);
    for (let i = 0; i < 4; i++) await own();
    expect((await runNow(h!, "strategy")).result).toEqual({ skipped: "unchanged" });
    expect(calls(model)).toBe(1);
  });

  it("is never written from nothing: no verified fact, or no buyer statement, ends with the reason and calls no model", async () => {
    const { model } = await boot();
    await buyerSays(h!, "marketplace", "We need to hire a writer for our shop.");
    expect((await runNow(h!, "strategy")).result).toEqual({ skipped: "no product has a verified fact yet, so there is nothing true to say about one" });
    await h!.su(`delete from ov.findings`);
    await seedKnowledge(h!);
    // Somebody offering their own services is not a buyer, and a withdrawn statement does not stand.
    await buyerSays(h!, "marketplace", "I build websites, message me for rates.", { intent: "not_buyer" });
    await buyerSays(h!, "marketplace", "We wanted a designer last year.", { meta: { withdrawn: { at: "2027-01-01", why: "the page no longer shows it" } } });
    expect((await runNow(h!, "strategy")).result).toEqual({ skipped: "no statement from a prospective buyer is on record yet, so there is nothing to build a strategy on" });
    expect(calls(model)).toBe(0);
    expect(await strategies()).toHaveLength(0);
  });

  it("waits while earlier findings are being read again, calls no model meanwhile, and never shows the lead a finding that still waits", async () => {
    const { model, seen } = await boot();
    const ids = await world();
    // Two findings kept from public pages under an earlier evidence rule: an employer's hiring post kept as demand,
    // and one that will stand. Neither has been read again yet.
    const hiring = await buyerSays(h!, "marketplace", "We are hiring a full-time SEO manager, send your CV.", { signal: null, meta: { evidenceRule: EVIDENCE_RULE - 1 } });
    const stands = await buyerSays(h!, "command_center", "Is there one place that tells me what my shop should work on next?", { signal: null, meta: { evidenceRule: EVIDENCE_RULE - 1, itemKind: "page" } });
    // A statement read from a source that reads no public page is not waiting for anything.
    const fromApi = await buyerSays(h!, "marketplace", "Looking for someone to edit our podcast every week.", { meta: { evidenceRule: null } });
    await h!.su(`insert into ov.sources (id, family, kind, config, active) values ('02-research-listening:x.search', '02-research-listening', 'x.search', '{}', false) on conflict (id) do nothing`);
    await h!.su(`update ov.findings set source_id = '02-research-listening:x.search' where id = $1`, [fromApi]);
    // A finding no reader can be named for waits for nothing either, and is nobody's statement (discovery never stores one).
    const unsourced = await buyerSays(h!, "marketplace", "Who can fix our checkout page this week?", { meta: { evidenceRule: null } });
    await h!.su(`update ov.findings set source_id = null where id = $1`, [unsourced]);

    // The scheduled run waits, in plain words, and wakes by itself. It asks nobody, stores nothing, records no problem.
    const waiting = await runNow(h!, "strategy");
    expect(waiting).toMatchObject({ state: "deferred", result: null, defer_reason: "2 earlier findings are being read again under the current evidence rule; the strategy is written when that reading is complete" });
    // It looks again a few pulses later, long before the next scheduled run.
    const wake = (await h!.su<{ wake_condition: string; due_at: Date }>(`select wake_condition, due_at from ov.jobs where id = $1`, [waiting.id]))[0]!;
    expect(wake.wake_condition).toBe("evidence");
    const waitSeconds = (wake.due_at.getTime() - h!.clock.now().getTime()) / 1000;
    expect(waitSeconds).toBeGreaterThan(0);
    expect(waitSeconds).toBeLessThanOrEqual(3600);
    expect(calls(model)).toBe(0);
    expect(await strategies()).toHaveLength(0);
    expect(await h!.su(`select 1 from ov.exceptions`)).toHaveLength(0);
    // The next scheduled run does not pile up behind it.
    h!.clock.advance(6 * 3600);
    expect((await runNow(h!, "strategy")).result).toEqual({ skipped: "another strategy run is already waiting" });
    // Woken, the same job finds the reading unfinished and waits again.
    expect((await runQueued(h!, "strategy")).map((r) => [r.id, r.state])).toEqual([[waiting.id, "deferred"]]);
    expect(calls(model)).toBe(0);

    // The reading withdraws the hiring post and keeps the other. One still waits: so does the job.
    await h!.su(`update ov.findings set evidence_strength = 0, meta = meta || $2 where id = $1`, [hiring, { withdrawn: { reason: "a job advertisement is not a request to buy", rule: EVIDENCE_RULE } }]);
    h!.clock.advance(4 * 300);
    expect((await runQueued(h!, "strategy")).map((r) => [r.state, r.defer_reason])).toEqual([["deferred", "1 earlier finding is being read again under the current evidence rule; the strategy is written when that reading is complete"]]);
    expect(calls(model)).toBe(0);
    await h!.su(`update ov.findings set meta = meta || $2 where id = $1`, [stands, { evidenceRule: EVIDENCE_RULE, signal: "question", who: "a shop owner", wants: "one place that says what to work on" }]);

    // None waits any more: the same job, woken, carries on and writes the strategy from what stands.
    expect(await runQueued(h!, "strategy")).toEqual([]);
    h!.clock.advance(4 * 300);
    const woken = await runQueued(h!, "strategy");
    expect(woken.map((r) => [r.id, r.state])).toEqual([[waiting.id, "succeeded"]]);
    expect(woken[0]!.result).toMatchObject({ version: 1, trigger: "first" });
    expect(calls(model)).toBe(1);
    expect(await h!.su(`select 1 from ov.exceptions`)).toHaveLength(0);
    const stored = (await strategies())[0]!;
    const shown = stored.inputs.evidence.map((e: any) => e.findingId);
    expect(shown).toHaveLength(8);
    expect(shown).toEqual(expect.arrayContaining([...ids.marketplace, ...ids.command_center, stands, fromApi]));
    expect(shown).not.toContain(hiring);
    expect(shown).not.toContain(unsourced);
    expect(seen[0].evidence.some((e: any) => /hiring a full-time SEO manager/.test(e.quote))).toBe(false);
  });

  it("the owner's own request still runs while findings are being read again, on what stands only", async () => {
    const { model, seen } = await boot();
    const ids = await world();
    const waitingOne = await buyerSays(h!, "command_center", "Our agency wants a client portal for reports.", { signal: null, meta: { evidenceRule: EVIDENCE_RULE - 1 } });
    const ran = await runNow(h!, "strategy", { trigger: "owner" });
    expect(ran.result).toMatchObject({ version: 1, trigger: "first" });
    expect(calls(model)).toBe(1);
    const shown = (await strategies())[0]!.inputs.evidence.map((e: any) => e.findingId);
    expect(shown.sort()).toEqual([...ids.marketplace, ...ids.command_center].sort());
    expect(shown).not.toContain(waitingOne);
    expect(seen[0].evidence.some((e: any) => /client portal/.test(e.quote))).toBe(false);
    // The scheduled run after it waits for the reading and asks nobody, whatever else changed.
    h!.clock.advance(8 * 86400);
    expect(await runNow(h!, "strategy")).toMatchObject({ state: "deferred", defer_reason: expect.stringMatching(/^1 earlier finding is being read again/) });
    expect(calls(model)).toBe(1);
  });

  it("when every buyer statement on record still waits to be read again, even the owner's request writes nothing and says why", async () => {
    const { model } = await boot();
    await seedKnowledge(h!);
    await buyerSays(h!, "marketplace", "We need a logo for the bakery.", { meta: { evidenceRule: EVIDENCE_RULE - 1 } });
    const ran = await runNow(h!, "strategy", { trigger: "owner" });
    expect(ran.result).toEqual({ skipped: "every buyer statement on record is being read again under the current evidence rule (1 earlier finding), so nothing stands yet to build a strategy on", rereading: 1 });
    expect(calls(model)).toBe(0);
    expect(await strategies()).toHaveLength(0);
  });

  it("an unchanged run calls no model; a new direction, enough new evidence, the weekly review and the owner each cause a new version", async () => {
    const { model, seen } = await boot();
    await world();
    expect((await runNow(h!, "strategy")).result).toMatchObject({ version: 1 });
    h!.clock.advance(6 * 3600);
    expect((await runNow(h!, "strategy")).result).toEqual({ skipped: "unchanged" });
    expect(calls(model)).toBe(1);

    // A direction from the owner.
    const owner = (await h!.su<{ id: string }>(`insert into ov.users (email, display_name, is_owner) values ('owner@example.test', 'Owner', true) returning id`))[0]!.id;
    await h!.su(`insert into ov.cmo_directions (text, structured, created_by, created_at) values ('Lead with Command Center for owners who do their own marketing.', '{}', $1, $2)`, [owner, h!.clock.now()]);
    const second = await runNow(h!, "strategy");
    expect(second.result).toMatchObject({ version: 2, trigger: "direction", campaigns: [] });
    expect(seen[1].directions).toEqual(["Lead with Command Center for owners who do their own marketing."]);
    expect(seen[1].previous).toMatchObject({ version: 1 });
    expect(seen[1].campaigns.map((k: any) => k.key).sort()).toEqual(["command_center-buyers", "marketplace-buyers"]);
    expect((await strategies())[1]).toMatchObject({ version: 2, reason: "The owner's directions or the team's guidance changed." });
    expect((await runNow(h!, "strategy")).result).toEqual({ skipped: "unchanged" });

    // New buyer statements: nine are not yet material, the tenth is.
    h!.clock.advance(3600);
    for (let i = 0; i < 9; i++) await buyerSays(h!, "marketplace", `We want to hire a video editor for series ${"abcdefghi"[i]}.`);
    expect((await runNow(h!, "strategy")).result).toEqual({ skipped: "unchanged" });
    await buyerSays(h!, "command_center", "I need someone to tell me what my shop should do this month.", { signal: "problem" });
    const third = await runNow(h!, "strategy");
    expect(third.result).toMatchObject({ version: 3, trigger: "new_evidence" });
    expect((await strategies())[2]!.reason).toBe("10 new buyer statements arrived since the last strategy.");
    expect(calls(model)).toBe(3);

    // The weekly review: a week on with nothing new, nothing is written; with one new statement, it is.
    h!.clock.advance(8 * 86400);
    expect((await runNow(h!, "strategy")).result).toEqual({ skipped: "unchanged" });
    await buyerSays(h!, "marketplace", "Can someone recommend a bookkeeper who knows restaurants?");
    expect((await runNow(h!, "strategy")).result).toMatchObject({ version: 4, trigger: "weekly" });
    expect((await strategies())[3]!.reason).toBe("Weekly review: what the strategy rests on changed since the last one.");

    // The owner asks: written again although nothing changed.
    h!.clock.advance(60);
    expect((await runNow(h!, "strategy", { trigger: "owner" })).result).toMatchObject({ version: 5, trigger: "owner" });
    expect((await strategies())[4]!.reason).toBe("The owner asked for a fresh strategy.");
    expect(calls(model)).toBe(5);
  });

  it("a channel that changed state causes a new version that says which", async () => {
    await boot();
    await world();
    await runNow(h!, "strategy");
    await fixtureAccount(h!.t.su, "discourse:forum", "legiit", "forum", "discourse", ["discourse.topics.create"]);
    expect((await runNow(h!, "strategy")).result).toMatchObject({ version: 2, trigger: "channels" });
    expect((await strategies())[1]!.reason).toBe("Where Overvoid may publish changed: Legiit forum is ready.");
  });

  it("reads search demand from the rows Search Console and Bing returned", async () => {
    const { seen } = await boot();
    await world();
    await h!.su(`insert into ov.sources (id, family, kind, config, active) values ('07-seo:gsc.pages:gsc', '07-seo', 'gsc.pages', '{}', false), ('07-seo:bing.queries:bing', '07-seo', 'bing.queries', '{}', false)`);
    const at = h!.clock.now();
    const gsc = (query: string, page: string, country: string, clicks: number, impressions: number, position: number, period = { start: "2026-12-06", end: "2027-01-02" }) =>
      h!.su(`insert into ov.signals (source_id, external_id, observed_at, payload, hash) values ('07-seo:gsc.pages:gsc', $1, $2, $3, $1)`, [`${query}|${page}|${country}|${period.end}`, at, { url: page, text: query, kind: "query", metrics: { clicks, impressions, ctr: clicks / impressions, position, prevClicks: 0 }, meta: { query, country, page, period } }]);
    await gsc("what marketing should my small business do", "https://cc.legiit.com/", "usa", 30, 900, 8.2);
    await gsc("what marketing should my small business do", "https://cc.legiit.com/", "gbr", 10, 300, 12.6);
    await gsc("hire seo freelancer", "https://legiit.com/marketplace", "usa", 80, 2400, 5.4);
    // An earlier period's rows are not the current reading.
    await gsc("hire seo freelancer", "https://legiit.com/marketplace", "usa", 999, 99999, 1, { start: "2026-11-08", end: "2026-12-05" });
    await h!.su(`insert into ov.signals (source_id, external_id, observed_at, payload, hash) values ('07-seo:bing.queries:bing', 'b1', $1, $2, 'b1')`, [at, { url: "https://legiit.com", text: "legiit logo design", kind: "query", metrics: { clicks: 12, impressions: 640, ctr: null, position: 6 }, meta: { query: "legiit logo design", page: null, statsDate: "2027-01-02", site: "https://legiit.com", source: "bing" } }]);
    expect((await runNow(h!, "strategy")).result).toMatchObject({ version: 1 });
    const rows = seen[0].search as Array<Record<string, any>>;
    expect(rows.map((r) => r.id)).toEqual(["s1", "s2", "s3"]);
    // Countries are added together; the position is the average weighted by impressions, to a whole place.
    expect(rows.find((r) => r.page === "https://cc.legiit.com/")).toMatchObject({ query: "what marketing should my small business do", impressions: 1200, clicks: 40, position: 9, source: "Google Search Console" });
    expect(rows.find((r) => r.query === "hire seo freelancer")).toMatchObject({ impressions: 2400, clicks: 80, position: 5 });
    expect(rows.find((r) => r.query === "legiit logo design")).toMatchObject({ impressions: 640, clicks: 12, page: null, source: "Bing Webmaster Tools" });
    const [s] = await strategies();
    expect(s!.inputs.search.find((r: any) => r.query === "hire seo freelancer").source).toBe("Google Search Console, 2026-12-06 to 2027-01-02");
  });

  it("its research questions are searched like the staff's own queries, and never written into the staff's list", async () => {
    await boot();
    await world();
    const ran = await runNow(h!, "strategy");
    expect(ran.result).toMatchObject({ version: 1, research: 1 });
    // The search plan is rebuilt after a new strategy.
    expect(await h!.su(`select 1 from ov.jobs where class = 'sources_sync' and key = 'sources_sync:strategy:1'`)).toHaveLength(1);
    await h!.su(`insert into ov.staff_lists (key, items) values ('listening_queries', '["need a bookkeeper for my cafe"]')`);
    const sync = () => h!.deps.db.tx("ov_app", (c) => syncSources(c, h!.clock.now()));
    const plan = async () => (await h!.su(`select config from ov.sources where kind = 'web.search' and family = $1`, [LANES.demand.family]))[0]!.config.searches as Array<{ q: string; recency?: string; include?: string[] }>;
    await sync();
    const searches = await plan();
    expect(searches[0]).toMatchObject({ q: "need a bookkeeper for my cafe", recency: "month", include: [...OPEN_COMMUNITIES] });
    expect(searches[1]).toMatchObject({ q: "Legiit Leads for small business owners", recency: "month", include: [...OPEN_COMMUNITIES] });
    expect((await h!.su(`select items from ov.staff_lists where key = 'listening_queries'`))[0]!.items).toEqual(["need a bookkeeper for my cafe"]);
    // The reader of that lane knows which product the question was asked about.
    expect((await h!.su(`select config->'researchProducts' as asked from ov.sources where family = $1 and kind = $2`, [LANES.demand.family, LANES.demand.reader]))[0]!.asked).toEqual({ "Legiit Leads for small business owners": "legiit_leads" });
    // Other lanes do not ask them.
    for (const other of await h!.su(`select config from ov.sources where kind = 'web.search' and family <> $1`, [LANES.demand.family])) expect(JSON.stringify(other.config)).not.toContain("Legiit Leads for small business owners");

    // The questions come from the strategy in force when the plan is built, under the staff list's own filters:
    // nothing that looks for freelance work, no excluded brand, nothing over the length a staff query may have.
    const [s] = await strategies();
    const research = [
      { question: "q", query: "owners asking what marketing to do first", product: "command_center", why: "w" },
      { question: "q", query: "how to become a freelancer and find clients", product: "marketplace", why: "w" },
      { question: "q", query: "Superstar SEO reviews", product: "marketplace", why: "w" },
      { question: "q", query: "x".repeat(201), product: "marketplace", why: "w" },
    ];
    await h!.su(`insert into ov.strategies (version, body, inputs, input_hash, reason, created_at) values (2, $1, $2, 'h2', 'test', $3)`, [JSON.stringify({ ...s!.body, research }), JSON.stringify(s!.inputs), h!.clock.now()]);
    await sync();
    const later = (await plan()).map((x) => x.q);
    expect(later).toContain("owners asking what marketing to do first");
    expect(later).not.toContain("Legiit Leads for small business owners");
    for (const never of ["how to become a freelancer and find clients", "Superstar SEO reviews", "x".repeat(201)]) expect(later).not.toContain(never);
    expect((await h!.su(`select config->'researchProducts' as asked from ov.sources where family = $1 and kind = $2`, [LANES.demand.family, LANES.demand.reader]))[0]!.asked).toEqual({ "owners asking what marketing to do first": "command_center" });
  });

  it("its needs become assignments for people, once each, with nothing invented; a channel the owner has not asked for is not asked of anyone", async () => {
    const cmo: Answer = (i) => {
      const out = RESPONDERS.cmo!(i) as any;
      return { ...out, needs: [...out.needs.slice(0, 2), { what: "Connect a Bluesky account for Legiit", why: "Buyers talk there", who: "owner", unlocks: "Posts on Bluesky" }] };
    };
    await boot({ cmo });
    await world();
    const ran = await runNow(h!, "strategy");
    expect(ran.result).toMatchObject({ version: 1, tasks: 2, needsNotAsked: 1 });
    const tasks = await h!.su<Record<string, any>>(`select * from ov.team_tasks where key like 'strategy:need:%' order by title`);
    expect(tasks.map((t) => [t.title, t.department, t.state])).toEqual([["Make Landing pages on a Legiit address available", "developer", "open"], ["Make Legiit blog available", "developer", "open"]]);
    const blog = tasks[1]!;
    expect(blog.body).toMatchObject({ problem: "Make Legiit blog available", importance: "Work for this channel is ready and cannot go out", instructions: ["Make Legiit blog available"], unlocks: "Work on Legiit blog", expected: "", criteria: [], urls: [] });
    // The evidence is the channel's own state from the records, in the words the dashboard uses.
    expect(blog.body.evidence[0].text).toMatch(/^Legiit blog: .*developers build a publishing interface for the blog/);
    expect(blog.value).toBeNull();
    expect(blog.source).toMatchObject({ kind: "strategy", version: 1 });
    expect(blog.evidence_class).toBe("simulated");

    // The same need in the next strategy is the same assignment; one a person finished is not reopened.
    await h!.su(`update ov.team_tasks set state = 'done' where id = $1`, [blog.id]);
    h!.clock.advance(60);
    expect((await runNow(h!, "strategy", { trigger: "owner" })).result).toMatchObject({ version: 2, tasks: 0 });
    const again = await h!.su<Record<string, any>>(`select title, state from ov.team_tasks where key like 'strategy:need:%' order by title`);
    expect(again).toEqual([{ title: "Make Landing pages on a Legiit address available", state: "open" }, { title: "Make Legiit blog available", state: "done" }]);
  });

  it("its campaign seeds become campaigns to plan, once each", async () => {
    await boot();
    await world();
    await runNow(h!, "strategy");
    const [s] = await strategies();
    const campaigns = await h!.su<Record<string, any>>(`select * from ov.campaigns order by created_at, key`);
    expect(campaigns.map((k) => [k.key, k.product, k.state, k.strategy_id])).toEqual(expect.arrayContaining([["marketplace-buyers", "marketplace", "proposed", s!.id], ["command_center-buyers", "command_center", "proposed", s!.id]]));
    const cc = campaigns.find((k) => k.key === "command_center-buyers")!;
    expect(cc.seed).toMatchObject({ key: "command_center-buyers", product: "command_center", themeId: "th-command_center", whyNow: "People are asking for this now" });
    expect(cc.proposal).toBeNull();
    const jobs = await h!.su<Record<string, any>>(`select payload, state from ov.jobs where class = 'campaign_plan' order by key`);
    expect(jobs.map((j) => j.payload.campaignId).sort()).toEqual(campaigns.map((k) => k.id).sort());
    expect(jobs.every((j) => j.state === "queued")).toBe(true);
  });

  it("waits, without failing, while no model is certified for the work; a second run does not pile up behind it", async () => {
    await boot({ model: null });
    await world();
    const ran = await runNow(h!, "strategy");
    expect(ran.state).toBe("deferred");
    expect(ran.defer_reason).toBeTruthy();
    expect(await strategies()).toHaveLength(0);
    const open = await h!.su<Record<string, any>>(`select kind, scope, summary from ov.exceptions where state = 'open'`);
    expect(open).toEqual([expect.objectContaining({ kind: "capability", scope: "capability:strategy" })]);
    expect(open[0]!.summary).toMatch(/^The marketing strategy waits: /);
    expect((await runNow(h!, "strategy")).result).toEqual({ skipped: "another strategy run is already waiting" });
  });

  it("an answer worded to recruit freelancers stores nothing and is recorded as a problem; the same evidence is not sent again", async () => {
    const cmo: Answer = (i) => {
      const out = RESPONDERS.cmo!(i) as any;
      return { ...out, themes: out.themes.map((t: any, n: number) => (n === 0 ? { ...t, title: "Become a seller on Legiit and start freelancing" } : t)) };
    };
    const { model } = await boot({ cmo });
    await world();
    const ran = await runNow(h!, "strategy");
    expect(ran.state).toBe("succeeded");
    expect(ran.result).toMatchObject({ stored: false, recruitment: true, trigger: "first" });
    expect(ran.result!.reason).toMatch(/worded to recruit freelancers or sellers/);
    expect(await strategies()).toHaveLength(0);
    expect(await h!.su(`select 1 from ov.campaigns`)).toHaveLength(0);
    expect(await h!.su(`select 1 from ov.team_tasks`)).toHaveLength(0);
    const open = await h!.su<Record<string, any>>(`select kind, summary from ov.exceptions where state = 'open'`);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ kind: "strategy" });
    expect(open[0]!.summary).toMatch(/^No new marketing strategy was stored\. The answer was worded to recruit freelancers or sellers/);
    // The same records are not paid for twice.
    expect((await runNow(h!, "strategy")).result).toMatchObject({ skipped: expect.stringMatching(/on this same evidence stored nothing/) });
    expect(calls(model)).toBe(1);
  });

  it("a model call that fails is not repeated: the job ends, and the next attempt waits for a material change or the owner", async () => {
    let failing = true;
    const model = createModelDouble({ fail: (call) => (failing && call.roleId === "cmo" ? new Error("upstream connection reset") : undefined) });
    h = await harness({ adapters: [], handlers: coreHandlers, model, certify: true });
    await world();
    const ran = await runNow(h!, "strategy");
    // Not a failed job that the runner would retry: it ends, with the reason.
    expect(ran.state).toBe("succeeded");
    expect(ran.result).toMatchObject({ stored: false, reason: "The model call failed.", code: "error" });
    expect(model.calls).toBe(1);
    expect(await strategies()).toHaveLength(0);
    const open = await h!.su<Record<string, any>>(`select kind, summary, if_no_answer from ov.exceptions where state = 'open'`);
    expect(open).toEqual([expect.objectContaining({ kind: "strategy", summary: "No new marketing strategy was stored. The model call failed." })]);

    failing = false;
    // Same evidence: not asked again. A little new evidence: still not asked.
    h!.clock.advance(6 * 3600);
    expect((await runNow(h!, "strategy")).result).toMatchObject({ skipped: expect.stringMatching(/on this same evidence stored nothing/) });
    for (let i = 0; i < 9; i++) await buyerSays(h!, "marketplace", `We want to hire an editor for podcast ${"abcdefghi"[i]}.`);
    expect((await runNow(h!, "strategy")).result).toMatchObject({ skipped: expect.stringMatching(/the next one waits for enough new buyer statements/) });
    expect(model.calls).toBe(1);
    // Enough new buyer statements since the failed attempt: asked once more, and this time stored.
    await buyerSays(h!, "marketplace", "Who can build a booking page for my salon?");
    expect((await runNow(h!, "strategy")).result).toMatchObject({ version: 1, trigger: "first" });
    expect(model.calls).toBe(2);
    expect(await h!.su(`select 1 from ov.exceptions where state = 'open'`)).toHaveLength(0);
  });

  it("after a failed attempt the owner can ask again at once, and the review period lifts the wait", async () => {
    let failing = true;
    const model = createModelDouble({ fail: (call) => (failing && call.roleId === "cmo" ? new Error("upstream connection reset") : undefined) });
    h = await harness({ adapters: [], handlers: coreHandlers, model, certify: true });
    await world();
    await runNow(h!, "strategy");
    await buyerSays(h!, "marketplace", "Who can design packaging for our tea brand?");
    h!.clock.advance(3600);
    expect((await runNow(h!, "strategy")).result).toMatchObject({ skipped: expect.stringMatching(/the next one waits/) });
    // A week later the review period has passed since the failed attempt.
    h!.clock.advance(7 * 86400);
    expect((await runNow(h!, "strategy")).result).toMatchObject({ stored: false, reason: "The model call failed." });
    expect(model.calls).toBe(2);
    failing = false;
    h!.clock.advance(60);
    expect((await runNow(h!, "strategy", { trigger: "owner" })).result).toMatchObject({ version: 1 });
    expect(model.calls).toBe(3);
  });

  it("a job that was cut off, or that already asked the model, never asks a second time", async () => {
    const { model } = await boot();
    await world();
    // The runner's mark on a job whose time ran out: the model may have been answering.
    const cut = (await h!.su<{ id: string }>(`insert into ov.jobs (key, class, payload, state, due_at, lease_no, lease_until, attempts, last_error, created_at, updated_at) values ('test:strategy:cut', 'strategy', '{}', 'running', $1, 2, $2, 2, 'lease expired', $1, $1) returning id`, [h!.clock.now(), new Date(h!.clock.now().getTime() + 600_000)]))[0]!.id;
    const { runJob } = await import("../../src/engine/runner");
    await runJob(h!.deps, coreHandlers, cut, 2);
    const row = (await h!.su<Record<string, any>>(`select state, result from ov.jobs where id = $1`, [cut]))[0]!;
    expect(row.state).toBe("succeeded");
    expect(row.result).toMatchObject({ stored: false, reason: expect.stringMatching(/was not asked again/) });
    expect(calls(model)).toBe(0);
    expect(await strategies()).toHaveLength(0);
  });

  it("an answer that cites what it was not given is repaired in code when what remains holds together", async () => {
    const cmo: Answer = (i) => {
      const out = RESPONDERS.cmo!(i) as any;
      return {
        ...out,
        // The marketplace theme cites one id nobody gave it; the Command Center theme cites only such ids.
        themes: out.themes.map((t: any) => (t.product === "marketplace" ? { ...t, evidenceIds: [...t.evidenceIds, "e999"] } : { ...t, evidenceIds: ["e777"] })),
        summary: `${out.summary} Demand grew 340% this year.`,
      };
    };
    await boot({ cmo });
    await world();
    const ran = await runNow(h!, "strategy");
    expect(ran.result).toMatchObject({ version: 1, campaigns: ["marketplace-buyers"] });
    const [s] = await strategies();
    expect(s!.body.themes.map((t: any) => t.id)).toEqual(["th-marketplace"]);
    expect(s!.body.themes[0].evidenceIds).not.toContain("e999");
    expect(s!.body.summary).not.toMatch(/340/);
    expect(s!.inputs.repairs.join(" ")).toMatch(/Dropped theme th-command_center/);
    expect(s!.inputs.repairs.join(" ")).toMatch(/Dropped campaign command_center-buyers/);
    expect(await h!.su(`select key from ov.campaigns`)).toEqual([{ key: "marketplace-buyers" }]);
  });

  it("the owner's request is queued once, with the trigger in its payload", async () => {
    await boot();
    const ask = () => h!.deps.db.tx("ov_app", (c) => requestStrategy(c, h!.clock.now(), "owner"));
    expect(await ask()).toBe(true);
    expect(await ask()).toBe(false);
    expect(await h!.su(`select class, payload, state from ov.jobs where class = 'strategy' and payload->>'trigger' = 'owner'`)).toEqual([{ class: "strategy", payload: { trigger: "owner" }, state: "queued" }]);
  });
});
