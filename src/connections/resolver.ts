/**
 * Credential resolver: the `ctx.credential(key)` behind every adapter.
 *
 * Key forms (see the inventory in the build report and the catalog):
 * - `<accountId>`: the account's connection. OAuth sign-ins return a current access token (a Facebook Page returns
 *   its Page token, derived once from the connection's user token); API-key connections return the stored key.
 * - `<accountId>:x-domain`: the non-secret GetResponse MAX domain entered with the account's key.
 * - `app:<provider>` / `ai:<surface>`: application keys that belong to no identity.
 *
 * Refresh. A token that expires within one job lease (operating choice `jobs.lease_seconds`, the longest a job run
 * can hold its claim) is renewed before it is handed out, so no token can expire inside the run that received it.
 * Renewal runs under a per-connection advisory lock and re-reads the row after taking it, so concurrent jobs renew
 * once and the others read the new token. A refused renewal marks the connection expired (the person reconnects);
 * any other failure marks it error and is retried on the next use. Either way the caller gets null, the adapter
 * reports a missing credential, and that work waits while everything else continues.
 *
 * Nothing here logs or stores a value, a response body or a free-text provider message.
 */
import type pg from "pg";
import { randomUUID } from "node:crypto";
import type { Db } from "../db/pool";
import { one } from "../db/pool";
import type { Clock } from "../core/types";
import type { Fetch } from "../providers/types";
import { loadChoices, numOrNull } from "../engine/choices";
import { openException } from "../engine/exceptions";
import { API_KEY_PROVIDERS, APP_KEYS, SIGN_INS, UNVERIFIED, type SignInId } from "./catalog";
import { refreshTokens, type OAuthClient } from "./oauth";
import { metaPageToken } from "./discovery";
import { secretRefs } from "./secret-store";
import type { CredentialResolver, SecretStore } from "./types";

export interface ConnectionsPorts {
  db: Db;
  clock: Clock;
  store: SecretStore;
  fetch: Fetch;
  client(signIn: SignInId): OAuthClient | null;
  /** Production refuses operating choices that are not live records. */
  envClass: "production" | "other";
  log(event: string, detail?: Record<string, unknown>): void;
}

export interface ConnectionRow {
  id: string;
  provider: string;
  identity: string;
  status: "connected" | "expired" | "revoked" | "error" | "pending";
  auth_kind: "oauth2" | "api_key";
  products: string[];
  scopes: string[];
  secret_ref: string | null;
  refresh_secret_ref: string | null;
  expires_at: Date | null;
  refresh_expires_at: Date | null;
  token_issued_at: Date | null;
  external_user: string | null;
  display_name: string | null;
  meta: Record<string, unknown>;
  last_error: string | null;
}

/** Connected, or error (the last renewal failed; the stored token may still be valid and renewal is retried). */
export const USABLE = new Set(["connected", "error"]);

export async function loadConnection(c: pg.PoolClient, id: string): Promise<ConnectionRow | undefined> {
  return one<ConnectionRow>(c, `select * from ov.connections where id = $1`, [id]);
}

const IDENTITY_NAMES: Record<string, string> = { legiit: "Legiit", chris_personal: "Chris's personal accounts" };
export const identityName = (id: string) => IDENTITY_NAMES[id] ?? id;
export const connectionTitle = (provider: string) => SIGN_INS[provider as SignInId]?.title ?? API_KEY_PROVIDERS[provider]?.title ?? provider;
export const reconnectFix = (conn: Pick<ConnectionRow, "provider" | "identity">) => `Reconnect ${connectionTitle(conn.provider)} for ${identityName(conn.identity)} from the dashboard (GET /api/connect/${conn.provider}/start?identity=${conn.identity}).`;

/** One exception per connection, consolidated with any already open for it. Only connections that accounts use. */
export async function openReconnect(c: pg.PoolClient, conn: Pick<ConnectionRow, "id" | "provider" | "identity">, notice: { summary: string; tried: string[]; ifNoAnswer: string }): Promise<{ opened: boolean }> {
  const used = await one(c, `select 1 from ov.accounts where connection_id = $1 limit 1`, [conn.id]);
  if (!used) return { opened: false };
  const r = await openException(c, { kind: "connection_reconnect", scope: `connection:${conn.id}`, summary: notice.summary, tried: notice.tried, ifNoAnswer: notice.ifNoAnswer, smallestFix: reconnectFix(conn) });
  return { opened: r.isNew };
}

/** Record that a connection stopped working. Expired connections move their operations to needs_connection. */
export async function markConnection(c: pg.PoolClient, conn: Pick<ConnectionRow, "id" | "provider" | "identity">, status: "expired" | "error", lastError: string, now: Date, tried: string[] = []): Promise<void> {
  await c.query(`update ov.connections set status = $2, last_error = $3, last_checked_at = $4, updated_at = $4 where id = $1`, [conn.id, status, lastError, now]);
  if (status !== "expired") return;
  await c.query(`select ov.connection_needs_connection($1, $2)`, [conn.id, reconnectFix(conn)]);
  await openReconnect(c, conn, {
    summary: `The ${connectionTitle(conn.provider)} authorization for ${identityName(conn.identity)} stopped working: ${lastError}.`,
    tried,
    ifNoAnswer: "Operations that use it wait as needing a connection; all other work continues.",
  });
}

