/**
 * Expiry watch (job class `connection_watch`, cadence `schedule.cadence_seconds` at `schedule:connection_watch`).
 *
 * For every working OAuth connection it works out the last moment the authorization can still be renewed (its hard
 * end): the refresh token's end where the provider states one, otherwise the access token's own end when nothing can
 * renew it. Then:
 * - past the end: the connection is marked expired and its operations wait as needing a connection;
 * - within the warning lead (`connections.expiry_warning_hours`): where a renewal moves the end (Threads, Pinterest)
 *   it renews now; otherwise, or if renewal fails, it opens one exception for the connection, naming the smallest fix.
 * Exceptions are only opened for connections that accounts use; repeats consolidate into the open one.
 */
import type { Handler, JobCtx } from "../engine/runner";
import { envClass, type Deps } from "../engine/deps";
import { all } from "../db/pool";
import { loadChoices, numOrNull } from "../engine/choices";
import { SIGN_INS, type SignInId } from "./catalog";
import { oauthClientFromEnv } from "./config";
import { connectionTitle, identityName, markConnection, openReconnect, refreshConnection, type ConnectionRow, type ConnectionsPorts } from "./resolver";
import { vaultSecretStore } from "./secret-store";

/** Production ports from the job's own dependencies: the vault, the job's fetcher, the configured OAuth clients. */
export type PortDeps = Pick<Deps, "db" | "clock" | "env" | "log" | "providerCtx" | "settings">;

export function defaultPorts(deps: PortDeps): ConnectionsPorts {
  return {
    db: deps.db, clock: deps.clock, store: vaultSecretStore(deps.db), fetch: deps.providerCtx.fetch, envClass: envClass(deps), log: deps.log,
    client: (s: SignInId) => oauthClientFromEnv(deps.settings ?? process.env, s),
  };
}

/** The last moment this authorization can be renewed, or null when no end is known. */
export function hardEnd(conn: Pick<ConnectionRow, "provider" | "auth_kind" | "expires_at" | "refresh_expires_at" | "refresh_secret_ref">): Date | null {
  if (conn.auth_kind !== "oauth2") return null;
  const s = SIGN_INS[conn.provider as SignInId];
  if (!s) return null;
  if (s.refresh === "refresh_token" && conn.refresh_secret_ref) return conn.refresh_expires_at ? new Date(conn.refresh_expires_at) : null;
  return conn.expires_at ? new Date(conn.expires_at) : null;
}

const day = (d: Date) => d.toISOString().slice(0, 10);

export function connectionWatchHandler(portsFor: (deps: Deps) => ConnectionsPorts = defaultPorts): Handler {
  return async (ctx: JobCtx) => {
    const { deps } = ctx;
    const now = deps.clock.now();
    const lead = await ctx.tx("ov_app", async (c) => numOrNull(await loadChoices(c), "connections.expiry_warning_hours", [], now, envClass(deps)));
    const rows = await ctx.tx("ov_app", (c) => all<ConnectionRow>(c, `select * from ov.connections where status in ('connected', 'error') and auth_kind = 'oauth2' order by created_at`));
    const result = { checked: rows.length, expired: 0, renewed: 0, warned: 0, noLeadChoice: lead === null };
    let ports: ConnectionsPorts | null = null;
    for (const conn of rows) {
      const end = hardEnd(conn);
      if (!end) continue;
      const s = SIGN_INS[conn.provider as SignInId]!;
      if (end.getTime() <= now.getTime()) {
        await ctx.tx("ov_app", (c) => markConnection(c, conn, "expired", `the authorization could be renewed until ${day(end)} and that date has passed`, now, ["Checked the documented end of the authorization."]));
        result.expired++;
        continue;
      }
      if (lead === null || end.getTime() - now.getTime() > lead * 3600 * 1000) continue;
      const tried = [`Checked the documented end of the ${s.title} authorization (${day(end)}).`];
      const renewable = s.refreshExtendsHardExpiry && (s.refresh === "threads_self" || !!conn.refresh_secret_ref);
      if (renewable) {
        ports ??= portsFor(deps);
        ctx.usage.providerCalls++;
        const r = await refreshConnection(ports, conn.id, lead * 3600);
        const after = (await ctx.tx("ov_app", (c) => all<ConnectionRow>(c, `select * from ov.connections where id = $1`, [conn.id])))[0];
        const newEnd = after ? hardEnd(after) : null;
        if (r.outcome === "refreshed") result.renewed++;
        if (after && (after.status === "connected" || after.status === "error") && (!newEnd || newEnd.getTime() - now.getTime() > lead * 3600 * 1000)) continue;
        tried.push(r.outcome === "not_refreshable" ? `Renewal is not possible yet (${s.title} renews a token only once it is at least 24 hours old).` : `Asked ${s.title} to renew it (${r.outcome}).`);
        if (after && after.status === "expired") continue; // markConnection already opened the exception
      }
      const opened = await ctx.tx("ov_app", (c) => openReconnect(c, conn, {
        summary: `The ${connectionTitle(conn.provider)} authorization for ${identityName(conn.identity)} can be renewed only until ${day(end)}.`,
        tried,
        ifNoAnswer: `After ${day(end)} the operations that use it wait as needing a connection; all other work continues.`,
      }));
      if (opened.opened) result.warned++;
    }
    return { kind: "done", result };
  };
}

export const connectionWatch: Handler = connectionWatchHandler();
