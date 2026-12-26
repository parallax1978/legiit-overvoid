// Teaching Overvoid: answering a private draft (one job per request, with the exact payload the engine reads), keeping
// examples and standing preferences where the writer's brief reads them, who may do which, and what the piece page and
// the Learning screen read back. Nothing here may create an action or change whether a private preview can be sent.
import { readFileSync } from "node:fs";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { freshDb, type TestDb } from "../support/db";
import { bootstrap } from "../../src/db/bootstrap";
import { TEST_HOST } from "../support/harness";
import { taughtFor } from "../../src/engine/pipeline/brief-context";
import { AuthRequired, Forbidden, resolveSession, type WebSession } from "../../src/web/session";
import * as teach from "../../src/web/dashboard/teach";
import * as write from "../../src/web/dashboard/teach-write";
import { InvalidInput, RECRUITMENT_REFUSAL } from "../../src/web/dashboard/write";
import * as dashboardWrite from "../../src/web/dashboard/write";
import * as dashboardRead from "../../src/web/dashboard/read";
import { holdForReview } from "../../src/engine/decisions";

const NOW = new Date("2027-01-04T12:00:00Z");
const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
const NOBODY = "00000000-0000-4000-8000-000000000000";
const POST = "A Shopify developer's CV tells you what they built. Ask what broke after launch, and who fixed it.\n\nCompare Shopify developers on Legiit: https://legiit.com/categories/ecommerce/shopify-woocommerce";
let t: TestDb;
const S: Record<string, WebSession> = {};
let n = 0;

interface Version {
  text: string;
  title?: string;
  inputs?: Record<string, unknown>;
  quality?: Record<string, unknown>;
  passed?: boolean;
  claims?: string[];
  at?: Date;
}

/** A piece of work with its versions, as the pipeline leaves them. Local test data only. */
async function piece(o: { preview?: boolean; state?: string; channel?: string; form?: string; meta?: Record<string, unknown>; versions?: Version[] } = {}) {
  const tag = `teach:${++n}`;
  const preview = o.preview ?? true;
  const gate = (await t.su.query(`insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome) values ('work_order', 'work_order', $1, 'h', 'seller-rule/5', true, 'pass') returning id`, [tag])).rows[0].id;
  const id = (
    await t.su.query(
      `insert into ov.work_orders (family, channel, form, kind, action_kind, audience, evidence, angle, destination_url, measurement, role, next_decision_at, state, work_order_gate_id, preview, products, objective, meta, created_at)
       values ('09-organic-social', $1, $2, 'original', 'original', '{"intents": ["buyers_of_services"]}', '{}', 'Vetting a Shopify developer', 'https://legiit.com/categories/ecommerce/shopify-woocommerce', '{"metrics": ["qualified_visits"]}', 'copywriter', $3, $4, $5, $6, '{marketplace}', 'buyer_acquisition', $7, $8) returning id`,
      [o.channel ?? "x", o.form ?? "post", later(24 * 60), o.state ?? (preview ? "preview" : "blocked"), gate, preview, o.meta ?? {}, later(-120)],
    )
  ).rows[0].id as string;
  const versions: string[] = [];
  for (const [i, v] of (o.versions ?? [{ text: POST }]).entries()) versions.push(await version(id, v, o, later(-100 + i * 10), `${tag}:${i}`));
  return { id, versions };
}
async function version(workOrderId: string, v: Version, o: { channel?: string; form?: string }, at: Date, hash: string) {
  const asset = (await t.su.query(`insert into ov.assets (work_order_id, kind, channel, created_at) values ($1, $2, $3, $4) returning id`, [workOrderId, o.form ?? "post", o.channel ?? "x", v.at ?? at])).rows[0].id;
  const r = await t.su.query(`insert into ov.asset_versions (asset_id, version, content, content_hash, inputs, quality, quality_passed, claims, created_at) values ($1, 1, $2, $3, $4, $5, $6, $7, $8) returning id`, [
    asset, { text: v.text, ...(v.title ? { title: v.title } : {}) }, hash, v.inputs ?? {}, v.quality ?? {}, v.passed ?? true, v.claims ?? [], v.at ?? at,
  ]);
  return r.rows[0].id as string;
}

function asWeb<T>(s: WebSession, fn: (c: import("pg").PoolClient) => Promise<T>): Promise<T> {
  return t.db.tx("ov_web", fn, { "ov.actor_user_id": s.userId, "ov.actor_via": "dashboard" });
}
const story = async (id: string, at = NOW) => (await asWeb(S.viewer!, (c) => teach.pieceStory(c, id, at)))!;
const jobs = async (workOrderId: string) => (await t.su.query(`select id, key, class, payload, state, due_at from ov.jobs where class = 'rework' and payload->>'workOrderId' = $1 order by created_at, key`, [workOrderId])).rows;
const taughtRows = async () => (await t.su.query(`select id, scope, text, structured, active, created_by from ov.shared_instructions where scope = 'editorial' order by created_at, id`)).rows;
const forPost = () => t.db.tx("ov_app", (c) => taughtFor(c, { family: "09-organic-social", channel: "x", form: "post" }));
/** The engine has dealt with every answer waiting on this piece. */
const settle = (workOrderId: string) => t.su.query(`update ov.jobs set state = 'succeeded' where class = 'rework' and state = 'queued' and payload->>'workOrderId' = $1`, [workOrderId]);
const counts = async () => (await t.su.query(`select (select count(*) from ov.jobs)::int as jobs, (select count(*) from ov.shared_instructions)::int as taught, (select count(*) from ov.audit_log)::int as audit`)).rows[0];

beforeAll(async () => {
  t = await freshDb();
  const c = await t.su.connect();
  try {
    await bootstrap(c, { env: "test", projectRef: t.name, host: TEST_HOST, now: NOW });
  } finally {
    c.release();
  }
  const people: Array<[string, string, string[], boolean]> = [["owner", "Chris", ["owner"], true], ["reviewer", "Riley", ["reviewer"], false], ["editor", "Eden", ["instruction_editor"], false], ["teacher", "Tess", ["reviewer", "instruction_editor"], false], ["viewer", "Vic", ["viewer"], false]];
  for (const [k, name, roles, owner] of people) {
    const id = (await t.su.query(`insert into ov.users (email, display_name, is_owner) values ($1, $2, $3) returning id`, [`${k}@example.test`, name, owner])).rows[0].id;
    for (const r of roles) await t.su.query(`insert into ov.user_roles (user_id, role) values ($1, $2)`, [id, r]);
    S[k] = (await resolveSession(t.db, { authUserId: k, email: `${k}@example.test`, aal: "aal1" }))!;
  }
});
afterAll(async () => t?.drop());

