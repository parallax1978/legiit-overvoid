/** The ready-made links for published articles (D-122): what the team adds, article by article, the most seen first. */
import type pg from "pg";
import { all, one } from "../../db/pool";
import type { LinkEdit } from "../../legiit/link-edits";

export interface ArticleLinks {
  id: string;
  title: string;
  url: string;
  /** Times searchers saw it in the latest reading; null without one. */
  seen: number | null;
  edits: LinkEdit[];
}

const OPEN = `o.state in ('detected', 'scored') and o.work_kind = 'modify_published' and o.meta->'reasons' ? 'no_internal_links' and jsonb_typeof(o.meta->'linkEdits') = 'array' and jsonb_array_length(o.meta->'linkEdits') > 0`;

export async function readyLinks(c: pg.PoolClient, limit: number, offset = 0): Promise<{ total: number; links: number; articles: ArticleLinks[] }> {
  const t = await one<{ total: number; links: number }>(c, `select count(*)::int as total, coalesce(sum(jsonb_array_length(o.meta->'linkEdits')), 0)::int as links from ov.opportunities o where ${OPEN}`);
  const rows = limit
    ? await all<{ id: string; url: string; title: string | null; seen: string | null; edits: LinkEdit[] }>(
        c,
        `select o.id, o.meta->>'liveUrl' as url, o.meta->'linkEdits' as edits, coalesce(o.meta->'before'->>'title', f.quote) as title, s.seen
           from ov.opportunities o
           left join lateral (select f.quote from ov.findings f where f.id = any(o.finding_ids) and f.kind = 'no_internal_links' order by f.observed_at desc limit 1) f on true
           left join lateral (select sum(x.n) as seen from (select distinct on (g.source_id, coalesce(g.payload->'meta'->>'query', '')) nullif(g.payload->'metrics'->>'impressions', '')::numeric as n
                from ov.signals g join ov.sources src on src.id = g.source_id and src.kind = 'gsc.pages' where g.payload->>'url' = o.meta->>'liveUrl' order by g.source_id, coalesce(g.payload->'meta'->>'query', ''), g.observed_at desc) x) s on true
          where ${OPEN} order by s.seen desc nulls last, o.id limit $1 offset $2`,
        [limit, offset],
      )
    : [];
  return { total: t?.total ?? 0, links: t?.links ?? 0, articles: rows.map((r) => ({ id: String(r.id), title: (r.title ?? "").trim() || r.url, url: r.url, seen: r.seen === null ? null : Number(r.seen), edits: r.edits })) };
}
