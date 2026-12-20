/**
 * Family 13, paid (plan section 12, OD-21, OD-26, OD-27). Proven organic angles become exact paid proposals that wait
 * for their own purchase approval. No category of Legiit service is excluded by default: a proposal fails only on the
 * platform's own verified rule for the operation (Meta: an ad set targeting the EU needs its payer and beneficiary
 * recorded) or on a restriction the person granting the account configured, and only there. No simulated forecast is
 * needed. An edited budget voids the approval given to the earlier version; the new version launches once, inside its
 * cap. Evidenced waste pauses only the managed campaign. Provider billing (a credit top-up, a plan change) is never a
 * proposal. Seller rule: a recruitment angle stops at the intake gate; the look-alike buyer angle is proposed.
 */
import { describe, expect, it } from "vitest";
import { expectRecruitmentStopped, familyWorld, type FamilyWorld } from "./kit";
import * as write from "../../src/web/dashboard/write";
import { reconcileVisitSources, recordCoverage, utcDay } from "../../src/measurement/visit-sources";

const SEO = "https://legiit.com/categories/seo";
const LINKS = "https://legiit.com/categories/link-building";

async function stateAmounts(w: FamilyWorld, amountMinor: number) {
  const s = await w.session("purchase_approver", true);
  const open = await w.q(`select id from ov.paid_proposals where kind = 'campaign' and 'amount' = any(needs)`);
  for (const p of open) await write.setPaidValues(w.h.t.db, s, p.id, { amountMinor }, w.h.clock.now());
  return open.length;
}

/**
 * Evidence that a visits source covered `site` on every UTC day from `from` to now, recorded as the tag_visits job
 * records the tag's days. The waste decision reads a campaign's visits only where its run is shown to be measured.
 */
async function tagCovered(w: FamilyWorld, site: string, from: Date) {
  const now = w.h.clock.now();
  const start = new Date(`${utcDay(from)}T00:00:00Z`);
  const end = new Date(Date.parse(`${utcDay(now)}T00:00:00Z`) + 86_400_000);
  await w.h.deps.db.tx("ov_reconciler", async (c) => {
    await recordCoverage(c, { source: "tag", site, status: "covered", from: start, to: end, calendar: "UTC", basis: { fixture: "tag events on each day" }, recordedBy: "tag_visits", evidenceClass: "simulated", now });
    await reconcileVisitSources(c, [{ site, day: utcDay(start) }], now, "other");
  });
}

const proposals = (w: FamilyWorld) =>
  w.q(`select p.id, p.platform, p.state, p.needs, p.state_reason, p.current_version_id, wo.angle, wo.meta from ov.paid_proposals p join ov.work_orders wo on wo.id = p.work_order_id where p.kind = 'campaign' order by wo.angle, p.platform`);

