/**
 * Replies (OD-14). On any inbound reply: the outbound sequence stops at once and every unsent follow-up in it is
 * retired; the reply is classified by a tool-less classifier (the reply text is untrusted data); opt-outs and
 * complaints are suppressed immediately with no review; support, disputes and questions about selling on Legiit go
 * to staff with no marketing reply; otherwise a response is drafted and becomes a reply action, which the policy
 * engine holds for review A (and for rule C or a purchase approval when they apply). A quoted fee stops the
 * sequence, the neutral acknowledgement is held, and a purchase proposal opens. A held reply stays a reply.
 */
import type pg from "pg";
import type { Handler, JobCtx } from "../runner";
import { all, one } from "../../db/pool";
import { runRole, RoleRefused } from "../../roles/harness";
import { untrusted } from "../../roles/specs";
import { openException } from "../exceptions";
import { insertOpportunity } from "./discover";
import { createWorkOrders } from "./work-orders";
import { USABLE_CAPABILITY } from "./context";
import { recordFeeQuote } from "./paid";
import { loadChoices, numOrNull } from "../choices";
import type { DiscoveryItem } from "../../providers/types";
import type { FamilyId, OpportunityRow, WorkOrderDraft } from "../../families/types";
import type { ChannelId } from "../../core/types";
import { enqueue } from "../jobs";
import { evidenceClassOfEnv } from "../../core/types";

const FAMILY_BY_SEQUENCE: Record<string, FamilyId> = { cold_outreach: "15-outreach", pr: "16-digital-pr", partner: "17-partnerships", creator: "19-creators", podcast_pitch: "10-video-podcasts", event: "20-events", affiliate: "18-affiliate-existing-sellers" };
export const FAMILY_BY_CHANNEL: Partial<Record<ChannelId, FamilyId>> = { email: "14-email", forum: "12-community", reddit: "12-community", discord: "12-community" };

/** Stop every active sequence for this conversation or contact, and retire its unsent follow-ups. */
export async function stopSequences(c: pg.PoolClient, conversationId: string, contactId: string | null, reason: string, now: Date): Promise<number> {
  const seqs = await all(c, `update ov.sequences set state = 'stopped', stopped_reason = $3, stopped_at = $4, next_at = null where state = 'active' and (conversation_id = $1 or ($2::uuid is not null and contact_id = $2)) returning id`, [conversationId, contactId, reason, now]);
  if (!seqs.length) return 0;
  const ids = seqs.map((s) => s.id);
  await c.query(`update ov.actions set state = 'retired', state_reason = $2 where payload->>'sequenceId' = any($1) and kind = 'follow_up' and state in ('eligible', 'scheduled', 'deferred', 'pending_review')`, [ids, `sequence stopped: ${reason}`]);
  return seqs.length;
}

export interface InboundOutcome {
  messageId: string;
  conversationId: string;
  classification: string;
  suppressed: boolean;
  routedTo: string | null;
  workOrderId: string | null;
}

