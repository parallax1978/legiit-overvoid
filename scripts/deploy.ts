/**
 * pnpm overvoid:deploy --env staging|production   (plan section 14; logic in src/deploy/deploy.ts)
 *
 * Installs or updates Overvoid in the one isolated target Chris authorized for the environment, then proves activation.
 * Running it again changes nothing; after an interruption it resumes. It records no account grant, so nothing is
 * published until a person grants an account on the dashboard and that account's operations pass their checks.
 *
 * Settings (from the environment; values are never printed):
 *   OV_AUTHORIZED_TARGET     JSON: {"env","host":"vercel","plan","project":{"id","name","accountId"},"databaseRef","appUrl","domains":[]}
 *                            "domains" lists every domain the project may serve, including its own *.vercel.app domain
 *                            and the host of appUrl; a project carrying any other domain is refused before any change.
 *   OV_DEPLOY_DATABASE_URL   direct database connection for migrations and installation
 *   OV_DATABASE_URL          the connection the app uses (for Supabase on Vercel, the transaction pooler)
 *   VERCEL_TOKEN             a token for the authorized Vercel account
 *   CRON_SECRET, OV_RECOVERY_TOKEN   optional: otherwise kept in (or generated once into) the database vault
 *   OV_ALERT_URL             the alert destination Chris chose (optional; pending until set)
 *   OV_MODEL_CANDIDATES      model ids for the private gate (optional; see pnpm eval:gate)
 *   Other OV_* settings and AI_GATEWAY_API_KEY, SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY are forwarded to the host as set.
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import { redact } from "../src/core/redact";
import { deploy, parseAuthorizedTarget } from "../src/deploy/deploy";
import { VercelHost } from "../src/deploy/vercel";
import type { DeployEnv } from "../src/deploy/types";

const DEPLOY_ONLY = new Set(["OV_AUTHORIZED_TARGET", "OV_DEPLOY_DATABASE_URL", "OV_MODEL_CANDIDATES", "OV_DATABASE_URL", "CRON_SECRET", "OV_RECOVERY_TOKEN", "OV_ALERT_URL"]);
const FORWARDED = new Set(["AI_GATEWAY_API_KEY", "SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY"]);

function envArg(argv: string[]): DeployEnv {
  const i = argv.indexOf("--env");
  const v = i >= 0 ? argv[i + 1] : argv.find((a) => a.startsWith("--env="))?.slice(6);
  if (v !== "staging" && v !== "production") throw new Error("usage: pnpm overvoid:deploy --env staging|production");
  return v;
}

function revision(root: string): string {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA;
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

async function main(): Promise<number> {
  const env = envArg(process.argv.slice(2));
  const root = path.resolve(import.meta.dirname, "..");
  const e = process.env;
  const authorized = parseAuthorizedTarget(e.OV_AUTHORIZED_TARGET);
  const missing = [!authorized && "OV_AUTHORIZED_TARGET", !e.OV_DEPLOY_DATABASE_URL && "OV_DEPLOY_DATABASE_URL", !e.OV_DATABASE_URL && "OV_DATABASE_URL", !e.VERCEL_TOKEN && "VERCEL_TOKEN"].filter(Boolean);
  if (missing.length) {
    console.log(`Deploy (${env}): not run. Missing ${missing.join(", ")}. Deployment and activation stay pending until Chris authorizes the isolated target and its credentials are set.`);
    return 2;
  }
  const runtimeEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(e)) if (v !== undefined && !DEPLOY_ONLY.has(k) && (k.startsWith("OV_") || FORWARDED.has(k))) runtimeEnv[k] = v;
  const host = new VercelHost({ token: e.VERCEL_TOKEN!, projectId: authorized!.project.id, accountId: authorized!.project.accountId, root });
  const report = await deploy(
    {
      env, authorized, adminDatabaseUrl: e.OV_DEPLOY_DATABASE_URL!, runtimeDatabaseUrl: e.OV_DATABASE_URL!, runtimeEnv,
      cronSecret: e.CRON_SECRET || null, recoveryToken: e.OV_RECOVERY_TOKEN || null, alertUrl: e.OV_ALERT_URL || null, modelCandidates: e.OV_MODEL_CANDIDATES || null,
      revision: revision(root),
    },
    { host, now: () => new Date(), fetch, log: (l) => console.log(redact(l)) },
  );
  console.log(report.ok ? `Deploy (${env}): activated at ${report.appUrl}.` : `Deploy (${env}): not activated.`);
  for (const p of report.pending) console.log(`Pending: ${p}`);
  return report.ok ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(`Deploy: error. ${redact(err instanceof Error ? err.message : String(err))}`);
    process.exit(1);
  },
);
