/**
 * Requested items (an article, a quote, a partner kit) go out inside the message itself (OD-14). The item a person asked
 * for is written and checked on its own, recorded with the asset version (its title, body and hash), and must reach the
 * outgoing message exactly as recorded and exactly once: a draft that only says the item is attached or included is
 * repaired or blocked when it is written, and at dispatch and at every retry the text the provider would receive is
 * read again. A message without its item is never sent, so it can never count as a delivery.
 */
import { contentHashOf } from "./outbox";

export interface RecordedItem {
  id: string;
  kind: string;
  title: string;
  body: string;
  hash: string;
}

/** The items recorded with an asset version (inputs.attachments entries that carry a body). */
export function recordedItems(inputs: unknown): RecordedItem[] {
  const list = (inputs as { attachments?: unknown } | null)?.attachments;
  if (!Array.isArray(list)) return [];
  return list
    .filter((x): x is Record<string, unknown> => !!x && typeof x === "object" && typeof (x as { body?: unknown }).body === "string")
    .map((x) => ({ id: String(x.id ?? ""), kind: String(x.kind ?? "item"), title: String(x.title ?? ""), body: String(x.body), hash: String(x.hash ?? "") }));
}

/** The message body the provider is sent: the request's text, which dispatch sends as it stands. */
export function outgoingText(payload: Record<string, any> | null | undefined): string {
  const p = payload ?? {};
  return typeof p.request?.text === "string" ? p.request.text : typeof p.text === "string" ? p.text : "";
}

/** How many times the item's exact body appears in a text. */
export function occurrences(text: string, body: string): number {
  if (!body.trim()) return 0;
  let n = 0;
  for (let at = text.indexOf(body); at >= 0; at = text.indexOf(body, at + body.length)) n++;
  return n;
}

/** Defects of a drafted message that should carry this item: missing (only said to be attached or included) or repeated. */
export function itemInMessageDefects(text: string, item: { kind: string; title: string; body: string }): Array<{ code: string; detail: string }> {
  const n = occurrences(text, item.body);
  if (n === 1) return [];
  return n === 0
    ? [{ code: "item_not_in_message", detail: `the requested ${item.kind} "${item.title}" is not in the message (saying it is attached or included does not deliver it): include its full text exactly as given, once` }]
    : [{ code: "item_repeated", detail: `the requested ${item.kind} "${item.title}" appears ${n} times: include it exactly once` }];
}

/**
 * Why a message may not go out as the delivery of its requested items, read on the text the provider would receive:
 * a recorded item that is missing, repeated or no longer matches its own record, or a requested item with no item.
 */
export function requestedItemIssues(kind: string, items: RecordedItem[], sent: string): string[] {
  const out: string[] = [];
  if (kind === "requested_item" && !items.length) out.push("a requested item with no recorded item cannot be delivered");
  for (const it of items) {
    if (contentHashOf({ title: it.title, body: it.body }) !== it.hash) out.push(`${it.id}: the recorded ${it.kind} no longer matches its own hash`);
    const n = occurrences(sent, it.body);
    if (n !== 1) out.push(`${it.id}: the ${it.kind} "${it.title}" is ${n === 0 ? "not in" : `${n} times in`} the outgoing message`);
  }
  return out;
}
