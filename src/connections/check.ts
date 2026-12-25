/**
 * Read-only checks of a credential before it is stored (D-069). A value the provider refuses is never saved over a
 * working one, and the person is told what to fix in a sentence. Nothing here posts, sends, buys or changes anything
 * at a provider; the one exception is the alert destination, whose check is the test message the owner asked for.
 *
 *   passed       the provider accepted the credential
 *   refused      the provider said it is wrong
 *   unconfirmed  the provider offers no way to tell yet, or could not be reached: saved, and said so plainly
 */
import { directAlertBody } from "../runtime/alert-body";
import { request, type HttpResult } from "../providers/http";
import { ADAPTERS, productionBaseUrl } from "../providers/registry";
import type { Fetch, ProviderContext } from "../providers/types";
import { API_KEY_PROVIDERS, SIGN_INS, type SignInId } from "./catalog";
import type { Env } from "./config";
import { redirectUri } from "./config";
import { integrationFor } from "./integrations";
import { exchangeCode, safeErrorCode, type OAuthClient } from "./oauth";
import { alertKind } from "./settings";

export type CheckOutcome = "passed" | "refused" | "unconfirmed";
export interface CheckResult {
  outcome: CheckOutcome;
  detail: string;
}

export interface CheckContext {
  fetch: Fetch;
  env: Env;
  now: Date;
  target: "real" | "emulator";
}

const passed = (detail: string): CheckResult => ({ outcome: "passed", detail });
const refused = (detail: string): CheckResult => ({ outcome: "refused", detail });
const unconfirmed = (detail: string): CheckResult => ({ outcome: "unconfirmed", detail });

function providerCtx(x: CheckContext, credential: (id: string) => string | null): ProviderContext {
  return { fetch: x.fetch, baseUrl: (k) => productionBaseUrl(k, x.env, x.target), credential: async (id) => credential(id), now: () => x.now };
}

const UNREACHABLE = "could not be reached just now, so this is not confirmed yet. Press Check again in a few minutes.";

/** What to do about a failed key check, by the adapter's own failure class. */
function explain(title: string, detail: string): CheckResult {
  const cls = /^([a-z_]+):/.exec(detail)?.[1] ?? "";
  if (cls === "auth_expired" || cls === "missing_credential") return refused(`${title} did not accept this key. Copy it again from ${title}, or create a new one: some providers show a key only once.`);
  if (cls === "setup_required" || cls === "policy_denial" || cls === "hard_refusal") return refused(`${title} accepted the key but does not allow it to do this. Give the key the permissions listed in the steps above, then try again.`);
  if (cls === "plan_limit") return refused(`${title} says this account's plan does not include API access.`);
  if (cls === "rate_limited") return unconfirmed(`${title} is limiting requests right now, so this is not confirmed yet. Press Check again later.`);
  if (cls === "transient" || cls === "timeout_unknown_outcome") return unconfirmed(`${title} ${UNREACHABLE}`);
  if (cls === "not_found") return refused(`${title} was reached but nothing was found for the account you entered. Check the account name or ID.`);
  if (!cls) return refused(`${title}: ${detail}.`);
  return refused(`${title} refused the request. Check the key and the account you entered.`);
}

