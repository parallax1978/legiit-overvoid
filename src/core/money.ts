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

const PPM = 1_000_000n;

/**
 * A share of ad spend (tax and other charges a platform bills on top of it) as whole parts per million, or null when
 * it is not one: a number from 0 to below 1 with at most six decimals. Exact integer arithmetic follows from here.
 */
export function shareToPpm(share: unknown): number | null {
  if (typeof share !== "number" || !Number.isFinite(share) || share < 0 || share >= 1) return null;
  const ppm = Math.round(share * 1e6);
  return Math.abs(share * 1e6 - ppm) <= 1e-6 ? ppm : null;
}

/** The most a platform can bill on top of this much ad spend at this rate, rounded up to a whole minor unit. */
export function chargesOnTopMinor(spendMinor: number, ppm: number): number {
  if (!Number.isInteger(spendMinor) || spendMinor < 0 || !Number.isInteger(ppm) || ppm < 0) throw new Error("spend and rate must be non-negative integers");
  return Number((BigInt(spendMinor) * BigInt(ppm) + PPM - 1n) / PPM);
}

/**
 * Whether spend up to a platform-enforced cap, plus everything billed on top of it, stays within an approved maximum.
 * The worst case is the whole cap spent and the charges on it rounded up.
 */
export function withinMaximum(capMinor: number, maxTotalMinor: number, ppm: number): { ok: boolean; chargesMinor: number; worstCaseMinor: number } {
  const chargesMinor = chargesOnTopMinor(capMinor, ppm);
  const worstCaseMinor = capMinor + chargesMinor;
  return { ok: worstCaseMinor <= maxTotalMinor, chargesMinor, worstCaseMinor };
}

/**
 * Split an approved maximum total into the platform-enforced cap and the reserve. The reserve holds what the platform
 * bills on top of the cap (charges, from evidence) and any further declared reserve; the cap is the largest whole
 * amount whose worst-case charges keep the total within the maximum. Throws when nothing is left for ad spend.
 */
export function splitMaximum(maxTotalMinor: number, ppm: number, extraReserveMinor = 0): { capMinor: number; reserveMinor: number; chargesMinor: number; extraReserveMinor: number } {
  if (!Number.isInteger(maxTotalMinor) || maxTotalMinor <= 0) throw new Error("the approved maximum must be a positive whole amount");
  if (!Number.isInteger(extraReserveMinor) || extraReserveMinor < 0) throw new Error("a declared reserve must be a non-negative whole amount");
  const available = maxTotalMinor - extraReserveMinor;
  let cap = available > 0 ? Number((BigInt(available) * PPM) / (PPM + BigInt(ppm))) : 0;
  while (cap > 0 && cap + chargesOnTopMinor(cap, ppm) > available) cap--;
  while (cap + 1 + chargesOnTopMinor(cap + 1, ppm) <= available) cap++;
  if (cap <= 0) throw new Error("the approved maximum leaves nothing for ad spend once the charges billed on top and the reserve are set aside");
  return { capMinor: cap, reserveMinor: maxTotalMinor - cap, chargesMinor: chargesOnTopMinor(cap, ppm), extraReserveMinor };
}

/** The smallest approved maximum whose platform-enforced cap covers this much ad spend, at this rate and reserve share. */
export function maximumForSpend(spendMinor: number, ppm: number, reserveShare = 0): number {
  if (!Number.isInteger(spendMinor) || spendMinor <= 0) throw new Error("spend must be a positive whole amount");
  if (!(reserveShare >= 0 && reserveShare < 1)) throw new Error("a reserve share must be from 0 to below 1");
  let max = Math.ceil((spendMinor + chargesOnTopMinor(spendMinor, ppm)) / (1 - reserveShare));
  while (splitMaximum(max, ppm, Math.floor(max * reserveShare)).capMinor < spendMinor) max++;
  return max;
}

/** A change to a managed campaign is safe without approval only when it cannot move spend elsewhere. */
export function isSafeReduction(change: { kind: "pause" | "reduce_budget" | "lower_bid" | "increase" | "restart" | "extend" | "reallocate"; sharedBudget: boolean; portfolioBidding: boolean; managed: boolean }): boolean {
  if (!change.managed) return false;
  if (change.sharedBudget || change.portfolioBidding) return false;
  return change.kind === "pause" || change.kind === "reduce_budget" || change.kind === "lower_bid";
}
