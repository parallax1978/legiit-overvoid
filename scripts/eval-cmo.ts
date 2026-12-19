/**
 * Runs the CMO chat evals (evals/cmo: the brief's eight example commands plus the guard cases) against the chat model
 * Chris configures. Tool results are stubbed, so no database or provider is touched and nothing is sent anywhere.
 *
 * Without OV_CMO_MODEL it reports "not run" with the command that reproduces it, and exits 0: a missing chat model
 * leaves only the chat unavailable. Semantic criteria are graded only when OV_CMO_JUDGE_MODEL names a judge model;
 * the tool-call assertions run either way.
 */
import { spawnSync } from "node:child_process";

const model = process.env.OV_CMO_MODEL;
const judge = process.env.OV_CMO_JUDGE_MODEL;

if (!model) {
  console.log("CMO chat evals: not run. No chat model is configured (OV_CMO_MODEL).");
  console.log("Reproduce: OV_CMO_MODEL=<gateway model id> OV_CMO_JUDGE_MODEL=<gateway model id> pnpm eval:cmo");
  process.exit(0);
}
if (!judge) console.log("CMO chat evals: no judge model (OV_CMO_JUDGE_MODEL); semantic criteria are not graded, tool-call assertions are.");

const r = spawnSync("pnpm", ["exec", "eve", "eval", "--strict", "--tag", "cmo", ...process.argv.slice(2)], { stdio: "inherit" });
process.exit(r.status ?? 1);
