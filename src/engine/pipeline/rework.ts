/**
 * What a person decided about a piece of work: they approve it, turn it down, ask for it to be written again, ask for
 * another angle, or give their own wording (D-075).
 *
 * The dashboard asks by queueing one job (src/web/dashboard/teach-write.ts); this handler is the only place such a
 * request touches the piece. It records who asked for what and when on the work order (meta.feedback and
 * meta.verdict), which the brief of the next version reads (brief-context.ts), and puts the piece back through the
 * path every piece takes (produce.ts): the same brief, the same checks in code, the same factual and policy review,
 * the same seller-rule classifier and, for a rewrite by a model, the same editor. A person's own wording is kept as
 * they wrote it: no model rewrites it and no editor judges it, yet every check for facts, policy and the seller rule
 * reads it, and what they find blocks it like any other draft.
 *
 * Nothing here can send anything. Only private drafts are rewritten or ended (the database refuses an action for one,
 * migration 0049). For work that is not a private draft the request is recorded and the piece is left exactly as it
 * is, so an approval somebody gave still covers the text they read; that work keeps its own approve and decline
 * decisions (decisions.ts). A piece the seller rule ended stays ended whatever is asked: no request reopens it.
 *
 * One exception (D-104): a new post or article that waits for approval takes a person's own wording. The piece goes
 * back through the path every piece takes with that wording, and the checked version takes the earlier one's place in
 * the same waiting entry, where it still needs every approval the earlier one needed. The earlier wording stays in
 * the entry, undecidable, until then; wording the checks refuse changes nothing.
 */
import type { Handler } from "../runner";
import { one } from "../../db/pool";
import { enqueue } from "../jobs";
import { loadChoices, num } from "../choices";
import { envClass } from "../deps";
import { evidenceClassOfEnv } from "../../core/types";
import { queueRun } from "../../agents/store";

export const REWORK_KINDS = ["approve", "reject", "rewrite", "angle", "edit"] as const;
export type ReworkKind = (typeof REWORK_KINDS)[number];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/**
 * What a person can reword while it waits for approval: work a writer wrote from a brief. A reply, a requested item, a
 * pitch and its follow-ups, an issue to a list, a change to a published page and a paid proposal each carry more than
 * their wording (a conversation, named recipients, a live page, money) and keep approve and reject only.
 */
export const REWORDABLE_KINDS: readonly string[] = ["original"];
/** How many requests a piece keeps on its record (the brief reads the last five that ask for a change). */
const KEPT = 40;
/** A person's own wording: as long as the longest form Overvoid writes (an article), and its title as long as a subject line. */
const TEXT_MAX = 60_000;
const TITLE_MAX = 300;
/** Control characters other than a tab and a line break: never part of wording a person typed. */
const control = (ch: string): boolean => {
  const code = ch.charCodeAt(0);
  return code < 32 && code !== 9 && code !== 10;
};
const strip = (v: unknown): string => [...String(v ?? "").replace(/\r\n?/g, "\n")].filter((ch) => !control(ch)).join("");
const line = (v: unknown, max: number): string => strip(v).replace(/\s+/g, " ").trim().slice(0, max);
/** Wording keeps its line breaks and paragraphs; only control characters are removed. */
const wording = (v: unknown, max: number): string => strip(v).trim().slice(0, max);

/** Why a piece that ended cannot be written again, or null when it can. */
function closedFor(retired: unknown): string | null {
  const r = String(retired ?? "");
  if (/^seller[ -]/.test(r)) return "the seller rule ended this piece; no request reopens it";
  if (r.startsWith("evidence read again")) return "its source was read again and the opportunity was planned again from that reading";
  return null;
}

