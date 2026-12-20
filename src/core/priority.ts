/**
 * Chris's priorities as a weighting (OD-01 to OD-03), and selection that applies them.
 *
 * - The marketplace and Command Center are primary, with no preset split between them.
 * - Legiit Leads is a distant third; existing-seller monetization is low priority; other verified products are eligible.
 * - The hierarchy weights selection without barring lower priorities: a strong, time-sensitive lower-priority
 *   opportunity can go ahead of competing primary work when that primary work loses little by running later.
 * - Expected clicks or visit volume, capacity filling and posting quotas never decide the override.
 * - No product has a quota, a guaranteed share or a fixed sub-rank. When nothing qualifies, nothing is published.
 *
 * The priority record is Chris's. Learning cannot change it (enforced by database grants and by this module taking it as input).
 */
import type { Product } from "./types";

export type PriorityClass = "primary" | "distant_third" | "eligible" | "low";

export interface PriorityRecord {
  version: number;
  classes: Record<Product, PriorityClass>;
  /** Cut-offs for the lower-priority override. Labelled assumptions with a written rationale; Chris can change them, learning cannot. */
  override: {
    minEvidence: number; // 0..1 evidence strength a lower-priority item needs
    minRelevance: number; // 0..1 audience relevance it needs
    maxHoursToClose: number; // its window must close within this many hours to count as time-sensitive
    maxPrimaryDelayCost: number; // 0..1 the competing primary item may lose at most this share of its value by running later
  };
  /** Multiplier applied to score by class when ranking inside one capacity pool. Labelled assumptions. */
  weights: Record<PriorityClass, number>;
  basis: { status: "labelled_assumption" | "owner_set"; rationale: string; setBy: string; setAt: string };
}

export const INITIAL_PRIORITIES: PriorityRecord = {
  version: 1,
  classes: {
    marketplace: "primary",
    command_center: "primary",
    legiit_leads: "distant_third",
    courses: "eligible",
    other_verified: "eligible",
    seller_plus: "low",
    seller_advertising: "low",
  },
  override: { minEvidence: 0.7, minRelevance: 0.7, maxHoursToClose: 48, maxPrimaryDelayCost: 0.15 },
  weights: { primary: 1, distant_third: 0.5, eligible: 0.5, low: 0.35 },
  basis: {
    status: "labelled_assumption",
    rationale:
      "Classes are Chris's decision (OD-01). The weights and override cut-offs are starting assumptions: no Legiit data exists yet to set them. " +
      "Weights keep primary work ahead when scores are close; the override lets a strongly evidenced, highly relevant item whose window closes " +
      "within two days run ahead of primary work that loses at most 15% of its value by waiting. Chris can change them; learning cannot.",
    setBy: "build",
    setAt: "2026-12-19",
  },
};

export function priorityClass(rec: PriorityRecord, products: ReadonlyArray<Product>): PriorityClass {
  // An item serving several products takes the highest class among them.
  const order: PriorityClass[] = ["primary", "distant_third", "eligible", "low"];
  let best: PriorityClass = "low";
  for (const p of products) {
    const c = rec.classes[p] ?? "eligible";
    if (order.indexOf(c) < order.indexOf(best)) best = c;
  }
  return products.length ? best : "eligible";
}

export interface Candidate {
  id: string;
  products: Product[];
  qualifies: boolean; // passed the qualification rule (evidence, relevance, eligibility)
  score: number; // computed score (see scoring.ts); never raw reach
  evidence: number; // 0..1
  relevance: number; // 0..1
  hoursToClose: number | null; // null = no closing window
  /** Share of this item's value lost if it runs one capacity cycle later (0..1). */
  delayCost: number;
  capacityPool: string; // e.g. "x:legiit" — the account/channel capacity it competes for
  /** Expected clicks or visits. Present for reporting only: the override never reads it. */
  expectedVolume?: number | null;
  /**
   * The pool's account has a learned poor audience fit for this item's product: its work there drew less than work of
   * the same or a higher priority class. The item ranks after same-class work in the pool and never takes a primary
   * item's place; lower-priority work never gains a slot from the lesson (OD-02).
   */
  poorFit?: boolean;
}

