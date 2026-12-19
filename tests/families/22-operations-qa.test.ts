/**
 * Family 22, operations, analytics and QA (plan section 12; brief section 7 and scenario 3; OD-05, OD-06, OD-11,
 * OD-20, OD-24). The arithmetic runs on what the system stored, end to end: sessions come in through the analytics
 * read, are classified one by one from their own evidence, and the reports compute the funnel from the visit ledger.
 * - 120 sessions on a paid campaign Overvoid launched: 10 bots, 5 staff, 5 previews and 10 without instrumentation
 *   give 100 eligible, 90 measurable and 36 qualified; with $180 of platform-reported spend that is 90% coverage, a 40%
 *   qualified visit rate and $5 per qualified visit. Replaying the reading changes none of it; clicks and impressions
 *   create no visits; zero and missing denominators read unknown with their reason. The fully loaded figure declares
 *   what it includes and stays unknown while any included cost is.
 * - With no analytics source, visits read unknown and only the decisions that need them wait.
 * - Destinations and visitors are split from each visit's own evidence, never from the campaign; link-free awareness
 *   is not visits; seller and unclear registrations are recorded as excluded and earn nothing.
 * - An operating value with no recorded basis is refused, the scheduler interval included.
 * Seller rule: a recruitment angle stops at intake; the look-alike buyer angle is launched.
 */
import { describe, expect, it } from "vitest";
import { expectRecruitmentStopped, familyWorld, type FamilyWorld } from "./kit";
import * as write from "../../src/web/dashboard/write";
import { periodSummary, summaryText } from "../../src/engine/pipeline/reports";
import { recordAwareness } from "../../src/measurement/awareness";
import { requireChoice, NoOperatingChoice, validateChoice, type OperatingChoice } from "../../src/core/operating-choices";
import { loadChoices, writeChoiceVersion } from "../../src/engine/choices";
import type { DiscoveryItem } from "../../src/providers/types";

const SEO = "https://legiit.com/categories/seo";

async function launchPaid(w: FamilyWorld) {
  await w.account("gads-legiit", "google_ads", ["googleads.campaigns.create", "googleads.campaigns.pause", "googleads.reporting.read"]);
  await w.h.su(`update ov.accounts set meta = '{"currency":"USD","googleAds":{"loginCustomerId":"1234567890"}}' where id = 'gads-legiit'`);
  await w.choice("learning.min_sample", "account:gads-legiit", 100);
  await w.choice("measurement.evaluate_after_hours", "account:gads-legiit", 12);
  await w.destination({ url: SEO, product: "marketplace" });
  const angle = (summary: string, keywords: string[]) => ({ kind: "proven_angle", summary, products: ["marketplace"], meta: { destination: SEO, keywords, country: "US", organicChannel: "x", value: 14, actionId: `organic-${keywords[0]}` } });
  const r = await w.ingest("13-paid", [
    angle("Proven on x: LOOKALIKE-TWENTYTWO hire an SEO freelancer who audits your agency's client sites", ["hire seo freelancer"]),
    angle("Proven on x: RECRUIT-TWENTYTWO start selling your SEO services on Legiit and find freelance work", ["sell seo services"]),
  ]);
  expect(r.retired).toBe(1);
  await expectRecruitmentStopped(w, "RECRUIT-TWENTYTWO");
  for (let i = 0; i < 12 && !(await w.q(`select id from ov.paid_proposals`)).length; i++) await w.run(1);
  const s = await w.session("purchase_approver", true);
  for (const p of await w.q(`select id from ov.paid_proposals where 'amount' = any(needs)`)) await write.setPaidValues(w.h.t.db, s, p.id, { amountMinor: 50_000 }, w.h.clock.now());
  for (let i = 0; i < 12 && (await w.q(`select id from ov.jobs where class = 'paid_version' and state <> 'succeeded'`)).length; i++) await w.run(1);
  for (let i = 0; i < 6 && !(await w.waiting("google_ads")).length; i++) await w.run(1);
  const held = await w.waiting("google_ads");
  expect(held).toHaveLength(1);
  expect(held[0]!.requirements).toEqual(["purchase"]);
  await w.decide([held[0]!.id], "approve", "purchase_approver");
  for (let i = 0; i < 6 && !(await w.q(`select id from ov.managed_campaigns`)).length; i++) await w.run(1);
  const mc = (await w.q(`select m.*, a.work_order_id from ov.managed_campaigns m join ov.actions a on a.id = m.launch_action_id`))[0];
  expect(mc).toMatchObject({ platform: "google_ads", state: "active" });
  expect(w.writes.filter((x) => x.op === "googleads.campaigns.create")).toHaveLength(1);
  return mc as { id: string; external_campaign_id: string; launch_action_id: string; work_order_id: string };
}

