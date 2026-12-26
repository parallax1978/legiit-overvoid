/**
 * What a person does to teach Overvoid: answer a private draft (approve it, reject it, ask for a rewrite or another
 * angle, or write it themselves), keep a piece as an example, and keep standing preferences about writing.
 *
 * Every function checks the person's role first; the database checks it again (migration 0015). An answer to a draft
 * is one row in the job queue that the engine reads later; what is taught is a row of shared instructions that the
 * writer is given (src/engine/pipeline/brief-context.ts). Nothing here sends anything, makes an action, or changes
 * whether a private preview can be sent, and nothing taught can lift the seller rule: wording that recruits sellers
 * is refused here and is never shown to a model whoever stored it.
 */
import type pg from "pg";
import { z } from "zod";
import { findRecruitmentWording } from "../../core/policy/seller-rule";
import type { Db } from "../../db/pool";
import { all, one } from "../../db/pool";
import { requireRole, requireSession, webTx, type WebSession } from "../session";
import { EDITORIAL, exampleText, NOTE_LENGTH, PREFERENCE_LENGTH, REWORK_KINDS, waitingPiece, type TaughtKind } from "./teach";
import { InvalidInput, RECRUITMENT_REFUSAL } from "./write";

const NOT_ON_RECORD = "That piece is not on record.";
const NOT_A_DRAFT = "Only a private draft can be answered here. A piece that is going out is decided under Needs attention.";
const NOTHING_WRITTEN = "Nothing has been written yet, so there is nothing to judge.";
const BEING_WRITTEN = "A new version of this draft is being prepared. Answer it when it is here.";
/** What a person can reword while it waits for approval (src/engine/pipeline/rework.ts, REWORDABLE_KINDS). */
const REWORDABLE = ["original"];
const NOT_WAITING = "This piece is not waiting for approval, so its wording cannot be changed here.";
const NOT_REWORDABLE = "Only a new post or article can be reworded here. This one can be approved or rejected.";
const EDIT_BEING_CHECKED = "Your earlier wording is still being checked. Change it again when it shows here.";
/** What is asked for when someone wants another angle and names none. */
const ANY_OTHER_ANGLE = "Try a different angle from the one this draft took.";

const parse = <T>(schema: z.ZodType<T>, v: unknown): T => {
  const r = schema.safeParse(v);
  if (!r.success) throw new InvalidInput(r.error.issues.map((i) => i.message).join(" "));
  return r.data;
};

async function audit(c: pg.PoolClient, s: WebSession, action: string, subject: string, detail: unknown) {
  await c.query(`insert into ov.audit_log (actor, action, subject, detail) values ($1, $2, $3, $4)`, [s.userId, action, subject, detail ?? {}]);
}

/**
 * The seller rule for what is taught (OD-09, OD-10), as for shared instructions: a preference or an example worded as
 * recruitment is refused, and the refusal is recorded with the wording that triggered it, in its own transaction so
 * the record survives the refusal.
 */
async function refuseRecruitment(db: Db, s: WebSession, kind: "preference" | "example" | "edit", text: string): Promise<void> {
  const hits = findRecruitmentWording({ [kind]: text });
  if (!hits.length) return;
  await webTx(db, s, (c) => audit(c, s, `${kind}.refused`, "seller_rule", { reason: "seller recruitment", wording: hits.map((h) => h.match).slice(0, 5), text: text.slice(0, 500), via: s.via ?? "dashboard" }));
  throw new InvalidInput(RECRUITMENT_REFUSAL);
}

interface Piece {
  id: string;
  preview: boolean;
  channel: string;
  form: string | null;
  /** The piece as it stands; null when nothing has been written. */
  latest: { title: string | null; subject: string | null; text: string } | null;
}

