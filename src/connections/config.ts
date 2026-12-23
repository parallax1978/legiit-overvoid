/**
 * Connection settings: what the owner entered on the dashboard laid over the host's environment
 * (src/connections/settings.ts). Values are never logged or returned.
 *
 *   OV_PUBLIC_URL                          the deployment's public origin (redirect URIs are built from it)
 *   OV_STATE_SECRET                        HMAC key for OAuth state and PKCE verifiers (at least 32 characters)
 *   OV_OAUTH_<SIGNIN>_CLIENT_ID / _SECRET  the OAuth client of each sign-in (GOOGLE, META, THREADS, X, LINKEDIN,
 *                                          TIKTOK, PINTEREST, MICROSOFT)
 *   OV_OAUTH_META_CONFIG_ID                the Facebook Login for Business configuration id
 */
import { SIGN_INS, type SignInId } from "./catalog";
import type { OAuthClient } from "./oauth";
import { MIN_STATE_SECRET_LENGTH } from "./state";

export class ConnectNotConfigured extends Error {
  readonly status = 503;
}

export type Env = Record<string, string | undefined>;

export function oauthClientFromEnv(env: Env, signIn: SignInId): OAuthClient | null {
  const k = SIGN_INS[signIn].envKey;
  const clientId = env[`OV_OAUTH_${k}_CLIENT_ID`];
  const clientSecret = env[`OV_OAUTH_${k}_CLIENT_SECRET`];
  if (!clientId || !clientSecret) return null;
  const configId = signIn === "meta" ? env.OV_OAUTH_META_CONFIG_ID : undefined;
  return configId ? { clientId, clientSecret, configId } : { clientId, clientSecret };
}

export function requireClient(env: Env, signIn: SignInId): OAuthClient {
  const c = oauthClientFromEnv(env, signIn);
  if (!c) throw new ConnectNotConfigured(`${SIGN_INS[signIn].title} needs its app details first: open its setup under Accounts and enter the app's ID and secret.`);
  if (signIn === "meta" && !c.configId) throw new ConnectNotConfigured("Meta needs its configuration ID first: open Facebook and Instagram under Accounts and enter the number of the Facebook Login for Business configuration.");
  return c;
}

export function stateSecret(env: Env): string {
  const s = env.OV_STATE_SECRET;
  if (!s || s.length < MIN_STATE_SECRET_LENGTH) throw new ConnectNotConfigured(`OV_STATE_SECRET must be set to at least ${MIN_STATE_SECRET_LENGTH} characters`);
  return s;
}

/** The callback URL registered with each provider: `${OV_PUBLIC_URL}/api/connect/<sign-in>/callback`. */
export function redirectUri(env: Env, signIn: SignInId): string {
  const base = env.OV_PUBLIC_URL;
  if (!base) throw new ConnectNotConfigured("OV_PUBLIC_URL is not set");
  const u = new URL(base);
  const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
  if (u.protocol !== "https:" && !(local && u.protocol === "http:")) throw new ConnectNotConfigured("OV_PUBLIC_URL must be https");
  return `${u.origin}/api/connect/${signIn}/callback`;
}

export function publicOrigin(env: Env): string | null {
  try {
    return env.OV_PUBLIC_URL ? new URL(env.OV_PUBLIC_URL).origin : null;
  } catch {
    return null;
  }
}
