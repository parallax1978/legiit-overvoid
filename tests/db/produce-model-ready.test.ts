/**
 * A piece is started only when every kind of model work it passes through has a tested model (D-083).
 *
 * A piece is written by several models in turn: one writes the brief, one the copy, one checks the facts and the
 * rules, one judges it as an editor, one reads it for seller recruitment. Each kind of work may be done only by a model
 * that passed the private check with the current instructions. Before this rule a piece whose writer had no tested
 * model still paid for its brief, stopped at the writer, waited four pulses and paid for the brief again, for as long
 * as the writer stayed untested. Now it asks nothing of any model until all of them can do their part.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { harness, type Harness } from "../support/harness";
import { simAdapters, simWorld } from "../support/sim-adapters";
import { coreHandlers } from "../../src/engine/handlers";
import { createModelDouble, MODEL_DOUBLE_ID } from "../../packages/emulators/src/model-double";
import { insertOpportunity } from "../../src/engine/pipeline/discover";
import { rolesAhead } from "../../src/engine/pipeline/produce";
import { EVIDENCE_RULE } from "../../src/families/evidence";
import { issueCertificates, refusalBeforeCall } from "../../src/roles/harness";

// No writing test is asked for any more (D-100, tests/db/writing-test-off.test.ts). These cases exercise the
// certificate rules through the writer, so the rule is switched on here to keep each case as it was written.
vi.mock("../../src/roles/writing-test", () => ({ WRITING_TEST: true }));

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const DEST = "https://legiit.com/categories/seo";
const scores = (v: number) => ({ interesting: v, relevant: v, commercial: v, credible: v, distinctive: v, fit: v });

describe("the roles a piece passes through", () => {
  it("an original piece has a brief, a writer, the review, an editor and the seller-rule reading, in that order", () => {
    expect(rolesAhead({ role: "copywriter", action_kind: "original", meta: {} }, false)).toEqual(["strategist", "copywriter", "reviewer", "editor", "seller_rule_classifier"]);
  });

  it("adds the localiser for a British-spelling audience and the designer when the piece carries an image", () => {
    expect(rolesAhead({ role: "copywriter", action_kind: "original", meta: { locale: "en-GB" } }, true)).toEqual(["strategist", "copywriter", "reviewer", "editor", "localiser", "designer", "seller_rule_classifier"]);
    expect(rolesAhead({ role: "copywriter", action_kind: "original", meta: { locale: "en-US" } }, false)).not.toContain("localiser");
  });

  it("a reply has no brief and no editor; a requested item is written by the writer first", () => {
    expect(rolesAhead({ role: "responder", action_kind: "reply", meta: {} }, false)).toEqual(["responder", "reviewer", "seller_rule_classifier"]);
    expect(rolesAhead({ role: "responder", action_kind: "requested_item", meta: { requestedItem: "article" } }, false)).toEqual(["copywriter", "responder", "reviewer", "seller_rule_classifier"]);
  });

  it("a follow-up built in code from an approved pitch needs no writer, and a person's own wording needs no writer and no editor", () => {
    expect(rolesAhead({ role: "copywriter", action_kind: "follow_up", meta: { pitch: "The approved pitch" } }, false)).toEqual(["reviewer", "seller_rule_classifier"]);
    expect(rolesAhead({ role: "copywriter", action_kind: "follow_up", meta: { pitch: "  " } }, false)).toContain("copywriter");
    expect(rolesAhead({ role: "copywriter", action_kind: "original", preview: true, meta: { personEdit: { text: "My own words" } } }, false)).toEqual(["strategist", "reviewer", "seller_rule_classifier"]);
    // Own wording counts only on a private draft: anywhere else the piece is written and judged as usual.
    expect(rolesAhead({ role: "copywriter", action_kind: "original", preview: false, meta: { personEdit: { text: "My own words" } } }, false)).toContain("editor");
  });
});

describe("a piece asks nothing of any model until every model it needs has passed its test", () => {
  /** A subject two people raised, selected, with the double chosen for every kind of work and tested for none. */
  async function start() {
    const calls: string[] = [];
    h = await harness({
      adapters: simAdapters(simWorld()), handlers: coreHandlers, certify: false,
      model: createModelDouble({
        onCall: (call) => void calls.push(call.roleId),
        overrides: { editor: () => ({ verdict: "publish", scores: scores(0.85), swap: { generic: false, why: "" }, best: "It says one specific thing", problems: [], note: "Publishable as written" }) },
      }),
    });
    const now = h.clock.now();
    // The model check would test the double by itself and pass it for everything. It is switched off here, so that
    // only the kinds of work a test names have a tested model.
    await h.su(`update ov.schedules set active = false where id = 'model_gate'`);
    await h.su(`insert into ov.destinations (url, final_url, destination_class, destination_group, product, status, title, main_offer, last_rendered_at) values ($1, $1, 'buyer', 'legiit_com', 'marketplace', 'healthy', 'Hire SEO freelancers', 'SEO services', $2)`, [DEST, now]);
    await h.su(`insert into ov.sources (id, family, kind, config, active) values ('02-research-listening:web.demand', '02-research-listening', 'web.demand', '{}', false) on conflict (id) do nothing`);
    const ids: string[] = [];
    let n = 0;
    for (const q of ["We need to hire someone for local SEO for our dental clinic.", "Looking for a local SEO provider for a law firm, who is good?"]) {
      n++;
      const r = await h.su(
        `insert into ov.findings (signal_ids, source_id, family, kind, summary, quote, url, observed_at, products, evidence_strength, fresh_until, meta, dedupe_key)
         values ('{}', '02-research-listening:web.demand', '02-research-listening', 'demand', $1, $2, $3, $4, '{marketplace}', 0.8, $5, $6, $7) returning id`,
        [q.slice(0, 60), q, `https://community.example/t/need-${n}/${n}`, now, new Date(now.getTime() + 14 * 86400_000), { buyerIntent: "buyer", service: "local seo", itemKind: "page", freshness: "current", evidenceRule: EVIDENCE_RULE, signal: "buying_request" }, `ready-${n}`],
      );
      ids.push(String(r[0].id));
    }
    const c = await h.t.su.connect();
    try {
      expect(await insertOpportunity(c, { family: "02-research-listening", origin: "listening", findingIds: ids, products: ["marketplace"], objective: "buyer_acquisition", audienceIntents: ["buyers_of_services"], angle: "What to ask a local SEO provider before hiring one", workKind: "original", destinationUrl: DEST, nextCheckAt: now, ownerRole: "strategist", dedupeKey: "opp-ready", components: { evidenceStrength: 0.8, audienceRelevance: 0.8 } }, "simulated", now)).toBe("inserted");
    } finally {
      c.release();
    }
    await h.su(`insert into ov.jobs (key, class, payload, due_at) values ('now:select:ready', 'select', '{}', $1)`, [now]);
    return calls;
  }
  const certify = (...capabilities: string[]) =>
    h!.t.db.tx("ov_gate", async (c) => {
      for (const capability of capabilities) await issueCertificates(c, { capability, modelId: MODEL_DOUBLE_ID, report: { fixture: "test" }, at: h!.clock.now() });
    });
  /** Several pulses, far enough apart that a job waiting four pulses is tried again more than once. */
  const pulses = async (n: number) => {
    for (let i = 0; i < n; i++) {
      await h!.tick();
      h!.clock.advance(300);
    }
  };
  /** The states of the pieces selection planned from the subject (it plans one for each form that fits). */
  const pieces = async () => ((await h!.su(`select state from ov.work_orders order by created_at, id`)) as Array<{ state: string }>).map((w) => w.state);
  const produceJobs = async () => (await h!.su(`select state, wake_condition, defer_reason from ov.jobs where class = 'produce' order by created_at, id`)) as Array<{ state: string; wake_condition: string | null; defer_reason: string | null }>;
  const written = async () => {
    for (let i = 0; i < 60; i++) {
      const now = await pieces();
      if (now.length && now.every((s) => s === "preview")) break;
      await pulses(1);
    }
    return pieces();
  };
  const runs = async () => ((await h!.su(`select role_id, count(*)::int as n from ov.role_runs group by 1 order by 1`)) as Array<{ role_id: string; n: number }>).map((r) => `${r.role_id}:${r.n}`);

  it("a private draft does not wait for the writer's test: it waits whole while the editor is untested, and is then written by the first listed writer, recorded as not certified (D-094)", async () => {
    const calls = await start();
    // The brief's model, the review's and the classifier's have passed. The writer's and the editor's have not.
    await certify("strategy", "classify", "review");
    expect((await refusalBeforeCall(h!.deps, "strategist"))).toBeNull();
    // Work that can be sent still needs a tested writer. A private draft, which is never sent, does not.
    expect((await refusalBeforeCall(h!.deps, "copywriter"))?.code).toBe("no_qualified_model");
    expect(await refusalBeforeCall(h!.deps, "copywriter", "routine", true)).toBeNull();
    // That holds for writing alone: the roles that check facts, rules and recruitment are never asked untested.
    await h!.su(`update ov.model_certificates set valid = false where capability = 'review'`);
    expect((await refusalBeforeCall(h!.deps, "reviewer", "routine", true))?.code).toBe("no_qualified_model");
    await h!.su(`update ov.model_certificates set valid = true where capability = 'review'`);

    // Twelve pulses: the piece is taken up, waits four pulses and is taken up again, more than once.
    await pulses(12);
    const planned = await pieces();
    expect(planned.length).toBeGreaterThan(0);
    expect(planned.every((s) => s === "queued")).toBe(true);
    const waiting = await produceJobs();
    expect(waiting).toHaveLength(planned.length);
    for (const job of waiting) {
      expect(job.state).toBe("deferred");
      expect(job.wake_condition).toBe("capability");
      expect(job.defer_reason).toMatch(/^no configured model is certified for routine editorial work as editor/);
    }
    // Nothing was asked of any model, the brief's included: no call reached the provider and none is on record.
    expect(calls).toEqual([]);
    expect(await runs()).toEqual([]);
    const told = (await h!.su(`select scope, summary from ov.exceptions where kind = 'capability' and state = 'open'`)) as Array<{ scope: string; summary: string }>;
    expect(told).toHaveLength(1);
    expect(told[0]!.scope).toBe("capability:no_qualified_model");
    expect(told[0]!.summary).toMatch(/^Production waits: no configured model is certified for routine editorial work as editor/);

    // The editor's model passes: every piece is written by itself, and each model is asked once for each piece.
    await certify("editorial");
    expect((await written()).every((s) => s === "preview")).toBe(true);
    const once = planned.length;
    expect(await runs()).toEqual([`copywriter:${once}`, `editor:${once}`, `reviewer:${once}`, `seller_rule_classifier:${once}`, `strategist:${once}`]);
    expect(calls).toHaveLength(once * 5);
    // The record says which model wrote without a certificate; every checking role held one.
    const held = (await h!.su(`select role_id, bool_and(certified) as every, bool_or(certified) as some from ov.role_runs group by 1 order by 1`)) as Array<{ role_id: string; every: boolean; some: boolean }>;
    expect(held.map((r) => `${r.role_id}:${r.every}:${r.some}`)).toEqual(["copywriter:false:false", "editor:true:true", "reviewer:true:true", "seller_rule_classifier:true:true", "strategist:true:true"]);
    expect((await h!.su(`select distinct selection->>'reason' as reason from ov.role_runs where role_id = 'copywriter'`)).every((r: { reason: string }) => r.reason.includes("writing without a certificate for this work"))).toBe(true);
  }, 120_000);

  it("a private draft at the harder level of a task is written by a writer that passed for ordinary tasks only (D-094)", async () => {
    const calls = await start();
    // Every kind of work has a tested model, but the writer's passed for ordinary tasks only. This subject has no
    // verified fact to write from, which the difficulty rules make a harder task: that is known once the brief exists.
    await certify("strategy", "classify", "review", "editorial");
    await h!.t.db.tx("ov_gate", (c) => issueCertificates(c, { capability: "write", modelId: MODEL_DOUBLE_ID, report: { fixture: "test" }, at: h!.clock.now(), tiers: ["routine"] }));
    expect(await refusalBeforeCall(h!.deps, "copywriter")).toBeNull();
    // Work that can be sent is still refused at the harder level; a private draft is not.
    expect((await refusalBeforeCall(h!.deps, "copywriter", "demanding"))?.need).toEqual({ roleId: "copywriter", tier: "demanding" });
    expect(await refusalBeforeCall(h!.deps, "copywriter", "demanding", true)).toBeNull();

    expect((await written()).every((s) => s === "preview")).toBe(true);
    const n = (await pieces()).length;
    expect(n).toBeGreaterThan(0);
    // Each piece asked for its brief once and was written once.
    expect(await runs()).toEqual([`copywriter:${n}`, `editor:${n}`, `reviewer:${n}`, `seller_rule_classifier:${n}`, `strategist:${n}`]);
    expect(calls.filter((r) => r === "strategist")).toHaveLength(n);
    expect((await h!.su(`select distinct tier, certified from ov.role_runs where role_id = 'copywriter'`)) as Array<{ tier: string; certified: boolean }>).toEqual([{ tier: "demanding", certified: false }]);
  }, 120_000);

  it("a provider that is not configured is the same wait, and a model that has passed is asked as before", async () => {
    await start();
    // Every kind of work has a tested model: the check finds nothing to wait for and the piece is written at once.
    await certify("strategy", "classify", "review", "write", "editorial");
    for (const role of ["strategist", "copywriter", "reviewer", "editor", "seller_rule_classifier"] as const) expect(await refusalBeforeCall(h!.deps, role)).toBeNull();
    const done = await written();
    expect(done.length).toBeGreaterThan(0);
    expect(done.every((s) => s === "preview")).toBe(true);
    expect((await h!.su(`select count(*)::int as n from ov.exceptions where kind = 'capability'`))[0].n).toBe(0);
    // With no provider at all the refusal is the one production has always raised first.
    expect((await refusalBeforeCall({ ...h!.deps, model: null }, "strategist"))?.code).toBe("no_model");
  }, 120_000);
});
