/**
 * A failed quality check in production (the model-selection pass, items 3 and 6): the writer's defects are repaired
 * first; a repair that makes no progress at routine tier is tried once on a model certified for demanding work of the
 * same role, and with no such model the defects stay and block the item. Nothing is sent with them, and the difficult
 * work is never handed back to a weaker model.
 */
import { describe, expect, it } from "vitest";
import { familyWorld, sentWith, type FamilyWorld } from "../families/kit";
import { issueCertificates } from "../../src/roles/harness";
import { MODEL_DOUBLE_ID } from "../../packages/emulators/src/model-double";

const SEO = "https://legiit.com/categories/seo";
const VIDEO = "https://www.youtube.com/watch?v=hire-seo-freelancer";
const CHEAP = "test-double/cheap-1";

/** The cheaper writer states a number nobody verified, and keeps stating it however it is asked to repair. */
const careless = { copywriter: (i: any) => ({ title: null, text: `Join 100K+ businesses that hire on Legiit. ${i.brief.destinationUrl ?? ""}`.trim(), altText: null, factIds: [], hashtags: [] }) };

async function world(write: string[]): Promise<FamilyWorld> {
  const w = await familyWorld({ model: { byModel: { [CHEAP]: careless } } });
  await w.h.su(`update ov.schedules set active = false where id = 'model_gate'`);
  await w.h.deps.db.tx("ov_gate", async (c) => {
    await c.query(`insert into ov.settings (key, value) values ('model.candidates', $1) on conflict (key) do update set value = excluded.value`, [JSON.stringify({ default: [MODEL_DOUBLE_ID], write })]);
    await issueCertificates(c, { capability: "write", modelId: CHEAP, report: { fixture: "escalation test" }, at: w.h.clock.now(), tiers: ["routine"] });
  });
  await w.account("x-legiit", "x", ["x.posts.create"]);
  await w.choice("posting.max_per_day", "account:x-legiit", 8);
  await w.destination({ url: SEO, product: "marketplace" });
  // A verified fact to write from: copy with none is demanding work from the start, which is not this case.
  await w.fact("orders.total", "Legiit has processed over one million orders since 2018.");
  return w;
}

const post = (w: FamilyWorld, marker: string) =>
  w.ingest("09-organic-social", [{ kind: "new_long_form", summary: `${marker} New video: how to hire an SEO freelancer your clients will trust`, products: ["marketplace"], url: VIDEO, meta: { longFormUrl: VIDEO, destinationUrl: SEO, buyerIntent: "buyer" } }]);

const writerRuns = (w: FamilyWorld) => w.q(`select model_id, tier, status, defects, selection from ov.role_runs where purpose = 'live' and role_id = 'copywriter' order by created_at`);

describe("a failed quality check escalates once, and never sends the defect", () => {
  it("repairs at routine tier first, then moves the work to a model certified for demanding work, and sends only clean copy", async () => {
    const w = await world([CHEAP, MODEL_DOUBLE_ID]);
    await post(w, "ESC-UP");
    for (let i = 0; i < 12 && !sentWith(w, "hire an SEO freelancer").length; i++) await w.run(1);
    const runs = await writerRuns(w);
    // The routine model answered first and its repair made no progress; the escalated repair came from the stronger one.
    expect(runs[0]).toMatchObject({ model_id: CHEAP, tier: "routine", status: "defects" });
    const up = runs.findIndex((r) => r.model_id === MODEL_DOUBLE_ID);
    expect(up).toBeGreaterThan(1);
    expect(runs.slice(0, up).every((r) => r.model_id === CHEAP && r.tier === "routine")).toBe(true);
    expect(runs[up]).toMatchObject({ tier: "demanding" });
    expect(runs[up].selection.signals).toEqual(expect.arrayContaining(["escalated after a failed answer"]));
    expect(runs[up].selection.excluded).toEqual(expect.arrayContaining([{ modelId: CHEAP, why: "certified for routine work only; this task is demanding" }]));
    const sent = sentWith(w, "hire an SEO freelancer");
    expect(sent).toHaveLength(1);
    expect(JSON.stringify(sent[0]!.payload)).not.toContain("100K+");
  });

  it("with no model qualified for demanding work, the defects stay and block the item: nothing is sent and nothing is downgraded", async () => {
    const w = await world([CHEAP]);
    await post(w, "ESC-NONE");
    await w.run(12);
    const runs = await writerRuns(w);
    expect(runs.length).toBeGreaterThan(0);
    expect(runs.every((r) => r.model_id === CHEAP && r.tier === "routine")).toBe(true);
    expect(sentWith(w, "hire an SEO freelancer")).toEqual([]);
    expect(w.writes.filter((x) => JSON.stringify(x.payload).includes("100K+"))).toEqual([]);
    // The item is held by its own defects, as any failed quality check is: not reported as a missing model.
    const [v] = await w.q(`select quality_passed, quality from ov.asset_versions`);
    expect(v.quality_passed).toBe(false);
    expect(v.quality.defects.map((d: { code: string }) => d.code)).toEqual(expect.arrayContaining(["blocked_claim"]));
    expect(await w.q(`select id from ov.exceptions where scope like 'capability:%' or summary ilike '%model%'`)).toEqual([]);
  });
});
