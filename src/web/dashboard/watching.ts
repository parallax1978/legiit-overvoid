/**
 * What the system is watching: every source with what its last read did, what came of it, and when it runs next
 * (D-053). A source that is off or held says why, so "nothing found" is never confused with "never looked".
 */
import type pg from "pg";
import { all } from "../../db/pool";
import { FAMILIES } from "../../families/all";

const SOURCE_TITLE: Record<string, string> = {
  "ai.panel": "How AI assistants answer buyer questions",
  "bing.queries": "Bing search results for Legiit",
  "blog.inventory": "Legiit's published articles",
  "blog.revisions": "Current versions of articles waiting for a change",
  "bluesky.search": "Buyer questions on Bluesky",
  derivatives: "Published work worth reusing",
  "discourse.topics": "Legiit forum topics",
  "editorial.gaps": "What buyers search for and ask that no article answers",
  "events.speaking": "Events and speaking openings",
  "events.verified": "Verified events",
  "gsc.pages": "Google search results for Legiit",
  "international.signals": "Demand from other countries",
  "legiit.catalog": "Legiit's service catalog",
  "legiit.render": "Category pages as a visitor sees them",
  "legiit.sitemap": "Changes to Legiit's site map",
  "newsletter.material": "Material for a newsletter",
  "ops.health": "The system's own health",
  "paid.angles": "Proven work that could be advertised",
  "podcast.feed": "Your own podcast episodes",
  "podcast.shows": "Podcasts that take guests",
  "press.requests": "Journalists' requests",
  "reddit.search": "Buyer questions on Reddit",
  "results.review": "Verified results to act on",
  "return.due": "Customers due a return campaign",
  "site.pages": "Overvoid's own pages",
  "social.needs": "Buyer needs worth a post",
  "tools.computable": "Questions a free tool could answer",
  "tools.prices": "Prices the free tools use",
  "web.demand": "Buyer discussions on the web, read in full",
  "web.prospects": "Sites and people worth contacting",
  "web.search": "Web search",
  "x.search": "Buyer questions on X",
  "youtube.creators": "Creators who reach buyers",
  "youtube.live": "Scheduled live streams",
  "youtube.outliers": "Videos doing far better than usual",
  "youtube.own": "Your own videos",
};

const NAMES = new Map(FAMILIES.map((f) => [f.id as string, f.name]));
export const familyName = (id: string): string => NAMES.get(id) ?? id;
export const sourceTitle = (kind: string): string => SOURCE_TITLE[kind] ?? kind;
/** Kinds that several families read, each for its own purpose: without the purpose their rows look the same. */
const PURPOSE: Record<string, string> = {
  "02-research-listening": "buyer requests",
  "08-landing-measurement": "pages and tracking",
  "10-video-podcasts": "podcasts",
  "15-outreach": "sites to contact",
  "16-digital-pr": "press and mentions",
  "17-partnerships": "partners",
  "20-events": "events",
  "21-international-experiments": "other countries",
  "22-operations-qa": "deliveries and results",
};
const SHARED = new Set(["ops.health", "web.prospects", "web.search"]);
const rowTitle = (kind: string, family: string): string => (SHARED.has(kind) ? `${sourceTitle(kind)}: ${PURPOSE[family] ?? familyName(family)}` : sourceTitle(kind));

export async function watching(c: pg.PoolClient, now: Date) {
  const rows = await all(
    c,
    `select s.id, s.family, s.kind, s.config, s.active, s.last_run_at, s.last_success_at, s.last_outcome, s.last_outcome_detail, s.next_run_at, s.consecutive_failures, a.display_name as account,
            coalesce(r.reads, 0)::int as reads, coalesce(r.new_items, 0)::int as new_items, coalesce(r.findings, 0)::int as findings, coalesce(r.opportunities, 0)::int as opportunities
       from ov.sources s left join ov.accounts a on a.id = s.account_id
       left join lateral (select count(*) filter (where x.outcome in ('read', 'unchanged')) as reads, sum(x.new_items) as new_items, sum(x.findings) as findings, sum(x.opportunities) as opportunities from ov.source_reads x where x.source_id = s.id and x.at > $1) r on true
      order by s.last_run_at desc nulls last, s.id`,
    [new Date(now.getTime() - 86_400_000)],
  );
  const iso = (d: unknown) => (d ? new Date(d as string).toISOString() : null);
  const list = rows.map((s) => ({
    id: s.id as string,
    title: rowTitle(s.kind, s.family),
    family: familyName(s.family),
    account: (s.account as string | null) ?? null,
    active: s.active as boolean,
    lastRunAt: iso(s.last_run_at),
    lastSuccessAt: iso(s.last_success_at),
    outcome: (s.last_outcome as "read" | "unchanged" | "failed" | "held" | null) ?? null,
    detail: (s.last_outcome_detail as string | null) ?? null,
    failures: Number(s.consecutive_failures),
    nextRunAt: s.active ? iso(s.next_run_at) : null,
    day: { reads: s.reads as number, newItems: s.new_items as number, findings: s.findings as number, opportunities: s.opportunities as number },
  }));
  return {
    working: list.filter((s) => s.active && (s.outcome === "read" || s.outcome === "unchanged")),
    waiting: list.filter((s) => s.active && (s.outcome === "held" || s.outcome === null)),
    failing: list.filter((s) => s.active && s.outcome === "failed"),
    off: list.filter((s) => !s.active),
    day: list.reduce((t, s) => ({ reads: t.reads + s.day.reads, newItems: t.newItems + s.day.newItems, findings: t.findings + s.day.findings, opportunities: t.opportunities + s.day.opportunities }), { reads: 0, newItems: 0, findings: 0, opportunities: 0 }),
  };
}
