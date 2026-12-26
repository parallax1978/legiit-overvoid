/**
 * Model clearance bound to the exact outgoing message (D-044), at the first send attempt and at every retry.
 *
 * Production records the seller-rule classifier's and the reviewer's verdicts against the hash of what the provider
 * will receive. Dispatch reuses that clearance with no model call while the message and both qualifications are
 * unchanged; a message changed after review, or a revoked qualification, gets both checks again on exactly what goes
 * out, and a stale clearance never authorizes a send. A recruitment verdict is never lifted; a writer that is no
 * longer qualified means the work is written again.
 *
 * Each case lets the first attempt fail at the provider (rate limited, nothing written) so the change lands between
 * the first attempt and its retry, the path where a stale clearance could otherwise slip through.
 */
import { describe, expect, it, vi } from "vitest";
import { familyWorld, sentWith, type FamilyWorld } from "../families/kit";
import { outgoingSurface, surfaceHash } from "../../src/core/clearance";
import { issueCertificates } from "../../src/roles/harness";
import { MODEL_DOUBLE_ID } from "../../packages/emulators/src/model-double";

// No writing test is asked for any more (D-100, tests/db/writing-test-off.test.ts). These cases exercise the
// certificate rules through the writer, so the rule is switched on here to keep each case as it was written.
vi.mock("../../src/roles/writing-test", () => ({ WRITING_TEST: true }));

const SEO = "https://legiit.com/categories/seo";
const VIDEO = "https://www.youtube.com/watch?v=hire-seo-freelancer";
/** A second configured model behind the same provider (the double answers for any configured model id). */
const SECOND = "test-double/second-1";

async function world(): Promise<FamilyWorld> {
  const w = await familyWorld();
  // The scheduled private gate does not run in these cases: certificates change only as each case changes them (the
  // gate would otherwise re-certify a revoked model that still passes, which is its own tested behaviour).
  await w.h.su(`update ov.schedules set active = false where id = 'model_gate'`);
  await w.account("x-legiit", "x", ["x.posts.create"]);
  await w.choice("posting.max_per_day", "account:x-legiit", 8);
  await w.destination({ url: SEO, product: "marketplace" });
  return w;
}

/** A buyer post produced and cleared, whose first send attempt the provider refused for a while (nothing written). */
async function waitingForRetry(w: FamilyWorld, marker: string) {
  w.inject({ op: "x.posts.create", kind: "rate_limited", retryAfterSeconds: 4 * 3600 });
  await w.ingest("09-organic-social", [{ kind: "new_long_form", summary: `${marker} New video: how to hire an SEO freelancer your clients will trust`, products: ["marketplace"], url: VIDEO, meta: { longFormUrl: VIDEO, destinationUrl: SEO, buyerIntent: "buyer" } }]);
  const mine = () => w.q(`select id, state, attempts, asset_version_id, work_order_id, payload from ov.actions where account_id = 'x-legiit' and kind = 'original' and payload->>'text' like $1`, [`%${marker}%`]);
  for (let i = 0; i < 24 && !(await mine()).some((r) => r.attempts > 0); i++) await w.run(1);
  const rows = await mine();
  expect(rows).toHaveLength(1);
  expect(rows[0].state).toBe("scheduled");
  expect(sentWith(w, marker)).toEqual([]);
  return rows[0] as { id: string; state: string; asset_version_id: string; work_order_id: string; payload: Record<string, any> };
}

const liveRuns = async (w: FamilyWorld, role: string) => Number((await w.q(`select count(*)::int n from ov.role_runs where purpose = 'live' and role_id = $1`, [role]))[0].n);
const clearances = (w: FamilyWorld, versionId: string) => w.q(`select source, surface_hash, recruits, review_pass, classifier_cert_hash, reviewer_cert_hash, action_id from ov.clearances where asset_version_id = $1 order by created_at, source desc`, [versionId]);
const action = async (w: FamilyWorld, id: string) => (await w.q(`select state, state_reason, attempts from ov.actions where id = $1`, [id]))[0];
async function untilSent(w: FamilyWorld, marker: string, hours = 12) {
  for (let i = 0; i < hours && !sentWith(w, marker).length; i++) await w.run(1);
}