describe("who may teach", () => {
  it("refuses every export without a session", async () => {
    const fns = Object.entries(write).filter(([, f]) => typeof f === "function");
    expect(fns.map(([k]) => k).sort()).toEqual(["addPreference", "requestRework", "saveExample", "setTaughtActive"]);
    expect(Object.keys(write).sort()).toEqual(fns.map(([k]) => k).sort());
    const before = await counts();
    for (const [name, f] of fns) await expect((f as (...a: unknown[]) => Promise<unknown>)(t.db, null, {}, NOW), name).rejects.toThrow(AuthRequired);
    expect(await counts()).toEqual(before);
  });

  it("refuses a viewer everything; a reviewer answers drafts, an instruction editor keeps what is taught", async () => {
    const p = await piece();
    const before = await counts();
    await expect(write.requestRework(t.db, S.viewer!, { workOrderId: p.id, kind: "approve" }, NOW)).rejects.toThrow(Forbidden);
    await expect(write.saveExample(t.db, S.viewer!, { workOrderId: p.id, kind: "example_good" })).rejects.toThrow(Forbidden);
    await expect(write.addPreference(t.db, S.viewer!, { text: "Write like a person, not a brochure." })).rejects.toThrow(Forbidden);
    await expect(write.setTaughtActive(t.db, S.viewer!, NOBODY, false)).rejects.toThrow(Forbidden);
    // A reviewer is not an instruction editor: an answer that would also keep an example is refused whole.
    await expect(write.saveExample(t.db, S.reviewer!, { workOrderId: p.id, kind: "example_good" })).rejects.toThrow(Forbidden);
    await expect(write.addPreference(t.db, S.reviewer!, { text: "Write like a person, not a brochure." })).rejects.toThrow(Forbidden);
    await expect(write.setTaughtActive(t.db, S.reviewer!, NOBODY, false)).rejects.toThrow(Forbidden);
    await expect(write.requestRework(t.db, S.reviewer!, { workOrderId: p.id, kind: "approve", saveAs: "example_good" }, NOW)).rejects.toThrow(Forbidden);
    // An instruction editor is not a reviewer.
    await expect(write.requestRework(t.db, S.editor!, { workOrderId: p.id, kind: "approve" }, NOW)).rejects.toThrow(Forbidden);
    expect(await counts()).toEqual(before);
    // The database holds the same line whatever the application does (migration 0015).
    await expect(asWeb(S.reviewer!, (c) => c.query(`insert into ov.shared_instructions (scope, text, structured, created_by) values ('editorial', 'x', '{"kind": "preference"}', $1)`, [S.reviewer!.userId]))).rejects.toThrow(/instruction_editor/);
    // Each may do their own part.
    expect((await write.requestRework(t.db, S.reviewer!, { workOrderId: p.id, kind: "approve" }, NOW)).queued).toBe(true);
    const pref = await write.addPreference(t.db, S.editor!, { text: "Write like a person, not a brochure." });
    expect(pref.added).toBe(true);
    await write.setTaughtActive(t.db, S.editor!, pref.id, false);
  });
});

describe("examples and preferences", () => {
  it("stores them where the writer's brief reads them, and switching one off takes it out without deleting it", async () => {
    const p = await piece();
    const ex = await write.saveExample(t.db, S.owner!, { workOrderId: p.id, kind: "example_good" });
    const pref = await write.addPreference(t.db, S.teacher!, { text: "  Never open with a question.  " });
    expect(ex.added).toBe(true);
    expect(pref.added).toBe(true);
    const rows = await taughtRows();
    const exRow = rows.find((r) => r.id === ex.id);
    expect(exRow).toMatchObject({ scope: "editorial", text: POST, active: true, created_by: S.owner!.userId });
    expect(exRow.structured).toEqual({ kind: "example_good", origin: { workOrderId: p.id, form: "post", channel: "x" } });
    const prefRow = rows.find((r) => r.id === pref.id);
    expect(prefRow).toMatchObject({ scope: "editorial", text: "Never open with a question.", active: true, created_by: S.teacher!.userId });
    expect(prefRow.structured).toEqual({ kind: "preference" });

    let read = await forPost();
    expect(read.guidance).toContain("Never open with a question.");
    expect(read.examples.good).toEqual([POST.replace(/\s+/g, " ")]);
    expect(read.examples.bad).toEqual([]);

    // The same sentence, or the same example, again adds nothing.
    expect(await write.addPreference(t.db, S.owner!, { text: "never open with a question." })).toEqual({ id: pref.id, added: false });
    expect(await write.saveExample(t.db, S.teacher!, { workOrderId: p.id, kind: "example_good" })).toEqual({ id: ex.id, added: false });
    expect(await taughtRows()).toHaveLength(rows.length);

    expect(await write.setTaughtActive(t.db, S.editor!, pref.id, false)).toEqual({ kind: "preference", active: false });
    read = await forPost();
    expect(read.guidance).not.toContain("Never open with a question.");
    expect(read.examples.good).toHaveLength(1);
    // History is kept: the row is still there, only out of force.
    expect((await taughtRows()).find((r) => r.id === pref.id)).toMatchObject({ active: false, text: "Never open with a question." });
    await write.setTaughtActive(t.db, S.editor!, pref.id, true);
    expect((await forPost()).guidance).toContain("Never open with a question.");

    // One piece is one example: kept as what to avoid, it is no longer an example of good work.
    const bad = await write.saveExample(t.db, S.owner!, { workOrderId: p.id, kind: "example_bad" });
    expect(bad.added).toBe(true);
    read = await forPost();
    expect(read.examples.good).toEqual([]);
    expect(read.examples.bad).toEqual([POST.replace(/\s+/g, " ")]);
    expect((await taughtRows()).find((r) => r.id === ex.id)).toMatchObject({ active: false });
    expect((await story(p.id)).examples).toEqual([
      { id: bad.id, kind: "example_bad", active: true, by: "Chris", at: expect.any(String) },
      { id: ex.id, kind: "example_good", active: false, by: "Chris", at: expect.any(String) },
    ]);
    expect(await write.setTaughtActive(t.db, S.owner!, bad.id, false)).toEqual({ kind: "example_bad", active: false });
    expect((await forPost()).examples).toEqual({ good: [], bad: [] });

    // What the Learning screen reads back: who taught what, when, and from which piece.
    const view = await asWeb(S.viewer!, (c) => teach.taught(c, NOW));
    expect(view.preferences.find((x) => x.id === pref.id)).toMatchObject({ kind: "preference", text: "Never open with a question.", active: true, by: "Tess", origin: null });
    expect(view.good.find((x) => x.id === ex.id)).toMatchObject({ active: false, by: "Chris", origin: { workOrderId: p.id, channel: "x", form: "post" } });
    expect(view.bad.find((x) => x.id === bad.id)).toMatchObject({ active: false, text: POST });
    expect(view.active).toBe(1);

    for (const id of [NOBODY, "nonsense", null]) await expect(write.setTaughtActive(t.db, S.owner!, id, false)).rejects.toThrow(InvalidInput);
    await expect(write.setTaughtActive(t.db, S.owner!, pref.id, "no")).rejects.toThrow(InvalidInput);
    // Only what is taught about writing is switched here: another kind of instruction is not touched.
    const other = (await t.su.query(`insert into ov.shared_instructions (scope, text, created_by) values ('global', 'Use British spelling for UK buyers.', $1) returning id`, [S.owner!.userId])).rows[0].id;
    await expect(write.setTaughtActive(t.db, S.owner!, other, false)).rejects.toThrow(InvalidInput);
    expect((await t.su.query(`select active from ov.shared_instructions where id = $1`, [other])).rows[0].active).toBe(true);
    await t.su.query(`update ov.shared_instructions set active = false where id = any($1::uuid[])`, [[other, pref.id]]);
  });

  it("keeps a long piece to what the writer is given, with its heading, cut at the end of a word", async () => {
    const body = Array.from({ length: 80 }, (_, i) => `Sentence number ${i + 1} about choosing an SEO provider.`).join(" ");
    const p = await piece({ channel: "legiit_blog", form: "article", versions: [{ title: "How to choose an SEO provider", text: body }] });
    const ex = await write.saveExample(t.db, S.owner!, { workOrderId: p.id, kind: "example_good" });
    const text = String((await taughtRows()).find((r) => r.id === ex.id).text);
    expect(text.startsWith("How to choose an SEO provider\n\nSentence number 1 ")).toBe(true);
    expect(text.length).toBeLessThanOrEqual(teach.EXAMPLE_LENGTH);
    expect(text.length).toBeGreaterThan(teach.EXAMPLE_LENGTH * 0.8);
    expect(/\s$/.test(text)).toBe(false);
    expect(`${body} `).toContain(`${text.split("\n\n")[1]} `);
    // The writer's brief gets it whole: nothing is cut again on the way.
    const read = await t.db.tx("ov_app", (c) => taughtFor(c, { family: "06-seo-content", channel: "legiit_blog", form: "article" }));
    expect(read.examples.good[0]).toBe(text.replace(/\s+/g, " "));
    await write.setTaughtActive(t.db, S.owner!, ex.id, false);
    await expect(write.saveExample(t.db, S.owner!, { workOrderId: (await piece({ versions: [], state: "queued" })).id, kind: "example_good" })).rejects.toThrow(/Nothing has been written/);
    await expect(write.saveExample(t.db, S.owner!, { workOrderId: NOBODY, kind: "example_good" })).rejects.toThrow(/not on record/);
    await expect(write.saveExample(t.db, S.owner!, { workOrderId: p.id, kind: "preference" })).rejects.toThrow(InvalidInput);
    // A piece that is going out can be kept as an example too: that changes nothing about it.
    const going = await piece({ preview: false });
    const kept = await write.saveExample(t.db, S.owner!, { workOrderId: going.id, kind: "example_good" });
    expect(kept.added).toBe(true);
    await write.setTaughtActive(t.db, S.owner!, kept.id, false);
  });

  it("refuses wording that recruits sellers, and records the refusal", async () => {
    const before = (await counts()).taught;
    await expect(write.addPreference(t.db, S.owner!, { text: "Always invite readers to become a seller on Legiit." })).rejects.toThrow(RECRUITMENT_REFUSAL);
    const p = await piece({ versions: [{ text: "Good at design? Become a seller on Legiit and start selling your skills today." }] });
    await expect(write.saveExample(t.db, S.owner!, { workOrderId: p.id, kind: "example_good" })).rejects.toThrow(RECRUITMENT_REFUSAL);
    await expect(write.saveExample(t.db, S.owner!, { workOrderId: p.id, kind: "example_bad" })).rejects.toThrow(RECRUITMENT_REFUSAL);
    await expect(write.requestRework(t.db, S.owner!, { workOrderId: p.id, kind: "reject", note: "It recruits sellers.", saveAs: "example_bad" }, NOW)).rejects.toThrow(RECRUITMENT_REFUSAL);
    expect((await counts()).taught).toBe(before);
    expect(await jobs(p.id)).toHaveLength(0);
    const refused = (await t.su.query(`select action, actor, subject, detail from ov.audit_log where action in ('preference.refused', 'example.refused') order by id`)).rows;
    expect(refused.map((r) => r.action)).toEqual(["preference.refused", "example.refused", "example.refused", "example.refused"]);
    expect(refused[0]).toMatchObject({ actor: S.owner!.userId, subject: "seller_rule", detail: { reason: "seller recruitment", via: "dashboard" } });
    expect(refused[0].detail.wording[0]).toMatch(/become a seller/i);
    // A rejection may say why, in those very words: the reason is not an instruction to write anything.
    expect((await write.requestRework(t.db, S.reviewer!, { workOrderId: p.id, kind: "reject", note: "It tells people to become a seller on Legiit." }, NOW)).queued).toBe(true);
    for (const text of ["", "ok", "x".repeat(teach.PREFERENCE_LENGTH + 1), 7]) await expect(write.addPreference(t.db, S.owner!, { text }), String(text).slice(0, 5)).rejects.toThrow(InvalidInput);
    expect((await counts()).taught).toBe(before);
  });
});

