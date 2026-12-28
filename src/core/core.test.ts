import { describe, expect, it } from "vitest";
import { INITIAL_PRIORITIES, select, lowerMayGoFirst, type Candidate } from "./priority";
import { funnel, breakdown, classifyVisitor, destinationGroup, decisionsHeldBack, learnable, type SessionRecord } from "./measurement";
import { validateChoice, requireChoice, deriveSchedulerInterval, tuneSchedulerInterval, monitorThresholds, percentile, NoOperatingChoice, type OperatingChoice } from "./operating-choices";
import { score, INITIAL_SCORING } from "./scoring";
import { importImpact, isSafeReduction, enforcedCap, chargesOnTopMinor, maximumForSpend, shareToPpm, splitMaximum, withinMaximum } from "./money";
import { evaluatePolicy, type DispatchFacts } from "./policy/engine";
import { evaluateSellerRule } from "./policy/seller-rule";
import type { ActionForPolicy } from "./policy/approvals";

const cand = (p: Partial<Candidate>): Candidate => ({ id: "x", products: ["marketplace"], qualifies: true, score: 0.5, evidence: 0.6, relevance: 0.6, hoursToClose: null, delayCost: 0.05, capacityPool: "x:legiit", ...p });

describe("priorities (OD-01, OD-02)", () => {
  it("easier clicks alone never displace qualifying primary work", () => {
    const primary = cand({ id: "mp", score: 0.5 });
    const leads = cand({ id: "leads", products: ["legiit_leads"], score: 0.9, expectedVolume: 5000, evidence: 0.5, relevance: 0.5, hoursToClose: null });
    const d = select(INITIAL_PRIORITIES, [primary, leads], { "x:legiit": 1 });
    expect(d.selected).toEqual(["mp"]);
  });
  it("a strong, time-sensitive Legiit Leads opportunity still runs while primary work is available", () => {
    const primary = cand({ id: "cc", products: ["command_center"], score: 0.6, delayCost: 0.05 });
    const leads = cand({ id: "leads-event", products: ["legiit_leads"], score: 0.55, evidence: 0.85, relevance: 0.8, hoursToClose: 12 });
    const d = select(INITIAL_PRIORITIES, [primary, leads], { "x:legiit": 1 });
    expect(d.selected).toEqual(["leads-event"]);
    expect(d.overrides[0]?.displacedPrimary).toBe("cc");
  });
  it("the override does not read expected volume", () => {
    expect(lowerMayGoFirst(INITIAL_PRIORITIES, { evidence: 0.3, relevance: 0.3, hoursToClose: 2 }, { delayCost: 0 })).toBe(false);
  });
  it("where there is room for both, both run; empty capacity stays empty; non-qualifying work is not filler", () => {
    const d = select(INITIAL_PRIORITIES, [cand({ id: "a" }), cand({ id: "b", products: ["legiit_leads"] }), cand({ id: "junk", qualifies: false })], { "x:legiit": 5 });
    expect(d.selected.sort()).toEqual(["a", "b"]);
    expect(d.declined.find((x) => x.id === "junk")?.reason).toBe("does not qualify");
  });
  it("no product has a quota: zero qualifying lower-priority work selects nothing for it", () => {
    const d = select(INITIAL_PRIORITIES, [cand({ id: "a" })], { "x:legiit": 3 });
    expect(d.selected).toEqual(["a"]);
  });
  it("a learned poor fit moves a slot to same-class work, never to lower-priority work", () => {
    // Command Center drew less than marketplace work on this account: the marketplace item takes the one slot ...
    const cc = cand({ id: "cc", products: ["command_center"], score: 0.7, poorFit: true });
    const mp = cand({ id: "mp", score: 0.5 });
    const leads = cand({ id: "leads", products: ["legiit_leads"], score: 0.9 });
    expect(select(INITIAL_PRIORITIES, [cc, mp, leads], { "x:legiit": 1 }).selected).toEqual(["mp"]);
    // ... and with two slots Command Center still runs before Legiit Leads.
    expect(select(INITIAL_PRIORITIES, [cc, mp, leads], { "x:legiit": 2 }).selected.sort()).toEqual(["cc", "mp"]);
    // With room for all, all run.
    expect(select(INITIAL_PRIORITIES, [cc, mp, leads], { "x:legiit": 3 }).selected.sort()).toEqual(["cc", "leads", "mp"]);
  });
  it("a strong, time-sensitive lower-priority item that is a poor fit on the account never takes a primary item's place", () => {
    const primary = cand({ id: "cc", products: ["command_center"], score: 0.6, delayCost: 0.05 });
    const leads = cand({ id: "leads-event", products: ["legiit_leads"], score: 0.55, evidence: 0.85, relevance: 0.8, hoursToClose: 12, poorFit: true });
    expect(select(INITIAL_PRIORITIES, [primary, leads], { "x:legiit": 1 }).selected).toEqual(["cc"]);
    expect(select(INITIAL_PRIORITIES, [primary, leads], { "x:legiit": 2 }).selected.sort()).toEqual(["cc", "leads-event"]);
  });
});

