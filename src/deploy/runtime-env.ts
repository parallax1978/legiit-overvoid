/**
 * The settings `pnpm overvoid:deploy` installs on the host, taken from the environment the command runs in (a shell,
 * or the "Deploy and activate" GitHub Action, which names each secret it passes in .github/workflows/deploy.yml).
 * Every OV_* setting and the few forwarded provider names are installed; the deploy command's own settings are not.
 * An empty value counts as unset: a CI runner passes every secret the workflow names, set or not.
 */

/** Used by the deploy command itself and never installed on the host as given (the command installs what it needs). */
export const DEPLOY_ONLY = new Set(["OV_AUTHORIZED_TARGET", "OV_DEPLOY_DATABASE_URL", "OV_MODEL_CANDIDATES", "OV_MODEL_ALIASES", "OV_DATABASE_URL", "CRON_SECRET", "OV_RECOVERY_TOKEN", "OV_ALERT_URL", "OV_OWNER_EMAIL"]);

/** Settings without the OV_ prefix that the app reads (model provider key, media store). */
export const FORWARDED = new Set(["AI_GATEWAY_API_KEY", "SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY", "SUPABASE_SECRET_KEY"]);

export function runtimeEnvFrom(e: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(e)) if (v !== undefined && v !== "" && !DEPLOY_ONLY.has(k) && (k.startsWith("OV_") || FORWARDED.has(k))) out[k] = v;
  return out;
}
