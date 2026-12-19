/**
 * Recovery policy (plan section 11). Failures are repaired by type; there is no universal retry count.
 */
export type FailureClass =
  | "transient"
  | "rate_limited"
  | "timeout_unknown_outcome"
  | "content_defect"
  | "no_progress"
  | "hard_refusal"
  | "policy_denial"
  | "auth_expired"
  | "missing_credential"
  | "setup_required" // the provider says the app or account is not set up for this operation (scope, enrolment, access tier)
  | "credits_exhausted"
  | "plan_limit"
  | "not_found";

export interface FailureInfo {
  class: FailureClass;
  message: string;
  retryAfterSeconds?: number | null; // provider-reported reset
  status?: number;
  /** A change to a published asset refused because the live asset moved on: its current state, as the provider read
   * it. The change is prepared again against that state and returns for review (OD-15, OD-18). */
  liveStateHash?: string;
}

export type RecoveryStep =
  | { kind: "retry"; afterSeconds: number; reason: string }
  | { kind: "reconcile"; reason: string } // outcome unknown: never resend before reconciling
  | { kind: "repair"; reason: string }
  | { kind: "switch_strategy"; reason: string }
  | { kind: "degrade_channel"; reason: string; exception: string }
  | { kind: "defer"; wake: string; reason: string; exception?: string }
  | { kind: "retire"; reason: string };

/** `nowMs` is the engine clock, so an HTTP-date Retry-After is measured against simulated time too. */
export function classifyHttp(status: number, body: string, retryAfter: string | null, nowMs: number): FailureInfo {
  const ra = retryAfter ? (Number.isFinite(Number(retryAfter)) ? Number(retryAfter) : Math.max(0, (Date.parse(retryAfter) - nowMs) / 1000)) : null;
  if (status === 429) return { class: "rate_limited", message: body.slice(0, 300), retryAfterSeconds: ra, status };
  if (status === 401) return { class: "auth_expired", message: body.slice(0, 300), status };
  if (status === 402) return { class: "credits_exhausted", message: body.slice(0, 300), status };
  if (status === 403) return { class: /quota|limit|plan|upgrade/i.test(body) ? "plan_limit" : "hard_refusal", message: body.slice(0, 300), status };
  if (status === 404) return { class: "not_found", message: body.slice(0, 300), status };
  if (status === 400 || status === 422) return { class: "content_defect", message: body.slice(0, 300), status };
  if (status >= 500) return { class: "transient", message: body.slice(0, 300), retryAfterSeconds: ra, status };
  return { class: "hard_refusal", message: body.slice(0, 300), status };
}

/**
 * Exponential backoff with full jitter. `random` is injected so simulation is deterministic.
 * The base comes from the job class's operating choice; the provider's reset time always wins when present.
 */
export function backoffSeconds(attempt: number, baseSeconds: number, capSeconds: number, random: () => number, providerReset?: number | null): number {
  if (providerReset && providerReset > 0) return Math.ceil(providerReset + random() * baseSeconds);
  const exp = Math.min(capSeconds, baseSeconds * 2 ** Math.max(0, attempt - 1));
  return Math.max(1, Math.ceil(random() * exp));
}

export function nextStep(f: FailureInfo, ctx: { attempt: number; sideEffect: boolean; deadlinePassed: boolean; baseSeconds: number; capSeconds: number; random: () => number; repairsTried: number; lastRepairMadeProgress: boolean | null; alternativeAvailable: boolean }): RecoveryStep {
  if (ctx.deadlinePassed) return { kind: "retire", reason: "opportunity window closed" };
  switch (f.class) {
    case "transient":
    case "rate_limited":
      return { kind: "retry", afterSeconds: backoffSeconds(ctx.attempt, ctx.baseSeconds, ctx.capSeconds, ctx.random, f.retryAfterSeconds), reason: f.class };
    case "timeout_unknown_outcome":
      return ctx.sideEffect ? { kind: "reconcile", reason: "outcome unknown after a side-effecting call" } : { kind: "retry", afterSeconds: backoffSeconds(ctx.attempt, ctx.baseSeconds, ctx.capSeconds, ctx.random), reason: "read timeout" };
    case "content_defect":
      // Repair while repairs make progress (fewer defects); otherwise switch strategy or retire.
      return ctx.repairsTried === 0 || ctx.lastRepairMadeProgress ? { kind: "repair", reason: f.message } : ctx.alternativeAvailable ? { kind: "switch_strategy", reason: "repairs made no progress" } : { kind: "retire", reason: "no repair or alternative" };
    case "no_progress":
      return ctx.alternativeAvailable ? { kind: "switch_strategy", reason: f.message } : { kind: "retire", reason: "no progress and no alternative" };
    case "hard_refusal":
    case "policy_denial":
      return { kind: "retire", reason: `${f.class}: ${f.message}` };
    case "auth_expired":
    case "missing_credential":
      return { kind: "degrade_channel", reason: f.class, exception: "Reconnect the account (smallest fix: sign in again on the Connections screen)." };
    case "setup_required":
      return { kind: "degrade_channel", reason: f.class, exception: `The provider says this account or app is not set up for this operation: ${f.message}` };
    case "credits_exhausted":
      return { kind: "defer", wake: "credits_restored", reason: "provider reports no credits", exception: "The provider reports no remaining credits. Topping up is your decision, outside Overvoid; affected jobs wait and everything else continues." };
    case "plan_limit":
      return { kind: "defer", wake: "plan_changed", reason: f.message, exception: "A provider plan limit blocks this operation. Plan changes are yours, outside Overvoid." };
    case "not_found":
      return { kind: "retire", reason: "target not found" };
  }
}
