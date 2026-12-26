/**
 * Dashboard server functions for connections. Each checks the person's role itself (operator, or the owner), runs
 * its database work as the dashboard role with the person recorded, and returns no secret, reference name or
 * response body. Connecting, storing a key and binding an asset never create a grant: the standing account grant is
 * a separate act (owner decision 28).
 *
 *   startConnect     begin an OAuth sign-in for one identity; returns the provider's authorization URL
 *   completeConnect  finish it from the callback: exchange the code, store the tokens, record candidates
 *   storeApiKey      store a pasted key for an API-key provider and record the asset as a candidate
 *   storeAppKey      store an application key (app:x, app:youtube, …); removeAppKey deletes one
 *   disconnect       revoke a connection: delete its secrets, set its operations to needs_connection
 *   listConnections  connections without secrets; listCandidates the assets found for them
 *   bindAsset        bind a candidate to its identity as an ov.accounts row (a person's act; no grant)
 *   rediscover       read a connection's assets again
 */
import { enqueue } from "../engine/jobs";
import type pg from "pg";
import { randomUUID } from "node:crypto";
import type { Db } from "../db/pool";
import { all, one } from "../db/pool";
import type { Clock } from "../core/types";
import type { Fetch } from "../providers/types";
import { loadChoices, numOrNull } from "../engine/choices";
import { resolveException } from "../engine/exceptions";
import { requireOwner, requireRole, webTx, Forbidden, type WebSession } from "../web/session";
import { API_KEY_PROVIDERS, APP_KEYS, IDENTITIES, PRODUCT_CHANNEL, SIGN_INS, UNVERIFIED, grantedProducts, isIdentity, isSignIn, namesExcludedBrand, scopesFor, type IdentityId, type SignInId } from "./catalog";
import { requireClient, redirectUri, stateSecret, type Env } from "./config";
import { discover, type Candidate } from "./discovery";
import { authorizeUrl, exchangeCode } from "./oauth";
import { connectionAccessToken, createCredentialResolver, identityName, loadConnection, type ConnectionsPorts } from "./resolver";
import { secretRefs } from "./secret-store";
import { pkceChallenge, pkceVerifier, signState, verifyState, StateRejected } from "./state";
import type { SecretStore } from "./types";

export { StateRejected };

export class ConnectInputError extends Error {
  readonly status = 400;
}

export interface ConnectContext {
  db: Db;
  clock: Clock;
  store: SecretStore;
  fetch: Fetch;
  env: Env;
  envClass: "production" | "other";
  /** Real provider hosts, or emulators outside production (src/providers/registry.ts). */
  target?: "real" | "emulator";
  log(event: string, detail?: Record<string, unknown>): void;
}

const OPERATOR = ["operator"] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function portsOf(x: ConnectContext): ConnectionsPorts {
  return { db: x.db, clock: x.clock, store: x.store, fetch: x.fetch, envClass: x.envClass, log: x.log, client: (s) => { try { return requireClient(x.env, s); } catch { return null; } } };
}

async function audit(c: pg.PoolClient, s: WebSession, action: string, subject: string, detail: Record<string, unknown>): Promise<void> {
  await c.query(`insert into ov.audit_log (actor, action, subject, detail) values ($1, $2, $3, $4)`, [s.userId, action, subject, detail]);
}

function identityOf(v: unknown): IdentityId {
  const s = String(v ?? "");
  if (!isIdentity(s)) throw new ConnectInputError(`identity must be one of: ${IDENTITIES.join(", ")}`);
  return s;
}

/** Chris's personal accounts are connected, bound and disconnected only by him (owner decision 7); the database guard holds the same rule. */
function requireOwnerForPersonal(s: WebSession, identity: string): void {
  if (identity === "chris_personal" && !s.isOwner) throw new Forbidden("Only Chris can connect, bind or disconnect his personal accounts.");
}

// ---------------------------------------------------------------------------------------------------------------
// OAuth

