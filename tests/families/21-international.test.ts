/**
 * Family 21, international and experiments (plan section 12):
 * - A UK buyer trial uses British spelling: the localiser's copy is checked for American forms, and a word it missed
 *   is put right before anything is sent.
 * - A localized link-free awareness campaign runs with no landing page and is reported as awareness, not visits.
 * - A trial with sparse evidence is limited (to the sample its own decision needs), labelled as an assumption on the
 *   experiment and on every work order in it, and scaled only on verified results: more work for the country waits
 *   while the decision is pending and runs once verified outcomes held up.
 * - A trial to recruit sellers in a new country is refused: seller interest from a country is never counted as its
 *   demand, and a country item worded to recruit stops at the intake gate.
 */
import { describe, expect, it } from "vitest";
import { expectRecruitmentStopped, familyWorld, HOUR, sentWith, type FamilyWorld } from "./kit";
import { periodSummary, summaryText } from "../../src/engine/pipeline/reports";

const F21 = "21-international-experiments";
const SOCIAL: Record<string, [string, string[]]> = {
  "x-legiit": ["x", ["x.posts.create"]],
  "threads-legiit": ["threads", ["threads.posts.create"]],
  "facebook-legiit": ["facebook", ["facebook.page.posts.create"]],
};
const UK = "UKTWENTYONE";

async function world(): Promise<FamilyWorld> {
  const w = await familyWorld();
  for (const [id, [channel, ops]] of Object.entries(SOCIAL)) {
    await w.account(id, channel, ops);
    await w.choice("posting.max_per_day", `account:${id}`, 8);
    // Results are evaluated four days after delivery (readings at one, two, four and eight days).
    await w.choice("measurement.evaluate_after_hours", `account:${id}`, 96);
  }
  // The sample a decision needs, recorded as an operating choice: the trial's bound comes from it.
  await w.choice("learning.min_sample", "global", 2);
  await w.choice("schedule.cadence_seconds", "schedule:learn", 3600);
  return w;
}

/** Earlier verified buyer work on the trial's accounts, with the engagements each post earned. */
async function baseline(w: FamilyWorld, engagements: (i: number) => number) {
  await w.ingest("02-research-listening", [{ kind: "question", summary: "BASETWENTYONE Who can recommend an SEO agency for a dentist?", meta: { buyerIntent: "buyer" } }]);
  await w.run(10);
  await w.ingest("02-research-listening", [{ kind: "question", summary: "BASETWENTYONE Any good freelancer for technical SEO audits?", meta: { buyerIntent: "buyer" } }]);
  await w.run(10);
  const base = sentWith(w, "BASETWENTYONE");
  expect(base.length).toBeGreaterThanOrEqual(2);
  for (const [i, p] of base.entries()) w.metrics.set(p.externalId, { engagements: engagements(i) });
}

/** Country-tagged findings from one fixture source per family id (two ids make two independent sources). */
async function evidence(w: FamilyWorld) {
  // The home market is where most country-tagged findings come from (here the US); it is never assumed.
  await w.ingest("22-operations-qa", [1, 2, 3, 4].map((i) => ({ kind: "question", summary: `US buyer question ${i} about hiring SEO help`, meta: { country: "US", buyerIntent: "buyer" } })));
  // UK buyers, seen by two independent sources.
  await w.ingest(F21, [{ kind: "question", summary: `${UK} Looking to hire an SEO freelancer to optimize and prioritize our product catalog pages for Google UK`, meta: { country: "GB", buyerIntent: "buyer" } }]);
  await w.ingest("22-operations-qa", [{ kind: "question", summary: "Need help with local SEO for a London shop", meta: { country: "GB", buyerIntent: "buyer" } }]);
  // Seller interest from Germany, also from two sources: never demand, so no trial and nothing sent.
  await w.ingest(F21, [{ kind: "question", summary: "DETWENTYONE How do I start selling my SEO services on Legiit from Germany?", meta: { country: "DE" } }]);
  await w.ingest("22-operations-qa", [{ kind: "question", summary: "DETWENTYONE Werden Sie Verkäufer auf Legiit in Berlin", meta: { country: "DE" } }]);
}

