/**
 * What a family may plan with: granted operations with a usable capability status, and the directory's verified
 * destinations. Read-only.
 */
import type pg from "pg";
import { all } from "../../db/pool";
import type { FamilyContext, GrantedOperation } from "../../families/types";

export const USABLE_CAPABILITY = ["implemented_unverified", "tested_in_sandbox", "verified_live"] as const;

export async function familyContext(c: pg.PoolClient, now: Date): Promise<FamilyContext> {
  const granted = await all<GrantedOperation & { op: string }>(
    c,
    `select a.id as "accountId", a.identity, a.channel, op as operation, s.status
       from ov.accounts a
       join ov.grants g on g.account_id = a.id and g.revoked_at is null and (g.expires_at is null or g.expires_at > $1)
       cross join lateral unnest(g.operations) op
       join ov.capability_status s on s.operation = op and s.account_id = a.id
      where s.status = any($2)`,
    [now, USABLE_CAPABILITY],
  );
  const destinations = await all(c, `select url, product, destination_group as "group", status, destination_class as "destinationClass", title from ov.destinations where status = 'healthy' and destination_class in ('buyer', 'neutral')`);
  return { now, granted, destinations };
}
