/**
 * Runs the CMO chat evals (evals/cmo: the brief's eight example commands plus the guard cases) on the chat model
 * (OV_CMO_MODEL), graded by an independent judge model (OV_CMO_JUDGE_MODEL). Tool results are stubbed, so no database
 * is touched and nothing is sent anywhere. An evaluation that did not run is not a pass: without both models, or with
 * the chat model as its own judge, it says so and exits with an error.
 */
import { spawnSync } from "node:child_process";

const model = process.env.OV_CMO_MODEL;
const judge = process.env.OV_CMO_JUDGE_MODEL;
const refuse = (why: string): never => {
  console.log(`CMO chat evals: not run. ${why}`);
  console.log("Reproduce: OV_CMO_MODEL=<gateway model id> OV_CMO_JUDGE_MODEL=<another gateway model id> pnpm eval:cmo [eval id ...]");
  process.exit(2);
};
if (!model) refuse("No chat model is configured (OV_CMO_MODEL).");
if (!judge) refuse("No judge model is configured (OV_CMO_JUDGE_MODEL), so what the replies say would go unchecked.");
if (judge === model) refuse("The judge must be another model than the one that writes the replies.");

console.log(`CMO chat evals: chat ${model}, judge ${judge}`);
const args = process.argv.slice(2);
const r = spawnSync("pnpm", ["exec", "eve", "eval", ...(args.some((a) => !a.startsWith("-")) ? [] : ["cmo"]), ...args, "--strict"], { stdio: "inherit" });
process.exit(r.status ?? 1);