describe("measurement arithmetic (scenario 3)", () => {
  function sessions(): SessionRecord[] {
    const out: SessionRecord[] = [];
    let i = 0;
    const mk = (filter: SessionRecord["filter"], measurable: boolean, qualified: boolean): SessionRecord => ({ id: `s${i}`, eventId: `e${i++}`, filter, measurable, qualified, destination: "legiit_com", visitor: { consent: "unknown" }, campaignId: "c1" });
    for (let k = 0; k < 10; k++) out.push(mk("bot", false, false));
    for (let k = 0; k < 5; k++) out.push(mk("staff", true, true));
    for (let k = 0; k < 5; k++) out.push(mk("preview", true, true));
    for (let k = 0; k < 36; k++) out.push(mk(null, true, true));
    for (let k = 0; k < 54; k++) out.push(mk(null, true, false));
    for (let k = 0; k < 10; k++) out.push(mk(null, false, false));
    return out;
  }
  it("120 sessions give 90% coverage, 40% qualified visit rate and $5 per qualified visit", () => {
    const f = funnel(sessions(), 18000);
    expect(f.total).toBe(120);
    expect(f.eligible).toBe(100);
    expect(f.coverage).toEqual({ kind: "value", value: 0.9 });
    expect(f.qualifiedVisitRate).toEqual({ kind: "value", value: 0.4 });
    expect(f.costPerQualifiedVisit).toEqual({ kind: "value", value: 5 });
  });
  it("a duplicate replay changes nothing", () => {
    const s = sessions();
    expect(funnel([...s, ...s], 18000).coverage).toEqual(funnel(s, 18000).coverage);
  });
  it("zero and missing denominators read unknown, never zero", () => {
    const f = funnel([], null);
    expect(f.coverage.kind).toBe("unknown");
    expect(f.costPerQualifiedVisit.kind).toBe("unknown");
  });
  it("one return-campaign link brings new, returning and unknown visitors, each counted as what it is (OD-05)", () => {
    const v = (id: string, visitor: SessionRecord["visitor"]): SessionRecord => ({ id, eventId: id, filter: null, measurable: true, qualified: true, destination: "legiit_com", visitor, campaignId: "return-campaign-7" });
    const b = breakdown([
      v("a", { consent: "granted", firstPartyId: { seenBefore: false } }),
      v("b", { consent: "granted", signedIn: { accountExistedBeforeVisit: true } }),
      v("c", { consent: "denied" }),
    ]);
    expect(b.byDestination.legiit_com).toMatchObject({ new: 1, returning: 1, unknown: 1 });
  });
  it("classifies visitors only from permitted first-party evidence", () => {
    expect(classifyVisitor({ consent: "unknown", firstPartyId: { seenBefore: true } })).toBe("unknown");
    expect(classifyVisitor({ consent: "granted" })).toBe("unknown");
  });
  it("splits Legiit.com, Legiit Leads and other destinations", () => {
    expect(destinationGroup("https://legiit.com/categories/seo")).toBe("legiit_com");
    expect(destinationGroup("https://www.legiitleads.com/plans")).toBe("legiit_leads");
    expect(destinationGroup("https://example.com")).toBe("other");
  });
  it("missing analytics holds back only the decisions that depend on it", () => {
    const r = decisionsHeldBack([{ id: "dest-choice", dependsOn: ["site_visits"] }, { id: "hook-choice", dependsOn: ["platform_engagement"] }], new Set(["platform_engagement"]));
    expect(r.runnable.map((x) => x.id)).toEqual(["hook-choice"]);
    expect(r.heldBack[0]).toEqual({ id: "dest-choice", missing: ["site_visits"] });
  });
  it("simulated results never reach production learning", () => {
    expect(learnable([{ evidenceClass: "simulated" as const }, { evidenceClass: "live" as const }], "production")).toHaveLength(1);
  });
});

