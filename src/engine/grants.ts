/**
 * Standing grants (plan section 4). A grant is recorded once per account and stays in force until revoked, expired
 * or invalidated. Revocation acts at once: dispatch rechecks the grant before every send and at every retry, so
 * queued work for the account is held from that moment; discovery sources backed by the account stop at the next
 * source sync. Recovery never undoes a revocation.
 */
import type pg from "pg";

export async function revokeGrant(c: pg.PoolClient, input: { accountId: string; userId: string; now: Date; reason?: string }): Promise<number> {
  const r = await c.query(`update ov.grants set revoked_at = $2 where account_id = $1 and revoked_at is null`, [input.accountId, input.now]);
  await c.query(`insert into ov.audit_log (actor, action, subject, detail) values ($1, 'grant.revoke', $2, $3)`, [input.userId, input.accountId, { reason: input.reason ?? null, grants: r.rowCount }]);
  return r.rowCount ?? 0;
}
