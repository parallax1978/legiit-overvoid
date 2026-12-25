/**
 * Visit funnel and cost per qualified visit, from stored visits (brief section 7, scenario 3, family 22).
 *
 * - Qualified visit rate = qualified sessions / eligible measurable landing sessions, with measurement coverage
 *   (measurable / eligible) beside it. Filtered sessions (bots, staff, previews, synthetic tests, link scanners,
 *   prefetches) are counted with their reasons and never enter either figure.
 * - Paid cost per qualified visit = matched media spend / attributed paid qualified sessions. Spend is what the ads
 *   platform reports for a campaign Overvoid launched, to date; the sessions are the visits attributed to that
 *   campaign's launch, to date, so numerator and denominator cover the same campaign and the same span.
 * - The fully loaded figure is separate and declares what it includes: media, AI, creative, placement and other
 *   costs attributable to the campaign's work, each with its basis. A cost with no recorded rate or amount makes the
 *   figure unknown with the reason, never a lower number.
 *
 * Zero and missing denominators read unknown with a reason. Clicks and impressions never create visits: only
 * sessions an analytics source reported are counted. Visits are keyed by event id, so a replayed reading changes
 * nothing here; a visit two sources both reported counts once (counted visits only, visit-sources.ts). A destination
 * no source has reported reads unknown with the reason, never zero, whatever other destinations show.
 */
import type pg from "pg";
import { all, one } from "../db/pool";
import { funnel, ratio, unknown, type FilterReason, type FunnelMetrics, type Measured, type SessionRecord } from "../core/measurement";
import { durableEvents, type CostRates } from "../engine/pipeline/ops";
import { longContextStarts, modelUsageMinor } from "../core/cost-rates";
import { USABLE_CAPABILITY } from "../engine/pipeline/context";
import { groupCoverage, siteCoverage, siteOf, trackedPaths } from "./visit-sources";

export type DestinationGroup = "legiit_com" | "legiit_leads" | "other";
const GROUPS: DestinationGroup[] = ["legiit_com", "legiit_leads", "other"];

interface VisitRowLite {
  event_id: string;
  filter_reason: string | null;
  measurable: boolean;
  qualified: boolean;
  destination_group: DestinationGroup;
}

function toSessions(rows: VisitRowLite[]): SessionRecord[] {
  return rows.map((r) => ({
    id: r.event_id,
    eventId: r.event_id,
    filter: (r.filter_reason as FilterReason | null) ?? null,
    measurable: r.measurable,
    qualified: r.qualified,
    destination: r.destination_group,
    visitor: { consent: "unknown" },
    campaignId: null,
  }));
}

export interface PeriodFunnel {
  overall: FunnelMetrics;
  byDestination: Record<DestinationGroup, FunnelMetrics>;
  /** Destination groups whose visits are not measured in the period, with the reason (their rates read unknown). */
  unmeasured: Partial<Record<DestinationGroup, string>>;
}

/** The funnel over visits that occurred in (start, end]. No spend is matched here; see paidCostPerQualifiedVisit. */
export async function periodFunnel(c: pg.PoolClient, start: Date, end: Date): Promise<PeriodFunnel> {
  const rows = (await all(c, `select event_id, filter_reason, measurable, qualified, destination_group from ov.visits where occurred_at > $1 and occurred_at <= $2 and counted`, [start, end])) as VisitRowLite[];
  const sessions = toSessions(rows);
  const strip = (f: FunnelMetrics): FunnelMetrics => ({ ...f, costPerQualifiedVisit: unknown("no spend is matched to all visits; see paid campaigns") });
  const coverage = await groupCoverage(c, start, end);
  const unmeasured: Partial<Record<DestinationGroup, string>> = {};
  const byDestination = Object.fromEntries(
    GROUPS.map((g) => {
      const f = strip(funnel(sessions.filter((s) => s.destination === g), null));
      const why = coverage[g];
      if (!why) return [g, f];
      unmeasured[g] = why;
      return [g, { ...f, coverage: unknown(why), qualifiedVisitRate: unknown(why) }];
    }),
  ) as Record<DestinationGroup, FunnelMetrics>;
  return { overall: strip(funnel(sessions, null)), byDestination, unmeasured };
}

