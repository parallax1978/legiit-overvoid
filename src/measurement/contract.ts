/**
 * Server-side validation of first-party event contract v1 (packages/tracking-tag/src/contract.ts). Strict: an
 * unknown field, a wrong version or a malformed value makes the whole event malformed, and it is quarantined with
 * its reason, never stored as an event.
 */
import { z } from "zod";
import { CAMPAIGN_KEY, CONTRACT_VERSION, MAX_URL_CHARS, type TagEvent } from "@overvoid/tracking-tag";

const httpUrl = z
  .string()
  .max(MAX_URL_CHARS)
  .refine((s) => {
    try {
      const u = new URL(s);
      return u.protocol === "https:" || u.protocol === "http:";
    } catch {
      return false;
    }
  }, "not an http(s) URL");

const base = {
  v: z.literal(CONTRACT_VERSION),
  event_id: z.uuid(),
  source: z.literal("tag"),
  occurred_at: z.iso.datetime({ offset: true }),
  consent: z.enum(["granted", "denied", "unknown"]),
  page_url: httpUrl,
  referrer: httpUrl.nullable(),
  // Campaign parameters are drawn from page_url, so together they are bounded by its length.
  campaign: z.record(z.string().regex(CAMPAIGN_KEY), z.string().max(MAX_URL_CHARS)),
  tag_version: z.string().regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}$/),
  session_key: z.uuid().optional(),
  visitor: z.strictObject({ seen_before: z.boolean() }).optional(),
};

export const pageViewV1 = z.strictObject({ ...base, type: z.literal("page_view"), landing: z.boolean() });
export const engagementV1 = z.strictObject({
  ...base,
  type: z.literal("engagement"),
  page_event_id: z.uuid(),
  engaged_seconds: z.number().finite().min(0),
});

export const eventV1 = z.discriminatedUnion("type", [pageViewV1, engagementV1]);
export type EventV1 = z.infer<typeof eventV1>;

// The tag's event type is accepted by the schema's type (checked at compile time).
const _tagEventsFit = (e: TagEvent): EventV1 => e;
void _tagEventsFit;

export type ParseResult = { ok: true; event: EventV1; stripped: string[] } | { ok: false; reason: string };

/**
 * Parse one event. Identifiers that arrive without granted consent are removed before storage and noted: without
 * consent no identifier is kept, and visitor status for that event stays unknown.
 */
export function parseEvent(raw: unknown): ParseResult {
  const r = eventV1.safeParse(raw);
  if (!r.success) {
    const reason = r.error.issues
      .slice(0, 5)
      .map((i) => `${i.path.join(".") || "(event)"}: ${i.message}`)
      .join("; ");
    return { ok: false, reason: reason.slice(0, 1000) };
  }
  const event = { ...r.data };
  const stripped: string[] = [];
  if (event.consent !== "granted") {
    if (event.session_key !== undefined) {
      delete event.session_key;
      stripped.push("session_key");
    }
    if (event.visitor !== undefined) {
      delete event.visitor;
      stripped.push("visitor");
    }
  }
  return { ok: true, event, stripped };
}