describe("answering a private draft", () => {
  it("enqueues one job per request, with the exact payload", async () => {
    const p = await piece();
    const r = await write.requestRework(t.db, S.reviewer!, { workOrderId: p.id, kind: "rewrite", note: "  Lead with the price.  " }, NOW);
    expect(r).toEqual({ key: `rework:${p.id}:2027-01-04T12:00:00.000Z`, queued: true, example: null });
    let rows = await jobs(p.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ key: r.key, class: "rework", state: "queued" });
    expect(new Date(rows[0].due_at).toISOString()).toBe(NOW.toISOString());
    expect(rows[0].payload).toEqual({ workOrderId: p.id, kind: "rewrite", note: "Lead with the price.", by: S.reviewer!.userId });
    expect((await t.su.query(`select actor, subject, detail from ov.audit_log where action = 'rework.request' and subject = $1`, [p.id])).rows).toEqual([{ actor: S.reviewer!.userId, subject: p.id, detail: { kind: "rewrite", key: r.key, note: "Lead with the price." } }]);

    // The same answer again while the first waits is that request: asked a minute later, or sent several times at once.
    expect(await write.requestRework(t.db, S.reviewer!, { workOrderId: p.id, kind: "rewrite", note: "Lead with the price." }, later(1))).toEqual({ key: r.key, queued: false, example: null });
    await Promise.all([1, 2, 3].map(() => write.requestRework(t.db, S.reviewer!, { workOrderId: p.id, kind: "rewrite", note: "Lead with the price." }, NOW)));
    expect(await jobs(p.id)).toHaveLength(1);
    // While that new version is on its way there is nothing to judge: any other answer waits for it.
    await expect(write.requestRework(t.db, S.owner!, { workOrderId: p.id, kind: "rewrite", note: "Lead with the price." }, later(1))).rejects.toThrow(/new version of this draft is being prepared/);
    await expect(write.requestRework(t.db, S.reviewer!, { workOrderId: p.id, kind: "approve" }, later(1))).rejects.toThrow(/new version of this draft is being prepared/);
    await expect(write.requestRework(t.db, S.teacher!, { workOrderId: p.id, kind: "reject", note: "No.", saveAs: "example_bad" }, later(1))).rejects.toThrow(/new version of this draft is being prepared/);
    expect(await jobs(p.id)).toHaveLength(1);
    expect((await taughtRows()).filter((x) => x.structured?.origin?.workOrderId === p.id)).toEqual([]);
    // Once the engine has dealt with it, the same key still never makes a second job.
    await settle(p.id);
    expect((await write.requestRework(t.db, S.reviewer!, { workOrderId: p.id, kind: "rewrite", note: "Lead with the price." }, NOW)).queued).toBe(false);
    expect(await jobs(p.id)).toHaveLength(1);
    // Another person asking the same thing, or the same person asking something else, is another request.
    expect((await write.requestRework(t.db, S.owner!, { workOrderId: p.id, kind: "rewrite", note: "Lead with the price." }, later(2))).queued).toBe(true);
    await settle(p.id);
    expect((await write.requestRework(t.db, S.reviewer!, { workOrderId: p.id, kind: "rewrite", note: "Cut the last line." }, later(3))).queued).toBe(true);
    rows = await jobs(p.id);
    expect(rows.map((j) => j.key).sort()).toEqual([0, 2, 3].map((m) => `rework:${p.id}:${later(m).toISOString()}`));
    // Sent three times in the same moment from a slow connection, each a millisecond apart: still one request.
    const q = await piece();
    const sent = await Promise.all([0, 1, 2].map((ms) => write.requestRework(t.db, S.reviewer!, { workOrderId: q.id, kind: "approve" }, new Date(NOW.getTime() + ms))));
    expect(sent.filter((x) => x.queued)).toHaveLength(1);
    expect(new Set(sent.map((x) => x.key)).size).toBe(1);
    expect(await jobs(q.id)).toHaveLength(1);
    expect((await t.su.query(`select count(*)::int as n from ov.audit_log where action = 'rework.request' and subject = $1`, [p.id])).rows[0].n).toBe(3);
  });

  it("carries each kind of answer as the person gave it", async () => {
    const p = await piece({ channel: "legiit_blog", form: "article", versions: [{ title: "How to vet a Shopify developer", text: POST }] });
    const ask = async (s: WebSession, input: Record<string, unknown>, at: Date) => {
      const r = await write.requestRework(t.db, s, { workOrderId: p.id, ...input }, at);
      expect(r.queued, JSON.stringify(input)).toBe(true);
      return { r, payload: (await t.su.query(`select payload from ov.jobs where key = $1`, [r.key])).rows[0].payload };
    };
    const base = { workOrderId: p.id, by: S.reviewer!.userId };
    expect((await ask(S.reviewer!, { kind: "approve" }, later(1))).payload).toEqual({ ...base, kind: "approve", note: "" });
    expect((await ask(S.reviewer!, { kind: "reject", note: "It sounds like a brochure." }, later(2))).payload).toEqual({ ...base, kind: "reject", note: "It sounds like a brochure." });
    expect((await ask(S.reviewer!, { kind: "angle", note: "Write it for agency owners." }, later(3))).payload).toEqual({ ...base, kind: "angle", note: "Write it for agency owners." });
    // Each of them waits for the engine, and is read back as asked for, newest first.
    expect((await story(p.id, later(3))).pending.map((x) => [x.kind, x.status, x.by, x.note])).toEqual([["angle", "waiting", "Riley", "Write it for agency owners."], ["reject", "waiting", "Riley", "It sounds like a brochure."], ["approve", "waiting", "Riley", ""]]);
    await settle(p.id);
    // No angle named: the request still says what is wanted.
    expect((await ask(S.reviewer!, { kind: "angle", note: " " }, later(4))).payload).toEqual({ ...base, kind: "angle", note: "Try a different angle from the one this draft took." });
    await settle(p.id);
    expect((await ask(S.reviewer!, { kind: "edit", title: "Vetting a Shopify developer", text: "Ask what broke after launch.\n\nThen ask who fixed it.", note: "Shorter." }, later(5))).payload).toEqual({ ...base, kind: "edit", note: "Shorter.", title: "Vetting a Shopify developer", text: "Ask what broke after launch.\n\nThen ask who fixed it." });
    await settle(p.id);
    expect((await ask(S.reviewer!, { kind: "edit", text: "Ask what broke after launch." }, later(6))).payload).toEqual({ ...base, kind: "edit", note: "", text: "Ask what broke after launch." });
    await settle(p.id);
    // A title or a text sent with another kind of answer is not part of that answer.
    expect((await ask(S.reviewer!, { kind: "rewrite", note: "Lead with the price.", title: "Ignored", text: "Ignored" }, later(7))).payload).toEqual({ ...base, kind: "rewrite", note: "Lead with the price." });
    await settle(p.id);
    // Kept as an example in the same step, by someone who may keep examples: the payload says so and the example exists.
    const kept = await ask(S.teacher!, { kind: "approve", saveAs: "example_good" }, later(8));
    expect(kept.payload).toEqual({ workOrderId: p.id, by: S.teacher!.userId, kind: "approve", note: "", saveAs: "example_good" });
    const row = (await taughtRows()).find((x) => x.id === kept.r.example);
    expect(row).toMatchObject({ active: true, created_by: S.teacher!.userId });
    expect(row.structured).toEqual({ kind: "example_good", origin: { workOrderId: p.id, form: "article", channel: "legiit_blog" } });
    expect(row.text.startsWith("How to vet a Shopify developer\n\nA Shopify developer's CV")).toBe(true);
    await write.setTaughtActive(t.db, S.owner!, kept.r.example!, false);
    expect(await jobs(p.id)).toHaveLength(8);
    const s = await story(p.id, later(9));
    expect(s.pending.map((x) => [x.kind, x.status, x.by, x.saveAs])).toEqual([["approve", "waiting", "Tess", "example_good"]]);
  });

  it("refuses an answer that says nothing, and answers to anything but a written private draft", async () => {
    const p = await piece({ versions: [{ title: "A title", text: POST }] });
    const before = await counts();
    const refused = async (input: Record<string, unknown>, why: RegExp) => expect(write.requestRework(t.db, S.owner!, { workOrderId: p.id, ...input }, NOW), JSON.stringify(input).slice(0, 80)).rejects.toThrow(why);
    await refused({ kind: "reject" }, /what you dislike/);
    await refused({ kind: "reject", note: "   " }, /what you dislike/);
    await refused({ kind: "rewrite" }, /what should change/);
    await refused({ kind: "edit" }, /text is empty/);
    await refused({ kind: "edit", text: "  " }, /text is empty/);
    await refused({ kind: "edit", title: "A title", text: POST }, /as it stands/);
    await refused({ kind: "publish" }, /Choose what to do/);
    await refused({}, /Choose what to do/);
    await refused({ kind: "rewrite", note: "x".repeat(teach.NOTE_LENGTH + 1) }, /under 800 characters/);
    await refused({ kind: "edit", text: "x".repeat(60_001) }, /under 60,000 characters/);
    await expect(write.requestRework(t.db, S.owner!, { workOrderId: p.id, kind: "approve", saveAs: "preference" }, NOW)).rejects.toThrow(InvalidInput);
    const going = await piece({ preview: false });
    const unwritten = await piece({ versions: [], state: "queued" });
    const rewriting = await piece({ state: "queued" });
    for (const kind of teach.REWORK_KINDS) {
      const input = { kind, note: "A reason.", text: "Other wording." };
      await expect(write.requestRework(t.db, S.owner!, { workOrderId: NOBODY, ...input }, NOW), kind).rejects.toThrow(/not on record/);
      await expect(write.requestRework(t.db, S.owner!, { workOrderId: "not-an-id", ...input }, NOW), kind).rejects.toThrow(/not on record/);
      // Work that is going out is decided where decisions are made, never here.
      await expect(write.requestRework(t.db, S.owner!, { workOrderId: going.id, ...input }, NOW), kind).rejects.toThrow(kind === "edit" ? /not waiting for approval/ : /Only a private draft/);
      await expect(write.requestRework(t.db, S.owner!, { workOrderId: unwritten.id, ...input }, NOW), kind).rejects.toThrow(/Nothing has been written/);
      // A draft that is being written again is answered when the new version is here.
      await expect(write.requestRework(t.db, S.owner!, { workOrderId: rewriting.id, ...input }, NOW), kind).rejects.toThrow(/new version of this draft is being prepared/);
    }
    expect(await counts()).toEqual(before);
  });
});

