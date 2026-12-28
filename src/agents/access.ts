/**
 * How a background job starts and steers an agent's session, and how the agent service knows the request is ours. The
 * key is made for one run from the secret the scheduler already uses; the secret itself is never sent, and a key works
 * only while its run is queued or at work.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const RUN_AUTHENTICATOR = "overvoid-agent";
export const RUN_HEADER = "x-overvoid-run";

export const runKey = (runId: string, secret: string): string => createHmac("sha256", secret).update(`agent-run:${runId}`).digest("hex");

export function runKeyMatches(given: string | null, runId: string, secret: string | undefined): boolean {
  if (!secret || !given) return false;
  const a = Buffer.from(given.replace(/^Bearer\s+/i, ""));
  const b = Buffer.from(runKey(runId, secret));
  return a.length === b.length && timingSafeEqual(a, b);
}

interface Principal {
  authenticator?: string;
  attributes?: Record<string, unknown>;
}
/** The run a session belongs to, or null for a person's chat. */
export function runOf(p: Principal | null | undefined): { id: string; role: "marketing_lead" | "channel_lead" | "worker"; channel: string | null } | null {
  if (p?.authenticator !== RUN_AUTHENTICATOR) return null;
  const a = p.attributes ?? {};
  return { id: String(a.run), role: String(a.role) as never, channel: a.channel ? String(a.channel) : null };
}
