/**
 * Staging only (the "Deploy and activate" workflow runs it before the deploy): exports to the following steps each
 * setting kept in the authorized staging Vercel project's encrypted environment that the workflow's own secrets left
 * unset. Those settings sit on the project's development target, which no deployment receives; the deploy then copies
 * what the app needs to the production target as before.
 *
 * Why: the session that prepares staging reaches the Vercel and Supabase APIs only through a proxy that injects their
 * tokens and refuses raw database connections, and it can neither write GitHub secrets nor start a workflow. It stores
 * the values it created (database URLs with a password it generated and never displayed, the Supabase keys, the OAuth
 * state secret) in the host's secret store instead, and GitHub needs only VERCEL_TOKEN, OV_AUTHORIZED_TARGET and
 * OV_OWNER_EMAIL. Nothing here changes what the deploy checks: the authorization still comes only from the workflow's
 * own OV_AUTHORIZED_TARGET secret, never from the target it authorizes, and production never reads settings this way.
 *
 * Values are masked in the workflow log before they are exported and are never printed.
 */
import { appendFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { parseAuthorizedTarget } from "../src/deploy/deploy";

/** Settings that may come from the staging project; the authorization and the host token never do. */
const READABLE = /^(OV_[A-Z0-9_]+|SUPABASE_[A-Z0-9_]+|AI_GATEWAY_API_KEY|CRON_SECRET)$/;
const NEVER = new Set(["OV_AUTHORIZED_TARGET", "VERCEL_TOKEN"]);

async function main(): Promise<number> {
  const e = process.env;
  const target = parseAuthorizedTarget(e.OV_AUTHORIZED_TARGET);
  if (!target || target.env !== "staging") {
    console.log("Staging settings: not read (OV_AUTHORIZED_TARGET is not an authorized staging target).");
    return 0;
  }
  if (!e.VERCEL_TOKEN) {
    console.log("Staging settings: not read (no VERCEL_TOKEN).");
    return 0;
  }
  const out = e.GITHUB_ENV;
  if (!out) throw new Error("GITHUB_ENV is not set: this runs only inside the workflow");
  const api = (p: string) => {
    const u = new URL(p, "https://api.vercel.com");
    if (target.project.accountId.startsWith("team_")) u.searchParams.set("teamId", target.project.accountId);
    return u.toString();
  };
  const get = async (p: string) => {
    const r = await fetch(api(p), { headers: { authorization: `Bearer ${e.VERCEL_TOKEN}` } });
    if (!r.ok) throw new Error(`Vercel GET ${p.split("?")[0]} answered ${r.status}`);
    return (await r.json()) as any;
  };
  const id = encodeURIComponent(target.project.id);
  const list = await get(`/v9/projects/${id}/env`);
  const exported: string[] = [];
  const kept: string[] = [];
  for (const env of (list?.envs ?? []) as Array<{ id: string; key: string; target?: string[] }>) {
    if (!env.target?.includes("development") || NEVER.has(env.key) || !READABLE.test(env.key)) continue;
    if (e[env.key]) {
      kept.push(env.key);
      continue;
    }
    const one = await get(`/v1/projects/${id}/env/${encodeURIComponent(env.id)}`);
    const value = String(one?.value ?? "");
    if (!one?.decrypted || !value) continue;
    // Mask first, so the value can never appear in the log, then hand it to the following steps.
    for (const line of value.split(/\r?\n/)) if (line) console.log(`::add-mask::${line}`);
    const delimiter = `OV_${randomUUID()}`;
    appendFileSync(out, `${env.key}<<${delimiter}\n${value}\n${delimiter}\n`);
    exported.push(env.key);
  }
  console.log(`Staging settings from ${target.project.name}: ${exported.length ? exported.sort().join(", ") : "none"}${kept.length ? `; kept the workflow's own ${kept.sort().join(", ")}` : ""}.`);
  return 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(`Staging settings: ${String(err?.message ?? err)}`);
    process.exit(1);
  },
);