describe("what teaching can never do", () => {
  it("creates no action, changes no piece and leaves a private preview unsendable", async () => {
    const p = await piece({ versions: [{ title: "A title", text: POST }] });
    const going = await piece({ preview: false });
    const snapshot = async () =>
      (
        await t.su.query(
          `select (select count(*) from ov.actions)::int as actions, (select count(*) from ov.decision_items)::int as decisions, (select count(*) from ov.asset_versions)::int as versions, (select count(*) from ov.assets)::int as assets,
                  (select count(*) from ov.jobs where class <> 'rework')::int as other_jobs, (select count(*) from ov.role_runs)::int as model_runs, (select count(*) from ov.costs)::int as costs,
                  (select jsonb_agg(to_jsonb(w) order by w.id) from ov.work_orders w) as work, (select jsonb_agg(to_jsonb(i) order by i.id) from ov.shared_instructions i where i.scope <> 'editorial') as instructions`,
        )
      ).rows[0];
    const before = await snapshot();
    let m = 100;
    for (const input of [{ kind: "approve" }, { kind: "reject", note: "Too long." }, { kind: "rewrite", note: "Shorter." }, { kind: "angle" }, { kind: "edit", text: "My own words." }, { kind: "approve", saveAs: "example_good" }, { kind: "reject", note: "No.", saveAs: "example_bad" }]) {
      expect((await write.requestRework(t.db, S.owner!, { workOrderId: p.id, ...input }, later(m++))).queued).toBe(true);
      await settle(p.id);
    }
    const ex = await write.saveExample(t.db, S.owner!, { workOrderId: going.id, kind: "example_good" });
    const pref = await write.addPreference(t.db, S.owner!, { text: "Say what it costs." });
    for (const id of [ex.id, pref.id]) for (const on of [false, true, false]) await write.setTaughtActive(t.db, S.owner!, id, on);
    expect(await snapshot()).toEqual(before);
    expect(before.actions).toBe(0);
    expect((await t.su.query(`select preview, state, account_id from ov.work_orders where id = $1`, [p.id])).rows[0]).toEqual({ preview: true, state: "preview", account_id: null });
    // The database still refuses to send it, and to turn it into work that could be sent.
    await expect(
      t.su.query(`insert into ov.actions (action_key, channel, operation, kind, content_hash, state, wake_at, payload, recipients, work_order_id) values ('teach-never', 'x', 'x.post', 'original', 'h', 'eligible', $1, '{}', '[]', $2)`, [NOW, p.id]),
    ).rejects.toThrow(/private preview can never be sent/);
    await expect(t.su.query(`update ov.work_orders set preview = false where id = $1`, [p.id])).rejects.toThrow(/private preview cannot be turned into sendable work/);
    await t.su.query(`update ov.shared_instructions set active = false where scope = 'editorial'`);
  });

  it("writes only to the job queue, what is taught and the audit log", () => {
    const src = readFileSync("src/web/dashboard/teach-write.ts", "utf8");
    expect([...new Set([...src.matchAll(/insert\s+into\s+(ov\.\w+)/gi)].map((x) => x[1]))].sort()).toEqual(["ov.audit_log", "ov.jobs", "ov.shared_instructions"]);
    expect([...new Set([...src.matchAll(/update\s+(ov\.\w+)/gi)].map((x) => x[1]))]).toEqual(["ov.shared_instructions"]);
    expect(src).not.toMatch(/delete\s+from|ov\.actions|ov\.decision_items|ov\.action_requirements|ov\.grants|ov\.review_controls/i);
    // The only job it can make is the answer to a draft; the only thing it changes on an instruction is whether it is in force.
    expect([...src.matchAll(/insert\s+into\s+ov\.jobs[^`]*`/gi)].map((x) => /values \(\$1, 'rework', \$2, \$3\)/.test(x[0]))).toEqual([true]);
    expect([...src.matchAll(/update\s+ov\.shared_instructions[^`]*`/gi)].map((x) => /^update\s+ov\.shared_instructions set active = /i.test(x[0]))).toEqual([true, true]);
  });
});

describe("what the piece page and the Content list read back", () => {
  const brief = {
    reader: "An owner of a Shopify shop", problem: "Cannot tell a good developer from a CV", theirWords: ["I'm looking for a Shopify developer to work with"], motivation: "A shop that keeps working after launch", objections: ["Agencies cost too much"],
    help: "Legiit lists Shopify developers with reviews from buyers.", difference: "Every review comes from a completed order.", proofFactIds: ["claim.orders", "claim.gone"], action: "Compare providers", whyHere: "X is where the question was asked",
    approach: "proof", concept: "Ask what broke, not what was built", register: "dry", sell: "soft", guidance: ["Never open with a question."], examples: { good: ["A good one."], bad: [] }, feedback: ["Lead with the price."],
    campaign: { title: "Hiring without regret", concept: "What a CV hides", role: "The opening post", audience: "Shop owners", positioning: "On the buyer's side" },
  };
  const editor = (verdict: string, outcome: string, score: number, extra: Record<string, unknown> = {}) => ({ verdict, scores: { interesting: score, relevant: score, commercial: score, credible: 0.9, distinctive: score, fit: score }, swap: { generic: false, why: "" }, best: "It says one specific thing", problems: [], note: "Publishable as written", decision: { outcome, why: "the editor would publish it unchanged", min: score, mean: score }, ...extra });

  it("tells the story of a piece: its brief, the editor, the checks, each version and what changed it", async () => {
    await t.su.query(`insert into ov.facts (key, value, status, verified_at) values ('claim.orders', '{"statement": "Legiit has completed over one million orders since 2018."}', 'verified', $1)`, [NOW]);
    const strategy = (await t.su.query(`insert into ov.strategies (version, body, input_hash, reason) values (1, '{}', 'h', 'first') returning id`)).rows[0].id;
    const campaign = (await t.su.query(`insert into ov.campaigns (key, strategy_id, product, title, seed, proposal) values ('hiring-without-regret', $1, 'marketplace', 'Hiring without regret', '{}', '{}') returning id`, [strategy])).rows[0].id;
    const first = { verdict: "revise", scores: { interesting: 0.4, relevant: 0.7, commercial: 0.7, credible: 0.5, distinctive: 0.35, fit: 0.7 }, swap: { generic: true, why: "nothing in it is true of Legiit alone" }, best: "", problems: [{ code: "stock_question", detail: "opens with the topic as a question and goes straight to a pitch", fix: "open with what this reader does not know yet" }], note: "Send back for the named fixes", decision: { outcome: "revise", why: "the editor asked for changes", min: 0.35, mean: 0.56 } };
    const p = await piece({
      versions: [
        {
          text: "Hiring a Shopify developer? Browse developers on Legiit.", inputs: { brief, context: { strategyVersion: 1, campaignId: campaign, assetKey: "a1" } }, passed: false, claims: ["claim.orders"], at: later(-90),
          quality: {
            defects: [{ code: "editorial", detail: "the editor would not publish it as it is: the editor asked for changes" }, { code: "too_long", detail: "text: 310 characters, over the 280 this account may post" }], repairs: 2,
            repaired: [{ code: "editor_stock_question", detail: "editor: opens with the topic as a question and goes straight to a pitch Fix: open with what this reader does not know yet" }, { code: "unsupported_claim", detail: "review: the order count is not in the facts" }],
            reviewer: { pass: false, score: 0.3, defects: [{ code: "unsupported_claim", detail: "the order count is not in the facts" }] }, sellerClassifier: { recruits: false, reason: "" }, editor: first,
          },
        },
        { text: POST, inputs: { brief: { ...brief, approach: "plain" } }, passed: true, at: later(-30), quality: { defects: [], repairs: 0, repaired: [], reviewer: { pass: true, score: 0.86, defects: [] }, sellerClassifier: { recruits: false, reason: "" }, editor: editor("publish", "publish", 0.85) } },
      ],
    });
    // Asked for and not dealt with yet: shown from the queue.
    await write.requestRework(t.db, S.reviewer!, { workOrderId: p.id, kind: "angle", note: "Write it for agency owners." }, NOW);
    let s = await story(p.id);
    expect(s).toMatchObject({ id: p.id, channel: "x", form: "post", preview: true, state: "preview", campaign: { key: "hiring-without-regret", title: "Hiring without regret" }, requests: [], answer: null, setAside: null, examples: [] });
    expect(teach.draftStage(s)).toBe("open");
    expect(s.pending).toEqual([{ id: expect.any(String), kind: "angle", note: "Write it for agency owners.", byId: S.reviewer!.userId, by: "Riley", at: expect.any(String), status: "waiting", saveAs: null }]);
    expect(s.versions.map((v) => [v.n, v.id, v.passed])).toEqual([[2, p.versions[1], true], [1, p.versions[0], false]]);
    const [v2, v1] = s.versions as [teach.VersionView, teach.VersionView];
    expect(v1.cause).toEqual({ kind: "first" });
    // Written again with no request on record: the version before had not passed its checks.
    expect(v2.cause).toEqual({ kind: "again", after: "checks" });
    expect(v1.brief).toMatchObject({
      reader: "An owner of a Shopify shop", problem: "Cannot tell a good developer from a CV", theirWords: ["I'm looking for a Shopify developer to work with"], concept: "Ask what broke, not what was built", action: "Compare providers",
      approach: { name: "Sell with facts" }, register: "Dry and understated",
      proof: [{ key: "claim.orders", statement: "Legiit has completed over one million orders since 2018." }, { key: "claim.gone", statement: null }],
      taught: { guidance: ["Never open with a question."], good: ["A good one."], bad: [], feedback: ["Lead with the price."] },
      campaign: { title: "Hiring without regret", role: "The opening post" },
    });
    expect(v1.brief!.sell).toMatch(/^Lightly/);
    expect(v2.brief!.approach).toMatchObject({ name: "Say it plainly" });
    expect(v1.editor).toMatchObject({
      outcome: "revise", says: "The editor asked for changes before it could be published.", note: "Send back for the named fixes", swap: { generic: true },
      problems: [{ name: "It opens with a stock question", detail: "Opens with the topic as a question and goes straight to a pitch.", fix: "Open with what this reader does not know yet." }],
    });
    expect(v1.editor!.scores).toEqual([
      { key: "interesting", name: "Interesting", outOfTen: 4, low: true }, { key: "relevant", name: "Relevant to the reader", outOfTen: 7, low: false }, { key: "commercial", name: "Commercially sound", outOfTen: 7, low: false },
      { key: "credible", name: "Credible", outOfTen: 5, low: true }, { key: "distinctive", name: "Sounds like Legiit", outOfTen: 3.5, low: true }, { key: "fit", name: "Right for the channel", outOfTen: 7, low: false },
    ]);
    expect(v2.editor).toMatchObject({ outcome: "publish", says: "The editor would publish it as written.", best: "It says one specific thing", average: 8.6 });
    // The checks are kept apart from the editor: its refusal is not listed among the rules.
    expect(v1.checks).toEqual({ passed: false, facts: { pass: false, problems: ["The order count is not in the facts."] }, sellerRule: { recruits: false, reason: "" }, rules: ["Text: 310 characters, over the 280 this account may post."], relied: [{ key: "claim.orders", statement: "Legiit has completed over one million orders since 2018." }] });
    expect(v2.checks).toMatchObject({ passed: true, facts: { pass: true, problems: [] }, sellerRule: { recruits: false }, rules: [] });
    expect(v1.corrections).toEqual({ count: 2, editor: ["Opens with the topic as a question and goes straight to a pitch. How to fix it: open with what this reader does not know yet."], checks: ["The order count is not in the facts."] });

    // The engine deals with the request: it records it on the piece and writes the new version, marked with the request.
    const job = (await jobs(p.id))[0].id as string;
    await t.su.query(`update ov.jobs set state = 'succeeded', result = '{"recorded": "angle"}' where id = $1`, [job]);
    const asked = { at: later(1).toISOString(), by: S.reviewer!.userId, kind: "angle", note: "Write it for agency owners." };
    await t.su.query(`update ov.work_orders set state = 'queued', meta = meta || $2 where id = $1`, [p.id, { feedback: [{ ...asked, job }], verdict: { at: asked.at, by: asked.by, kind: "angle" }, rework: asked, revision: 2 }]);
    expect(teach.draftStage(await story(p.id, later(2)))).toBe("writing");
    await version(p.id, { text: "Agency owners: a developer's CV tells you what they built.", inputs: { request: asked, brief } }, {}, later(4), "v3");
    await t.su.query(`update ov.work_orders set state = 'preview' where id = $1`, [p.id]);
    s = await story(p.id, later(5));
    expect(s.pending).toEqual([]);
    expect(s.requests).toEqual([{ kind: "angle", note: "Write it for agency owners.", byId: S.reviewer!.userId, by: "Riley", at: later(1).toISOString(), unchanged: null }]);
    expect(s.answer).toEqual({ kind: "angle", note: "Write it for agency owners.", byId: S.reviewer!.userId, by: "Riley", at: later(1).toISOString() });
    expect(s.versions.map((v) => v.n)).toEqual([3, 2, 1]);
    expect(s.versions[0]!.cause).toEqual({ kind: "request", request: { kind: "angle", note: "Write it for agency owners.", byId: S.reviewer!.userId, by: "Riley", at: later(1).toISOString() } });
    expect(s.versions[1]!.cause).toEqual({ kind: "again", after: "checks" });

    // A person's own wording: no brief, no editor, but the checks are there; and an approval after it is the last answer.
    const edit = { at: later(6).toISOString(), by: S.owner!.userId, kind: "edit", note: "" };
    await version(p.id, { text: "My own words about developers.", inputs: { request: edit, person: { by: S.owner!.userId, at: edit.at } }, quality: { defects: [], reviewer: { pass: true, score: 0.9, defects: [] }, sellerClassifier: { recruits: false, reason: "" } } }, {}, later(7), "v4");
    await t.su.query(`update ov.work_orders set meta = jsonb_set(jsonb_set(meta, '{feedback}', meta->'feedback' || $2::jsonb), '{verdict}', $3::jsonb) where id = $1`, [p.id, JSON.stringify([edit, { at: later(9).toISOString(), by: S.owner!.userId, kind: "approve", note: "", job: NOBODY }]), JSON.stringify({ at: later(9).toISOString(), by: S.owner!.userId, kind: "approve" })]);
    s = await story(p.id, later(10));
    expect(s.versions[0]).toMatchObject({ n: 4, text: "My own words about developers.", brief: null, editor: null, cause: { kind: "own", byId: S.owner!.userId, by: "Chris", at: later(6).toISOString(), note: "" }, checks: { passed: true, facts: { pass: true }, sellerRule: { recruits: false } } });
    expect(s.requests.map((r) => [r.kind, r.by])).toEqual([["approve", "Chris"], ["edit", "Chris"], ["angle", "Riley"]]);
    expect(s.answer).toMatchObject({ kind: "approve", by: "Chris", at: later(9).toISOString() });

    // A request that could not be carried out is shown as that, and Learning lists what was said about pieces.
    await write.requestRework(t.db, S.reviewer!, { workOrderId: p.id, kind: "rewrite", note: "Shorter." }, later(11));
    await t.su.query(`update ov.jobs set state = 'dead', last_error = 'x' where class = 'rework' and state = 'queued' and payload->>'workOrderId' = $1`, [p.id]);
    s = await story(p.id, later(12));
    expect(s.pending.map((x) => [x.kind, x.status])).toEqual([["rewrite", "failed"]]);
    const view = await asWeb(S.viewer!, (c) => teach.taught(c, later(12)));
    const mine = view.feedback.filter((f) => f.workOrderId === p.id);
    expect(mine.map((f) => [f.kind, f.status, f.by, f.note])).toEqual([["rewrite", "failed", "Riley", "Shorter."], ["approve", "done", "Chris", ""], ["edit", "done", "Chris", ""], ["angle", "done", "Riley", "Write it for agency owners."]]);
    expect(mine[0]).toMatchObject({ channel: "x", excerpt: "My own words about developers." });
    expect(await asWeb(S.viewer!, (c) => teach.pieceStory(c, NOBODY, NOW))).toBeNull();
    expect(await asWeb(S.viewer!, (c) => teach.pieceStory(c, "nonsense", NOW))).toBeNull();
  });

  it("says who set a draft aside and whether it can be opened again", async () => {
    const mk = async (retired: string, extra: Record<string, unknown> = {}) => (await piece({ state: "retired", meta: { retired, ...extra } })).id;
    const byPerson = await mk("turned down by a person: it sounds like a brochure");
    const bySeller = await mk("seller rule: the brief asked for recruitment");
    const replaced = await mk("evidence read again: a newer draft replaced it");
    const other = await mk("its window closed");
    expect((await story(byPerson)).setAside).toEqual({ by: "person", why: "It sounds like a brochure." });
    expect(teach.draftStage(await story(byPerson))).toBe("set_aside");
    expect((await story(bySeller)).setAside).toEqual({ by: "seller_rule", why: "" });
    expect(teach.draftStage(await story(bySeller))).toBe("closed");
    expect((await story(replaced)).setAside).toEqual({ by: "replaced", why: "" });
    expect(teach.draftStage(await story(replaced))).toBe("closed");
    expect((await story(other)).setAside).toEqual({ by: "other", why: "Its window closed." });
    expect(teach.draftStage(await story((await piece({ versions: [], state: "queued" })).id))).toBe("empty");
    // An answer the engine recorded without changing anything says why, in the engine's words.
    const job = (await t.su.query(`insert into ov.jobs (key, class, payload, state, due_at, result) values ($1, 'rework', $2, 'succeeded', $3, $4) returning id`, [`rework:${bySeller}:x`, { workOrderId: bySeller, kind: "rewrite", note: "Try again.", by: S.owner!.userId }, NOW, { recorded: "rewrite", unchanged: "the seller rule ended this piece: it is never reopened" }])).rows[0].id;
    await t.su.query(`update ov.work_orders set meta = meta || $2 where id = $1`, [bySeller, { feedback: [{ at: NOW.toISOString(), by: S.owner!.userId, kind: "rewrite", note: "Try again.", job }] }]);
    expect((await story(bySeller)).requests).toEqual([{ kind: "rewrite", note: "Try again.", byId: S.owner!.userId, by: "Chris", at: NOW.toISOString(), unchanged: "the seller rule ended this piece: it is never reopened" }]);
  });

  it("lists the pieces the editor turned down with its reason, and says whether new pieces wait for approval", async () => {
    const turnedDown = editor("reject", "reject", 0.35, { note: "Legiit cannot help this reader, so the piece should not exist", problems: [{ code: "off_brief", detail: "Legiit has no honest way to help this reader", fix: "do not publish" }], decision: { outcome: "reject", why: "Legiit cannot help this reader, so the piece should not exist", min: 0.35, mean: 0.44 } });
    const before = (await asWeb(S.viewer!, (c) => teach.editorRejected(c, 10))).total;
    const mk = async (preview: boolean) => {
      const p = await piece({ preview, state: "retired", versions: [{ text: "Need a plumber? Browse services on Legiit.", passed: false, quality: { defects: [{ code: "editorial", detail: "the editor turned it down: Legiit cannot help this reader" }], reviewer: { pass: true, score: 0.8, defects: [] }, sellerClassifier: { recruits: false, reason: "" }, editor: turnedDown } }] });
      await t.su.query(`update ov.work_orders set meta = $2 where id = $1`, [p.id, { retired: "editor: Legiit cannot help this reader, so the piece should not exist", editorRejected: { at: NOW.toISOString(), version: p.versions[0] } }]);
      return p;
    };
    const a = await mk(true);
    const b = await mk(false);
    // Rejected by a person after the editor had once turned an earlier version down: that is not the editor's doing.
    const person = await piece({ state: "retired", meta: { retired: "turned down by a person: too long", editorRejected: { at: NOW.toISOString(), version: NOBODY } } });
    expect(before).toBe(0);
    const list = await asWeb(S.viewer!, (c) => teach.editorRejected(c, 10));
    expect(list.total).toBe(2);
    expect(list.rows.map((r) => r.id).sort()).toEqual([a.id, b.id].sort());
    expect(list.rows.find((r) => r.id === a.id)).toMatchObject({ channel: "x", preview: true, state: "retired", text: "Need a plumber? Browse services on Legiit.", editorWhy: "Legiit cannot help this reader, so the piece should not exist." });
    expect((await asWeb(S.viewer!, (c) => teach.editorRejected(c, 1, 1))).rows).toHaveLength(1);
    expect([...(await asWeb(S.viewer!, (c) => teach.editorRejections(c, [a.id, person.id, "nonsense"])))]).toEqual([[a.id, "Legiit cannot help this reader, so the piece should not exist."]]);
    const s = await story(a.id);
    expect(s.setAside).toEqual({ by: "editor", why: "Legiit cannot help this reader, so the piece should not exist." });
    expect(teach.draftStage(s)).toBe("set_aside");
    expect(s.versions[0]!.editor).toMatchObject({ outcome: "reject", says: "The editor turned it down: in its view this piece should not be published in any form.", problems: [{ name: "It does not follow the brief" }] });
    // Written again since: it is no longer a piece the editor turned down.
    await t.su.query(`update ov.work_orders set state = 'preview' where id = $1`, [a.id]);
    expect((await story(a.id)).setAside).toBeNull();
    expect((await asWeb(S.viewer!, (c) => teach.editorRejected(c, 10))).total).toBe(1);

    // Outside production the control starts off; the owner's switch is what the Content list reports.
    expect(await asWeb(S.viewer!, (c) => teach.approveBeforePublishing(c))).toBe(false);
    await t.su.query(`alter table ov.review_controls disable trigger user`);
    await t.su.query(`update ov.review_controls set enabled = true where control = 'review_o'`);
    await t.su.query(`alter table ov.review_controls enable trigger user`);
    expect(await asWeb(S.viewer!, (c) => teach.approveBeforePublishing(c))).toBe(true);
  });
});

describe("new wording for a post that waits for approval (D-104)", () => {
  /** A piece that is going out and waits in an entry of Decisions waiting. Local test data only. */
  async function waiting(o: { actionKind?: string; role?: string; meta?: Record<string, unknown>; title?: string } = {}) {
    const p = await piece({ preview: false, state: "scheduled", meta: o.meta, versions: [{ text: POST, ...(o.title ? { title: o.title } : {}) }] });
    if (o.actionKind || o.role) await t.su.query(`update ov.work_orders set action_kind = coalesce($2, action_kind), role = coalesce($3, role) where id = $1`, [p.id, o.actionKind ?? null, o.role ?? null]);
    const a = (
      await t.su.query(
        `insert into ov.actions (action_key, channel, operation, kind, content_hash, state, wake_at, payload, recipients, work_order_id, asset_version_id)
         values ($1, 'x', 'x.post', $2, $1, 'eligible', $3, $4, '[]', $5, $6) returning *`,
        [`wo:${p.id}:1`, o.actionKind ?? "original", NOW, { text: POST }, p.id, p.versions[0]],
      )
    ).rows[0];
    const c = await t.su.connect();
    try {
      return { ...p, actionId: String(a.id), itemId: (await holdForReview(c, a, ["review_o"] as never, NOW, null)).itemId };
    } finally {
      c.release();
    }
  }
  const row = async (itemId: string, s = S.owner!) => (await asWeb(s, (c) => dashboardRead.decisionsWaiting(c, s))).find((d) => d.id === itemId)!;
  const MINE = "Before you hire a Shopify developer, ask what broke after their last launch, and who fixed it.";

  it("queues one check of the wording, holds the entry meanwhile, and changes nothing itself", async () => {
    const p = await waiting();
    expect((await row(p.itemId)).piece).toMatchObject({ workOrderId: p.id, rewordable: true, title: null, text: POST, checking: false, refused: null, reworded: null });
    const before = (await t.su.query(`select state, meta from ov.work_orders where id = $1`, [p.id])).rows[0];
    // Who may: a reviewer or the owner. Every other answer stays where decisions are made.
    await expect(write.requestRework(t.db, S.viewer!, { workOrderId: p.id, kind: "edit", text: MINE }, NOW)).rejects.toThrow(Forbidden);
    await expect(write.requestRework(t.db, S.editor!, { workOrderId: p.id, kind: "edit", text: MINE }, NOW)).rejects.toThrow(Forbidden);
    for (const kind of ["approve", "reject", "rewrite", "angle"]) await expect(write.requestRework(t.db, S.owner!, { workOrderId: p.id, kind, note: "A reason." }, NOW), kind).rejects.toThrow(/Only a private draft/);
    await expect(write.requestRework(t.db, S.reviewer!, { workOrderId: p.id, kind: "edit", text: POST }, NOW)).rejects.toThrow(/as it stands/);
    // Wording that recruits sellers is refused before anything is queued, and the refusal is on record.
    await expect(write.requestRework(t.db, S.reviewer!, { workOrderId: p.id, kind: "edit", text: "Become a seller on Legiit and start freelancing today." }, NOW)).rejects.toThrow(RECRUITMENT_REFUSAL);
    expect((await t.su.query(`select count(*)::int n from ov.audit_log where action = 'edit.refused' and actor = $1`, [S.reviewer!.userId])).rows[0].n).toBe(1);
    expect((await t.su.query(`select count(*)::int n from ov.jobs where payload->>'workOrderId' = $1`, [p.id])).rows[0].n).toBe(0);

    const r = await write.requestRework(t.db, S.reviewer!, { workOrderId: p.id, kind: "edit", text: MINE, note: "plainer" }, NOW);
    expect(r).toMatchObject({ queued: true, key: `rework:${p.id}:${NOW.toISOString()}` });
    const asked = (await t.su.query(`select class, state, payload from ov.jobs where payload->>'workOrderId' = $1`, [p.id])).rows;
    expect(asked).toEqual([{ class: "rework", state: "queued", payload: { workOrderId: p.id, kind: "edit", note: "plainer", by: S.reviewer!.userId, text: MINE } }]);
    expect((await t.su.query(`select detail from ov.audit_log where action = 'rework.request' and subject = $1`, [p.id])).rows).toEqual([{ detail: { kind: "edit", key: r.key, waiting: p.itemId, note: "plainer" } }]);
    // The request changes nothing: the piece, its action and its entry are as they were.
    expect((await t.su.query(`select state, meta from ov.work_orders where id = $1`, [p.id])).rows[0]).toEqual(before);
    expect((await t.su.query(`select state from ov.actions where id = $1`, [p.actionId])).rows[0].state).toBe("pending_review");
    expect((await t.su.query(`select state, current_action_id from ov.decision_items where id = $1`, [p.itemId])).rows[0]).toEqual({ state: "waiting", current_action_id: p.actionId });

    // While the wording is being checked the text in the entry is about to be replaced: nobody decides on it, and one edit runs at a time.
    expect((await row(p.itemId)).piece).toMatchObject({ rewordable: true, checking: true });
    await expect(dashboardWrite.decide(t.db, S.owner!, { itemIds: [p.itemId], verdict: "approve" }, NOW)).rejects.toThrow(/being checked/);
    await expect(dashboardWrite.decide(t.db, S.owner!, { itemIds: [p.itemId], verdict: "reject", note: "no" }, NOW)).rejects.toThrow(/being checked/);
    await expect(write.requestRework(t.db, S.owner!, { workOrderId: p.id, kind: "edit", text: `${MINE} Again.` }, later(1))).rejects.toThrow(/still being checked/);
    expect((await t.su.query(`select state from ov.decision_items where id = $1`, [p.itemId])).rows[0].state).toBe("waiting");
    // The engine has the piece (rework.ts): still held, until the checked wording is in the entry.
    await settle(p.id);
    // The list reads the database's own clock, so the moment the engine took the piece is a real one here.
    const taken = new Date();
    const after = (minutes: number) => new Date(taken.getTime() + minutes * 60_000);
    await t.su.query(`update ov.work_orders set state = 'producing', meta = meta || $2 where id = $1`, [p.id, { editOf: { actionId: p.actionId, itemId: p.itemId, by: S.reviewer!.userId, at: taken.toISOString() } }]);
    expect((await row(p.itemId, S.reviewer!)).piece).toMatchObject({ rewordable: true, checking: true });
    await expect(dashboardWrite.decide(t.db, S.owner!, { itemIds: [p.itemId], verdict: "approve" }, after(5))).rejects.toThrow(/being checked/);
    await expect(write.requestRework(t.db, S.owner!, { workOrderId: p.id, kind: "edit", text: `${MINE} Again.` }, after(5))).rejects.toThrow(/still being checked/);
    // A check that never came back stops holding the entry after two hours: the earlier wording can be decided again.
    await t.su.query(`update ov.work_orders set meta = jsonb_set(meta, '{editOf,at}', to_jsonb($2::text)) where id = $1`, [p.id, after(-121).toISOString()]);
    expect((await row(p.itemId)).piece).toMatchObject({ rewordable: false, checking: false });
    await dashboardWrite.decide(t.db, S.owner!, { itemIds: [p.itemId], verdict: "reject", note: "not this one" }, taken);
    expect((await t.su.query(`select state from ov.decision_items where id = $1`, [p.itemId])).rows[0].state).not.toBe("waiting");
  });

  it("says in words why wording was not used, and keeps Edit to new posts and articles", async () => {
    const refused = await waiting({ title: "Vetting a Shopify developer", meta: { editRefused: { at: NOW.toISOString(), by: S.reviewer!.userId, defects: [{ code: "too_long", detail: "412 > 280 (x.post)" }, { code: "seller_classifier", detail: "it reads as recruiting freelancers or sellers" }] } } });
    expect((await row(refused.itemId)).piece).toMatchObject({
      rewordable: true, checking: false, title: "Vetting a Shopify developer", text: POST,
      refused: { at: NOW.toISOString(), reasons: ["It is too long: 412 characters where the limit is 280.", "It reads as inviting people to sell or freelance on Legiit. Overvoid never does that."] },
    });
    // A reply, a requested item, an email to a list: each keeps its approve and reject decisions only.
    const reply = await waiting({ actionKind: "reply", role: "responder" });
    expect((await row(reply.itemId)).piece).toMatchObject({ rewordable: false, checking: false });
    await expect(write.requestRework(t.db, S.owner!, { workOrderId: reply.id, kind: "edit", text: MINE }, NOW)).rejects.toThrow(/Only a new post or article can be reworded/);
    const letter = await waiting({ actionKind: "newsletter" });
    expect((await row(letter.itemId)).piece).toMatchObject({ rewordable: false });
    await expect(write.requestRework(t.db, S.owner!, { workOrderId: letter.id, kind: "edit", text: MINE }, NOW)).rejects.toThrow(/Only a new post or article can be reworded/);
    expect((await t.su.query(`select count(*)::int n from ov.jobs where payload->>'workOrderId' = any($1)`, [[reply.id, letter.id]])).rows[0].n).toBe(0);
    // An entry with no piece behind it (a purchase, a pitch built elsewhere) has nothing to reword.
    expect(dashboardRead.refusedReasons([{ code: "decided" }, { code: "not_checked", detail: "x" }, { code: "foreign_url", detail: "https://example.com" }])).toEqual(["The earlier wording was decided before yours was checked.", "Overvoid could not check it. Try again.", "It links somewhere other than the page planned for this piece (https://example.com)."]);
  });
});
