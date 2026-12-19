/**
 * What the dashboard's Accounts section offers for connecting: the provider sign-ins (and whether the host has their
 * app credentials), the providers that take a pasted key, the application keys, and the accounts found but not yet
 * bound. Reading this changes nothing.
 */
import { API_KEY_PROVIDERS, APP_KEYS, SIGN_INS, SIGN_IN_IDS, UNVERIFIED } from "../../connections/catalog";
import { oauthClientFromEnv, type Env } from "../../connections/config";
import { listCandidates, type CandidateView, type ConnectContext } from "../../connections/service";
import type { WebSession } from "../session";

export interface ConnectOptions {
  signIns: Array<{ id: string; title: string; products: string[]; configured: boolean; envKey: string }>;
  keyProviders: Array<{ id: string; title: string; secret: string; externalId: string; extra: Array<{ name: string; label: string }> }>;
  appKeys: Array<{ key: string; title: string; usedBy: string }>;
  unverified: Array<{ id: string; why: string }>;
  unbound: CandidateView[];
}

export async function connectOptions(x: Pick<ConnectContext, "db">, s: WebSession, env: Env): Promise<ConnectOptions> {
  const staff = s.isOwner || s.roles.length > 0;
  return {
    signIns: SIGN_IN_IDS.map((id) => ({ id, title: SIGN_INS[id].title, products: Object.keys(SIGN_INS[id].products), configured: !!oauthClientFromEnv(env, id), envKey: SIGN_INS[id].envKey })),
    keyProviders: Object.entries(API_KEY_PROVIDERS).map(([id, p]) => ({ id, title: p.title, secret: p.secret, externalId: p.externalId, extra: Object.entries(p.meta ?? {}).map(([name, label]) => ({ name, label })) })),
    appKeys: Object.entries(APP_KEYS).filter(([, k]) => !k.derivedFrom).map(([key, k]) => ({ key, title: k.title, usedBy: k.usedBy })),
    unverified: Object.entries(UNVERIFIED).map(([id, why]) => ({ id, why })),
    unbound: staff ? (await listCandidates(x, s)).filter((k) => !k.boundAccountId) : [],
  };
}