/** Handle one inbound reply end to end. Exported for the inbound poll and for provider webhooks. */
export async function handleInbound(ctx: JobCtx, input: { accountId: string; channel: ChannelId; item: DiscoveryItem; evidenceClass: string }): Promise<InboundOutcome | null> {
  const { deps } = ctx;
  const now = deps.clock.now();
  const it = input.item;
  const threadId = String(it.meta?.threadId ?? it.externalId);
  const address = String(it.meta?.from ?? it.author ?? "").toLowerCase() || null;

  // 1. Record the message and stop the sequence at once, before anything else can send.
  const rec = await ctx.tx("ov_app", async (c) => {
    // Read before: nothing happens again. Its address is filled in where an earlier reading did not keep it (D-118).
    if (await one(c, `update ov.inbound_messages set url = coalesce(url, $2) where external_id = $1 returning id`, [it.externalId, it.url || null])) return null;
    const contact = address ? await one(c, `select id, name from ov_contacts.contacts where lower(email) = $1 or lower(handle) = $1`, [address]) : null;
    const conv = await one(
      c,
      `insert into ov.conversations (channel, account_id, contact_id, handle, external_thread_id, last_inbound_at) values ($1,$2,$3,$4,$5,$6)
       on conflict (channel, external_thread_id) do update set last_inbound_at = excluded.last_inbound_at, contact_id = coalesce(ov.conversations.contact_id, excluded.contact_id) returning *`,
      [input.channel, input.accountId, contact?.id ?? null, address, threadId, now],
    );
    const msg = await one(c, `insert into ov.inbound_messages (conversation_id, external_id, received_at, body, evidence_class, url) values ($1,$2,$3,$4,$5,$6) on conflict (external_id) do nothing returning id`, [conv!.id, it.externalId, new Date(it.observedAt), it.text, input.evidenceClass, it.url || null]);
    if (!msg) return null; // already handled
    const stopped = await stopSequences(c, conv!.id, contact?.id ?? null, "reply received", now);
    const seq = await one(c, `select s.*, o.family as opp_family, o.products as opp_products, o.objective as opp_objective, o.meta->>'pageUrl' as opp_page_url from ov.sequences s left join ov.opportunities o on o.id = s.opportunity_id where s.conversation_id = $1 or ($2::uuid is not null and s.contact_id = $2) order by s.created_at desc limit 1`, [conv!.id, contact?.id ?? null]);
    const ourLast = await one(c, `select payload->>'text' as text, work_order_id from ov.actions where conversation_id = $1 and state in ('verified', 'submitted') order by created_at desc limit 1`, [conv!.id]);
    // A sender on a synced email list with no outreach sequence is answering an issue (family 14).
    const listMember = address && !seq ? await one(c, `select 1 from ov_contacts.list_members where email_norm = $1 and removed_at is null limit 1`, [address]) : null;
    return { conv: conv!, msgId: msg.id as string, contact, stopped, seq, ourLast, listMember: !!listMember };
  });
  if (!rec) return null;

  // 2. Classify. The reply is untrusted text: only the tool-less classifier reads it.
  let cls: any;
  try {
    const run = await runRole(deps, "reply_classifier", { reply: untrusted(it.text, `${input.channel}_reply`), ourLastMessage: rec.ourLast?.text ?? null, channel: input.channel }, { purpose: "live", jobId: ctx.job.id, usage: ctx.usage });
    cls = run.output;
  } catch (e) {
    if (e instanceof RoleRefused) {
      // The sequence is already stopped. Without a usable classifier the reply goes to staff as it is.
      await ctx.tx("ov_app", async (c) => {
        await c.query(`update ov.conversations set state = 'stopped', routed_to = 'staff' where id = $1`, [rec.conv.id]);
        await openException(c, { kind: "reply_unclassified", scope: `conversation:${rec.conv.id}`, summary: "A reply arrived while the reply classifier is not in live use; the sequence was stopped and the reply waits for staff.", tried: [rec.msgId], ifNoAnswer: "No reply is drafted; the conversation stays stopped.", smallestFix: "Configure a model provider; the private model check runs automatically." });
      });
      return { messageId: rec.msgId, conversationId: rec.conv.id, classification: "unclassified", suppressed: false, routedTo: "staff", workOrderId: null };
    }
    throw e;
  }

  return ctx.tx("ov_app", async (c) => {
    await c.query(`update ov.inbound_messages set classification = $2 where id = $1`, [rec.msgId, cls]);
    const out: InboundOutcome = { messageId: rec.msgId, conversationId: rec.conv.id, classification: cls.class, suppressed: false, routedTo: null, workOrderId: null };
    // A person pointing at a page ("it's live: <url>") is evidence to check now, not at the next scheduled reading:
    // each delivered outreach touch to them that tracks a placement is read again (the read itself checks the host).
    if (cls.class !== "opt_out" && cls.class !== "complaint" && /\bhttps?:\/\//i.test(it.text)) {
      const tracked = await all(
        c,
        `select a.id, a.channel, a.account_id from ov.actions a join ov.work_orders w on w.id = a.work_order_id
          where a.state = 'verified' and a.account_id = $1 and (a.conversation_id = $2 or ($3::text is not null and a.recipients @> $4::jsonb))
            and coalesce(w.measurement->'metrics', '[]'::jsonb) ? 'placement_found'
          order by a.verified_at desc limit 5`,
        [input.accountId, rec.conv.id, address, JSON.stringify([{ address }])],
      );
      for (const t of tracked) await enqueue(c, { key: `measure:${t.id}:inbound:${rec.msgId}`, class: "measure", payload: { actionId: t.id, channel: t.channel, accountId: t.account_id, trigger: rec.msgId }, dueAt: now, fairnessKey: `measure:${t.channel}` });
    }
    // 3. Opt-outs and complaints: suppressed now, no review, no reply.
    if (cls.class === "opt_out" || cls.class === "complaint") {
      if (address) await c.query(`insert into ov_contacts.suppressions (address, reason, source, at) values ($1, $2, $3, $4) on conflict (address) do nothing`, [address, cls.class === "opt_out" ? "opt_out" : "complaint", `${input.channel}:${it.externalId}`, now]);
      await c.query(`update ov.conversations set state = 'closed' where id = $1`, [rec.conv.id]);
      await c.query(`update ov.actions set state = 'retired', state_reason = 'recipient opted out' where conversation_id = $1 and state in ('eligible', 'scheduled', 'deferred', 'pending_review')`, [rec.conv.id]);
      out.suppressed = true;
      return out;
    }
    // 4. Support, disputes and selling questions go to staff as before. No marketing reply (OD-10 for selling questions).
    if (cls.class === "support" || cls.class === "dispute" || cls.class === "selling_question") {
      await c.query(`update ov.conversations set state = 'stopped', routed_to = 'support' where id = $1`, [rec.conv.id]);
      await openException(c, { kind: "support_routing", scope: `conversation:${rec.conv.id}`, summary: `${cls.class === "selling_question" ? "A question about selling on Legiit" : cls.class === "dispute" ? "A dispute" : "A support request"} arrived in a marketing conversation (${input.channel}). Routed to support; Overvoid sends no marketing reply.`, tried: [], ifNoAnswer: "The conversation stays with support; nothing is sent by Overvoid.", smallestFix: null });
      out.routedTo = "support";
      return out;
    }
    if (cls.class === "out_of_office" || cls.class === "not_interested") {
      await c.query(`update ov.conversations set state = 'stopped' where id = $1`, [rec.conv.id]);
      return out;
    }
    // 5. A quoted fee: a purchase proposal opens; the neutral acknowledgement is drafted and held like any reply.
    if (cls.class === "fee_quote" && cls.fee) {
      const hours = numOrNull(await loadChoices(c), "review.draft_expiry_hours", [`channel:${input.channel}`, "global"], now, deps.env.name === "production" ? "production" : "other");
      await recordFeeQuote(c, { channel: input.channel, accountId: input.accountId, conversationId: rec.conv.id, amountMinor: cls.fee.amountMinor, currency: cls.fee.currency.toUpperCase(), summary: cls.summary, messageId: rec.msgId ?? null, validUntil: new Date(now.getTime() + (hours ?? 0) * 3600_000), now });
    }
    // 6. Draft the response: an opportunity (intake gate) and a work order (work-order gate), produced by the responder.
    const family: FamilyId = (rec.seq?.opp_family as FamilyId) ?? FAMILY_BY_SEQUENCE[rec.seq?.kind ?? ""] ?? (rec.listMember ? "14-email" : undefined) ?? FAMILY_BY_CHANNEL[input.channel] ?? "09-organic-social";
    const workKind = cls.class === "request_item" ? "requested_item" : "reply";
    const replyOp = await replyOperation(c, deps, input.accountId, input.channel, workKind);
    if (!replyOp) {
      await openException(c, { kind: "capability", scope: `reply:${input.accountId}`, summary: `A reply on ${input.channel} needs a response, but no reply operation is granted and usable on this account.`, tried: [], ifNoAnswer: "The conversation stays stopped; nothing is sent.", smallestFix: "Grant a reply operation for this account." });
      return out;
    }
    const dedupe = `reply:${rec.conv.id}:${it.externalId}`;
    await insertOpportunity(c, {
      family, origin: "inbound", findingIds: [], products: (rec.seq?.opp_products ?? ["marketplace"]) as any, objective: (rec.seq?.opp_objective ?? "awareness") as any, audienceIntents: ["conversation_participants"], angle: cls.summary || `Reply to ${address ?? "a contact"}`,
      workKind, channel: input.channel, accountId: input.accountId, destinationUrl: null, mentionTarget: null, locale: null, deadline: null, nextCheckAt: now, ownerRole: "responder", dedupeKey: dedupe, components: {},
      meta: { conversationId: rec.conv.id, messageId: rec.msgId },
    }, input.evidenceClass);
    const opp = await one<OpportunityRow & { state: string }>(c, `update ov.opportunities set state = 'selected' where dedupe_key = $1 and state = 'detected' returning *`, [dedupe]);
    if (!opp) return out; // retired by the intake gate or already handled
    const draft: WorkOrderDraft = {
      channel: input.channel, accountId: input.accountId, operation: replyOp, form: workKind === "requested_item" ? "requested_item" : "reply", actionKind: workKind,
      audience: { intents: ["conversation_participants"], descriptors: [], sellerOnly: false }, destinationUrl: null, mentionTarget: null,
      measurement: { metrics: ["placement_found", "reply"], dependsOn: [] }, role: "responder",
      recipients: address ? [{ id: rec.contact?.id ?? address, address }] : [], conversationId: rec.conv.id, liveTarget: null,
      meta: { classification: cls, inReplyTo: it.externalId, threadId, requestedItem: cls.requestedItem ?? null, requestedTopic: cls.requestedTopic ?? null, proposesChris: cls.proposesChris === true, financial: cls.class === "fee_quote" && cls.fee ? { commits: false, description: `fee quoted: ${cls.fee.amountMinor} ${cls.fee.currency} (acknowledgement only)` } : undefined, counterpartName: rec.contact?.name ?? null, pageUrl: rec.seq?.opp_page_url ?? null, ourPitchSummary: (rec.ourLast?.text ?? "").slice(0, 600), decisionItemKey: `conversation:${rec.conv.id}` },
    };
    await createWorkOrders(c, opp, [draft], false, now);
    out.workOrderId = (await one(c, `select id from ov.work_orders where opportunity_id = $1 order by created_at desc limit 1`, [opp.id]))?.id ?? null;
    return out;
  });
}

