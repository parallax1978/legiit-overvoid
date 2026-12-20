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
  // The body the provider is actually sent counts too, where it differs from the drafted text: every check that reads
  // the text (rule C's proposal among them) reads the whole outgoing message.
  const sent = typeof p.request?.text === "string" && p.request.text !== p.text ? p.request.text : null;
  const text = [p.title, p.subject, p.text, sent, p.html ? String(p.html).replace(/<[^>]+>/g, " ") : null, ...(p.imageText ?? []), p.captions, p.transcript].filter(Boolean).join("\n");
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
    // Handles named in the text count as mentions whatever the payload lists, so a post that names a person with an
    // open conversation is classed as a reply to them (OD-14, no side door).
    mentions: [...new Set([...(Array.isArray(p.mentions) ? p.mentions.map(String) : []), ...mentionsIn(text)])],
    derivedFrom: Array.isArray(p.derivedFrom) ? p.derivedFrom.filter(Boolean).map(String) : [],
    proposesChris: p.proposesChris ?? false,
    pitch: p.pitch ?? undefined,
    body: typeof p.request?.text === "string" ? p.request.text : typeof p.text === "string" ? p.text : undefined,
    subject: typeof p.request?.subject === "string" ? p.request.subject : typeof p.subject === "string" ? p.subject : undefined,
    financial: p.financial ?? undefined,
    exceptions: p.exceptions ?? [],
  };
}

/** Social handles named in a text ("@name"); an address such as editor@example.test is not a mention. */
export function mentionsIn(text: string): string[] {
  return [...text.matchAll(/(?<![\w.@])@([A-Za-z0-9_](?:[A-Za-z0-9_.]{0,48}[A-Za-z0-9_])?)/g)].map((m) => m[1]!.toLowerCase());
}