async function pieceOf(c: pg.PoolClient, id: string): Promise<Piece | null> {
  const w = await one<any>(c, `select id, preview, channel, form from ov.work_orders where id = $1`, [id]);
  if (!w) return null;
  const v = await one<any>(c, `select v.content from ov.asset_versions v join ov.assets a on a.id = v.asset_id where a.work_order_id = $1 order by v.created_at desc, v.id desc limit 1`, [id]);
  const s = (x: unknown) => (typeof x === "string" && x.trim() ? x.trim() : null);
  const text = s(v?.content?.text) ?? s(v?.content?.body);
  return { id: String(w.id), preview: w.preview === true, channel: String(w.channel), form: (w.form as string | null) ?? null, latest: v && (text || s(v.content?.title)) ? { title: s(v.content?.title), subject: s(v.content?.subject), text: text ?? "" } : null };
}

/** One active example per piece: the same one again adds nothing, a different one takes the place of the earlier. */
async function storeExample(c: pg.PoolClient, s: WebSession, p: Piece, kind: "example_good" | "example_bad"): Promise<{ id: string; added: boolean }> {
  const text = exampleText(p.latest!);
  const before = await all<{ id: string; text: string; kind: string | null }>(c, `select id, text, structured->>'kind' as kind from ov.shared_instructions where scope = $1 and active and structured->'origin'->>'workOrderId' = $2`, [EDITORIAL, p.id]);
  const same = before.find((b) => b.kind === kind && b.text === text);
  if (same) return { id: String(same.id), added: false };
  for (const b of before) {
    await c.query(`update ov.shared_instructions set active = false where id = $1`, [b.id]);
    await audit(c, s, "instruction.deactivate", String(b.id), { scope: EDITORIAL, replacedBy: kind });
  }
  const r = await one<{ id: string }>(c, `insert into ov.shared_instructions (scope, text, structured, created_by) values ($1, $2, $3, $4) returning id`, [EDITORIAL, text, { kind, origin: { workOrderId: p.id, form: p.form, channel: p.channel } }, s.userId]);
  await audit(c, s, "instruction.add", String(r!.id), { scope: EDITORIAL, kind, workOrderId: p.id });
  return { id: String(r!.id), added: true };
}

const short = (max: number, what: string) => z.string({ error: `${what} is missing.` }).trim().max(max, `Keep it under ${max.toLocaleString("en-US")} characters: that is as much as Overvoid reads.`);
const ReworkInput = z.object({
  workOrderId: z.string().uuid(NOT_ON_RECORD),
  kind: z.enum(REWORK_KINDS, { error: "Choose what to do with this draft." }),
  note: short(NOTE_LENGTH, "The note").default(""),
  title: z.string().trim().max(300, "Keep the title under 300 characters.").optional(),
  text: z.string().trim().max(60_000, "Keep the text under 60,000 characters.").optional(),
  saveAs: z.enum(["example_good", "example_bad"]).optional(),
});

/**
 * Answer a private draft, or give new wording for a new post or article that waits for approval (D-104). One request
 * is one job for the engine, keyed by the piece and the moment it was asked, with the answer as the person gave it:
 * the engine records it on the piece and writes any new version. Nothing is touched here: a draft stays unsendable,
 * and a piece that waits keeps the version in its entry until the engine has checked the new wording.
 */
