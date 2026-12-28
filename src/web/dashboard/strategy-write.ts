/**
 * What a person can change about the plan (the strategy) and its campaigns from the dashboard (D-103).
 *
 * The owner approves or rejects a plan, changes its wording himself, leaves a proposed campaign out, and tells
 * Overvoid what to change (which asks for a rewritten plan: a paid model call). A reviewer or the owner runs a
 * campaign or leaves it out. Nobody here writes a plan or a piece: the strategy job does that. Approving a plan or a
 * campaign publishes nothing and lifts no review: every piece still needs an account allowed to publish it and every
 * approval that applies to it.
 *
 * Each function checks the person's role first; the database checks it again, lets the dashboard change nothing about
 * a campaign but its decision (migration 0053) and nothing about a plan but its decision, its wording and the
 * campaigns left out (migration 0063).
 */
import type pg from "pg";
import { z } from "zod";
import { findRecruitmentWording } from "../../core/policy/seller-rule";
import type { Db } from "../../db/pool";
import { all, one } from "../../db/pool";
import { requireOwner, requireRole, requireSession, webTx, type WebSession } from "../session";
import { choose } from "../../engine/pipeline/big-campaigns";
import { citedText, uncite, type CitedRefs } from "./cited";
import { addDirection, InvalidInput, RECRUITMENT_REFUSAL } from "./write";

