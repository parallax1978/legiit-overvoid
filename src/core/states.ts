/**
 * State machines (plan section 10). Every non-terminal state has a lease, a wake time, a reconciliation rule or a
 * named decision it is waiting for (enforced again by database constraints and the reaper).
 */
export const OPPORTUNITY_STATES = ["detected", "scored", "selected", "declined", "expired", "acted", "retired"] as const;
export type OpportunityState = (typeof OPPORTUNITY_STATES)[number];

export const WORK_ORDER_STATES = ["queued", "producing", "checking", "repairing", "eligible", "scheduled", "measuring", "learning", "closed", "retired", "blocked"] as const;
export type WorkOrderState = (typeof WORK_ORDER_STATES)[number];

export const ACTION_STATES = [
  "eligible",
  "pending_review", // waiting for one or more approvals; never counted as failed or delivered
  "scheduled",
  "dispatching",
  "submitted",
  "uncertain", // outcome unknown: reconciling with the provider
  "verified",
  "delivered_not_public",
  "failed",
  "unverified", // could not be confirmed: never retried automatically, never counted as delivered
  "declined", // a reviewer rejected it
  "expired", // waited past its window
  "voided", // approval scope changed; replaced by a new entry for the current version
  "retired", // refused by policy (seller rule, provider billing, side door), or an unsent post that gave its slot to time-sensitive work (its opportunity runs at the next slot)
  "skipped", // seller-only work with unverifiable audience
  "deferred", // paused or waiting for a condition
] as const;
export type ActionState = (typeof ACTION_STATES)[number];

const T: Record<ActionState, ReadonlyArray<ActionState>> = {
  eligible: ["pending_review", "scheduled", "dispatching", "retired", "skipped", "deferred", "expired"],
  pending_review: ["scheduled", "eligible", "declined", "expired", "voided", "retired"],
  scheduled: ["dispatching", "pending_review", "deferred", "retired", "skipped", "expired"],
  deferred: ["scheduled", "eligible", "pending_review", "retired", "expired"],
  dispatching: ["submitted", "uncertain", "failed", "pending_review", "deferred", "retired"],
  submitted: ["verified", "delivered_not_public", "failed", "uncertain"],
  uncertain: ["verified", "delivered_not_public", "failed", "unverified"],
  verified: [],
  delivered_not_public: ["verified"],
  failed: ["scheduled", "retired"],
  unverified: [],
  declined: [],
  expired: [],
  voided: [],
  retired: [],
  skipped: [],
};

export function canTransition(from: ActionState, to: ActionState): boolean {
  return T[from].includes(to);
}

export const TERMINAL_ACTION_STATES: ReadonlySet<ActionState> = new Set(["verified", "unverified", "declined", "expired", "voided", "retired", "skipped"]);

/** Only verified counts as a delivery. */
export function countsAsDelivered(s: ActionState): boolean {
  return s === "verified";
}

export const JOB_STATES = ["queued", "running", "succeeded", "failed", "deferred", "dead", "cancelled"] as const;
export type JobState = (typeof JOB_STATES)[number];
