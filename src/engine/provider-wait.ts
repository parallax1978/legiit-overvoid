/**
 * A job whose model call the provider itself did not take waits for the provider (D-095).
 *
 * When the provider refuses the account (no credit left, a key it no longer accepts) or cannot be reached, no model
 * behind it would answer either. Asking again within seconds is pointless, and counting those tries against the job's
 * attempts would end the job with its work lost: the five campaign pieces of 2026-12-26 ended that way, each after it
 * had paid for a brief and a draft. Such a job is put off instead, with the wake condition the strategy jobs already
 * use, and goes on by itself when the provider answers again (src/engine/tick.ts makes it due at the first pulse after
 * the account has credit). A rate limit, a fault of the provider's own or a model it does not offer keeps the job's
 * recorded retries: those pass in seconds or minutes.
 *
 * Nothing here asks a model.
 */
import type pg from "pg";
import { redact } from "../core/redact";
import { PROVIDER_REFUSED_WHY } from "../gate/credit-words";
import { RoleRefused } from "../roles/harness";
import { openException, resolveException } from "./exceptions";

/** The same wake condition and opening words a strategy job records (src/engine/pipeline/strategy-wake.ts). */
export const WAKE_PROVIDER = "provider";
export const PROVIDER_SILENT = "the model provider did not answer.";
/** The one record of this wait, whatever kind of work met it. */
export const PROVIDER_WAIT = { kind: "capability", scope: "provider:model" } as const;

/** The provider's own words name credit (the same reading as src/web/dashboard/work-blockers.ts). */
export const SPEAKS_OF_CREDIT = /\bcredits?\b|\binsufficient funds\b|\bpayment required\b/i;

export interface ProviderWait {
  reason: string;
  /** What the provider itself said, with anything that looks like a credential removed. */
  words: string;
  why: string;
}

/** The harness names the reason in its message: "<model>: <reason>: <the provider's words>" (src/roles/harness.ts). */
export function providerWaitOf(e: unknown): ProviderWait | null {
  if (!(e instanceof RoleRefused) || e.code !== "unavailable") return null;
  const m = /^[^\n]*?: (provider_refused|network): ([\s\S]*)$/.exec(e.message);
  if (!m) return null;
  const why = m[1] === "provider_refused" ? PROVIDER_REFUSED_WHY : "It could not be reached.";
  return { why, words: redact(String(m[2] ?? "")).replace(/\s+/g, " ").trim().slice(0, 240), reason: `${PROVIDER_SILENT} ${why} Overvoid tries again by itself` };
}

/** One open record while work waits this way, in the words the screens already read (work-blockers.ts, creditRefusal). */
export async function recordProviderWait(c: pg.PoolClient, w: ProviderWait, jobId: string): Promise<void> {
  await openException(c, {
    ...PROVIDER_WAIT,
    tried: [jobId],
    summary: ["Work that needs a model waits because the model provider did not answer, and it tries again by itself.", w.why, w.words ? `The provider's own words: "${w.words}".` : ""].filter(Boolean).join(" ").slice(0, 1000),
    ifNoAnswer: "What was already written or read for this work is kept, so nothing is paid for twice. Overvoid goes on by itself when the provider answers. Work that needs no model continues.",
    smallestFix: "If the account has no credit left, adding credit is the owner's decision, made at the provider and never by Overvoid. If its key is no longer accepted, check the provider under Accounts → AI providers and models.",
  });
}

export async function closeProviderWait(c: pg.PoolClient, now: Date): Promise<void> {
  await resolveException(c, PROVIDER_WAIT.kind, PROVIDER_WAIT.scope, now);
}