/** The read operation used to check a pasted key; the adapter's own probe makes the request. */
export async function checkApiKey(x: CheckContext, input: { provider: string; externalId: string; secret: string; meta?: Record<string, string> }): Promise<CheckResult> {
  const title = integrationFor({ provider: input.provider })?.title ?? API_KEY_PROVIDERS[input.provider]?.title ?? input.provider;
  // The site API accepts exactly the stored key, so there is nothing to ask before it is stored.
  if (input.provider === "site") return input.secret.length >= 32 ? unconfirmed("The key is saved. The site itself confirms it at the next check.") : refused("The site key must be at least 32 characters. Use the button that creates one for you.");
  if (input.provider === "ai_answers") return checkAppKey(x, `ai:${input.externalId}`, input.secret);
  const adapter = ADAPTERS.find((a) => a.id === input.provider);
  const operation = adapter?.operations.find((o) => o.isRead)?.id ?? adapter?.operations[0]?.id;
  if (!adapter?.probe || !operation) return unconfirmed(`${title} offers no way to check a key in advance. It is confirmed the first time it is used.`);
  const account = "entered";
  const ctx = providerCtx(x, (id) => (id === account ? input.secret : id === `${account}:x-domain` ? (input.meta?.x_domain ?? null) : null));
  try {
    const r = await adapter.probe(ctx, { operation, accountId: account, externalAccountId: input.externalId });
    // Matomo's check reports what it found (version, site, time zone, ecommerce, goals): the owner's first real reading.
    if (r.ok) return passed(input.provider === "matomo" ? `${title} accepted the token. ${r.detail}` : `${title} accepted the key.`);
    return explain(title, r.detail);
  } catch (e) {
    if ((e as { hostKey?: unknown }).hostKey) return unconfirmed(`${title}'s address is not set yet, so the key is saved but not confirmed. Add the address first.`);
    return unconfirmed(`${title} ${UNREACHABLE}`);
  }
}

const status = (r: HttpResult) => (r.kind === "response" ? r.status : 0);

/** One harmless read per application key, where the provider documents one. */
export async function checkAppKey(x: CheckContext, key: string, secret: string): Promise<CheckResult> {
  const ctx = providerCtx(x, () => secret);
  const ask = async (title: string, req: Parameters<typeof request>[1], refusedWhen: (r: HttpResult) => boolean): Promise<CheckResult> => {
    let r: HttpResult;
    try {
      r = await request(ctx, { ...req, timeoutMs: 15_000 });
    } catch {
      return unconfirmed(`${title} ${UNREACHABLE}`);
    }
    if (r.kind === "transport" || r.status >= 500) return unconfirmed(`${title} ${UNREACHABLE}`);
    if (r.status === 401 || refusedWhen(r)) return refused(`${title} did not accept this key. Copy the whole key again, or create a new one.`);
    if (r.status >= 200 && r.status < 300) return passed(`${title} accepted the key.`);
    if (r.status === 429) return unconfirmed(`${title} accepted the request but is limiting it right now. Press Check again later.`);
    return unconfirmed(`${title} answered with code ${r.status}, which does not settle whether the key is right. It is confirmed the first time it is used.`);
  };
  switch (key) {
    case "app:x":
      return ask("X", { hostKey: "x", path: "/2/usage/tweets", token: secret }, () => false);
    case "app:youtube":
      return ask("YouTube", { hostKey: "youtube", path: "/youtube/v3/i18nLanguages", query: { part: "snippet", key: secret } }, (r) => status(r) === 400 && r.kind === "response" && /API key not valid|API_KEY_INVALID/i.test(r.text));
    case "ai:openai":
      return ask("OpenAI", { hostKey: "openai", path: "/v1/models", token: secret }, () => false);
    case "ai:anthropic":
      return ask("Anthropic", { hostKey: "anthropic", path: "/v1/models", headers: { "x-api-key": secret, "anthropic-version": "2023-06-01" } }, () => false);
    case "ai:perplexity":
      return unconfirmed("Perplexity charges for every request, so the key is not tested here. It is confirmed the first time the question panel runs.");
    case "app:microsoftads":
      return unconfirmed("Microsoft only checks a developer token together with a connected ad account. It is confirmed after you connect one.");
    default:
      return unconfirmed("There is no way to check this key in advance. It is confirmed the first time it is used.");
  }
}

/** Codes that mean the provider did not recognise the app itself. */
const CLIENT_REFUSED = new Set(["invalid_client", "unauthorized_client", "graph_1", "graph_101", "graph_190"]);

/**
 * Ask the provider's token endpoint about the app. Where the provider documents an app-only grant (Meta, TikTok) the
 * answer is exact. Elsewhere an authorization code that cannot exist is offered: a provider that knows the app
 * complains about the code, one that does not complains about the app.
 */
