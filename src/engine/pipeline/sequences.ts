/**
 * Outreach sequences (OD-13, OD-14): a first cold pitch, then follow-ups only to people who have not replied.
 * Any reply stops the sequence at once (inbound.ts). How many follow-ups go and how far apart are operating choices
 * with a recorded basis; without a record the first pitch still goes and no follow-up is sent. A follow-up waits for
 * the previous touch to be verified as delivered: an unconfirmed message earns no follow-up.
 */
import type pg from "pg";
import type { Handler } from "../runner";
import { envClass } from "../deps";
import { all, one } from "../../db/pool";
import { loadChoices, numOrNull } from "../choices";
import type { OpportunityRow, WorkOrderDraft } from "../../families/types";
import { createWorkOrders } from "./work-orders";

const DAY = 86_400_000;
const IN_FLIGHT = ["eligible", "pending_review", "scheduled", "dispatching", "submitted", "uncertain", "deferred"];
const DELIVERED = ["verified", "delivered_not_public"];

type Choices = Awaited<ReturnType<typeof loadChoices>>;

function followUpChoices(choices: Choices, accountId: string | null, now: Date, env: "production" | "other"): { gapDays: number | null; max: number | null } {
  const scopes = accountId ? [`account:${accountId}`] : [];
  return { gapDays: numOrNull(choices, "outreach.follow_up_gap_days", scopes, now, env), max: numOrNull(choices, "outreach.follow_up_max", scopes, now, env) };
}

/**
 * Re-contact cooldown (OD-20, brief: "frequency caps, cooldowns and shared suppression"): a person already pitched is not
 * cold-pitched again while an earlier sequence to their address is open, or inside the recorded re-contact cooldown.
 * Without a recorded cooldown there is no basis for a second cold pitch, so an address is pitched once (as follow-ups
 * without a record: first pitch only). The address is matched across every account, since it is the same person.
 * Returns the reason the pitch is held back, or null when it may go.
 */
export async function recontactHold(
  c: pg.PoolClient,
  input: { recipients: Array<{ address?: string | null }>; accountId: string | null; choices: Choices; now: Date; env: "production" | "other" },
): Promise<string | null> {
  const addresses = input.recipients.map((r) => String(r.address ?? "").trim().toLowerCase()).filter((a) => a.includes("@"));
  if (!addresses.length) return null;
  const prior = await one(
    c,
    `select count(*) filter (where s.state = 'active')::int as open, max(s.created_at) as last
       from ov.sequences s join ov_contacts.contacts k on k.id = s.contact_id
      where lower(k.email) = any($1::text[])`,
    [addresses],
  );
  if (!prior?.last) return null;
  if (prior.open > 0) return "an earlier sequence to this address is still open";
  const days = numOrNull(input.choices, "cooldown.recontact_days", input.accountId ? [`account:${input.accountId}`] : [], input.now, input.env);
  if (days === null) return "already pitched once, and no re-contact cooldown is recorded";
  const until = new Date(new Date(prior.last).getTime() + days * DAY);
  return until > input.now ? `inside the re-contact cooldown until ${until.toISOString()}` : null;
}

/**
 * Open the sequence for a first pitch, before its action is created, so the action carries the sequence id.
 * The recipient becomes a contact (contact data lives in its own schema) so a reply from that address finds it.
 */
export async function openSequence(
  c: pg.PoolClient,
  input: { wo: any; recipients: Array<{ id: string; address: string; name?: string | null }>; sendAt: Date; choices: Choices; now: Date; env: "production" | "other"; pitch: string | null; subject: string | null },
): Promise<{ id: string; active: boolean }> {
  const { wo, now } = input;
  const r = input.recipients[0];
  let contactId: string | null = null;
  if (r?.address?.includes("@")) {
    const row = await one(
      c,
      `insert into ov_contacts.contacts (email, name, source, eligibility) values (lower($1), $2, $3, $4)
       on conflict (email) do update set name = coalesce(ov_contacts.contacts.name, excluded.name), eligibility = excluded.eligibility returning id`,
      [r.address, r.name ?? wo.meta?.contactName ?? null, String(wo.meta?.pageUrl ?? `work_order:${wo.id}`), { ...(wo.meta?.eligibility ?? { status: "unknown", reasons: ["no eligibility evaluation recorded"] }), checkedAt: now.toISOString() }],
    );
    contactId = row!.id;
  }
  const { gapDays, max } = followUpChoices(input.choices, wo.account_id, now, input.env);
  const active = gapDays !== null && max !== null && max >= 1;
  const seq = await one(
    c,
    `insert into ov.sequences (kind, contact_id, account_id, opportunity_id, family, state, step, next_at, stopped_reason, stopped_at, meta)
     values ($1, $2, $3, $4, $5, $6, 0, $7, $8, $9, $10) returning id`,
    [
      String(wo.meta?.sequenceKind ?? "cold_outreach"),
      contactId,
      wo.account_id,
      wo.opportunity_id,
      wo.family,
      active ? "active" : "completed",
      active ? new Date(input.sendAt.getTime() + gapDays! * DAY) : null,
      active ? null : "no recorded follow-up choice: first pitch only",
      active ? null : now,
      { workOrderId: wo.id, operation: wo.operation, channel: wo.channel, subject: input.subject, pitch: input.pitch, proposesChris: !!input.pitch, recipients: input.recipients },
    ],
  );
  return { id: seq!.id, active };
}

