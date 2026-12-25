/**
 * A person's verdict on a piece (D-075; owner's final instructions, section 9): approve, turn down, write it again,
 * take another angle, or their own wording.
 *
 * Each request is recorded on the piece with who asked and when. A rewrite goes through the path every piece takes and
 * leaves the earlier version beside the new one (before and after). A person's own wording is stored as they wrote it,
 * with no model rewriting it and no editor judging it, while the checks for facts, policy and the seller rule still
 * read it and block what fails. Nothing is ever sent: a private draft stays unsendable, and work that is not a private
 * draft is left exactly as it was.
 */
import { afterEach, describe, expect, it } from "vitest";
import { harness, fixtureAccount, type Harness } from "../support/harness";
import { simAdapters, simWorld } from "../support/sim-adapters";
import { coreHandlers } from "../../src/engine/handlers";
import { createModelDouble } from "../../packages/emulators/src/model-double";
import { insertOpportunity } from "../../src/engine/pipeline/discover";
import { EVIDENCE_RULE } from "../../src/families/evidence";
import { taughtFor } from "../../src/engine/pipeline/brief-context";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const DEST = "https://legiit.com/categories/seo";
const PERSON = "7b0c1f0e-3d0a-4c56-9a51-5f3a2f6f1a11";
let n = 0;
const start = async () => {
  const w = simWorld();
  h = await harness({ adapters: simAdapters(w), handlers: coreHandlers, model: createModelDouble(), certify: true });
  await h.su(`insert into ov.destinations (url, final_url, destination_class, destination_group, product, status, title, main_offer, last_rendered_at) values ($1, $1, 'buyer', 'legiit_com', 'marketplace', 'healthy', 'Hire SEO freelancers', 'SEO services', $2)`, [DEST, h.clock.now()]);
  return w;
};
const run = async (cls: string, payload: Record<string, unknown> = {}) => h!.su(`insert into ov.jobs (key, class, payload, due_at) values ($1, $2, $3, $4)`, [`now:${cls}:${++n}:${h!.clock.now().toISOString()}`, cls, payload, h!.clock.now()]);
const pulses = async (k: number, until?: () => Promise<boolean>) => {
  for (let i = 0; i < k; i++) {
    if (until && (await until())) return;
    await h!.tick();
    h!.clock.advance(300);
  }
};
/** A private draft for a subject several people raised (not one person's thread), written in full. */
async function draft(): Promise<string> {
  const now = h!.clock.now();
  await h!.su(`insert into ov.sources (id, family, kind, config, active) values ('02-research-listening:web.demand', '02-research-listening', 'web.demand', '{}', false) on conflict (id) do nothing`);
  const ids: string[] = [];
  for (const q of ["We need to hire someone for local SEO for our dental clinic.", "Looking for a local SEO provider for a law firm, who is good?"]) {
    n++;
    const r = await h!.su(
      `insert into ov.findings (signal_ids, source_id, family, kind, summary, quote, url, observed_at, products, evidence_strength, fresh_until, meta, dedupe_key)
       values ('{}', '02-research-listening:web.demand', '02-research-listening', 'demand', $1, $2, $3, $4, '{marketplace}', 0.8, $5, $6, $7) returning id`,
      [q.slice(0, 60), q, `https://community.example/t/need-${n}/${n}`, now, new Date(now.getTime() + 14 * 86400_000), { buyerIntent: "buyer", service: "local seo", itemKind: "page", freshness: "current", evidenceRule: EVIDENCE_RULE, signal: "buying_request" }, `need-${n}`],
    );
    ids.push(String(r[0].id));
  }
  const c = await h!.t.su.connect();
  try {
    expect(await insertOpportunity(c, { family: "02-research-listening", origin: "listening", findingIds: ids, products: ["marketplace"], objective: "buyer_acquisition", audienceIntents: ["buyers_of_services"], angle: "What to ask a local SEO provider before hiring one", workKind: "original", destinationUrl: DEST, nextCheckAt: now, ownerRole: "strategist", dedupeKey: `opp-${++n}`, components: { evidenceStrength: 0.8, audienceRelevance: 0.8 } }, "simulated", now)).toBe("inserted");
  } finally {
    c.release();
  }
  await run("select");
  await pulses(40, async () => (await h!.su(`select count(*)::int n from ov.work_orders where state = 'preview'`))[0].n >= 1);
  const wo = (await h!.su(`select id, state, preview from ov.work_orders`)) as any[];
  expect(wo).toMatchObject([{ state: "preview", preview: true }]);
  return String(wo[0].id);
}
const piece = async (id: string) => (await h!.su(`select state, preview, meta from ov.work_orders where id = $1`, [id]))[0] as any;
const versions = async (id: string) => (await h!.su(`select v.id, v.content, v.inputs, v.quality, v.quality_passed from ov.asset_versions v join ov.assets a on a.id = v.asset_id where a.work_order_id = $1 order by v.created_at, v.id`, [id])) as any[];
const ask = async (id: string, kind: string, extra: Record<string, unknown> = {}) => run("rework", { workOrderId: id, kind, note: "", by: PERSON, ...extra });
const settled = (id: string, count: number) => async () => (await versions(id)).length >= count && ["preview", "blocked", "retired"].includes((await piece(id)).state);

