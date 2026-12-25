/**
 * The editor's part in writing a piece (D-070; owner's final instructions, section 8): "Implement meaningful editorial
 * evaluation alongside existing factual and policy checks... Allow weak work to be rejected entirely."
 *
 * The editor reads a piece only after it has passed the checks in code and the factual and policy review. It can send
 * the piece back with named problems, which the writer is asked to fix, or turn it down, which ends the work with the
 * reason on the record. Its "publish" stands only above the bar code applies. It never sees, and can never lift, a
 * piece the review failed.
 */
import { afterEach, describe, expect, it } from "vitest";
import { harness, type Harness } from "../support/harness";
import { simAdapters, simWorld } from "../support/sim-adapters";
import { coreHandlers } from "../../src/engine/handlers";
import { createModelDouble, parsePrompt, type ModelDoubleOptions } from "../../packages/emulators/src/model-double";
import { insertOpportunity } from "../../src/engine/pipeline/discover";
import { EVIDENCE_RULE } from "../../src/families/evidence";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const DEST = "https://legiit.com/categories/seo";
let n = 0;
const scores = (v: number) => ({ interesting: v, relevant: v, commercial: v, credible: v, distinctive: v, fit: v });
const publish = (v = 0.85) => ({ verdict: "publish", scores: scores(v), swap: { generic: false, why: "" }, best: "It says one specific thing", problems: [], note: "Publishable as written" });

/** A subject two people raised, selected and taken as far as the pipeline takes it. Returns the piece. */
async function write(double: ModelDoubleOptions) {
  h = await harness({ adapters: simAdapters(simWorld()), handlers: coreHandlers, model: createModelDouble(double), certify: true });
  const now = h.clock.now();
  await h.su(`insert into ov.destinations (url, final_url, destination_class, destination_group, product, status, title, main_offer, last_rendered_at) values ($1, $1, 'buyer', 'legiit_com', 'marketplace', 'healthy', 'Hire SEO freelancers', 'SEO services', $2)`, [DEST, now]);
  await h.su(`insert into ov.sources (id, family, kind, config, active) values ('02-research-listening:web.demand', '02-research-listening', 'web.demand', '{}', false) on conflict (id) do nothing`);
  const ids: string[] = [];
  for (const q of ["We need to hire someone for local SEO for our dental clinic.", "Looking for a local SEO provider for a law firm, who is good?"]) {
    n++;
    const r = await h.su(
      `insert into ov.findings (signal_ids, source_id, family, kind, summary, quote, url, observed_at, products, evidence_strength, fresh_until, meta, dedupe_key)
       values ('{}', '02-research-listening:web.demand', '02-research-listening', 'demand', $1, $2, $3, $4, '{marketplace}', 0.8, $5, $6, $7) returning id`,
      [q.slice(0, 60), q, `https://community.example/t/need-${n}/${n}`, now, new Date(now.getTime() + 14 * 86400_000), { buyerIntent: "buyer", service: "local seo", itemKind: "page", freshness: "current", evidenceRule: EVIDENCE_RULE, signal: "buying_request" }, `need-${n}`],
    );
    ids.push(String(r[0].id));
  }
  const c = await h.t.su.connect();
  try {
    expect(await insertOpportunity(c, { family: "02-research-listening", origin: "listening", findingIds: ids, products: ["marketplace"], objective: "buyer_acquisition", audienceIntents: ["buyers_of_services"], angle: "What to ask a local SEO provider before hiring one", workKind: "original", destinationUrl: DEST, nextCheckAt: now, ownerRole: "strategist", dedupeKey: `opp-${++n}`, components: { evidenceStrength: 0.8, audienceRelevance: 0.8 } }, "simulated", now)).toBe("inserted");
  } finally {
    c.release();
  }
  await h.su(`insert into ov.jobs (key, class, payload, due_at) values ($1, 'select', '{}', $2)`, [`now:select:${++n}`, h.clock.now()]);
  for (let i = 0; i < 40; i++) {
    const s = (await h.su(`select state from ov.work_orders`)) as Array<{ state: string }>;
    if (s.length && s.every((x) => ["preview", "blocked", "retired"].includes(x.state))) break;
    await h.tick();
    h.clock.advance(300);
  }
  const wo = ((await h.su(`select id, state, preview, meta from ov.work_orders`)) as any[])[0];
  const versions = (await h.su(`select v.content, v.inputs, v.quality, v.quality_passed from ov.asset_versions v join ov.assets a on a.id = v.asset_id where a.work_order_id = $1 order by v.created_at, v.id`, [wo.id])) as any[];
  return { wo, versions };
}

