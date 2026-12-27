/**
 * The marketing strategy job: written from records only, rewritten only when something it rests on changed, and made
 * to matter (its research questions are searched, its needs become assignments, its campaign seeds become campaigns).
 * The deterministic model double stands in for the model throughout.
 */
import type pg from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createModelDouble, MODEL_DOUBLE_ID, RESPONDERS } from "@overvoid/emulators";
import { serving } from "../support/forum-pages";
import { fixtureAccount, harness, type Harness } from "../support/harness";
import { buyerSays, FACTS, runNow, runQueued, seedBuyers, seedKnowledge } from "../support/strategy-world";
import { coreHandlers } from "../../src/engine/handlers";
import { syncSources } from "../../src/engine/pipeline/sources-sync";
import { requestStrategy } from "../../src/engine/pipeline/strategy";
import { citedText } from "../../src/web/dashboard/cited";
import { currentStrategy } from "../../src/web/dashboard/strategy";
import { slackText, teamTasks } from "../../src/web/dashboard/team";
import { stillToRead, WAKE_EVIDENCE, WAKE_MODEL, WAKE_PROVIDER, WAKE_RESEARCH, wakeStrategyAfterRereading, wakeStrategyAfterResearch } from "../../src/engine/pipeline/strategy-wake";
import { EVIDENCE_RULE } from "../../src/families/evidence";
import { webAdapter } from "../../src/providers/web";
import { issueCertificates } from "../../src/roles/harness";
import { ModelUnavailable } from "../../src/roles/model";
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
/** One read of the records, as a dashboard screen makes it. */
async function onScreen<T>(f: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await h!.t.su.connect();
  try {
    return await f(c);
  } finally {
    c.release();
  }
}
const calls = (model: { calls: number } | null) => model?.calls ?? 0;
/** How a job that was put off stands: what it waits for and when it looks again. */
const putOff = async (id: string) => (await h!.su<{ wake_condition: string; due_at: Date }>(`select wake_condition, due_at from ov.jobs where id = $1`, [id]))[0]!;
/** Move the clock to the moment a job that was put off looks again. */
const untilDue = async (id: string) => h!.clock.advance(Math.max(0, ((await putOff(id)).due_at.getTime() - h!.clock.now().getTime()) / 1000));
/** What a job records when no answer came from a call that a model may have worked on. */
const CUT_SHORT = "The model provider gave no answer after a model may have worked on the request.";
/** What the job records while the provider refuses the account (as when its credit has run out). */
const REFUSED = "the model provider did not answer. It refused the request for this account. That happens when the account has no credit left, or when its key or its access to the model is not accepted. Overvoid tries again by itself";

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
    expect(waiting).toMatchObject({ state: "deferred", result: null, defer_reason: "2 earlier findings are still to be read again under the current evidence rule; the strategy is written once that has been tried for each of them, and a page that cannot be loaded is not waited for" });
    // It looks again a few pulses later, long before the next scheduled run.
    const wake = (await h!.su<{ wake_condition: string; due_at: Date }>(`select wake_condition, due_at from ov.jobs where id = $1`, [waiting.id]))[0]!;
    expect(wake.wake_condition).toBe("evidence");
    const waitSeconds = (wake.due_at.getTime() - h!.clock.now().getTime()) / 1000;
    expect(waitSeconds).toBeGreaterThan(0);
    expect(waitSeconds).toBeLessThanOrEqual(3600);
    expect(calls(model)).toBe(0);
    expect(await strategies()).toHaveLength(0);
    expect(await h!.su(`select 1 from ov.exceptions`)).toHaveLength(0);
    // Another scheduled run does not pile up behind it. (Inside one strategy interval: after that the waiting run
    // goes on with what stands, which the test of that limit covers.)
    h!.clock.advance(3 * 3600);
    expect((await runNow(h!, "strategy")).result).toEqual({ skipped: "another strategy run is already waiting" });
    // Woken, the same job finds the reading unfinished and waits again.
    expect((await runQueued(h!, "strategy")).map((r) => [r.id, r.state])).toEqual([[waiting.id, "deferred"]]);
    expect(calls(model)).toBe(0);

    // The reading withdraws the hiring post and keeps the other. One still waits: so does the job.
    await h!.su(`update ov.findings set evidence_strength = 0, meta = meta || $2 where id = $1`, [hiring, { withdrawn: { reason: "a job advertisement is not a request to buy", rule: EVIDENCE_RULE } }]);
    h!.clock.advance(4 * 300);
    expect((await runQueued(h!, "strategy")).map((r) => [r.state, r.defer_reason])).toEqual([["deferred", "1 earlier finding is still to be read again under the current evidence rule; the strategy is written once that has been tried for it, and a page that cannot be loaded is not waited for"]]);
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
    // With a strategy on record the scheduled run has none to write: it waits for nothing and asks nobody.
    h!.clock.advance(8 * 86400);
    expect((await runNow(h!, "strategy")).result).toEqual({ skipped: "unchanged" });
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

  it("waits only for findings the re-reading has not tried yet: one whose page could not be loaded is left out, and counts as new evidence if it is read later", async () => {
    const { model, seen } = await boot();
    const ids = await world();
    // Two findings kept under an earlier rule. The re-reading tried one page and could not load it; the other is untried.
    const failed = await buyerSays(h!, "command_center", "Is there a tool that tells me what to fix on my site first?", { signal: null, meta: { evidenceRule: EVIDENCE_RULE - 1, evidenceRecheck: { tries: 1, last: "HTTP 503", at: h!.clock.now().toISOString() } } });
    const untried = await buyerSays(h!, "marketplace", "We need a copywriter for our product pages.", { signal: null, meta: { evidenceRule: EVIDENCE_RULE - 1 } });
    expect(await h!.deps.db.tx("ov_app", (c) => stillToRead(c))).toBe(1);
    const waiting = await runNow(h!, "strategy");
    expect(waiting).toMatchObject({ state: "deferred", result: null, defer_reason: "1 earlier finding is still to be read again under the current evidence rule; the strategy is written once that has been tried for it, and a page that cannot be loaded is not waited for" });
    expect((await putOff(waiting.id)).wake_condition).toBe(WAKE_EVIDENCE);
    expect(calls(model)).toBe(0);

    // The re-reading reads the untried one, and it stands. Only the finding whose page failed is left: it is not waited for.
    await h!.su(`update ov.findings set meta = meta || $2 where id = $1`, [untried, { evidenceRule: EVIDENCE_RULE, signal: "buying_request", rereadAt: h!.clock.now().toISOString() }]);
    expect(await h!.deps.db.tx("ov_app", (c) => stillToRead(c))).toBe(0);
    await untilDue(waiting.id);
    const woken = await runQueued(h!, "strategy");
    expect(woken.map((r) => [r.id, r.state])).toEqual([[waiting.id, "succeeded"]]);
    expect(woken[0]!.result).toMatchObject({ version: 1, trigger: "first" });
    expect(calls(model)).toBe(1);
    // The finding whose page failed is not in what the strategy was written from, like any finding that does not stand.
    const first = (await strategies())[0]!.inputs.evidence.map((e: any) => e.findingId);
    expect(first.sort()).toEqual([...ids.marketplace, ...ids.command_center, untried].sort());
    expect(first).not.toContain(failed);
    expect(seen[0].evidence.some((e: any) => /what to fix on my site first/.test(e.quote))).toBe(false);
    // While it stays unread, later scheduled runs neither wait for it nor ask again.
    h!.clock.advance(6 * 3600);
    expect((await runNow(h!, "strategy")).result).toEqual({ skipped: "unchanged" });
    expect(calls(model)).toBe(1);

    // New buyer statements start no new strategy, and neither does time (D-105). Nine arrive, the page then loads at a
    // later try and its finding is kept, the tenth: the scheduled run still asks nothing, a week later too.
    for (let i = 0; i < 9; i++) await buyerSays(h!, "marketplace", `We want to hire an illustrator for book ${"abcdefghi"[i]}.`);
    await h!.su(`update ov.findings set meta = (meta - 'evidenceRecheck') || $2 where id = $1`, [failed, { evidenceRule: EVIDENCE_RULE, signal: "question", rereadAt: h!.clock.now().toISOString() }]);
    expect((await runNow(h!, "strategy")).result).toEqual({ skipped: "unchanged" });
    h!.clock.advance(8 * 86400);
    expect((await runNow(h!, "strategy")).result).toEqual({ skipped: "unchanged" });
    expect(calls(model)).toBe(1);
    // The next strategy the owner asks for takes them up.
    const second = await runNow(h!, "strategy", { trigger: "owner" });
    expect(second.result).toMatchObject({ version: 2, trigger: "owner" });
    expect((await strategies())[1]!.inputs.evidence.map((e: any) => e.findingId)).toContain(failed);
    expect(calls(model)).toBe(2);
  });

  it("statements the current strategy was already given are not new evidence when they are read again", async () => {
    const { model } = await boot();
    await world();
    for (let i = 0; i < 4; i++) await buyerSays(h!, "marketplace", `Who can design a menu for cafe ${"abcd"[i]}?`);
    expect((await runNow(h!, "strategy")).result).toMatchObject({ version: 1 });
    // A later reading keeps all ten as they were: nothing the strategy rests on changed, so nobody is asked.
    h!.clock.advance(3 * 3600);
    await h!.su(`update ov.findings set meta = meta || $1`, [{ rereadAt: h!.clock.now().toISOString() }]);
    h!.clock.advance(3 * 3600);
    expect((await runNow(h!, "strategy")).result).toEqual({ skipped: "unchanged" });
    expect(calls(model)).toBe(1);
  });

  it("a finding still untried one strategy interval after the run was created is no longer waited for: the strategy is written from what stands", async () => {
    const { model, seen } = await boot();
    const ids = await world();
    // Kept under an earlier rule and never read again: in production, a long page waiting for a reader tested for
    // demanding work, which no tested model was yet.
    const never = await buyerSays(h!, "marketplace", "We need a copywriter for our product pages.", { signal: null, meta: { evidenceRule: EVIDENCE_RULE - 1 } });
    const waiting = await runNow(h!, "strategy");
    expect(waiting).toMatchObject({ state: "deferred", result: null, defer_reason: expect.stringMatching(/^1 earlier finding is still to be read again/) });
    expect((await putOff(waiting.id)).wake_condition).toBe(WAKE_EVIDENCE);
    // It keeps waiting at each look, and calls no model.
    await untilDue(waiting.id);
    expect((await runQueued(h!, "strategy")).map((r) => r.state)).toEqual(["deferred"]);
    expect(calls(model)).toBe(0);
    // One strategy interval after it was created it goes on with what stands. The untried finding is not shown.
    const interval = Number((await h!.su<{ v: string }>(`select value::text as v from ov.operating_choices where key = 'schedule.cadence_seconds' and scope = 'schedule:strategy'`))[0]!.v);
    h!.clock.advance(interval);
    const late = await runQueued(h!, "strategy");
    expect(late.map((r) => [r.id, r.state])).toEqual([[waiting.id, "succeeded"]]);
    expect(late[0]!.result).toMatchObject({ version: 1, trigger: "first" });
    expect(calls(model)).toBe(1);
    expect(JSON.stringify(seen[0])).not.toContain("copywriter for our product pages");
    expect(ids).toBeTruthy();
    expect(never).toBeTruthy();
  });

  it("the re-reading makes a waiting strategy run due as soon as nothing is left untried", async () => {
    // The public page reader is the real one; this web serves no page, so every page it is asked for fails to load.
    const model = createModelDouble();
    h = await harness({ adapters: [webAdapter], handlers: coreHandlers, model, certify: true, fetch: serving({}).fetch as never });
    const ids = await world();
    const gone = await buyerSays(h!, "marketplace", "Looking for a designer for our packaging.", { signal: null, meta: { evidenceRule: EVIDENCE_RULE - 1 } });
    const waiting = await runNow(h!, "strategy");
    expect(waiting.state).toBe("deferred");
    const before = await putOff(waiting.id);
    expect(before.wake_condition).toBe(WAKE_EVIDENCE);
    expect(before.due_at.getTime()).toBeGreaterThan(h!.clock.now().getTime());
    // While a finding is untried, nothing is made due.
    expect(await h!.deps.db.tx("ov_app", (c) => wakeStrategyAfterRereading(c, h!.clock.now()))).toBe(0);
    expect((await putOff(waiting.id)).due_at).toEqual(before.due_at);
    expect(await runQueued(h!, "strategy")).toEqual([]);

    // The re-reading runs: the page cannot be loaded, which is a try. Nothing is left untried, so the run is due now.
    const reread = await runNow(h!, "evidence_recheck", { rule: EVIDENCE_RULE });
    expect(reread.state).toBe("succeeded");
    expect(reread.result).toMatchObject({ pages: 1, unread: 1, left: 1 });
    expect((await h!.su<{ tries: string }>(`select meta->'evidenceRecheck'->>'tries' as tries from ov.findings where id = $1`, [gone]))[0]!.tries).toBe("1");
    expect((await putOff(waiting.id)).due_at).toEqual(h!.clock.now());
    // No clock moved: the same job runs at once, and writes the strategy from what stands.
    const woken = await runQueued(h!, "strategy");
    expect(woken.map((r) => [r.id, r.state])).toEqual([[waiting.id, "succeeded"]]);
    expect(woken[0]!.result).toMatchObject({ version: 1, trigger: "first" });
    expect(model.calls).toBe(1);
    const shown = (await strategies())[0]!.inputs.evidence.map((e: any) => e.findingId);
    expect(shown.sort()).toEqual([...ids.marketplace, ...ids.command_center].sort());
    expect(shown).not.toContain(gone);
  });

  /** The buyers' reader has pages a search found for it, and a run of it is going through them. */
  const READER = "02-research-listening:web.demand";
  async function researchFound(pages: number, reading = true) {
    await h!.su(`insert into ov.sources (id, family, kind, config, active) values ($1, '02-research-listening', 'web.demand', '{}', true) on conflict (id) do update set active = true`, [READER]);
    for (let n = 1; n <= pages; n++) await h!.su(`insert into ov.found_pages (source_id, url, via, context, found_at, evidence_class) values ($1, $2, 'web_search_demand', 'a question', $3, 'sandbox')`, [READER, `https://community.shopify.com/t/thread/${n}`, h!.clock.now()]);
    if (reading) await h!.su(`insert into ov.jobs (key, class, payload, state, due_at, fairness_key) values ('discover:reader:found:test', 'discover', $1, 'queued', $2, 'discover')`, [{ sourceId: READER, foundOnly: true }, h!.clock.now()]);
  }
  const READING = (n: number) => `${n} ${n === 1 ? "page" : "pages"} the research found ${n === 1 ? "is" : "are"} still being read; the strategy is written once ${n === 1 ? "it has" : "they have"} been read, or one strategy interval after this run was due, whichever comes first`;

  it("research already found is read first: a scheduled run waits while the buyers' reader is going through it, and is written when the last page has been read", async () => {
    const { model } = await boot();
    await world();
    await researchFound(3);

    // It waits, in plain words. It asks nobody, stores nothing and records no problem.
    const waiting = await runNow(h!, "strategy");
    expect(waiting).toMatchObject({ state: "deferred", result: null, defer_reason: READING(3) });
    const before = await putOff(waiting.id);
    expect(before.wake_condition).toBe(WAKE_RESEARCH);
    expect(before.due_at.getTime()).toBeGreaterThan(h!.clock.now().getTime());
    expect(calls(model)).toBe(0);
    expect(await strategies()).toHaveLength(0);
    expect(await h!.su(`select 1 from ov.exceptions`)).toHaveLength(0);
    // At its next look two pages are left: it waits again and says so.
    await h!.su(`update ov.found_pages set read_at = $1, outcome = 'read' where url like '%/1'`, [h!.clock.now()]);
    await untilDue(waiting.id);
    expect((await runQueued(h!, "strategy")).map((r) => [r.id, r.state, r.defer_reason])).toEqual([[waiting.id, "deferred", READING(2)]]);
    // A page that ran out of tries is not waited for, and the reader's last run makes the waiting job due at once.
    await h!.su(`update ov.found_pages set read_at = $1, outcome = 'read' where url like '%/2'`, [h!.clock.now()]);
    await h!.su(`update ov.found_pages set attempts = 99, outcome = 'error: timed out' where url like '%/3'`);
    await h!.su(`delete from ov.jobs where class = 'discover'`);
    expect(await h!.deps.db.tx("ov_app", (c) => wakeStrategyAfterResearch(c, h!.clock.now()))).toBe(1);
    const woken = await runQueued(h!, "strategy");
    expect(woken.map((r) => [r.id, r.state])).toEqual([[waiting.id, "succeeded"]]);
    expect(woken[0]!.result).toMatchObject({ version: 1, trigger: "first" });
    expect(calls(model)).toBe(1);
  });

  it("when the credit left would not pay for the reading and the strategy both, the strategy is written first, from what has been read", async () => {
    // The provider's prepaid credit, as the model check reads it.
    let balanceMinor = 5000;
    const seen: any[] = [];
    const model = Object.assign(createModelDouble({ overrides: { cmo: (i: any) => (seen.push(i), RESPONDERS.cmo!(i)) } }), { credits: async () => ({ amountMinor: balanceMinor, currency: "USD", detail: "test" }) });
    h = await harness({ adapters: [], handlers: coreHandlers, model, certify: true });
    await seedKnowledge(h);
    await seedBuyers(h);
    await researchFound(200);
    /** A recorded run of a role with what it cost. */
    const ran = (role: string, capability: string, usd: number, purpose: "live" | "gate", modelId = "test/model") =>
      h!.su(`insert into ov.role_runs (role_id, role_version, capability, purpose, cert_hash, certified, model_id, prompt_hash, status, duration_ms, cost_usd, evidence_class, created_at) values ($1, 1, $2, $3, 'test', true, $6, 'test', 'ok', 1000, $4, 'sandbox', $5)`, [role, capability, purpose, usd, h!.clock.now(), modelId]);

    // $3.40 of credit, and no cost on record for a reading, the lead's call or a plan: nothing is assumed, and the
    // run waits as it would have.
    balanceMinor = 340;
    const waiting = await runNow(h!, "strategy");
    expect(waiting).toMatchObject({ state: "deferred", defer_reason: READING(200) });
    // The costs are on record now. A routine reading is cheap; the reader tested for long pages costs many times
    // that, and it is the dearer average that says what the backlog costs: 200 pages at $0.015 is $3.00, the
    // strategy's own calls $0.50. $50.00 pays for both: the reading goes first.
    await ran("extractor", "extract", 0.0008, "live", "routine/reader");
    await ran("extractor", "extract", 0.015, "live", "demanding/reader");
    await ran("cmo", "strategy", 0.32, "gate");
    await ran("planner", "strategy", 0.18, "gate");
    balanceMinor = 5000;
    await untilDue(waiting.id);
    expect((await runQueued(h!, "strategy")).map((r) => [r.state, r.defer_reason])).toEqual([["deferred", READING(200)]]);
    // A balance that cannot be read is unknown, not empty: the run still waits.
    balanceMinor = 340;
    const readable = model.credits;
    model.credits = async () => {
      throw new Error("credits endpoint down");
    };
    await untilDue(waiting.id);
    expect((await runQueued(h!, "strategy")).map((r) => r.state)).toEqual(["deferred"]);
    model.credits = readable;
    // $3.40 does not pay for both ($3.50). With no buyer statement standing there is no strategy to write, and the
    // reading is what could bring one: the run still waits for it.
    await h!.su(`update ov.findings set meta = meta || '{"withdrawn": {"reason": "test"}}'::jsonb`);
    await untilDue(waiting.id);
    expect((await runQueued(h!, "strategy")).map((r) => [r.state, r.defer_reason])).toEqual([["deferred", READING(200)]]);
    expect(model.calls).toBe(0);
    await h!.su(`update ov.findings set meta = meta - 'withdrawn'`);
    // With statements standing, reading on first could leave nothing to write the strategy with: it is written now,
    // from what has been read, and its record says why it did not wait.
    await untilDue(waiting.id);
    const written = await runQueued(h!, "strategy");
    expect(written.map((r) => [r.id, r.state])).toEqual([[waiting.id, "succeeded"]]);
    expect(written[0]!.result).toMatchObject({ version: 1, trigger: "first", aheadOfReading: { pages: 200, readingUsd: 3, ownUsd: 0.5, balanceUsd: 3.4 } });
    expect(model.calls).toBe(1);
    expect(seen).toHaveLength(1);
  });

  it("pages nobody is reading are not waited for", async () => {
    const { model } = await boot();
    await world();
    // Pages wait, but no run of the reader is going through them (nothing can be fetched, or its run died).
    await researchFound(2, false);
    expect((await runNow(h!, "strategy")).result).toMatchObject({ version: 1, trigger: "first" });
    expect(calls(model)).toBe(1);
  });

  it("the wait for the reader ends by itself after one strategy interval, and the owner's own request runs at once", async () => {
    const { model } = await boot();
    await world();
    await researchFound(2, false);
    // The reader is going through them now: the first strategy waits.
    await h!.su(`insert into ov.jobs (key, class, payload, state, due_at, fairness_key) values ('discover:reader:found:test', 'discover', $1, 'queued', $2, 'discover')`, [{ sourceId: READER, foundOnly: true }, h!.clock.now()]);
    const waiting = await runNow(h!, "strategy");
    expect(waiting).toMatchObject({ state: "deferred", defer_reason: READING(2) });
    expect(calls(model)).toBe(0);
    // Nothing was read for a whole strategy interval (the reader keeps failing): the waiting run goes on all the same.
    const interval = Number((await h!.su<{ v: string }>(`select value::text as v from ov.operating_choices where key = 'schedule.cadence_seconds' and scope = 'schedule:strategy'`))[0]!.v);
    await untilDue(waiting.id);
    expect((await runQueued(h!, "strategy")).map((r) => r.state)).toEqual(["deferred"]);
    h!.clock.advance(interval);
    const late = await runQueued(h!, "strategy");
    expect(late.map((r) => [r.id, r.state])).toEqual([[waiting.id, "succeeded"]]);
    expect(late[0]!.result).toMatchObject({ version: 1, trigger: "first" });
    expect(calls(model)).toBe(1);
    // The owner asks while the reader is still going: that run writes a fresh version at once from what has been read.
    const asked = await runNow(h!, "strategy", { trigger: "owner" });
    expect(asked).toMatchObject({ state: "succeeded", defer_reason: null });
    expect(asked.result).toMatchObject({ version: 2, trigger: "owner" });
    expect(calls(model)).toBe(2);
  });

  it("once there is a strategy, only the owner's request writes another: not a direction, new evidence, a changed account or time (D-105)", async () => {
    const { model, seen } = await boot();
    await world();
    expect((await runNow(h!, "strategy")).result).toMatchObject({ version: 1, trigger: "first" });
    const quiet = async () => {
      expect((await runNow(h!, "strategy")).result).toEqual({ skipped: "unchanged" });
      expect(calls(model)).toBe(1);
    };
    h!.clock.advance(6 * 3600);
    await quiet();
    // A direction on record that nobody asked a new plan for.
    const owner = (await h!.su<{ id: string }>(`insert into ov.users (email, display_name, is_owner) values ('owner@example.test', 'Owner', true) returning id`))[0]!.id;
    await h!.su(`insert into ov.cmo_directions (text, structured, created_by, created_at) values ('Lead with Command Center for owners who do their own marketing.', '{}', $1, $2)`, [owner, h!.clock.now()]);
    await quiet();
    // New buyer statements, an account that may publish now, and a week, then another.
    for (let i = 0; i < 12; i++) await buyerSays(h!, "marketplace", `We want to hire a video editor for series ${"abcdefghijkl"[i]}.`);
    await quiet();
    await fixtureAccount(h!.t.su, "discourse:forum", "legiit", "forum", "discourse", ["discourse.topics.create"]);
    await quiet();
    h!.clock.advance(8 * 86400);
    await quiet();
    h!.clock.advance(8 * 86400);
    await quiet();

    // The owner asks: one new version, written from all of it.
    expect((await runNow(h!, "strategy", { trigger: "owner" })).result).toMatchObject({ version: 2, trigger: "owner" });
    expect(calls(model)).toBe(2);
    expect(seen[1].directions).toEqual(["Lead with Command Center for owners who do their own marketing."]);
    expect(seen[1].previous).toMatchObject({ version: 1 });
    expect(seen[1].campaigns.map((k: any) => k.key).sort()).toEqual(["command_center-buyers", "marketplace-buyers"]);
    expect(seen[1].evidence.some((e: any) => /video editor for series/.test(e.quote))).toBe(true);
    expect((await strategies())[1]).toMatchObject({ version: 2, reason: "The owner asked for a fresh strategy." });
    expect((await runNow(h!, "strategy")).result).toEqual({ skipped: "unchanged" });
    expect(calls(model)).toBe(2);
  });

  it("an unfinished answer is not stored: the plan in use stays, and the request says what was missing (D-105)", async () => {
    let n = 0;
    // As production received it on 27 December: a stand-in where the change belongs, nothing to find out, no needs.
    const cmo: Answer = (i) => (n++ === 0 ? (RESPONDERS.cmo!(i) as any) : { ...(RESPONDERS.cmo!(i) as any), research: [], needs: [], campaigns: [], changed: "placeholder" });
    const { model } = await boot({ cmo });
    await world();
    expect((await runNow(h!, "strategy")).result).toMatchObject({ version: 1 });
    const asked = await runNow(h!, "strategy", { trigger: "owner" });
    expect(asked.result).toMatchObject({ stored: false, trigger: "owner", reason: 'The answer was not a finished plan: it still holds stand-in wording ("placeholder"); it names nothing to find out next and nothing it needs from people.' });
    expect((await strategies()).map((x) => x.version)).toEqual([1]);
    expect(calls(model)).toBe(2);
    const [problem] = await h!.su<{ if_no_answer: string }>(`select if_no_answer from ov.exceptions where kind = 'strategy' and state = 'open'`);
    expect(problem!.if_no_answer).toBe("Nothing was stored and the strategy in force stays as it is. Overvoid writes another one only when the owner asks.");
    // No scheduled run pays for another try.
    h!.clock.advance(8 * 86400);
    expect((await runNow(h!, "strategy")).result).toEqual({ skipped: "unchanged" });
    expect(calls(model)).toBe(2);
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
    await h!.su(`insert into ov.strategies (version, body, inputs, input_hash, reason, created_at, state) values (2, $1, $2, 'h2', 'test', $3, 'approved')`, [JSON.stringify({ ...s!.body, research }), JSON.stringify(s!.inputs), h!.clock.now()]);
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

  it("an assignment written from a need is shown in a reader's words, with what it cites as its evidence; the stored record keeps the ids", async () => {
    // The marketing lead cites what it was given by short ids, also inside a sentence (as the first production strategy did).
    let given: any;
    const cmo: Answer = (i) => {
      given = i;
      const out = RESPONDERS.cmo!(i) as any;
      const [a, b] = i.evidence;
      return {
        ...out,
        summary: `${out.summary} ${a.id} and ${b.id} say so in their own words.`,
        needs: [{ what: "Review how the page is described in search", why: `${a.id} asks for exactly this, and ${b.id} repeats it.`, who: "marketer", unlocks: `More buyers like ${a.id} reach the page.` }],
      };
    };
    await boot({ cmo });
    await world();
    expect((await runNow(h!, "strategy")).result).toMatchObject({ version: 1, tasks: 1 });
    const [a, b] = given.evidence;
    expect([a.id, b.id]).toEqual(["e1", "e2"]);

    // Stored as written: the next role is given the same ids.
    const [row] = await h!.su<Record<string, any>>(`select title, body from ov.team_tasks where key like 'strategy:need:%'`);
    expect(row!.body.importance).toBe("e1 asks for exactly this, and e2 repeats it.");
    expect(row!.body.unlocks).toBe("More buyers like e1 reach the page.");

    // Shown in words, with each cited statement as evidence: what was said, by whom, where and when.
    const [task] = (await onScreen((c) => teamTasks(c))).filter((t) => t.key.startsWith("strategy:need:"));
    expect(task!.body.importance).toBe("Statement 1 asks for exactly this, and statement 2 repeats it.");
    expect(task!.body.unlocks).toBe("More buyers like statement 1 reach the page.");
    expect(task!.body.evidence.map((e) => e.text.slice(0, 13))).toEqual(["Statement 1: ", "Statement 2: "]);
    expect(task!.body.evidence[0]).toMatchObject({ url: a.url });
    expect(task!.body.evidence[0]!.text).toContain(a.quote.slice(0, 40));
    const slack = slackText(task!, "https://overvoid.example.test");
    expect(slack).toContain("Statement 1 asks for exactly this");
    expect(slack).toContain(`- Statement 1: `);
    expect(slack).toContain(a.url);
    expect(slack).not.toMatch(/\be[12]\b/);

    // The Overview's summary says it the same way, and Ask Overvoid is given the same words.
    const strategy = await onScreen((c) => currentStrategy(c));
    expect(strategy!.body.summary).toMatch(/e1 and e2 say so in their own words\.$/);
    expect(citedText(strategy!.body.summary, strategy!.inputs)).toMatch(/Statements 1 and 2 say so in their own words\.$/);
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

  it("when the provider does not take the call the run waits and tries again by itself: nothing is stored, no problem is recorded against the evidence, and the unanswered call does not count as having asked", async () => {
    let refusing = true;
    const model = createModelDouble({ fail: (call) => (refusing && call.roleId === "cmo" ? new ModelUnavailable("provider_refused", "402 Insufficient funds: add credits to continue (request key=fake-key-000111222)") : undefined) });
    h = await harness({ adapters: [], handlers: coreHandlers, model, certify: true });
    await world();
    // A wait, not an attempt: the job is put off with the reason in plain words and looks again by itself.
    const waiting = await runNow(h!, "strategy");
    expect(waiting).toMatchObject({ state: "deferred", result: null, defer_reason: REFUSED });
    const put = await putOff(waiting.id);
    expect(put.wake_condition).toBe(WAKE_PROVIDER);
    expect(put.due_at.getTime()).toBeGreaterThan(h!.clock.now().getTime());
    expect(model.calls).toBe(1);
    expect(await strategies()).toHaveLength(0);
    expect(await h!.su(`select status from ov.role_runs where job_id = $1`, [waiting.id])).toEqual([{ status: "unavailable" }]);
    // One record says that the work waits and why. Nothing says an attempt on this evidence stored nothing.
    const open = await h!.su<Record<string, any>>(`select id, kind, scope, summary, if_no_answer, smallest_fix from ov.exceptions where state = 'open'`);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ kind: "capability", scope: "capability:strategy" });
    expect(open[0]!.summary).toMatch(/^The marketing strategy waits because the model provider did not answer, and it tries again by itself\. It refused the request for this account\./);
    expect(open[0]!.summary).toContain(`The provider's own words: "402 Insufficient funds: add credits to continue`);
    expect(open[0]!.summary).toContain("[redacted]");
    expect(open[0]!.summary).not.toContain("fake-key-000111222");
    expect(open[0]!.if_no_answer).toMatch(/nothing is stored and nothing is lost\. Overvoid asks again by itself until the provider answers/);
    expect(open[0]!.smallest_fix).toMatch(/adding credit is the owner's decision, made at the provider and never by Overvoid/);

    // The next scheduled run does not pile up behind it, and leaves the record as it is.
    expect((await runNow(h!, "strategy")).result).toEqual({ skipped: "another strategy run is already waiting" });
    // Still refused at its next look: it waits again. One record, the same one, so one alert.
    await untilDue(waiting.id);
    expect((await runQueued(h!, "strategy")).map((r) => [r.id, r.state, r.defer_reason])).toEqual([[waiting.id, "deferred", REFUSED]]);
    expect(model.calls).toBe(2);
    expect(await h!.su(`select id, state from ov.exceptions`)).toEqual([{ id: open[0]!.id, state: "open" }]);

    // The provider answers. The same job asks, and the strategy is stored: the calls nobody answered did not count as asking.
    refusing = false;
    await untilDue(waiting.id);
    const woken = await runQueued(h!, "strategy");
    expect(woken.map((r) => [r.id, r.state])).toEqual([[waiting.id, "succeeded"]]);
    expect(woken[0]!.result).toMatchObject({ version: 1, trigger: "first" });
    expect(model.calls).toBe(3);
    expect(await strategies()).toHaveLength(1);
    // The wait's record is closed with the call that succeeded, and no other record was ever written.
    expect(await h!.su(`select kind, state from ov.exceptions`)).toEqual([{ kind: "capability", state: "resolved" }]);
  });

  it.each([
    ["rate_limit", "429 too many requests", "rate_limited", WAKE_MODEL, "Its rate limit was reached."],
    ["server", "503 upstream", "unavailable", WAKE_MODEL, "It reported a fault of its own."],
    ["network", "ECONNREFUSED", "unavailable", WAKE_PROVIDER, "It could not be reached."],
  ] as const)("a provider fault of the kind %s is a wait as well, and says what the provider did", async (reason, said, status, wake, why) => {
    let down = true;
    const model = createModelDouble({ fail: (call) => (down && call.roleId === "cmo" ? new ModelUnavailable(reason, said) : undefined) });
    h = await harness({ adapters: [], handlers: coreHandlers, model, certify: true });
    await world();
    const waiting = await runNow(h!, "strategy");
    expect(waiting).toMatchObject({ state: "deferred", result: null, defer_reason: `the model provider did not answer. ${why} Overvoid tries again by itself` });
    // What ends the wait: the provider itself where no model behind it would answer, a tested model otherwise.
    expect((await putOff(waiting.id)).wake_condition).toBe(wake);
    expect(await h!.su(`select status from ov.role_runs where job_id = $1`, [waiting.id])).toEqual([{ status }]);
    expect(await h!.su(`select kind from ov.exceptions where state = 'open'`)).toEqual([{ kind: "capability" }]);
    expect(await strategies()).toHaveLength(0);
    down = false;
    await untilDue(waiting.id);
    expect((await runQueued(h!, "strategy")).map((r) => [r.id, r.state, r.result?.version])).toEqual([[waiting.id, "succeeded", 1]]);
    expect(model.calls).toBe(2);
    expect(await h!.su(`select 1 from ov.exceptions where state = 'open'`)).toHaveLength(0);
  });

  it("a call that timed out may have been answered: it is an attempt, recorded, and the job does not ask again", async () => {
    const asked: Array<{ timeoutMs: number; reasoning: unknown }> = [];
    const model = createModelDouble({
      fail: (call) => {
        if (call.roleId !== "cmo") return undefined;
        asked.push({ timeoutMs: call.timeoutMs, reasoning: call.reasoning });
        return new ModelUnavailable("timeout", "no answer in time");
      },
    });
    h = await harness({ adapters: [], handlers: coreHandlers, model, certify: true });
    await world();
    const ran = await runNow(h!, "strategy");
    expect(ran.state).toBe("succeeded");
    expect(ran.result).toMatchObject({ stored: false, reason: "The model did not answer in time.", code: "timeout" });
    expect(model.calls).toBe(1);
    // A call that is cut off is still charged, so the one call of this job gets most of the job's lease, not the
    // five minutes a test question gets; and it is asked at the level its cases were tested at (D-087).
    const lease = Number((await h!.su<{ value: unknown }>(`select value from ov.operating_choices where key = 'jobs.lease_seconds' and superseded_at is null`))[0]!.value);
    expect(lease).toBeGreaterThan(375);
    expect(asked).toEqual([{ timeoutMs: Math.floor(lease * 0.8) * 1000, reasoning: "high" }]);
    expect(await h!.su(`select kind, summary from ov.exceptions where state = 'open'`)).toEqual([{ kind: "strategy", summary: "No new marketing strategy was stored. The model did not answer in time." }]);
    h!.clock.advance(6 * 3600);
    expect((await runNow(h!, "strategy")).result).toMatchObject({ skipped: expect.stringMatching(/on this same evidence stored nothing/) });
    expect(model.calls).toBe(1);
  });

  it("an attempt that stored nothing is evidence about that way of asking only: asked another way since, the same evidence is sent again", async () => {
    let fail = true;
    const model = createModelDouble({ fail: (call) => (call.roleId === "cmo" && fail ? new ModelUnavailable("timeout", "no answer in time") : undefined) });
    h = await harness({ adapters: [], handlers: coreHandlers, model, certify: true });
    await world();
    expect((await runNow(h!, "strategy")).result).toMatchObject({ stored: false, code: "timeout" });
    const [problem] = await h!.su<{ id: string; scope: string }>(`select id, scope from ov.exceptions where kind = 'strategy' and state = 'open'`);
    // The record names the evidence and the way it was asked.
    expect(problem!.scope).toMatch(/^strategy:[0-9a-f]{16}:[0-9a-f]{8}$/);
    fail = false;
    h!.clock.advance(3600);
    // Asked the same way, the same evidence is not sent again, although the model would answer now.
    expect((await runNow(h!, "strategy")).result).toMatchObject({ skipped: expect.stringMatching(/on this same evidence stored nothing/) });
    expect(model.calls).toBe(1);
    // The attempt as an earlier release recorded it: under the evidence alone (it asked at another level, with less
    // time). That is not this request, so the job asks, whatever has arrived since, and the problem is closed.
    await h!.su(`update ov.exceptions set scope = $2 where id = $1`, [problem!.id, problem!.scope.split(":").slice(0, 2).join(":")]);
    const again = await runNow(h!, "strategy");
    expect(again.result).toMatchObject({ version: 1 });
    expect(model.calls).toBe(2);
    expect(await h!.su(`select 1 from ov.exceptions where kind = 'strategy' and state = 'open'`)).toHaveLength(0);
  });

  it("when a model may have answered before the provider refused the next one, the job has asked: it ends and is not put off to ask again", async () => {
    const SECOND = "test-double/second-1";
    let n = 0;
    // The first model asked runs out of time (it may have been answering); the provider then refuses the account.
    const model = createModelDouble({ fail: (call) => (call.roleId !== "cmo" ? undefined : ++n === 1 ? new ModelUnavailable("timeout", "no answer in time") : new ModelUnavailable("provider_refused", "402 Insufficient funds")) });
    h = await harness({ adapters: [], handlers: coreHandlers, model, certify: true });
    await h.deps.db.tx("ov_gate", async (c) => {
      await c.query(`insert into ov.settings (key, value) values ('model.candidates', $1) on conflict (key) do update set value = excluded.value`, [JSON.stringify({ default: [MODEL_DOUBLE_ID], strategy: [MODEL_DOUBLE_ID, SECOND] })]);
      await issueCertificates(c, { capability: "strategy", modelId: SECOND, report: { fixture: "strategy test" }, at: h!.clock.now() });
    });
    await world();
    const ran = await runNow(h!, "strategy");
    expect((await h!.su<{ status: string }>(`select status from ov.role_runs where job_id = $1`, [ran.id])).map((r) => r.status).sort()).toEqual(["timeout", "unavailable"]);
    expect(ran.state).toBe("succeeded");
    expect(ran.result).toMatchObject({ stored: false, reason: CUT_SHORT, code: "unavailable" });
    expect(model.calls).toBe(2);
    expect(await h!.su(`select kind from ov.exceptions where state = 'open'`)).toEqual([{ kind: "strategy" }]);
    expect(await strategies()).toHaveLength(0);
  });

  it("a call the provider took and then cut off may have been paid for: it is an attempt, and the job does not ask again by itself", async () => {
    // The provider answers with a fault of its own, but only after the call has run for most of a minute: a model may
    // have been working on it by then. (The length of a call is measured on the machine's clock, moved here.)
    const real = Date.now.bind(Date);
    let passed = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => real() + passed);
    try {
      const model = createModelDouble({ fail: (call) => (call.roleId === "cmo" ? ((passed += 45_000), new ModelUnavailable("server", "504 the upstream took too long")) : undefined) });
      h = await harness({ adapters: [], handlers: coreHandlers, model, certify: true });
      await world();
      const ran = await runNow(h!, "strategy");
      expect((await h!.su<{ status: string; long: boolean }>(`select status, duration_ms >= 30000 as long from ov.role_runs where job_id = $1`, [ran.id]))).toEqual([{ status: "unavailable", long: true }]);
      // Not put off to ask again: the job ends, and the problem is recorded as for any attempt that stored nothing.
      expect(ran.state).toBe("succeeded");
      expect(ran.result).toMatchObject({ stored: false, reason: CUT_SHORT, code: "unavailable" });
      expect(await h!.su(`select kind, summary from ov.exceptions where state = 'open'`)).toEqual([{ kind: "strategy", summary: `No new marketing strategy was stored. ${CUT_SHORT}` }]);
      expect(model.calls).toBe(1);
      h!.clock.advance(6 * 3600);
      expect((await runNow(h!, "strategy")).result).toMatchObject({ skipped: expect.stringMatching(/on this same evidence stored nothing/) });
      expect(model.calls).toBe(1);
    } finally {
      clock.mockRestore();
    }
  });

  it("the same fault answered at once is a wait: only the length of the call tells the two apart", async () => {
    let down = true;
    const model = createModelDouble({ fail: (call) => (down && call.roleId === "cmo" ? new ModelUnavailable("server", "503 no capacity") : undefined) });
    h = await harness({ adapters: [], handlers: coreHandlers, model, certify: true });
    await world();
    const waiting = await runNow(h!, "strategy");
    expect(waiting.state).toBe("deferred");
    // Had that call lasted long enough for a model to have worked on it, the job would have asked: at its next look
    // it does not ask a second time.
    await h!.su(`update ov.role_runs set duration_ms = 30000 where job_id = $1`, [waiting.id]);
    down = false;
    await untilDue(waiting.id);
    const again = await runQueued(h!, "strategy");
    expect(again.map((r) => [r.id, r.state])).toEqual([[waiting.id, "succeeded"]]);
    expect(again[0]!.result).toMatchObject({ stored: false, reason: expect.stringMatching(/^This job already asked the model once/) });
    expect(model.calls).toBe(1);
    expect((await h!.su<{ kind: string }>(`select kind from ov.exceptions where state = 'open'`)).map((e) => e.kind)).toEqual(["strategy"]);
  });

  it("strategy runs that fall due together do not each ask the model: one goes on and the others give way", async () => {
    const { model } = await boot();
    await world();
    const { runJob } = await import("../../src/engine/runner");
    /** A job as the pulse leaves it when it claims several at once: running, not yet started. */
    const claimed = async (key: string, payload: Record<string, unknown>, createdSecondsAgo: number) => {
      const now = h!.clock.now();
      return (await h!.su<{ id: string }>(`insert into ov.jobs (key, class, payload, state, due_at, lease_no, lease_until, attempts, fairness_key, created_at, updated_at) values ($1, 'strategy', $2, 'running', $3, 1, $4, 1, 'strategy', $5, $3) returning id`, [key, JSON.stringify(payload), now, new Date(now.getTime() + 600_000), new Date(now.getTime() - createdSecondsAgo * 1000)]))[0]!.id;
    };
    const result = async (id: string) => (await h!.su<{ result: Record<string, any> }>(`select result from ov.jobs where id = $1`, [id]))[0]!.result;

    // Two scheduled runs claimed in the same pulse. Whichever starts first, the older one writes and the newer gives way.
    const older = await claimed("test:together:older", {}, 120);
    const newer = await claimed("test:together:newer", {}, 0);
    await runJob(h!.deps, coreHandlers, newer, 1);
    expect(await result(newer)).toEqual({ skipped: "another strategy run is under way" });
    expect(calls(model)).toBe(0);
    await runJob(h!.deps, coreHandlers, older, 1);
    expect(await result(older)).toMatchObject({ version: 1, trigger: "first" });
    expect(calls(model)).toBe(1);

    // A scheduled run and the owner's request claimed together: only the owner's asks the model.
    h!.clock.advance(3600);
    const scheduled = await claimed("test:together:scheduled", {}, 120);
    const owner = await claimed("test:together:owner", { trigger: "owner" }, 0);
    await runJob(h!.deps, coreHandlers, scheduled, 1);
    expect(await result(scheduled)).toEqual({ skipped: "unchanged" });
    await runJob(h!.deps, coreHandlers, owner, 1);
    expect(await result(owner)).toMatchObject({ version: 2, trigger: "owner" });
    expect(calls(model)).toBe(2);
    // A run whose time ran out is no longer under way: it does not hold the next scheduled run back.
    const dead = await claimed("test:together:dead", {}, 300);
    await h!.su(`update ov.jobs set lease_until = $2 where id = $1`, [dead, new Date(h!.clock.now().getTime() - 1000)]);
    expect((await runNow(h!, "strategy")).result).toEqual({ skipped: "unchanged" });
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
