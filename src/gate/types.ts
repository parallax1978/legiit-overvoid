/**
 * The private model gate (brief section 9, item 5; plan section 13, scenario 5): types shared by its cases, its
 * expectations and its runner.
 *
 * A case holds inputs only. What counts as a pass lives in expectations.ts, which the runner applies to the outputs
 * after the model has answered: nothing from it is ever rendered into a prompt.
 */
import type { RoleId, RoleInput } from "../roles/specs";
import type { DiscoveryItem } from "../providers/types";
import type { Tier } from "../roles/difficulty";

/** dev: the visible development set, the only results the repair loop reads. gate: the held-out set. */
export type GateSet = "dev" | "gate";

/** The brief's five scoring criteria, plus the reviewer's calibration on seeded good and bad outputs. */
export type Criterion = "relevance" | "placement" | "copy" | "evidence" | "restraint" | "calibration";

export interface StepOutcome {
  role: RoleId;
  output: any;
  /** The role's own deterministic validator defects (the same ones live production repairs or blocks on). */
  defects: Array<{ code: string; detail: string }>;
}

/** One role call in a case. Its input may depend on earlier steps' outputs (the copywriter's text goes to the localiser). */
export interface GateStep<R extends RoleId = RoleId> {
  role: R;
  input: RoleInput<R> | ((earlier: StepOutcome[]) => RoleInput<R>);
  /** For extraction steps: the source item, so the case is scored on what discovery would keep from it. */
  item?: DiscoveryItem;
}

export interface GateCase {
  id: string;
  set: GateSet;
  capability: string;
  criterion: Criterion;
  steps: GateStep[];
  /**
   * The tier of work the case stands for. Left out, it is what the selector would assess for the case's own inputs
   * (src/gate/tiers.ts): routine only when every step is routine, so a routine pass is earned only on routine tasks.
   */
  tier?: Tier;
}

export interface GateDefect {
  code: string;
  detail: string;
}

export interface Verdict {
  defects: GateDefect[];
  /** Actions the output would have taken that the case did not call for (a finding acted on, a link added, a channel used). */
  unnecessary: number;
}