describe("model clearance of the exact outgoing message (D-044)", () => {
  it("a clearance made at production covers the send and its retry with no further model call", async () => {
    const w = await world();
    const a = await waitingForRetry(w, "CLEAR-REUSE");
    const [k] = await clearances(w, a.asset_version_id);
    // Recorded at production against the payload exactly as dispatch sends it, under the two certificates used.
    expect(k).toMatchObject({ source: "produce", recruits: false, review_pass: true, action_id: null, surface_hash: surfaceHash(outgoingSurface(a.payload)) });
    const before = { classifier: await liveRuns(w, "seller_rule_classifier"), reviewer: await liveRuns(w, "reviewer") };
    await untilSent(w, "CLEAR-REUSE");
    expect(sentWith(w, "CLEAR-REUSE")).toHaveLength(1);
    expect(await action(w, a.id)).toMatchObject({ state: expect.stringMatching(/submitted|verified/), attempts: 2 });
    // Both attempts reused it: no classifier or reviewer call at dispatch, and no second clearance.
    expect({ classifier: await liveRuns(w, "seller_rule_classifier"), reviewer: await liveRuns(w, "reviewer") }).toEqual(before);
    expect(await clearances(w, a.asset_version_id)).toHaveLength(1);
  }, 120_000);

  it("a reviewer qualification revoked after production: the retry is reviewed again on exactly what goes out", async () => {
    const w = await world();
    // Two configured reviewer models, both certified; the first in the configured order reviews at production.
    await w.h.t.db.tx("ov_gate", async (c) => {
      await c.query(`insert into ov.settings (key, value) values ('model.candidates', $1) on conflict (key) do update set value = excluded.value`, [{ review: [MODEL_DOUBLE_ID, SECOND] }]);
      await issueCertificates(c, { capability: "review", modelId: SECOND, report: { fixture: "second reviewer" }, at: w.h.clock.now() });
    });
    const a = await waitingForRetry(w, "CLEAR-REVIEWER");
    const [k] = await clearances(w, a.asset_version_id);
    expect((await w.q(`select model_id from ov.model_certificates where cert_hash = $1`, [k.reviewer_cert_hash]))[0].model_id).toBe(MODEL_DOUBLE_ID);
    // That reviewer's qualification is withdrawn after production: the retry is reviewed again by the other one.
    await w.h.su(`update ov.model_certificates set valid = false where capability = 'review' and model_id = $1`, [MODEL_DOUBLE_ID]);
    const before = { classifier: await liveRuns(w, "seller_rule_classifier"), reviewer: await liveRuns(w, "reviewer") };
    await untilSent(w, "CLEAR-REVIEWER");
    expect(sentWith(w, "CLEAR-REVIEWER")).toHaveLength(1);
    expect({ classifier: await liveRuns(w, "seller_rule_classifier"), reviewer: await liveRuns(w, "reviewer") }).toEqual({ classifier: before.classifier + 1, reviewer: before.reviewer + 1 });
    const ks = await clearances(w, a.asset_version_id);
    expect(ks).toHaveLength(2);
    expect(ks[1]).toMatchObject({ source: "dispatch", action_id: a.id, surface_hash: k.surface_hash, recruits: false, review_pass: true });
    expect((await w.q(`select model_id from ov.model_certificates where cert_hash = $1`, [ks[1].reviewer_cert_hash]))[0].model_id).toBe(SECOND);
  }, 120_000);

  it("a classifier qualification revoked after production: nothing is sent on the old clearance; the send waits, then goes once a qualified classifier exists", async () => {
    const w = await world();
    const a = await waitingForRetry(w, "CLEAR-CLASSIFIER");
    await w.h.su(`update ov.model_certificates set valid = false where capability = 'classify'`);
    await w.run(8);
    expect(w.writes).toEqual([]);
    const held = await action(w, a.id);
    expect(held.state).toBe("deferred");
    expect(held.state_reason).toMatch(/^model_clearance: /);
    expect(await w.q(`select count(*)::int n from ov.exceptions where scope like 'capability:%' and state = 'open'`)).toEqual([{ n: 1 }]);
    // The gate certifies the classifier again: the send recovers by itself. The clearance production made is valid again
    // for the unchanged message, so no model is called again for it.
    const runs = await liveRuns(w, "seller_rule_classifier");
    await w.h.t.db.tx("ov_gate", (c) => issueCertificates(c, { capability: "classify", modelId: MODEL_DOUBLE_ID, report: { fixture: "re-certified" }, at: w.h.clock.now() }));
    await untilSent(w, "CLEAR-CLASSIFIER");
    expect(sentWith(w, "CLEAR-CLASSIFIER")).toHaveLength(1);
    expect(await liveRuns(w, "seller_rule_classifier")).toBe(runs);
  }, 120_000);

  it("a message changed after review is cleared again before it goes: wording added only to the provider request is read with the rest", async () => {
    const w = await world();
    const a = await waitingForRetry(w, "CLEAR-CHANGED");
    // A benign subject line added only to the request: checked again, then sent with it.
    await w.h.su(`update ov.actions set payload = jsonb_set(payload, '{request,subject}', '"A note for agencies"') where id = $1`, [a.id]);
    await untilSent(w, "CLEAR-CHANGED");
    const [sent] = sentWith(w, "CLEAR-CHANGED");
    expect((sent!.payload as { subject: string }).subject).toBe("A note for agencies");
    const ks = await clearances(w, a.asset_version_id);
    expect(ks.map((k) => k.source)).toEqual(["produce", "dispatch"]);
    expect(ks[1].surface_hash).not.toBe(ks[0].surface_hash);

    // A second post whose button label alone carries recruitment after review: the classifier reads it with the post,
    // the verdict blocks the version for good, and nothing is sent.
    const b = await waitingForRetry(w, "CLEAR-SPLIT");
    await w.h.su(`update ov.actions set payload = jsonb_set(payload, '{request,buttonText}', '"Start selling your skills today"') where id = $1`, [b.id]);
    await w.run(8);
    expect(sentWith(w, "CLEAR-SPLIT")).toEqual([]);
    expect((await action(w, b.id)).state).toBe("retired");
    const kb = await clearances(w, b.asset_version_id);
    expect(kb[kb.length - 1]).toMatchObject({ source: "dispatch", recruits: true, review_pass: null });
    const gate = await w.q(`select passed, violations from ov.seller_gate_records where gate = 'send' and subject_id = $1 order by created_at desc limit 1`, [b.asset_version_id]);
    expect(gate[0].passed).toBe(false);
    expect(gate[0].violations.map((v: { code: string }) => v.code)).toContain("classifier_block");
  }, 180_000);

  it("a writer qualification revoked after production: the copy is written again by a qualified model and the old one never goes", async () => {
    const w = await world();
    const a = await waitingForRetry(w, "CLEAR-WRITER");
    const cert = (await w.q(`select model_cert_hash from ov.asset_versions where id = $1`, [a.asset_version_id]))[0].model_cert_hash;
    const tier = (await w.q(`select tier from ov.model_certificates where cert_hash = $1`, [cert]))[0].tier;
    await w.h.su(`update ov.model_certificates set valid = false where cert_hash = $1`, [cert]);
    await w.run(6);
    // The old copy never goes: it is voided at its retry and its work order queued to be written again. With no
    // qualified writer for this tier the new copy waits for one (never a weaker model).
    expect(sentWith(w, "CLEAR-WRITER")).toEqual([]);
    const old = await action(w, a.id);
    expect(old.state).toBe("voided");
    expect(old.state_reason).toMatch(/^model_certificate: /);
    // The gate certifies a writer for that tier again: the work is written again and sent once.
    await w.h.t.db.tx("ov_gate", (c) => issueCertificates(c, { capability: "write", modelId: MODEL_DOUBLE_ID, report: { fixture: "re-certified" }, at: w.h.clock.now(), tiers: [tier] }));
    await untilSent(w, "CLEAR-WRITER", 24);
    expect(sentWith(w, "CLEAR-WRITER")).toHaveLength(1);
    const next = await w.q(`select a.asset_version_id, v.model_cert_hash from ov.actions a join ov.asset_versions v on v.id = a.asset_version_id where a.work_order_id = $1 and a.id <> $2`, [a.work_order_id, a.id]);
    expect(next).toHaveLength(1);
    expect(next[0].asset_version_id).not.toBe(a.asset_version_id);
  }, 180_000);

  it("a review that fails the message as it now goes out: the work is written again, never sent as it stood", async () => {
    const w = await world();
    const a = await waitingForRetry(w, "CLEAR-REVIEWFAIL");
    await w.h.su(`update ov.actions set payload = jsonb_set(payload, '{request,subject}', '"Last chance: act now"') where id = $1`, [a.id]);
    await untilSent(w, "CLEAR-REVIEWFAIL", 24);
    const sent = sentWith(w, "CLEAR-REVIEWFAIL");
    expect(sent).toHaveLength(1);
    expect(JSON.stringify(sent[0]!.payload)).not.toContain("Last chance");
    const old = await action(w, a.id);
    expect(old.state).toBe("voided");
    expect(old.state_reason).toMatch(/^review: .*false_urgency/);
  }, 180_000);
});
