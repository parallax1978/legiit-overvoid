/**
 * "Decisions waiting": one entry per item, requested once. A newer draft replaces the older one in the same entry.
 * Each requirement is tracked separately; a decision covers only the scopes it names, by deciders with authority.
 */
import type pg from "pg";
import { all, one } from "../db/pool";
import { evaluateRequirements, ruleCChanges, scopeFor, scopeHash, type ActionForPolicy, type ApprovalScope, type Decision, type RuleCChange } from "../core/policy/approvals";
import type { RequirementKind, Role } from "../core/types";
import { policyActionFor, type ActionRow } from "./action-model";
import { sitePreview } from "../site/preview";
import { occurrences, outgoingText, recordedItems } from "./requested-items";

/** A decision was made on a draft that has since been replaced in the same entry. */
export class StaleDraft extends Error {
  readonly code = "stale_draft";
}

export function itemKeyFor(a: ActionRow): string {
  if (a.payload?.decisionItemKey) return String(a.payload.decisionItemKey);
  if (a.conversation_id) return `conversation:${a.conversation_id}`;
  if (a.live_target?.assetId) return `live:${a.live_target.assetId}`;
  return `action:${a.action_key}`;
}

/** Put an action on hold: ensure its entry (once), record each requirement with its exact scope. */
export async function holdForReview(c: pg.PoolClient, a: ActionRow, kinds: RequirementKind[], now: Date, expiresAt: Date | null): Promise<{ itemId: string; newRequest: boolean }> {
  const key = itemKeyFor(a);
  const pa = await policyActionFor(c, a);
  // A change to Overvoid's own site shows the live state the approval binds to and the exact state it produces.
  const site = await sitePreview(c, a);
  // A requested item is shown whole, as recorded with this version, with how often it is in the message that will be sent.
  const av = a.asset_version_id ? await one(c, `select inputs from ov.asset_versions where id = $1`, [a.asset_version_id]) : null;
  const sent = outgoingText(a.payload);
  const items = recordedItems(av?.inputs).map((x) => ({ ...x, inMessage: occurrences(sent, x.body) }));
  // The reviewer reads the message as it will be sent: the body and subject line the provider is given.
  // A pitch proposing Chris shows what it changes against the message he approved (rule C): new text anywhere in the
  // body, a changed subject or quoted pitch, an added recipient, another account or other attachments.
  const changes = kinds.includes("rule_c") ? await pitchChanges(c, a, pa) : [];
  const preview = { text: pa.body ?? a.payload?.text ?? "", title: a.payload?.title ?? null, subject: pa.subject ?? null, before: a.payload?.before ?? null, after: a.payload?.after ?? null, recipients: a.recipients, attachments: a.attachments, channel: a.channel, account: a.account_id, requirements: kinds, ...(site ? { site } : {}), ...(items.length ? { items } : {}), ...(changes.length ? { ruleCChanges: changes } : {}) };
  const existing = await one(c, `select * from ov.decision_items where item_key = $1 and state = 'waiting' for update`, [key]);
  let itemId: string;
  let newRequest = false;
  if (existing) {
    itemId = existing.id;
    if (existing.current_action_id && existing.current_action_id !== a.id) {
      // A newer draft replaces the older one in the same entry; the older action is voided. No second request.
      await c.query(`update ov.actions set state = 'voided', state_reason = 'superseded by a newer draft' where id = $1 and state in ('pending_review', 'eligible', 'scheduled', 'deferred')`, [existing.current_action_id]);
    }
    await c.query(`update ov.decision_items set current_action_id = $2, preview = $3, summary = $4 where id = $1`, [itemId, a.id, preview, summarize(a, kinds)]);
  } else {
    const row = await one(
      c,
      `insert into ov.decision_items (item_key, title, summary, preview, current_action_id, requested_at, expires_at) values ($1, $2, $3, $4, $5, $6, $7) returning id`,
      [key, titleFor(a, kinds), summarize(a, kinds), preview, a.id, now, expiresAt],
    );
    itemId = row.id;
    newRequest = true;
  }
  for (const k of kinds) {
    const s = scopeFor(k, pa);
    await c.query(
      `insert into ov.action_requirements (action_id, kind, scope, scope_hash, state, updated_at) values ($1, $2, $3, $4, 'open', $5)
       on conflict (action_id, kind) do update set scope = excluded.scope, scope_hash = excluded.scope_hash,
         state = case when ov.action_requirements.scope_hash = excluded.scope_hash then ov.action_requirements.state else 'open' end, updated_at = excluded.updated_at`,
      [a.id, k, s, scopeHash(s), now],
    );
  }
  await c.query(`update ov.actions set state = 'pending_review', decision_item_id = $2, wake_at = null, requirement_kinds = (select array(select distinct unnest(requirement_kinds || $3::text[]))) where id = $1`, [a.id, itemId, kinds]);
  return { itemId, newRequest };
}