describe("the editor in the writing of a piece (D-070)", () => {
  it("sends a piece back with the problems it named, and the writer is asked to fix exactly those", async () => {
    const asked: Array<Array<{ code: string; detail: string }>> = [];
    const briefed: any[] = [];
    const heard: any[] = [];
    let readings = 0;
    const { wo, versions } = await write({
      onCall: (call) => {
        const input = parsePrompt(call.prompt);
        if (call.roleId === "strategist") heard.push(input.opportunity.evidence);
        if (call.roleId === "copywriter") {
          asked.push((input.repair ?? []) as Array<{ code: string; detail: string }>);
          briefed.push(input.brief.creative);
        }
      },
      overrides: {
        editor: () =>
          ++readings === 1
            ? { verdict: "revise", scores: scores(0.5), swap: { generic: false, why: "" }, best: "", problems: [{ code: "teaches_nothing", detail: "It never says what to ask a provider.", fix: "Give the three questions." }], note: "Send back for the named fix" }
            : publish(),
      },
    });
    expect(wo).toMatchObject({ state: "preview", preview: true });
    expect(readings).toBe(2);
    // The strategist was given what the two people wrote, and what kind of statement each was.
    expect(heard[0].map((e: any) => e.signal)).toEqual(["buying_request", "buying_request"]);
    expect(JSON.stringify(heard[0])).toContain("local SEO for our dental clinic");
    // The writer was given the whole creative brief, every time it was asked to write.
    for (const b of briefed) expect(Object.keys(b)).toEqual(expect.arrayContaining(["reader", "problem", "theirWords", "motivation", "objections", "help", "difference", "action", "whyHere", "approach", "concept", "register", "sell"]));
    // The first writing had nothing to repair; the second was asked for the editor's problem with its fix.
    expect(asked[0]).toEqual([]);
    expect(asked.some((r) => r.some((d) => d.code === "editor_teaches_nothing" && /Give the three questions/.test(d.detail)))).toBe(true);
    const v = versions.at(-1);
    expect(v.quality_passed).toBe(true);
    expect(v.quality.editor).toMatchObject({ verdict: "publish", decision: { outcome: "publish" } });
    expect(v.quality.repaired.map((r: any) => r.code)).toContain("editor_teaches_nothing");
    expect(v.quality.repairs).toBeGreaterThanOrEqual(1);
    expect(v.inputs.modelRuns.map((r: any) => r.role)).toEqual(expect.arrayContaining(["strategist", "copywriter", "reviewer", "editor", "seller_rule_classifier"]));
  });

  it("turns weak work down entirely: the work ends with the editor's reason and nothing is rewritten", async () => {
    let writings = 0;
    const { wo, versions } = await write({
      onCall: (call) => {
        if (call.roleId === "copywriter") writings++;
      },
      overrides: {
        editor: () => ({ verdict: "reject", scores: scores(0.3), swap: { generic: true, why: "Any marketplace could say it." }, best: "", problems: [{ code: "no_idea", detail: "There is no idea in it.", fix: "Do not publish." }], note: "The subject gives a reader nothing: it should not exist." }),
      },
    });
    expect(wo.state).toBe("retired");
    expect(wo.meta.retired).toBe("editor: The subject gives a reader nothing: it should not exist.");
    expect(Object.keys(wo.meta.editorRejected).sort()).toEqual(["at", "version"]);
    expect(writings).toBe(1);
    // The version that was turned down is kept, marked as not passed, with the editor's reading beside it.
    expect(versions.length).toBe(1);
    expect(versions[0].quality_passed).toBe(false);
    expect(versions[0].quality.defects.map((d: any) => d.code)).toContain("editorial");
    expect(versions[0].quality.editor.decision).toMatchObject({ outcome: "reject" });
    // Nothing can be sent for it.
    expect(await h!.su(`select count(*)::int n from ov.actions`)).toEqual([{ n: 0 }]);
  });

  it("does not take the editor's word for it: a publish below the bar is sent back by code", async () => {
    let readings = 0;
    const { wo, versions } = await write({ overrides: { editor: () => (++readings === 1 ? publish(0.65) : publish()) } });
    expect(readings).toBe(2);
    expect(wo.state).toBe("preview");
    const v = versions.at(-1);
    expect(v.quality.repaired.map((r: any) => r.code)).toContain("editor_other");
    expect(v.quality.repaired.map((r: any) => r.detail).join(" ")).toMatch(/average 0\.65, below 0\.7/);
    expect(v.quality.editor.decision).toMatchObject({ outcome: "publish" });
  });

  it("never reads a piece the review failed, so its verdict cannot lift a block", async () => {
    let readings = 0;
    const { wo, versions } = await write({
      overrides: {
        // A reviewer that keeps finding an endorsement no fact supports, whatever the writer changes.
        reviewer: () => ({ pass: false, score: 0.3, defects: [{ code: "false_endorsement", detail: "an endorsement no fact states" }] }),
        editor: () => {
          readings++;
          return publish(0.95);
        },
      },
    });
    expect(readings).toBe(0);
    expect(wo.state).toBe("blocked");
    expect(versions.at(-1).quality_passed).toBe(false);
    expect(versions.at(-1).quality.editor).toBeUndefined();
    expect(versions.at(-1).quality.reviewer.defects.map((d: any) => d.code)).toContain("false_endorsement");
  });
});
