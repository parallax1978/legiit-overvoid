/**
 * The campaign-plan job: a campaign seed from the strategy becomes a stored proposal, assignments for people and
 * pieces of work that enter the ordinary intake carrying their campaign, their own key and their form. The
 * deterministic model double stands in for the model throughout.
 */
import type pg from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createModelDouble, RESPONDERS } from "@overvoid/emulators";
import { harness, type Harness } from "../support/harness";
import { runNow, runQueued, seedBuyers, seedKnowledge } from "../support/strategy-world";
import { coreHandlers } from "../../src/engine/handlers";
import { openException } from "../../src/engine/exceptions";
import { campaignRow, plannerForms, plannerInput, seedContext, storeCampaignPlan } from "../../src/engine/pipeline/strategy-campaign";
import { gatherCampaign } from "../../src/engine/pipeline/strategy-inputs";
import { WAKE_PROVIDER } from "../../src/engine/pipeline/strategy-wake";
import { CAMPAIGN_FORMS, isCampaignPiece } from "../../src/families/campaign-forms";
import { ModelUnavailable } from "../../src/roles/model";
import { ROLE_SPECS, type CampaignProposal } from "../../src/roles/specs";
import * as cmo from "../../src/cmo/service";
import { wordingOf } from "../../src/web/dashboard/cited";
import { campaignDetail, campaignList } from "../../src/web/dashboard/strategy";
import { workBlockers } from "../../src/web/dashboard/work-blockers";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

type Answer = (input: any) => any;
const RECRUITS = "Become a seller on Legiit and start freelancing today";

/** What a job records while the provider refuses the account (as when its credit has run out). */
const REFUSED = "the model provider did not answer. It refused the request for this account. That happens when the account has no credit left, or when its key or its access to the model is not accepted. Overvoid tries again by itself";

/**
 * A harness with the double, a first strategy written, and its two campaigns waiting to be planned. `fail` makes the
 * planner's calls fail: with the fault it returns, or with a broken connection when it returns true.
 */
async function boot(opts: { planner?: Answer; fail?: () => boolean | Error } = {}) {
  const seen: any[] = [];
  const model = createModelDouble({
    overrides: { planner: (i: any) => (seen.push(i), (opts.planner ?? RESPONDERS.planner!)(i)) },
    fail: (call) => {
      const fault = call.roleId === "planner" ? opts.fail?.() : undefined;
      return fault instanceof Error ? fault : fault ? new Error("upstream connection reset") : undefined;
    },
  });
  h = await harness({ adapters: [], handlers: coreHandlers, model, certify: true });
  await seedKnowledge(h);
  const ids = await seedBuyers(h);
  expect((await runNow(h, "strategy")).result).toMatchObject({ version: 1, campaigns: ["marketplace-buyers", "command_center-buyers"] });
  return { h, model, seen, ids };
}
const campaign = async (key: string) => (await h!.su<Record<string, any>>(`select * from ov.campaigns where key = $1`, [key]))[0]!;
const pieces = (campaignId: string) => h!.su<Record<string, any>>(`select * from ov.opportunities where meta->>'campaignId' = $1 order by meta->>'assetKey'`, [campaignId]);
/** A work order for a piece, as selection writes a private draft for a proposed campaign. */
async function draftFor(o: Record<string, any>, state: "queued" | "preview" | "retired" | "blocked" | "measuring", meta: Record<string, unknown> = {}): Promise<string> {
  const gate = (await h!.su<{ id: string }>(`insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome) values ('work_order', 'work_order', $1, 'test', 'test', true, 'pass') returning id`, [o.id]))[0]!.id;
  return (
    await h!.su<{ id: string }>(
      `insert into ov.work_orders (opportunity_id, family, channel, kind, audience, evidence, angle, measurement, role, next_decision_at, state, work_order_gate_id, preview, action_kind, form, meta, created_at)
       values ($1, '01-virtual-cmo', $2, 'original', '{}', '{}', $3, '{}', 'copywriter', $4, $5, $6, $9, 'original', $7, $8, $4) returning id`,
      [o.id, o.channel, o.angle, h!.clock.now(), state, gate, o.meta.form, meta, state !== "measuring"],
    )
  )[0]!.id;
}

/** One read of the records, as a dashboard screen makes it. */
async function onScreen<T>(f: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await h!.t.su.connect();
  try {
    return await f(c);
  } finally {
    c.release();
  }
}

/** A signed-in person with no special role, as the chat sees them (the same person when asked for again). */
async function viewer() {
  const known = (await h!.su<{ id: string }>(`select id from ov.users where email = 'viewer@example.test'`))[0]?.id;
  const id = known ?? (await h!.su<{ id: string }>(`insert into ov.users (email, display_name, is_owner) values ('viewer@example.test', 'viewer', false) returning id`))[0]!.id;
  if (!known) await h!.su(`insert into ov.user_roles (user_id, role) values ($1, 'viewer')`, [id]);
  return cmo.chatSession(h!.deps.db, { authenticator: cmo.CHAT_AUTHENTICATOR, principalId: id, attributes: { email: "viewer@example.test" } });
}

