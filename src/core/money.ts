/**
 * Money boundaries (OD-26, OD-27).
 * - Routine metered use of configured services is automatic: no budget, cap or per-call approval.
 * - Provider plan, billing and credit changes are Chris's alone, outside Overvoid: never proposed, never approvable.
 * - Any action that would upgrade a plan automatically (for example an import past a contact tier) is blocked.
 * - Every ad campaign, paid promotion or marketing purchase needs its own approval (see approvals.ts).
 */
export interface PlanLimits {
  provider: string;
  /** Contact count at which the provider moves the account to a higher tier or bills overage automatically. */
  autoUpgradeAtContacts?: number | null;
  /** Monthly sends after which the provider bills overage or upgrades automatically. */
  autoUpgradeAtSends?: number | null;
  source: { url: string; readAt: string };
}

export interface PlanImpact {
  wouldUpgradePlan: boolean;
  detail?: string;
}

export function importImpact(limits: PlanLimits | null, currentContacts: number | null, adding: number): PlanImpact {
  if (!limits || limits.autoUpgradeAtContacts === undefined || limits.autoUpgradeAtContacts === null) return { wouldUpgradePlan: false };
  if (currentContacts === null) {
    return { wouldUpgradePlan: true, detail: `${limits.provider}: current contact count unknown, so the import could cross the plan tier at ${limits.autoUpgradeAtContacts}` };
  }
  const after = currentContacts + adding;
  if (after >= limits.autoUpgradeAtContacts) {
    return { wouldUpgradePlan: true, detail: `${limits.provider}: ${currentContacts} + ${adding} contacts reaches the tier at ${limits.autoUpgradeAtContacts} (${limits.source.url}, read ${limits.source.readAt})` };
  }
  return { wouldUpgradePlan: false };
}

export function sendImpact(limits: PlanLimits | null, sentThisPeriod: number | null, sending: number): PlanImpact {
  if (!limits || limits.autoUpgradeAtSends === undefined || limits.autoUpgradeAtSends === null) return { wouldUpgradePlan: false };
  if (sentThisPeriod === null) return { wouldUpgradePlan: true, detail: `${limits.provider}: sends this period unknown; could cross ${limits.autoUpgradeAtSends}` };
  if (sentThisPeriod + sending > limits.autoUpgradeAtSends) return { wouldUpgradePlan: true, detail: `${limits.provider}: ${sentThisPeriod} + ${sending} sends exceeds ${limits.autoUpgradeAtSends}` };
  return { wouldUpgradePlan: false };
}

/** Paid proposals carry a declared reserve; the platform-enforced cap is the approved maximum minus the reserve. */
export function enforcedCap(approvedMaxMinor: number, reserveMinor: number): number {
  if (reserveMinor < 0 || reserveMinor >= approvedMaxMinor) throw new Error("reserve must be non-negative and below the approved maximum");
  return approvedMaxMinor - reserveMinor;
}

/** A change to a managed campaign is safe without approval only when it cannot move spend elsewhere. */
export function isSafeReduction(change: { kind: "pause" | "reduce_budget" | "lower_bid" | "increase" | "restart" | "extend" | "reallocate"; sharedBudget: boolean; portfolioBidding: boolean; managed: boolean }): boolean {
  if (!change.managed) return false;
  if (change.sharedBudget || change.portfolioBidding) return false;
  return change.kind === "pause" || change.kind === "reduce_budget" || change.kind === "lower_bid";
}