/** One analytics session as the read reports it. */
function session(id: string, landingUrl: string, meta: Record<string, unknown>, at: Date): DiscoveryItem {
  return { externalId: id, observedAt: at.toISOString(), url: landingUrl, text: "", kind: "session", meta: { eventId: id, landingUrl, source: "ga4", ...meta } } as DiscoveryItem;
}

/** The 120-session fixture from the brief: 10 bots, 5 staff, 5 previews, 10 without instrumentation, 36 qualified. */
function fixture120(landingUrl: string, at: Date): DiscoveryItem[] {
  const out: DiscoveryItem[] = [];
  let n = 0;
  const add = (count: number, meta: Record<string, unknown>) => {
    for (let i = 0; i < count; i++) out.push(session(`ga4:f22:${n++}`, landingUrl, meta, at));
  };
  add(10, { filter: "bot", engagementSeconds: 40, pageViews: 3 });
  add(5, { filter: "staff", engagementSeconds: 40, pageViews: 3 });
  add(5, { filter: "preview", engagementSeconds: 40, pageViews: 3 });
  add(10, {}); // reached the page, but the session carries no engagement data: not measurable
  add(36, { engagementSeconds: 45, pageViews: 3 });
  add(54, { engagementSeconds: 3, pageViews: 1 });
  return out;
}

async function collectVisits(w: FamilyWorld) {
  await w.h.su(`insert into ov.jobs (key, class, payload, due_at) values ($1, 'visits_collect', '{}', $2)`, [`visits:f22:${w.h.clock.now().toISOString()}`, w.h.clock.now()]);
  await w.run(1);
}

const summary = (w: FamilyWorld, start: Date) => w.h.deps.db.tx("ov_app", (c) => periodSummary(c, start, w.h.clock.now()));