export async function leaseSeconds(c: pg.PoolClient, now: Date, envClass: "production" | "other"): Promise<number | null> {
  return numOrNull(await loadChoices(c), "jobs.lease_seconds", [], now, envClass);
}

export type RefreshOutcome = "fresh" | "refreshed" | "not_refreshable" | "failed" | "unusable";

/**
 * Make sure the connection's access token is valid for at least `minRemainingSeconds`, renewing it if it is not.
 * Runs under the connection's advisory lock and decides from the row as it is after the lock is taken.
 */
export async function refreshConnection(p: ConnectionsPorts, connectionId: string, minRemainingSeconds: number): Promise<{ outcome: RefreshOutcome; token: string | null }> {
  return p.db.tx("ov_app", async (c) => {
    await c.query(`select pg_advisory_xact_lock(hashtext($1))`, [`ov.connection:${connectionId}`]);
    const cur = await loadConnection(c, connectionId);
    const now = p.clock.now();
    const s = p.store.within(c);
    if (!cur || !USABLE.has(cur.status) || cur.auth_kind !== "oauth2" || !cur.secret_ref) return { outcome: "unusable" as const, token: null };
    const remainingMs = cur.expires_at ? cur.expires_at.getTime() - now.getTime() : Infinity;
    if (remainingMs > minRemainingSeconds * 1000) return { outcome: "fresh" as const, token: await s.get(cur.secret_ref) };
    const signIn = SIGN_INS[cur.provider as SignInId];
    if (!signIn) return { outcome: "unusable" as const, token: null };

    const tooYoung = signIn.refresh === "threads_self" && cur.token_issued_at && now.getTime() - new Date(cur.token_issued_at).getTime() < 24 * 3600 * 1000;
    const secret = tooYoung ? null
      : signIn.refresh === "threads_self" ? await s.get(cur.secret_ref)
      : signIn.refresh === "refresh_token" && cur.refresh_secret_ref ? await s.get(cur.refresh_secret_ref)
      : null;
    if (!secret || (signIn.refresh === "threads_self" && remainingMs <= 0)) {
      if (remainingMs <= 0) {
        await markConnection(c, cur, "expired", `the authorization ended ${cur.expires_at?.toISOString().slice(0, 16)}Z and ${signIn.refresh === "none" ? `${signIn.title} has no refresh API` : "no renewal is possible"}`, now, ["Checked the stored expiry."]);
      }
      return { outcome: "not_refreshable" as const, token: null };
    }
    const client = p.client(signIn.id);
    if (!client) {
      await markConnection(c, cur, "error", `renewal needs the ${signIn.title} OAuth client (OV_OAUTH_${signIn.envKey}_CLIENT_ID and _CLIENT_SECRET are not set)`, now);
      return { outcome: "failed" as const, token: null };
    }
    const r = await refreshTokens(p.fetch, signIn, client, { secret, products: cur.products, now });
    if (r.kind === "ok") {
      const t = r.tokens;
      await s.put(cur.secret_ref, t.accessToken, `${signIn.title} access token`);
      let refreshRef = cur.refresh_secret_ref;
      if (t.refreshToken) {
        refreshRef ??= secretRefs.refresh(cur.id);
        await s.put(refreshRef, t.refreshToken, `${signIn.title} refresh token`);
      }
      await c.query(
        `update ov.connections set status = 'connected', expires_at = $2, refresh_expires_at = coalesce($3, refresh_expires_at), refresh_secret_ref = $4,
           token_issued_at = $5, last_checked_at = $5, last_error = null, updated_at = $5 where id = $1`,
        [cur.id, t.expiresAt, t.refreshExpiresAt, refreshRef, now],
      );
      p.log("connections.refreshed", { connection: cur.id, provider: cur.provider });
      return { outcome: "refreshed" as const, token: t.accessToken };
    }
    const detail = `renewal ${r.kind === "refused" ? "refused" : "failed"} (${r.status} ${r.code})`;
    await markConnection(c, cur, r.kind === "refused" ? "expired" : "error", detail, now, [`Asked ${signIn.title} for a new access token.`]);
    p.log("connections.refresh_failed", { connection: cur.id, provider: cur.provider, kind: r.kind, status: r.status, code: r.code });
    return { outcome: "failed" as const, token: null };
  });
}

/**
 * The connection's access token, renewed first when it would expire within one job lease. Null when it cannot be
 * guaranteed for that long (no lease record, renewal failed, nothing stored).
 */
