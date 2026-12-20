/**
 * First-party tag events → visits (OD-05, OD-06, OD-08, OD-11; plan section 10).
 *
 * A visit is a landing page view (an arrival from outside the site). Its class comes only from its own events:
 * - destination group from the landing URL (Legiit.com, Legiit Leads, other);
 * - visitor status from consented first-party evidence (the tag's visitor marker as it stood when the visit began),
 *   so without consent it stays unknown; the campaign that brought the visit is attribution only;
 * - engagement from the visit's own readings: the landing page's visible seconds and, under consent, every page and
 *   reading of the visit's session; without consent later pages cannot be linked, so page views stay unknown;
 * - the filter (prefetch, crawler, preview, automation) the ingest route proved for the landing request.
 * Events arrive late (engagement is sent when a page is hidden), so every new event re-derives the visits it belongs
 * to and a changed reading updates the stored classification (late and corrected data reopen decisions).
 * Redirect clicks are never read here: a click is not a visit.
 */
import type pg from "pg";
import type { Handler } from "../runner";
import { all, one } from "../../db/pool";
import { envClass } from "../deps";
import { loadChoices, numOrNull } from "../choices";
import { destinationGroup } from "../../core/measurement";
import type { DiscoveryItem } from "../../providers/types";
import { campaignAction, classifyVisit, loadDefinition, type QualifiedVisitDefinition } from "./visits";
import { evidenceClassOfEnv } from "../../core/types";
import { reconcileVisitSources, recordCoverage, siteOf, utcDay } from "../../measurement/visit-sources";
import type { ChoiceReader } from "../../core/operating-choices";

export interface StoredTagEvent {
  eventId: string;
  receivedAt: Date;
  payload: Record<string, any>;
}

/** Events read per transaction. A chunk size, not an operating choice: it changes how work is split, never what is measured. */
const PAGE = 500;

const byReceived = (a: StoredTagEvent, b: StoredTagEvent) => a.receivedAt.getTime() - b.receivedAt.getTime() || a.eventId.localeCompare(b.eventId);

/** The consented event that fixes a visit's identity: the landing event, or the first consented reading of its page. */
export function visitEvidence(landing: StoredTagEvent, events: ReadonlyArray<StoredTagEvent>): StoredTagEvent | null {
  const own = events.filter((e) => e.payload.type === "engagement" && e.payload.page_event_id === landing.eventId).sort(byReceived);
  return [landing, ...own].find((e) => e.payload.consent === "granted" && typeof e.payload.session_key === "string") ?? null;
}

/** Pure: the session record for one landing page view, from the events that belong to it. */
export function tagVisitItem(landing: StoredTagEvent, events: ReadonlyArray<StoredTagEvent>): DiscoveryItem {
  const p = landing.payload;
  const evidence = visitEvidence(landing, events);
  const sessionKey: string | null = evidence ? evidence.payload.session_key : null;
  const pages = new Set<string>([landing.eventId]);
  if (sessionKey) for (const e of events) if (e.payload.type === "page_view" && e.payload.session_key === sessionKey) pages.add(e.eventId);
  // Engagement readings are cumulative per page: the latest (largest) reading of each page counts once.
  const perPage = new Map<string, number>();
  for (const e of events) {
    if (e.payload.type !== "engagement" || !pages.has(e.payload.page_event_id)) continue;
    const s = Number(e.payload.engaged_seconds);
    if (Number.isFinite(s)) perPage.set(e.payload.page_event_id, Math.max(perPage.get(e.payload.page_event_id) ?? 0, s));
  }
  const engagementSeconds = perPage.size ? [...perPage.values()].reduce((a, b) => a + b, 0) : null;
  const visitor = evidence?.payload.visitor;
  return {
    externalId: landing.eventId,
    observedAt: landing.receivedAt.toISOString(),
    url: p.page_url,
    text: "",
    kind: "session",
    meta: {
      eventId: landing.eventId,
      source: "tag",
      landingUrl: p.page_url,
      consent: evidence ? "granted" : p.consent === "denied" ? "denied" : "unknown",
      firstPartyId: visitor && typeof visitor.seen_before === "boolean" ? { seenBefore: visitor.seen_before } : null,
      engagementSeconds,
      pageViews: sessionKey ? pages.size : null,
      filter: p.ingest?.filter ?? null,
      sessionKey,
    },
  };
}