describe("operating choices (OD-20 to OD-22)", () => {
  const base: OperatingChoice<number> = {
    key: "posting.max_per_day", scope: "account:x", version: 1, value: 3, unit: "posts/day", status: "trial",
    basis: { providerRequirements: [{ url: "https://docs.x.com/x-api/getting-started/pricing", title: "X API pricing", readAt: "2026-12-19", applicability: "cost per post" }], research: [], firstParty: [] },
    method: "limited trial", changeTrigger: "results per post", rationale: "no history", uncertainty: "high", applicability: "this account",
    trial: { startedAt: "2026-12-19", expiresAt: "2027-01-02", bound: "max 3/day" }, evidenceClass: "live", createdAt: "2026-12-19", createdBy: "build",
  };
  it("refuses a value with no record", () => {
    expect(() => requireChoice({ get: () => undefined }, "scheduler.pulse_interval_seconds", ["global"], new Date(), "production")).toThrow(NoOperatingChoice);
  });
  it("refuses an expired trial and a non-live record in production", () => {
    expect(() => requireChoice({ get: () => base as any }, "posting.max_per_day", ["account:x"], new Date("2027-02-01"), "production")).toThrow(/expired/);
    expect(() => requireChoice({ get: () => ({ ...base, evidenceClass: "simulated" }) as any }, "posting.max_per_day", ["account:x"], new Date("2026-12-20"), "production")).toThrow(/non-live/);
  });
  it("validates basis, method, trigger and rationale", () => {
    expect(validateChoice(base)).toEqual([]);
    expect(validateChoice({ ...base, method: "", basis: { providerRequirements: [], research: [], firstParty: [] } }).length).toBeGreaterThan(0);
  });
  it("records the charges billed on top of ad spend only per ads account, as a share and currency, with the evidence that shows them", () => {
    const charges = { ...base, key: "paid.charges_on_top", scope: "account:gads", status: "verified", value: { share: 0.2, currency: "USD" }, trial: null } as OperatingChoice;
    expect(validateChoice(charges)).toEqual([]);
    expect(validateChoice({ ...charges, status: "labelled_assumption", basis: { providerRequirements: [], research: [], firstParty: [] } }).join(" ")).toMatch(/never assumed/);
    expect(validateChoice({ ...charges, scope: "global" }).join(" ")).toMatch(/per ads account/);
    for (const value of [{ share: 1, currency: "USD" }, { share: -0.1, currency: "USD" }, { share: 0.1234567, currency: "USD" }, { share: 0.2, currency: "usd" }, { share: "0.2", currency: "USD" }, 0.2]) expect(validateChoice({ ...charges, value }).join(" ")).toMatch(/share of ad spend/);
  });
  it("derives the scheduler interval from host and job needs, never below the host minimum", () => {
    const src = { url: "https://vercel.com/docs/cron-jobs", title: "Cron", readAt: "2026-12-19", applicability: "pulse" };
    expect(deriveSchedulerInterval({ hostMinIntervalSeconds: 60, hostSource: src, jobNeeds: [{ jobClass: "dispatch", maxPickupLatencySeconds: 300, why: "w" }, { jobClass: "monitor", maxPickupLatencySeconds: 600, why: "w" }] }).seconds).toBe(300);
    const r = deriveSchedulerInterval({ hostMinIntervalSeconds: 86400, hostSource: src, jobNeeds: [{ jobClass: "dispatch", maxPickupLatencySeconds: 300, why: "w" }] });
    expect(r.seconds).toBe(86400);
    expect(r.shortfall).toMatch(/exceeds/);
  });
  it("tunes the interval from observed pickup, missed windows and empty pulses, never below the host minimum", () => {
    const obs = { p95PickupLatencySeconds: 290, tightestNeedSeconds: 300, missedForLateness: 0, emptyRunShare: 0.5, hostMinIntervalSeconds: 60, lengthenWhenEmptyShareAbove: 0.9 };
    expect(tuneSchedulerInterval(300, obs).seconds).toBe(300);
    // Late pickups or a missed window shorten it.
    expect(tuneSchedulerInterval(300, { ...obs, p95PickupLatencySeconds: 340 })).toMatchObject({ seconds: 150, reason: expect.stringMatching(/p95 pickup 340s against a need of 300s/) });
    expect(tuneSchedulerInterval(300, { ...obs, missedForLateness: 1 }).seconds).toBe(150);
    const floor = tuneSchedulerInterval(90, { ...obs, missedForLateness: 2 });
    expect(floor.seconds).toBe(60);
    expect(tuneSchedulerInterval(60, { ...obs, missedForLateness: 2 }).reason).toMatch(/already at the host minimum of 60s/);
    // Mostly empty pulses lengthen it, only while twice the pickup still meets the need.
    expect(tuneSchedulerInterval(150, { ...obs, p95PickupLatencySeconds: 140, emptyRunShare: 0.95 }).seconds).toBe(300);
    expect(tuneSchedulerInterval(150, { ...obs, p95PickupLatencySeconds: 160, emptyRunShare: 0.95 }).seconds).toBe(150);
    expect(tuneSchedulerInterval(150, { ...obs, p95PickupLatencySeconds: 140, emptyRunShare: 0.9 }).seconds).toBe(150);
  });
  it("sets monitor thresholds from measured lateness and recovery time", () => {
    expect(monitorThresholds(300, { p99LatenessSeconds: 45, p99RecoverySeconds: null })).toEqual({ lateAfterSeconds: 645, incidentAfterSeconds: 1245 });
    expect(monitorThresholds(300, { p99LatenessSeconds: 45.2, p99RecoverySeconds: 20.5 })).toEqual({ lateAfterSeconds: 646, incidentAfterSeconds: 667 });
    expect(monitorThresholds(3600, { p99LatenessSeconds: -3, p99RecoverySeconds: null })).toEqual({ lateAfterSeconds: 7200, incidentAfterSeconds: 14400 });
    expect(percentile([], 0.95)).toBeNull();
    expect(percentile([5, 1, 3, 2, 4], 0.5)).toBe(3);
    expect(percentile(Array.from({ length: 100 }, (_, i) => i + 1), 0.95)).toBe(95);
    expect(percentile([7], 0.99)).toBe(7);
  });
});

