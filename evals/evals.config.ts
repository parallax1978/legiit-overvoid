/**
 * CMO chat evals (pnpm eval:cmo). They run against the chat model Chris configures (OV_CMO_MODEL). Tools are stubbed
 * per session with realistic records, so no database is needed. What the replies say is graded by an independent model
 * (evals/fixtures/judge.ts); which tools were called is asserted in code.
 */
import { defineEvalConfig } from "eve/evals";

export default defineEvalConfig({
  timeoutMs: 180_000,
  maxConcurrency: 2,
});