export async function startConnect(x: ConnectContext, session: WebSession | null, input: { signIn: string; identity: unknown; products?: string[] | null }): Promise<{ url: string; stateId: string; products: string[] }> {
  const s = requireRole(session, OPERATOR);
  if (!isSignIn(input.signIn)) throw new ConnectInputError(UNVERIFIED[input.signIn] ? `${input.signIn} has no verified sign-in: ${UNVERIFIED[input.signIn]}` : `unknown sign-in ${input.signIn}`);
  const signIn = SIGN_INS[input.signIn];
  const identity = identityOf(input.identity);
  requireOwnerForPersonal(s, identity);
  const covered = Object.keys(signIn.products);
  const asked = input.products?.length ? [...new Set(input.products)] : covered;
  const unknown = asked.filter((p) => !covered.includes(p));
  if (unknown.length) throw new ConnectInputError(`${signIn.title} does not cover: ${unknown.join(", ")}`);
  const client = requireClient(x.env, signIn.id);
  const secret = stateSecret(x.env);
  const redirect = redirectUri(x.env, signIn.id);
  const now = x.clock.now();
  const ttl = await webTx(x.db, s, async (c) => numOrNull(await loadChoices(c), "connections.state_ttl_seconds", [], now, x.envClass));
  if (ttl === null) throw new ConnectInputError("connections.state_ttl_seconds has no operating-choice record");
  const expiresAt = new Date(now.getTime() + ttl * 1000);
  // A provider's new token replaces the one before it, so what this identity already connected there is asked for
  // again: adding Search Console must not take YouTube away.
  const held = await webTx(x.db, s, (c) => all<{ products: string[] }>(c, `select products from ov.connections where provider = $1 and identity = $2 and status <> 'revoked'`, [signIn.id, identity]));
  const products = covered.filter((p) => asked.includes(p) || held.some((h) => h.products.includes(p)));
  const id = randomUUID();
  await webTx(x.db, s, async (c) => {
    await c.query(`insert into ov.oauth_states (id, sign_in, identity, products, created_by, expires_at) values ($1, $2, $3, $4, $5, $6)`, [id, signIn.id, identity, products, s.userId, expiresAt]);
    await audit(c, s, "connection.start", signIn.id, { identity, products });
  });
  const state = signState(secret, { id, signIn: signIn.id, expiresAt });
  const url = authorizeUrl(signIn, client, { redirectUri: redirect, state, products, codeChallenge: signIn.pkce ? pkceChallenge(pkceVerifier(secret, id)) : null });
  return { url, stateId: id, products };
}

export interface CompleteResult {
  connectionId: string;
  products: string[];
  candidates: number;
  relinked: number;
  /** Of those found, how many a person had already chosen for this identity. */
  inUse: number;
  notes: string[];
}