export async function requestRework(db: Db, s0: WebSession | null, input: unknown, now: Date): Promise<{ key: string; queued: boolean; example: string | null }> {
  const s = requireRole(requireSession(s0), ["reviewer"]);
  const v = parse(ReworkInput, input);
  // Keeping the piece as an example changes the standing instructions, which has its own role.
  if (v.saveAs) requireRole(s, ["instruction_editor"]);
  if (v.kind === "reject" && !v.note) throw new InvalidInput("Say what you dislike about it, so Overvoid knows what to avoid.");
  if (v.kind === "rewrite" && !v.note) throw new InvalidInput("Say what should change.");
  if (v.kind === "edit" && !v.text) throw new InvalidInput("The text is empty. Write the wording you want.");
  const p = await webTx(db, s, (c) => pieceOf(c, v.workOrderId));
  if (!p) throw new InvalidInput(NOT_ON_RECORD);
  // A piece that is going out keeps its approve and reject decisions where decisions are made. Its wording alone can
  // be changed here, while it waits for approval (D-104): the engine puts it back through every check with that
  // wording, and the checked version takes the earlier one's place in the same entry, still to be approved. Wording
  // that recruits freelancers or sellers is refused before anything is queued, and the refusal is on record.
  const going = !p.preview;
  if (going && v.kind !== "edit") throw new InvalidInput(NOT_A_DRAFT);
  if (going) await refuseRecruitment(db, s, "edit", [v.title ?? "", v.text!].join("\n"));
  if (!going) {
    if (!p.latest) throw new InvalidInput(NOTHING_WRITTEN);
    if (v.kind === "edit" && v.text === p.latest.text && (v.title ?? "") === (p.latest.title ?? "")) throw new InvalidInput("That is the text as it stands. Change the wording, or give another answer.");
    if (v.saveAs) await refuseRecruitment(db, s, "example", exampleText(p.latest!));
  }
  const saveAs = going ? undefined : v.saveAs;
  const payload = {
    workOrderId: p.id, kind: v.kind, note: v.kind === "angle" && !v.note ? ANY_OTHER_ANGLE : v.note, by: s.userId,
    ...(v.kind === "edit" ? { ...(v.title ? { title: v.title } : {}), text: v.text! } : {}),
    ...(saveAs ? { saveAs } : {}),
  };
  return webTx(db, s, async (c) => {
    // One answer at a time for a piece, so two copies of a request sent together are seen as the same request.
    await c.query(`select pg_advisory_xact_lock(hashtext($1))`, [`rework:${p.id}`]);
    // The same answer from the same person while the first is still waiting is that request, not a second one.
    const waiting = await one<{ key: string }>(c, `select key from ov.jobs where class = 'rework' and state in ('queued', 'running', 'deferred') and payload = $1::jsonb limit 1`, [JSON.stringify(payload)]);
    if (waiting) return { key: waiting.key, queued: false, example: null };
    let entry: string | null = null;
    if (going) {
      // One edit at a time, and only of a new post or article that waits in an entry now.
      const w = await waitingPiece(c, p.id);
      const asked = await one(c, `select 1 as x from ov.jobs j where j.class = 'rework' and j.state in ('queued', 'running', 'deferred') and j.payload->>'workOrderId' = $1 and j.payload->>'kind' = 'edit' limit 1`, [p.id]);
      if (asked || (w?.editing && ["queued", "producing", "checking", "repairing"].includes(w.state))) throw new InvalidInput(EDIT_BEING_CHECKED);
      if (!w?.itemId || w.state !== "scheduled") throw new InvalidInput(NOT_WAITING);
      if (!REWORDABLE.includes(w.actionKind) || w.role === "responder") throw new InvalidInput(NOT_REWORDABLE);
      if (v.text === w.text && (v.title ?? "") === w.title) throw new InvalidInput("That is the text as it stands. Change the wording, or approve it as it is.");
      entry = w.itemId;
    } else {
      // While a new version is on its way there is nothing to judge: an answer now would be about text nobody has read.
      const busy = await one(
        c,
        `select 1 as x from ov.work_orders w where w.id = $1 and (w.state in ('queued', 'producing', 'checking', 'repairing')
           or exists (select 1 from ov.jobs j where j.class = 'rework' and j.state in ('queued', 'running', 'deferred') and j.payload->>'workOrderId' = w.id::text and j.payload->>'kind' in ('rewrite', 'angle', 'edit')))`,
        [p.id],
      );
      if (busy) throw new InvalidInput(BEING_WRITTEN);
    }
    const key = `rework:${p.id}:${now.toISOString()}`;
    const r = await c.query(`insert into ov.jobs (key, class, payload, due_at) values ($1, 'rework', $2, $3) on conflict (key) do nothing`, [key, payload, now]);
    if (!r.rowCount) return { key, queued: false, example: null };
    const example = saveAs ? (await storeExample(c, s, p, saveAs)).id : null;
    await audit(c, s, "rework.request", p.id, { kind: v.kind, key, ...(entry ? { waiting: entry } : {}), note: payload.note.slice(0, 500), ...(saveAs ? { saveAs } : {}) });
    return { key, queued: true, example };
  });
}