/**
 * What a message proposing Chris changes against the message he approved: the first pitch of its sequence (what he
 * approved and what was sent), read from the records. A first pitch, or a message outside a sequence, is compared with
 * the pitch it records: every line beyond the parts rule C lets stand is listed.
 */
async function pitchChanges(c: pg.PoolClient, a: ActionRow, pa: ActionForPolicy): Promise<RuleCChange[]> {
  const seqId = typeof a.payload?.sequenceId === "string" ? a.payload.sequenceId : null;
  const firstRow = seqId ? await one<ActionRow>(c, `select x.* from ov.sequences s join ov.actions x on x.id = s.first_action_id where s.id::text = $1 and x.id <> $2`, [seqId, a.id]) : null;
  return ruleCChanges(firstRow ? await policyActionFor(c, firstRow) : null, pa);
}

function titleFor(a: ActionRow, kinds: RequirementKind[]): string {
  const what = kinds.includes("rule_c") ? "Pitch proposing Chris" : kinds.includes("review_b") ? "Change to published content" : kinds.includes("purchase") ? "Purchase" : kinds.includes("review_a") ? "Reply or requested item" : kinds.includes("review_o") ? "New piece before publishing" : "Decision";
  return `${what} · ${a.channel}`;
}

function summarize(a: ActionRow, kinds: RequirementKind[]): string {
  const t = String(a.payload?.text ?? a.payload?.title ?? "").replace(/\s+/g, " ").slice(0, 240);
  return `${kinds.join(" + ")}: ${t}`;
}

export async function loadDecisions(c: pg.PoolClient, itemId: string | null, pitchHash?: string | null): Promise<Decision[]> {
  // Rule C list approvals: Chris's approval of an exact pitch and its named recipients also covers later messages
  // (follow-ups to non-responders) that keep that pitch unchanged; scopeCovers checks pitch, recipients, account and
  // attachments. No other requirement kind is shared across actions.
  if (!itemId && !pitchHash) return [];
  const rows = await all(
    c,
    `select * from ov.approval_decisions where decision_item_id = $1
     union
     select * from ov.approval_decisions where $2::text is not null and verdict = 'approve' and covers @> jsonb_build_array(jsonb_build_object('kind', 'rule_c', 'pitchHash', $2::text))`,
    [itemId, pitchHash ?? null],
  );
  return rows.map((r) => ({ id: r.id, deciderUserId: r.decider_user_id, verdict: r.verdict, covers: r.covers as ApprovalScope[], stepUp: r.step_up, decidedAt: new Date(r.decided_at).toISOString() }));
}

export async function rolesLookup(c: pg.PoolClient): Promise<(userId: string) => Role[]> {
  const rows = await all(c, `select r.user_id, r.role from ov.user_roles r join ov.users u on u.id = r.user_id where u.active`);
  const m = new Map<string, Role[]>();
  for (const r of rows) m.set(r.user_id, [...(m.get(r.user_id) ?? []), r.role]);
  return (u) => m.get(u) ?? [];
}

