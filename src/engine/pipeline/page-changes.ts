/**
 * One proposed change per published blog page (family 04 to 06, D-057). A page can be flagged for several reasons, by
 * several families and on several days: no internal links, a title that claims an old year, a wrong fact, clicks lost.
 * Each flag used to open its own proposal, so one article could be rewritten twice against the same revision, the
 * second draft replacing the first in "Decisions waiting". Now a new reason joins the page's open proposal, which
 * keeps every finding behind it.
 *
 * When the page is read again and its content has changed, a reason that no longer holds is dropped, and a proposal
 * with none left is closed. Nothing is deleted: findings stay, and a merged or closed proposal says where it went.
 */
import type pg from "pg";
import { all, one } from "../../db/pool";
import { isBlogPage, OPEN_CHANGE as OPEN } from "../../families/blog-pages";
import { staleYear } from "../../families/blog-titles";
import type { OpportunityDraft } from "../../families/types";
import { pageKey } from "../content-clearance";

type Row = { id: string; family: string; finding_ids: string[]; products: string[]; audience_intents: string[]; angle: string; deadline: Date | null; meta: Record<string, any> | null; components: Record<string, number> | null; created_at: Date };

const LIVE_KEY = `lower(regexp_replace(regexp_replace(meta->>'liveUrl', '[?#].*$', ''), '^https?://(www\\.)?|/+$', '', 'g'))`;
/** The same page key in SQL as LIVE_KEY gives, so a lookup can use one expression on both sides. */
const sqlKey = (url: string) => url.replace(/[?#].*$/, "").replace(/^https?:\/\/(www\.)?|\/+$/gi, "").toLowerCase();

/** The latest of two windows; a proposal with an undated reason has none. */
const later = (a: Date | null | undefined, b: Date | null | undefined): Date | null => (a && b ? (new Date(a) > new Date(b) ? new Date(a) : new Date(b)) : null);
const union = (a: string[] | null | undefined, b: string[] | null | undefined): string[] => [...new Set([...(a ?? []), ...(b ?? [])])];

/** What the proposal says it is for: the page and every reason that holds. */
async function angleOf(c: pg.PoolClient, url: string, findingIds: string[]): Promise<{ angle: string; kinds: string[] }> {
  const f = await all(c, `select kind, summary from ov.findings where id = any($1::uuid[]) order by evidence_strength desc, observed_at, id`, [findingIds]);
  return { angle: `Refresh ${url}: ${f.map((x) => String(x.summary)).join("; and ")}`.slice(0, 1000), kinds: [...new Set(f.map((x) => String(x.kind)))] };
}

/** Joins a new reason to the page's open proposal. Null when there is none: the draft then opens one. */
export async function joinOpenChange(c: pg.PoolClient, o: OpportunityDraft, now: Date): Promise<string | null> {
  const url = String(o.meta?.liveUrl ?? "");
  if (o.workKind !== "modify_published" || !isBlogPage(url) || !o.findingIds.length) return null;
  const open = await one<Row>(c, `select * from ov.opportunities where ${OPEN} and ${LIVE_KEY} = $1 order by created_at, id limit 1 for update`, [sqlKey(url)]);
  if (!open) return null;
  await join(c, open, { findingIds: o.findingIds, products: o.products, intents: o.audienceIntents, deadline: o.deadline ?? null, components: o.components as Record<string, number>, meta: o.meta ?? {} }, now);
  return open.id;
}

async function join(c: pg.PoolClient, open: Row, x: { findingIds: string[]; products: string[]; intents: string[]; deadline: Date | null; components: Record<string, number>; meta: Record<string, any> }, now: Date): Promise<void> {
  const findingIds = union(open.finding_ids, x.findingIds);
  const url = String(open.meta?.liveUrl);
  const { angle, kinds } = await angleOf(c, url, findingIds);
  // The newest reading of the page is its "before"; a revision once known is kept until a read replaces it.
  const known = Object.fromEntries(Object.entries({ before: x.meta.before, stateHash: x.meta.stateHash }).filter(([, v]) => v !== null && v !== undefined));
  await c.query(
    `update ov.opportunities set finding_ids = $2, products = $3, audience_intents = $4, angle = $5, deadline = $6, components = $7, meta = coalesce(meta, '{}') || $8, next_check_at = least(coalesce(next_check_at, $9), $9), updated_at = $9 where id = $1`,
    [
      open.id, findingIds, union(open.products, x.products), union(open.audience_intents, x.intents), angle, open.deadline || x.deadline ? later(open.deadline, x.deadline) : null,
      { ...open.components, ...Object.fromEntries(Object.entries(x.components ?? {}).map(([k, v]) => [k, Math.max(Number(v), Number(open.components?.[k] ?? v))])) }, { ...known, reasons: kinds }, now,
    ],
  );
}

export interface Settled {
  merged: number;
  closed: number;
  dropped: number;
}

/**
 * Brings the open proposals for these pages (all of them when `urls` is null) up to date with the latest reading of
 * each: several for one page become one, reasons that no longer hold are dropped, and a proposal with none is closed.
 */
export async function settlePages(c: pg.PoolClient, urls: string[] | null, now: Date): Promise<Settled> {
  const out: Settled = { merged: 0, closed: 0, dropped: 0 };
  const keys = urls ? [...new Set(urls.filter(isBlogPage).map(sqlKey))] : null;
  if (keys && !keys.length) return out;
  const rows = (await all<Row>(c, `select * from ov.opportunities where ${OPEN} and meta->>'liveUrl' is not null and ($1::text[] is null or ${LIVE_KEY} = any($1)) order by created_at, id for update`, [keys])).filter((r) => isBlogPage(r.meta?.liveUrl));
  const pages = new Map<string, Row[]>();
  for (const r of rows) pages.set(sqlKey(r.meta!.liveUrl), [...(pages.get(sqlKey(r.meta!.liveUrl)) ?? []), r]);
  for (const group of pages.values()) {
    const [first, ...rest] = group as [Row, ...Row[]];
    for (const r of rest) {
      const current = (await one<Row>(c, `select * from ov.opportunities where id = $1`, [first.id]))!;
      await join(c, current, { findingIds: r.finding_ids, products: r.products, intents: r.audience_intents, deadline: r.deadline, components: r.components ?? {}, meta: r.meta ?? {} }, now);
      await close(c, r.id, { reason: "merged: the page's reasons are kept in one proposal", mergedInto: first.id }, now);
      out.merged++;
    }
    const url = String(first.meta!.liveUrl);
    const live = await one(c, `select payload->>'text' as title, payload->'meta' as meta, observed_at from ov.signals where payload->>'url' = $1 and payload->'meta' ? 'internalLinks' order by observed_at desc, id desc limit 1`, [url]);
    const ids = union(first.finding_ids, rest.flatMap((r) => r.finding_ids));
    const findings = await all(c, `select id, kind, observed_at from ov.findings where id = any($1::uuid[])`, [ids]);
    // Only what a reading of the page itself can settle is judged by it; clicks and wrong facts have their own sources.
    const holds = (f: { kind: string }) =>
      f.kind === "dated_title" ? staleYear(String(live?.title ?? first.meta?.before?.title ?? ""), now) !== null
      : f.kind === "no_internal_links" ? !live || live.meta?.internalLinks === null || Number(live.meta.internalLinks) === 0
      : true;
    const gone = findings.filter((f) => !holds(f as { kind: string }));
    if (!gone.length) continue;
    out.dropped += gone.length;
    const kept = ids.filter((id) => !gone.some((g) => g.id === id));
    if (!kept.length) {
      await close(c, first.id, { reason: "closed: the page as it stands now needs no change", dropped: gone.map((g) => g.kind) }, now);
      out.closed++;
      continue;
    }
    const { angle, kinds } = await angleOf(c, url, kept);
    await c.query(`update ov.opportunities set finding_ids = $2, angle = $3, meta = meta || $4, updated_at = $5 where id = $1`, [first.id, kept, angle, { reasons: kinds, dropped: gone.map((g) => ({ finding: g.id, kind: g.kind, at: now.toISOString() })) }, now]);
  }
  return out;
}

const close = (c: pg.PoolClient, id: string, decision: Record<string, unknown>, now: Date) =>
  c.query(`update ov.opportunities set state = 'retired', updated_at = $2, decision = jsonb_strip_nulls($3::jsonb || jsonb_build_object('at', $4::text, 'earlier', decision)) where id = $1`, [id, now, JSON.stringify(decision), now.toISOString()]);

/** Pages with a change still being prepared, reviewed or sent: the next change waits for it, so neither undoes the other. */
export async function pagesInChange(c: pg.PoolClient): Promise<Set<string>> {
  const rows = await all(
    c,
    `select distinct w.meta->'liveTarget'->>'url' as url from ov.work_orders w
      where w.meta->'liveTarget'->>'url' is not null and not w.preview
        and (w.state in ('queued', 'producing', 'checking', 'repairing')
          or exists (select 1 from ov.actions a where a.work_order_id = w.id and a.state in ('pending_review', 'eligible', 'scheduled', 'deferred', 'dispatching', 'uncertain')))`,
  );
  return new Set(rows.map((r) => pageKey(String(r.url))));
}
