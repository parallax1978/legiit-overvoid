/**
 * Creating outbound actions. Review requirements that apply when the item is created are persisted with it,
 * so a later switch-off releases nothing (OD-16). The action key is unique: a retry or a second worker cannot
 * create a duplicate.
 */
import type pg from "pg";
import { one, all } from "../db/pool";
import { collectRequirements, type ControlState } from "../core/policy/approvals";
import type { ActionKind, EvidenceClass, ReviewControl, SpendEffect } from "../core/types";
import { toPolicyAction, type ActionRow } from "./action-model";
import { createHash } from "node:crypto";
import { canonicalJson } from "../core/canonical";

export interface NewAction {
  actionKey: string;
  workOrderId?: string | null;
  assetVersionId: string | null;
  channel: string;
  operation: string;
  spendEffect: SpendEffect;
  accountId: string | null;
  kind: ActionKind;
  recipients?: Array<{ id: string; address: string }>;
  attachments?: Array<{ id: string; hash: string }>;
  liveTarget?: { assetId: string; url: string; stateHash: string } | null;
  conversationId?: string | null;
  payload: Record<string, any>;
  sendAt: Date;
  evidenceClass: EvidenceClass;
}

export function contentHashOf(payload: Record<string, any>): string {
  const { request: _r, sendAt: _s, ...rest } = payload;
  return createHash("sha256").update(canonicalJson(rest)).digest("hex");
}

export async function createAction(c: pg.PoolClient, n: NewAction): Promise<{ id: string; created: boolean }> {
  const existing = await one(c, `select id from ov.actions where action_key = $1`, [n.actionKey]);
  if (existing) return { id: existing.id, created: false };
  const controlsRows = await all(c, `select control, enabled from ov.review_controls`);
  // A and B never lapse: a missing row reads as on. The approve-before-publishing option is on only when its row says so.
  const controls: ControlState = { review_a: controlsRows.find((r) => r.control === "review_a")?.enabled !== false, review_b: controlsRows.find((r) => r.control === "review_b")?.enabled !== false, review_o: controlsRows.find((r) => r.control === "review_o")?.enabled === true };
  const contentHash = contentHashOf(n.payload);
  const draft: ActionRow = {
    id: "new", action_key: n.actionKey, work_order_id: n.workOrderId ?? null, asset_version_id: n.assetVersionId, channel: n.channel, operation: n.operation,
    spend_effect: n.spendEffect, account_id: n.accountId, kind: n.kind, recipients: n.recipients ?? [], attachments: n.attachments ?? [], live_target: n.liveTarget ?? null,
    conversation_id: n.conversationId ?? null, payload: n.payload, content_hash: contentHash, state: "eligible", requirement_kinds: [], decision_item_id: null,
    send_gate_id: null, wake_at: n.sendAt, job_key: null, attempts: 0, dispatch_seq: 0, external_id: null, public_url: null, evidence_class: n.evidenceClass,
  };
  // Persist review requirements that apply under the controls as they are now (only A and B are persisted this way;
  // rule C, purchases and exceptions are recomputed on the actual action every time).
  const req = collectRequirements(toPolicyAction(draft), { openConversationHandles: new Set(), heldReplyDraftIds: new Set() }, controls).requirements.filter((k) => k === "review_a" || k === "review_b" || k === "review_o");
  const row = await one(
    c,
    `insert into ov.actions (action_key, work_order_id, asset_version_id, channel, operation, spend_effect, account_id, kind, recipients, attachments, live_target, conversation_id, payload, content_hash, state, requirement_kinds, wake_at, evidence_class)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'eligible',$15,$16,$17) on conflict (action_key) do nothing returning id`,
    [n.actionKey, n.workOrderId ?? null, n.assetVersionId, n.channel, n.operation, n.spendEffect, n.accountId, n.kind, JSON.stringify(n.recipients ?? []), JSON.stringify(n.attachments ?? []), n.liveTarget ? JSON.stringify(n.liveTarget) : null, n.conversationId ?? null, n.payload, contentHash, req, n.sendAt, n.evidenceClass],
  );
  if (!row) return { id: (await one(c, `select id from ov.actions where action_key = $1`, [n.actionKey]))!.id, created: false };
  return { id: row.id, created: true };
}

/**
 * Turning a review back on covers every affected unsent action at once, including scheduled actions and retries
 * (OD-16): each is moved to "Decisions waiting" now (dispatch would also hold it, since it reads the current state).
 * An action already waiting for another decision gains the requirement in the same entry, with no second request.
 * Work the control does not cover is untouched, and nothing already failed or retired is revived.
 */
export async function applyControlTurnedOn(c: pg.PoolClient, control: ReviewControl, now: Date, expiryHours: (channel: string) => number | null): Promise<number> {
  const rows = await all<ActionRow>(c, `select * from ov.actions where state in ('eligible', 'scheduled', 'deferred', 'pending_review') order by created_at for update skip locked`);
  const { holdForReview } = await import("./decisions");
  let n = 0;
  for (const a of rows) {
    const req = collectRequirements(toPolicyAction(a), { openConversationHandles: new Set(), heldReplyDraftIds: new Set() }, { review_a: control === "review_a", review_b: control === "review_b", review_o: control === "review_o" }).requirements.filter((k) => k === control);
    if (!req.length) continue;
    if (a.state === "pending_review" && (await one(c, `select 1 from ov.action_requirements where action_id = $1 and kind = $2`, [a.id, control]))) continue;
    const hours = expiryHours(a.channel);
    await holdForReview(c, a, req, now, hours === null ? null : new Date(now.getTime() + hours * 3600_000));
    n++;
  }
  return n;
}