export const reworkHandler: Handler = async (ctx) => {
  const { deps } = ctx;
  const now = deps.clock.now();
  const p = (ctx.job.payload ?? {}) as Record<string, unknown>;
  const woId = String(p.workOrderId ?? "");
  const kind = String(p.kind ?? "") as ReworkKind;
  if (!UUID.test(woId) || !(REWORK_KINDS as readonly string[]).includes(kind)) return { kind: "done", result: { skipped: "not a request about a piece" } };
  const by = UUID.test(String(p.by ?? "")) ? String(p.by) : null;
  const note = line(p.note, 2000);
  const text = kind === "edit" ? wording(p.text, TEXT_MAX) : "";
  const title = kind === "edit" ? line(p.title, TITLE_MAX) : "";
  if (kind === "edit" && !text) return { kind: "done", result: { skipped: "an edit with no wording" } };

  const out = await ctx.tx("ov_app", async (c) => {
    const wo = await one(c, `select id, state, preview, channel, account_id, family, meta, action_kind, role from ov.work_orders where id = $1 for update`, [woId]);
    if (!wo) return { result: { skipped: "no such piece" } };
    const meta: Record<string, any> = wo.meta ?? {};
    const feedback: any[] = Array.isArray(meta.feedback) ? meta.feedback : [];
    // The same job run twice (a lease lost after its work was stored) records its request once.
    if (feedback.some((f) => f?.job === ctx.job.id)) return { result: { skipped: "already recorded" } };
    // A piece being written right now finishes first: its writer would otherwise store over this decision.
    if ((wo.preview || kind === "edit") && wo.state === "producing" && kind !== "approve") {
      const pulse = num(await loadChoices(c), "scheduler.pulse_interval_seconds", [], now, envClass(deps));
      return { waits: pulse };
    }
    const entry = { at: now.toISOString(), by, kind, note, job: ctx.job.id };
    const record = { feedback: [...feedback, entry].slice(-KEPT), verdict: { at: entry.at, by, kind } };
    const keep = async (why?: string) => {
      await c.query(`update ov.work_orders set meta = meta || $2, updated_at = $3 where id = $1`, [woId, JSON.stringify(record), now]);
      return { result: { recorded: kind, ...(why ? { unchanged: why } : {}) } };
    };

    // An approval says the person likes the piece as written. It is a record, and it sends nothing.
    if (kind === "approve") return keep();
    if (!wo.preview) {
      if (kind !== "edit") return keep("not a private draft: it keeps its own approve and decline decisions, and the text somebody approved is not changed");
      if (!REWORDABLE_KINDS.includes(String(wo.action_kind)) || wo.role === "responder") return keep("not a private draft, and only a new post or article is reworded while it waits for approval: this piece keeps its approve and reject decisions");
      if (wo.state !== "scheduled") return keep("not a private draft, and it is not waiting to go out: its wording stays as it is");
      // The entry it waits in, and the version waiting there. Only that version is reworded: one already approved,
      // rejected or replaced keeps the text somebody read.
      const held = await one<{ item_id: string; item_key: string; action_id: string }>(
        c,
        `select d.id as item_id, d.item_key, a.id as action_id from ov.decision_items d join ov.actions a on a.id = d.current_action_id
          where a.work_order_id = $1 and a.state = 'pending_review' and d.state = 'waiting' order by d.requested_at desc limit 1 for update of d`,
        [woId],
      );
      if (!held) return keep("not a private draft, and it is not waiting for approval: its wording stays as it is");
      const revision = Number(meta.revision ?? 1) + 1;
      const next = {
        ...record,
        revision,
        rework: { at: entry.at, by, kind, ...(note ? { note: note.slice(0, 800) } : {}) },
        personEdit: { title: title || null, text, by, at: entry.at },
        // What this wording is meant to replace, and the entry the checked version goes back to (produce.ts).
        editOf: { actionId: held.action_id, itemId: held.item_id, by, at: entry.at },
        decisionItemKey: held.item_key,
      };
      await c.query(`update ov.work_orders set state = 'queued', producing_job = null, meta = (meta - 'personEdit' - 'editOf' - 'editRefused') || $2, updated_at = $3 where id = $1`, [woId, JSON.stringify(next), now]);
      await enqueue(c, { key: `produce:${woId}:r${revision}`, class: "produce", payload: { workOrderId: woId, channel: wo.channel, accountId: wo.account_id, family: wo.family }, dueAt: now, fairnessKey: `produce:${wo.channel}` });
      return { result: { recorded: kind, revision, queued: true, entry: held.item_id } };
    }

    if (kind === "reject") {
      if (wo.state === "retired") return keep("it had already ended");
      const why = `turned down by a person${note ? `: ${note}` : ""}`.slice(0, 600);
      await c.query(`update ov.work_orders set state = 'retired', meta = (meta - 'personEdit') || $2, updated_at = $3 where id = $1`, [woId, JSON.stringify({ ...record, retired: why }), now]);
      return { result: { recorded: kind, retired: true } };
    }

    // Write it again, take another angle, or keep the person's own wording.
    const closed = wo.state === "retired" ? closedFor(meta.retired) : null;
    if (closed) return keep(closed);
    if (meta.agent && kind !== "edit") {
      const goal = `A person on the team read the ${meta.agent.form ?? wo.channel} "${meta.agent.title ?? ""}" (id ${woId}) and wants ${kind === "angle" ? "another angle" : "it written again"}.${note ? ` They said: "${note}"` : ""}\n\nRead it with past_work, do what they ask, make it better than it was, and save it with replaces set to ${woId}. If they said something every later piece should follow, record it with remember.`;
      await queueRun(c, { role: "worker", channel: meta.agent.channel ?? null, goal, why: "A person asked for it." }, now, evidenceClassOfEnv(deps.env.name));
      return keep();
    }
    const revision = Number(meta.revision ?? 1) + 1;
    const next = {
      ...record,
      revision,
      rework: { at: entry.at, by, kind, ...(note ? { note: note.slice(0, 800) } : {}) },
      ...(kind === "edit" ? { personEdit: { title: title || null, text, by, at: entry.at } } : {}),
    };
    // A piece not yet written (or waiting to be written again) takes the request into the writing already queued.
    const requeue = ["preview", "blocked", "retired"].includes(wo.state);
    await c.query(
      `update ov.work_orders set state = case when $4 then 'queued' else state end, producing_job = case when $4 then null else producing_job end,
              meta = (meta - 'retired' - 'editorRejected' - 'blocked' - 'personEdit') || $2, updated_at = $3 where id = $1`,
      [woId, JSON.stringify(next), now, requeue],
    );
    if (requeue) await enqueue(c, { key: `produce:${woId}:r${revision}`, class: "produce", payload: { workOrderId: woId, channel: wo.channel, accountId: wo.account_id, family: wo.family }, dueAt: now, fairnessKey: `produce:${wo.channel}` });
    return { result: { recorded: kind, revision, queued: requeue } };
  });
  if ("waits" in out) return { kind: "defer", dueAt: new Date(now.getTime() + Number(out.waits) * 1000), wake: "work_order", reason: "the piece is being written; the request is applied when that finishes" };
  return { kind: "done", result: out.result };
};