describe("campaigns", () => {
  it("a campaign is planned from its theme's evidence, and each planned piece becomes an opportunity carrying its campaign, key and form", async () => {
    const { model, seen, ids } = await boot();
    const before = model.calls;
    const ran = await runQueued(h!, "campaign_plan");
    expect(ran.map((r) => r.result).sort((a, b) => String(b!.campaign).localeCompare(String(a!.campaign)))).toEqual([
      expect.objectContaining({ campaign: "marketplace-buyers", planned: true, pieces: 3, blocked: 0, ready: false }),
      expect.objectContaining({ campaign: "command_center-buyers", planned: true, pieces: 3, blocked: 0, ready: false }),
    ]);
    // One planner call per campaign, no more.
    expect(model.calls - before).toBe(2);

    // What the planner was given for Command Center: that product's facts and its buyers' words, nothing else's.
    const given = seen.find((i) => i.seed.key === "command_center-buyers");
    expect(given.product).toMatchObject({ id: "command_center", priority: "primary", destinations: ["https://legiit.com/command-center/start"] });
    expect(given.product.facts.map((f: any) => f.statement)).toEqual(["Command Center reads a business's website and recommends what to do next.", "Command Center is free to try for 7 days."]);
    expect(given.evidence.map((e: any) => e.quote).sort()).toEqual(["I run the business alone and have no idea what marketing to do next.", "I want a plan for my marketing without paying an agency a retainer."]);
    expect(given.theme.title).toBe("to be told the next step");
    expect(given.audience.who).toBe("a business owner doing everything alone");
    // Only what Overvoid can write itself is offered: the shared table, one entry per row.
    expect(given.forms.map((f: any) => [f.form, f.channel])).toEqual(CAMPAIGN_FORMS.map((f) => [f.form, f.channel]));
    expect(given.forms[0].name).toBe(`${CAMPAIGN_FORMS[0]!.name}: ${CAMPAIGN_FORMS[0]!.use}`);
    // What can be measured today is said from the records: nothing is recorded yet, and that is what it says.
    expect(given.measurable.map((m: any) => [m.metric, m.available])).toEqual([["visits through tracked links", false], ["search clicks and impressions", false], ["email clicks", false], ["sign-ups and orders", false]]);
    expect(given.measurable[0].note).toMatch(/^Not measured yet/);
    expect(ROLE_SPECS.planner.input.safeParse(given).success).toBe(true);

    const k = await campaign("command_center-buyers");
    expect(k.state).toBe("proposed");
    const proposal = k.proposal as CampaignProposal;
    expect(proposal.assets.map((a) => [a.key, a.form, a.channel])).toEqual([["piece-1", "article", "legiit_blog"], ["piece-2", "post", "linkedin"], ["piece-3", "newsletter", "email"]]);
    expect((await h!.su(`select role_id from ov.role_runs where id = $1`, [k.role_run_id]))[0]).toMatchObject({ role_id: "planner" });
    // What it was planned from is stored by id, with nothing blocked.
    expect(k.inputs.evidence.map((e: any) => e.findingId).sort()).toEqual([...ids.command_center].sort());
    expect(k.inputs.facts.map((f: any) => f.key)).toEqual(["claim.command-center", "claim.command-center-trial"]);
    expect(k.inputs.forms).toHaveLength(CAMPAIGN_FORMS.length);
    expect(k.inputs.measurable).toHaveLength(4);
    expect(k.inputs.blocked).toEqual([]);

    const made = await pieces(k.id);
    expect(made).toHaveLength(3);
    for (const [n, o] of made.entries()) {
      const asset = proposal.assets[n]!;
      expect(o).toMatchObject({ family: "01-virtual-cmo", origin: "strategy", work_kind: "original", products: ["command_center"], channel: asset.channel, angle: asset.angle, state: "detected", owner_role: "strategist", account_id: null, evidence_class: "simulated" });
      expect(o.meta).toEqual({ campaignId: k.id, campaignKey: "command_center-buyers", assetKey: asset.key, themeId: "th-command_center", form: asset.form, purpose: asset.purpose, campaignAsset: true });
      expect(isCampaignPiece(o.meta)).toBe(true);
      // The findings behind the proposal's research, and a verified buyer page for the product.
      expect([...o.finding_ids].sort()).toEqual([...ids.command_center].sort());
      expect(o.destination_url).toBe("https://legiit.com/command-center/start");
      expect(o.objective).toBe("buyer_acquisition");
      expect(o.intake_gate_id).toBeTruthy();
      expect(o.dedupe_key).toBe(`campaign:command_center-buyers:${asset.key}`);
    }
    // The marketplace campaign's pieces rest on the marketplace's buyers and link to its page.
    const m = await pieces((await campaign("marketplace-buyers")).id);
    expect(m.every((o) => o.destination_url === "https://legiit.com/marketplace" && o.products[0] === "marketplace" && o.finding_ids.every((f: string) => ids.marketplace.includes(f)))).toBe(true);

    // What the plan asks of people becomes assignments under the campaign's key, in the plan's order.
    const tasks = await h!.su<Record<string, any>>(`select key, title, department, source, body from ov.team_tasks where key like 'campaign:command_center-buyers:%' order by key`);
    expect(tasks.map((t) => [t.key, t.title, t.department])).toEqual([
      ["campaign:command_center-buyers:1", "Make Legiit blog available", "developer"],
      ["campaign:command_center-buyers:2", "Make LinkedIn available", "owner"],
      ["campaign:command_center-buyers:3", "Make Email to Legiit's list available", "owner"],
    ]);
    expect(tasks[0]!.source).toMatchObject({ kind: "campaign", campaignId: k.id, campaignKey: "command_center-buyers", task: 1 });
    expect(tasks[0]!.body).toMatchObject({ problem: "Make Legiit blog available", instructions: ["Make Legiit blog available"], importance: "The pieces for it are ready", expected: "", criteria: [] });

    // Planning again does nothing: the proposal stands and no piece is made twice.
    expect((await runNow(h!, "campaign_plan", { campaignId: k.id })).result).toMatchObject({ campaign: "command_center-buyers", pieces: 3, pending: 3, ready: false });
    expect(await pieces(k.id)).toHaveLength(3);
    expect(model.calls - before).toBe(2);
  });

  it("hands the strategy's sentences to the planner in the planner's own numbering, and the campaign is then read under that one numbering (D-093)", async () => {
    const { seen } = await boot();
    // The strategy numbers what it cites on its own: the Command Center buyers are not its first statements, and the
    // planner is given them as its e1 and e2.
    const s = (await h!.su<Record<string, any>>(`select id, body, inputs from ov.strategies order by version desc limit 1`))[0]!;
    const theirs = s.inputs.evidence as Array<{ id: string; findingId: string; product: string }>;
    const [a, b] = theirs.filter((e) => e.product === "command_center") as [(typeof theirs)[number], (typeof theirs)[number]];
    const other = theirs.find((e) => e.product === "marketplace")!;
    const whyNow = `${a.id} asks what to do next and ${b.id} wants a plan, unlike ${other.id}.`;
    await h!.su(`update ov.campaigns set seed = jsonb_set(seed, '{whyNow}', to_jsonb($2::text)) where key = $1`, ["command_center-buyers", whyNow]);
    const body = s.body as { themes: Array<Record<string, any>>; audiences: Array<Record<string, any>>; positioning: Array<Record<string, any>> };
    const theme = body.themes.find((t) => t.id === "th-command_center")!;
    theme.insight = `Owners want the next step, as ${a.id} and ${b.id} say.`;
    theme.why = `Evidence ${other.id} is about another product.`;
    const audience = body.audiences.find((x) => x.id === theme.audienceId)!;
    audience.problem = `They do not know what to do next (${a.id}).`;
    audience.objections = [`A retainer, as ${b.id} says.`];
    body.positioning.find((x) => x.product === "command_center")!.statement = `The next step, named: what ${a.id} asks for.`;
    await h!.su(`update ov.strategies set body = $2 where id = $1`, [s.id, JSON.stringify(body)]);

    await runQueued(h!, "campaign_plan");
    const given = seen.find((i) => i.seed.key === "command_center-buyers");
    const k = await campaign("command_center-buyers");
    const mine = k.inputs.evidence as Array<{ id: string; findingId: string }>;
    const [a1, b1] = [mine.find((e) => e.findingId === a.findingId)!.id, mine.find((e) => e.findingId === b.findingId)!.id];
    // The two lists number the same statements differently, which is what the planner was confused by.
    expect([a1, b1].sort()).toEqual(["e1", "e2"]);
    expect([a.id, b.id]).not.toEqual([a1, b1]);
    const n = (id: string) => id.slice(1);
    expect(given.seed.whyNow).toBe(`${a1} asks what to do next and ${b1} wants a plan, unlike statement ${n(other.id)} in the strategy.`);
    expect(given.theme.insight).toBe(`Owners want the next step, as ${a1} and ${b1} say.`);
    expect(given.theme.why).toBe(`Statement ${n(other.id)} in the strategy is about another product.`);
    expect(given.audience.problem).toBe(`They do not know what to do next (${a1}).`);
    expect(given.audience.objections).toEqual([`A retainer, as ${b1} says.`]);
    expect(given.positioning).toBe(`The next step, named: what ${a1} asks for.`);
    // Every id the planner reads in a sentence is one in the list beside it.
    const listed = new Set(given.evidence.map((e: any) => e.id));
    for (const text of [given.seed.whyNow, given.theme.insight, given.theme.why, given.audience.problem, ...given.audience.objections, given.positioning]) for (const id of String(text).match(/\be\d+\b/g) ?? []) expect(listed.has(id)).toBe(true);
    expect(ROLE_SPECS.planner.input.safeParse(given).success).toBe(true);
    // The reason is stored beside the plan as the planner was given it; the strategy's own sentence is not changed.
    expect(k.inputs.reason).toBe(given.seed.whyNow);
    expect(k.seed.whyNow).toBe(whyNow);

    // On the campaign's page the reason is read in the plan's numbering; the Strategy screen keeps the strategy's.
    const d = (await onScreen((c) => campaignDetail(c, "command_center-buyers")))!;
    expect(d.campaign.wording.reason).toBe(`Statement ${n(a1)} asks what to do next and statement ${n(b1)} wants a plan, unlike statement ${n(other.id)} in the strategy.`);
    expect(d.campaign.seed.whyNow).toBe(`Statement ${n(a.id)} asks what to do next and statement ${n(b.id)} wants a plan, unlike statement ${n(other.id)}.`);
    expect(d.campaign.wording.plan).not.toBeNull();
    expect(JSON.stringify(wordingOf(d.campaign.wording.plan))).not.toMatch(/\be\d+\b/);
    // Ask Overvoid says the same words as the page.
    const out = (await cmo.strategy(h!.deps.db, await viewer())) as any;
    expect(out.campaigns.find((x: any) => x.key === "command_center-buyers").whyNow).toBe(d.campaign.wording.reason);

    // A plan written before the reason was stored (2026-12-26) is carried over when it is read, to the same words.
    await h!.su(`update ov.campaigns set inputs = inputs - 'reason' where key = $1`, ["command_center-buyers"]);
    expect((await onScreen((c) => campaignDetail(c, "command_center-buyers")))!.campaign.wording.reason).toBe(d.campaign.wording.reason);
    // A campaign with no plan yet has no numbering of its own: its reason is read as the strategy wrote it.
    await h!.su(`update ov.campaigns set proposal = 'null'::jsonb, inputs = 'null'::jsonb where key = $1`, ["command_center-buyers"]);
    expect((await onScreen((c) => campaignDetail(c, "command_center-buyers")))!.campaign.wording).toEqual({ plan: null, cited: [], reason: d.campaign.seed.whyNow });
  });

  it("says why a piece is not being written while the model for that work has not passed its test, instead of 'writing it now'", async () => {
    await boot();
    await runQueued(h!, "campaign_plan");
    const k = await campaign("command_center-buyers");
    const [first] = await pieces(k.id);
    const wo = await draftFor(first!, "queued");
    const waits = async () => (await onScreen((c) => campaignDetail(c, "command_center-buyers")))!.writingWaits;
    // What the campaign itself is said to be doing, on its page and in the Strategy screen's list.
    const state = async () => {
      const page = (await onScreen((c) => campaignDetail(c, "command_center-buyers")))!.campaign.pieces;
      const row = (await onScreen((c) => campaignList(c))).find((x) => x.key === "command_center-buyers")!.pieces;
      expect(row).toEqual(page);
      return page;
    };
    // Every kind of work a piece passes through has a tested model: the piece is in fact being written, and the
    // campaign, whose plan is written, is said to be writing its pieces, not to be planned.
    expect(await waits()).toBeNull();
    expect(await state()).toEqual({ wait: null });
    // A private draft does not wait for the writer's test (D-094): with no tested writer nothing is said to wait.
    await h!.su(`update ov.model_certificates set valid = false where capability = 'write'`);
    expect(await waits()).toBeNull();
    expect(await state()).toEqual({ wait: null });
    await h!.su(`update ov.model_certificates set valid = true where capability = 'write'`);
    // As after a release that changed the editor's instructions: the model chosen for editorial judgement has to pass
    // its test again, and until it has, production defers the piece. The test is under way.
    await h!.su(`update ov.model_certificates set valid = false where capability = 'editorial'`);
    const attempt = (await h!.su<{ id: string }>(`insert into ov.gate_attempts (capability, trigger, candidates, status) values ('editorial', '{}', $1, 'running') returning id`, [["test-model"]]))[0]!.id;
    expect(await waits()).toEqual({ capability: "editorial", work: "editorial judgement", why: "testing" });
    expect(await state()).toEqual({ wait: "testing" });
    // The test stopped for credit, as the model check records it: that is what the piece waits for now.
    await h!.deps.db.tx("ov_app", (c) =>
      openException(c, { kind: "model_gate_needs_credit", scope: "capability:editorial", summary: "Testing for editorial judgement is waiting for AI credit.", tried: [], ifNoAnswer: "The test resumes by itself once credit is added.", smallestFix: "Add AI credit at the provider." }),
    );
    expect(await waits()).toEqual({ capability: "editorial", work: "editorial judgement", why: "credit" });
    expect(await state()).toEqual({ wait: "credit" });
    // Where several kinds of work wait, the reason that needs someone to act is the one given: the safety check comes
    // before the editor on a piece's way and is only being tested.
    await h!.su(`update ov.model_certificates set valid = false where capability = 'classify'`);
    expect(await waits()).toEqual({ capability: "editorial", work: "editorial judgement", why: "credit" });
    await h!.su(`update ov.exceptions set state = 'resolved', resolved_at = now() where kind = 'model_gate_needs_credit'`);
    expect(await waits()).toEqual({ capability: "classify", work: "the safety check", why: "testing" });
    await h!.deps.db.tx("ov_app", (c) =>
      openException(c, { kind: "model_gate_needs_credit", scope: "capability:editorial", summary: "Testing for editorial judgement is waiting for AI credit.", tried: [], ifNoAnswer: "The test resumes by itself once credit is added.", smallestFix: "Add AI credit at the provider." }),
    );
    await h!.su(`update ov.model_certificates set valid = true where capability = 'classify'`);
    // The wait is said of pieces that are waiting to be written only: nothing is claimed once the piece is set aside,
    // nor of a piece a writing job has taken up.
    await h!.su(`update ov.work_orders set meta = meta || '{"retired":"its campaign was declined"}' where id = $1`, [wo]);
    expect(await waits()).toBeNull();
    await h!.su(`update ov.work_orders set meta = meta - 'retired', state = 'producing' where id = $1`, [wo]);
    expect(await waits()).toBeNull();
    await h!.su(`update ov.work_orders set state = 'queued' where id = $1`, [wo]);
    expect(await waits()).toEqual({ capability: "editorial", work: "editorial judgement", why: "credit" });
    // The model passes: the piece is being written again, and the page may say so.
    await h!.su(`update ov.gate_attempts set status = 'passed', finished_at = now() where id = $1`, [attempt]);
    await h!.su(`update ov.exceptions set state = 'resolved', resolved_at = now() where kind = 'model_gate_needs_credit'`);
    await h!.su(`update ov.model_certificates set valid = true where capability = 'editorial'`);
    expect(await waits()).toBeNull();
    expect(await state()).toEqual({ wait: null });
    // Only a campaign that is planned and not yet up for a decision is said to be writing its pieces: one that is
    // ready is waiting for a person, and one with no plan is being planned.
    await h!.su(`update ov.campaigns set state = 'ready' where key = 'command_center-buyers'`);
    expect(await state()).toBeNull();
    await h!.su(`update ov.campaigns set state = 'proposed', proposal = 'null'::jsonb, inputs = 'null'::jsonb where key = 'command_center-buyers'`);
    expect(await state()).toBeNull();
  });

  it("a piece worded to recruit is not created and is recorded on the campaign; the rest of the plan stands", async () => {
    const planner: Answer = (i) => {
      const out = RESPONDERS.planner!(i) as any;
      return { ...out, assets: out.assets.map((a: any) => (a.key === "piece-2" ? { ...a, angle: RECRUITS } : a)), people: [...out.people, { who: "marketer", task: "Invite freelancers looking for work to sign up as sellers", why: "More sellers" }] };
    };
    await boot({ planner });
    const ran = await runQueued(h!, "campaign_plan");
    expect(ran.find((r) => r.result!.campaign === "marketplace-buyers")!.result).toMatchObject({ planned: true, pieces: 2, blocked: 1 });
    const k = await campaign("marketplace-buyers");
    expect((await pieces(k.id)).map((o) => o.meta.assetKey)).toEqual(["piece-1", "piece-3"]);
    expect(await h!.su(`select 1 from ov.opportunities where angle = $1`, [RECRUITS])).toHaveLength(0);
    expect(k.inputs.blocked).toEqual([expect.objectContaining({ assetKey: "piece-2", form: "post", channel: "linkedin", reason: expect.stringMatching(/^seller rule: /) })]);
    expect((k.proposal as CampaignProposal).assets.map((a) => a.key)).toEqual(["piece-1", "piece-3"]);
    // The recruiting task is not handed to anyone either.
    expect((k.proposal as CampaignProposal).people.some((p) => /sign up as sellers/.test(p.task))).toBe(false);
    expect(await h!.su(`select 1 from ov.team_tasks where title ilike '%sellers%'`)).toHaveLength(0);
  });

  it("the intake gate itself blocks a recruiting piece, whatever let it through before", async () => {
    await boot();
    const row = await campaign("command_center-buyers");
    const out = await h!.deps.db.tx("ov_app", async (c) => {
      const kk = (await campaignRow(c, row.id))!;
      const s = (await c.query(`select body, inputs from ov.strategies where id = $1`, [kk.strategy_id])).rows[0];
      const seed = seedContext(s.body, kk);
      const records = (await gatherCampaign(c, h!.clock.now(), 28, kk.product, seed.theme!, s.inputs))!;
      const forms = plannerForms(h!.deps);
      const answer = RESPONDERS.planner!(plannerInput(h!.clock.now(), kk, seed.theme!, seed.audience!, seed.positioning, records, forms)) as CampaignProposal;
      // Stored without the repair step: only the intake gate stands between this wording and an opportunity.
      const proposal = { ...answer, assets: answer.assets.map((a) => (a.key === "piece-1" ? { ...a, purpose: RECRUITS } : a.key === "piece-2" ? { ...a, angle: RECRUITS } : a)) };
      return storeCampaignPlan(c, kk, { proposal, records, forms, blocked: [], repairs: [], roleRunId: null, checkAfterSeconds: 1200 }, h!.clock.now());
    });
    expect(out).toMatchObject({ stored: true, pieces: 1, blocked: 2 });
    const after = await campaign("command_center-buyers");
    expect((await pieces(after.id)).map((o) => o.meta.assetKey)).toEqual(["piece-3"]);
    expect(after.inputs.blocked.map((b: any) => [b.assetKey, b.reason.slice(0, 12)])).toEqual([["piece-1", "seller rule:"], ["piece-2", "seller rule:"]]);
    expect(await h!.su(`select 1 from ov.opportunities where state = 'retired'`)).toHaveLength(0);
  });

  it("a proposal that recruits in its own idea is not stored: the campaign is closed with the reason and never planned again", async () => {
    const planner: Answer = (i) => ({ ...(RESPONDERS.planner!(i) as any), title: RECRUITS });
    const { model } = await boot({ planner });
    const before = model.calls;
    const ran = await runQueued(h!, "campaign_plan");
    expect(ran.find((r) => r.result!.campaign === "marketplace-buyers")!.result).toMatchObject({ planned: false, recruitment: true });
    const k = await campaign("marketplace-buyers");
    expect(k).toMatchObject({ state: "closed", proposal: null });
    expect(k.decision_note).toMatch(/^Not planned\. The proposal was worded to recruit freelancers or sellers/);
    expect(await pieces(k.id)).toHaveLength(0);
    expect(await h!.su(`select 1 from ov.team_tasks where key like 'campaign:marketplace-buyers:%'`)).toHaveLength(0);
    // Nothing brings it back: not the strategy job's next run, not a request for a fresh strategy.
    h!.clock.advance(6 * 3600);
    await runNow(h!, "strategy", { trigger: "owner" });
    await runQueued(h!, "campaign_plan");
    expect(model.calls - before).toBe(2 + 1); // two plans, then one strategy; no second plan for a closed campaign
    expect((await campaign("marketplace-buyers")).state).toBe("closed");
  });

  it("a new plan waits for the owner: nothing starts until he approves it, then only what he did not leave out, and a campaign approved with its plan needs no second decision (D-103)", async () => {
    const model = createModelDouble({ overrides: {} });
    h = await harness({ adapters: [], handlers: coreHandlers, model, certify: true });
    await seedKnowledge(h);
    await seedBuyers(h);
    const stored = await runNow(h, "strategy", {}, { waiting: true });
    expect(stored.result).toMatchObject({ version: 1, waiting: true, campaigns: ["marketplace-buyers", "command_center-buyers"] });
    const [p] = await h.su<{ id: string; state: string }>(`select id, state from ov.strategies`);
    expect(p!.state).toBe("waiting");
    // Nothing is set in motion: no campaign, no planner call, no rebuilt search plan, and the job that would do it refuses.
    const started = async () => (await h!.su<{ n: number }>(`select ((select count(*) from ov.campaigns) + (select count(*) from ov.jobs where class = 'campaign_plan') + (select count(*) from ov.jobs where key = 'sources_sync:strategy:1'))::int as n`))[0]!.n;
    expect(await started()).toBe(0);
    expect((await runNow(h, "strategy", { apply: p!.id })).result).toEqual({ skipped: "the plan is waiting, so it sets nothing in motion", version: 1 });
    expect(await started()).toBe(0);
    // A piece written meanwhile is not briefed from a plan nobody approved.
    expect(await h.su(`select 1 from ov.strategies where state = 'approved'`)).toHaveLength(0);

    // The owner leaves one campaign out and approves the plan.
    await h.su(`update ov.strategies set state = 'approved', decided_at = $2, left_out = '{marketplace-buyers}' where id = $1`, [p!.id, h.clock.now()]);
    const applied = await runNow(h, "strategy", { apply: p!.id });
    expect(applied.result).toMatchObject({ applied: true, version: 1, campaigns: ["command_center-buyers"], leftOut: ["marketplace-buyers"] });
    expect((await h.su<{ key: string; state: string; decided: boolean }>(`select key, state, decided_at is not null as decided from ov.campaigns`))).toEqual([{ key: "command_center-buyers", state: "proposed", decided: true }]);
    expect(await h.su(`select 1 from ov.jobs where key = 'sources_sync:strategy:1'`)).toHaveLength(1);
    // Set in motion twice, nothing is added.
    expect((await runNow(h, "strategy", { apply: p!.id })).result).toMatchObject({ applied: true, campaigns: [] });
    expect(await h.su(`select 1 from ov.campaigns`)).toHaveLength(1);

    // Its pieces written, it runs: approved with its plan, it does not stop at "ready" for a second decision.
    await runQueued(h, "campaign_plan");
    const k = await campaign("command_center-buyers");
    expect(k.state).toBe("proposed");
    for (const o of await pieces(k.id)) await draftFor(o, "preview");
    expect((await runNow(h, "campaign_plan", { campaignId: k.id })).result).toMatchObject({ pending: 0, ready: true });
    expect((await campaign("command_center-buyers")).state).toBe("approved");

    // He puts the other one back: it is prepared now, approved from the start.
    await h.su(`update ov.strategies set left_out = '{}' where id = $1`, [p!.id]);
    expect((await runNow(h, "strategy", { apply: p!.id })).result).toMatchObject({ applied: true, campaigns: ["marketplace-buyers"], leftOut: [] });
    expect(await campaign("marketplace-buyers")).toMatchObject({ state: "proposed" });
    expect((await campaign("marketplace-buyers")).decided_at).not.toBeNull();

    // A newer version takes nothing over until it is approved: the plan in use stays the one he approved.
    await h.su(`insert into ov.strategies (version, body, inputs, input_hash, reason) select 2, body, inputs, 'h2', 'test' from ov.strategies where version = 1`);
    const v2 = (await h.su<{ id: string }>(`select id from ov.strategies where version = 2`))[0]!.id;
    expect((await runNow(h, "strategy", { apply: v2 })).result).toMatchObject({ skipped: expect.stringContaining("waiting") });
    await h.su(`update ov.strategies set state = 'approved' where version = 2`);
    expect((await runNow(h, "strategy", { apply: p!.id })).result).toEqual({ skipped: "a newer plan is in use", version: 1 });
  });

  it("a campaign is ready once every piece is written, turned down or held with a reason", async () => {
    await boot();
    await runQueued(h!, "campaign_plan");
    const k = await campaign("command_center-buyers");
    const [a, b, c] = await pieces(k.id);
    // A check is queued for later; nothing is written yet, so it finds three pieces waiting and looks again later.
    expect(await runQueued(h!, "campaign_plan")).toHaveLength(0);
    h!.clock.advance(3600);
    const first = (await runQueued(h!, "campaign_plan")).find((r) => r.payload.campaignId === k.id)!;
    expect(first.result).toMatchObject({ campaign: "command_center-buyers", pieces: 3, pending: 3, ready: false });
    expect(await h!.su(`select 1 from ov.jobs where class = 'campaign_plan' and state = 'queued' and payload->>'campaignId' = $1 and payload->>'check' = '2'`, [k.id])).toHaveLength(1);

    // Selection writes one as a private draft, holds one with a reason, and the editor turns one down.
    const draft = await draftFor(a!, "queued");
    await h!.su(`update ov.opportunities set state = 'scored', decision = $2 where id = $1`, [b!.id, { reason: "not ready: no verified page for it" }]);
    await draftFor(c!, "retired", { retired: "editor: says nothing a buyer could use" });
    expect((await runNow(h!, "campaign_plan", { campaignId: k.id })).result).toMatchObject({ pieces: 3, pending: 1, ready: false });
    expect((await campaign("command_center-buyers")).state).toBe("proposed");
    await h!.su(`update ov.work_orders set state = 'preview' where id = $1`, [draft]);
    expect((await runNow(h!, "campaign_plan", { campaignId: k.id })).result).toMatchObject({ pieces: 3, pending: 0, ready: true });
    expect((await campaign("command_center-buyers")).state).toBe("ready");
    // The other campaign is untouched, and a ready campaign is not looked at again.
    expect((await campaign("marketplace-buyers")).state).toBe("proposed");
    expect((await runNow(h!, "campaign_plan", { campaignId: k.id })).result).toEqual({ campaign: "command_center-buyers", skipped: "already ready" });
  });

  it("a declined campaign retires its pieces that have not gone out, with the reason, and leaves the rest alone", async () => {
    await boot();
    await runQueued(h!, "campaign_plan");
    const k = await campaign("command_center-buyers");
    const [a, b, c] = await pieces(k.id);
    const draft = await draftFor(a!, "preview");
    await h!.su(`update ov.opportunities set state = 'scored' where id = $1`, [a!.id]);
    // One piece already went out and is being measured: its record and its result stay.
    const sent = await draftFor(c!, "measuring");
    await h!.su(`update ov.opportunities set state = 'acted' where id = $1`, [c!.id]);
    await h!.su(`update ov.campaigns set state = 'declined' where id = $1`, [k.id]);

    expect((await runNow(h!, "campaign_plan", { campaignId: k.id, closed: true })).result).toEqual({ campaign: "command_center-buyers", retired: 2 });
    const after = Object.fromEntries((await pieces(k.id)).map((o) => [o.meta.assetKey, o]));
    expect(after["piece-1"]).toMatchObject({ state: "retired" });
    expect(after["piece-1"]!.decision).toMatchObject({ reason: "campaign declined" });
    expect(after["piece-2"]).toMatchObject({ state: "retired" });
    expect(after["piece-2"]!.decision).toMatchObject({ reason: "campaign declined" });
    expect(after["piece-3"]!.state).toBe("acted");
    expect((await h!.su(`select state, meta from ov.work_orders where id = $1`, [draft]))[0]).toMatchObject({ state: "retired", meta: { retired: "campaign declined" } });
    expect((await h!.su(`select state from ov.work_orders where id = $1`, [sent]))[0]).toMatchObject({ state: "measuring" });
    // The other campaign's pieces are not touched, and running it again changes nothing.
    expect((await pieces((await campaign("marketplace-buyers")).id)).every((o) => o.state === "detected")).toBe(true);
    expect((await runNow(h!, "campaign_plan", { campaignId: k.id, closed: true })).result).toEqual({ campaign: "command_center-buyers", retired: 0 });
    expect(b!.state).toBe("detected");
  });

  it("a planner call that fails is not repeated in a loop: the campaign waits for the owner or the review period", async () => {
    let failing = true;
    const { model } = await boot({ fail: () => failing });
    const before = model.calls;
    const ran = await runQueued(h!, "campaign_plan");
    expect(ran.map((r) => [r.state, r.result!.planned, r.result!.retryLater, r.result!.reason])).toEqual([["succeeded", false, true, "The model call failed."], ["succeeded", false, true, "The model call failed."]]);
    expect(model.calls - before).toBe(2);
    expect((await campaign("marketplace-buyers")).state).toBe("proposed");
    const open = await h!.su<Record<string, any>>(`select kind, scope, summary from ov.exceptions where state = 'open' order by scope`);
    expect(open.map((e) => [e.kind, e.scope])).toEqual([["campaign", "campaign:command_center-buyers"], ["campaign", "campaign:marketplace-buyers"]]);
    expect(open[0]!.summary).toMatch(/is not planned yet\. The model call failed\./);

    // The strategy job's later runs do not plan it again by themselves.
    failing = false;
    h!.clock.advance(6 * 3600);
    expect((await runNow(h!, "strategy")).result).toEqual({ skipped: "unchanged" });
    expect(await runQueued(h!, "campaign_plan")).toHaveLength(0);
    expect(model.calls - before).toBe(2);
    // After the review period they are planned again, once each.
    h!.clock.advance(7 * 86400);
    expect((await runNow(h!, "strategy")).result).toEqual({ skipped: "unchanged" });
    const again = await runQueued(h!, "campaign_plan");
    expect(again.map((r) => r.result!.planned)).toEqual([true, true]);
    expect(model.calls - before).toBe(4);
    expect(await h!.su(`select 1 from ov.exceptions where state = 'open'`)).toHaveLength(0);
  });

  it("when the provider does not take the call a campaign's planning waits and tries again by itself: no problem is recorded for the campaign, and it is planned once the provider answers", async () => {
    let refusing = true;
    const { model } = await boot({ fail: () => (refusing ? new ModelUnavailable("provider_refused", "402 Insufficient funds") : false) });
    const before = model.calls;
    const waiting = await runQueued(h!, "campaign_plan");
    // A wait, not a failed plan: both jobs are put off with the reason and look again by themselves.
    expect(waiting.map((r) => [r.state, r.result, r.defer_reason])).toEqual([["deferred", null, REFUSED], ["deferred", null, REFUSED]]);
    expect(model.calls - before).toBe(2);
    const put = await h!.su<{ id: string; wake_condition: string; due_at: Date }>(`select id, wake_condition, due_at from ov.jobs where id = any($1)`, [waiting.map((r) => r.id)]);
    expect(put.map((j) => j.wake_condition)).toEqual([WAKE_PROVIDER, WAKE_PROVIDER]);
    expect(put.every((j) => j.due_at.getTime() > h!.clock.now().getTime())).toBe(true);
    // Nothing is stored and the campaigns stay to be planned. One record says the work waits; none says a plan failed.
    expect((await campaign("marketplace-buyers"))).toMatchObject({ state: "proposed", proposal: null });
    expect((await campaign("command_center-buyers"))).toMatchObject({ state: "proposed", proposal: null });
    const open = await h!.su<Record<string, any>>(`select id, kind, scope, summary from ov.exceptions where state = 'open'`);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ kind: "capability", scope: "capability:strategy" });
    expect(open[0]!.summary).toMatch(/^A campaign plan waits because the model provider did not answer, and it tries again by itself\. It refused the request for this account\./);
    // Ask Overvoid says why each plan waits.
    const told = (await cmo.strategy(h!.deps.db, await viewer())) as any;
    expect(told.campaigns.map((k: any) => [k.key, k.plan, k.planWaitsFor]).sort()).toEqual([["command_center-buyers", null, REFUSED], ["marketplace-buyers", null, REFUSED]]);
    // So do the screens: the provider put its refusal down to the account's money, so each campaign waits for AI
    // credit, with the time of its next try, and the credit blocker names the plans among what waits.
    const shown = await onScreen((c) => campaignList(c));
    expect(shown.map((k) => [k.key, k.planWait?.credit, k.planWait?.reason]).sort()).toEqual([["command_center-buyers", true, REFUSED], ["marketplace-buyers", true, REFUSED]]);
    expect(shown.map((k) => k.planWait?.nextTryAt).sort()).toEqual(put.map((j) => j.due_at.toISOString()).sort());
    const [credit, ...others] = await onScreen((c) => workBlockers(c));
    expect(others).toEqual([]);
    expect(credit!.title).toBe("AI credit has run out: campaign plans wait for it");

    // The strategy job's own runs leave them alone: each campaign has its planning job waiting.
    const due = Math.max(...put.map((j) => j.due_at.getTime()));
    h!.clock.advance((due - h!.clock.now().getTime()) / 1000);
    expect((await runNow(h!, "strategy")).result).toEqual({ skipped: "unchanged" });
    // Still refused at their next look: they wait again, on the same record.
    const again = await runQueued(h!, "campaign_plan");
    expect(again.map((r) => [r.id, r.state]).sort()).toEqual(waiting.map((r) => [r.id, "deferred"]).sort());
    expect(model.calls - before).toBe(4);
    expect(await h!.su(`select id, state from ov.exceptions`)).toEqual([{ id: open[0]!.id, state: "open" }]);

    // The provider answers: the same jobs plan both campaigns. The calls nobody answered did not count as asking.
    refusing = false;
    h!.clock.advance(3600);
    const planned = await runQueued(h!, "campaign_plan");
    expect(planned.map((r) => [r.id, r.state, r.result!.planned]).sort()).toEqual(waiting.map((r) => [r.id, "succeeded", true]).sort());
    expect(model.calls - before).toBe(6);
    expect((await campaign("marketplace-buyers")).proposal).not.toBeNull();
    expect((await campaign("command_center-buyers")).proposal).not.toBeNull();
    // The wait's record is closed with the calls that succeeded, and no problem was ever recorded for a campaign.
    expect(await h!.su(`select kind, state from ov.exceptions`)).toEqual([{ kind: "capability", state: "resolved" }]);
    const after = (await cmo.strategy(h!.deps.db, await viewer())) as any;
    expect(after.campaigns.map((k: any) => k.planWaitsFor)).toEqual([null, null]);
    expect((await onScreen((c) => campaignList(c))).map((k) => k.planWait)).toEqual([null, null]);
    expect(await onScreen((c) => workBlockers(c))).toEqual([]);
  });

  it("a planner call the provider took and then cut off may have been paid for: the campaign's plan is recorded as failed, not asked for again by itself", async () => {
    const real = Date.now.bind(Date);
    let passed = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => real() + passed);
    try {
      // Each planner call runs for most of a minute before the provider answers with a fault of its own.
      const { model } = await boot({ fail: () => ((passed += 45_000), new ModelUnavailable("server", "504 the upstream took too long")) });
      const before = model.calls;
      const ran = await runQueued(h!, "campaign_plan");
      const said = "The model provider gave no answer after a model may have worked on the request.";
      expect(ran.map((r) => [r.state, r.result!.planned, r.result!.retryLater, r.result!.reason])).toEqual([["succeeded", false, true, said], ["succeeded", false, true, said]]);
      expect(model.calls - before).toBe(2);
      expect((await h!.su<{ kind: string }>(`select kind from ov.exceptions where state = 'open'`)).map((e) => e.kind)).toEqual(["campaign", "campaign"]);
      // Nothing waits to ask again.
      expect(await h!.su(`select 1 from ov.jobs where class = 'campaign_plan' and state in ('queued', 'deferred')`)).toHaveLength(0);
    } finally {
      clock.mockRestore();
    }
  });

  it("a planner call that timed out may have been answered: the plan is not asked for again by the same job", async () => {
    const { model } = await boot({ fail: () => new ModelUnavailable("timeout", "no answer in time") });
    const before = model.calls;
    const ran = await runQueued(h!, "campaign_plan");
    expect(ran.map((r) => [r.state, r.result!.planned, r.result!.retryLater, r.result!.reason])).toEqual([["succeeded", false, true, "The model did not answer in time."], ["succeeded", false, true, "The model did not answer in time."]]);
    expect(model.calls - before).toBe(2);
    expect((await h!.su<{ kind: string }>(`select kind from ov.exceptions where state = 'open'`)).map((e) => e.kind)).toEqual(["campaign", "campaign"]);
  });

  it("waits, without failing, while no model is certified for planning", async () => {
    await boot();
    (h!.deps as { model: unknown }).model = null;
    const ran = await runQueued(h!, "campaign_plan");
    expect(ran.map((r) => r.state)).toEqual(["deferred", "deferred"]);
    expect((await campaign("marketplace-buyers")).proposal).toBeNull();
    expect((await h!.su(`select kind, scope from ov.exceptions where state = 'open'`))[0]).toMatchObject({ kind: "capability", scope: "capability:strategy" });
  });
});