export const sequenceStepHandler: Handler = async (ctx) => {
  const { deps } = ctx;
  const now = deps.clock.now();
  const env = envClass(deps);
  const due = await ctx.tx("ov_app", (c) => all(c, `select id from ov.sequences where state = 'active' and next_at <= $1 order by next_at limit 200`, [now]));
  const out = { followUps: 0, completed: 0, stopped: 0, waiting: 0 };
  for (const { id } of due) {
    const r = await ctx.tx("ov_app", (c) => stepOne(c, id, now, env));
    out[r]++;
  }
  return { kind: "done", result: out };
};

async function stepOne(c: pg.PoolClient, id: string, now: Date, env: "production" | "other"): Promise<"followUps" | "completed" | "stopped" | "waiting"> {
  const s = await one(c, `select * from ov.sequences where id = $1 and state = 'active' and next_at <= $2 for update skip locked`, [id, now]);
  if (!s) return "waiting";
  const choices = await loadChoices(c);
  const { gapDays, max } = followUpChoices(choices, s.account_id, now, env);
  const finish = async (state: "completed" | "stopped", reason: string) => {
    await c.query(`update ov.sequences set state = $2, stopped_reason = $3, stopped_at = $4, next_at = null where id = $1`, [id, state, reason, now]);
    return state;
  };
  if (gapDays === null || max === null) return finish("completed", "follow-up choice no longer recorded");
  const touches = await all(c, `select id, state, verified_at, submitted_at, external_id, payload, work_order_id from ov.actions where payload->>'sequenceId' = $1 order by created_at`, [id]);
  const first = touches[0];
  if (!first) return finish("completed", "first message missing");
  if (!DELIVERED.includes(first.state) && !IN_FLIGHT.includes(first.state)) return finish("completed", `first message ${first.state}: no follow-up for an undelivered pitch`);
  // A reply that arrived since the first touch stops everything (inbound.ts normally did this already).
  if (s.contact_id) {
    const replied = await one(c, `select 1 from ov.conversations where contact_id = $1 and last_inbound_at >= $2`, [s.contact_id, first.submitted_at ?? s.created_at]);
    if (replied) return finish("stopped", "reply received");
    const supp = await one(c, `select 1 from ov_contacts.suppressions sp join ov_contacts.contacts ct on lower(ct.email) = sp.address where ct.id = $1`, [s.contact_id]);
    if (supp) return finish("stopped", "recipient suppressed");
  }
  // Wait while any touch or follow-up work order is still in flight.
  const producing = await one(c, `select 1 from ov.work_orders where meta->>'sequenceId' = $1 and state in ('queued', 'producing', 'repairing')`, [id]);
  if (producing || touches.some((t) => IN_FLIGHT.includes(t.state))) {
    await c.query(`update ov.sequences set next_at = $2 where id = $1`, [id, new Date(now.getTime() + Math.max(1, gapDays / 4) * DAY)]);
    return "waiting";
  }
  if (s.step >= max) return finish("completed", "follow-up limit reached without a reply");
  const lastDelivered = touches.filter((t) => DELIVERED.includes(t.state) && t.verified_at).map((t) => new Date(t.verified_at).getTime());
  if (!lastDelivered.length) return finish("completed", "no delivered touch to follow up");
  const dueAt = Math.max(...lastDelivered) + gapDays * DAY;
  if (dueAt > now.getTime()) {
    await c.query(`update ov.sequences set next_at = $2 where id = $1`, [id, new Date(dueAt)]);
    return "waiting";
  }
  const wo = await one(c, `select * from ov.work_orders where id = $1`, [first.work_order_id]);
  const opp = s.opportunity_id ? await one<OpportunityRow & { finding_ids: string[] }>(c, `select * from ov.opportunities where id = $1`, [s.opportunity_id]) : null;
  if (!wo || !opp) return finish("completed", "original work order or opportunity missing");
  const receipt = await one(c, `select evidence from ov.receipts where action_id = $1 and evidence ? 'threadId' order by observed_at desc limit 1`, [first.id]);
  const draft: WorkOrderDraft = {
    channel: wo.channel,
    accountId: wo.account_id,
    operation: wo.operation,
    form: "follow_up",
    actionKind: "follow_up",
    audience: wo.audience,
    destinationUrl: wo.destination_url,
    mentionTarget: wo.mention_target,
    measurement: wo.measurement,
    role: "copywriter",
    recipients: wo.meta?.recipients ?? [],
    variant: wo.variant ?? {},
    meta: {
      sequenceKind: s.kind,
      pageUrl: wo.meta?.pageUrl ?? null,
      sequenceId: id,
      followUpStep: s.step + 1,
      followUpOf: first.id,
      threadId: receipt?.evidence?.threadId ?? first.payload?.request?.threadId ?? null,
      inReplyTo: first.external_id,
      subject: s.meta?.subject ?? null,
      // Rule C: a follow-up keeps the approved pitch verbatim, so Chris's approval of that pitch and these
      // recipients covers it; any change to the pitch needs his fresh approval.
      pitch: s.meta?.pitch ?? null,
      proposesChris: !!s.meta?.pitch,
      // The recipient's evaluated rule travels with the follow-up so it carries the same required lines.
      eligibility: wo.meta?.eligibility ?? null,
    },
  };
  await createWorkOrders(c, opp, [draft], false, now);
  await c.query(`update ov.sequences set step = step + 1, next_at = $2 where id = $1`, [id, new Date(now.getTime() + gapDays * DAY)]);
  return "followUps";
}
