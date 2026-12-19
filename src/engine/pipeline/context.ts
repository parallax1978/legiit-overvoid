/**
 * What a family may plan with: granted operations with a usable capability status, the directory's verified
 * destinations, verified catalogue prices, and the live state of Overvoid's own site. Read-only.
 */
import type pg from "pg";
import { all } from "../../db/pool";
import type { FamilyContext, GrantedOperation, SitePageSummary } from "../../families/types";
import { contentHash } from "../../site/document";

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
  const prices = await all(c, `select key, value, sources from ov.facts where status = 'verified' and key like 'price:seo:%' order by key`);
  const pages = await all(
    c,
    `select p.slug, p.kind, p.account_id, p.state_hash, p.variant_share, lv.document as control, vv.document as variant
       from ov.site_pages p
       join ov.site_page_versions lv on lv.id = p.live_version_id
       left join ov.site_page_versions vv on vv.id = p.variant_version_id
      order by p.slug`,
  );
  const sitePages: SitePageSummary[] = pages.map((r) => ({
    slug: r.slug,
    kind: r.kind,
    accountId: r.account_id,
    title: String(r.control?.title ?? ""),
    stateHash: r.state_hash,
    tool: r.control?.tool ?? null,
    toolHash: r.control?.tool ? contentHash(r.control.tool) : null,
    ctaHref: r.control?.cta?.href ?? null,
    variant: r.variant ? { share: Number(r.variant_share), ctaHref: r.variant?.cta?.href ?? null } : null,
  }));
  const siteRedirects = (await all(
    c,
    `select r.path, r.account_id as "accountId", v.target, v.status, r.state_hash as "stateHash"
       from ov.site_redirects r join ov.site_redirect_versions v on v.id = r.current_version_id
      where v.target is not null order by r.path`,
  )).map((r) => ({ path: r.path, accountId: r.accountId, target: r.target, status: Number(r.status), stateHash: r.stateHash }));
  return { now, granted, destinations, prices: prices.map((r) => ({ key: r.key, value: r.value ?? {}, sources: Array.isArray(r.sources) ? r.sources : [] })), sitePages, siteRedirects };
}