export async function completeConnect(x: ConnectContext, session: WebSession | null, input: { signIn: string; state: string | null; code: string | null; error?: string | null }): Promise<CompleteResult> {
  const s = requireRole(session, OPERATOR);
  if (!isSignIn(input.signIn)) throw new ConnectInputError(`unknown sign-in ${input.signIn}`);
  const signIn = SIGN_INS[input.signIn];
  const secret = stateSecret(x.env);
  const now = x.clock.now();
  const { id: stateId } = verifyState(secret, input.state ?? "", signIn.id, now);
  // One use, by the person who started it, before it expires.
  const st = await webTx(x.db, s, (c) =>
    one<{ identity: IdentityId; products: string[] }>(c, `update ov.oauth_states set used_at = $4 where id = $1 and sign_in = $2 and created_by = $3 and used_at is null and expires_at > $4 returning identity, products`, [stateId, signIn.id, s.userId, now]),
  );
  if (!st) throw new StateRejected("state already used, expired, or started by someone else");
  if (input.error) {
    const code = /^[a-z_]{1,64}$/.test(input.error) ? input.error : "an error";
    const fix = /denied|cancel/.test(code) ? "The sign-in was cancelled there." : /scope/.test(code) ? "The app there does not have every permission Overvoid asks for: check the permissions step." : /redirect/.test(code) ? "The callback address there does not match the one on this page." : /unauthorized_client|invalid_client/.test(code) ? "The app details saved here do not match the app there." : "";
    throw new ConnectInputError(`${signIn.title} returned ${code}; nothing was connected. ${fix ? `${fix} ` : ""}Press Connect to try again.`);
  }
  if (!input.code) throw new ConnectInputError("the callback carried no authorization code");
  const client = requireClient(x.env, signIn.id);
  const tr = await exchangeCode(x.fetch, signIn, client, { code: input.code, redirectUri: redirectUri(x.env, signIn.id), codeVerifier: signIn.pkce ? pkceVerifier(secret, stateId) : null, products: st.products, now });
  if (tr.kind !== "ok") {
    x.log("connections.exchange_failed", { signIn: signIn.id, status: tr.status, code: tr.code });
    const fix = /invalid_client|unauthorized/.test(tr.code) ? "The client secret saved here is not accepted: replace it in the app details, then press Connect again." : /redirect/.test(tr.code) ? "The callback address registered there does not match the one on this page." : Number(tr.status) >= 500 ? "The provider is not answering properly now; try again in a few minutes." : "Press Connect to try again.";
    throw new ConnectInputError(`${signIn.title} did not issue a token (${tr.status} ${tr.code}); nothing was connected. ${fix}`);
  }
  const t = tr.tokens;
  const products = grantedProducts(signIn, st.products, t.scopes);
  const ports = portsOf(x);
  const appKey = createCredentialResolver(ports);
  const found = await discover(x.fetch, signIn.id, products, t.accessToken, { now, externalUser: t.externalUser, appKey: (k) => appKey(k) });

  const result = await webTx(x.db, s, async (c) => {
    const conn = await upsertConnection(c, {
      provider: signIn.id, identity: st.identity, authKind: "oauth2", products, scopes: t.scopes ?? scopesFor(signIn, st.products),
      externalUser: found.externalUser, displayName: found.displayName, expiresAt: t.expiresAt, refreshExpiresAt: t.refreshExpiresAt, newRefresh: !!t.refreshToken, issuedAt: now, userId: s.userId, meta: {}, now,
    });
    const store = x.store.within(c);
    await store.put(secretRefs.access(conn.id), t.accessToken, `${signIn.title} access token`);
    // A reconnect that returns no new refresh token keeps the one already stored for this person (if any).
    if (t.refreshToken) await store.put(secretRefs.refresh(conn.id), t.refreshToken, `${signIn.title} refresh token`);
    await c.query(`update ov.connections set secret_ref = $2, refresh_secret_ref = $3 where id = $1`, [conn.id, secretRefs.access(conn.id), t.refreshToken ? secretRefs.refresh(conn.id) : conn.refresh_secret_ref]);
    // Page tokens derived from an earlier authorization are derived again from this one.
    await dropAccountCredentials(c, store, conn.id);
    const { stored, relinked, inUse } = await recordCandidates(c, conn.id, st.identity, found.candidates, now);
    await resolveException(c, "connection_reconnect", `connection:${conn.id}`, now);
    await queueProbe(c, conn.id, "connected", now);
    await audit(c, s, "connection.connect", conn.id, { signIn: signIn.id, identity: st.identity, products, candidates: stored, relinked });
    return { connectionId: conn.id, products, candidates: stored, relinked, inUse, notes: found.notes };
  });
  x.log("connections.connected", { connection: result.connectionId, signIn: signIn.id, products, candidates: result.candidates });
  return result;
}