export interface SelectionDecision {
  selected: string[];
  declined: Array<{ id: string; reason: string }>;
  overrides: Array<{ lower: string; displacedPrimary: string; reason: string }>;
}

/** The override rule. Its inputs deliberately exclude expected volume. */
export function lowerMayGoFirst(rec: PriorityRecord, lower: Pick<Candidate, "evidence" | "relevance" | "hoursToClose">, primary: Pick<Candidate, "delayCost">): boolean {
  const o = rec.override;
  return (
    lower.evidence >= o.minEvidence &&
    lower.relevance >= o.minRelevance &&
    lower.hoursToClose !== null &&
    lower.hoursToClose <= o.maxHoursToClose &&
    primary.delayCost <= o.maxPrimaryDelayCost
  );
}

/**
 * Select qualifying work for capacity pools. Capacity is a ceiling, never a target: an empty slot stays empty.
 * Non-qualifying candidates are declined (no filler). Where there is room for both, both run.
 */
export function select(rec: PriorityRecord, candidates: ReadonlyArray<Candidate>, capacity: Readonly<Record<string, number>>): SelectionDecision {
  const out: SelectionDecision = { selected: [], declined: [], overrides: [] };
  const pools = new Map<string, Candidate[]>();
  for (const c of candidates) {
    if (!c.qualifies) {
      out.declined.push({ id: c.id, reason: "does not qualify" });
      continue;
    }
    const arr = pools.get(c.capacityPool) ?? [];
    arr.push(c);
    pools.set(c.capacityPool, arr);
  }
  for (const [, cs] of pools) {
    const slots = Math.max(0, Math.floor(capacity[cs[0]!.capacityPool] ?? 0));
    const w = (c: Candidate) => c.score * rec.weights[priorityClass(rec, c.products)];
    const unfit = (c: Candidate) => (c.poorFit ? 1 : 0);
    const primary = cs.filter((c) => priorityClass(rec, c.products) === "primary").sort((a, b) => unfit(a) - unfit(b) || b.score - a.score);
    const lower = cs.filter((c) => priorityClass(rec, c.products) !== "primary").sort((a, b) => unfit(a) - unfit(b) || w(b) - w(a));
    const taken: Candidate[] = primary.slice(0, slots);
    let free = slots - taken.length;
    const chosenLower: Candidate[] = [];
    const displaced = new Set<string>();
    // Time-sensitive lower-priority items first: into free capacity if there is room (both run),
    // otherwise ahead of the weakest primary item only when the override rule holds.
    const timeSensitive = lower.filter((l) => l.hoursToClose !== null).sort((a, b) => (a.hoursToClose ?? 0) - (b.hoursToClose ?? 0));
    for (const l of timeSensitive) {
      if (free > 0) {
        chosenLower.push(l);
        free--;
        continue;
      }
      // Work this account's own results show as a poor fit never takes a primary item's place there.
      if (l.poorFit) continue;
      const victims = taken.filter((p) => !displaced.has(p.id)).sort((a, b) => a.score - b.score);
      const p = victims.find((v) => lowerMayGoFirst(rec, l, v));
      if (p) {
        displaced.add(p.id);
        chosenLower.push(l);
        out.overrides.push({ lower: l.id, displacedPrimary: p.id, reason: `evidence ${l.evidence}, relevance ${l.relevance}, closes in ${l.hoursToClose}h; primary loses ${p.delayCost} by waiting` });
      }
    }
    // Remaining capacity goes to the remaining lower items by weighted score.
    for (const l of lower) {
      if (free <= 0) break;
      if (chosenLower.includes(l)) continue;
      chosenLower.push(l);
      free--;
    }
    const chosen = [...taken.filter((p) => !displaced.has(p.id)), ...chosenLower];
    const ids = new Set(chosen.map((c) => c.id));
    for (const c of cs) if (!ids.has(c.id)) out.declined.push({ id: c.id, reason: displaced.has(c.id) ? "runs later: a time-sensitive opportunity went first" : "no capacity this cycle" });
    out.selected.push(...chosen.map((c) => c.id));
  }
  return out;
}