export async function checkOAuthClient(x: CheckContext, id: SignInId, client: OAuthClient): Promise<CheckResult> {
  const signIn = SIGN_INS[id];
  const title = signIn.title;
  const wrong = refused(`${title} did not recognise these app details. Check that the ID and the secret were copied from the same app, and that the secret is the current one.`);
  try {
    if (id === "meta") {
      const r = await request(providerCtx(x, () => null), { hostKey: "oauth", path: signIn.tokenUrl, query: { client_id: client.clientId, client_secret: client.clientSecret, grant_type: "client_credentials" }, timeoutMs: 15_000 });
      return answer(r);
    }
    if (id === "tiktok") {
      const r = await request(providerCtx(x, () => null), { hostKey: "oauth", path: signIn.tokenUrl, method: "POST", form: { client_key: client.clientId, client_secret: client.clientSecret, grant_type: "client_credentials" }, timeoutMs: 15_000 });
      return answer(r);
    }
    const r = await exchangeCode(x.fetch, signIn, client, { code: "overvoid-app-check", redirectUri: redirectUri(x.env, id), codeVerifier: "overvoid-app-check-verifier-that-matches-nothing", products: Object.keys(signIn.products), now: x.now });
    if (r.kind === "ok") return passed(`${title} accepted the app details.`);
    if (r.code === "invalid_grant") return passed(`${title} recognised the app. The next step is to connect the account.`);
    if (r.code === "redirect_uri_mismatch") return refused(`${title} recognised the app, but the callback address is not on it yet. Copy the callback address from the step above into the app, wait a few minutes, then check again.`);
    if (CLIENT_REFUSED.has(r.code) || r.status === 401) return wrong;
    if (typeof r.status !== "number" || r.status >= 500) return unconfirmed(`${title} ${UNREACHABLE}`);
    return unconfirmed(`${title} does not confirm app details on their own. Press Connect to find out whether they work.`);
  } catch {
    return unconfirmed(`${title} ${UNREACHABLE}`);
  }
  function answer(r: HttpResult): CheckResult {
    if (r.kind === "transport" || r.status >= 500) return unconfirmed(`${title} ${UNREACHABLE}`);
    if (r.status < 300 && typeof r.body?.access_token === "string") return passed(`${title} accepted the app details.`);
    const code = safeErrorCode(r);
    return CLIENT_REFUSED.has(code) || r.status === 401 || r.status === 400 ? wrong : unconfirmed(`${title} answered with code ${r.status}, which does not settle whether the details are right. Press Connect to find out.`);
  }
}

/** Sends one test message, so its arrival is the proof. Only on the owner's own click. */
export async function checkAlertUrl(x: Pick<CheckContext, "fetch" | "now">, url: string): Promise<CheckResult> {
  const kind = alertKind(url);
  const name = kind === "Webhook" ? "The alert address" : kind;
  try {
    const res = await x.fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(directAlertBody(url, { source: "legiit-overvoid", path: "dashboard", kind: "test", state: "test", detail: {}, at: x.now.toISOString() })) });
    if (res.ok) return passed(`${name} accepted a test message. Check that it arrived in the channel you chose.`);
    if (res.status === 404 || res.status === 410 || res.status === 403 || res.status === 401) return refused(`${name} says this webhook does not exist or was switched off (code ${res.status}). Create a new one and paste its address.`);
    if (res.status === 400) return refused(`${name} did not accept the test message (code 400). Copy the whole webhook address again.`);
    return unconfirmed(`${name} answered with code ${res.status}. The address is saved; press Send a test message to try again.`);
  } catch {
    return unconfirmed(`${name} ${UNREACHABLE}`);
  }
}

/** A read of the key's own credit balance: free, and refused for a wrong key. */
export async function checkGatewayKey(x: Pick<CheckContext, "fetch" | "now">, key: string): Promise<CheckResult> {
  try {
    const res = await x.fetch("https://ai-gateway.vercel.sh/v1/credits", { headers: { authorization: `Bearer ${key}`, accept: "application/json" } });
    if (res.ok) return passed("AI Gateway accepted the key.");
    if (res.status === 401 || res.status === 403) return refused("AI Gateway did not accept this key. The app keeps using its own sign-in, which is unchanged.");
    return unconfirmed(`AI Gateway answered with code ${res.status}, so the key is not confirmed.`);
  } catch {
    return unconfirmed(`AI Gateway ${UNREACHABLE}`);
  }
}
