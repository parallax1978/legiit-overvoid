/**
 * What a family may plan with: granted operations with a usable capability status, the directory's verified
 * destinations, verified catalogue prices, and the live state of Overvoid's own site. Read-only.
 */
import type pg from "pg";
import { all } from "../../db/pool";
import type { FamilyContext, GrantedOperation, LiveState, SitePageSummary } from "../../families/types";
import { listedServices } from "../../legiit/listed-services";
import { contentHash } from "../../site/document";

export const USABLE_CAPABILITY = ["implemented_unverified", "tested_in_sandbox", "verified_live"] as const;

export async function familyContext(c: pg.PoolClient, now: Date, liveUrls: string[] = [], lessonClasses: string[] = []): Promise<FamilyContext> {
  const granted = await all<GrantedOperation & { op: string }>(
    c,
    `select a.id as "accountId", a.identity, a.channel, op as operation, s.status, g.exclusions
       from ov.accounts a
       join ov.grants g on g.account_id = a.id and g.revoked_at is null and (g.expires_at is null or g.expires_at > $1)
       cross join lateral unnest(g.operations) op
       join ov.capability_status s on s.operation = op and s.account_id = a.id
      where s.status = any($2)`,
    [now, USABLE_CAPABILITY],
  );
  const destinations = await all(c, `select url, product, destination_group as "group", status, destination_class as "destinationClass", title from ov.destinations where status = 'healthy' and destination_class in ('buyer', 'neutral')`);
  // Products with buyer or neutral pages in the directory, whatever their health now: work for a product whose pages
  // are all failing waits for one to heal instead of going out link-free as awareness.
  const directoryProducts = (await all(c, `select distinct product from ov.destinations where product is not null and destination_class in ('buyer', 'neutral')`)).map((r) => String(r.product));
  const servicePages = (await all(c, `select value from ov.facts where status = 'verified' and key like 'category:%' and value->>'url' is not null and value->>'name' is not null order by key`)).map((r) => ({ name: String(r.value.name), url: String(r.value.url), level: String(r.value.level ?? "category") }));
  const servicesListed = await listedServices(c);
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
  // Accounts whose own results show a poor audience fit for a product (learning, section 1b), from the evidence
  // class this environment learns from. A fit lesson lasts until the account's results for the product change it
  // (D-047); planning keeps a bounded share of that work on the account (planOn), so those results keep arriving.
  const poorFit = lessonClasses.length
    ? (await all(c, `select id, scope, prefer->>'product' as product from ov.lessons where status = 'active' and dimension like 'fit:%' and prefer->>'arm' = 'false' and evidence_class = any($1)`, [lessonClasses])).map((r) => ({ accountId: String(r.scope).replace(/^account:/, ""), product: String(r.product), lessonId: String(r.id) }))
    : [];
  return { now, granted, destinations, directoryProducts, servicePages, servicesListed, poorFit, live: await latestLiveState(c, liveUrls), prices: prices.map((r) => ({ key: r.key, value: r.value ?? {}, sources: Array.isArray(r.sources) ? r.sources : [] })), sitePages, siteRedirects };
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
