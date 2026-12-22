/**
 * The settings `pnpm overvoid:deploy` installs on the host from the environment the command runs in. Only the settings
 * named here are installed, each one the app reads at run time (D-052): nothing is forwarded because of its prefix, so
 * a deploy-time credential or an unrelated OV_* variable in the operator's shell never reaches the app. The deploy
 * command sets its own settings (database connection, environment, tokens) itself. An empty value counts as unset.
 */
import { SIGN_INS } from "../connections/catalog";
import { hostSettingNames } from "../providers/registry";

/** Used by the deploy command itself and never installed on the host as given (the command installs what it needs). */
export const DEPLOY_ONLY = new Set(["OV_AUTHORIZED_TARGET", "OV_DEPLOY_DATABASE_URL", "OV_MODEL_CANDIDATES", "OV_MODEL_ALIASES", "OV_DATABASE_URL", "CRON_SECRET", "OV_RECOVERY_TOKEN", "OV_ALERT_URL", "OV_OWNER_EMAIL"]);

const OAUTH_SECRETS = Object.values(SIGN_INS).map((s) => `OV_OAUTH_${s.envKey}_CLIENT_SECRET`);

/** Credentials among the allowed settings: stored write-only on the host (Vercel "sensitive"). */
export const SENSITIVE_RUNTIME: ReadonlySet<string> = new Set(["OV_STATE_SECRET", "SUPABASE_SECRET_KEY", "AI_GATEWAY_API_KEY", ...OAUTH_SECRETS]);

/** Every operator-supplied setting the app reads at run time. */
export const RUNTIME_ALLOWLIST: ReadonlySet<string> = new Set([
  // Sign-in, public address, connections' OAuth state.
  "OV_AUTH", "OV_PUBLIC_URL", "OV_STATE_SECRET", "SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY", "SUPABASE_SECRET_KEY",
  // Models: the provider, and its key where the host has no native authentication (on Vercel the gateway uses OIDC).
  "OV_MODEL_PROVIDER", "OV_CMO_MODEL", "AI_GATEWAY_API_KEY",
  // Database pool, media, links, the marketing site and first-party events.
  "OV_DB_POOL_MAX", "OV_MEDIA_BUCKET", "OV_FFMPEG_PATH", "OV_FFPROBE_PATH", "OV_SHORT_LINK_BASE", "OV_SITE_ORIGIN", "OV_EVENT_ORIGINS",
  // Each sign-in's OAuth client, and each provider host that has no documented default.
  "OV_OAUTH_META_CONFIG_ID", ...Object.values(SIGN_INS).map((s) => `OV_OAUTH_${s.envKey}_CLIENT_ID`), ...OAUTH_SECRETS,
  ...hostSettingNames(),
]);

export function runtimeEnvFrom(e: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(e)) if (v !== undefined && v !== "" && RUNTIME_ALLOWLIST.has(k)) out[k] = v;
  return out;
}