describe("scoring, money", () => {
  it("unknown expected results make a trial candidate, not a confident bet", () => {
    const r = score(INITIAL_SCORING, { evidenceStrength: 0.7, audienceRelevance: 0.8, placementReadiness: 1, timeLeft: null, expectedQualified: null, learningValue: 0.5, risk: 0.1, cost: 0.1, opportunityCost: 0.1 });
    expect(r.qualifies).toBe(true);
    expect(r.trialCandidate).toBe(true);
  });
  it("counts how many buyers could see it above everything else, and asks for no evidence first (OD-02, OD-03, D-123)", () => {
    const base = { evidenceStrength: 0, audienceRelevance: 0.8, placementReadiness: 1, timeLeft: null, expectedQualified: null, learningValue: 0.5, risk: 0.1, cost: 0.1, opportunityCost: 0 };
    const w = INITIAL_SCORING.weights;
    expect(Math.max(...Object.values(w))).toBe(w.reach);
    const big = score(INITIAL_SCORING, { ...base, reach: 80_000 });
    const proven = score(INITIAL_SCORING, { ...base, evidenceStrength: 1, reach: 2_000 });
    expect(big.qualifies).toBe(true);
    expect(big.score).toBeGreaterThan(proven.score);
    expect(score(INITIAL_SCORING, { ...base, reach: 900 }).qualifies).toBe(false);
    expect(score(INITIAL_SCORING, { ...base, reach: 1, asksNow: true }).qualifies).toBe(true);
    expect(score(INITIAL_SCORING, { ...base, reach: null }).qualifies).toBe(true);
  });
  it("blocks an import that would cross a plan tier", () => {
    const lim = { provider: "getresponse", autoUpgradeAtContacts: 1000, source: { url: "https://www.getresponse.com/pricing", readAt: "2026-12-19" } };
    expect(importImpact(lim, 990, 20).wouldUpgradePlan).toBe(true);
    expect(importImpact(lim, 100, 20).wouldUpgradePlan).toBe(false);
    expect(importImpact(lim, null, 1).wouldUpgradePlan).toBe(true);
  });
  it("allows only safe reductions on managed campaigns", () => {
    expect(isSafeReduction({ kind: "pause", sharedBudget: false, portfolioBidding: false, managed: true })).toBe(true);
    expect(isSafeReduction({ kind: "reduce_budget", sharedBudget: true, portfolioBidding: false, managed: true })).toBe(false);
    expect(isSafeReduction({ kind: "pause", sharedBudget: false, portfolioBidding: false, managed: false })).toBe(false);
    expect(isSafeReduction({ kind: "restart", sharedBudget: false, portfolioBidding: false, managed: true })).toBe(false);
    expect(enforcedCap(10000, 500)).toBe(9500);
  });
  it("splits an approved maximum so the platform cap plus the charges billed on top of it never passes the maximum", () => {
    expect(shareToPpm(0.2)).toBe(200_000);
    expect(shareToPpm(0)).toBe(0);
    expect(shareToPpm(0.000001)).toBe(1);
    expect(shareToPpm(1)).toBeNull();
    expect(shareToPpm(0.1234567)).toBeNull();
    expect(chargesOnTopMinor(41_666, 200_000)).toBe(8_334);
    expect(chargesOnTopMinor(1, 1)).toBe(1);
    expect(splitMaximum(50_000, 200_000)).toEqual({ capMinor: 41_666, reserveMinor: 8_334, chargesMinor: 8_334, extraReserveMinor: 0 });
    expect(splitMaximum(50_000, 0)).toEqual({ capMinor: 50_000, reserveMinor: 0, chargesMinor: 0, extraReserveMinor: 0 });
    expect(splitMaximum(50_000, 200_000, 10_000)).toMatchObject({ capMinor: 33_333, reserveMinor: 16_667 });
    expect(withinMaximum(41_666, 50_000, 200_000)).toEqual({ ok: true, chargesMinor: 8_334, worstCaseMinor: 50_000 });
    expect(withinMaximum(50_000, 50_000, 200_000)).toMatchObject({ ok: false, worstCaseMinor: 60_000 });
    expect(() => splitMaximum(1, 999_999)).toThrow(/nothing for ad spend/);
    // The cap is the largest whole amount that fits, for every maximum and rate tried.
    for (const ppm of [0, 1, 70_000, 77_500, 190_000, 200_000, 270_000, 999_999]) {
      for (const max of [2, 3, 7, 99, 100, 101, 999, 10_001, 49_999, 50_000, 1_234_567]) {
        if (max < 2 && ppm > 0) continue;
        let r: ReturnType<typeof splitMaximum>;
        try {
          r = splitMaximum(max, ppm);
        } catch {
          expect(1 + chargesOnTopMinor(1, ppm)).toBeGreaterThan(max);
          continue;
        }
        expect(r.capMinor + chargesOnTopMinor(r.capMinor, ppm)).toBeLessThanOrEqual(max);
        expect(r.capMinor + 1 + chargesOnTopMinor(r.capMinor + 1, ppm)).toBeGreaterThan(max);
        expect(r.capMinor + r.reserveMinor).toBe(max);
      }
    }
    // The smallest maximum whose cap still covers the spend a test needs.
    expect(maximumForSpend(41_666, 200_000)).toBe(50_000);
    expect(splitMaximum(maximumForSpend(12_345, 77_500, 0.1), 77_500, Math.floor(maximumForSpend(12_345, 77_500, 0.1) * 0.1)).capMinor).toBeGreaterThanOrEqual(12_345);
  });
});

