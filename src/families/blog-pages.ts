/** Legiit's published blog pages with an open proposal to change them (families 04 to 06, D-057). */
import type pg from "pg";

export const isBlogPage = (url: string | null | undefined): boolean => !!url && /^https?:\/\/(?:www\.)?legiit\.com\/blog\//i.test(url);

/** Opportunities that propose a change to something published and have not been taken up yet. */
export const OPEN_CHANGE = `work_kind = 'modify_published' and state in ('detected', 'scored')`;

/**
 * Pages whose revision is missing or older than the page's latest public reading, strongest evidence first: what the
 * account-backed revision read takes next. `checked` is when this source last asked for a page without learning
 * anything new; such a page is asked for again after a day, or as soon as the public reading changes.
 */
export async function pagesNeedingRevision(c: pg.PoolClient, checked: Record<string, string>, limit: number, now: Date): Promise<string[]> {
  const rows = (await c.query(
    `select o.url, o.strength, feed.at as feed_at, rev.at as rev_at from (
        select meta->>'liveUrl' as url, max(coalesce((components->>'evidenceStrength')::float, 0)) as strength, min(created_at) as since from ov.opportunities
         where ${OPEN_CHANGE} and meta->>'liveUrl' is not null group by 1) o
       left join lateral (select max(observed_at) as at from ov.signals s where s.payload->>'url' = o.url and coalesce(s.payload->'meta'->>'stateHash', '') = '') feed on true
       left join lateral (select max(observed_at) as at from ov.signals s where s.payload->>'url' = o.url and coalesce(s.payload->'meta'->>'stateHash', '') <> '') rev on true
      where rev.at is null or feed.at > rev.at
      order by o.strength desc, o.since, o.url`,
  )).rows;
  const due = rows.filter((r) => {
    if (!isBlogPage(r.url)) return false;
    const last = checked[r.url] ? new Date(checked[r.url]!) : null;
    return !last || (r.feed_at && new Date(r.feed_at) > last) || now.getTime() - last.getTime() >= 24 * 3600_000;
  });
  return due.slice(0, Math.max(1, limit)).map((r) => String(r.url));
}