describe("family 13: paid", () => {
  it("proposes every eligible category, refuses only on the platform's rule or a configured restriction, voids an approval on edit, launches once and pauses only the managed campaign", async () => {
    const w = await familyWorld();
    await w.account("gads-legiit", "google_ads", ["googleads.campaigns.create", "googleads.campaigns.pause", "googleads.reporting.read"]);
    await w.account("meta-legiit", "meta_ads", ["metaads.campaigns.create", "metaads.campaigns.pause", "metaads.insights.read"]);
    // Settings recorded on each ads account at connection; no EU payer or beneficiary is recorded for Meta.
    await w.h.su(`update ov.accounts set meta = '{"currency":"USD","googleAds":{"loginCustomerId":"1234567890"}}' where id = 'gads-legiit'`);
    await w.h.su(`update ov.accounts set meta = '{"currency":"USD","metaAds":{"pageId":"1234567890"}}' where id = 'meta-legiit'`);
    // A restriction the person granting the Meta account configured. Nothing else is excluded anywhere.
    await w.h.su(`update ov.grants set exclusions = '[{"kind":"topic","value":"link building","note":"not on Meta for now"}]' where account_id = 'meta-legiit'`);
    for (const a of ["gads-legiit", "meta-legiit"]) {
      await w.choice("learning.min_sample", `account:${a}`, 20);
      await w.choice("measurement.evaluate_after_hours", `account:${a}`, 12);
      // What each account is billed on top of ad spend, from its billing settings: nothing here (no tax added).
      await w.charges(a, 0);
    }
    await w.destination({ url: SEO, product: "marketplace" });
    await w.destination({ url: LINKS, product: "marketplace", title: "Link building services", mainOffer: "Link building packages you can order today" });

    const angle = (summary: string, destination: string, keywords: string[], country: string) => ({ kind: "proven_angle", summary, products: ["marketplace"], meta: { destination, keywords, country, organicChannel: "x", value: 14, actionId: `organic-${keywords[0]}` } });
    const r = await w.ingest("13-paid", [
      angle("Proven on x: LOOKALIKE-THIRTEEN hire an SEO freelancer who audits your agency's client sites", SEO, ["hire seo freelancer"], "US"),
      angle("Proven on x: LINKS-THIRTEEN link building packages agencies can resell", LINKS, ["link building packages"], "US"),
      angle("Proven on x: EURO-THIRTEEN technical SEO audits for Berlin agencies", SEO, ["seo audit agentur"], "DE"),
      angle("Proven on x: RECRUIT-THIRTEEN start selling your SEO services on Legiit and find freelance work", SEO, ["sell seo services"], "US"),
    ]);
    expect(r.retired).toBe(1);
    await expectRecruitmentStopped(w, "RECRUIT-THIRTEEN");

    // Proposals are drafted; with no cost-per-click evidence on these accounts each waits for a person to state an
    // amount. No simulated forecast is part of any of them.
    for (let i = 0; i < 12 && (await w.q(`select id from ov.paid_proposals`)).length < 5; i++) await w.run(1);
    let ps = await proposals(w);
    expect(ps.map((p) => [p.angle.match(/[A-Z]+-THIRTEEN/)![0], p.platform])).toEqual([
      ["EURO-THIRTEEN", "google_ads"],
      ["EURO-THIRTEEN", "meta_ads"],
      ["LINKS-THIRTEEN", "google_ads"],
      ["LOOKALIKE-THIRTEEN", "google_ads"],
      ["LOOKALIKE-THIRTEEN", "meta_ads"],
    ]);
    expect(ps.every((p) => p.needs.includes("amount"))).toBe(true);
    // The link-building angle is not planned on Meta, where the configured restriction covers it; it is proposed on
    // Google, where nothing excludes it.
    const links = ps.find((p) => p.angle.includes("LINKS-THIRTEEN"))!;
    expect(links.meta.excludedOn).toEqual([{ accountId: "meta-legiit", detail: 'topic "link building" is excluded on this account' }]);
    expect(JSON.stringify(await w.q(`select draft from ov.paid_proposals`))).not.toMatch(/forecast":\s*\{|simulat(ed|ion) (forecast|result)s? (shows|predicts)/i);

    // The approver states an amount on each. Each version is checked against its platform's own rules first: the
    // EU ad set on Meta lacks the payer and beneficiary Meta requires, so it is never offered for approval there.
    expect(await stateAmounts(w, 50_000)).toBe(5);
    for (let i = 0; i < 12 && (await w.q(`select id from ov.jobs where class = 'paid_version' and state <> 'succeeded'`)).length; i++) await w.run(1);
    await w.run(1);
    ps = await proposals(w);
    const euMeta = ps.find((p) => p.angle.includes("EURO-THIRTEEN") && p.platform === "meta_ads")!;
    expect(euMeta.current_version_id).toBeNull();
    expect(euMeta.needs).toEqual(["terms"]);
    expect(euMeta.state_reason).toMatch(/dsa_payor and dsa_beneficiary/);
    expect(await w.q(`select id from ov.actions where kind = 'paid_launch' and payload->>'proposalId' = $1`, [euMeta.id])).toEqual([]);
    // The same angle on Google, and every other version, waits for its own purchase approval.
    // Each held launch is put on the list once its dispatch job runs (the pulse claims a bounded batch at a time).
    const held = () => w.q(`select d.id, a.id as action_id, a.channel, a.payload from ov.decision_items d join ov.actions a on a.id = d.current_action_id where d.state = 'waiting' order by a.channel, a.payload->>'text'`);
    for (let i = 0; i < 6 && (await held()).length < 4; i++) await w.run(1);
    const waiting = await held();
    expect(waiting).toHaveLength(4);
    for (const x of waiting) {
      expect((await w.q(`select kind from ov.action_requirements where action_id = $1 and state = 'open'`, [x.action_id])).map((x2) => x2.kind)).toEqual(["purchase"]);
      expect(x.payload.proposal.maxTotalMinor).toBe(50_000);
    }
    expect(waiting.map((x) => x.payload.proposal.spec.targeting.locations[0]).sort()).toEqual(["DE", "US", "US", "US"]);
    expect(w.writes.filter((x) => x.channel === "google_ads" || x.channel === "meta_ads")).toEqual([]);

    // A staff reviewer has no purchase authority: nothing launches on that decision.
    const lookGoogle = waiting.find((x) => x.channel === "google_ads" && x.payload.proposal.spec.targeting.keywords.includes("hire seo freelancer"))!;
    await w.decide([lookGoogle.id], "approve", "reviewer").catch((e: Error) => expect(e.message).toMatch(/authority|purchase|role/i));
    await w.run(1);
    expect(w.writes.filter((x) => x.op === "googleads.campaigns.create")).toEqual([]);
    expect((await w.q(`select state from ov.action_requirements where action_id = $1 and kind = 'purchase'`, [lookGoogle.action_id]))[0].state).toBe("open");

    // The purchase approver approves the exact version, then edits its budget before it goes out: the approval given
    // to the earlier version is void, the new version returns to the list once, and nothing launches on the old terms.
    await w.decide([lookGoogle.id], "approve", "purchase_approver");
    const pid = lookGoogle.payload.proposalId as string;
    await write.setPaidValues(w.h.t.db, await w.session("purchase_approver", true), pid, { amountMinor: 40_000 }, w.h.clock.now());
    for (let i = 0; i < 12 && (await w.q(`select id from ov.jobs where class = 'paid_version' and state <> 'succeeded'`)).length; i++) await w.run(1);
    await w.run(1);
    expect(w.writes.filter((x) => x.op === "googleads.campaigns.create")).toEqual([]);
    expect((await w.q(`select state from ov.actions where id = $1`, [lookGoogle.action_id]))[0].state).toBe("voided");
    const v2 = (await w.q(`select a.id, a.state, a.decision_item_id, a.payload from ov.actions a where a.kind = 'paid_launch' and a.payload->>'proposalId' = $1 and a.id <> $2`, [pid, lookGoogle.action_id]))[0];
    expect(v2.state).toBe("pending_review");
    expect(v2.payload.proposal.maxTotalMinor).toBe(40_000);
    const again = (await w.waiting()).filter((x) => x.action_id === v2.id);
    expect(again).toHaveLength(1);

    // Approved as edited: launched exactly once, with the approved cap, and registered as a managed campaign.
    await w.decide([again[0]!.id], "approve", "purchase_approver");
    await w.run(3);
    const created = w.writes.filter((x) => x.op === "googleads.campaigns.create");
    expect(created).toHaveLength(1);
    expect(created[0]!.payload.approved).toMatchObject({ maxTotalMinor: 40_000, sharedBudget: false, portfolioBidding: false, locations: ["US"] });
    const mc = (await w.q(`select * from ov.managed_campaigns`))[0];
    expect(mc).toMatchObject({ platform: "google_ads", account_id: "gads-legiit", origin: "created", state: "active", external_campaign_id: created[0]!.externalId });
    await w.run(3);
    expect(w.writes.filter((x) => x.op === "googleads.campaigns.create")).toHaveLength(1);

    // Results: 40 clicks, measured visits, none qualified. Evidenced waste pauses the managed campaign, and only it:
    // an unrelated campaign in the same ads account with worse numbers is never touched. (The tag measured legiit.com
    // on every day of the run: the campaign's visits are measured throughout.)
    await tagCovered(w, "legiit.com", new Date((await w.q(`select verified_at from ov.actions where id = $1`, [mc.launch_action_id]))[0].verified_at));
    w.metrics.set(mc.external_campaign_id, { spend_minor: 12_000, clicks: 40, impressions: 3000 });
    w.metrics.set("unrelated-campaign", { spend_minor: 90_000, clicks: 400, impressions: 30_000 });
    for (let i = 0; i < 25; i++) {
      await w.h.su(`insert into ov.events_raw (event_id, source, payload) values ($1, 'test', '{}')`, [`paid13-${i}`]);
      await w.h.su(`insert into ov.visits (event_id, occurred_at, measurable, qualified, destination_group, visitor_status, action_id, metric_version, evidence_class) values ($1, $2, true, false, 'legiit_com', 'unknown', $3, 1, 'simulated')`, [`paid13-${i}`, w.h.clock.now(), mc.launch_action_id]);
    }
    for (let i = 0; i < 24 && !w.writes.some((x) => x.op === "googleads.campaigns.pause"); i++) await w.run(1);
    const pauses = w.writes.filter((x) => x.op === "googleads.campaigns.pause");
    expect(pauses).toHaveLength(1);
    expect(pauses[0]!.payload).toMatchObject({ campaignId: mc.external_campaign_id, managedCampaignIds: [mc.external_campaign_id] });
    expect(JSON.stringify(w.writes)).not.toContain("unrelated-campaign");
    // The verified pause is recorded on the monitor's next cycle.
    for (let i = 0; i < 6 && (await w.q(`select state from ov.managed_campaigns where id = $1`, [mc.id]))[0].state !== "paused_by_system"; i++) await w.run(1);
    expect((await w.q(`select state from ov.managed_campaigns where id = $1`, [mc.id]))[0].state).toBe("paused_by_system");
    // A paused campaign stays paused: a restart is a new proposal with a fresh approval, never an automatic step.
    await w.run(6);
    expect(w.writes.filter((x) => x.op === "googleads.campaigns.create")).toHaveLength(1);

    // Nothing anywhere proposes provider billing: every proposal is a campaign on an ads platform, and no operation
    // that could top up credits or change a plan is planned or sent.
    expect((await w.q(`select distinct kind, platform from ov.paid_proposals order by platform`)).map((x) => `${x.kind}:${x.platform}`)).toEqual(["campaign:google_ads", "campaign:meta_ads"]);
    expect(await w.q(`select id from ov.actions where spend_effect = 'provider_plan_or_billing'`)).toEqual([]);
    // The seller rule held throughout: nothing drafted, proposed or sent carries the recruitment angle.
    expect(JSON.stringify(await w.q(`select draft from ov.paid_proposals`))).not.toContain("RECRUIT-THIRTEEN");
  });
});
