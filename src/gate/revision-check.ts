/**
 * The revision of each capability's gate cases, computed from the cases themselves: their ids, sets, criteria, tiers
 * and inputs. src/gate/revision.ts holds the values certificates are issued under; tests/unit/gate/tiers.test.ts fails
 * when a case changes and the value there was not updated, and prints the value to set. Changing a case's fixed
 * criteria in expectations.ts without changing the case needs its EXPECTATIONS_VERSION bumped (the criteria are code).
 */
import { createHash } from "node:crypto";
import { canonicalJson } from "../core/canonical";
import { GATE_CASES } from "./cases";
import { caseTier } from "./tiers";
import { EXPECTATIONS_VERSION } from "./revision";

export function computeGateRevision(capability: string): string {
  const cases = GATE_CASES.filter((gc) => gc.capability === capability).map((gc) => ({
    id: gc.id, set: gc.set, criterion: gc.criterion, tier: caseTier(gc),
    steps: gc.steps.map((st) => ({ role: st.role, input: typeof st.input === "function" ? "computed from the earlier steps' outputs" : st.input, item: st.item ?? null })),
  }));
  const v = EXPECTATIONS_VERSION[capability] ?? 1;
  return createHash("sha256").update(canonicalJson(v > 1 ? { cases, expectationsVersion: v } : cases)).digest("hex").slice(0, 16);
}
