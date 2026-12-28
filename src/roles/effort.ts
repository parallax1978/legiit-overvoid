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
 *
 * The level above high is not asked for. It was the rule for a strategy or campaign plan with a broad evidence base
 * until its first real use (production, 2026-12-25 15:34 UTC, a strategy from 18 buyer statements; D-087): the answer
 * had not come after the 300 seconds the call had, nothing was stored, and the provider still charged about $1.81 for
 * it. The same model's tested strategy answers at high took 76 to 122 seconds and cost $0.23 to $0.36. At the 75
 * tokens a second those answers were written at, $1.81 is close to ten minutes of work: all of one job's lease, for
 * one answer. So the strategy and the campaign plans are asked at high, the level their test cases passed at, however
 * much evidence they weigh.
 *
 * Why these levels (measured 2026-12-25 on anthropic/claude-fable-5.2 through the gateway, one real opportunity taken
 * through the brief, the copy and the editor's reading; D-071 holds the figures): for a short post, low and medium
 * cost the same (about 6 cents a call, because the instructions sent with every call are most of the bill), high cost
 * about twice that (13 cents) and sending no level at all cost nearly as much as high (10 cents: the provider's own
 * default reasons more than this work needs). The editor passed the piece written at the lower level. So a single
 * piece is asked for at medium whatever its tier, and the levels above it are kept for the decisions named above.
 * The level above high was not measured on a single piece: nothing suggested a piece needs it.
 *
 * The level is decided in code from the task itself, before any model is called. The gate runs each case through the
 * same rule, so the real strategy and the real campaigns are asked at the level their cases were tested at. A change
 * that moves the level of a case the gate runs changes what a certificate stands for: bump the validatorsVersion of the
 * roles it touches. (Dropping the level above high moved no case: every strategy and campaign case ran at high.)
 *
 * The highest level the SDK offers ("max") is not used either: no task here has shown it needs unbounded reasoning,
 * and its cost per call has no ceiling. The run records hold each task's tokens, charge and outcome; a class of task
 * that fails or is sent back at its level more often than the next level up would cost is the evidence to move it.
 * A level is raised only with a measured answer at that level inside the time its job can give it: a call that is cut
 * off is still charged.
 */
import type { Tier } from "./difficulty";
import type { RoleSpec } from "./specs";

export type Effort = "low" | "medium" | "high";

/** Forms where the page or letter itself has to close the sale. */
const SALES_FORMS = new Set(["landing_page", "sales_letter", "comparison_page", "email_sequence"]);

export function effortFor(spec: Pick<RoleSpec, "id" | "prefer">, input: unknown, _tier?: Tier): Effort | undefined {
  if (spec.prefer !== "quality") return undefined;
  const i = (input ?? {}) as Record<string, any>;
  switch (spec.id) {
    case "cmo":
    case "planner":
    case "proposer":
      return "high";
    case "copywriter":
      return SALES_FORMS.has(String(i.brief?.form ?? "")) && i.brief?.creative?.sell === "direct" ? "high" : "medium";
    default:
      return "medium";
  }
}
