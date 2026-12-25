/**
 * What a person can change about the strategy and its campaigns from the dashboard. The owner can ask for a fresh
 * strategy; a reviewer or the owner approves or declines a planned campaign. Neither writes a strategy, a plan or a
 * piece: the strategy job does that. Approving a campaign publishes nothing and lifts no review: every piece still
 * needs an account allowed to publish it and every approval that applies to it.
 *
 * Each function checks the person's role first; the database checks it again and lets the dashboard change nothing
 * about a campaign but its decision (migration 0053).
 */
import type pg from "pg";
import { z } from "zod";
import type { Db } from "../../db/pool";
import { one } from "../../db/pool";
import { requireOwner, requireRole, requireSession, webTx, type WebSession } from "../session";
import { InvalidInput } from "./write";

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

const Decision = z.object({
  key: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,79}$/, "not a campaign"),
  verdict: z.enum(["approve", "decline"]),
  note: z.string().trim().max(2000).optional(),
});

/**
 * A reviewer or the owner approves or declines a campaign whose plan is written. Only the decision is recorded: the
 * state, who decided, when and their note. A declined campaign is handed back to the engine once, which sets aside the
 * pieces that have not been written or acted on.
 */
export async function decideCampaign(db: Db, s0: WebSession | null, input: unknown, now: Date = new Date()): Promise<{ key: string; state: "approved" | "declined" }> {
  const s = requireRole(requireSession(s0), ["reviewer"]);
  const v = parse(Decision, input);
  const state = v.verdict === "approve" ? ("approved" as const) : ("declined" as const);
  return webTx(db, s, async (c) => {
    const k = await one<{ id: string; state: string }>(c, `select id, state from ov.campaigns where key = $1 for update`, [v.key]);
    if (!k) throw new InvalidInput("That campaign does not exist.");
    if (k.state === "proposed") throw new InvalidInput("This campaign is still being planned. It can be decided once its plan is written.");
    if (k.state !== "ready") throw new InvalidInput("This campaign has already been decided.");
    await c.query(`update ov.campaigns set state = $2, decided_by = $3, decided_at = $4, decision_note = $5, updated_at = $4 where id = $1`, [k.id, state, s.userId, now, v.note || null]);
    if (state === "declined") {
      await c.query(`insert into ov.jobs (key, class, payload, due_at) values ($1, 'campaign_plan', $2, $3) on conflict (key) do nothing`, [campaignClosedKey(k.id), { campaignId: k.id, closed: true }, now]);
    }
    await audit(c, s, `campaign.${state}`, v.key, v.note ? { note: v.note } : {});
    return { key: v.key, state };
  });
}