describe("family 22: operations, analytics and QA", () => {
  it("120 sessions give 90% coverage, a 40% qualified visit rate and $5 per paid qualified visit; replays, clicks and impressions change nothing; unknowns stay explicit", async () => {
    const w = await familyWorld();
    const start = w.h.clock.now();
    await w.account("ga-legiit", "analytics", ["ga4.sessions.read"]);
    const mc = await launchPaid(w);

    // Before any reading: every rate is unknown with its reason, never zero.
    let b = await summary(w, start);
    expect((b.visits as any).funnel.overall.coverage).toEqual({ kind: "unknown", reason: "coverage: zero denominator" });
    expect((b.visits as any).funnel.overall.qualifiedVisitRate).toEqual({ kind: "unknown", reason: "qualified visit rate: zero denominator" });
    let paid = b.paid.campaigns.find((p) => p.managedCampaignId === mc.id)!;
    expect(paid.spendMinor).toBeNull();
    expect(paid.costPerQualifiedVisit).toEqual({ kind: "unknown", reason: "spend not reported by the platform yet" });
    expect(paid.fullyLoaded.costPerQualifiedVisit.kind).toBe("unknown");

    // The platform reports $180, 140 clicks and 9,000 impressions. Clicks and impressions alone create no visits, and
    // with no qualified session yet the cost per qualified visit is a zero denominator, not a number.
    w.metrics.set(mc.external_campaign_id, { spend_minor: 18_000, clicks: 140, impressions: 9000 });
    for (let i = 0; i < 4 && (await w.q(`select spend_minor from ov.managed_campaigns where id = $1`, [mc.id]))[0].spend_minor === null; i++) await w.run(1);
    expect(Number((await w.q(`select spend_minor from ov.managed_campaigns where id = $1`, [mc.id]))[0].spend_minor)).toBe(18_000);
    expect(await w.q(`select count(*)::int n from ov.visits`)).toEqual([{ n: 0 }]);
    b = await summary(w, start);
    paid = b.paid.campaigns.find((p) => p.managedCampaignId === mc.id)!;
    expect(paid.costPerQualifiedVisit).toEqual({ kind: "unknown", reason: "cost per qualified visit: zero denominator" });

    // The analytics read reports the 120 sessions that landed through the campaign's tracked link.
    const landing = `${SEO}?ov_c=${mc.work_order_id}`;
    const items = fixture120(landing, w.h.clock.now());
    for (const item of items) w.pushInbound("ga4.sessions.read", item);
    await collectVisits(w);
    expect(await w.q(`select count(*)::int n, count(*) filter (where action_id = $1)::int paid from ov.visits`, [mc.launch_action_id])).toEqual([{ n: 120, paid: 120 }]);

    const check = async () => {
      const s = await summary(w, start);
      const f = (s.visits as any).funnel.overall;
      expect({ total: f.total, eligible: f.eligible, measurable: f.measurable, qualified: f.qualified }).toEqual({ total: 120, eligible: 100, measurable: 90, qualified: 36 });
      expect(f.filtered).toMatchObject({ bot: 10, staff: 5, preview: 5 });
      expect(f.coverage).toEqual({ kind: "value", value: 0.9 });
      expect(f.qualifiedVisitRate).toEqual({ kind: "value", value: 0.4 });
      const p = s.paid.campaigns.find((x) => x.managedCampaignId === mc.id)!;
      expect(p.sessions).toEqual({ total: 120, eligible: 100, measurable: 90, qualified: 36 });
      expect(p.coverage).toEqual({ kind: "value", value: 0.9 });
      expect(p.qualifiedVisitRate).toEqual({ kind: "value", value: 0.4 });
      expect(p.costPerQualifiedVisit).toEqual({ kind: "value", value: 5 });
      return s;
    };
    b = await check();
    const text = summaryText("daily", b);
    expect(text).toContain("Qualified visit rate 40%, measurement coverage 90%.");
    expect(text).toMatch(new RegExp(`Paid google_ads ${mc.external_campaign_id}: USD 5\\.00 per qualified visit \\(36 qualified\\)`));

    // Replaying the same reading changes none of it; more clicks and impressions change none of it either.
    for (const item of items) w.pushInbound("ga4.sessions.read", item);
    await collectVisits(w);
    w.metrics.set(mc.external_campaign_id, { spend_minor: 18_000, clicks: 400, impressions: 30_000 });
    await w.run(2);
    expect(await w.q(`select count(*)::int n from ov.visits`)).toEqual([{ n: 120 }]);
    b = await check();

    // The fully loaded figure: media plus the AI, creative, placement and other costs of this campaign's work. With no
    // recorded rates the included costs are unknown, so the figure is unknown with the reason rather than lower.
    const loaded0 = b.paid.campaigns[0]!.fullyLoaded;
    expect(loaded0.included.map((l) => l.category)).toEqual(["media", "ai", "creative", "placement", "other"]);
    expect(loaded0.included[0]).toMatchObject({ category: "media", amountMinor: 18_000, basis: "provider_report" });
    expect(loaded0.costPerQualifiedVisit.kind).toBe("unknown");
    expect((loaded0.costPerQualifiedVisit as any).reason).toMatch(/^incomplete cost: /);
    // An operator records the rates the providers publish (here, fixture rates); the figure is then computed.
    const models = (await w.q(`select distinct r.model_id from ov.role_runs r join ov.jobs j on j.id = r.job_id where j.payload->>'workOrderId' = $1`, [mc.work_order_id])).map((r) => r.model_id as string);
    const ops = (await w.q(`select distinct operation from ov.actions where work_order_id = $1 and submitted_at is not null`, [mc.work_order_id])).map((r) => r.operation as string);
    const src = { source: "fixture rate", readAt: "2027-01-04" };
    const rates = {
      models: Object.fromEntries(models.map((m) => [m, { inPerMTokMinor: 300, outPerMTokMinor: 1500, ...src }])),
      workflowPerThousandEventsMinor: { value: 2, ...src },
      renderPerCpuHourMinor: { value: 13, ...src },
      operations: Object.fromEntries(ops.map((o) => [o, { perCallMinor: 0, ...src }])),
    };
    await w.h.su(`insert into ov.settings (key, value) values ('cost.rates', $1) on conflict (key) do update set value = excluded.value`, [rates]);
    b = await check();
    const loaded = b.paid.campaigns[0]!.fullyLoaded;
    expect(loaded.included.every((l) => l.amountMinor !== null)).toBe(true);
    expect(loaded.totalMinor).toBe(loaded.included.reduce((s, l) => s + (l.amountMinor ?? 0), 0));
    expect(loaded.totalMinor!).toBeGreaterThanOrEqual(18_000);
    expect(loaded.costPerQualifiedVisit).toEqual({ kind: "value", value: loaded.totalMinor! / 100 / 36 });
    expect(loaded.included.find((l) => l.category === "placement")).toMatchObject({ amountMinor: 0, basis: "none" });

    // The campaign reached relevant people: the waste check found no reason to pause it.
    expect(w.writes.filter((x) => x.op === "googleads.campaigns.pause")).toEqual([]);
  });

  it("with no analytics source, visits read unknown and only visit-dependent decisions wait", async () => {
    const w = await familyWorld();
    const start = w.h.clock.now();
    const mc = await launchPaid(w);
    await w.account("x-legiit", "x", ["x.posts.create"]);
    await w.choice("posting.max_per_day", "account:x-legiit", 4);
    await w.choice("measurement.evaluate_after_hours", "account:x-legiit", 12);

    // Enough clicks for the waste decision, and no visit source: the decision waits for visit data instead of reading
    // the missing visits as zero (which would have paused a campaign with no qualified visit).
    w.metrics.set(mc.external_campaign_id, { spend_minor: 18_000, clicks: 200, impressions: 9000 });
    await w.run(3);
    const m = (await w.q(`select state, spend_minor, last_check from ov.managed_campaigns where id = $1`, [mc.id]))[0];
    expect(m.state).toBe("active");
    expect(Number(m.spend_minor)).toBe(18_000);
    expect(m.last_check.waste).toMatchObject({ waste: false, waits: "visit measurement" });
    expect(w.writes.filter((x) => x.op === "googleads.campaigns.pause")).toEqual([]);

    const b = await summary(w, start);
    expect(b.visits).toEqual({ status: "unknown", reason: "no analytics source connected; visit metrics read unknown and only visit-dependent decisions wait" });
    expect(b.paid.campaigns[0]!.costPerQualifiedVisit).toEqual({ kind: "unknown", reason: "visits not measured: no analytics source connected" });
    expect(summaryText("daily", b)).toContain("visits unknown (no analytics source)");

    // Unrelated work keeps going: buyer posts are produced, sent and verified.
    await w.ingest("02-research-listening", [{ kind: "question", summary: "OPSTWENTYTWO Who can recommend an SEO agency for a dentist?", meta: { buyerIntent: "buyer" } }]);
    await w.run(10);
    const posts = w.writes.filter((x) => x.op === "x.posts.create" && JSON.stringify(x.payload).includes("OPSTWENTYTWO"));
    expect(posts.length).toBeGreaterThan(0);
    expect((await w.q(`select count(*)::int n from ov.actions where channel = 'x' and state = 'verified'`))[0].n).toBeGreaterThan(0);

    // Learning holds back only the visit metric the posts declared, and never records it as zero.
    await w.run(14);
    await w.h.su(`insert into ov.jobs (key, class, payload, due_at) values ('learn:f22', 'learn', '{}', $1)`, [w.h.clock.now()]);
    await w.run(1);
    const learned = (await w.q(`select result from ov.jobs where key = 'learn:f22'`))[0].result;
    expect(learned.heldBack).toContain("x-legiit:qualified_visits");
    expect(await w.q(`select count(*)::int n from ov.action_metrics where metric like 'qualified_visits%'`)).toEqual([{ n: 0 }]);

    // A decision that needs no visits still acts: spend past the approved maximum stops the campaign.
    w.metrics.set(mc.external_campaign_id, { spend_minor: 60_000, clicks: 600, impressions: 30_000 });
    for (let i = 0; i < 6 && !w.writes.some((x) => x.op === "googleads.campaigns.pause"); i++) await w.run(1);
    expect(w.writes.filter((x) => x.op === "googleads.campaigns.pause")).toHaveLength(1);
  });

  it("splits destinations and visitors from each visit's own evidence, keeps awareness apart from visits and gives seller or unclear registrations no credit", async () => {
    const w = await familyWorld();
    const start = w.h.clock.now();
    await w.account("ga-legiit", "analytics", ["ga4.sessions.read"]);
    await w.h.su(`update ov.accounts set meta = '{"consentBasis":"site consent banner with analytics consent mode"}' where id = 'ga-legiit'`);
    await w.account("x-legiit", "x", ["x.posts.create"]);
    await w.choice("posting.max_per_day", "account:x-legiit", 4);
    await w.choice("measurement.evaluate_after_hours", "account:x-legiit", 12);
    await w.destination({ url: SEO, product: "marketplace" });
    await w.ingest("02-research-listening", [{ kind: "question", summary: "SPLITTWENTYTWO Who can recommend an SEO agency for a dentist?", products: ["marketplace"], meta: { buyerIntent: "buyer" } }]);
    await w.run(10);
    const post = (await w.q(`select a.id, a.work_order_id, w.destination_url from ov.actions a join ov.work_orders w on w.id = a.work_order_id where a.channel = 'x' and a.state = 'verified' order by a.verified_at limit 1`))[0];
    expect(post.destination_url).toBe(SEO);

    // One tracked link, visits on three destinations and with three kinds of evidence. The work's purpose plays no part.
    const now = w.h.clock.now();
    const at = (path: string) => `${path}${path.includes("?") ? "&" : "?"}ov_c=${post.work_order_id}`;
    const engaged = { engagementSeconds: 30, pageViews: 2 };
    const items: DiscoveryItem[] = [
      session("ga4:split:1", at("https://legiit.com/categories/seo"), { ...engaged, consent: "granted", firstPartyId: { seenBefore: false } }, now),
      session("ga4:split:2", at("https://legiit.com/categories/seo"), { ...engaged, consent: "granted", firstPartyId: { seenBefore: true } }, now),
      session("ga4:split:3", at("https://legiit.com/categories/seo"), { ...engaged }, now),
      session("ga4:split:4", at("https://legiitleads.com/plans"), { ...engaged, consent: "granted", firstPartyId: { seenBefore: true } }, now),
      session("ga4:split:5", at("https://example.org/guide"), { ...engaged, consent: "denied", firstPartyId: { seenBefore: true } }, now),
      session("ga4:split:6", at("https://legiit.com/categories/seo"), { ...engaged, filter: "link_scanner" }, now),
      // Registrations: a buyer's counts; a seller's and an unclear one are recorded as excluded.
      { externalId: "reg:1", observedAt: now.toISOString(), url: "", text: "", kind: "outcome", meta: { eventId: "reg:1", type: "registration", registrationType: "buyer", landingUrl: at("https://legiit.com/categories/seo") } } as DiscoveryItem,
      { externalId: "reg:2", observedAt: now.toISOString(), url: "", text: "", kind: "outcome", meta: { eventId: "reg:2", type: "registration", registrationType: "seller", landingUrl: at("https://legiit.com/categories/seo") } } as DiscoveryItem,
      { externalId: "reg:3", observedAt: now.toISOString(), url: "", text: "", kind: "outcome", meta: { eventId: "reg:3", type: "registration", landingUrl: at("https://legiit.com/categories/seo") } } as DiscoveryItem,
      { externalId: "reg:4", observedAt: now.toISOString(), url: "", text: "", kind: "outcome", meta: { eventId: "reg:4", type: "first_service_listing", landingUrl: at("https://legiit.com/categories/seo") } } as DiscoveryItem,
    ];
    for (const item of items) w.pushInbound("ga4.sessions.read", item);
    await collectVisits(w);

    // A placement elsewhere that shows the post without a link: awareness, not a visit.
    expect(await w.h.deps.db.tx("ov_reconciler", (c) => recordAwareness(c, { actionId: post.id, kind: "placement", url: "https://blog.example/roundup-dentist-seo", outlet: "blog.example", now: w.h.clock.now() }))).toBe(true);

    const b = await summary(w, start);
    const v = b.visits as any;
    expect(v.byDestination).toEqual({
      legiit_com: { new: 1, returning: 1, unknown: 1, qualified: 3, filtered: 1 },
      legiit_leads: { new: 0, returning: 1, unknown: 0, qualified: 0, filtered: 0 },
      other: { new: 0, returning: 0, unknown: 1, qualified: 0, filtered: 0 },
    });
    // The post's own destination group is the one its qualified visits count for.
    expect(v.funnel.byDestination.legiit_com.qualifiedVisitRate).toEqual({ kind: "value", value: 1 });
    expect(v.funnel.byDestination.legiit_leads.qualifiedVisitRate).toEqual({ kind: "value", value: 0 });
    expect(b.awareness.verifiedMentions).toBe(1);
    expect(await w.q(`select count(*)::int n from ov.visits`)).toEqual([{ n: 6 }]);
    expect(b.excludedOutcomes.count).toBe(3);
    expect((await w.q(`select type, registration_type, excluded from ov.outcomes order by event_id`)).map((o) => [o.type, o.registration_type, o.excluded])).toEqual([
      ["registration", "buyer", false],
      ["registration", "seller", true],
      ["registration", "unknown", true],
      ["first_service_listing", null, true],
    ]);
    const text = summaryText("weekly", b);
    expect(text).toContain("legiit_com: 1 new / 1 returning / 1 unknown (3 qualified)");
    expect(text).toContain("legiit_leads: 0 new / 1 returning / 0 unknown (0 qualified)");
    expect(text).toContain("Link-free awareness (not visits): 1");

    // In learning, the post's registrations count only the buyer's.
    w.metrics.set(String((await w.q(`select external_id from ov.actions where id = $1`, [post.id]))[0].external_id), { engagements: 9 });
    await w.run(14);
    const { loadResults } = await import("../../src/engine/pipeline/learn");
    const results = await w.h.deps.db.tx("ov_learning", (c) => loadResults(c, w.h.clock.now(), ["simulated"], () => 12, true));
    const r = results.find((x) => x.actionId === post.id)!;
    expect(r.metrics).toMatchObject({ registrations: 1, qualified_visits: 3, qualified_visits_new: 1, qualified_visits_returning: 1, qualified_visits_unknown: 1 });
  });

  it("refuses an operating value with no recorded basis, the scheduler interval included", async () => {
    const w = await familyWorld();
    const now = () => w.h.clock.now();
    const owner = await w.session("owner");
    const base = { scope: "global", unit: "seconds", status: "labelled_assumption", basis: { providerRequirements: [], research: [], firstParty: [] }, method: "", changeTrigger: "", rationale: "", uncertainty: "", applicability: "" };

    // A value with no method, trigger, rationale, uncertainty or applicability is not a record.
    await expect(write.setOperatingChoice(w.h.t.db, owner, { ...base, key: "posting.max_per_day", scope: "account:x-legiit", value: 6, unit: "posts per day" }, now())).rejects.toThrow(/not recorded: method missing; change trigger missing; rationale missing; uncertainty missing; applicability missing/);
    // A verified value needs a source or the account's own data.
    await expect(
      write.setOperatingChoice(w.h.t.db, owner, { ...base, key: "posting.max_per_day", scope: "account:x-legiit", value: 6, unit: "posts per day", status: "verified", method: "m", changeTrigger: "t", rationale: "r", uncertainty: "u", applicability: "x-legiit" }, now()),
    ).rejects.toThrow(/verified or trial value needs at least one source/);
    // The scheduler interval rests on the host's documented scheduling or on measurements, even as an assumption.
    const pulse = { ...base, key: "scheduler.pulse_interval_seconds", value: 300, method: "every five minutes", changeTrigger: "observed latency", rationale: "a common default", uncertainty: "high", applicability: "this deployment" };
    await expect(write.setOperatingChoice(w.h.t.db, owner, pulse, now())).rejects.toThrow(/the scheduler interval needs the selected host's documented scheduling/);
    const before = (await w.q(`select value, version from ov.operating_choices where key = 'scheduler.pulse_interval_seconds' and superseded_at is null`))[0];
    // The database refuses it too, whoever writes it.
    await expect(
      w.h.su(`insert into ov.operating_choices (key, scope, version, value, unit, status, basis, method, change_trigger, rationale, uncertainty, applicability, evidence_class, created_by) values ('scheduler.pulse_interval_seconds', 'global', 99, '300', 'seconds', 'labelled_assumption', '{"providerRequirements":[],"research":[],"firstParty":[]}', 'm', 't', 'r', 'u', 'a', 'simulated', 'test')`),
    ).rejects.toThrow(/pulse_interval_has_basis/);
    // Staff cannot record operating values at all.
    const reviewer = await w.session("reviewer");
    await expect(write.setOperatingChoice(w.h.t.db, reviewer, { ...pulse, basis: { providerRequirements: [{ url: "https://vercel.com/docs/cron-jobs", title: "Cron jobs", readAt: "2027-01-04", applicability: "pulse" }], research: [], firstParty: [] } }, now())).rejects.toThrow(/owner/i);
    expect((await w.q(`select value, version from ov.operating_choices where key = 'scheduler.pulse_interval_seconds' and superseded_at is null`))[0]).toEqual(before);

    // With the host's documented minimum and the deployed pulse's own measurements, the owner's value is recorded,
    // and the scheduler reads it.
    const r = await write.setOperatingChoice(
      w.h.t.db,
      owner,
      {
        ...pulse,
        value: 120,
        rationale: "Dispatch pickups ran late against their hour at 300 seconds; the host supports one minute.",
        basis: { providerRequirements: [{ url: "https://vercel.com/docs/cron-jobs", title: "Cron jobs", readAt: "2027-01-04", applicability: "minimum interval" }], research: [], firstParty: [{ metric: "dispatch pickup latency p95", window: "2026-12-28 to 2027-01-04", n: 2016, summary: "p95 412 seconds against a 300-second need" }] },
      },
      now(),
    );
    expect(r).toMatchObject({ written: true, errors: [] });
    const choices = await w.h.deps.db.tx("ov_app", (c) => loadChoices(c));
    expect(requireChoice<number>(choices, "scheduler.pulse_interval_seconds", ["global"], now(), "other").value).toBe(120);

    // With no record at all the scheduler refuses to run on a guess.
    expect(() => requireChoice({ get: () => undefined }, "scheduler.pulse_interval_seconds", ["global"], now(), "production")).toThrow(NoOperatingChoice);
    // Learning and calibration write through the same validation.
    const bare: OperatingChoice = { key: "experiment.share", scope: "global", version: 1, value: 0.3, unit: "share", status: "trial", basis: { providerRequirements: [], research: [], firstParty: [] }, method: "m", changeTrigger: "t", rationale: "r", uncertainty: "u", applicability: "a", trial: null, evidenceClass: "simulated", createdAt: now().toISOString(), createdBy: "learning" };
    expect(validateChoice(bare)).toEqual(["verified or trial value needs at least one source or first-party data point", "trial needs start, expiry and bound"]);
    const res = await w.h.deps.db.tx("ov_learning", (c) => writeChoiceVersion(c, { ...bare, now: now() }));
    expect(res.written).toBe(false);
  });
});