async function replyOperation(c: pg.PoolClient, deps: JobCtx["deps"], accountId: string, channel: string, kind: "reply" | "requested_item"): Promise<string | null> {
  const ops = await all(c, `select op from ov.grants g cross join lateral unnest(g.operations) op join ov.capability_status s on s.operation = op and s.account_id = g.account_id where g.account_id = $1 and g.revoked_at is null and s.status = any($2)`, [accountId, USABLE_CAPABILITY]);
  for (const o of ops) {
    const spec = deps.providers.op(o.op)?.spec;
    if (spec && spec.channel === channel && !spec.isRead && spec.actionKinds.includes(kind)) return spec.id;
  }
  return null;
}

/** Inbound poll (schedule): every granted inbound read, every account. Webhooks call handleInbound directly. */
export const inboundPollHandler: Handler = async (ctx) => {
  const { deps } = ctx;
  const now = deps.clock.now();
  const rows = await ctx.tx("ov_app", (c) => all(c, `select g.account_id, a.external_id, a.channel, a.created_at as connected_at, op from ov.grants g join ov.accounts a on a.id = g.account_id cross join lateral unnest(g.operations) op join ov.capability_status s on s.operation = op and s.account_id = g.account_id where g.revoked_at is null and (g.expires_at is null or g.expires_at > $1) and s.status = any($2)`, [now, USABLE_CAPABILITY]));
  const evidenceClass = evidenceClassOfEnv(deps.env.name);
  const results: InboundOutcome[] = [];
  let history = 0;
  let notForUs = 0;
  for (const r of rows) {
    const reg = deps.providers.op(r.op);
    if (!reg?.adapter.read || reg.spec.readKind !== "inbound") continue;
    // What was written before the account was connected is history, not new work (D-102): a first read is asked to
    // start at the connection, and anything older that still comes back is neither stored nor classified.
    const connectedAt = new Date(r.connected_at);
    // Named anew when each message's own address began to be kept (D-118), so what was read before is read once more.
    const place = `inbound.place.${r.account_id}.${r.op}`;
    const cursorRow = await ctx.tx("ov_app", (c) => one(c, `select value from ov.settings where key = $1`, [place]));
    ctx.usage.providerCalls++;
    let res;
    try {
      res = await reg.adapter.read(deps.providerCtx, { operation: r.op, accountId: r.account_id, externalAccountId: r.external_id, cursor: cursorRow?.value ?? {}, params: { since: connectedAt.toISOString() } });
    } catch (e) {
      deps.log("inbound_read_failed", { op: r.op, error: (e as Error).message });
      continue;
    }
    for (const item of res.items as DiscoveryItem[]) {
      const written = Date.parse(item.observedAt);
      if (written > 0 && written < connectedAt.getTime()) {
        history++;
        continue;
      }
      // The network says who a post is said to (D-118): people talking to each other, a tag, a thank-you and Legiit's
      // own people are not replies to Legiit. Nothing is stored, classified or asked of anyone for them.
      if (item.meta?.forAccount === false) {
        notForUs++;
        continue;
      }
      const o = await handleInbound(ctx, { accountId: r.account_id, channel: reg.spec.channel, item, evidenceClass });
      if (o) results.push(o);
    }
    await ctx.tx("ov_app", (c) => c.query(`insert into ov.settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value`, [place, res.cursor]));
  }
  return { kind: "done", result: { handled: results.length, history, notForUs, byClass: results.reduce<Record<string, number>>((a, r) => ({ ...a, [r.classification]: (a[r.classification] ?? 0) + 1 }), {}) } };
};
