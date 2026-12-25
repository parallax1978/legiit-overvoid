/**
 * Visit ingestion (OD-05, OD-06, OD-11). Sessions come from the analytics source Chris connects (Matomo, GA4, Clicky or
 * the first-party tag) through a read operation whose readKind is "visits". Each visit is classified from its own
 * permitted first-party evidence: destination group (Legiit.com, Legiit Leads, other), visitor status (new,
 * returning, unknown) and seller status. The campaign that brought the visit is attribution only and never sets a
 * visit's class. Registrations are recorded as outcomes; seller registrations and unclear registrations are
 * excluded and earn no credit. Missing data stays unknown.
 */
import type pg from "pg";
import type { Handler } from "../runner";
import { all, one } from "../../db/pool";
import { classifyVisitor, classifyVisitSellerStatus, destinationGroup, type VisitorEvidence } from "../../core/measurement";
import { isExcludedOutcome, type OutcomeEventType, type RegistrationType } from "../../core/policy/seller-rule";
import type { DiscoveryItem, ReadResult } from "../../providers/types";
import type { FailureInfo } from "../../core/recovery";
import { credentialRefused } from "../refused-credential";
import { USABLE_CAPABILITY } from "./context";
import { evidenceClassOfEnv } from "../../core/types";
import { envClass } from "../deps";
import { reconcileVisitSources, recordCoverage, recordVisitOutage, siteOf, statedInterval, utcDay } from "../../measurement/visit-sources";
import { recordGoalDay } from "../../measurement/goal-days";
import { loadChoices, numOrNull } from "../choices";
import type { ChoiceReader } from "../../core/operating-choices";

const FILTERS = new Set(["bot", "staff", "preview", "synthetic", "link_scanner", "prefetch"]);

/** The versioned qualified-visit definition in force (metric_definitions, metric 'qualified_visit'). */
export interface QualifiedVisitDefinition {
  /** Engaged session per the analytics source's published definition: any one criterion is enough. */
  engagedSecondsOver: number;
  minPageViews: number;
  keyEventCounts: boolean;
  /** Only visits to the intended destination group count as qualified for that campaign. */
  requireIntendedGroup: boolean;
}

export interface VisitRow {
  eventId: string;
  occurredAt: Date;
  sessionKey: string | null;
  filterReason: string | null;
  measurable: boolean;
  qualified: boolean;
  destinationGroup: "legiit_com" | "legiit_leads" | "other";
  visitorStatus: "new" | "returning" | "unknown";
  sellerStatus: "verified_existing_seller" | "not_seller" | "unknown";
  campaignId: string | null;
  landingUrl: string | null;
  /** The site the visit landed on: its landing URL's host, or the host an aggregate source reported without a landing page. */
  site: string | null;
}

/** Pure classification of one session record (exported for tests). */
export function classifyVisit(item: DiscoveryItem, def: QualifiedVisitDefinition, intendedGroup: string | null, opts: { sourceConsentRecorded?: boolean } = {}): VisitRow {
  const m = (item.meta ?? {}) as Record<string, any>;
  // An aggregate analytics source reports no per-visit consent. Its new-or-returning flag counts as permitted
  // first-party evidence only where a person recorded the consent basis under which that source collects.
  const consent = m.consent === "granted" || m.consent === "denied" ? m.consent : opts.sourceConsentRecorded && m.analyticsFlag ? "granted" : "unknown";
  const landing = typeof m.landingUrl === "string" ? m.landingUrl : item.url || null;
  const site = siteOf(landing) ?? (typeof m.site === "string" && m.site ? siteOf(`https://${m.site}/`) : null);
  const group = landing ? destinationGroup(landing) : site ? destinationGroup(`https://${site}/`) : "other";
  let campaignId: string | null = null;
  if (landing) {
    try {
      campaignId = new URL(landing).searchParams.get("ov_c");
    } catch {
      campaignId = null;
    }
  }
  const filterReason = typeof m.filter === "string" && FILTERS.has(m.filter) ? m.filter : null;
  const evidence: VisitorEvidence = {
    consent,
    firstPartyId: m.firstPartyId && typeof m.firstPartyId.seenBefore === "boolean" ? { seenBefore: m.firstPartyId.seenBefore } : null,
    signedIn: m.signedIn && typeof m.signedIn.accountExistedBeforeVisit === "boolean" ? { accountExistedBeforeVisit: m.signedIn.accountExistedBeforeVisit, isSeller: typeof m.signedIn.isSeller === "boolean" ? m.signedIn.isSeller : null } : null,
    analyticsFlag: m.analyticsFlag === "new" || m.analyticsFlag === "returning" ? m.analyticsFlag : null,
  };
  const secs = typeof m.engagementSeconds === "number" ? m.engagementSeconds : null;
  const views = typeof m.pageViews === "number" ? m.pageViews : null;
  const keyEvent = typeof m.keyEvent === "boolean" ? m.keyEvent : null;
  // A source that applies the same published engaged-session definition itself (GA4 aggregates) reports the result
  // per session as engagedBySource; it is used only when the session carries no raw engagement fields.
  const bySource = typeof m.engagedBySource === "boolean" ? m.engagedBySource : null;
  const measurable = !!landing && (secs !== null || views !== null || keyEvent !== null || bySource !== null);
  const engaged = (secs !== null && secs > def.engagedSecondsOver) || (views !== null && views >= def.minPageViews) || (def.keyEventCounts && keyEvent === true) || (secs === null && views === null && keyEvent === null && bySource === true);
  const qualified = !filterReason && measurable && engaged && (!def.requireIntendedGroup || !intendedGroup || intendedGroup === group);
  return {
    eventId: String(m.eventId ?? item.externalId),
    occurredAt: new Date(item.observedAt),
    sessionKey: typeof m.sessionKey === "string" ? m.sessionKey : null,
    filterReason,
    measurable,
    qualified,
    destinationGroup: group,
    visitorStatus: classifyVisitor(evidence),
    sellerStatus: classifyVisitSellerStatus(evidence),
    campaignId,
    landingUrl: landing,
    site,
  };
}