/** `newRefresh`: the grant brought a refresh token, so its stated end replaces the stored one (else both are kept). */
async function upsertConnection(c: pg.PoolClient, v: { provider: string; identity: string; authKind: "oauth2" | "api_key"; products: string[]; scopes: string[]; externalUser: string | null; displayName: string | null; expiresAt: Date | null; refreshExpiresAt: Date | null; newRefresh: boolean; issuedAt: Date; userId: string; meta: Record<string, unknown>; now: Date }): Promise<{ id: string; refresh_secret_ref: string | null }> {
  const existing = v.externalUser ? await one<{ id: string; refresh_secret_ref: string | null }>(c, `select id, refresh_secret_ref from ov.connections where provider = $1 and identity = $2 and external_user = $3 for update`, [v.provider, v.identity, v.externalUser]) : undefined;
  if (existing) {
    await c.query(
      `update ov.connections set status = 'connected', auth_kind = $2, products = $3, scopes = $4, display_name = coalesce($5, display_name), expires_at = $6,
         refresh_expires_at = case when $12 then $7 else refresh_expires_at end,
         token_issued_at = $8, connected_by = $9, meta = $10, last_checked_at = $11, last_error = null, revoked_at = null, updated_at = $11 where id = $1`,
      [existing.id, v.authKind, v.products, v.scopes, v.displayName, v.expiresAt, v.refreshExpiresAt, v.issuedAt, v.userId, v.meta, v.now, v.newRefresh],
    );
    return existing;
  }
  const row = await one<{ id: string }>(
    c,
    `insert into ov.connections (provider, identity, status, auth_kind, products, scopes, external_user, display_name, expires_at, refresh_expires_at, token_issued_at, connected_by, meta, last_checked_at, updated_at)
     values ($1, $2, 'connected', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $13) returning id`,
    [v.provider, v.identity, v.authKind, v.products, v.scopes, v.externalUser, v.displayName, v.expiresAt, v.refreshExpiresAt, v.issuedAt, v.userId, v.meta, v.now],
  );
  return { id: row!.id, refresh_secret_ref: null };
}

/**
 * A new or corrected credential is checked at the next pulse, not at the next six-hourly probe: what is granted on
 * the accounts this connection serves (or, for an application key, on every account) is probed, calibrated and
 * scheduled from there. Without a grant the probe finds nothing to do; it never grants anything.
 */
async function queueProbe(c: pg.PoolClient, connectionId: string | null, tag: string, now: Date): Promise<void> {
  await enqueue(c, { key: `health_probe:${connectionId ? `connection:${connectionId}` : "app"}:${tag}:${now.toISOString()}`, class: "health_probe", payload: connectionId ? { connectionId } : {}, dueAt: now });
}

/**
 * Check now: what is granted on the accounts these providers' connections serve is checked again at the next pulse,
 * so a fix made at the provider (credit added, access approved) shows within minutes. Presses in the same minute are one
 * check. It grants nothing and posts nothing: each check is the adapter's read-only probe.
 */
export async function queueProbes(c: pg.PoolClient, providers: readonly string[], now: Date): Promise<number> {
  const rows = await all<{ id: string }>(c, `select id from ov.connections where provider = any($1) and status = 'connected'`, [providers]);
  for (const r of rows) await enqueue(c, { key: `health_probe:connection:${r.id}:check:${now.toISOString().slice(0, 16)}`, class: "health_probe", payload: { connectionId: r.id }, dueAt: now });
  return rows.length;
}

async function dropAccountCredentials(c: pg.PoolClient, store: SecretStore, connectionId: string): Promise<void> {
  const rows = await all<{ account_id: string; kind: string; secret_ref: string }>(c, `select account_id, kind, secret_ref from ov.account_credentials where connection_id = $1`, [connectionId]);
  for (const r of rows) {
    await store.delete(r.secret_ref);
    await c.query(`delete from ov.account_credentials where account_id = $1 and kind = $2`, [r.account_id, r.kind]);
  }
}

/**
 * Store candidates. An asset already bound by a person to the same identity is moved onto this (newer)
 * authorization of it, which is what a reconnect is for; nothing new is bound and no grant is touched.
 */