const ExampleInput = z.object({ workOrderId: z.string().uuid(NOT_ON_RECORD), kind: z.enum(["example_good", "example_bad"], { error: "Choose what kind of example this is." }) });

/** Keep a piece, as it stands now, as an example of good work or of what to avoid. The piece itself is not changed. */
export async function saveExample(db: Db, s0: WebSession | null, input: unknown): Promise<{ id: string; added: boolean }> {
  const s = requireRole(requireSession(s0), ["instruction_editor"]);
  const v = parse(ExampleInput, input);
  const p = await webTx(db, s, (c) => pieceOf(c, v.workOrderId));
  if (!p) throw new InvalidInput(NOT_ON_RECORD);
  if (!p.latest) throw new InvalidInput("Nothing has been written yet, so there is nothing to keep as an example.");
  await refuseRecruitment(db, s, "example", exampleText(p.latest));
  return webTx(db, s, (c) => storeExample(c, s, p, v.kind));
}

const PreferenceInput = z.object({ text: short(PREFERENCE_LENGTH, "The preference").min(3, "Write the preference as a sentence.") });

/** A standing preference about writing, in a sentence. The same sentence already in force adds nothing. */
export async function addPreference(db: Db, s0: WebSession | null, input: unknown): Promise<{ id: string; added: boolean }> {
  const s = requireRole(requireSession(s0), ["instruction_editor"]);
  const v = parse(PreferenceInput, input);
  await refuseRecruitment(db, s, "preference", v.text);
  return webTx(db, s, async (c) => {
    const same = await one<{ id: string }>(c, `select id from ov.shared_instructions where scope = $1 and active and coalesce(structured->>'kind', 'preference') = 'preference' and lower(text) = lower($2) limit 1`, [EDITORIAL, v.text]);
    if (same) return { id: String(same.id), added: false };
    const r = await one<{ id: string }>(c, `insert into ov.shared_instructions (scope, text, structured, created_by) values ($1, $2, $3, $4) returning id`, [EDITORIAL, v.text, { kind: "preference" }, s.userId]);
    await audit(c, s, "instruction.add", String(r!.id), { scope: EDITORIAL, kind: "preference" });
    return { id: String(r!.id), added: true };
  });
}

/** Switch a preference or an example off, or back on. Nothing is deleted: what was taught, by whom and when stays on record. */
export async function setTaughtActive(db: Db, s0: WebSession | null, id: unknown, active: unknown): Promise<{ kind: TaughtKind; active: boolean }> {
  const s = requireRole(requireSession(s0), ["instruction_editor"]);
  const i = parse(z.string({ error: "Choose a preference or an example." }).uuid("That preference or example is not on record."), id);
  const on = parse(z.boolean({ error: "Say whether to switch it on or off." }), active);
  return webTx(db, s, async (c) => {
    const r = await one<{ kind: string | null }>(c, `update ov.shared_instructions set active = $2 where id = $1 and scope = $3 returning structured->>'kind' as kind`, [i, on, EDITORIAL]);
    if (!r) throw new InvalidInput("That preference or example is not on record.");
    await audit(c, s, on ? "instruction.activate" : "instruction.deactivate", i, { scope: EDITORIAL });
    return { kind: r.kind === "example_good" || r.kind === "example_bad" ? r.kind : "preference", active: on };
  });
}