describe("a person's verdict on a piece (D-075)", () => {
  it("writes it again from what they asked for and keeps the earlier version beside the new one", async () => {
    const w = await start();
    const id = await draft();
    const before = await versions(id);
    expect(before.length).toBe(1);

    await ask(id, "rewrite", { note: "Open with the clinic's problem, not with Legiit." });
    await pulses(40, settled(id, 2));
    const after = await versions(id);
    expect(after.length).toBe(2);
    expect(after[0].id).toBe(before[0].id);
    expect(after[0].content).toEqual(before[0].content);
    const p = await piece(id);
    expect(p).toMatchObject({ state: "preview", preview: true });
    expect(p.meta.feedback).toMatchObject([{ kind: "rewrite", by: PERSON, note: "Open with the clinic's problem, not with Legiit." }]);
    expect(p.meta.verdict).toMatchObject({ kind: "rewrite", by: PERSON });
    // The new version was briefed with the request and records what asked for it.
    expect(after[1].inputs.brief.feedback).toEqual(["Open with the clinic's problem, not with Legiit."]);
    expect(after[1].inputs.request).toMatchObject({ kind: "rewrite", by: PERSON });
    expect(after[1].quality_passed).toBe(true);
    expect(after[1].inputs.modelRuns.map((r: any) => r.role)).toEqual(expect.arrayContaining(["strategist", "copywriter", "reviewer", "seller_rule_classifier", "editor"]));

    // Another angle is a request of its own, worded as one for the brief.
    await ask(id, "angle", { note: "Compare a monthly retainer with paying per deliverable." });
    await pulses(40, settled(id, 3));
    const third = await versions(id);
    expect(third.length).toBe(3);
    expect(third[2].inputs.brief.feedback).toEqual(["Open with the clinic's problem, not with Legiit.", "Take a different angle: Compare a monthly retainer with paying per deliverable."]);
    // Still a private draft, and nothing went anywhere.
    expect(await h!.su(`select count(*)::int n from ov.actions`)).toEqual([{ n: 0 }]);
    expect(w.writes).toEqual([]);
    await expect(h!.su(`update ov.work_orders set preview = false where id = $1`, [id])).rejects.toThrow(/private preview/);
  }, 180_000);

  it("keeps a person's own wording exactly, with no model rewriting it and no editor judging it, and still checks it", async () => {
    const w = await start();
    const id = await draft();
    const own = "Hiring someone for local SEO? Ask what they will deliver this month, in writing.\nThen ask what it costs.";
    await ask(id, "edit", { text: own, title: "", note: "My version." });
    await pulses(40, settled(id, 2));
    const v = await versions(id);
    expect(v.length).toBe(2);
    // Their words, with the planned page added by code where the network needs the link in the text.
    expect(String(v[1].content.text).startsWith(own)).toBe(true);
    expect(v[1].inputs.person).toMatchObject({ by: PERSON });
    const roles = v[1].inputs.modelRuns.map((r: any) => r.role);
    expect(roles).not.toContain("copywriter");
    expect(roles).not.toContain("editor");
    expect(roles).toEqual(expect.arrayContaining(["reviewer", "seller_rule_classifier"]));
    expect(v[1].quality.editor).toBeUndefined();
    expect(v[1].quality_passed).toBe(true);
    expect((await piece(id)).state).toBe("preview");

    // A number no verified fact states is found by the same check, and their words are not repaired for them.
    const claim = "Over 100,000 businesses hired their local SEO provider through Legiit last year.";
    await ask(id, "edit", { text: claim });
    await pulses(40, settled(id, 3));
    const blocked = (await versions(id))[2];
    expect(String(blocked.content.text).startsWith(claim)).toBe(true);
    expect(blocked.quality_passed).toBe(false);
    expect(blocked.quality.defects.map((d: any) => d.code)).toContain("unverified_number");
    expect(blocked.quality.repairs).toBe(0);
    expect((await piece(id)).state).toBe("blocked");

    // Recruitment in a person's wording is stopped like anybody's: the seller rule has no exception for an author.
    await ask(id, "edit", { text: "Become a seller on Legiit and start earning from your SEO skills today." });
    await pulses(40, settled(id, 4));
    const recruit = (await versions(id))[3];
    expect(recruit.quality_passed).toBe(false);
    expect(["blocked", "retired"]).toContain((await piece(id)).state);
    expect((await piece(id)).state).not.toBe("preview");
    expect(await h!.su(`select count(*)::int n from ov.actions`)).toEqual([{ n: 0 }]);
    expect(w.writes).toEqual([]);
  }, 240_000);

  it("records an approval without sending anything, ends a piece that is turned down, and never reopens one the seller rule ended", async () => {
    const w = await start();
    const id = await draft();
    await ask(id, "approve", { note: "This is the tone I want." });
    await pulses(4);
    let p = await piece(id);
    expect(p.state).toBe("preview");
    expect(p.meta.verdict).toMatchObject({ kind: "approve", by: PERSON });
    expect((await versions(id)).length).toBe(1);

    await ask(id, "reject", { note: "Reads like an ad for any marketplace." });
    await pulses(4);
    p = await piece(id);
    expect(p.state).toBe("retired");
    expect(p.meta.retired).toBe("turned down by a person: Reads like an ad for any marketplace.");
    expect(p.meta.feedback.map((f: any) => f.kind)).toEqual(["approve", "reject"]);
    // What they said is on the record, but an approval or a rejection asks the next writer for nothing.
    const c = await h!.t.su.connect();
    try {
      expect((await taughtFor(c, { family: "02-research-listening", channel: "x", form: "post", meta: p.meta })).feedback).toEqual([]);
    } finally {
      c.release();
    }

    // A turned-down piece can be asked for again; one the seller rule ended cannot.
    await ask(id, "rewrite", { note: "Try once more, about the clinic." });
    await pulses(40, settled(id, 2));
    expect((await piece(id)).state).toBe("preview");
    await h!.su(`update ov.work_orders set state = 'retired', meta = meta || '{"retired":"seller rule: recruitment"}' where id = $1`, [id]);
    await ask(id, "rewrite", { note: "Write it anyway." });
    await ask(id, "edit", { text: "My own words instead." });
    await pulses(6);
    p = await piece(id);
    expect(p.state).toBe("retired");
    expect(p.meta.retired).toBe("seller rule: recruitment");
    expect(p.meta.personEdit).toBeUndefined();
    expect((await versions(id)).length).toBe(2);
    expect(await h!.su(`select count(*)::int n from ov.actions`)).toEqual([{ n: 0 }]);
    expect(w.writes).toEqual([]);
  }, 180_000);

  it("leaves work that is not a private draft exactly as it is, recording only what was said", async () => {
    await start();
    await fixtureAccount(h!.t.su, "x-legiit", "legiit", "x", "simx", ["x.posts.create", "x.users.posts"]);
    await run("calibrate");
    const now = h!.clock.now();
    const c = await h!.t.su.connect();
    try {
      await insertOpportunity(c, { family: "09-organic-social", origin: "calendar_roll", findingIds: [], products: ["marketplace"], objective: "buyer_acquisition", audienceIntents: ["buyers_of_services"], angle: "What a local SEO order includes", workKind: "original", channel: "x", destinationUrl: DEST, nextCheckAt: now, ownerRole: "strategist", dedupeKey: "live-1", components: { evidenceStrength: 0.8, audienceRelevance: 0.8 } }, "simulated", now);
    } finally {
      c.release();
    }
    await run("select");
    await pulses(60, async () => (await h!.su(`select count(*)::int n from ov.work_orders where not preview and state not in ('queued', 'producing', 'repairing', 'checking')`))[0].n >= 1);
    const wo = (await h!.su(`select id, state from ov.work_orders where not preview`)) as any[];
    expect(wo.length).toBe(1);
    const before = { state: wo[0].state, versions: await versions(wo[0].id) };
    for (const kind of ["reject", "rewrite", "angle"]) await ask(wo[0].id, kind, { note: "Not for me." });
    await ask(wo[0].id, "edit", { text: "Different words entirely." });
    // Only the rework jobs run here: the piece's own schedule is not advanced past.
    for (let i = 0; i < 3; i++) await h!.tick();
    const p = await piece(wo[0].id);
    expect(p.meta.feedback.map((f: any) => f.kind).sort()).toEqual(["angle", "edit", "reject", "rewrite"]);
    expect(p.meta.personEdit).toBeUndefined();
    expect(p.meta.retired).toBeUndefined();
    const after = await versions(wo[0].id);
    expect(after.map((v) => v.id)).toEqual(before.versions.map((v) => v.id));
    expect(after.map((v) => v.content)).toEqual(before.versions.map((v) => v.content));
    const results = (await h!.su(`select result from ov.jobs where class = 'rework' and state = 'succeeded'`)) as any[];
    expect(results.length).toBe(4);
    for (const r of results) expect(r.result.unchanged).toMatch(/not a private draft/);
  }, 180_000);

  it("ignores a request that names no piece or no known kind", async () => {
    await start();
    await run("rework", { workOrderId: "not-an-id", kind: "rewrite" });
    await run("rework", { workOrderId: PERSON, kind: "publish" });
    await run("rework", { workOrderId: PERSON, kind: "edit", text: "   " });
    await run("rework", { workOrderId: PERSON, kind: "rewrite" });
    await pulses(3);
    const jobs = (await h!.su(`select state, result from ov.jobs where class = 'rework'`)) as any[];
    expect(jobs.length).toBe(4);
    for (const j of jobs) expect(j).toMatchObject({ state: "succeeded" });
    expect(jobs.map((j) => j.result.skipped).filter(Boolean).length).toBe(4);
    expect(await h!.su(`select count(*)::int n from ov.work_orders`)).toEqual([{ n: 0 }]);
  }, 60_000);
});
