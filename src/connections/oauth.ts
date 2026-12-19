/**
 * Authorization URLs, code exchange and token refresh for each sign-in, exactly as each provider documents them
 * (src/connections/catalog.ts lists the pages). Token values pass through here and go straight to the secret store;
 * nothing here logs, stores or returns a response body. A failure carries only the HTTP status and the provider's
 * error code when that code is a plain identifier.
 */
import { request, type HttpResult } from "../providers/http";
import type { Fetch, ProviderContext } from "../providers/types";
import { scopesFor, type SignInSpec } from "./catalog";

export interface OAuthClient {
  clientId: string;
  clientSecret: string;
  /** Meta: the Facebook Login for Business configuration id. */
  configId?: string;
}

export interface TokenSet {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: Date | null;
  refreshExpiresAt: Date | null;
  /** Scopes the provider reported as granted, or null when it reports none. */
  scopes: string[] | null;
  /** The provider's id for the authorizing user, when the token response names it (Threads user_id, TikTok open_id). */
  externalUser: string | null;
}

export type TokenResult =
  | { kind: "ok"; tokens: TokenSet }
  /** The provider refused the grant: the person has to reconnect. */
  | { kind: "refused"; status: number | string; code: string }
  /** Anything else (outage, timeout, configuration): retried on the next use. */
  | { kind: "failed"; status: number | string; code: string };

/** Meta's documented lifetime of a short-lived user token is one to two hours (Access Tokens page). */
const META_SHORT_LIVED_MAX_SECONDS = 2 * 3600;
const THREADS_GRAPH = "https://graph.threads.com";

export function authorizeUrl(signIn: SignInSpec, client: OAuthClient, input: { redirectUri: string; state: string; products: readonly string[]; codeChallenge: string | null }): string {
  const u = new URL(signIn.authorizeUrl);
  const p = u.searchParams;
  p.set(signIn.clientIdParam, client.clientId);
  p.set("redirect_uri", input.redirectUri);
  p.set("response_type", "code");
  p.set("state", input.state);
  if (signIn.id === "meta") {
    // Facebook Login for Business: the configuration carries the permissions.
    if (!client.configId) throw new Error("Meta needs a Facebook Login for Business configuration id");
    p.set("config_id", client.configId);
  } else {
    p.set("scope", scopesFor(signIn, input.products).join(signIn.scopeSeparator));
  }
  for (const [k, v] of Object.entries(signIn.authorizeParams)) p.set(k, v);
  if (signIn.pkce) {
    if (!input.codeChallenge) throw new Error(`${signIn.id} uses PKCE`);
    p.set("code_challenge", input.codeChallenge);
    p.set("code_challenge_method", "S256");
  }
  return u.toString();
}

function ctxFor(fetch: Fetch, now: () => Date): ProviderContext {
  return { fetch, baseUrl: () => "https://token.invalid", credential: async () => null, now };
}

const basic = (c: OAuthClient) => `Basic ${Buffer.from(`${c.clientId}:${c.clientSecret}`).toString("base64")}`;

/** The provider's error code, only when it is a plain identifier (never free text, which may echo input). */
export function safeErrorCode(r: HttpResult): string {
  if (r.kind === "transport") return r.error;
  const b = r.body;
  let code: unknown = null;
  if (b && typeof b === "object") {
    if (typeof b.error === "string") code = b.error;
    else if (b.error && typeof b.error === "object" && b.error.code !== undefined) code = `graph_${b.error.code}`;
    else if (typeof b.code === "string" || typeof b.code === "number") code = String(b.code);
  }
  return typeof code === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(code) ? code : "unknown";
}

const REFUSALS = new Set(["invalid_grant", "graph_190"]);

function secondsToDate(now: Date, v: unknown): Date | null {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? new Date(now.getTime() + n * 1000) : null;
}

function parseScopes(v: unknown): string[] | null {
  if (typeof v !== "string" || !v.trim()) return null;
  return v.split(/[\s,]+/).filter(Boolean);
}

/** A big numeric id read from the raw text, so JSON number rounding never changes it (Threads user_id). */
function rawId(text: string, field: string): string | null {
  const m = new RegExp(`"${field}"\\s*:\\s*"?(\\d+)"?`).exec(text);
  return m ? m[1]! : null;
}

function classify(r: HttpResult, now: Date): TokenResult {
  if (r.kind === "transport") return { kind: "failed", status: r.error, code: r.error };
  const b = r.body;
  if (r.status >= 200 && r.status < 300 && b && typeof b === "object" && typeof b.access_token === "string" && b.access_token) {
    return {
      kind: "ok",
      tokens: {
        accessToken: b.access_token,
        refreshToken: typeof b.refresh_token === "string" && b.refresh_token ? b.refresh_token : null,
        expiresAt: secondsToDate(now, b.expires_in),
        refreshExpiresAt: secondsToDate(now, b.refresh_token_expires_in ?? b.refresh_expires_in),
        scopes: parseScopes(b.scope),
        externalUser: rawId(r.text, "user_id") ?? (typeof b.open_id === "string" && b.open_id ? b.open_id : null),
      },
    };
  }
  const code = safeErrorCode(r);
  if (REFUSALS.has(code) || r.status === 401) return { kind: "refused", status: r.status, code };
  return { kind: "failed", status: r.status, code };
}

