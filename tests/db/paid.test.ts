/**
 * Paid path (family 13, OD-27, plan section 4 "Paid marketing and other purchases").
 * A paid test of a proven angle goes through the ordinary pipeline, waits for an amount when no evidence sizes it,
 * becomes an exact version that waits for its own purchase approval (second sign-in step, purchase authority), is
 * launched once, registered as managed, monitored, and paused on evidenced waste. A staff reviewer cannot approve
 * it; an edit voids the approval; a pause that could move spend elsewhere is refused.
 */
import { afterEach, describe, expect, it } from "vitest";
import { asInstaller, harness, fixtureAccount, type Harness } from "../support/harness";
import { coreHandlers } from "../../src/engine/handlers";
import { createModelDouble } from "../../packages/emulators/src/model-double";
import { recordDecision } from "../../src/engine/decisions";
import { insertOpportunity } from "../../src/engine/pipeline/discover";
import { wasteVerdict, wilson } from "../../src/engine/pipeline/paid";
import { writeChoiceVersion } from "../../src/engine/choices";
import type { ChoiceKey } from "../../src/core/operating-choices";
import type { OperationSpec, ProviderAdapter } from "../../src/providers/types";
import { revokePurchase } from "../../src/web/dashboard/write";
import * as read from "../../src/web/dashboard/read";
import { Forbidden, type WebSession } from "../../src/web/session";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const DEST = "https://legiit.com/categories/seo";
const R = { summary: "test double", automated: "allowed" as const, conditions: [], sources: [] };

/** A deterministic ads double at the external boundary, with a ledger of every write. */
function adsDouble(opts: { preflight?: ProviderAdapter["preflight"] } = {}) {
  const writes: Array<{ op: string; key: string; payload: any; id: string }> = [];
  const metrics = new Map<string, Record<string, number | null>>();
  const ops: OperationSpec[] = [
    { id: "googleads.campaigns.create", provider: "simads", channel: "google_ads", title: "create", spendEffect: "may_commit_or_increase", actionKinds: ["paid_launch"], verification: "provider_read", isRead: false, restriction: R, endpoint: { method: "POST", url: "https://simads/create", docs: "test double" } },
    { id: "googleads.campaigns.pause", provider: "simads", channel: "google_ads", title: "pause", spendEffect: "reduce_or_stop", actionKinds: ["paid_pause"], verification: "provider_read", isRead: false, restriction: R, endpoint: { method: "POST", url: "https://simads/pause", docs: "test double" } },
    { id: "googleads.reporting.read", provider: "simads", channel: "google_ads", title: "report", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "metrics", restriction: R, endpoint: { method: "GET", url: "https://simads/report", docs: "test double" } },
  ];
  const adapter: ProviderAdapter = {
    id: "simads", hostKeys: ["simads"], operations: ops,
    async execute(_ctx, input) {
      const prior = writes.find((w) => w.key === input.actionKey);
      if (prior) return { outcome: "submitted", externalId: prior.id };
      const id = input.operation.endsWith("create") ? `cmp-${writes.length + 1}` : String(input.payload.campaignId);
      writes.push({ op: input.operation, key: input.actionKey, payload: input.payload, id });
      return { outcome: "submitted", externalId: id };
    },
    async reconcile(_ctx, input) {
      const w = writes.find((x) => x.key === input.actionKey);
      if (!w) return { state: "not_found", evidence: {} };
      return { state: "verified", evidence: { readBack: { sharedBudget: false, portfolioBidding: false, totalBudgetMinor: w.payload.approved?.totalBudgetMinor ?? null } }, externalId: w.id };
    },
    async metrics(_ctx, input) {
      return { items: input.externalIds.flatMap((id) => Object.entries(metrics.get(id) ?? {}).map(([metric, value]) => ({ externalId: id, metric, value, observedAt: new Date().toISOString() }))) };
    },
    async probe() {
      return { ok: true, detail: "ok" };
    },
    ...(opts.preflight ? { preflight: opts.preflight } : {}),
  };
  return { adapter, writes, metrics };
}

