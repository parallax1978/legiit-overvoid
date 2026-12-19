/**
 * The 22 family lead modules. Each is imported here once; the engine finds families and source kinds by id.
 */
import type { FamilyModule, SourceKindDef } from "./types";
import { FAMILIES } from "./all";

const byId = new Map<string, FamilyModule>(FAMILIES.map((f) => [f.id, f]));
const kinds = new Map<string, SourceKindDef>();
for (const f of FAMILIES) for (const k of f.sourceKinds) kinds.set(k.id, k);

export function familyById(id: string): FamilyModule | undefined {
  return byId.get(id);
}
export function sourceKindById(id: string): SourceKindDef | undefined {
  return kinds.get(id);
}
export function allFamilies(): readonly FamilyModule[] {
  return FAMILIES;
}
export function allSourceKinds(): SourceKindDef[] {
  return [...kinds.values()];
}
