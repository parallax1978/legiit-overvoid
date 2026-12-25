/**
 * How much a model is asked to reason before it answers one task (Chris, 2026-12-25; docs/DECISIONS.md, D-071).
 *
 * Only the roles where quality comes before cost get a stated level (RoleSpec.prefer "quality": strategy, campaigns,
 * creative direction, copy, replies and editorial judgement). Every other role sends none, so reading, sorting,
 * checking and formatting keep the provider's own default exactly as they were qualified.
 *
 *   medium  one piece of work: a brief, a piece of copy, a reply, the editor's reading of a piece.
 *   high    the work other work follows from, and the copy that has to close a sale by itself: the marketing strategy,
 *           a campaign plan, and a sales page, sales letter, comparison page or email sequence that makes a direct
 *           offer.
 *   xhigh   the same strategy or campaign plan when it has a broad evidence base to weigh (BROAD_EVIDENCE items or
 *           more): the few decisions a month that set what everything else is about.
 *
 * Why these levels (measured 2026-12-25 on anthropic/claude-fable-5.2 through the gateway, one real opportunity taken
 * through the brief, the copy and the editor's reading; D-071 holds the figures): for a short post, low and medium
 * cost the same (about 6 cents a call, because the instructions sent with every call are most of the bill), high cost
 * about twice that (13 cents) and sending no level at all cost nearly as much as high (10 cents: the provider's own
 * default reasons more than this work needs). The editor passed the piece written at the lower level. So a single
 * piece is asked for at medium whatever its tier, and the levels above it are kept for the decisions named above.
 * The level above high was not measured on a single piece: nothing suggested a piece needs it.
 *
 * The level is decided in code from the task itself, before any model is called, and is recorded with the run. The
 * gate runs each case through the same rule. Its strategy and campaign cases are small, so they run at high; the level
 * above is used only on the real strategy and the real campaigns, whose answers pass the same schema and the same
 * checks in code when they are made. A change to this rule changes what a certificate stands for: bump the
 * validatorsVersion of the roles it touches.
 *
 * The highest level the SDK offers ("max") is not used: no task here has shown it needs unbounded reasoning, and its
 * cost per call has no ceiling. The run records hold each task's level, tokens, charge and outcome; a class of task
 * that fails or is sent back at its level more often than the next level up would cost is the evidence to move it.
 */
import type { Tier } from "./difficulty";
import type { RoleSpec } from "./specs";

export type Effort = "low" | "medium" | "high" | "xhigh";

/** Evidence items from which a strategy or a campaign counts as built on a broad base. A starting assumption (D-071). */
export const BROAD_EVIDENCE = 12;
/** Forms where the page or letter itself has to close the sale. */
const SALES_FORMS = new Set(["landing_page", "sales_letter", "comparison_page", "email_sequence"]);

export function effortFor(spec: Pick<RoleSpec, "id" | "prefer">, input: unknown, _tier?: Tier): Effort | undefined {
  if (spec.prefer !== "quality") return undefined;
  const i = (input ?? {}) as Record<string, any>;
  const evidence = Array.isArray(i.evidence) ? i.evidence.length : 0;
  switch (spec.id) {
    case "cmo":
    case "planner":
      return evidence >= BROAD_EVIDENCE ? "xhigh" : "high";
    case "copywriter":
      return SALES_FORMS.has(String(i.brief?.form ?? "")) && i.brief?.creative?.sell === "direct" ? "high" : "medium";
    default:
      return "medium";
  }
}