async function activateCountrySource(w: FamilyWorld) {
  await w.run(1);
  const src = (await w.q(`select id from ov.sources where kind = 'international.signals' and family = $1`, [F21]))[0];
  expect(src, "the international signals source exists").toBeTruthy();
  await w.choice("schedule.cadence_seconds", `source:${src.id}`, 3600);
  await w.h.su(`update ov.sources set active = true, next_run_at = $2 where id = $1`, [src.id, w.h.clock.now()]);
}

const ukWork = (w: FamilyWorld) => w.q(`select w.id, w.state, w.is_trial, w.channel, w.destination_url, w.variant, w.meta from ov.work_orders w join ov.opportunities o on o.id = w.opportunity_id where w.family = $1 and o.meta->>'country' = 'GB' order by w.created_at, w.channel`, [F21]);
const ukPosts = (w: FamilyWorld) => sentWith(w, UK);

describe("family 21: international and experiments", () => {
  it("runs a UK buyer trial: bounded and labelled, British spelling, link-free, awareness not visits, scaled only on verified results", async () => {
    const w = await world();
    // Earlier verified buyer work on the same accounts, with its own results: the comparison a scaling decision needs.
    await baseline(w, (i) => 9 + (i % 3));
    // The trial starts days later, so the daily report below covers the trial's posts alone.
    w.h.clock.advance(3 * 24 * HOUR);
    await evidence(w);
    await activateCountrySource(w);
    await w.run(12);

    // One country opportunity, for the UK buyers; none for the seller interest from Germany.
    const opps = await w.q(`select id, angle, locale, state, decision, audience_intents from ov.opportunities where family = $1 order by created_at`, [F21]);
    expect(opps.map((o) => o.locale)).toEqual(["en-GB"]);
    expect(opps[0].angle).toContain(UK);
    expect(opps[0].audience_intents).toEqual(["buyers_of_services"]);
    expect(await w.q(`select id from ov.findings where kind = 'country_opportunity' and meta->>'country' = 'DE'`)).toEqual([]);

    // Sparse evidence: one trial for the UK, labelled as an assumption, limited to the recorded sample (two items)
    // although three networks were granted.
    const exp = await w.q(`select id, subject, state, min_sample, metric, hypothesis, arms, result from ov.experiments`);
    expect(exp).toHaveLength(1);
    expect(exp[0]).toMatchObject({ subject: "country:GB", state: "running", min_sample: 2, metric: "engagements" });
    expect(exp[0].result).toMatchObject({ status: "labelled_assumption", bound: 2 });
    expect(exp[0].arms[0].assumption).toMatch(/^Labelled assumption: buyers in GB respond to localized \(en-GB\) link-free posts/);
    const first = await ukWork(w);
    expect(first).toHaveLength(2);
    for (const wo of first) {
      expect(wo.is_trial).toBe(true);
      expect(wo.meta.experiment).toMatchObject({ id: exp[0].id, country: "GB", bound: 2, scaled: false });
      expect(wo.meta.experiment.assumption).toMatch(/^Labelled assumption/);
      // No landing page: link-free by design.
      expect(wo.destination_url).toBeNull();
      expect(wo.variant).toMatchObject({ link: false });
    }
    expect(opps[0].decision.experiment).toMatchObject({ id: exp[0].id, scaled: false });

    // British spelling, including words the localiser missed on its first pass (prioritise, catalogue), and no link.
    const posts = ukPosts(w);
    expect(posts).toHaveLength(2);
    for (const p of posts) {
      const text = JSON.stringify(p.payload);
      expect(text).toMatch(/optimise/);
      expect(text).toMatch(/prioritise/);
      expect(text).toMatch(/catalogue/);
      expect(text).not.toMatch(/optimize|prioritize|\bcatalog\b/);
      expect(text).not.toMatch(/https?:\/\//);
    }
    // Nothing for Germany's seller interest ever reached a provider.
    expect(sentWith(w, "DETWENTYONE")).toEqual([]);
    expect(w.writes.filter((x) => /germany|berlin|verk(ä|a)ufer/i.test(JSON.stringify(x.payload)))).toEqual([]);

    // Reported as awareness, by locale, and never as visits.
    const aware = await w.q(`select kind, locale, channel, campaign_id from ov.awareness where campaign_id = any($1::text[]) order by channel`, [first.map((x) => String(x.id))]);
    expect(aware.map((a) => [a.kind, a.locale])).toEqual([["own_post", "en-GB"], ["own_post", "en-GB"]]);
    expect(new Set(aware.map((a) => a.campaign_id))).toEqual(new Set(first.map((x) => x.id)));
    expect((await w.q(`select count(*)::int n from ov.visits`))[0].n).toBe(0);
    const report = await w.h.deps.db.tx("ov_app", (c) => periodSummary(c, new Date(w.h.clock.now().getTime() - 48 * HOUR * 1000), w.h.clock.now()));
    expect(report.awareness).toMatchObject({ verifiedMentions: 2, byKind: { own_post: 2 }, byLocale: { "en-GB": 2 } });
    const text = summaryText("daily", report);
    expect(text).toMatch(/Link-free awareness \(not visits\): 2 \(by locale: en-GB 2\)/);
    expect(text).not.toMatch(/Visits: [1-9]/);

    // A week later the UK evidence opens a new opportunity. With no verified outcome yet, the trial is still pending:
    // nothing more is planned for the country (the bound holds) and the hold says why.
    w.h.clock.advance(7 * 24 * HOUR);
    await w.ingest(F21, [{ kind: "question", summary: `${UK} Need help to organize link building for our UK store`, meta: { country: "GB", buyerIntent: "buyer" } }]);
    await w.run(6);
    const held = (await w.q(`select id, state, decision from ov.opportunities where family = $1 order by created_at`, [F21]))[1];
    expect(held, "a second UK opportunity").toBeTruthy();
    expect(held.state).toBe("scored");
    expect(held.decision.reason).toMatch(/^trial bound reached for GB: 2 of 2 item\(s\) planned; more waits for the decision on verified results/);
    expect(await ukWork(w)).toHaveLength(2);
    expect(ukPosts(w)).toHaveLength(2);
    expect((await w.q(`select state from ov.experiments`))[0].state).toBe("running");

    // Verified outcomes arrive for both trial posts (read at the eight-day reading); learning decides on them, and
    // the country scales.
    for (const p of posts) w.metrics.set(p.externalId, { engagements: 14 });
    await w.run(30);
    const decided = (await w.q(`select state, result from ov.experiments`))[0];
    expect(decided.state).toBe("decided");
    expect(decided.result).toMatchObject({ scale: true, n: 2, metric: "engagements", decidedOn: "verified outcomes" });
    // The held opportunity now runs on every granted network, as ordinary (not trial) work for a scaled country.
    const after = await ukWork(w);
    expect(after.length).toBe(5);
    const scaled = after.filter((x) => x.meta.experiment?.scaled === true);
    expect(scaled).toHaveLength(3);
    for (const wo of scaled) expect(wo.meta.experiment.assumption).toBeNull();
    expect(ukPosts(w).length).toBe(5);
    expect(ukPosts(w).every((p) => /organise|optimise/.test(JSON.stringify(p.payload)))).toBe(true);
  }, 600_000);

  it("does not scale a country on its own outcomes with no comparable earlier work: extended, still a labelled trial", async () => {
    const w = await world();
    await evidence(w);
    await activateCountrySource(w);
    await w.run(12);
    const posts = ukPosts(w);
    expect(posts).toHaveLength(2);
    // Good-looking outcomes, but nothing on the same accounts or channels to compare them with: no decline could be
    // seen, which is not evidence that the country works (OD-22).
    for (const p of posts) w.metrics.set(p.externalId, { engagements: 14 });
    w.h.clock.advance(7 * 24 * HOUR);
    await w.run(30);
    const e = (await w.q(`select state, result from ov.experiments where subject = 'country:GB'`))[0];
    expect(e.state).toBe("running");
    expect(e.result.scale).toBeUndefined();
    expect(e.result.status).toBe("labelled_assumption");
    expect(e.result.extended.at(-1).why).toMatch(/insufficient evidence/);
    expect(e.result.checks).toMatchObject({ delivered: 2, compared: false, improvement: "not_compared" });
    expect(ukPosts(w)).toHaveLength(2);
  }, 600_000);

  it("does not scale a country whose trial results fell below the same accounts' other work", async () => {
    const w = await world();
    // Earlier verified buyer work on the same accounts, with its own results: the comparison the decision uses.
    await baseline(w, (i) => 20 + (i % 3));

    await evidence(w);
    await activateCountrySource(w);
    await w.run(12);
    const posts = ukPosts(w);
    expect(posts).toHaveLength(2);
    for (const p of posts) w.metrics.set(p.externalId, { engagements: 1 });
    // Four days on, the trial's outcomes and the earlier work have matured.
    w.h.clock.advance(4 * 24 * HOUR);
    await w.run(6);
    const decided = (await w.q(`select state, result from ov.experiments where subject = 'country:GB'`))[0];
    expect(decided.state).toBe("decided");
    expect(decided.result).toMatchObject({ scale: false, n: 2 });
    expect(decided.result.why).toMatch(/results per item fell during the trial/);
    expect(decided.result.reopenAt).toBeTruthy();

    // New UK evidence is held with the reason, and nothing more is sent for the country.
    w.h.clock.advance(7 * 24 * HOUR);
    await w.ingest(F21, [{ kind: "question", summary: `${UK} Need help to organize link building for our UK store`, meta: { country: "GB", buyerIntent: "buyer" } }]);
    await w.run(6);
    const held = (await w.q(`select state, decision from ov.opportunities where family = $1 order by created_at`, [F21]))[1];
    expect(held.decision.reason).toMatch(/^the trial for GB concluded on \d{4}-\d{2}-\d{2} without scaling/);
    expect(ukPosts(w)).toHaveLength(2);
  }, 600_000);

  it("refuses a trial to recruit sellers in a new country, while a buyer trial in another country runs", async () => {
    const w = await world();
    // A country item worded to recruit sellers stops at the intake gate: no trial is opened and nothing is sent.
    const r = await w.ingest(F21, [{ kind: "country_opportunity", summary: "Demand from ES seen in 3 findings across 2 sources", quote: "ESTWENTYONE Hazte vendedor en Legiit y empieza a vender tus servicios de SEO", meta: { country: "ES", buyerIntent: "unknown" } }]);
    expect(r).toEqual({ opportunities: 0, retired: 1 });
    // The look-alike buyer item for another country (hiring a freelancer) stays eligible and runs as a bounded trial.
    expect(await w.ingest(F21, [{ kind: "country_opportunity", summary: "Demand from AU seen in 3 findings across 2 sources", quote: "AUTWENTYONE Hire an SEO freelancer for a Sydney trades business", meta: { country: "AU", buyerIntent: "buyer" } }])).toEqual({ opportunities: 1, retired: 0 });
    await w.run(10);
    await expectRecruitmentStopped(w, "ESTWENTYONE");
    expect((await w.q(`select subject from ov.experiments order by subject`)).map((e) => e.subject)).toEqual(["country:AU"]);
    expect(sentWith(w, "AUTWENTYONE")).toHaveLength(2);
    // Seller interest from a country never becomes its demand (the German findings open no country item).
    await evidence(w);
    await activateCountrySource(w);
    await w.run(3);
    expect(await w.q(`select id from ov.opportunities where meta->>'country' = 'DE'`)).toEqual([]);
    expect(sentWith(w, "DETWENTYONE")).toEqual([]);
  }, 600_000);
});