describe("policy engine", () => {
  const action: ActionForPolicy = { id: "a", kind: "original", channel: "x", operation: "x.posts.create", spendEffect: "none", accountId: "acc", contentVersionId: "v", contentHash: "h", text: "Hire an SEO freelancer", recipients: [], attachments: [] };
  const gate = evaluateSellerRule("send", { objective: "buyer_acquisition", products: ["marketplace"], creative: { text: action.text, ctas: [], links: [] } });
  const facts: DispatchFacts = {
    env: { name: "production", targetKind: "real" }, paused: null, grant: { active: true, operations: ["x.posts.create"], identity: "legiit" }, accountIdentity: "legiit",
    capability: "verified_live", certificate: { required: true, valid: true }, quality: { passed: true }, sellerGate: gate, claims: { unverified: [] }, rights: { missing: [] },
    contacts: { suppressed: [], ineligible: [] }, operatingChoices: { missing: [] }, destinations: { failing: [] }, planImpact: { wouldUpgradePlan: false }, monitorRunning: true, deliveryVerifiable: true, automation: "allowed",
  };
  const run = (f: Partial<DispatchFacts>, a: Partial<ActionForPolicy> = {}) => evaluatePolicy({ action: { ...action, ...a }, ctx: { openConversationHandles: new Set(), heldReplyDraftIds: new Set() }, controls: { review_a: true, review_b: true }, persistedRequirements: [], decisions: [], currentRoles: () => [], facts: { ...facts, ...f } });
  it("allows ordinary original content with a grant and passing checks", () => expect(run({}).verdict).toBe("allow"));
  it("credentials without a grant publish nothing", () => expect(run({ grant: null }).verdict).toBe("block"));
  it("refuses emulator targets in production and real targets elsewhere", () => {
    expect(run({ env: { name: "production", targetKind: "emulator" } }).verdict).toBe("refuse");
    expect(run({ env: { name: "staging", targetKind: "real" } }).verdict).toBe("refuse");
  });
  it("holds a reply for review", () => expect(run({}, { kind: "reply", conversationId: "c" }).verdict).toBe("hold"));
  it("refuses a Legiit grant acting on a personal account", () => expect(run({ accountIdentity: "chris_personal" }).verdict).toBe("refuse"));
  it("defers when paused and refuses provider billing", () => {
    expect(run({ paused: { scope: "org" } }).verdict).toBe("defer");
    expect(run({}, { spendEffect: "provider_plan_or_billing" }).verdict).toBe("refuse");
  });
  it("treats an untagged operation as the most restricted", () => {
    expect(run({}, { spendEffect: undefined }).requirementKinds).toContain("purchase");
  });
  it("never sends through an operation the platform does not allow to be automated, and holds one whose rules are unverified", () => {
    expect(run({ automation: "not_allowed" }).verdict).toBe("refuse");
    expect(run({ automation: "unverified" }).verdict).toBe("block");
    expect(run({ automation: undefined }).verdict).toBe("block");
    expect(run({ automation: "allowed_with_conditions" }).verdict).toBe("allow");
  });
  it("refuses an action an owner exclusion covers, holds work when the exclusions cannot be read, and never pauses on them", () => {
    const hit = { kind: "country", value: "DE", detail: "targeting DE is excluded on this account" };
    expect(run({ exclusions: { hits: [], invalid: 0 } }).verdict).toBe("allow");
    const r = run({ exclusions: { hits: [hit], invalid: 0 } });
    expect(r.verdict).toBe("refuse");
    expect(r.refusals.map((x) => x.code)).toEqual(["owner_exclusion"]);
    expect(run({ exclusions: { hits: [], invalid: 1 } }).verdict).toBe("block");
    // A safe pause of a managed campaign is never stopped by a content restriction.
    expect(run({ exclusions: { hits: [hit], invalid: 1 }, paid: { kind: "stop", managed: true, sharedBudget: false, portfolioBidding: false, targetMatches: true } }, { kind: "paid_pause", spendEffect: "reduce_or_stop", operation: "googleads.campaigns.pause" }).refusals.map((x) => x.code)).not.toContain("owner_exclusion");
  });
  it("leaves a launch unexecuted while its approved maximum cannot be guaranteed with the charges billed on top", () => {
    const launch = { kind: "paid_launch" as const, spendEffect: "may_commit_or_increase" as const, operation: "googleads.campaigns.create" };
    const paid = (ok: boolean) => ({ kind: "launch" as const, currentVersion: true, proposalOpen: true, guarantee: { ok, detail: ok ? "cap + charges within the maximum" : "the approved maximum cannot be guaranteed" } });
    const held = run({ paid: paid(false) }, launch);
    expect(held.verdict).toBe("block");
    expect(held.blocks).toContainEqual({ code: "maximum_not_guaranteed", detail: "the approved maximum cannot be guaranteed" });
    expect(run({ paid: paid(true) }, launch).blocks.map((b) => b.code)).not.toContain("maximum_not_guaranteed");
  });
});

