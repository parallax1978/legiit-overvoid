/**
 * A credential the provider refused is not sent again by a scheduled job.
 *
 * Some providers count a refused credential towards a lockout (Matomo's brute-force protection counts a rejected
 * token), so retrying one on a schedule can shut the working replacement out as well. An adapter that declares
 * `refusedCredential` (src/providers/types.ts) gets this handling; every other adapter keeps the usual one:
 *
 * - The read that met the refusal marks the operation degraded with the reason, opens one item for a person and
 *   carries on with the other sources. The job is not failed, so the job runner does not send the credential again.
 * - The scheduled health probe leaves the operation alone while it waits.
 * - What brings it back is something a person did: a replaced credential or a saved grant starts its own probe, and
 *   a check a person ran from the dashboard ("Check now") that passed lets the next scheduled probe through.
 */
import type pg from "pg";
import { one } from "../db/pool";
import { integrationFor } from "../connections/integrations";
import { redact } from "../core/redact";
import { openException, resolveException } from "./exceptions";

/** How a refused credential is written in ov.capability_status.fix: the failure class first, as a probe reports it. */
const REFUSED = "auth_expired:";
const scope = (accountId: string) => `account:${accountId}`;

/** Records the refusal: the operation waits, and a person is told once what to do. */
export async function credentialRefused(c: pg.PoolClient, r: { operation: string; accountId: string; channel: string; message: string; fix: string }, now: Date): Promise<void> {
  const message = redact(r.message).slice(0, 400);
  await c.query(
    `insert into ov.capability_status (operation, account_id, status, last_check_at, fix) values ($1, $2, 'degraded', $3, $4)
     on conflict (operation, account_id) do update set status = 'degraded', last_check_at = $3, fix = $4 where ov.capability_status.status <> 'blocked'`,
    [r.operation, r.accountId, now, `${REFUSED} ${message}`],
  );
  await openException(c, {
    kind: "connection", scope: scope(r.accountId), summary: `${r.channel} connection needs attention: ${message}`, tried: [r.operation],
    ifNoAnswer: "This source stays paused and the refused credential is not sent again; every other source and channel keeps running.", smallestFix: r.fix,
  });
}

/**
 * Whether the scheduled probe leaves this operation alone: its credential was refused, and no check a person ran
 * since then has passed.
 */
export async function refusedCredentialWaits(c: pg.PoolClient, r: { provider: string; operation: string; accountId: string }): Promise<boolean> {
  const integration = integrationFor({ provider: r.provider })?.id ?? r.provider;
  return !!(await one(
    c,
    `select 1 from ov.capability_status s
      where s.operation = $1 and s.account_id = $2 and s.status = 'degraded' and s.fix like $3
        and not exists (select 1 from ov.integration_checks k where k.integration = $4 and k.outcome = 'passed' and k.checked_at > s.last_check_at)`,
    [r.operation, r.accountId, `${REFUSED}%`, integration],
  ));
}

/** The provider accepted the credential again: the item a refusal opened is closed. */
export const credentialAccepted = (c: pg.PoolClient, accountId: string, now: Date): Promise<void> => resolveException(c, "connection", scope(accountId), now);