export interface CostLine {
  category: "media" | "ai" | "creative" | "placement" | "other";
  amountMinor: number | null;
  basis: "provider_report" | "estimate" | "recorded_commitment" | "none";
  detail: string;
}

export interface PaidCampaignCost {
  managedCampaignId: string;
  platform: string;
  externalCampaignId: string;
  state: string;
  currency: string | null;
  workOrderId: string | null;
  spendMinor: number | null;
  spendReportedAt: string | null;
  sessions: { total: number; eligible: number; measurable: number; qualified: number };
  qualifiedVisitRate: Measured;
  coverage: Measured;
  /** Matched media spend / attributed paid qualified sessions, in major units of the campaign's currency. */
  costPerQualifiedVisit: Measured;
  fullyLoaded: { costPerQualifiedVisit: Measured; totalMinor: number | null; included: CostLine[]; note: string };
}

const RATE_CURRENCY = "USD"; // operating-cost rates and ov.costs are recorded in USD minor units

/**
 * Per managed campaign that Overvoid launched (a handed-over campaign has no tagged sessions to match): the paid cost
 * per qualified visit and the fully loaded figure, both to date. The list holds campaigns that were live or reported
 * spend after `since`.
 */
export async function paidCostPerQualifiedVisit(c: pg.PoolClient, since: Date, until: Date): Promise<PaidCampaignCost[]> {
  const camps = await all(
    c,
    `select m.id, m.platform, m.external_campaign_id, m.state, m.currency, m.spend_minor, m.spend_reported_at, m.launch_action_id, a.work_order_id,
            coalesce(a.verified_at, a.submitted_at, m.created_at) as launched_at, a.payload - 'members' - 'audience' as content
       from ov.managed_campaigns m join ov.actions a on a.id = m.launch_action_id
      where m.created_at <= $2 and (m.state in ('paused_created', 'active') or coalesce(m.spend_reported_at, m.created_at) > $1)
      order by m.created_at`,
    [since, until],
  );
  const rates = ((await one(c, `select value from ov.settings where key = 'cost.rates'`))?.value ?? {}) as CostRates;
  // Without an analytics source the sessions are not measured: unknown, never a zero that would make spend look wasted.
  const measuredVisits = !!(await one(c, `select 1 from ov.capability_status where status = any($1) and (operation like 'matomo.%' or operation like 'ga4.%' or operation like 'clicky.%' or operation like 'tag.%') limit 1`, [USABLE_CAPABILITY]));
  const out: PaidCampaignCost[] = [];
  for (const m of camps) {
    const rows = (await all(c, `select event_id, filter_reason, measurable, qualified, destination_group from ov.visits where action_id = $1 and occurred_at <= $2 and counted`, [m.launch_action_id, until])) as VisitRowLite[];
    const spend = m.spend_minor === null ? null : Number(m.spend_minor);
    const f = funnel(toSessions(rows), spend);
    // The sites the launched ads send people to (their tracked links) must be measured: a source healthy on another site
    // does not make this campaign's missing sessions zero.
    const sites = [...new Set((m.work_order_id ? trackedPaths(m.content, m.work_order_id) : []).map(siteOf).filter((x): x is string => !!x))];
    const uncovered = [...(await siteCoverage(c, sites, new Date(m.launched_at))).entries()].filter(([, why]) => why !== null);
    const noVisits = !measuredVisits ? unknown("visits not measured: no analytics source connected") : uncovered.length ? unknown(`visits not measured on ${uncovered.map(([s, why]) => `${s} (${why})`).join("; ")}`) : null;
    const cpqv: Measured = !measuredVisits ? noVisits! : spend === null ? unknown("spend not reported by the platform yet") : noVisits ?? f.costPerQualifiedVisit;
    const lines = await attributableCosts(c, m, spend, rates, until);
    const unknownLines = lines.filter((l) => l.amountMinor === null);
    const total = unknownLines.length ? null : lines.reduce((s, l) => s + (l.amountMinor ?? 0), 0);
    let loaded: Measured;
    if (unknownLines.length) loaded = unknown(`incomplete cost: ${unknownLines.map((l) => `${l.category} (${l.detail})`).join("; ")}`);
    else if (m.currency && m.currency !== RATE_CURRENCY && lines.some((l) => l.category !== "media" && (l.amountMinor ?? 0) > 0)) loaded = unknown(`incomplete cost: media is in ${m.currency} and operating costs in ${RATE_CURRENCY}, with no exchange rate recorded`);
    else if (noVisits) loaded = noVisits;
    else loaded = ratio(total! / 100, f.qualified, "fully loaded cost per qualified visit");
    out.push({
      managedCampaignId: m.id,
      platform: m.platform,
      externalCampaignId: m.external_campaign_id,
      state: m.state,
      currency: m.currency ?? null,
      workOrderId: m.work_order_id ?? null,
      spendMinor: spend,
      spendReportedAt: m.spend_reported_at ? new Date(m.spend_reported_at).toISOString() : null,
      sessions: { total: f.total, eligible: f.eligible, measurable: f.measurable, qualified: f.qualified },
      qualifiedVisitRate: noVisits ?? f.qualifiedVisitRate,
      coverage: noVisits ?? f.coverage,
      costPerQualifiedVisit: cpqv,
      fullyLoaded: { costPerQualifiedVisit: loaded, totalMinor: total, included: lines, note: "media plus the AI, creative, placement and other costs attributable to this campaign's work, each with its basis" },
    });
  }
  return out;
}