/**
 * Record a person's decision from the dashboard (role ov_web). The decision names the exact scopes shown on screen;
 * requirements the decider has no authority for stay open in the same entry, with no second request.
 */
export async function recordDecision(c: pg.PoolClient, input: { itemId: string; userId: string; verdict: "approve" | "reject"; kinds: RequirementKind[]; stepUp: boolean; note?: string; now: Date }): Promise<{ satisfied: RequirementKind[]; open: RequirementKind[]; rejected: boolean }> {
  const item = await one(c, `select * from ov.decision_items where id = $1 and state = 'waiting' for update`, [input.itemId]);
  if (!item) throw new Error("no waiting decision for this item");
  const a = await one<ActionRow>(c, `select * from ov.actions where id = $1`, [item.current_action_id]);
  if (!a) throw new Error("item has no current action");
  // Only the draft on screen can be decided: one voided meanwhile (a newer draft, a live page that changed) is being
  // replaced in this same entry, and a decision on it would release nothing.
  if (a.state !== "pending_review") throw new StaleDraft("the draft in this entry is being prepared again; decide on the current version");
  const pa = await policyActionFor(c, a);
  const covers = input.kinds.map((k) => scopeFor(k, pa));
  await c.query(`insert into ov.approval_decisions (decision_item_id, decider_user_id, verdict, covers, step_up, decided_at, note) values ($1, $2, $3, $4, $5, $6, $7)`, [input.itemId, input.userId, input.verdict, JSON.stringify(covers), input.stepUp, input.now, input.note ?? null]);
  await c.query(`insert into ov.audit_log (actor, action, subject, detail) values ($1, $2, $3, $4)`, [input.userId, `decision.${input.verdict}`, input.itemId, { kinds: input.kinds }]);
  return applyDecisions(c, a, pa, input.now);
}

/** Re-evaluate an action's requirements against all decisions; release it when every one is satisfied. */
export async function applyDecisions(c: pg.PoolClient, a: ActionRow, pa: ActionForPolicy, now: Date): Promise<{ satisfied: RequirementKind[]; open: RequirementKind[]; rejected: boolean }> {
  const kinds = (await all(c, `select kind from ov.action_requirements where action_id = $1`, [a.id])).map((r) => r.kind as RequirementKind);
  const st = evaluateRequirements(pa, kinds, await loadDecisions(c, a.decision_item_id), await rolesLookup(c));
  for (const s of st) await c.query(`update ov.action_requirements set state = $3, decision_id = $4, updated_at = $5 where action_id = $1 and kind = $2`, [a.id, s.kind, s.state === "void" ? "open" : s.state, s.decisionId ?? null, now]);
  const rejected = st.some((s) => s.state === "rejected");
  if (rejected) {
    const r = await c.query(`update ov.actions set state = 'declined', state_reason = 'rejected by reviewer' where id = $1 and state = 'pending_review'`, [a.id]);
    if (r.rowCount) await c.query(`update ov.decision_items set state = 'rejected', resolved_at = $2 where id = $1`, [a.decision_item_id, now]);
  } else if (st.every((s) => s.state === "satisfied")) {
    const at = a.payload?.sendAt ? new Date(Math.max(now.getTime(), new Date(a.payload.sendAt).getTime())) : now;
    // Released only from the held state: a voided or superseded draft is never revived by a decision.
    const r = await c.query(`update ov.actions set state = 'scheduled', wake_at = $2 where id = $1 and state = 'pending_review'`, [a.id, at]);
    if (r.rowCount) await c.query(`update ov.decision_items set state = 'approved', resolved_at = $2 where id = $1`, [a.decision_item_id, now]);
  }
  return { satisfied: st.filter((s) => s.state === "satisfied").map((s) => s.kind), open: st.filter((s) => s.state !== "satisfied" && s.state !== "rejected").map((s) => s.kind), rejected };
}
