/**
 * How much a model is asked to reason before it answers one task (Chris, 2026-12-25; docs/DECISIONS.md, D-071).
 *
 * Only the roles where quality comes before cost get a stated level (RoleSpec.prefer "quality": strategy, campaigns,
 * creative direction, copy, replies and editorial judgement). Every other role sends none, so reading, sorting,
 * checking and formatting keep the provider's own default exactly as they were qualified.
 *
 *   medium  a routine task of one of those roles: a short post's brief, a short post, the editor's reading of one.
 *   high    a demanding task (difficulty.ts): a long or persuasive form, several lessons or pieces of evidence to
 *           weigh, a reply about money or a proposal, a direct offer.
 *   xhigh   the few decisions everything else follows from: the marketing strategy built on a broad evidence base or
 *           from nothing, a campaign planned on a broad evidence base, and a sales page or letter that makes a direct
 *           offer.
 *
 * The level is decided in code from the task itself, before any model is called, and is recorded with the run. The
 * gate runs each case through the same rule, so a certificate is earned at the level live work of that kind uses.
 * A change to this rule changes what a certificate stands for: bump the validatorsVersion of the roles it touches.
 *
 * The highest level the SDK offers ("max") is not used: no task here has shown it needs unbounded reasoning, and its
 * cost per call has no ceiling. The run records hold each task's level, tokens and outcome; a class of task that
 * fails or is sent back at its level more often than the next level up would cost is the evidence to move it.
 */
import type { Tier } from "./difficulty";
import type { RoleSpec } from "./specs";

export type Effort = "low" | "medium" | "high" | "xhigh";

/** Evidence items from which a strategy or a campaign counts as built on a broad base. A starting assumption (D-071). */
export const BROAD_EVIDENCE = 12;
/** Forms where the page or letter itself has to close the sale. */
const SALES_FORMS = new Set(["landing_page", "sales_letter", "comparison_page", "email_sequence"]);

export function effortFor(spec: Pick<RoleSpec, "id" | "prefer">, input: unknown, tier: Tier): Effort | undefined {
  if (spec.prefer !== "quality") return undefined;
  const i = (input ?? {}) as Record<string, any>;
  const evidence = Array.isArray(i.evidence) ? i.evidence.length : 0;
  switch (spec.id) {
    case "cmo":
      return i.previous == null || evidence >= BROAD_EVIDENCE ? "xhigh" : "high";
    case "planner":
      return evidence >= BROAD_EVIDENCE ? "xhigh" : "high";
    case "copywriter":
      if (SALES_FORMS.has(String(i.brief?.form ?? "")) && i.brief?.creative?.sell === "direct") return "xhigh";
      return tier === "demanding" ? "high" : "medium";
    default:
      return tier === "demanding" ? "high" : "medium";
  }
}
