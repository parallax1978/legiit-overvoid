/**
 * Semantic grading only when a judge model is configured (OV_CMO_JUDGE_MODEL); no judge provider is assumed.
 * Under `eve eval --strict` a judged criterion below its bar fails the run.
 */
export function judged(t: { judge(criteria: string): { atLeast(threshold: number): unknown } }, criteria: string, bar = 0.7): void {
  if (process.env.OV_CMO_JUDGE_MODEL) t.judge(criteria).atLeast(bar);
}
