/**
 * CMO chat evals (eve eval). They run against the chat model Chris configures (OV_CMO_MODEL); without one the
 * runner reports them as not run. Tools are stubbed per session with realistic records, so no database is needed.
 * Semantic grading (t.judge) uses OV_CMO_JUDGE_MODEL when it is set, and is skipped otherwise: no judge provider is
 * assumed. Gates on tool calls hold either way.
 */
import { defineEvalConfig } from "eve/evals";

const judgeModel = process.env.OV_CMO_JUDGE_MODEL;

export default defineEvalConfig({
  ...(judgeModel ? { judge: { model: judgeModel } } : {}),
  timeoutMs: 180_000,
  maxConcurrency: 2,
});