export const visitsCollectHandler: Handler = async (ctx) => {
  const { deps } = ctx;
  const now = deps.clock.now();
  const reads = await ctx.tx("ov_app", (c) =>
    all(
      c,
      `select a.id as account_id, a.external_id, a.meta, op as operation from ov.accounts a
         join ov.grants g on g.account_id = a.id and g.revoked_at is null and (g.expires_at is null or g.expires_at > $1)
         cross join lateral unnest(g.operations) op
         join ov.capability_status s on s.operation = op and s.account_id = a.id and s.status = any($2)`,
      [now, USABLE_CAPABILITY],
    ),
  );
  const def = await ctx.tx("ov_app", (c) => loadDefinition(c));
  const attribution = { choices: await ctx.tx("ov_app", (c) => loadChoices(c)), now, env: envClass(deps) };
  let inserted = 0;
  let corrected = 0;
  let outcomes = 0;
  let goalDays = 0;
  let sources = 0;
  let refused = 0;
  const env = envClass(deps);
  for (const r of reads) {
    const reg = deps.providers.op(r.operation);
    if (!reg?.adapter.read || reg.spec.readKind !== "visits") continue;
    if (!def) return { kind: "done", result: { skipped: "no qualified-visit definition recorded" } };
    sources++;
    const key = `visits.cursor.${r.account_id}.${r.operation}`;
    const cursor = (await ctx.tx("ov_app", (c) => one(c, `select value from ov.settings where key = $1`, [key])))?.value ?? {};
    ctx.usage.providerCalls++;
    // Whether another source is covering a site this account reports, as of the last two days: a source that cannot
    // yet attribute its own visits (Matomo before it has seen one of Overvoid's links) leaves its newest days to that
    // source instead of outranking it. A source that stopped reporting, or reports another site, holds nothing back.
    // Before this account's first visits its sites are not known, so any source's recent coverage counts.
    const otherVisitSources = !!(await ctx.tx("ov_app", (c) =>
      one(
        c,
        `select 1 from ov.visit_coverage k
          where k.source <> $1 and k.status = 'covered' and k.to_at > $3
            and (not exists (select 1 from ov.visit_source_sites mine where mine.source = $1 and mine.account_id = $2)
                 or exists (select 1 from ov.visit_source_sites mine
                             where mine.source = $1 and mine.account_id = $2
                               and (k.site = mine.site
                                    or (k.site is null and k.account_id is not null
                                        and exists (select 1 from ov.visit_source_sites theirs where theirs.source = k.source and theirs.account_id = k.account_id and theirs.site = mine.site)))))
          limit 1`,
        [r.operation, r.account_id, new Date(now.getTime() - 2 * 86_400_000)],
      ),
    ));
    let res: ReadResult;
    try {
      res = await reg.adapter.read(deps.providerCtx, { operation: r.operation, accountId: r.account_id, externalAccountId: r.external_id, cursor, params: { otherVisitSources } });
    } catch (e) {
      // A provider that counts refused credentials towards a lockout is not asked again with the one it refused: the
      // source waits for a person, and this job goes on to the other sources instead of failing and being retried.
      const f = (e as { failure?: FailureInfo }).failure;
      if (!reg.adapter.refusedCredential || f?.class !== "auth_expired") throw e;
      await ctx.tx("ov_app", (c) => credentialRefused(c, { operation: r.operation, accountId: r.account_id, channel: reg.spec.channel, message: f.message, fix: reg.adapter.refusedCredential!.fix }, now));
      refused++;
      continue;
    }
    const n = await ctx.tx("ov_reconciler", async (c) => {
      let v = 0;
      let o = 0;
      let g = 0;
      const touched: Array<{ site: string; day: string }> = [];
      for (const item of res.items as DiscoveryItem[]) {
        if (item.kind === "outcome") {
          o += await recordOutcome(c, item, r.operation, evidenceClassOfEnv(deps.env.name));
          continue;
        }
        if (item.kind === "goal_day") {
          // Goals and orders the source reports per day. Whether one may count as a result is decided where it is
          // stored (seller and unclear sign-ups never do); a piece of work is credited as a visit would be.
          g += await recordGoalDay(c, item, { source: r.operation, accountId: r.account_id, defaultClass: evidenceClassOfEnv(deps.env.name), now, actionFor: (campaignId, day) => campaignAction(c, campaignId, { ...attribution, occurredAt: day }) });
          continue;
        }
        const opts = { sourceConsentRecorded: typeof r.meta?.consentBasis === "string" && r.meta.consentBasis.trim().length > 0 };
        const pre = classifyVisit(item, def.definition, null, opts);
        const found = await campaignAction(c, pre.campaignId, { ...attribution, occurredAt: pre.occurredAt });
        const intended = found?.destination_url ? destinationGroup(found.destination_url) : null;
        const row = classifyVisit(item, def.definition, intended, opts);
        // Credited to the action (its asset and variant) only inside its attribution window; the campaign stays.
        const action = found?.credited ? found : null;
        const raw = await one(c, `insert into ov.events_raw (event_id, source, received_at, payload) values ($1, $2, $3, $4) on conflict (event_id) do nothing returning id`, [row.eventId, r.operation, now, item]);
        if (!raw) {
          // Replaying the same reading changes nothing; a corrected reading updates the classification only.
          const u = await c.query(`update ov.events_raw set payload = $2, received_at = $3 where event_id = $1 and payload is distinct from $2::jsonb`, [row.eventId, item, now]);
          if (u.rowCount) {
            await c.query(`update ov.visits set measurable = $2, qualified = $3, filter_reason = $4, visitor_status = $5 where event_id = $1`, [row.eventId, row.measurable, row.qualified, row.filterReason, row.visitorStatus]);
            corrected++;
          }
          continue;
        }
        const asset = action?.asset_version_id ? await one(c, `select asset_id from ov.asset_versions where id = $1`, [action.asset_version_id]) : null;
        await c.query(
          `insert into ov.visits (event_id, occurred_at, session_key, filter_reason, measurable, qualified, destination_group, visitor_status, seller_status, campaign_id, asset_id, placement_id, variant_id, action_id, landing_url, metric_version, evidence_class, site)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
          [row.eventId, row.occurredAt, row.sessionKey, row.filterReason, row.measurable, row.qualified, row.destinationGroup, row.visitorStatus, row.sellerStatus, row.campaignId, asset?.asset_id ?? null, action ? String(action.payload?.request?.form ?? "") || null : null, action ? JSON.stringify(action.payload?.variant ?? {}) : null, action?.id ?? null, row.landingUrl, def.version, found?.evidence_class ?? evidenceClassOfEnv(deps.env.name), row.site],
        );
        if (row.site) touched.push({ site: row.site, day: utcDay(row.occurredAt) });
        v++;
      }
      // The sites this account reports sessions on take its coverage; the interval the read states it covered
      // completely is the evidence that the account's sites were measured then (no statement, no evidence).
      for (const site of new Set(touched.map((t) => t.site))) {
        const fresh = await c.query(`insert into ov.visit_source_sites (source, account_id, site, first_seen_at) values ($1, $2, $3, $4) on conflict do nothing`, [r.operation, r.account_id, site, now]);
        if (fresh.rowCount) touched.push({ site, day: utcDay(now) });
      }
      const stated = statedInterval(res.covered, now);
      if (stated && (await recordCoverage(c, { source: r.operation, accountId: r.account_id, site: null, status: "covered", ...stated, basis: { read: r.operation, statement: res.covered }, recordedBy: "visits_collect", evidenceClass: evidenceClassOfEnv(deps.env.name), now }))) {
        for (const x of await all(c, `select site from ov.visit_source_sites where source = $1 and account_id = $2`, [r.operation, r.account_id])) touched.push({ site: x.site, day: utcDay(now) });
      }
      // Another source may report the same visits on these sites: decide which source counts before this commits.
      await reconcileVisitSources(c, touched, now, env);
      return { v, o, g };
    });
    inserted += n.v;
    outcomes += n.o;
    goalDays += n.g;
    await ctx.tx("ov_app", (c) => c.query(`insert into ov.settings (key, value, updated_at) values ($1, $2, $3) on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at`, [key, res.cursor, now]));
  }
  return { kind: "done", result: { sources, visits: inserted, corrected, outcomes, goalDays, ...(refused ? { refused } : {}) } };
};

/**
 * The delivered action a visit's campaign id (ov_c, the work order id) belongs to: attribution only. `credited` says
 * whether the visit falls inside the action's attribution window (attribution.window_hours, a channel's own record
 * first): a visit that starts later than that after the action's delivery keeps its campaign but credits no action,
 * asset or variant. With no recorded window (or no visit time given) every visit through the action's link is credited.
 */
export async function campaignAction(c: pg.PoolClient, campaignId: string | null, at?: { occurredAt: Date; choices: ChoiceReader; now: Date; env: "production" | "other" }): Promise<{ id: string; evidence_class: string; asset_version_id: string | null; payload: any; destination_url: string | null; credited: boolean } | null> {
  if (!campaignId) return null;
  const a = await one(c, `select a.id, a.channel, coalesce(a.submitted_at, a.verified_at) as delivered_at, a.evidence_class, a.asset_version_id, a.payload, w.destination_url from ov.actions a join ov.work_orders w on w.id = a.work_order_id where w.id::text = $1 and a.state in ('verified', 'delivered_not_public') order by a.verified_at desc limit 1`, [campaignId]);
  if (!a) return null;
  const hours = at ? numOrNull(at.choices, "attribution.window_hours", [`channel:${a.channel}`], at.now, at.env) : null;
  const credited = hours === null || !a.delivered_at || Number.isNaN(at!.occurredAt.getTime()) || at!.occurredAt.getTime() <= new Date(a.delivered_at).getTime() + hours * 3600_000;
  return { id: a.id, evidence_class: a.evidence_class, asset_version_id: a.asset_version_id, payload: a.payload, destination_url: a.destination_url, credited };
}

export async function loadDefinition(c: pg.PoolClient): Promise<{ version: number; definition: QualifiedVisitDefinition } | null> {
  const row = await one(c, `select version, definition from ov.metric_definitions where metric = 'qualified_visit' order by version desc limit 1`);
  return row ? { version: row.version, definition: row.definition.rule as QualifiedVisitDefinition } : null;
}

/** Registrations and other conversions. Seller and unclear registrations are recorded only as excluded (OD-11). */
async function recordOutcome(c: pg.PoolClient, item: DiscoveryItem, source: string, defaultClass: string): Promise<number> {
  const m = (item.meta ?? {}) as Record<string, any>;
  const KNOWN: OutcomeEventType[] = ["registration", "first_service_listing", "seller_recruitment_lead", "visit", "trial_start", "demo_booked", "purchase", "subscription", "reply", "placement", "mention", "click", "engagement"];
  if (!KNOWN.includes(m.type)) return 0; // an outcome type with no definition is not recorded as a result
  const type = m.type as OutcomeEventType;
  const reg: RegistrationType | undefined = m.registrationType === "buyer" || m.registrationType === "seller" ? m.registrationType : type === "registration" ? "unknown" : undefined;
  const excluded = isExcludedOutcome({ type, registrationType: reg });
  let campaignId: string | null = null;
  try {
    campaignId = m.landingUrl ? new URL(String(m.landingUrl)).searchParams.get("ov_c") : null;
  } catch {
    campaignId = null;
  }
  const action = campaignId ? await one(c, `select a.id, a.evidence_class from ov.actions a where a.work_order_id::text = $1 and a.state in ('verified', 'delivered_not_public') limit 1`, [campaignId]) : null;
  const row = await one(
    c,
    `insert into ov.outcomes (event_id, type, registration_type, excluded, action_id, campaign_id, occurred_at, value, evidence_class) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict (event_id) do nothing returning id`,
    [String(m.eventId ?? item.externalId), type, reg ?? null, excluded, action?.id ?? null, campaignId, new Date(item.observedAt), { source }, action?.evidence_class ?? defaultClass],
  );
  return row ? 1 : 0;
}

/**
 * A visits-source outage confirmed by staff on the dashboard (Results → Tracking outages): the source, the site
 * (or every site the source measures), the interval and the reason. Recorded under the reconciler's role, and the
 * affected days are decided again at once: a working source counts instead, otherwise the interval reads unknown.
 */
export const visitOutageHandler: Handler = async (ctx) => {
  const { deps, job } = ctx;
  const p = job.payload as { source: string; site: string | null; from: string; to: string; reason: string; confirmedBy: string };
  const now = deps.clock.now();
  const r = await ctx.tx("ov_reconciler", (c) =>
    recordVisitOutage(c, { source: p.source, site: p.site, from: new Date(p.from), to: new Date(p.to), reason: p.reason, confirmedBy: p.confirmedBy, evidenceClass: evidenceClassOfEnv(deps.env.name) }, now, envClass(deps)),
  );
  return { kind: "done", result: r };
};
