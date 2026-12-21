/**
 * Everything that needs no credentials (plan section 19), in one command:
 *   pnpm verify [--skip <step,step>] [--only <step,step>]
 *
 * Steps, in order: secrets, lint, types, manifest, ledger, contracts, unit, db, scenarios, build, browser.
 * The database, scenario and browser steps need a local Postgres (scripts/local-pg.sh start, or OVERVOID_TEST_PG);
 * the browser step needs a Chromium (OV_CHROMIUM_PATH, or Playwright's own). A step whose prerequisite is missing is
 * reported as "not run" with the reason and its exact command, never as passed. Every step runs even after a failure,
 * so one run lists everything; the exit code is 1 when any step failed or could not run.
 *
 * Not part of verify, because they need a configured provider: `pnpm eval:gate` (the private real-model gate),
 * `pnpm eval:recruitment` (the recruitment sets through the real classifier and reviewer), `pnpm eval:models` (automatic
 * selection against fixed-model baselines) and `pnpm eval:cmo` (the chat's conversation tests). Each reports "not run"
 * or "pending" without one.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";

const ROOT = join(import.meta.dirname, "..");
const PG = process.env.OVERVOID_TEST_PG ?? "postgres://postgres@127.0.0.1:54329/postgres";
const CHROMIUM = process.env.OV_CHROMIUM_PATH ?? (existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined);

interface Step {
  id: string;
  title: string;
  command: string;
  env?: Record<string, string>;
  /** Returns a reason the step cannot run here, or null. */
  needs?: () => Promise<string | null>;
}

async function postgresReachable(): Promise<string | null> {
  const c = new pg.Client({ connectionString: PG, connectionTimeoutMillis: 3000 });
  try {
    await c.connect();
    await c.query("select 1");
    return null;
  } catch (e) {
    return `local Postgres not reachable at ${PG.replace(/\/\/[^@]*@/, "//…@")} (${(e as Error).message}); run scripts/local-pg.sh start`;
  } finally {
    await c.end().catch(() => undefined);
  }
}

const STEPS: Step[] = [
  { id: "secrets", title: "No secrets in tracked files", command: "pnpm -s tsx scripts/secret-scan.ts" },
  { id: "lint", title: "Lint (oxlint)", command: "pnpm -s lint" },
  { id: "types", title: "Types (tsc)", command: "pnpm -s typecheck" },
  { id: "manifest", title: "Coverage manifest is current", command: "pnpm -s coverage:manifest --check" },
  { id: "ledger", title: "Requirement ledger holds and is current", command: "pnpm -s ledger --check" },
  { id: "contracts", title: "Legiit-side contracts, fixtures and the checker bundle are current; the handoff zip builds and reads back", command: "pnpm -s contracts:build --check && pnpm -s contract:bundle --check && pnpm -s handoff:zip --check" },
  { id: "unit", title: "Unit tests, contract tests and the measurement arithmetic", command: "pnpm -s vitest run --project unit" },
  { id: "db", title: "Database tests, family acceptance cases 01 to 22 and the owner-decision suites", command: "pnpm -s vitest run --project db", needs: postgresReachable },
  { id: "scenarios", title: "Scenarios 1 (with its broken variants), 4, 6, 7 and 8", command: "pnpm -s vitest run --project scenarios", needs: postgresReachable },
  { id: "build", title: "Production build (eve, then Next.js)", command: "pnpm -s build" },
  {
    id: "browser", title: "Browser tests, phone and desktop, including durable-job recovery", command: "pnpm -s test:browser",
    env: CHROMIUM ? { OV_CHROMIUM_PATH: CHROMIUM } : {},
    needs: async () => (await postgresReachable()) ?? (existsSync(join(ROOT, ".next", "BUILD_ID")) ? null : "no production build (the build step failed or was skipped)"),
  },
];

function list(flag: string): string[] | null {
  const i = process.argv.indexOf(`--${flag}`);
  return i > 0 ? (process.argv[i + 1] ?? "").split(",").filter(Boolean) : null;
}
const only = list("only");
const skip = list("skip") ?? [];
const unknown = [...(only ?? []), ...skip].filter((s) => !STEPS.some((x) => x.id === s));
if (unknown.length) {
  console.error(`unknown step(s): ${unknown.join(", ")}. Steps: ${STEPS.map((s) => s.id).join(", ")}`);
  process.exit(2);
}

type Result = { step: Step; status: "passed" | "failed" | "not run" | "skipped"; seconds: number; note: string };
const results: Result[] = [];
for (const step of STEPS) {
  if ((only && !only.includes(step.id)) || skip.includes(step.id)) {
    results.push({ step, status: "skipped", seconds: 0, note: "skipped on request" });
    continue;
  }
  const blocked = step.needs ? await step.needs() : null;
  if (blocked) {
    results.push({ step, status: "not run", seconds: 0, note: blocked });
    console.log(`\n■ ${step.title}: not run (${blocked})`);
    continue;
  }
  console.log(`\n▶ ${step.title}\n  $ ${step.command}`);
  const t0 = Date.now();
  const r = spawnSync(step.command, { cwd: ROOT, shell: true, stdio: "inherit", env: { ...process.env, ...step.env } });
  const seconds = Math.round((Date.now() - t0) / 1000);
  results.push({ step, status: r.status === 0 ? "passed" : "failed", seconds, note: r.status === 0 ? "" : `exit ${r.status ?? r.signal}` });
}

console.log("\nverify summary");
for (const r of results) console.log(`  ${r.status.padEnd(8)} ${r.step.id.padEnd(10)} ${String(r.seconds).padStart(5)}s  ${r.step.title}${r.note ? `: ${r.note}` : ""}`);
const notRun = results.filter((r) => r.status === "not run" || r.status === "skipped");
if (notRun.length) {
  console.log("\nchecks that did not run, with the command to run each:");
  for (const r of notRun) console.log(`  ${r.step.id}: ${Object.entries(r.step.env ?? {}).map(([k, v]) => `${k}=${v} `).join("")}${r.step.command}`);
}
const failed = results.filter((r) => r.status === "failed" || r.status === "not run");
process.exit(failed.length ? 1 : 0);