describe("owner exclusions (OD-21)", () => {
  it("matches each kind literally, and nothing is excluded by default", async () => {
    const { exclusionHits, parseExclusionLines, parseExclusions } = await import("./policy/exclusions");
    const subject = { texts: ["Hire a link building expert for your agency"], urls: ["https://legiit.com/categories/link-building?utm_source=overvoid", "https://LEGIIT.com/s/abc"], countries: ["de"], products: ["marketplace"] };
    expect(exclusionHits([], subject)).toEqual([]);
    const { list, errors } = parseExclusionLines("topic: link building\n\ndestination: https://legiit.com/categories/link-building\ncountry: DE\nproduct: legiit_leads\nTopic: casino");
    expect(errors).toEqual([]);
    expect(exclusionHits(list, subject).map((h) => h.kind)).toEqual(["topic", "destination", "country"]);
    // Word boundaries: "link building" does not match "interlink buildings"; a path prefix does not match a longer slug.
    expect(exclusionHits(list, { texts: ["interlink buildings"], urls: ["https://legiit.com/categories/link-building-tools"], countries: [], products: [] })).toEqual([]);
    expect(exclusionHits(list, { texts: [], urls: ["https://legiit.com/categories/link-building/"], countries: [], products: ["legiit_leads"] }).map((h) => h.kind)).toEqual(["destination", "product"]);
    expect(parseExclusionLines("country: Germany\nnonsense").errors).toHaveLength(2);
    expect(parseExclusionLines("destination: legiit.com/x").errors).toHaveLength(1);
    // A damaged stored entry is counted, never dropped silently.
    expect(parseExclusions([{ kind: "topic", value: "casino" }, { kind: "weird", value: "x" }])).toMatchObject({ invalid: 1, list: [{ kind: "topic", value: "casino" }] });
  });

  it("refuses content that names the excluded brand, with no grant exclusion needed (OD-07)", async () => {
    const { excludedBrandHits } = await import("./policy/exclusions");
    const { claimDefects, creativeFields } = await import("../families/claims");
    // The name is assembled here so this test is the only place it is spelt out, and only to prove it is refused.
    const brand = ["Super", "star", " SEO"].join("");
    expect(excludedBrandHits({ texts: ["Hire an SEO freelancer"], urls: ["https://legiit.com/categories/seo"] })).toEqual([]);
    for (const texts of [[`Tips from ${brand}`], [brand.toUpperCase().replace(" ", "-")]]) expect(excludedBrandHits({ texts, urls: [] })).toHaveLength(1);
    expect(excludedBrandHits({ texts: [], urls: [`https://www.${brand.replace(" ", "").toLowerCase()}.com/blog`] })).toHaveLength(1);
    const fields = creativeFields({ title: "Hire an SEO freelancer", text: "Compare providers on Legiit.", headlines: ["Vetted SEO pros", `As seen on ${brand}`], altText: "A checklist" });
    expect(claimDefects(fields, new Map()).map((d) => [d.code, d.detail.split(" ")[0]])).toEqual([["excluded_brand", "headlines.1"]]);
    expect(claimDefects(creativeFields({ title: "Hire an SEO freelancer", text: "Compare providers on Legiit." }), new Map())).toEqual([]);
  });
});