export async function connectionAccessToken(p: ConnectionsPorts, conn: ConnectionRow, lease?: () => Promise<number | null>): Promise<string | null> {
  if (!conn.secret_ref) return null;
  if (!conn.expires_at) return p.store.get(conn.secret_ref);
  const m = await (lease ? lease() : p.db.tx("ov_app", (c) => leaseSeconds(c, p.clock.now(), p.envClass)));
  if (m === null) {
    p.log("connections.no_lease_choice", { connection: conn.id });
    return null;
  }
  if (new Date(conn.expires_at).getTime() - p.clock.now().getTime() > m * 1000) return p.store.get(conn.secret_ref);
  return (await refreshConnection(p, conn.id, m)).token;
}

const errorTag = (e: unknown) => ({ error: (e as Error)?.name ?? "Error", code: (e as { code?: string })?.code ?? null });

export function createCredentialResolver(p: ConnectionsPorts): CredentialResolver {
  // The lease is read once per resolver (one runtime per request or job); a failed read is retried on the next use.
  let lease: Promise<number | null> | null = null;
  const margin = () =>
    (lease ??= p.db.tx("ov_app", (c) => leaseSeconds(c, p.clock.now(), p.envClass)).catch((e) => {
      lease = null;
      throw e;
    }));

  const accessToken = (conn: ConnectionRow) => connectionAccessToken(p, conn, margin);

  async function pageToken(acct: { id: string; external_id: string }, conn: ConnectionRow): Promise<string | null> {
    const row = await p.db.tx("ov_app", (c) => one<{ secret_ref: string; connection_id: string }>(c, `select secret_ref, connection_id from ov.account_credentials where account_id = $1 and kind = 'page_token'`, [acct.id]));
    if (row && row.connection_id === conn.id) {
      const v = await p.store.get(row.secret_ref);
      if (v) return v;
    }
    const user = await accessToken(conn);
    if (!user) return null;
    const token = await metaPageToken(p.fetch, user, acct.external_id, p.clock.now());
    if (!token) {
      p.log("connections.page_token_missing", { account: acct.id, connection: conn.id });
      return null;
    }
    await p.db.tx("ov_app", async (c) => {
      const ref = row?.secret_ref ?? secretRefs.account(randomUUID());
      await p.store.within(c).put(ref, token, "Facebook Page access token");
      await c.query(
        `insert into ov.account_credentials (account_id, kind, connection_id, secret_ref, expires_at) values ($1, 'page_token', $2, $3, null)
         on conflict (account_id, kind) do update set connection_id = excluded.connection_id, secret_ref = excluded.secret_ref, expires_at = null, created_at = ov.now()`,
        [acct.id, conn.id, ref],
      );
    });
    return token;
  }

  async function appKey(key: string): Promise<string | null> {
    const spec = APP_KEYS[key];
    if (!spec || UNVERIFIED[key]) return null;
    const row = await p.db.tx("ov_app", (c) => one<{ secret_ref: string }>(c, `select secret_ref from ov.app_credentials where key = $1`, [key]));
    if (row) return p.store.get(row.secret_ref);
    if (spec.derivedFrom) {
      // Meta documents the app access token as app_id|app_secret of the configured app (Access Tokens page).
      const cl = p.client(spec.derivedFrom);
      if (cl) return `${cl.clientId}|${cl.clientSecret}`;
    }
    return null;
  }

  /** `alert:<destination>`: the webhook URL of an active alert destination, stored in the vault under its secret_ref. */
  async function alertUrl(destination: string): Promise<string | null> {
    const row = await p.db.tx("ov_app", (c) => one<{ secret_ref: string }>(c, `select secret_ref from ov.alert_destinations where id = $1 and active`, [destination]));
    return row ? p.store.get(row.secret_ref) : null;
  }

  async function resolve(key: string): Promise<string | null> {
    if (/^(app|ai):/.test(key)) return appKey(key);
    if (key.startsWith("alert:")) return alertUrl(key.slice("alert:".length));
    const acct = await p.db.tx("ov_app", (c) => one<{ id: string; provider: string; external_id: string; connection_id: string | null }>(c, `select id, provider, external_id, connection_id from ov.accounts where id = $1`, [key]));
    if (!acct) {
      const m = /^(.+):x-domain$/.exec(key);
      if (!m) return null;
      const r = await p.db.tx("ov_app", (c) => one<{ d: string | null }>(c, `select c.meta->>'x_domain' as d from ov.accounts a join ov.connections c on c.id = a.connection_id where a.id = $1 and a.provider = 'getresponse' and c.status in ('connected', 'error')`, [m[1]]));
      return r?.d || null;
    }
    if (!acct.connection_id || UNVERIFIED[acct.provider]) return null;
    const conn = await p.db.tx("ov_app", (c) => loadConnection(c, acct.connection_id!));
    if (!conn || !USABLE.has(conn.status) || !conn.products.includes(acct.provider)) return null;
    if (conn.auth_kind === "api_key") return conn.secret_ref ? p.store.get(conn.secret_ref) : null;
    if (acct.provider === "facebook") return pageToken(acct, conn);
    return accessToken(conn);
  }

  return async (key: string) => {
    try {
      return await resolve(key);
    } catch (e) {
      p.log("connections.resolve_failed", { key, ...errorTag(e) });
      return null;
    }
  };
}