const parse = <T>(schema: z.ZodType<T>, v: unknown): T => {
  const r = schema.safeParse(v);
  if (!r.success) throw new InvalidInput(r.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; "));
  return r.data;
};

async function audit(c: pg.PoolClient, s: WebSession, action: string, subject: string, detail: unknown) {
  await c.query(`insert into ov.audit_log (actor, action, subject, detail) values ($1, $2, $3, $4)`, [s.userId, action, subject, detail ?? {}]);
}

// Every export of this module is a write that takes the signed-in person first (tests/db/strategy-write.test.ts).
/** The key of the job the owner's request becomes: one a minute, so a second press in the same minute adds nothing. */
const ownerStrategyKey = (now: Date): string => `strategy:owner:${now.toISOString().slice(0, 16)}`;
/** The key of the job that tells the engine a campaign was declined: one per campaign, ever. */
const campaignClosedKey = (campaignId: string): string => `campaign_plan:closed:${campaignId}`;

/**
 * The owner asks for a fresh strategy now. This queues the strategy job with the trigger "owner"; the job decides what
 * it can write from the records and stores a new version or says why it did not.
 */
export async function refreshStrategy(db: Db, s0: WebSession | null, _input: unknown, now: Date = new Date()): Promise<{ key: string; queued: boolean }> {
  const s = requireOwner(requireSession(s0));
  return webTx(db, s, async (c) => {
    const key = ownerStrategyKey(now);
    const r = await c.query(`insert into ov.jobs (key, class, payload, due_at) values ($1, 'strategy', $2, $3) on conflict (key) do nothing`, [key, { trigger: "owner" }, now]);
    const queued = (r.rowCount ?? 0) > 0;
    if (queued) await audit(c, s, "strategy.refresh_requested", key, {});
    return { key, queued };
  });
}

const KEY = /^[a-z0-9][a-z0-9_-]{0,79}$/;
const Decision = z.object({
  key: z.string().regex(KEY, "not a campaign"),
  verdict: z.enum(["approve", "decline"]),
  note: z.string().trim().max(2000).optional(),
});

const closeCampaign = (c: pg.PoolClient, id: string, now: Date) =>
  c.query(`insert into ov.jobs (key, class, payload, due_at) values ($1, 'campaign_plan', $2, $3) on conflict (key) do nothing`, [campaignClosedKey(id), { campaignId: id, closed: true }, now]);
/** The job that sets an approved plan in motion (src/engine/pipeline/strategy.ts, applyApproved). It calls no model. */
const applyPlan = (c: pg.PoolClient, planId: string, now: Date) =>
  c.query(`insert into ov.jobs (key, class, payload, due_at) values ($1, 'strategy', $2, $3) on conflict (key) do nothing`, [`strategy:apply:${planId}:${now.toISOString()}`, { apply: planId }, now]);

/**
 * A reviewer or the owner runs a campaign or leaves it out. Only the decision is recorded: the state, who decided,
 * when and their note.
 *
 * Run it: a campaign whose pieces are written is approved now. One still being prepared is marked to run, and starts
 * by itself when its pieces are written, with no second decision. Leave it out: at any point before or after, the
 * campaign is declined and handed back to the engine once, which retires the pieces that have not been sent. A piece
 * that already went out keeps its record.
 */
export async function decideCampaign(db: Db, s0: WebSession | null, input: unknown, now: Date = new Date()): Promise<{ key: string; state: "approved" | "declined" | "proposed" }> {
  const s = requireRole(requireSession(s0), ["reviewer"]);
  const v = parse(Decision, input);
  return webTx(db, s, async (c) => {
    const k = await one<{ id: string; state: string; decided_at: Date | null }>(c, `select id, state, decided_at from ov.campaigns where key = $1 for update`, [v.key]);
    if (!k) throw new InvalidInput("That campaign does not exist.");
    if (v.verdict === "decline") {
      if (!["proposed", "ready", "approved"].includes(k.state)) throw new InvalidInput("This campaign is already left out.");
      await c.query(`update ov.campaigns set state = 'declined', decided_by = $2, decided_at = $3, decision_note = $4, updated_at = $3 where id = $1`, [k.id, s.userId, now, v.note || null]);
      await closeCampaign(c, k.id, now);
      await audit(c, s, "campaign.declined", v.key, { was: k.state, ...(v.note ? { note: v.note } : {}) });
      return { key: v.key, state: "declined" as const };
    }
    if (k.state === "approved" || (k.state === "proposed" && k.decided_at)) throw new InvalidInput("This campaign is already set to run.");
    if (k.state !== "ready" && k.state !== "proposed") throw new InvalidInput("This campaign was left out. Tell Overvoid what you want on the Strategy page to get it planned again.");
    const state = k.state === "ready" ? ("approved" as const) : ("proposed" as const);
    await c.query(`update ov.campaigns set state = $2, decided_by = $3, decided_at = $4, decision_note = $5, updated_at = $4 where id = $1`, [k.id, state, s.userId, now, v.note || null]);
    await audit(c, s, state === "approved" ? "campaign.approved" : "campaign.approved_ahead", v.key, v.note ? { note: v.note } : {});
    return { key: v.key, state };
  });
}

/** The owner, or a reviewer for him, picks the week's big campaign: all of it is built from the next few minutes on (D-123). */
export async function pickCampaign(db: Db, s0: WebSession | null, input: unknown, now: Date = new Date()): Promise<{ key: string; title: string }> {
  const s = requireRole(requireSession(s0), ["reviewer"]);
  const v = parse(z.object({ key: z.string().min(1).max(120) }), input);
  return webTx(db, s, async (c) => {
    if (!(await choose(c, v.key, s.userId, now))) throw new InvalidInput("That campaign is not waiting for a pick.");
    const k = await one<{ title: string }>(c, `select title from ov.big_campaigns where key = $1`, [v.key]);
    await audit(c, s, "big_campaign.chosen", v.key, {});
    return { key: v.key, title: k!.title };
  });
}

type PlanRow = { id: string; version: number; state: string; decided_by: string | null; body: Record<string, any>; inputs: Record<string, any> | null; left_out: string[] | null };
const planRow = (c: pg.PoolClient, version: number) => one<PlanRow>(c, `select id, version, state, decided_by, body, inputs, left_out from ov.strategies where version = $1 for update`, [version]);
const planInUse = (c: pg.PoolClient) => one<{ id: string; version: number }>(c, `select id, version from ov.strategies where state = 'approved' order by version desc limit 1`);
const NO_PLAN = "That plan does not exist.";

const PlanDecision = z.object({ version: z.coerce.number().int().positive(), verdict: z.enum(["approve", "reject"]), note: z.string().trim().max(2000).optional() });

/**
 * The owner approves or rejects a plan.
 *
 * Approve: a waiting plan becomes the plan in use. A plan already in use that nobody approved (written before plans
 * waited) takes his approval the same way. Its campaigns that exist and are undecided are approved with it, the ones
 * he left out are not prepared, and one job sets the rest in motion (tasks for people, the campaigns still to prepare,
 * its research questions). No model is called.
 *
 * Reject: a waiting plan is turned down and the plan in use stays as it is. Rejecting the plan in use takes it out of
 * use: Overvoid falls back to the plan approved before it, or works with none, and that plan's campaigns that are not
 * running yet are left out. A running campaign is not touched; it has its own button. Nothing is rewritten by
 * itself: a rewrite is a paid call the owner asks for (tellOvervoid).
 */
export async function decidePlan(db: Db, s0: WebSession | null, input: unknown, now: Date = new Date()): Promise<{ version: number; state: "approved" | "rejected"; campaigns: number }> {
  const s = requireOwner(requireSession(s0));
  const v = parse(PlanDecision, input);
  return webTx(db, s, async (c) => {
    const p = await planRow(c, v.version);
    if (!p) throw new InvalidInput(NO_PLAN);
    const inUse = await planInUse(c);
    const isInUse = inUse?.id === p.id;
    if (v.verdict === "approve") {
      if (p.state === "approved" && (!isInUse || p.decided_by)) throw new InvalidInput(isInUse ? "You already approved this plan." : "A newer plan is in use. This one can no longer be approved.");
      if (p.state === "rejected") throw new InvalidInput("This plan was rejected. Tell Overvoid what to change to get a new one.");
      if (p.state === "replaced") throw new InvalidInput("A newer plan took this one's place before it was decided. Decide on the newest one.");
      await c.query(`update ov.strategies set state = 'approved', decided_by = $2, decided_at = $3, decision_note = $4 where id = $1`, [p.id, s.userId, now, v.note || null]);
      // Approving the plan approves its campaigns that were not left out: a written one runs now, one still being
      // prepared runs when its pieces are written.
      const ks = await c.query(
        `update ov.campaigns set state = case when state = 'ready' then 'approved' else state end, decided_by = $2, decided_at = $3, updated_at = $3
          where strategy_id = $1 and state in ('proposed', 'ready') and decided_at is null`,
        [p.id, s.userId, now],
      );
      await applyPlan(c, p.id, now);
      await audit(c, s, "plan.approved", String(p.version), { campaigns: ks.rowCount ?? 0, leftOut: p.left_out ?? [], ...(v.note ? { note: v.note } : {}) });
      return { version: Number(p.version), state: "approved" as const, campaigns: ks.rowCount ?? 0 };
    }
    if (p.state !== "waiting" && !(p.state === "approved" && isInUse)) throw new InvalidInput(p.state === "rejected" ? "This plan is already rejected." : "This plan is not waiting and is not the one in use, so there is nothing to reject.");
    await c.query(`update ov.strategies set state = 'rejected', decided_by = $2, decided_at = $3, decision_note = $4 where id = $1`, [p.id, s.userId, now, v.note || null]);
    const ks = await all<{ id: string }>(
      c,
      `update ov.campaigns set state = 'declined', decided_by = $2, decided_at = $3, decision_note = 'Left out when its plan was rejected.', updated_at = $3
        where strategy_id = $1 and state in ('proposed', 'ready') returning id`,
      [p.id, s.userId, now],
    );
    for (const k of ks) await closeCampaign(c, k.id, now);
    if (isInUse) {
      // The searches follow the plan in use: the plan approved before this one, or none.
      const next = await planInUse(c);
      if (next) await applyPlan(c, next.id, now);
      await c.query(`insert into ov.jobs (key, class, payload, due_at) values ($1, 'sources_sync', $2, $3) on conflict (key) do nothing`, [`sources_sync:plan-rejected:${p.version}`, { reason: "strategy" }, now]);
    }
    await audit(c, s, "plan.rejected", String(p.version), { wasInUse: isInUse, campaigns: ks.length, ...(v.note ? { note: v.note } : {}) });
    return { version: Number(p.version), state: "rejected" as const, campaigns: ks.length };
  });
}

const LeaveOut = z.object({ version: z.coerce.number().int().positive(), key: z.string().regex(KEY, "not a campaign"), out: z.boolean() });

/**
 * The owner leaves out a campaign a plan proposes, or puts it back, before that campaign exists. On a waiting plan
 * this is part of what he approves. On the plan in use, putting one back has it prepared now. A campaign that already
 * exists is decided with decideCampaign.
 */
export async function leaveCampaignOut(db: Db, s0: WebSession | null, input: unknown, now: Date = new Date()): Promise<{ key: string; out: boolean; starts: boolean }> {
  const s = requireOwner(requireSession(s0));
  const v = parse(LeaveOut, input);
  return webTx(db, s, async (c) => {
    const p = await planRow(c, v.version);
    if (!p) throw new InvalidInput(NO_PLAN);
    const isInUse = (await planInUse(c))?.id === p.id;
    if (p.state !== "waiting" && !isInUse) throw new InvalidInput("Only a plan that waits for you, or the plan in use, can be changed.");
    if (!(Array.isArray(p.body?.campaigns) ? p.body.campaigns : []).some((k: any) => k?.key === v.key)) throw new InvalidInput("This plan does not propose that campaign.");
    if (await one(c, `select 1 as x from ov.campaigns where key = $1`, [v.key])) throw new InvalidInput("This campaign already exists. Use its own buttons.");
    const was = new Set(p.left_out ?? []);
    if (was.has(v.key) === v.out) return { key: v.key, out: v.out, starts: false };
    if (v.out) was.add(v.key);
    else was.delete(v.key);
    await c.query(`update ov.strategies set left_out = $2 where id = $1`, [p.id, [...was]]);
    const starts = isInUse && !v.out;
    if (starts) await applyPlan(c, p.id, now);
    await audit(c, s, v.out ? "plan.campaign_left_out" : "plan.campaign_put_back", String(p.version), { key: v.key });
    return { key: v.key, out: v.out, starts };
  });
}

/** What of a plan's wording a person can change, with the longest each may be (the limits the model is held to, src/roles/specs.ts). */
const EDITABLE: Record<string, Record<string, number>> = {
  positioning: { statement: 600 },
  audiences: { who: 400, problem: 600, motivation: 400 },
  themes: { title: 200, insight: 700, why: 600 },
  campaigns: { title: 200, whyNow: 700 },
};
const SUMMARY_MAX = 1400;
const THEME_STATUS = ["pursue", "watch", "drop"];
const FIELD = /^(positioning|audiences|themes|campaigns)\.(\d{1,2})\.([A-Za-z]+)$/;
/** As a browser sends a text box: line ends made the same, the ends trimmed. */
const typed = (v: unknown): string => String(v ?? "").replace(/\r\n?/g, "\n").trim();

const EditInput = z.object({ version: z.coerce.number().int().positive(), fields: z.record(z.string().max(60), z.string().max(4000)) });

/**
 * The owner changes a plan's wording himself: the summary, a positioning statement, who an audience is and what they
 * want, a theme (and whether it is pursued, watched or dropped), and a campaign not yet prepared. No model is called.
 *
 * The screen shows the wording in a reader's words ("statement 7"); a field sent back as it was shown is left as
 * stored, and a changed one has those words turned back into what they cite. What the plan was written from, its ids
 * and what it cites stay as they are. Wording that recruits freelancers or sellers is refused: the seller rule is not
 * a setting. The model's own wording is kept from the first change.
 */
export async function editPlan(db: Db, s0: WebSession | null, input: unknown, now: Date = new Date()): Promise<{ version: number; changed: string[] }> {
  const s = requireOwner(requireSession(s0));
  const v = parse(EditInput, input);
  const out = await webTx(db, s, async (c) => {
    const p = await planRow(c, v.version);
    if (!p) throw new InvalidInput(NO_PLAN);
    if (p.state !== "waiting" && (await planInUse(c))?.id !== p.id) throw new InvalidInput("Only a plan that waits for you, or the plan in use, can be changed.");
    const refs: CitedRefs = { evidence: p.inputs?.evidence ?? [], search: p.inputs?.search ?? [], facts: p.inputs?.facts ?? [] };
    const body = structuredClone(p.body) as Record<string, any>;
    const started = new Set((await all<{ key: string }>(c, `select key from ov.campaigns where strategy_id = $1`, [p.id])).map((k) => k.key));
    const changed: string[] = [];
    const wording: string[] = [];
    const put = (name: string, holder: Record<string, any>, field: string, value: string, max: number, required: boolean) => {
      const was = String(holder[field] ?? "");
      if (value === typed(citedText(was, refs)) || value === typed(was)) return;
      if (required && !value) throw new InvalidInput("A field you emptied cannot be left empty. Put some wording in it, or leave it as it was.");
      const next = uncite(value, refs);
      if (next.length > max) throw new InvalidInput(`One of the fields is too long: at most ${max} characters, and it has ${next.length}.`);
      holder[field] = next;
      changed.push(name);
      wording.push(next);
    };
    for (const [name, raw] of Object.entries(v.fields)) {
      const value = typed(raw);
      if (name === "summary") {
        put(name, body, "summary", value, SUMMARY_MAX, true);
        continue;
      }
      const m = FIELD.exec(name);
      const list = m ? body[m[1]!] : null;
      const item = m && Array.isArray(list) ? list[Number(m[2])] : null;
      if (!m || !item || typeof item !== "object") throw new InvalidInput("That is not a part of this plan that can be changed.");
      if (m[1] === "themes" && m[3] === "status") {
        if (!THEME_STATUS.includes(value)) throw new InvalidInput("A theme is pursued, watched or dropped.");
        if (item.status !== value) {
          item.status = value;
          changed.push(name);
        }
        continue;
      }
      const max = EDITABLE[m[1]!]?.[m[3]!];
      if (!max) throw new InvalidInput("That is not a part of this plan that can be changed.");
      if (m[1] === "campaigns" && started.has(String(item.key))) {
        if (value !== typed(citedText(String(item[m[3]!] ?? ""), refs))) throw new InvalidInput("That campaign is already being prepared, so its title and reason stay as they are.");
        continue;
      }
      put(name, item, m[3]!, value, max, m[3] === "title" || m[3] === "statement" || m[3] === "who");
    }
    if (!changed.length) throw new InvalidInput("Nothing was changed.");
    const hits = findRecruitmentWording({ plan: wording.join("\n") });
    if (hits.length) return { refused: hits.map((h) => h.match).slice(0, 5), text: wording.join("\n").slice(0, 500) };
    await c.query(`update ov.strategies set body = $2, original_body = coalesce(original_body, body), edited_by = $3, edited_at = $4 where id = $1`, [p.id, JSON.stringify(body), s.userId, now]);
    await audit(c, s, "plan.edited", String(p.version), { fields: changed });
    return { version: Number(p.version), changed };
  });
  if ("refused" in out) {
    await webTx(db, s, (c) => audit(c, s, "plan.edit_refused", "seller_rule", { reason: "seller recruitment", wording: out.refused, text: out.text }));
    throw new InvalidInput(RECRUITMENT_REFUSAL);
  }
  return out;
}

/**
 * "Tell Overvoid what to change": the words are recorded as a direction, which every later plan is written under
 * until it is withdrawn, and the owner's request for a rewritten plan is queued now (one paid model call). A person
 * who may write shared instructions and is not the owner records the direction only; the plan takes it up the next
 * time it is written. A direction that recruits freelancers or sellers is refused (addDirection).
 */
export async function tellOvervoid(db: Db, s0: WebSession | null, input: unknown, now: Date = new Date()): Promise<{ direction: string; asked: boolean; queued: boolean }> {
  const s = requireSession(s0);
  const text = parse(z.string().trim().min(1, "Say what should change.").max(4000), (input as { text?: unknown } | null)?.text);
  const direction = await addDirection(db, s, text);
  if (!s.isOwner) return { direction, asked: false, queued: false };
  const r = await refreshStrategy(db, s, {}, now);
  return { direction, asked: true, queued: r.queued };
}