describe("trial conclusion (OD-20, OD-22)", () => {
  it("extends a trial with no verified outcome, keeps one that held, and reverts one that hurt", async () => {
    const { concludeTrial } = await import("./learning");
    expect(concludeTrial({ trialOutcomes: 0, perItemTrial: [], perItemBefore: [5, 6], fatigueTrial: [], fatigueBefore: [], hasPrevious: true }).action).toBe("extend");
    expect(concludeTrial({ trialOutcomes: 6, perItemTrial: [10, 11, 9, 10, 12, 10], perItemBefore: [10, 9, 11, 10], fatigueTrial: [0, 0, 0], fatigueBefore: [0, 0], hasPrevious: true }).action).toBe("keep");
    expect(concludeTrial({ trialOutcomes: 6, perItemTrial: [4, 5, 4, 5, 4, 5], perItemBefore: [10, 11, 10, 11], fatigueTrial: [], fatigueBefore: [], hasPrevious: true }).action).toBe("revert");
    expect(concludeTrial({ trialOutcomes: 4, perItemTrial: [10, 10, 10, 10], perItemBefore: [10, 10], fatigueTrial: [3, 4, 3, 4], fatigueBefore: [0, 0, 0], hasPrevious: true }).action).toBe("revert");
    // The first trial value has nothing earlier to return to: it is extended, never removed.
    expect(concludeTrial({ trialOutcomes: 6, perItemTrial: [4, 5, 4, 5, 4, 5], perItemBefore: [10, 11, 10, 11], fatigueTrial: [], fatigueBefore: [], hasPrevious: false }).action).toBe("extend");
  });
});