/** The costs attributable to one paid campaign's work order, each with its basis; null amount = unknown. */
async function attributableCosts(c: pg.PoolClient, m: any, spend: number | null, rates: CostRates, until: Date): Promise<CostLine[]> {
  const lines: CostLine[] = [];
  lines.push(spend === null ? { category: "media", amountMinor: null, basis: "provider_report", detail: "spend not reported by the platform yet" } : { category: "media", amountMinor: spend, basis: "provider_report", detail: `${m.platform} reported spend to date` });
  const wo = m.work_order_id as string | null;
  if (!wo) {
    lines.push({ category: "ai", amountMinor: null, basis: "estimate", detail: "the launch has no work order to attribute costs to" });
    return lines;
  }
  // AI: live role runs for this work order's jobs, priced at the recorded per-model rates.
  const runs = await all(
    c,
    `select r.model_id, coalesce(sum(r.input_tokens), 0)::bigint as inp, coalesce(sum(r.output_tokens), 0)::bigint as outp, coalesce(sum(r.input_tokens) filter (where r.input_tokens >= ($3::jsonb->>r.model_id)::bigint), 0)::bigint as long_inp, coalesce(sum(r.output_tokens) filter (where r.input_tokens >= ($3::jsonb->>r.model_id)::bigint), 0)::bigint as long_outp, count(*)::int as n,
            count(*) filter (where r.input_tokens is null or r.output_tokens is null)::int as missing
       from ov.role_runs r join ov.jobs j on j.id = r.job_id
      where j.payload->>'workOrderId' = $1 and r.purpose = 'live' and r.created_at <= $2 group by r.model_id`,
    [wo, until, JSON.stringify(longContextStarts(rates))],
  );
  if (!runs.length) lines.push({ category: "ai", amountMinor: 0, basis: "none", detail: "no model runs for this work" });
  else {
    const noRate = runs.filter((r) => !rates.models?.[r.model_id]).map((r) => r.model_id);
    const noTokens = runs.filter((r) => r.missing > 0).map((r) => r.model_id);
    if (noRate.length) lines.push({ category: "ai", amountMinor: null, basis: "estimate", detail: `no recorded rate for model ${noRate.join(", ")}` });
    else if (noTokens.length) lines.push({ category: "ai", amountMinor: null, basis: "estimate", detail: `token counts not reported for model ${noTokens.join(", ")}` });
    else {
      const amount = runs.reduce((s, r) => s + modelUsageMinor(rates.models![r.model_id]!, { inputTokens: Number(r.inp), outputTokens: Number(r.outp), longInputTokens: Number(r.long_inp), longOutputTokens: Number(r.long_outp) }), 0);
      lines.push({ category: "ai", amountMinor: Math.round(amount), basis: "estimate", detail: `${runs.reduce((s, r) => s + r.n, 0)} model run(s) at recorded rates` });
    }
  }
  // Creative: rendering time for this work order's jobs.
  const usage = (await one(
    c,
    `select coalesce(sum((r.usage->>'renderSeconds')::numeric), 0) as render, coalesce(sum((r.usage->>'events')::numeric), 0) as events,
            count(*) filter (where r.executor = 'durable')::int as durable
       from ov.job_runs r join ov.jobs j on j.id = r.job_id where j.payload->>'workOrderId' = $1 and r.started_at <= $2`,
    [wo, until],
  ))!;
  const render = Number(usage.render);
  if (render <= 0) lines.push({ category: "creative", amountMinor: 0, basis: "none", detail: "no rendering for this work" });
  else if (!rates.renderPerCpuHourMinor) lines.push({ category: "creative", amountMinor: null, basis: "estimate", detail: "no recorded rendering rate" });
  else lines.push({ category: "creative", amountMinor: Math.round((render / 3600) * rates.renderPerCpuHourMinor.value), basis: "estimate", detail: `${render}s of rendering at the recorded rate` });
  // Placement: fees a person approved for this work (publisher, creator or sponsorship fees).
  const fees = (await one(
    c,
    `select coalesce(sum(v.max_total_minor), 0)::bigint as amount, count(*)::int as n from ov.paid_proposals p join ov.paid_proposal_versions v on v.id = p.current_version_id
      where p.kind = 'fee' and p.work_order_id = $1 and p.state in ('approved', 'launched')`,
    [wo],
  ))!;
  lines.push(fees.n ? { category: "placement", amountMinor: Number(fees.amount), basis: "recorded_commitment", detail: `${fees.n} approved fee(s)` } : { category: "placement", amountMinor: 0, basis: "none", detail: "no placement fees for this work" });
  // Other: durable-job events and provider calls charged per call.
  const events = durableEvents(Number(usage.events), Number(usage.durable), rates);
  const calls = await all(c, `select operation, count(*)::int as n from ov.actions where work_order_id = $1 and submitted_at is not null and submitted_at <= $2 group by operation`, [wo, until]);
  const unpriced = calls.filter((x) => !rates.operations?.[x.operation]).map((x) => x.operation);
  if (events === null) lines.push({ category: "other", amountMinor: null, basis: "estimate", detail: "no measured events per durable run recorded" });
  else if (events > 0 && !rates.workflowPerThousandEventsMinor) lines.push({ category: "other", amountMinor: null, basis: "estimate", detail: "no recorded rate for durable job events" });
  else if (unpriced.length) lines.push({ category: "other", amountMinor: null, basis: "estimate", detail: `no recorded per-call rate for ${unpriced.join(", ")}` });
  else {
    const amount = (events > 0 ? (events / 1000) * rates.workflowPerThousandEventsMinor!.value : 0) + calls.reduce((s, x) => s + rates.operations![x.operation]!.perCallMinor * x.n, 0);
    lines.push({ category: "other", amountMinor: Math.round(amount), basis: amount ? "estimate" : "none", detail: `${events} job event(s), ${calls.reduce((s, x) => s + x.n, 0)} provider call(s)` });
  }
  return lines;
}

/** One line for reports: a value, or "unknown (reason)". */
export function show(m: Measured, fmt: (v: number) => string): string {
  return m.kind === "value" ? fmt(m.value) : `unknown (${m.reason})`;
}
export const pctText = (v: number) => `${Math.round(v * 1000) / 10}%`;
export const moneyText = (currency: string | null) => (v: number) => `${currency ?? ""} ${v.toFixed(2)}`.trim();