async function recordCandidates(c: pg.PoolClient, connectionId: string, identity: string, found: Candidate[], now: Date): Promise<{ stored: number; relinked: number; inUse: number }> {
  let stored = 0;
  let relinked = 0;
  let inUse = 0;
  const left = new Set<string>();
  for (const f of found) {
    if (namesExcludedBrand(f.externalId, f.displayName)) continue;
    const channel = PRODUCT_CHANNEL[f.provider];
    if (!channel) continue;
    const acct = await one<{ id: string; identity: string; connection_id: string | null }>(c, `select id, identity, connection_id from ov.accounts where provider = $1 and external_id = $2`, [f.provider, f.externalId]);
    const bound = acct && acct.identity === identity ? acct.id : null;
    if (bound) inUse++;
    if (bound && acct!.connection_id !== connectionId) {
      if (acct!.connection_id) left.add(acct!.connection_id);
      await c.query(`update ov.accounts set connection_id = $2 where id = $1`, [bound, connectionId]);
      relinked++;
    }
    await c.query(
      `insert into ov.connection_candidates (connection_id, provider, channel, external_id, display_name, detail, discovered_at, last_seen_at, bound_account_id)
       values ($1, $2, $3, $4, $5, $6, $7, $7, $8)
       on conflict (connection_id, provider, external_id) do update set display_name = excluded.display_name, detail = excluded.detail, last_seen_at = excluded.last_seen_at,
         bound_account_id = coalesce(excluded.bound_account_id, ov.connection_candidates.bound_account_id)`,
      [connectionId, f.provider, channel, f.externalId, f.displayName, f.detail, now, bound],
    );
    stored++;
  }
  // An older authorization nothing uses any more needs no reconnect: its open notice is closed.
  for (const old of left) {
    if (!(await one(c, `select 1 from ov.accounts where connection_id = $1 limit 1`, [old]))) await resolveException(c, "connection_reconnect", `connection:${old}`, now);
  }
  return { stored, relinked, inUse };
}

