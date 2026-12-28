/** What a person tells the marketing lead: recorded as a direction, which the strategy follows until it is withdrawn. */
import { z } from "zod";
import type { Db } from "../../db/pool";
import { requireSession, type WebSession } from "../session";
import { addDirection, InvalidInput } from "./write";

/**
 * The marketing lead starts on a new direction at the next pulse (src/agents/supervise.ts). A direction that recruits
 * freelancers or sellers is refused (addDirection).
 */
export async function tellOvervoid(db: Db, s0: WebSession | null, input: unknown): Promise<{ direction: string }> {
  const s = requireSession(s0);
  const r = z.string().trim().min(1).max(4000).safeParse((input as { text?: unknown } | null)?.text);
  if (!r.success) throw new InvalidInput("Say what should change, in at most 4,000 characters.");
  return { direction: await addDirection(db, s, r.data) };
}