const isLanding = (p: Record<string, any>) => p.type === "page_view" && p.landing === true;

async function tagEvents(c: pg.PoolClient, where: string, params: unknown[]): Promise<StoredTagEvent[]> {
  const rows = await all(c, `select event_id, received_at, payload from ov.events_raw where source = 'tag' and (${where})`, params);
  return rows.map((r) => ({ eventId: r.event_id, receivedAt: new Date(r.received_at), payload: r.payload }));
}

/** Re-derive one visit from everything recorded for it; insert it, or update a changed classification. */
async function deriveVisit(c: pg.PoolClient, landingId: string, def: { version: number; definition: QualifiedVisitDefinition }, defaultClass: string, attribution: { choices: ChoiceReader; now: Date; env: "production" | "other" }, touched: Array<{ site: string; day: string }>): Promise<"inserted" | "updated" | "unchanged" | "not_landing"> {
  const [landing] = await tagEvents(c, `event_id = $1`, [landingId]);
  if (!landing || !isLanding(landing.payload)) return "not_landing";
  let events = await tagEvents(c, `payload->>'page_event_id' = $1`, [landingId]);
  const evidence = visitEvidence(landing, events);
  if (evidence) events = await tagEvents(c, `payload->>'page_event_id' = $1 or payload->>'session_key' = $2`, [landingId, evidence.payload.session_key]);
  const item = tagVisitItem(landing, events);
  const pre = classifyVisit(item, def.definition, null);
  const found = await campaignAction(c, pre.campaignId, { ...attribution, occurredAt: pre.occurredAt });
  const row = classifyVisit(item, def.definition, found?.destination_url ? destinationGroup(found.destination_url) : null);
  // Credited to the action (its asset and variant) only inside its attribution window; the campaign stays.
  const action = found?.credited ? found : null;
  const existing = await one(c, `select measurable, qualified, filter_reason, visitor_status, session_key from ov.visits where event_id = $1`, [landingId]);
  if (existing) {
    if (existing.measurable === row.measurable && existing.qualified === row.qualified && existing.filter_reason === row.filterReason && existing.visitor_status === row.visitorStatus && existing.session_key === row.sessionKey) return "unchanged";
    await c.query(`update ov.visits set measurable = $2, qualified = $3, filter_reason = $4, visitor_status = $5, session_key = $6 where event_id = $1`, [landingId, row.measurable, row.qualified, row.filterReason, row.visitorStatus, row.sessionKey]);
    return "updated";
  }
  const asset = action?.asset_version_id ? await one(c, `select asset_id from ov.asset_versions where id = $1`, [action.asset_version_id]) : null;
  await c.query(
    `insert into ov.visits (event_id, occurred_at, session_key, filter_reason, measurable, qualified, destination_group, visitor_status, seller_status, campaign_id, asset_id, placement_id, variant_id, action_id, landing_url, metric_version, evidence_class, site)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
    [row.eventId, row.occurredAt, row.sessionKey, row.filterReason, row.measurable, row.qualified, row.destinationGroup, row.visitorStatus, row.sellerStatus, row.campaignId, asset?.asset_id ?? null, action ? String(action.payload?.request?.form ?? "") || null : null, action ? JSON.stringify(action.payload?.variant ?? {}) : null, action?.id ?? null, row.landingUrl, def.version, found?.evidence_class ?? defaultClass, row.site],
  );
  if (row.site) touched.push({ site: row.site, day: utcDay(row.occurredAt) });
  return "inserted";
}

export const tagVisitsHandler: Handler = async (ctx) => {
  const { deps } = ctx;
  const now = deps.clock.now();
  const env = envClass(deps);
  const def = await ctx.tx("ov_reconciler", (c) => loadDefinition(c));
  if (!def) return { kind: "done", result: { skipped: "no qualified-visit definition recorded" } };
  // Stop well inside the lease so a long backlog never outlives this run's lease; the next run continues.
  const choices = await ctx.tx("ov_reconciler", (c) => loadChoices(c));
  const lease = numOrNull(choices, "jobs.lease_seconds", [], now, env);
  const budgetMs = lease === null ? null : (lease * 1000) / 2;
  const started = performance.now();
  const defaultClass = evidenceClassOfEnv(deps.env.name);
  const totals = { events: 0, inserted: 0, updated: 0, unchanged: 0, human: 0, more: false };
  for (;;) {
    const page = await ctx.tx("ov_reconciler", async (c) => {
      const batch = await all(c, `select id, event_id, received_at, payload from ov.events_raw where source = 'tag' and processed_at is null order by received_at, id limit $1 for update skip locked`, [PAGE]);
      if (!batch.length) return 0;
      const candidates = new Set<string>();
      const sessions = new Set<string>();
      // Coverage evidence: a UTC day on which the events route stored an unfiltered event from a site's own pages
      // (any page, not only landings: a healthy day without a new visitor still shows the tag installed and sending).
      const covered = new Map<string, { site: string; day: string; events: number }>();
      for (const e of batch) {
        const p = e.payload ?? {};
        if (isLanding(p)) candidates.add(e.event_id);
        if (p.type === "engagement" && typeof p.page_event_id === "string") candidates.add(p.page_event_id);
        if (typeof p.session_key === "string") sessions.add(p.session_key);
        if (!p.ingest?.filter) {
          totals.human++;
          const site = siteOf(p.page_url);
          const day = utcDay(new Date(e.received_at));
          if (site) covered.set(`${site} ${day}`, { site, day, events: (covered.get(`${site} ${day}`)?.events ?? 0) + 1 });
        }
      }
      if (sessions.size) {
        const keys = [...sessions];
        for (const r of await all(c, `select event_id from ov.visits where session_key = any($1)`, [keys])) candidates.add(r.event_id);
        for (const r of await all(c, `select event_id from ov.events_raw where source = 'tag' and payload->>'session_key' = any($1) and payload->>'type' = 'page_view' and payload->>'landing' = 'true'`, [keys])) candidates.add(r.event_id);
      }
      await c.query(`update ov.events_raw set processed_at = $2 where id = any($1)`, [batch.map((e) => e.id), now]);
      const touched: Array<{ site: string; day: string }> = [];
      for (const id of candidates) {
        const r = await deriveVisit(c, id, def, defaultClass, { choices, now, env }, touched);
        if (r === "inserted") totals.inserted++;
        else if (r === "updated") totals.updated++;
        else if (r === "unchanged") totals.unchanged++;
      }
      for (const k of covered.values()) {
        const from = new Date(`${k.day}T00:00:00.000Z`);
        await recordCoverage(c, { source: "tag", site: k.site, status: "covered", from, to: new Date(from.getTime() + 86_400_000), calendar: "UTC", basis: { events: k.events }, recordedBy: "tag_visits", evidenceClass: defaultClass, now });
        touched.push({ site: k.site, day: k.day });
      }
      // An analytics source may report the same visits on these sites: decide which source counts before this commits.
      await reconcileVisitSources(c, touched, now, env);
      return batch.length;
    });
    totals.events += page;
    if (page < PAGE) break;
    if (budgetMs !== null && performance.now() - started > budgetMs) {
      totals.more = true;
      break;
    }
  }
  if (totals.human > 0) {
    // Valid events from the site's own pages prove the tag is installed and sending: visits are measured.
    await ctx.tx("ov_reconciler", (c) =>
      c.query(
        `insert into ov.capability_status (operation, account_id, status, last_check_at) values ('tag.events', '*', $1, $2)
         on conflict (operation, account_id) do update set status = excluded.status, last_check_at = excluded.last_check_at where ov.capability_status.status <> 'blocked'`,
        [deps.env.name === "production" ? "verified_live" : "tested_in_sandbox", now],
      ),
    );
  }
  return { kind: "done", result: totals };
};