export async function rediscover(x: ConnectContext, session: WebSession | null, connectionId: string): Promise<{ candidates: number; relinked: number; notes: string[] }> {
  const s = requireRole(session, OPERATOR);
  if (!UUID.test(connectionId)) throw new ConnectInputError("not a connection id");
  const conn = await webTx(x.db, s, (c) => loadConnection(c, connectionId));
  if (!conn || conn.auth_kind !== "oauth2" || !isSignIn(conn.provider)) throw new ConnectInputError("no such OAuth connection");
  requireOwnerForPersonal(s, conn.identity);
  if (conn.status !== "connected" && conn.status !== "error") throw new ConnectInputError(`the connection is ${conn.status}; reconnect it first`);
  const ports = portsOf(x);
  const resolver = createCredentialResolver(ports);
  const token = await connectionAccessToken(ports, conn);
  if (!token) throw new ConnectInputError("no usable token for this connection; reconnect it");
  const now = x.clock.now();
  const found = await discover(x.fetch, conn.provider, conn.products, token, { now, externalUser: conn.external_user, appKey: (k) => resolver(k) });
  return webTx(x.db, s, async (c) => {
    const r = await recordCandidates(c, connectionId, conn.identity, found.candidates, now);
    await audit(c, s, "connection.rediscover", connectionId, { candidates: r.stored, relinked: r.relinked });
    return { candidates: r.stored, relinked: r.relinked, notes: found.notes };
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Keys

export async function storeApiKey(x: ConnectContext, session: WebSession | null, input: { provider: string; identity: unknown; externalId: unknown; displayName?: unknown; secret: unknown; meta?: Record<string, unknown> }): Promise<{ connectionId: string; candidateId: string }> {
  const s = requireRole(session, OPERATOR);
  const spec = API_KEY_PROVIDERS[input.provider];
  if (!spec) throw new ConnectInputError(UNVERIFIED[input.provider] ? `${input.provider}: ${UNVERIFIED[input.provider]}` : `${input.provider} is not an API-key provider`);
  const identity = identityOf(input.identity);
  requireOwnerForPersonal(s, identity);
  const externalId = String(input.externalId ?? "").trim();
  const displayName = String(input.displayName ?? "").trim() || externalId;
  const secret = typeof input.secret === "string" ? input.secret.trim() : "";
  if (!externalId) throw new ConnectInputError(`${spec.title} needs the ${spec.externalId}`);
  if (!secret) throw new ConnectInputError(`${spec.title} needs the ${spec.secret}`);
  if (namesExcludedBrand(externalId, displayName)) throw new Forbidden("Superstar SEO is excluded (owner decision 7)");
  const meta: Record<string, string> = {};
  for (const k of Object.keys(spec.meta ?? {})) {
    const v = input.meta?.[k];
    if (typeof v === "string" && v.trim()) meta[k] = v.trim();
  }
  const now = x.clock.now();
  return webTx(x.db, s, async (c) => {
    const conn = await upsertConnection(c, { provider: input.provider, identity, authKind: "api_key", products: [input.provider], scopes: [], externalUser: externalId, displayName, expiresAt: null, refreshExpiresAt: null, newRefresh: true, issuedAt: now, userId: s.userId, meta, now });
    const ref = secretRefs.apiKey(conn.id);
    await x.store.within(c).put(ref, secret, `${spec.title} key`);
    await c.query(`update ov.connections set secret_ref = $2 where id = $1`, [conn.id, ref]);
    await recordCandidates(c, conn.id, identity, [{ provider: input.provider, externalId, displayName, detail: {} }], now);
    const cand = await one<{ id: string }>(c, `select id from ov.connection_candidates where connection_id = $1 and provider = $2 and external_id = $3`, [conn.id, input.provider, externalId]);
    await resolveException(c, "connection_reconnect", `connection:${conn.id}`, now);
    await queueProbe(c, conn.id, "key", now);
    await audit(c, s, "connection.key", conn.id, { provider: input.provider, identity, externalId });
    return { connectionId: conn.id, candidateId: cand!.id };
  });
}

export async function storeAppKey(x: ConnectContext, session: WebSession | null, input: { key: string; secret: unknown }): Promise<void> {
  const s = requireOwner(session);
  if (UNVERIFIED[input.key] || !APP_KEYS[input.key]) throw new ConnectInputError(`${input.key} is not an application key Overvoid uses`);
  const secret = typeof input.secret === "string" ? input.secret.trim() : "";
  if (!secret) throw new ConnectInputError(`${APP_KEYS[input.key]!.title} is empty`);
  await webTx(x.db, s, async (c) => {
    const existing = await one<{ secret_ref: string }>(c, `select secret_ref from ov.app_credentials where key = $1 for update`, [input.key]);
    const ref = existing?.secret_ref ?? secretRefs.app(randomUUID());
    await x.store.within(c).put(ref, secret, APP_KEYS[input.key]!.title);
    await c.query(`insert into ov.app_credentials (key, secret_ref, updated_by, updated_at) values ($1, $2, $3, $4) on conflict (key) do update set updated_by = excluded.updated_by, updated_at = excluded.updated_at`, [input.key, ref, s.userId, x.clock.now()]);
    await queueProbe(c, null, input.key, x.clock.now());
    await audit(c, s, "connection.app_key", input.key, {});
  });
}

export async function removeAppKey(x: ConnectContext, session: WebSession | null, key: string): Promise<{ removed: boolean }> {
  const s = requireOwner(session);
  return webTx(x.db, s, async (c) => {
    const row = await one<{ secret_ref: string }>(c, `delete from ov.app_credentials where key = $1 returning secret_ref`, [key]);
    if (!row) return { removed: false };
    await x.store.within(c).delete(row.secret_ref);
    await audit(c, s, "connection.app_key_removed", key, {});
    return { removed: true };
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Disconnect

export async function disconnect(x: ConnectContext, session: WebSession | null, input: { connectionId: string; provider?: string }): Promise<{ accounts: number; capabilities: number }> {
  const s = requireRole(session, OPERATOR);
  if (!UUID.test(input.connectionId)) throw new ConnectInputError("connection_id must be a connection's id");
  const now = x.clock.now();
  return webTx(x.db, s, async (c) => {
    const conn = await one<{ id: string; provider: string; identity: string; secret_ref: string | null; refresh_secret_ref: string | null }>(c, `select id, provider, identity, secret_ref, refresh_secret_ref from ov.connections where id = $1 for update`, [input.connectionId]);
    if (!conn || (input.provider && conn.provider !== input.provider)) throw new ConnectInputError("no such connection");
    // Staff stop work on his personal accounts with a pause; disconnecting them is his.
    requireOwnerForPersonal(s, conn.identity);
    const store = x.store.within(c);
    // Best-effort revocation at the provider is not attempted: deleting the stored tokens ends Overvoid's use of them,
    // and the person can remove the app's access in the provider's own settings.
    for (const ref of [conn.secret_ref, conn.refresh_secret_ref]) if (ref) await store.delete(ref);
    await dropAccountCredentials(c, store, conn.id);
    await c.query(`update ov.connections set status = 'revoked', secret_ref = null, refresh_secret_ref = null, revoked_at = $2, updated_at = $2, last_error = null where id = $1`, [conn.id, now]);
    const caps = await one<{ n: number }>(c, `select ov.connection_needs_connection($1, $2) as n`, [conn.id, `Disconnected; reconnect ${SIGN_INS[conn.provider as SignInId]?.title ?? API_KEY_PROVIDERS[conn.provider]?.title ?? conn.provider} for ${identityName(conn.identity)} to resume.`]);
    const accounts = await one<{ n: string }>(c, `select count(*) as n from ov.accounts where connection_id = $1`, [conn.id]);
    await audit(c, s, "connection.disconnect", conn.id, { provider: conn.provider, identity: conn.identity });
    return { accounts: Number(accounts?.n ?? 0), capabilities: Number(caps?.n ?? 0) };
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Reading and binding

export interface ConnectionView {
  id: string;
  provider: string;
  title: string;
  identity: string;
  status: string;
  authKind: string;
  products: string[];
  displayName: string | null;
  expiresAt: Date | null;
  renewableUntil: Date | null;
  lastError: string | null;
  accounts: number;
  candidates: number;
}

export async function listConnections(x: Pick<ConnectContext, "db">, session: WebSession | null): Promise<ConnectionView[]> {
  const s = requireRole(session, ["operator", "viewer", "reviewer", "instruction_editor", "purchase_approver"]);
  const rows = await webTx(x.db, s, (c) =>
    all(c, `select c.id, c.provider, c.identity, c.status, c.auth_kind, c.products, c.display_name, c.expires_at, c.refresh_expires_at, c.last_error,
                   (select count(*) from ov.accounts a where a.connection_id = c.id) as accounts,
                   (select count(*) from ov.connection_candidates k where k.connection_id = c.id) as candidates
              from ov.connections c order by c.created_at`),
  );
  return rows.map((r) => ({
    id: r.id, provider: r.provider, title: SIGN_INS[r.provider as SignInId]?.title ?? API_KEY_PROVIDERS[r.provider]?.title ?? r.provider, identity: r.identity, status: r.status, authKind: r.auth_kind,
    products: r.products, displayName: r.display_name, expiresAt: r.expires_at, renewableUntil: r.refresh_expires_at, lastError: r.last_error, accounts: Number(r.accounts), candidates: Number(r.candidates),
  }));
}

export interface CandidateView {
  id: string;
  connectionId: string;
  identity: string;
  provider: string;
  channel: string;
  externalId: string;
  displayName: string;
  detail: Record<string, unknown>;
  boundAccountId: string | null;
}

export async function listCandidates(x: Pick<ConnectContext, "db">, session: WebSession | null, connectionId?: string): Promise<CandidateView[]> {
  const s = requireRole(session, ["operator", "viewer", "reviewer", "instruction_editor", "purchase_approver"]);
  if (connectionId !== undefined && !UUID.test(connectionId)) throw new ConnectInputError("not a connection id");
  const rows = await webTx(x.db, s, (c) =>
    all(c, `select k.*, c.identity from ov.connection_candidates k join ov.connections c on c.id = k.connection_id where ($1::uuid is null or k.connection_id = $1) order by k.provider, k.display_name`, [connectionId ?? null]),
  );
  return rows.map((r) => ({ id: r.id, connectionId: r.connection_id, identity: r.identity, provider: r.provider, channel: r.channel, externalId: r.external_id, displayName: r.display_name, detail: r.detail, boundAccountId: r.bound_account_id }));
}

export class BindRefused extends Error {
  readonly status = 409;
}

/**
 * Bind a discovered asset to the identity the connection was made for: one ov.accounts row, linked to the
 * connection. `c` is a dashboard transaction (webTx) of a person with the operator role. No grant is created.
 */
export async function bindAsset(c: pg.PoolClient, input: { candidateId: string; identity: string; userId: string; accountId?: string; displayName?: string }): Promise<{ accountId: string; created: boolean }> {
  if (!UUID.test(input.candidateId)) throw new ConnectInputError("not a candidate id");
  const k = await one<{ id: string; connection_id: string; provider: string; channel: string; external_id: string; display_name: string; identity: string; status: string; products: string[] }>(
    c,
    `select k.id, k.connection_id, k.provider, k.channel, k.external_id, k.display_name, c.identity, c.status, c.products
       from ov.connection_candidates k join ov.connections c on c.id = k.connection_id where k.id = $1 for update of k`,
    [input.candidateId],
  );
  if (!k) throw new ConnectInputError("no such candidate");
  if (k.identity !== input.identity) throw new BindRefused(`this asset was reached through ${identityName(k.identity)}'s connection; it cannot be bound to ${identityName(input.identity)} (separate grants, owner decision 7)`);
  if (k.status !== "connected" && k.status !== "error") throw new BindRefused(`the connection is ${k.status}`);
  if (!k.products.includes(k.provider)) throw new BindRefused(`the connection does not cover ${k.provider}`);
  const displayName = (input.displayName ?? "").trim() || k.display_name;
  const accountId = (input.accountId ?? "").trim() || `${k.provider}:${k.external_id}`;
  if (namesExcludedBrand(accountId, k.external_id, displayName)) throw new BindRefused("Superstar SEO is excluded (owner decision 7)");
  const existing = await one<{ id: string; identity: string }>(c, `select id, identity from ov.accounts where provider = $1 and external_id = $2`, [k.provider, k.external_id]);
  let created = false;
  if (existing) {
    if (existing.identity !== k.identity) throw new BindRefused(`already bound to ${identityName(existing.identity)}`);
    await c.query(`update ov.accounts set connection_id = $2 where id = $1`, [existing.id, k.connection_id]);
  } else {
    await c.query(`insert into ov.accounts (id, identity, channel, provider, external_id, display_name, connection_id) values ($1, $2, $3, $4, $5, $6, $7)`, [accountId, k.identity, k.channel, k.provider, k.external_id, displayName, k.connection_id]);
    created = true;
  }
  const bound = existing?.id ?? accountId;
  await c.query(`update ov.connection_candidates set bound_account_id = $2 where id = $1`, [k.id, bound]);
  await c.query(`insert into ov.audit_log (actor, action, subject, detail) values ($1, 'connection.bind', $2, $3)`, [input.userId, bound, { candidate: k.id, connection: k.connection_id, identity: k.identity, provider: k.provider, created }]);
  return { accountId: bound, created };
}

/** bindAsset for a signed-in person: role check and the dashboard transaction. */
export async function bindCandidate(x: Pick<ConnectContext, "db">, session: WebSession | null, input: { candidateId: string; identity: unknown; accountId?: string; displayName?: string }): Promise<{ accountId: string; created: boolean }> {
  const s = requireRole(session, OPERATOR);
  const identity = identityOf(input.identity);
  requireOwnerForPersonal(s, identity);
  return webTx(x.db, s, (c) => bindAsset(c, { ...input, identity, userId: s.userId }));
}