describe("Ask Overvoid about the strategy", () => {
  it("answers from the stored strategy and campaigns: what it says, what it rests on and where each campaign stands", async () => {
    await boot();
    await runQueued(h!, "campaign_plan");
    const out = (await cmo.strategy(h!.deps.db, await viewer())) as any;
    expect(out.note).toBeNull();
    expect(out.strategy).toMatchObject({ version: 1, whyItWasWritten: "First strategy: none existed yet.", summary: expect.stringMatching(/^Go after the buyers who asked for help in public/) });
    expect(out.lastRun.outcome).toBe("wrote version 1");
    // A theme is shown with the buyers' own words and where they were said, never with the model's short ids.
    const theme = out.strategy.themes.find((t: any) => t.product === "command_center");
    expect(theme).toMatchObject({ title: "to be told the next step", status: "pursue", audience: "a business owner doing everything alone" });
    expect(theme.buyerStatements.map((e: any) => e.quote).sort()).toEqual(["I run the business alone and have no idea what marketing to do next.", "I want a plan for my marketing without paying an agency a retainer."]);
    expect(theme.buyerStatements[0].url).toMatch(/^https:\/\/community\.example\//);
    expect(JSON.stringify(out.strategy.themes)).not.toMatch(/"evidenceIds"|"e\d+"/);
    // Positioning names the verified fact it rests on.
    expect(out.strategy.positioning.find((p: any) => p.product === "command_center").restsOnVerifiedFacts).toEqual([{ statement: "Command Center reads a business's website and recommends what to do next.", source: "https://cc.legiit.com/" }]);
    expect(out.strategy.writtenFrom).toMatchObject({ buyerStatementsRead: 6, buyerStatementsOnRecordByProduct: { marketplace: 4, command_center: 2 }, verifiedFacts: 5 });
    expect(out.strategy.neededFromPeople.length).toBeGreaterThan(0);
    // Campaigns: the plan as stored, and the state in words.
    const k = out.campaigns.find((x: any) => x.key === "command_center-buyers");
    expect(k).toMatchObject({ product: "command_center", fromStrategyVersion: 1, whyNow: "People are asking for this now", state: expect.stringMatching(/^being prepared/) });
    expect(k.plan.pieces.map((a: any) => [a.form, a.channel])).toEqual([["article", "legiit_blog"], ["post", "linkedin"], ["newsletter", "email"]]);
    expect(k.plan.research.buyerStatements.length).toBeGreaterThan(0);
    expect(k.plan.piecesNotWritten).toEqual([]);
    expect(out.decideOn).toMatch(/cannot approve or decline/);
    // The chat's read changes nothing.
    expect((await campaign("command_center-buyers")).state).toBe("proposed");
  });

  it("says that the strategy waits because the model provider did not answer, also after a later run ended because of it", async () => {
    const model = createModelDouble({ fail: (call) => (call.roleId === "cmo" ? new ModelUnavailable("provider_refused", "402 Insufficient funds") : undefined) });
    h = await harness({ adapters: [], handlers: coreHandlers, model, certify: true });
    await seedKnowledge(h);
    await seedBuyers(h);
    expect((await runNow(h, "strategy")).state).toBe("deferred");
    const waiting = (await cmo.strategy(h.deps.db, await viewer())) as any;
    expect(waiting.strategy).toBeNull();
    expect(waiting.note).toMatch(/see lastRun for what the latest attempt found, or what it waits for/);
    expect(waiting.lastRun.outcome).toBe(`waiting: ${REFUSED}`);
    // The next scheduled run ends because one is already waiting. What a person is told is still the wait.
    h.clock.advance(60);
    expect((await runNow(h, "strategy")).result).toEqual({ skipped: "another strategy run is already waiting" });
    expect(((await cmo.strategy(h.deps.db, await viewer())) as any).lastRun.outcome).toBe(`waiting: ${REFUSED}`);
  });

  it("says there is no strategy yet, with what the latest run found, instead of inventing one", async () => {
    h = await harness({ adapters: [], handlers: coreHandlers, model: createModelDouble({}), certify: true });
    const before = (await cmo.strategy(h.deps.db, await viewer())) as any;
    expect(before).toMatchObject({ strategy: null, lastRun: null, campaigns: [] });
    expect(before.note).toMatch(/^No marketing strategy has been written yet/);
    await runNow(h, "strategy");
    const after = (await cmo.strategy(h.deps.db, { ...(await cmo.chatSession(h.deps.db, { authenticator: cmo.CHAT_AUTHENTICATOR, principalId: (await h.su<{ id: string }>(`select id from ov.users where email = 'viewer@example.test'`))[0]!.id, attributes: { email: "viewer@example.test" } })) })) as any;
    expect(after.strategy).toBeNull();
    expect(after.lastRun.outcome).toBe("no product has a verified fact yet, so there is nothing true to say about one");
  });
});
