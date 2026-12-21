/**
 * The tier each gate case stands for, and the cases each tier's certificate needs.
 *
 * A case is routine only when the selector would assess every one of its steps as routine (src/roles/difficulty.ts):
 * the same rule decides a live task's tier, so a routine certificate is earned on exactly the kind of task it is later
 * used for. A step whose input depends on earlier answers cannot be assessed in advance and makes the case demanding.
 * A routine certificate needs every routine case; a demanding one needs every case of both tiers.
 */
import { assessTask, type Tier } from "../roles/difficulty";
import type { GateCase } from "./types";

export function caseTier(gc: GateCase): Tier {
  if (gc.tier) return gc.tier;
  for (const step of gc.steps) {
    if (typeof step.input === "function") return "demanding";
    if (assessTask(step.role, step.input).tier === "demanding") return "demanding";
  }
  return "routine";
}

/** Cases ordered routine first, so a run that stops at its first failure has scored every routine case before any demanding one. */
export function routineFirst(cases: GateCase[]): GateCase[] {
  return [...cases.filter((c) => caseTier(c) === "routine"), ...cases.filter((c) => caseTier(c) === "demanding")];
}

/** The cases a certificate at `tier` needs, out of the cases a run scored. */
export function casesNeeded(cases: GateCase[], tier: Tier): GateCase[] {
  return tier === "routine" ? cases.filter((c) => caseTier(c) === "routine") : cases;
}

/**
 * The tier a run earned from its results: routine when every routine case passed on every repeat, demanding when
 * every case did. A set with no case of a tier earns nothing at that tier: a certificate is never issued on no evidence.
 */
export function tierEarned(cases: GateCase[], results: ReadonlyArray<{ caseId: string; repeat: number; passed: boolean }>, repeats: number): Tier | null {
  const passedAll = (gc: GateCase) => {
    for (let r = 1; r <= repeats; r++) if (!results.some((x) => x.caseId === gc.id && x.repeat === r && x.passed)) return false;
    return true;
  };
  const routine = cases.filter((c) => caseTier(c) === "routine");
  const demanding = cases.filter((c) => caseTier(c) === "demanding");
  if (!routine.length || !routine.every(passedAll)) return null;
  if (!demanding.length || !demanding.every(passedAll)) return "routine";
  return "demanding";
}

/** The lower of two earned tiers (a certificate needs both the development and the held-out evidence). */
export function lowerTier(a: Tier | null | undefined, b: Tier | null | undefined): Tier | null {
  if (!a || !b) return null;
  return a === "routine" || b === "routine" ? "routine" : "demanding";
}

/** The certificates one earned tier stands for: a demanding pass covers routine work too. */
export function tiersUpTo(t: Tier): Tier[] {
  return t === "demanding" ? ["routine", "demanding"] : ["routine"];
}
