/**
 * The virtual CMO's two jobs: keeping the marketing strategy current from the evidence, and turning a strategy's
 * campaign seeds into campaign proposals whose assets go through the ordinary pipeline.
 */
import type { Handler } from "../runner";

export const strategyHandler: Handler = async () => ({ kind: "done", result: { skipped: "not built yet" } });
export const campaignPlanHandler: Handler = async () => ({ kind: "done", result: { skipped: "not built yet" } });
