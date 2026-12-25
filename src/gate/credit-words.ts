/**
 * Words the model check writes when a test stops for credit, and that the dashboard reads back. Kept in one place so
 * the screen that explains the stop cannot drift from the record it explains.
 */

/** What each kind of work is called on the dashboard (src/web/dashboard/ai.ts lists the same kinds with their titles). */
export const WORK_NAME: Record<string, string> = {
  extract: "reading",
  classify: "the safety check",
  strategy: "strategy and campaigns",
  write: "writing",
  review: "the final review",
  editorial: "editorial judgement",
  analyse: "learning from results",
};

/** The record's closing sentence when the first choice already passed: the work runs, the comparison waits. */
export const CREDIT_STOP_LIVE = "The first choice has passed and does this work; what waits is the comparison with the others.";
/** The record's closing sentence when no model of this attempt has passed yet. */
export const creditStopHeld = (work: string) => `Work that needs a model for ${work} waits until one has passed; a model already qualified for it keeps working.`;
