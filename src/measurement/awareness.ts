/**
 * Link-free awareness (OD-06): relevant attention that brings no visit. Two kinds are recorded here, by the reconciler
 * role that owns result evidence:
 * - own_post: one of our public originals, verified by a signed-out view, that carries no link;
 * - placement: a third-party page that shows our item (its title or a sentence of it) without linking to Legiit.
 * Each row keeps the work's locale, so a localized campaign that needs no landing page is reported by locale, and its
 * relevance is the audience relevance scored for the opportunity (unknown when none was scored). Awareness is never
 * turned into visits, and a linked post is measured by its visits instead.
 */
import type pg from "pg";

/** A post request that carries no link: no tracked link, no destination and no URL in its text. */
export function linkFree(request: Record<string, unknown> | null | undefined): boolean {
  if (!request) return false;
  if (request.link || request.destination) return false;
  const text = [request.text, request.title, request.altText].filter((x) => typeof x === "string").join("\n");
  return !/\bhttps?:\/\//i.test(text);
}

export async function recordAwareness(c: pg.PoolClient, i: { actionId: string; kind: "own_post" | "placement"; url: string; outlet: string; now: Date }): Promise<boolean> {
  const r = await c.query(
    `insert into ov.awareness (outlet, url, verified_at, relevance, locale, campaign_id, action_id, evidence_class, kind, channel)
     select $2, $3, $4, (o.score->'components'->>'audienceRelevance')::numeric, w.meta->>'locale', w.id::text, a.id, a.evidence_class, $5, a.channel
       from ov.actions a left join ov.work_orders w on w.id = a.work_order_id left join ov.opportunities o on o.id = w.opportunity_id
      where a.id = $1
     on conflict (url) do nothing`,
    [i.actionId, i.outlet.slice(0, 300), i.url.slice(0, 2000), i.now, i.kind],
  );
  return (r.rowCount ?? 0) > 0;
}
