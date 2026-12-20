import type { ActionForPolicy } from "../core/policy/approvals";
import type { ActionKind, SpendEffect } from "../core/types";

export interface ActionRow {
  id: string;
  action_key: string;
  work_order_id: string | null;
  asset_version_id: string | null;
  channel: string;
  operation: string;
  spend_effect: SpendEffect | null;
  account_id: string | null;
  kind: ActionKind;
  recipients: Array<{ id: string; address: string }>;
  attachments: Array<{ id: string; hash: string }>;
  live_target: { assetId: string; url: string; stateHash: string } | null;
  conversation_id: string | null;
  payload: Record<string, any>;
  content_hash: string;
  state: string;
  requirement_kinds: string[];
  decision_item_id: string | null;
  send_gate_id: string | null;
  wake_at: Date | null;
  created_at?: Date;
  job_key: string | null;
  attempts: number;
  dispatch_seq: number;
  external_id: string | null;
  public_url: string | null;
  evidence_class: string;
}

export function toPolicyAction(a: ActionRow): ActionForPolicy {
  const p = a.payload ?? {};
  const text = [p.title, p.subject, p.text, p.html ? String(p.html).replace(/<[^>]+>/g, " ") : null, ...(p.imageText ?? []), p.captions, p.transcript].filter(Boolean).join("\n");
  return {
    id: a.id,
    kind: a.kind,
    channel: a.channel,
    operation: a.operation,
    spendEffect: a.spend_effect ?? undefined,
    accountId: a.account_id ?? "",
    contentVersionId: a.asset_version_id ?? "",
    contentHash: a.content_hash,
    text,
    recipients: a.recipients ?? [],
    attachments: a.attachments ?? [],
    liveTarget: a.live_target ?? undefined,
    conversationId: a.conversation_id ?? undefined,
    mentions: p.mentions ?? [],
    derivedFrom: p.derivedFrom ?? [],
    proposesChris: p.proposesChris ?? false,
    pitch: p.pitch ?? undefined,
    financial: p.financial ?? undefined,
    exceptions: p.exceptions ?? [],
  };
}