async function choice(key: ChoiceKey, scope: string, value: unknown) {
  await asInstaller(h!, (c) =>
    writeChoiceVersion(c, { key, scope, value, unit: "test", status: "labelled_assumption", basis: { providerRequirements: [], research: [], firstParty: [] }, method: "test fixture", changeTrigger: "test fixture", rationale: "fixture", uncertainty: "fixture", applicability: scope, trial: null, evidenceClass: "simulated", createdBy: "test", now: h!.clock.now() }),
  );
}

async function setup(opts: { preflight?: ProviderAdapter["preflight"] } = {}) {
  const ads = adsDouble(opts);
  h = await harness({ adapters: [ads.adapter], handlers: coreHandlers, model: createModelDouble(), certify: true });
  const owner = await fixtureAccount(h.t.su, "gads", "legiit", "google_ads", "simads", ["googleads.campaigns.create", "googleads.campaigns.pause", "googleads.reporting.read"]);
  await h.su(`update ov.accounts set meta = '{"currency":"USD"}' where id = 'gads'`);
  await h.su(`insert into ov.destinations (url, final_url, destination_class, destination_group, product, status, title, main_offer, last_rendered_at) values ($1, $1, 'buyer', 'legiit_com', 'marketplace', 'healthy', 'Hire SEO freelancers', 'SEO services you can order today', $2)`, [DEST, h.clock.now()]);
  await choice("learning.min_sample", "account:gads", 20);
  await choice("measurement.evaluate_after_hours", "account:gads", 12);
  const approver = (await h.su(`insert into ov.users (email, display_name) values ('buyer@example.test', 'Approver') returning id`))[0].id;
  await h.su(`insert into ov.user_roles (user_id, role) values ($1, 'purchase_approver')`, [approver]);
  const reviewer = (await h.su(`insert into ov.users (email, display_name) values ('rev@example.test', 'Reviewer') returning id`))[0].id;
  await h.su(`insert into ov.user_roles (user_id, role) values ($1, 'reviewer')`, [reviewer]);
  // A proven organic angle arrives as a family 13 opportunity (the intake seller gate runs on insert).
  await h.deps.db.tx("ov_app", (c) =>
    insertOpportunity(c, {
      family: "13-paid", origin: "paid", findingIds: [], products: ["marketplace"], objective: "buyer_acquisition", audienceIntents: ["buyers_of_services"],
      angle: "Paid test of a proven angle: how to vet an SEO freelancer before you hire", workKind: "paid_launch", channel: null, accountId: null, destinationUrl: DEST,
      mentionTarget: null, locale: null, deadline: new Date(h!.clock.now().getTime() + 7 * 86400_000), nextCheckAt: h!.clock.now(), ownerRole: "strategist", dedupeKey: "paid-test-1",
      components: { evidenceStrength: 0.85, audienceRelevance: 0.8 }, meta: { basedOn: "organic-1", keywords: ["hire seo freelancer"], country: "US" },
    }, "simulated"),
  );
  return { ads, owner, approver, reviewer };
}

const run = async (ticks: number, seconds = 600) => {
  for (let i = 0; i < ticks; i++) {
    await h!.tick();
    h!.clock.advance(seconds);
  }
};

