/**
 * pnpm overvoid:deploy --env staging|production   (plan section 14; logic in src/deploy/deploy.ts)
 *
 * Installs or updates Overvoid in the one isolated target Chris authorized for the environment, then proves the
 * installation and reports the operating stages (plan sections 14 and 19). Running it again changes nothing; after an
 * interruption it resumes. It records no account grant, so a successful installation normally reports activation as
 * pending: nothing is published until a person grants an account on the dashboard, that account's operations pass their
 * checks and the models the work needs are certified. The command's own pulse is a manual call and never counts as a
 * scheduled cycle.
 *
 * Settings (from the environment; values are never printed):
 *   OV_AUTHORIZED_TARGET     JSON: {"env","host":"vercel","plan","project":{"id","name","accountId"},"databaseRef","appUrl","domains":[]}
 *                            "domains" lists every domain the project may serve, including its own *.vercel.app domain
 *                            and the host of appUrl; a project carrying any other domain is refused before any change.
 *                            "databaseRef" is the Supabase project reference (or, elsewhere, the database's name); every
 *                            database access below must reach that one database, checked before anything is written.
 *
 * Database access, one of (D-052):
 *   (default)                the Supabase Management API of databaseRef: migrations and installation run as atomic
 *                            requests, and the app gets its own least-privilege login role through the project's
 *                            transaction pooler. SUPABASE_ACCESS_TOKEN authenticates; where the network proxy already
 *                            holds the Supabase credential (a Claude Code cloud session), nothing needs to be set.
 *   OV_DEPLOY_DATABASE_URL + OV_DATABASE_URL   a direct connection for migrations and the app's own connection (local
 *                            databases and tests).
 *
 *   VERCEL_TOKEN             the Vercel credential for the authorized account; as above, not needed where the proxy holds it
 *   CRON_SECRET, OV_RECOVERY_TOKEN   optional: otherwise kept in (or generated once into) the database vault
 *   OV_ALERT_URL             the alert destination Chris chose (optional; pending until set)
 *   OV_OWNER_EMAIL           the owner's sign-in address, recorded once as the dashboard's owner (never changed later)
 *   OV_MODEL_CANDIDATES      model ids for the private gate (optional; see pnpm eval:gate)
 *   OV_MODEL_ALIASES         served ids the provider documents for a requested model id, each with its source (optional)
 *
 * Provider rates come from config/cost-rates.json (each with its source and date) and are installed as cost.rates.
 *
 *   The app's own settings are installed on the host only when named in src/deploy/runtime-env.ts (RUNTIME_ALLOWLIST);
 *   credentials among them are stored as sensitive. Settings already on the host stay as they are. On Vercel the AI
 *   Gateway authenticates with the deployment's OIDC token, so AI_GATEWAY_API_KEY is never installed there.
 *
 * No credential for Vercel or Supabase themselves is ever installed on the host or stored in the repository.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { redact } from "../src/core/redact";
import { deploy, parseAuthorizedTarget, reportLines, type ManagementAccess } from "../src/deploy/deploy";
import { SUPABASE_API, SupabaseSql } from "../src/deploy/management-sql";
import { VercelHost } from "../src/deploy/vercel";
import { runtimeEnvFrom } from "../src/deploy/runtime-env";
import type { DeployEnv } from "../src/deploy/types";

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
  const direct = !!e.OV_DEPLOY_DATABASE_URL;
  const missing = [!authorized && "OV_AUTHORIZED_TARGET", direct && !e.OV_DATABASE_URL && "OV_DATABASE_URL"].filter(Boolean);
  if (missing.length) {
    console.log(`Deploy (${env}): not run. Missing ${missing.join(", ")}. Installation, deployment and activation stay pending until Chris authorizes the isolated target.`);
    return 2;
  }
  // An empty value is unset, so it is never installed on the host. On Vercel the gateway uses the deployment's OIDC token.
  const runtimeEnv = runtimeEnvFrom(e);
  if (authorized!.host === "vercel" && runtimeEnv.AI_GATEWAY_API_KEY) {
    delete runtimeEnv.AI_GATEWAY_API_KEY;
    console.log("AI_GATEWAY_API_KEY is not installed: on Vercel the AI Gateway authenticates with the deployment's OIDC token.");
  }
  // Where a network proxy supplies the provider credentials, any placeholder works (Vercel's CLI refuses one with "-").
  const host = new VercelHost({ token: e.VERCEL_TOKEN || "suppliedbynetworkproxy", projectId: authorized!.project.id, accountId: authorized!.project.accountId, root });
  const management = direct ? undefined : supabaseManagement(authorized!.databaseRef, e.SUPABASE_ACCESS_TOKEN || "suppliedbynetworkproxy");
  const report = await deploy(
    {
      env, authorized, adminDatabaseUrl: e.OV_DEPLOY_DATABASE_URL || undefined, runtimeDatabaseUrl: direct ? e.OV_DATABASE_URL : undefined, management, runtimeEnv,
      cronSecret: e.CRON_SECRET || null, recoveryToken: e.OV_RECOVERY_TOKEN || null, alertUrl: e.OV_ALERT_URL || null, ownerEmail: e.OV_OWNER_EMAIL || null, modelCandidates: e.OV_MODEL_CANDIDATES || null, modelAliases: e.OV_MODEL_ALIASES || null,
      costRates: JSON.parse(readFileSync(path.join(root, "config", "cost-rates.json"), "utf8")) as unknown,
      revision: revision(root),
    },
    { host, now: () => new Date(), fetch, log: (l) => console.log(redact(l)) },
  );
  // Installed and deployed is success even while activation and the later stages are pending; each stage is printed
  // with its evidence and evidence class, or with what it waits for.
  for (const line of reportLines(report)) console.log(redact(line));
  return report.ok ? 0 : 1;
}

/** The Management API of one Supabase project: its database, and its transaction pooler for the app (D-052). */
function supabaseManagement(ref: string, token: string): ManagementAccess {
  return {
    ref,
    open: () => new SupabaseSql({ ref, token }),
    async pooler() {
      const res = await fetch(`${SUPABASE_API}/v1/projects/${encodeURIComponent(ref)}/config/database/pooler`, { headers: { authorization: `Bearer ${token}` } });
      if (!res.ok) throw new Error(`the Supabase Management API answered ${res.status} for the project's pooler settings`);
      const list = (await res.json()) as Array<{ database_type?: string; pool_mode?: string; db_host?: string; db_port?: number; db_name?: string }>;
      const p = (Array.isArray(list) ? list : [list]).find((x) => x.database_type === "PRIMARY" && x.pool_mode === "transaction");
      if (!p?.db_host || !p.db_port || !p.db_name) throw new Error("the project has no transaction pooler for its primary database");
      return { host: p.db_host, port: p.db_port, database: p.db_name };
    },
  };
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(`Deploy: error. ${redact(err instanceof Error ? err.message : String(err))}`);
    process.exit(1);
  },
);
