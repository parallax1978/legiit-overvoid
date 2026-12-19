/**
 * What a family may plan with: granted operations with a usable capability status, and the directory's verified
 * destinations. Read-only.
 */
import type pg from "pg";
import { all } from "../../db/pool";
import type { FamilyContext, GrantedOperation, LiveState } from "../../families/types";

export const USABLE_CAPABILITY = ["implemented_unverified", "tested_in_sandbox", "verified_live"] as const;

export async function familyContext(c: pg.PoolClient, now: Date, liveUrls: string[] = []): Promise<FamilyContext> {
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
  return { now, granted, destinations, live: await latestLiveState(c, liveUrls) };
}

/**
 * The latest read of each URL that carried a revision (a blog post read with its API revision, a video with its
 * etag): the live state a change is prepared against. Signals are external data; only these structured fields are used.
 */
export async function latestLiveState(c: pg.PoolClient, urls: string[]): Promise<Map<string, LiveState>> {
  const out = new Map<string, LiveState>();
  const want = [...new Set(urls.filter(Boolean))];
  if (!want.length) return out;
  const rows = await all(
    c,
    `select distinct on (payload->>'url') payload->>'url' as url, payload->>'text' as text, payload->'meta' as meta, observed_at
       from ov.signals where payload->>'url' = any($1) and coalesce(payload->'meta'->>'stateHash', '') <> ''
      order by payload->>'url', observed_at desc, id desc`,
    [want],
  );
  for (const r of rows) {
    const m = (r.meta ?? {}) as Record<string, unknown>;
    const before: Record<string, unknown> = { title: m.title ?? r.text ?? null };
    for (const k of ["body", "description", "tags", "thumbnail"]) if (m[k] !== undefined) before[k] = m[k];
    out.set(r.url, { stateHash: String(m.stateHash), before, observedAt: new Date(r.observed_at).toISOString() });
  }
  return out;
}