describe("paid path (OD-27)", () => {
  it("waste rule: decided from evidence only, and waits when visits are not measured", () => {
    expect(wasteVerdict({ clicks: 10, qualified: 0, measuredVisits: 10, minSample: 20, baseline: null }).waits).toBe("sample");
    expect(wasteVerdict({ clicks: 40, qualified: 0, measuredVisits: 0, minSample: 20, baseline: null }).waits).toBe("visit measurement");
    expect(wasteVerdict({ clicks: 40, qualified: 0, measuredVisits: 30, minSample: 20, baseline: null }).waste).toBe(true);
    expect(wasteVerdict({ clicks: 40, qualified: 6, measuredVisits: 30, minSample: 20, baseline: null }).waste).toBe(false);
    expect(wasteVerdict({ clicks: 200, qualified: 2, measuredVisits: 150, minSample: 20, baseline: { qualified: 60, clicks: 200 } }).waste).toBe(true);
    expect(wasteVerdict({ clicks: 200, qualified: 50, measuredVisits: 150, minSample: 20, baseline: { qualified: 60, clicks: 200 } }).waste).toBe(false);
    const w = wilson(0, 30);
    expect(w.upper).toBeGreaterThan(0.09);
    expect(w.upper).toBeLessThan(0.13);
  });

  it("drafts, waits for an amount, holds for its own purchase approval, launches once, registers, monitors and pauses on waste", async () => {
    const { ads, approver, reviewer } = await setup();
    await run(6);
    // No cost-per-click evidence on this account yet: the proposal waits for a person to state the amount.
    const p = (await h!.su(`select * from ov.paid_proposals where kind = 'campaign'`))[0];
    expect(p).toBeDefined();
    expect(p.needs).toEqual(["amount"]);
    expect(p.current_version_id).toBeNull();
    expect(ads.writes).toHaveLength(0);
    const seller = await h!.su(`select gate, passed from ov.seller_gate_records where gate in ('intake', 'work_order', 'audience')`);
    expect(new Set(seller.filter((g) => g.passed).map((g) => g.gate))).toEqual(new Set(["intake", "work_order", "audience"]));

    // The approver states an amount in the dashboard (web role writes the requested values only).
    await h!.deps.db.tx("ov_web", (c) => c.query(`update ov.paid_proposals set requested = $2, requested_by = $3 where id = $1`, [p.id, { amountMinor: 50_000 }, approver]), { "ov.actor_user_id": approver, "ov.actor_via": "dashboard" });
    await expect(h!.deps.db.tx("ov_web", (c) => c.query(`update ov.paid_proposals set state = 'approved' where id = $1`, [p.id]), { "ov.actor_user_id": approver, "ov.actor_via": "dashboard" })).rejects.toThrow(/permission denied/);
    await h!.deps.db.tx("ov_app", (c) => c.query(`insert into ov.jobs (key, class, payload, due_at) values ($1, 'paid_version', $2, $3)`, [`paid_version:${p.id}:1`, { proposalId: p.id }, h!.clock.now()]));
    await run(3);
    const v1 = (await h!.su(`select * from ov.paid_proposal_versions where proposal_id = $1`, [p.id]))[0];
    expect(Number(v1.max_total_minor)).toBe(50_000);
    expect(v1.currency).toBe("USD");
    const launch1 = (await h!.su(`select * from ov.actions where kind = 'paid_launch'`))[0];
    expect(launch1.state).toBe("pending_review");
    expect(launch1.payload.proposal.spec.targeting.locations).toEqual(["US"]);
    expect(launch1.payload.request.approved.sharedBudget).toBe(false);
    const item = (await h!.su(`select * from ov.decision_items where id = $1`, [launch1.decision_item_id]))[0];
    expect(item.title).toMatch(/^Purchase/);
    expect((await h!.su(`select state from ov.paid_proposals where id = $1`, [p.id]))[0].state).toBe("draft");
    // The monitor's next cycle mirrors the held launch onto the proposal.
    await h!.deps.db.tx("ov_app", (c) => c.query(`insert into ov.jobs (key, class, payload, due_at) values ('paid_monitor:sync', 'paid_monitor', '{}', $1)`, [h!.clock.now()]));
    await run(1);
    expect((await h!.su(`select state from ov.paid_proposals where id = $1`, [p.id]))[0].state).toBe("waiting");

    // A staff reviewer has no purchase authority; without the second sign-in step the approver's decision is void.
    await h!.deps.db.tx("ov_web", (c) => recordDecision(c, { itemId: item.id, userId: reviewer, verdict: "approve", kinds: ["purchase"], stepUp: true, now: h!.clock.now() }), { "ov.actor_user_id": reviewer, "ov.actor_via": "dashboard" });
    await h!.deps.db.tx("ov_web", (c) => recordDecision(c, { itemId: item.id, userId: approver, verdict: "approve", kinds: ["purchase"], stepUp: false, now: h!.clock.now() }), { "ov.actor_user_id": approver, "ov.actor_via": "dashboard" });
    await run(3);
    expect(ads.writes).toHaveLength(0);
    expect((await h!.su(`select state from ov.actions where id = $1`, [launch1.id]))[0].state).toBe("pending_review");

    // An edit before approval makes a new version; the first is voided and can never launch.
    await h!.deps.db.tx("ov_web", (c) => c.query(`update ov.paid_proposals set requested = $2, requested_by = $3 where id = $1`, [p.id, { amountMinor: 40_000 }, approver]), { "ov.actor_user_id": approver, "ov.actor_via": "dashboard" });
    await h!.deps.db.tx("ov_app", (c) => c.query(`insert into ov.jobs (key, class, payload, due_at) values ($1, 'paid_version', $2, $3)`, [`paid_version:${p.id}:2`, { proposalId: p.id }, h!.clock.now()]));
    await run(3);
    expect((await h!.su(`select state from ov.actions where id = $1`, [launch1.id]))[0].state).toBe("voided");
    const launch2 = (await h!.su(`select * from ov.actions where kind = 'paid_launch' and id <> $1`, [launch1.id]))[0];
    expect(launch2.state).toBe("pending_review");
    expect(launch2.decision_item_id).toBe(launch1.decision_item_id); // the same entry, requested once
    expect((await h!.su(`select request_count from ov.decision_items where id = $1`, [item.id]))[0].request_count).toBe(1);

    // The approver approves the exact version with the second sign-in step: launched exactly once.
    await h!.deps.db.tx("ov_web", (c) => recordDecision(c, { itemId: item.id, userId: approver, verdict: "approve", kinds: ["purchase"], stepUp: true, now: h!.clock.now() }), { "ov.actor_user_id": approver, "ov.actor_via": "dashboard" });
    await run(4);
    expect(ads.writes.filter((w) => w.op === "googleads.campaigns.create")).toHaveLength(1);
    const sent = ads.writes[0]!;
    expect(sent.payload.approved.totalBudgetMinor).toBe(40_000); // no reserve recorded: cap equals the approved maximum
    expect(sent.payload.approved.maxTotalMinor).toBe(40_000);
    expect(await h!.su(`select count(*)::int n from ov.spend_reservations`)).toEqual([{ n: 1 }]);
    const mc = (await h!.su(`select * from ov.managed_campaigns`))[0];
    expect(mc).toMatchObject({ origin: "created", state: "active", shared_budget: false, portfolio_bidding: false, currency: "USD" });
    expect(Number(mc.enforced_cap_minor)).toBe(40_000);
    expect((await h!.su(`select state from ov.paid_proposals where id = $1`, [p.id]))[0].state).toBe("launched");
    // A launched proposal cannot be re-versioned: a restart or increase is a new proposal.
    await h!.deps.db.tx("ov_web", (c) => c.query(`update ov.paid_proposals set requested = $2 where id = $1`, [p.id, { amountMinor: 90_000 }]), { "ov.actor_user_id": approver, "ov.actor_via": "dashboard" });
    await h!.deps.db.tx("ov_app", (c) => c.query(`insert into ov.jobs (key, class, payload, due_at) values ($1, 'paid_version', $2, $3)`, [`paid_version:${p.id}:3`, { proposalId: p.id }, h!.clock.now()]));
    await run(2);
    expect(await h!.su(`select count(*)::int n from ov.paid_proposal_versions where proposal_id = $1`, [p.id])).toEqual([{ n: 2 }]);

    // Results arrive: 40 clicks, measured visits, none qualified. Evidenced waste: the monitor pauses the campaign.
    ads.metrics.set(mc.external_campaign_id, { spend_minor: 12_000, clicks: 40, impressions: 3000 });
    for (let i = 0; i < 25; i++) {
      await h!.su(`insert into ov.events_raw (event_id, source, payload) values ($1, 'test', '{}')`, [`ev-${i}`]);
      await h!.su(`insert into ov.visits (event_id, occurred_at, measurable, qualified, destination_group, visitor_status, action_id, metric_version, evidence_class) values ($1, $2, true, false, 'legiit_com', 'unknown', $3, 1, 'simulated')`, [`ev-${i}`, h!.clock.now(), launch2.id]);
    }
    await h!.deps.db.tx("ov_app", (c) => c.query(`insert into ov.jobs (key, class, payload, due_at) values ('paid_monitor:test', 'paid_monitor', '{}', $1)`, [h!.clock.now()]));
    await run(4);
    const pauses = ads.writes.filter((w) => w.op === "googleads.campaigns.pause");
    expect(pauses).toHaveLength(1);
    expect(pauses[0]!.payload).toEqual({ campaignId: mc.external_campaign_id, managedCampaignIds: [mc.external_campaign_id] });
    const after = (await h!.su(`select * from ov.managed_campaigns where id = $1`, [mc.id]))[0];
    expect(after.state).toBe("paused_by_system");
    expect(Number(after.spend_minor)).toBe(12_000);
    // Only the managed campaign was touched; no further create happened.
    expect(ads.writes.filter((w) => w.op === "googleads.campaigns.create")).toHaveLength(1);
  }, 120_000);

  it("a revoked purchase approval stops the launch before it is sent, and pauses a campaign that is already running", async () => {
    const { ads, approver, reviewer } = await setup();
    const session = (userId: string, roles: WebSession["roles"]): WebSession => ({ userId, email: `${userId}@example.test`, displayName: "Person", roles, isOwner: false, stepUp: false, authUserId: userId });
    const web = <T,>(userId: string, fn: (c: import("pg").PoolClient) => Promise<T>) => h!.deps.db.tx("ov_web", fn, { "ov.actor_user_id": userId, "ov.actor_via": "dashboard" });
    // Two proposals, each approved with the second sign-in step.
    await h!.deps.db.tx("ov_app", (c) =>
      insertOpportunity(c, {
        family: "13-paid", origin: "paid", findingIds: [], products: ["command_center"], objective: "buyer_acquisition", audienceIntents: ["buyers_of_services"],
        angle: "Paid test of a second proven angle: what an SEO audit should include", workKind: "paid_launch", channel: null, accountId: null, destinationUrl: DEST,
        mentionTarget: null, locale: null, deadline: new Date(h!.clock.now().getTime() + 7 * 86400_000), nextCheckAt: h!.clock.now(), ownerRole: "strategist", dedupeKey: "paid-test-2",
        components: { evidenceStrength: 0.85, audienceRelevance: 0.8 }, meta: { basedOn: "organic-2", keywords: ["seo audit checklist"], country: "US" },
      }, "simulated"),
    );
    await run(6);
    const props = await h!.su(`select * from ov.paid_proposals where kind = 'campaign' order by created_at`);
    expect(props).toHaveLength(2);
    for (const [i, p] of props.entries()) {
      await web(approver, (c) => c.query(`update ov.paid_proposals set requested = $2, requested_by = $3 where id = $1`, [p.id, { amountMinor: 30_000 + i }, approver]));
      await h!.deps.db.tx("ov_app", (c) => c.query(`insert into ov.jobs (key, class, payload, due_at) values ($1, 'paid_version', $2, $3)`, [`paid_version:${p.id}:1`, { proposalId: p.id }, h!.clock.now()]));
    }
    await run(3);
    const launches = await h!.su(`select * from ov.actions where kind = 'paid_launch' and state = 'pending_review' order by created_at`);
    expect(launches).toHaveLength(2);
    const [first, second] = launches as [any, any];

    // The first is approved and revoked before its launch is sent: nothing reaches the platform for it.
    await web(approver, (c) => recordDecision(c, { itemId: first.decision_item_id, userId: approver, verdict: "approve", kinds: ["purchase"], stepUp: true, now: h!.clock.now() }));
    expect((await h!.su(`select state from ov.actions where id = $1`, [first.id]))[0].state).toBe("scheduled");
    // A reviewer has no purchase authority and cannot revoke it.
    await expect(revokePurchase(h!.deps.db, session(reviewer, ["reviewer"]), first.id, undefined, h!.clock.now())).rejects.toBeInstanceOf(Forbidden);
    const listed = await web(approver, (c) => read.approvedLaunches(c));
    expect(listed.map((x) => [x.actionId, x.revoked])).toEqual([[first.id, false]]);
    // No second sign-in step is needed to stop spending.
    const r1 = await revokePurchase(h!.deps.db, session(approver, ["purchase_approver"]), first.id, "budget moved", h!.clock.now());
    expect(r1.running).toBe(false);
    await expect(revokePurchase(h!.deps.db, session(approver, ["purchase_approver"]), first.id, undefined, h!.clock.now())).rejects.toThrow(/already been revoked/);
    expect((await web(approver, (c) => read.approvedLaunches(c))).map((x) => [x.actionId, x.revoked])).toEqual([[first.id, true]]);
    await run(4);
    expect(ads.writes).toHaveLength(0);
    expect((await h!.su(`select state from ov.actions where id = $1`, [first.id]))[0].state).toBe("declined");
    // The next monitor run records the proposal as declined because its approval was revoked.
    await h!.deps.db.tx("ov_app", (c) => c.query(`insert into ov.jobs (key, class, payload, due_at) values ('paid_monitor:after-revoke', 'paid_monitor', '{}', $1)`, [h!.clock.now()]));
    await run(1);
    const proposalOf = async (actionId: string) => (await h!.su(`select p.state, p.state_reason from ov.paid_proposals p join ov.paid_proposal_versions v on v.proposal_id = p.id join ov.actions a on a.payload->>'proposalVersionId' = v.id::text where a.id = $1`, [actionId]))[0];
    expect(await proposalOf(first.id)).toEqual({ state: "declined", state_reason: "approval revoked before launch" });
    expect((await proposalOf(second.id)).state).toBe("waiting");
    expect(await h!.su(`select actor, action from ov.audit_log where action = 'purchase.revoke'`)).toEqual([{ actor: approver, action: "purchase.revoke" }]);

    // The second launches, runs, and is revoked while running: the monitor pauses exactly that campaign at the platform.
    await web(approver, (c) => recordDecision(c, { itemId: second.decision_item_id, userId: approver, verdict: "approve", kinds: ["purchase"], stepUp: true, now: h!.clock.now() }));
    await run(4);
    expect(ads.writes.filter((w) => w.op === "googleads.campaigns.create")).toHaveLength(1);
    const mc = (await h!.su(`select * from ov.managed_campaigns`))[0];
    expect(mc).toMatchObject({ state: "active", launch_action_id: second.id });
    ads.metrics.set(mc.external_campaign_id, { spend_minor: 4_000, clicks: 3 });
    const shown = (await web(approver, (c) => read.purchases(c)))[0]!;
    expect(shown).toMatchObject({ launchActionId: second.id, revoked: false, state: "active" });
    // Everything is paused first: a pause holds work, never a stop of spend, so the revocation still reaches the platform.
    await h!.su(`insert into ov.pause_controls (scope_kind, scope_id, paused, reason) values ('org', '*', true, 'test')`);
    const pausedAt = h!.clock.now();
    const r2 = await revokePurchase(h!.deps.db, session(approver, ["purchase_approver"]), second.id, undefined, h!.clock.now());
    expect(r2.running).toBe(true);
    // Until the platform confirms the pause, the campaign shows as pausing with the reason.
    await h!.tick();
    const pausing = (await web(approver, (c) => read.purchases(c)))[0]!;
    expect(pausing.revoked).toBe(true);
    expect(pausing.state).toBe("active");
    expect(pausing.reason).toBe("pausing: purchase approval revoked");
    await run(4);
    const pauses = ads.writes.filter((w) => w.op === "googleads.campaigns.pause");
    expect(pauses).toHaveLength(1);
    expect(pauses[0]!.payload.campaignId).toBe(mc.external_campaign_id);
    const after = (await h!.su(`select * from ov.managed_campaigns where id = $1`, [mc.id]))[0];
    expect(after.state).toBe("paused_by_system");
    expect(after.state_reason).toBe("purchase approval revoked");
    await expect(revokePurchase(h!.deps.db, session(approver, ["purchase_approver"]), second.id, undefined, h!.clock.now())).rejects.toThrow(/already been revoked/);
    // Everything else stayed held: every job that ran while everything was paused was part of the stop (its dispatch,
    // its verification and the monitor runs that queued and recorded it).
    const ranWhilePaused = await h!.su(`select class, payload from ov.jobs where due_at >= $1 and state <> 'queued'`, [pausedAt]);
    expect(new Set(ranWhilePaused.map((j) => j.class))).toEqual(new Set(["paid_monitor", "dispatch", "reconcile"]));
    expect(ranWhilePaused.every((j) => j.payload.stop === true)).toBe(true);
    await h!.su(`update ov.pause_controls set paused = false where scope_kind = 'org'`);
    // Further monitor runs change nothing: one pause, no new launch.
    await h!.deps.db.tx("ov_app", (c) => c.query(`insert into ov.jobs (key, class, payload, due_at) values ('paid_monitor:again', 'paid_monitor', '{}', $1)`, [h!.clock.now()]));
    await run(3);
    expect(ads.writes.map((w) => w.op)).toEqual(["googleads.campaigns.create", "googleads.campaigns.pause"]);
  }, 120_000);

  it("a version the platform would refuse is never offered for approval; it is rebuilt once the account setting is recorded", async () => {
    const seen: any[] = [];
    // The double's own platform check: a launch needs an account setting recorded at connection.
    const { ads, approver } = await setup({
      preflight: async (input) => {
        seen.push(input.payload);
        return input.payload.googleAds?.loginCustomerId ? null : { class: "setup_required", message: "the launch request needs googleAds.loginCustomerId" };
      },
    });
    await run(6);
    const p = (await h!.su(`select * from ov.paid_proposals where kind = 'campaign'`))[0];
    await h!.deps.db.tx("ov_web", (c) => c.query(`update ov.paid_proposals set requested = $2, requested_by = $3 where id = $1`, [p.id, { amountMinor: 50_000 }, approver]), { "ov.actor_user_id": approver, "ov.actor_via": "dashboard" });
    await h!.deps.db.tx("ov_app", (c) => c.query(`insert into ov.jobs (key, class, payload, due_at) values ($1, 'paid_version', $2, $3)`, [`paid_version:${p.id}:1`, { proposalId: p.id }, h!.clock.now()]));
    await run(3);
    // Checked on the exact request (approved terms included), refused: no version, no launch action, no decision item.
    expect(seen.at(-1).approved).toMatchObject({ maxTotalMinor: 50_000, sharedBudget: false, currency: "USD" });
    const blocked = (await h!.su(`select needs, state_reason, current_version_id from ov.paid_proposals where id = $1`, [p.id]))[0];
    expect(blocked.needs).toEqual(["setup"]);
    expect(blocked.state_reason).toMatch(/loginCustomerId/);
    expect(blocked.current_version_id).toBeNull();
    expect(await h!.su(`select count(*)::int n from ov.actions where kind = 'paid_launch'`)).toEqual([{ n: 0 }]);
    expect(await h!.su(`select count(*)::int n from ov.exceptions where kind = 'paid_setup' and scope = 'account:gads' and state = 'open'`)).toEqual([{ n: 1 }]);
    // The operator records the setting on the account; the version is rebuilt with the stated amount and waits.
    await h!.su(`update ov.accounts set meta = meta || '{"googleAds":{"loginCustomerId":"1234567890"}}' where id = 'gads'`);
    await h!.deps.db.tx("ov_app", (c) => c.query(`insert into ov.jobs (key, class, payload, due_at) values ($1, 'paid_version', $2, $3)`, [`paid_version:${p.id}:2`, { proposalId: p.id }, h!.clock.now()]));
    await run(3);
    const launch = (await h!.su(`select state, payload from ov.actions where kind = 'paid_launch'`))[0];
    expect(launch.state).toBe("pending_review");
    expect(launch.payload.request.googleAds).toEqual({ loginCustomerId: "1234567890" });
    expect(ads.writes).toHaveLength(0);
    expect(await h!.su(`select count(*)::int n from ov.exceptions where kind = 'paid_setup' and state = 'open'`)).toEqual([{ n: 0 }]);
  }, 120_000);

  it("refuses a pause that could move spend elsewhere, and a pause naming another campaign", async () => {
    const { ads } = await setup();
    const now = h!.clock.now();
    const shared = (await h!.su(`insert into ov.managed_campaigns (platform, account_id, external_campaign_id, origin, shared_budget, portfolio_bidding, state) values ('google_ads', 'gads', 'cmp-shared', 'handed_over', true, false, 'active') returning id`))[0].id;
    const own = (await h!.su(`insert into ov.managed_campaigns (platform, account_id, external_campaign_id, origin, shared_budget, portfolio_bidding, state) values ('google_ads', 'gads', 'cmp-own', 'handed_over', false, false, 'active') returning id`))[0].id;
    const mk = (key: string, mcId: string, campaignId: string) =>
      h!.su(`insert into ov.actions (action_key, channel, operation, spend_effect, account_id, kind, payload, content_hash, state, wake_at, evidence_class) values ($1, 'google_ads', 'googleads.campaigns.pause', 'reduce_or_stop', 'gads', 'paid_pause', $2, 'h', 'eligible', $3, 'simulated') returning id`, [key, { managedCampaignId: mcId, request: { campaignId, managedCampaignIds: [campaignId] }, requiredChoices: [] }, now]);
    const [a1] = await mk("pause-shared", shared, "cmp-shared");
    const [a2] = await mk("pause-other", own, "cmp-unrelated");
    const [a3] = await mk("pause-own", own, "cmp-own");
    await run(3);
    const st = async (id: string) => (await h!.su(`select state, last_policy from ov.actions where id = $1`, [id]))[0];
    expect((await st(a1.id)).state).toBe("retired");
    expect((await st(a1.id)).last_policy.refusals.map((r: any) => r.code)).toContain("unsafe_spend_change");
    expect((await st(a2.id)).state).toBe("retired");
    expect(["submitted", "verified"]).toContain((await st(a3.id)).state);
    expect(ads.writes.map((w) => w.payload.campaignId)).toEqual(["cmp-own"]);
  }, 60_000);

  it("a quoted fee is recorded as an exact fee proposal; no purchase path exists for billing", async () => {
    await setup();
    const { recordFeeQuote } = await import("../../src/engine/pipeline/paid");
    const conv = (await h!.su(`insert into ov.conversations (channel, account_id, handle, state) values ('outreach', 'gads', 'editor@example.test', 'stopped') returning id`))[0].id;
    const id = await h!.deps.db.tx("ov_app", (c) => recordFeeQuote(c, { channel: "outreach", accountId: "gads", conversationId: conv, amountMinor: 50_000, currency: "USD", summary: "A swap costs $500", messageId: null, validUntil: new Date(h!.clock.now().getTime() + 86400_000), now: h!.clock.now() }));
    const v = (await h!.su(`select v.* from ov.paid_proposals p join ov.paid_proposal_versions v on v.id = p.current_version_id where p.id = $1`, [id]))[0];
    expect(Number(v.max_total_minor)).toBe(50_000);
    expect(v.spec.kind).toBe("fee");
    // Provider billing has no operation, proposal or approval path anywhere.
    const billing = await h!.su(`select count(*)::int n from ov.paid_proposals where platform ilike '%billing%' or platform ilike '%credit%'`);
    expect(billing[0].n).toBe(0);
  }, 60_000);
});