async function post(fetch: Fetch, now: Date, url: string, form: Record<string, string>, headers: Record<string, string> = {}): Promise<HttpResult> {
  return request(ctxFor(fetch, () => now), { hostKey: "oauth", path: url, method: "POST", form, headers });
}

async function get(fetch: Fetch, now: Date, url: string, query: Record<string, string>): Promise<HttpResult> {
  return request(ctxFor(fetch, () => now), { hostKey: "oauth", path: url, method: "GET", query });
}

/** Exchange an authorization code (and, where documented, trade the result for a long-lived token). */
export async function exchangeCode(fetch: Fetch, signIn: SignInSpec, client: OAuthClient, input: { code: string; redirectUri: string; codeVerifier: string | null; products: readonly string[]; now: Date }): Promise<TokenResult> {
  const { code, redirectUri, now } = input;
  const verifier: Record<string, string> = signIn.pkce ? { code_verifier: input.codeVerifier ?? "" } : {};
  switch (signIn.id) {
    case "meta": {
      const short = classify(await get(fetch, now, signIn.tokenUrl, { client_id: client.clientId, redirect_uri: redirectUri, client_secret: client.clientSecret, code }), now);
      if (short.kind !== "ok") return short;
      const lifetime = short.tokens.expiresAt ? (short.tokens.expiresAt.getTime() - now.getTime()) / 1000 : null;
      if (lifetime === null || lifetime > META_SHORT_LIVED_MAX_SECONDS) return short; // already long-lived or non-expiring
      return classify(await get(fetch, now, signIn.tokenUrl, { grant_type: "fb_exchange_token", client_id: client.clientId, client_secret: client.clientSecret, fb_exchange_token: short.tokens.accessToken }), now);
    }
    case "threads": {
      const short = classify(await post(fetch, now, signIn.tokenUrl, { client_id: client.clientId, client_secret: client.clientSecret, code, grant_type: "authorization_code", redirect_uri: redirectUri }), now);
      if (short.kind !== "ok") return short;
      const long = classify(await get(fetch, now, `${THREADS_GRAPH}/access_token`, { grant_type: "th_exchange_token", client_secret: client.clientSecret, access_token: short.tokens.accessToken }), now);
      return long.kind === "ok" ? { kind: "ok", tokens: { ...long.tokens, externalUser: short.tokens.externalUser } } : long;
    }
    case "x":
      return classify(await post(fetch, now, signIn.tokenUrl, { code, grant_type: "authorization_code", redirect_uri: redirectUri, ...verifier }, { authorization: basic(client) }), now);
    case "pinterest":
      return classify(await post(fetch, now, signIn.tokenUrl, { grant_type: "authorization_code", code, redirect_uri: redirectUri }, { authorization: basic(client) }), now);
    case "tiktok":
      return classify(await post(fetch, now, signIn.tokenUrl, { client_key: client.clientId, client_secret: client.clientSecret, code, grant_type: "authorization_code", redirect_uri: redirectUri }), now);
    case "microsoft":
      return classify(await post(fetch, now, signIn.tokenUrl, { client_id: client.clientId, scope: scopesFor(signIn, input.products).join(" "), code, redirect_uri: redirectUri, grant_type: "authorization_code", client_secret: client.clientSecret, ...verifier }), now);
    case "google":
    case "linkedin":
      return classify(await post(fetch, now, signIn.tokenUrl, { code, client_id: client.clientId, client_secret: client.clientSecret, redirect_uri: redirectUri, grant_type: "authorization_code", ...verifier }), now);
  }
}

/**
 * Renew an access token. `secret` is the refresh token, or for Threads the long-lived token itself. Meta has no
 * refresh API and is refused here.
 */
export async function refreshTokens(fetch: Fetch, signIn: SignInSpec, client: OAuthClient, input: { secret: string; products: readonly string[]; now: Date }): Promise<TokenResult> {
  const { secret, now } = input;
  switch (signIn.id) {
    case "meta":
      return { kind: "failed", status: "not_refreshable", code: "not_refreshable" };
    case "threads":
      return classify(await get(fetch, now, `${THREADS_GRAPH}/refresh_access_token`, { grant_type: "th_refresh_token", access_token: secret }), now);
    case "x":
    case "pinterest":
      return classify(await post(fetch, now, signIn.tokenUrl, { grant_type: "refresh_token", refresh_token: secret }, { authorization: basic(client) }), now);
    case "tiktok":
      return classify(await post(fetch, now, signIn.tokenUrl, { client_key: client.clientId, client_secret: client.clientSecret, grant_type: "refresh_token", refresh_token: secret }), now);
    case "microsoft":
      return classify(await post(fetch, now, signIn.tokenUrl, { client_id: client.clientId, scope: scopesFor(signIn, input.products).join(" "), refresh_token: secret, grant_type: "refresh_token", client_secret: client.clientSecret }), now);
    case "google":
    case "linkedin":
      return classify(await post(fetch, now, signIn.tokenUrl, { grant_type: "refresh_token", refresh_token: secret, client_id: client.clientId, client_secret: client.clientSecret }), now);
  }
}
