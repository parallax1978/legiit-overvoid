/**
 * Paid path (family 13, OD-27).
 *
 * - A proposal is drafted by the ordinary pipeline from a proven organic angle: the four seller gates, quality
 *   checks and the fresh-context reviewer all apply. It becomes a fixed version: exact campaign, account,
 *   targeting, creative, bidding, currency, schedule with end date and maximum total cost including a declared
 *   reserve, with the real evidence behind it. No simulated forecast is required.
 * - The maximum total includes what the platform bills on top of ad spend (tax and other charges), from the ads
 *   account's own billing evidence (`paid.charges_on_top`, never assumed): the reserve holds the worst-case charges on
 *   the platform-enforced cap, so cap plus charges stays within the maximum. Without that evidence the maximum cannot
 *   be guaranteed: no version is offered, and a launch already approved stays unexecuted, each with the reason shown.
 * - A version is a `paid_launch` action. The policy engine holds it for its own purchase approval (second sign-in
 *   step); dispatch consumes that approval in the same transaction that records the launch (at most one launch).
 *   Any edit makes a new version, which voids the earlier one and its approval.
 * - The amount comes only from evidence: the ads account's own cost per click on campaigns Overvoid ran, times the
 *   learning sample the test needs. Without that evidence the proposal waits for a person to state the amount; a
 *   version is built from it and still needs its own approval.
 * - After a verified launch the campaign is registered as managed. The monitor reads spend and results and may only
 *   pause (never move spend elsewhere; refused on shared budgets and portfolio bidding). A pause is final until a
 *   fresh approval: restarts, increases, extensions and reallocation need a new proposal.
 * - A purchase approval can be revoked from the dashboard by anyone with purchase authority. The revocation is that
 *   person's own reject decision on the exact purchase scope, so a launch not yet sent is declined at dispatch or at
 *   retry (the latest decision wins), and a campaign already running is paused by the monitor and shown as pausing
 *   until the platform confirms the pause.
 * - Declined or unanswered proposals stay inactive and are never requested again. Duplicates are merged. The open
 *   list is sized by the `paid.max_open_proposals` operating choice.
 * - Provider billing, plans and credits are outside Overvoid: nothing here can propose or approve them.
 */
import type pg from "pg";
import type { Handler, JobCtx } from "../runner";
import type { Deps } from "../deps";
import { envClass } from "../deps";
import { all, one } from "../../db/pool";
import { loadChoices, numOrNull } from "../choices";
import { NoOperatingChoice, requireChoice } from "../../core/operating-choices";
import { createAction } from "../outbox";
import { enqueue, stopMark } from "../jobs";
import { openException, resolveException } from "../exceptions";
import { canonicalJson } from "../../core/canonical";
import { enforcedCap, isSafeReduction, maximumForSpend, shareToPpm, splitMaximum, withinMaximum } from "../../core/money";
import type { ActionKind, ChannelId, EvidenceClass, SpendEffect } from "../../core/types";
import { createHash } from "node:crypto";
import type { FailureInfo } from "../../core/recovery";
import { reportedAt } from "../../measurement/reported-at";
import { siteCoverage, siteOf, trackedPaths } from "../../measurement/visit-sources";

type Choices = Awaited<ReturnType<typeof loadChoices>>;
type Env = "production" | "other";

/** Ad channels whose create operation can launch a campaign (others are reporting-only until their APIs are approved). */
export const LAUNCH_CHANNELS: ReadonlyArray<ChannelId> = ["google_ads", "meta_ads"];

const DAY = 86400_000;
const sha = (v: unknown) => createHash("sha256").update(canonicalJson(v)).digest("hex");

const money = (m: number, currency: string) => `${(m / 100).toFixed(2)} ${currency}`;

/** Where the evidence of the charges billed on top of ad spend came from, as recorded with the value. */
export interface ChargesBasis {
  key: "paid.charges_on_top";
  scope: string;
  version: number;
  status: string;
  sources: Array<{ url: string; title: string; readAt: string }>;
  firstParty: Array<{ metric: string; window: string; summary: string }>;
}
export type Charges = { ok: true; share: number; ppm: number; currency: string; basis: ChargesBasis } | { ok: false; reason: string };

/**
 * What the platform bills on top of ad spend for one ads account, in the currency the campaign is billed in: tax such
 * as VAT or GST and any other charge added to the ad cost. Only the account's own record counts (its billing country,
 * tax status and currency decide it), with the evidence it was read from; nothing is assumed when it is missing.
 */
export function chargesOnTop(choices: Choices, accountId: string | null, currency: string | null, now: Date, env: Env): Charges {
  const what = `the tax and other charges billed on top of ad spend for ads account ${accountId ?? "(none)"}${currency ? ` in ${currency}` : ""}`;
  const cannot = "so a maximum total that includes them cannot be guaranteed";
  if (!accountId || !currency) return { ok: false, reason: `${what} cannot be established without the account and its currency, ${cannot}` };
  const scope = `account:${accountId}`;
  let rec;
  try {
    rec = requireChoice<{ share?: unknown; currency?: unknown }>(choices, "paid.charges_on_top", [scope], now, env);
  } catch (e) {
    return { ok: false, reason: `${what} are not established (paid.charges_on_top for ${scope}: ${e instanceof NoOperatingChoice ? e.why : "unreadable"}), ${cannot}` };
  }
  const v = rec.value ?? {};
  const ppm = shareToPpm(v.share);
  if (ppm === null) return { ok: false, reason: `${what} are not established: the record for ${scope} is not a share of ad spend from 0 to below 1, ${cannot}` };
  if (v.currency !== currency) return { ok: false, reason: `${what} are not established: the record for ${scope} is for ${String(v.currency ?? "no currency")}, not ${currency}, ${cannot}` };
  const sources = [...(rec.basis?.providerRequirements ?? []), ...(rec.basis?.research ?? [])];
  const firstParty = rec.basis?.firstParty ?? [];
  if (!sources.length && !firstParty.length) return { ok: false, reason: `${what} are not established: the record for ${scope} cites no evidence, ${cannot}` };
  return {
    ok: true, share: Number(v.share), ppm, currency,
    basis: { key: "paid.charges_on_top", scope, version: rec.version, status: rec.status, sources: sources.map((x) => ({ url: x.url, title: x.title, readAt: x.readAt })), firstParty: firstParty.map((x) => ({ metric: x.metric, window: x.window, summary: x.summary })) },
  };
}

/**
 * Why a reserve holds no more than the charges: the platform-enforced total is the most the platform charges for ad
 * spend, as each launch adapter records from the platform's documentation (providers/googleads, providers/metaads).
 */
export const NO_FURTHER_RESERVE =
  "no further reserve: the platform-enforced total is the most the platform charges for ad spend (Google Ads campaign total budget: \"You will never be charged more than your total budget.\"; Meta ad set lifetime budget: \"You won't be charged more than your lifetime budget for your ad set's results unless you change your delivery settings.\")";

/**
 * At dispatch and at every retry: whether a launch's approved maximum is still guaranteed. The request must carry the
 * version's own platform cap, and that cap plus the worst-case charges billed on top of it, under the account's charges
 * evidence as it stands now, must stay within the approved maximum. Otherwise the launch is not executed.
 */
export function launchGuarantee(choices: Choices, accountId: string | null, version: { maxTotalMinor: number; reserveMinor: number; currency: string }, request: Record<string, any> | null | undefined, now: Date, env: Env): { ok: boolean; detail: string } {
  const { maxTotalMinor: max, reserveMinor, currency } = version;
  const cap = Number(request?.approved?.totalBudgetMinor);
  const head = `the approved maximum of ${money(max, currency)} cannot be guaranteed`;
  if (!Number.isInteger(cap) || cap !== max - reserveMinor || Number(request?.approved?.maxTotalMinor) !== max || request?.approved?.currency !== currency) return { ok: false, detail: `${head}: the launch request does not carry this version's platform cap of ${money(max - reserveMinor, currency)}` };
  const ch = chargesOnTop(choices, accountId, currency, now, env);
  if (!ch.ok) return { ok: false, detail: `${head}: ${ch.reason}` };
  const w = withinMaximum(cap, max, ch.ppm);
  const sum = `platform cap ${money(cap, currency)} + charges billed on top of at most ${money(w.chargesMinor, currency)} (${+(ch.share * 100).toFixed(4)}% recorded for ${ch.basis.scope}) = ${money(w.worstCaseMinor, currency)}`;
  return w.ok ? { ok: true, detail: `${sum}, within the approved maximum of ${money(max, currency)}` } : { ok: false, detail: `${head}: ${sum}, more than the maximum; a new version with its own approval is needed` };
}

/** The first registered operation on a channel that carries this kind of action (or serves this kind of read). */
export function opFor(deps: Pick<Deps, "providers">, channel: string, want: { kind?: ActionKind; readKind?: string }): string | null {
  for (const a of deps.providers.adapters.values()) {
    for (const s of a.operations) {
      if (s.channel !== channel) continue;
      if (want.kind && s.actionKinds.includes(want.kind)) return s.id;
      if (want.readKind && s.isRead && s.readKind === want.readKind) return s.id;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// Drafting

/**
 * The ads adapter's own check of an exact launch request, run before a version is offered for approval: a version
 * the platform would refuse (a missing Facebook Page, EU ads without payer and beneficiary, creative outside the
 * platform's limits) is never put in front of a person. Pure: no provider call.
 */
export type Preflight = (operation: string, request: Record<string, any>, actionKey: string) => Promise<FailureInfo | null>;
export function preflightFrom(deps: Pick<Deps, "providers">, now: Date): Preflight {
  return async (operation, request, actionKey) => {
    const r = deps.providers.op(operation);
    return r?.adapter.preflight ? r.adapter.preflight({ operation, payload: request, actionKey, now }) : null;
  };
}

/** Platform settings recorded on the ads account at connection (never invented): sent with the launch request. */
function platformSettings(channel: string, meta: Record<string, any> | null | undefined): Record<string, unknown> {
  if (channel === "meta_ads") {
    const m = meta?.metaAds ?? {};
    const keep = ["pageId", "dsaPayor", "dsaBeneficiary", "locales", "specialAdCategories", "callToAction", "imageHash", "picture", "creativeFeaturesOptIn"];
    return { metaAds: Object.fromEntries(keep.filter((k) => m[k] !== undefined && m[k] !== null).map((k) => [k, m[k]])) };
  }
  if (channel === "google_ads") {
    const g = meta?.googleAds ?? {};
    const keep = ["matchType", "loginCustomerId"];
    return { googleAds: Object.fromEntries(keep.filter((k) => g[k] !== undefined && g[k] !== null).map((k) => [k, g[k]])) };
  }
  return {};
}

export interface PaidDraftInput {
  wo: any;
  /** The action payload produce built (text, creative, links, ctas, seller subject, request, ...). */
  payload: Record<string, any>;
  assetVersionId: string;
  sendAt: Date;
  spendEffect: SpendEffect;
  choices: Choices;
  now: Date;
  env: Env;
  preflight: Preflight;
}

export type PaidDraftResult =
  | { kind: "action"; actionId: string; proposalId: string; versionId: string }
  | { kind: "needs"; proposalId: string; needs: string[] }
  | { kind: "blocked"; proposalId: string; reason: string }
  | { kind: "merged"; into: string }
  | { kind: "list_full"; open: number; max: number };

/** How many proposals are open (drafted or waiting for a decision). */
export async function openProposalCount(c: pg.PoolClient): Promise<number> {
  return Number((await one(c, `select count(*)::int as n from ov.paid_proposals where kind = 'campaign' and state in ('draft', 'waiting')`))!.n);
}

/** Open-list capacity, checked before any model call is spent on a paid draft. */
export async function paidCapacity(c: pg.PoolClient, choices: Choices, now: Date, env: Env): Promise<{ ok: boolean; open: number; max: number | null }> {
  const max = numOrNull(choices, "paid.max_open_proposals", ["global"], now, env);
  const open = await openProposalCount(c);
  return { ok: max !== null && open < max, open, max };
}

/**
 * Evidence for the amount: the account's own cost per click on campaigns Overvoid ran, in the account currency.
 * Null when there is not enough of it: then a person states the amount.
 */
export async function costPerClickEvidence(c: pg.PoolClient, accountId: string, currency: string | null, minClicks: number): Promise<{ cpcMinor: number; clicks: number; spendMinor: number; campaigns: number } | null> {
  if (!currency) return null;
  const rows = await all(
    c,
    `select mc.id,
            (select value from ov.action_metrics m where m.action_id = mc.launch_action_id and m.metric = 'spend_minor' and m.value is not null order by observed_at desc limit 1) as spend,
            (select value from ov.action_metrics m where m.action_id = mc.launch_action_id and m.metric = 'clicks' and m.value is not null order by observed_at desc limit 1) as clicks
       from ov.managed_campaigns mc where mc.account_id = $1 and mc.currency = $2 and mc.launch_action_id is not null`,
    [accountId, currency],
  );
  const usable = rows.filter((r) => r.spend !== null && r.clicks !== null);
  const clicks = usable.reduce((s, r) => s + Number(r.clicks), 0);
  const spend = usable.reduce((s, r) => s + Number(r.spend), 0);
  if (clicks < minClicks || clicks <= 0) return null;
  return { cpcMinor: spend / clicks, clicks, spendMinor: spend, campaigns: usable.length };
}

/**
 * Called by production for a `paid_launch` work order once the creative has passed every check and the audience
 * gate. Creates (or merges into) a proposal and, when every value is evidenced, its first version and launch action.
 */
export async function draftPaidProposal(c: pg.PoolClient, i: PaidDraftInput): Promise<PaidDraftResult> {
  const { wo, payload, choices, now, env } = i;
  const channel = wo.channel as ChannelId;
  const dedupeKey = `paid:${channel}:${wo.account_id}:${wo.destination_url ?? "none"}:${(wo.products ?? []).join(",")}:${wo.meta?.basedOn ?? wo.angle}`;
  const existing = await one(c, `select id from ov.paid_proposals where dedupe_key = $1 and state in ('draft', 'waiting', 'approved')`, [dedupeKey]);
  if (existing) return { kind: "merged", into: existing.id };
  const cap = await paidCapacity(c, choices, now, env);
  if (!cap.ok) return { kind: "list_full", open: cap.open, max: cap.max ?? 0 };

  const acct = await one(c, `select id, external_id, meta from ov.accounts where id = $1`, [wo.account_id]);
  const currency: string | null = acct?.meta?.currency ?? null;
  const scopes = [`account:${wo.account_id}`, `channel:${channel}`, "global"];
  const minSample = numOrNull(choices, "learning.min_sample", scopes, now, env);
  const runDays = numOrNull(choices, "paid.run_days", scopes, now, env);
  const reserveShare = numOrNull(choices, "paid.reserve_share", scopes, now, env);
  const cpc = minSample !== null && wo.account_id ? await costPerClickEvidence(c, wo.account_id, currency, minSample) : null;
  const charges = currency ? chargesOnTop(choices, wo.account_id, currency, now, env) : null;
  const locations: string[] | null = wo.meta?.country ? [String(wo.meta.country)] : Array.isArray(wo.meta?.locations) && wo.meta.locations.length ? wo.meta.locations : null;

  const startsAt = new Date(Math.max(now.getTime(), i.sendAt.getTime()));
  const spec = paidSpec(wo, payload, { locations, startsAt, runDays, accountMeta: acct?.meta ?? null });
  const evidence = {
    basedOn: wo.meta?.basedOn ?? null,
    organic: wo.meta?.organic ?? null,
    angle: wo.angle,
    costPerClick: cpc ? { minor: Math.round(cpc.cpcMinor), clicks: cpc.clicks, spendMinor: cpc.spendMinor, campaigns: cpc.campaigns, currency, source: "this ads account's campaigns run by Overvoid (provider-reported spend and clicks)" } : null,
    sample: minSample !== null ? { clicks: minSample, basis: "learning.min_sample: observations a comparison needs before it counts" } : null,
    reserve: reserveShare !== null ? { share: reserveShare, basis: "paid.reserve_share operating choice" } : { share: 0, basis: NO_FURTHER_RESERVE },
    forecast: "none: no simulated forecast is used",
  };
  const needs: string[] = [];
  if (!cpc) needs.push("amount");
  if (!currency) needs.push("currency");
  if (!locations) needs.push("locations");
  if (runDays === null) needs.push("schedule");
  if (charges && !charges.ok) needs.push("charges");

  const draft = {
    workOrderId: wo.id, assetVersionId: i.assetVersionId, channel, operation: wo.operation, accountId: wo.account_id, spendEffect: i.spendEffect,
    evidenceClass: wo.evidence_class, payload, spec, evidence, sendAt: i.sendAt.toISOString(),
  };
  const p = await one(
    c,
    `insert into ov.paid_proposals (platform, account_id, state, kind, work_order_id, opportunity_id, dedupe_key, draft, needs, updated_at, state_reason)
     values ($1, $2, 'draft', 'campaign', $3, $4, $5, $6, $7, $8, $9) on conflict do nothing returning id`,
    [channel, wo.account_id, wo.id, wo.opportunity_id, dedupeKey, draft, needs, now, charges && !charges.ok ? charges.reason : null],
  );
  if (!p) return { kind: "merged", into: (await one(c, `select id from ov.paid_proposals where dedupe_key = $1 and state in ('draft', 'waiting', 'approved')`, [dedupeKey]))!.id };
  if (needs.length) return { kind: "needs", proposalId: p.id, needs };

  const ch = charges as Extract<Charges, { ok: true }>;
  // The platform cap covers the learning sample at the account's own cost per click; the charges on top of it and any
  // declared reserve come on top of that, inside the maximum.
  const maxTotal = maximumForSpend(Math.ceil(cpc!.cpcMinor * minSample!), ch.ppm, reserveShare ?? 0);
  const v = await newVersion(c, p.id, { draft, maxTotalMinor: maxTotal, charges: ch, reserveShare, currency: currency!, locations: locations!, runDays: runDays!, now, preflight: i.preflight });
  if ("blocked" in v) return { kind: "blocked", proposalId: p.id, reason: v.blocked.message };
  return { kind: "action", proposalId: p.id, versionId: v.versionId, actionId: v.actionId };
}

/** The exact campaign a version proposes (amounts and dates are added per version). */
function paidSpec(wo: any, payload: Record<string, any>, o: { locations: string[] | null; startsAt: Date; runDays: number | null; accountMeta: Record<string, any> | null }) {
  const req = payload.request ?? {};
  const sentences = String(payload.text ?? "").split(/(?<=[.!?])\s+/).map((s: string) => s.trim()).filter(Boolean);
  return {
    platform: wo.channel,
    objective: "qualified_visits",
    destination: payload.ctas?.[0]?.href ?? payload.links?.[0] ?? null,
    creative: {
      form: wo.form,
      headline: payload.title ?? null,
      text: payload.text,
      // The platform's own creative (for a responsive search ad: its headlines and descriptions) when the copy
      // carries it; otherwise the headline and the sentences of the text.
      headlines: Array.isArray(payload.ad?.headlines) ? payload.ad.headlines : [payload.title, ...sentences].filter((s): s is string => !!s),
      descriptions: Array.isArray(payload.ad?.descriptions) ? payload.ad.descriptions : sentences,
    },
    targeting: {
      intents: wo.audience?.intents ?? [],
      locations: o.locations,
      // What the platform will actually target: a Search campaign targets the copy's language; a Meta ad set
      // targets languages only through the locales recorded on the account (otherwise every language).
      languages: wo.channel === "meta_ads" ? [] : [String(wo.meta?.locale ?? "en").slice(0, 2)],
      ...(wo.channel === "meta_ads" && Array.isArray(o.accountMeta?.metaAds?.locales) && o.accountMeta.metaAds.locales.length ? { locales: o.accountMeta.metaAds.locales } : {}),
      keywords: Array.isArray(wo.meta?.keywords) ? wo.meta.keywords : [],
      expansion: { lookalike: false, broadMatch: false, interestExpansion: false },
    },
    // Each campaign has its own budget and its own bidding: no shared budget, no portfolio strategy (OD-27).
    bidding: { strategy: "maximize_clicks", portfolio: false },
    budget: { shared: false },
    placements: wo.channel === "meta_ads" ? { platforms: Array.isArray(wo.meta?.placements) && wo.meta.placements.length ? wo.meta.placements : ["facebook", "instagram"] } : { network: "search" },
    request: req,
  };
}

/**
 * A new version of a proposal and its launch action. An earlier version's unsent action is voided with it, so an
 * edit always needs a fresh approval; a launched proposal cannot get a new version (a restart, increase or extension
 * is a new proposal).
 */
export async function newVersion(c: pg.PoolClient, proposalId: string, v: { draft: any; maxTotalMinor: number; charges: Extract<Charges, { ok: true }>; reserveShare: number | null; currency: string; locations: string[]; runDays: number; now: Date; preflight: Preflight }): Promise<{ versionId: string; actionId: string } | { blocked: FailureInfo }> {
  const prop = await one(c, `select * from ov.paid_proposals where id = $1 for update`, [proposalId]);
  if (!prop) throw new Error("no such proposal");
  if (!["draft", "waiting", "approved"].includes(prop.state)) throw new Error(`a ${prop.state} proposal cannot get a new version`);
  // The reserve holds the worst-case charges billed on top of the platform cap, and any further declared reserve.
  let split: ReturnType<typeof splitMaximum>;
  try {
    split = splitMaximum(v.maxTotalMinor, v.charges.ppm, Math.floor(v.maxTotalMinor * (v.reserveShare ?? 0)));
  } catch (e) {
    const message = `${(e as Error).message} (${money(v.maxTotalMinor, v.currency)} with ${+(v.charges.share * 100).toFixed(4)}% billed on top)`;
    await c.query(`update ov.paid_proposals set needs = $2, state_reason = $3, updated_at = $4 where id = $1`, [proposalId, ["amount"], message, v.now]);
    return { blocked: { class: "content_defect", message } };
  }
  const reserveMinor = split.reserveMinor;
  const d = { ...v.draft, evidence: { ...v.draft.evidence, charges: { share: v.charges.share, currency: v.charges.currency, maxChargesMinor: split.chargesMinor, basis: v.charges.basis }, reserve: { minor: reserveMinor, chargesMinor: split.chargesMinor, furtherMinor: split.extraReserveMinor, share: v.reserveShare ?? 0, basis: v.reserveShare !== null ? "paid.reserve_share operating choice" : NO_FURTHER_RESERVE } } };
  const startsAt = new Date(Math.max(v.now.getTime(), new Date(d.sendAt).getTime()));
  const endsAt = new Date(startsAt.getTime() + v.runDays * DAY);
  const spec = { ...d.spec, targeting: { ...d.spec.targeting, locations: v.locations }, schedule: { startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString() } };
  const cap = enforcedCap(v.maxTotalMinor, reserveMinor);
  const n = Number((await one(c, `select coalesce(max(version), 0) + 1 as n from ov.paid_proposal_versions where proposal_id = $1`, [proposalId]))!.n);
  const acct = await one(c, `select meta from ov.accounts where id = $1`, [d.accountId]);
  const request = {
    ...d.payload.request,
    ...platformSettings(d.channel, acct?.meta),
    campaign: spec,
    approved: { totalBudgetMinor: cap, maxTotalMinor: v.maxTotalMinor, reserveMinor, currency: v.currency, startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString(), sharedBudget: false, portfolioBidding: false, bidding: spec.bidding, placements: spec.placements, locations: spec.targeting.locations },
  };
  // The platform's own rules, checked on the exact request before anyone is asked to approve it.
  const actionKey = `paid:${proposalId}:v${n}`;
  const refused = await v.preflight(d.operation, request, actionKey);
  if (refused) {
    const need = refused.class === "setup_required" ? "setup" : refused.class === "content_defect" ? "terms" : "platform";
    await c.query(`update ov.paid_proposals set needs = $2, state_reason = $3, updated_at = $4 where id = $1`, [proposalId, [need], `the platform would refuse this version: ${refused.message}`, v.now]);
    if (refused.class === "setup_required") {
      await openException(c, { kind: "paid_setup", scope: `account:${d.accountId}`, summary: `Paid proposals on ${d.channel} wait for account setup: ${refused.message}`, tried: [proposalId], ifNoAnswer: "Proposals for this ads account stay drafts and are not offered for approval; everything else continues.", smallestFix: "Record the missing setting on the ads account in the dashboard (Connections)." });
    }
    return { blocked: refused };
  }
  await resolveException(c, "paid_setup", `account:${d.accountId}`, v.now);
  const hash = sha({ spec, max: v.maxTotalMinor, reserve: reserveMinor, currency: v.currency, startsAt, endsAt });
  const ver = await one(
    c,
    `insert into ov.paid_proposal_versions (proposal_id, version, spec, max_total_minor, reserve_minor, currency, starts_at, ends_at, evidence, hash, created_at, built_from) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id`,
    [proposalId, n, spec, v.maxTotalMinor, reserveMinor, v.currency, startsAt, endsAt, d.evidence, hash, v.now, prop.requested ?? null],
  );
  // The earlier version's unsent launch is voided: its approval cannot launch the new terms or the old ones.
  await c.query(`update ov.actions set state = 'voided', state_reason = 'superseded by a newer proposal version' where kind = 'paid_launch' and payload->>'proposalId' = $1 and state in ('eligible', 'scheduled', 'deferred', 'pending_review')`, [proposalId]);
  const m = (x: number) => money(x, v.currency);
  const summary = `Paid ${d.channel} campaign, version ${n}: at most ${m(v.maxTotalMinor)} in total, charges billed on top included (platform-enforced cap ${m(cap)}, reserve ${m(reserveMinor)} for up to ${m(split.chargesMinor)} of charges at ${+(v.charges.share * 100).toFixed(4)}%), ${startsAt.toISOString().slice(0, 10)} to ${endsAt.toISOString().slice(0, 10)}, ${spec.targeting.locations.join(", ")}, to ${spec.destination ?? "no destination"}.`;
  const payload = {
    ...d.payload,
    proposalId,
    proposalVersionId: ver!.id,
    proposal: { version: n, summary, spec, maxTotalMinor: v.maxTotalMinor, reserveMinor, enforcedCapMinor: cap, currency: v.currency, startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString(), evidence: d.evidence },
    // The money this action commits, stated exactly (policy: a purchase approval is required whatever else applies).
    financial: { commits: true, description: summary, amountMinor: v.maxTotalMinor, currency: v.currency },
    request,
    title: d.payload.title,
    text: d.payload.text,
    decisionItemKey: `paid:${proposalId}`,
  };
  const res = await createAction(c, {
    actionKey,
    workOrderId: d.workOrderId,
    assetVersionId: d.assetVersionId,
    channel: d.channel,
    operation: d.operation,
    spendEffect: d.spendEffect,
    accountId: d.accountId,
    kind: "paid_launch",
    payload,
    sendAt: startsAt,
    evidenceClass: d.evidenceClass as EvidenceClass,
  });
  await c.query(`update ov.paid_proposals set current_version_id = $2, needs = '{}', state = 'draft', state_reason = null, updated_at = $3 where id = $1`, [proposalId, ver!.id, v.now]);
  return { versionId: ver!.id, actionId: res.id };
}

/**
 * `paid_version` job: a person supplied values from the dashboard (amount, currency, locations). A new version is
 * built from them; it still needs its own purchase approval like any other.
 */
export const paidVersionHandler: Handler = async (ctx) => {
  const now = ctx.deps.clock.now();
  const env = envClass(ctx.deps);
  const id = String(ctx.job.payload.proposalId);
  return ctx.tx("ov_app", async (c) => {
    const p = await one(c, `select * from ov.paid_proposals where id = $1 for update`, [id]);
    if (!p || p.kind !== "campaign") return { kind: "done", result: { skipped: "no campaign proposal" } };
    if (!["draft", "waiting", "approved"].includes(p.state)) return { kind: "done", result: { skipped: `proposal is ${p.state}` } };
    const r = p.requested ?? {};
    const choices = await loadChoices(c);
    const scopes = [`account:${p.account_id}`, `channel:${p.platform}`, "global"];
    const runDays = Number.isFinite(Number(r.runDays)) && Number(r.runDays) > 0 ? Number(r.runDays) : numOrNull(choices, "paid.run_days", scopes, now, env);
    const reserveShare = numOrNull(choices, "paid.reserve_share", scopes, now, env);
    const acct = await one(c, `select meta from ov.accounts where id = $1`, [p.account_id]);
    const currency = (typeof r.currency === "string" && /^[A-Z]{3}$/.test(r.currency) ? r.currency : null) ?? acct?.meta?.currency ?? null;
    const locations: string[] | null = Array.isArray(r.locations) && r.locations.length ? r.locations.map(String) : p.draft?.spec?.targeting?.locations ?? null;
    const charges = currency ? chargesOnTop(choices, p.account_id, currency, now, env) : null;
    // The amount a person states, else the one the account's own cost-per-click evidence gave (a version rebuilt
    // after an account setting was recorded keeps its evidence-based amount).
    const spendNeeded = p.draft?.evidence?.costPerClick && p.draft?.evidence?.sample?.clicks ? Math.ceil(Number(p.draft.evidence.costPerClick.minor) * Number(p.draft.evidence.sample.clicks)) : NaN;
    const evidenced = charges?.ok && Number.isInteger(spendNeeded) && spendNeeded > 0 ? maximumForSpend(spendNeeded, charges.ppm, reserveShare ?? 0) : NaN;
    const stated = Number(r.amountMinor);
    const amount = Number.isInteger(stated) && stated > 0 ? stated : evidenced;
    const missing = [!(Number.isInteger(amount) && amount > 0) && !(charges && !charges.ok && Number.isInteger(spendNeeded)) && "amount", !currency && "currency", !locations && "locations", runDays === null && "schedule", charges && !charges.ok && "charges"].filter(Boolean) as string[];
    if (missing.length) {
      await c.query(`update ov.paid_proposals set needs = $2, state_reason = $4, updated_at = $3 where id = $1`, [id, missing, now, charges && !charges.ok ? charges.reason : null]);
      return { kind: "done", result: { needs: missing } };
    }
    const amountEvidence = amount === stated ? { minor: amount, source: "stated by a person in the dashboard", by: p.requested_by } : { minor: amount, source: "this ads account's cost per click times the learning sample (as drafted)" };
    const draft = { ...p.draft, evidence: { ...p.draft.evidence, amount: amountEvidence } };
    await c.query(`update ov.paid_proposals set draft = $2 where id = $1`, [id, draft]);
    const v = await newVersion(c, id, { draft, maxTotalMinor: amount, charges: charges as Extract<Charges, { ok: true }>, reserveShare, currency: currency!, locations: locations!, runDays: runDays!, now, preflight: preflightFrom(ctx.deps, now) });
    if ("blocked" in v) return { kind: "done", result: { blocked: v.blocked.message } };
    return { kind: "done", result: v };
  });
};

// ---------------------------------------------------------------------------------------------------------------
// Monitoring

/** Wilson score interval for a proportion (z = 1.96). */
export function wilson(successes: number, n: number, z = 1.96): { lower: number; upper: number } {
  if (n <= 0) return { lower: 0, upper: 1 };
  const p = successes / n;
  const d = 1 + (z * z) / n;
  const centre = p + (z * z) / (2 * n);
  const half = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return { lower: Math.max(0, (centre - half) / d), upper: Math.min(1, (centre + half) / d) };
}

export interface WasteInput {
  clicks: number | null;
  qualified: number;
  measuredVisits: number;
  minSample: number;
  baseline: { qualified: number; clicks: number } | null;
  /**
   * Why some of the campaign's run is not measured on the sites it sends people to (an interval no visits source is
   * shown to cover), or null when it is measured throughout.
   */
  unmeasured?: string | null;
}

/**
 * Waste, decided only from evidence: once the campaign has the learning sample of clicks and its visits are being
 * measured, its qualified-visit rate per click is compared with the account's own organic rate to the same
 * destination group. Without visit measurement the decision waits (it depends on the missing source only), and so it
 * does while part of the campaign's run is unmeasured: those visits are unknown, never zero, and the platform's
 * click count cannot be split by interval to leave them out. The organic baseline needs no such hold: visits missing
 * from it can only lower its rate, which makes a waste verdict harder, never easier.
 */
export function wasteVerdict(w: WasteInput): { waste: boolean; waits?: string; detail: string } {
  if (w.clicks === null) return { waste: false, waits: "clicks not reported", detail: "clicks unknown" };
  if (w.clicks < w.minSample) return { waste: false, waits: "sample", detail: `${w.clicks} of ${w.minSample} clicks` };
  if (w.measuredVisits === 0) return { waste: false, waits: "visit measurement", detail: "no measured visits for this campaign: the waste decision waits for visit data" };
  if (w.unmeasured) return { waste: false, waits: "visit coverage", detail: `${w.unmeasured}: the waste decision waits until the campaign's run is measured` };
  const paid = wilson(w.qualified, w.clicks);
  if (w.baseline && w.baseline.clicks >= w.minSample) {
    const base = wilson(w.baseline.qualified, w.baseline.clicks);
    if (paid.upper < base.lower) return { waste: true, detail: `qualified visits per click at most ${paid.upper.toFixed(3)} (95%) against the organic rate of at least ${base.lower.toFixed(3)}` };
    return { waste: false, detail: `qualified visits per click ${(w.qualified / w.clicks).toFixed(3)}; organic at least ${base.lower.toFixed(3)}` };
  }
  // No organic baseline with enough clicks: only a campaign that reaches nobody relevant is waste.
  if (w.qualified === 0) return { waste: true, detail: `${w.clicks} clicks and no qualified visit (rate at most ${paid.upper.toFixed(3)} at 95%)` };
  return { waste: false, detail: `${w.qualified} qualified visits from ${w.clicks} clicks; no organic baseline with enough clicks to compare` };
}

/**
 * `paid_monitor` job (scheduled, and run at once after each verified launch or pause): registers verified launches
 * as managed campaigns, keeps proposal states in step with their decisions, reads spend and results, and pauses a
 * managed campaign on cap drift or evidenced waste where a pause cannot move spend elsewhere.
 */
export const paidMonitorHandler: Handler = async (ctx) => {
  const { deps } = ctx;
  const now = deps.clock.now();
  const env = envClass(deps);
  const summary = { registered: 0, stopped: 0, ended: 0, read: 0, pauses: 0, revoked: 0, lapsed: 0, states: 0, waits: [] as string[] };

  await ctx.tx("ov_app", async (c) => {
    summary.registered = await registerLaunches(c, now);
    summary.stopped = await recordPauses(c, now);
    summary.revoked = await stopRevoked(c, deps, now);
    const s = await syncProposalStates(c, now, await loadChoices(c), env);
    summary.states = s.changed;
    summary.lapsed = s.lapsed;
  });

  const active = await ctx.tx("ov_app", (c) => all(c, `select mc.*, a.external_id as account_external_id from ov.managed_campaigns mc join ov.accounts a on a.id = mc.account_id where mc.state = 'active'`));
  const byAccount = new Map<string, any[]>();
  for (const m of active) byAccount.set(m.account_id, [...(byAccount.get(m.account_id) ?? []), m]);
  for (const [accountId, rows] of byAccount) {
    const channel = rows[0].platform as string;
    const op = opFor(deps, channel, { readKind: "metrics" });
    const reg = op ? deps.providers.op(op) : undefined;
    if (!reg?.adapter.metrics) {
      summary.waits.push(`${channel}: no metrics read registered`);
      continue;
    }
    let items: Array<{ externalId: string; metric: string; value: number | null; observedAt?: string }> = [];
    try {
      ctx.usage.providerCalls++;
      items = (await reg.adapter.metrics(deps.providerCtx, { operation: op!, accountId, externalAccountId: rows[0].account_external_id, externalIds: rows.map((r) => r.external_campaign_id) })).items;
      summary.read++;
      await ctx.tx("ov_app", (c) => resolveException(c, "paid_monitor", `account:${accountId}`, now));
    } catch (e) {
      await ctx.tx("ov_app", (c) => openException(c, { kind: "paid_monitor", scope: `account:${accountId}`, summary: `Spend for managed ${channel} campaigns could not be read: ${(e as Error).message}`, tried: [op!], ifNoAnswer: "The campaigns keep running inside their platform-enforced totals and end dates; reads are retried on the next run.", smallestFix: (e as any)?.failure?.class === "auth_expired" ? "Reconnect the ads account." : null }));
      continue;
    }
    // Reported results are recorded by the reconciler role, which alone writes measurements.
    await ctx.tx("ov_reconciler", async (c) => {
      for (const m of rows) {
        if (!m.launch_action_id) continue;
        const launched = await one(c, `select verified_at, evidence_class from ov.actions where id = $1`, [m.launch_action_id]);
        const ageHours = launched?.verified_at ? (now.getTime() - new Date(launched.verified_at).getTime()) / 3600_000 : 0;
        for (const it of items.filter((i) => i.externalId === m.external_campaign_id)) {
          const at = reportedAt(it.observedAt, now);
          const age = launched?.verified_at ? Math.max(0, (at.getTime() - new Date(launched.verified_at).getTime()) / 3600_000) : ageHours;
          await c.query(`insert into ov.action_metrics (action_id, metric, observed_at, age_hours, value, source, evidence_class) values ($1, $2, $3, $4, $5, $6, $7) on conflict do nothing`, [m.launch_action_id, it.metric, at, age, it.value, `${m.platform}:reporting`, launched?.evidence_class ?? "live"]);
        }
      }
    });
    await ctx.tx("ov_app", async (c) => {
      const choices = await loadChoices(c);
      for (const m of rows) {
        const r = await checkCampaign(c, deps, m, items.filter((i) => i.externalId === m.external_campaign_id), choices, now, env);
        if (r.paused) summary.pauses++;
        if (r.ended) summary.ended++;
        if (r.waits) summary.waits.push(`${m.external_campaign_id}: ${r.waits}`);
      }
    });
  }
  return { kind: "done", result: summary };
};

async function registerLaunches(c: pg.PoolClient, now: Date): Promise<number> {
  const rows = await all(
    c,
    `select a.*, v.max_total_minor, v.reserve_minor, v.currency, v.ends_at, v.proposal_id
       from ov.actions a join ov.paid_proposal_versions v on v.id::text = a.payload->>'proposalVersionId'
      where a.kind = 'paid_launch' and a.state = 'verified' and a.external_id is not null
        and not exists (select 1 from ov.managed_campaigns m where m.launch_action_id = a.id)`,
  );
  for (const a of rows) {
    const ev = (await one(c, `select evidence from ov.receipts where action_id = $1 and kind in ('public_verified', 'private_evidence') order by observed_at desc limit 1`, [a.id]))?.evidence ?? {};
    const readBack = ev.readBack ?? ev.settings ?? {};
    await c.query(
      `insert into ov.managed_campaigns (platform, account_id, external_campaign_id, origin, shared_budget, portfolio_bidding, approved_version_id, state, launch_action_id, proposal_id, currency, approved_max_minor, enforced_cap_minor, ends_at, created_at, last_check)
       values ($1, $2, $3, 'created', $4, $5, $6, 'active', $7, $8, $9, $10, $11, $12, $13, $14) on conflict (platform, external_campaign_id) do nothing`,
      [a.channel, a.account_id, a.external_id, readBack.sharedBudget === true, readBack.portfolioBidding === true, a.payload.proposalVersionId, a.id, a.proposal_id, a.currency, a.max_total_minor, enforcedCap(Number(a.max_total_minor), Number(a.reserve_minor)), a.ends_at, now, { registeredFrom: "verified launch", readBack }],
    );
    await c.query(`update ov.paid_proposals set state = 'launched', updated_at = $2 where id = $1`, [a.proposal_id, now]);
  }
  return rows.length;
}

/**
 * Whether a launch's purchase approval has been revoked: the latest decision on its entry that names the purchase is
 * a reject (at the same instant, the reject counts as the later, as in the policy engine). Only ov_web records
 * decisions, each by the signed-in person, and a reject that comes before any approval declines the launch before it
 * is sent, so for a launch that went out this is always a revocation.
 */
export const REVOKED_SQL = (action: string) =>
  `coalesce((select d.verdict = 'reject' from ov.approval_decisions d where d.decision_item_id = ${action}.decision_item_id and d.covers @> '[{"kind": "purchase"}]'::jsonb order by d.decided_at desc, d.verdict = 'reject' desc limit 1), false)`;

/** A running campaign whose purchase approval was revoked is paused at the provider; the pause is verified like any other. */
async function stopRevoked(c: pg.PoolClient, deps: Pick<Deps, "providers">, now: Date): Promise<number> {
  const rows = await all(
    c,
    `select mc.* from ov.managed_campaigns mc join ov.actions a on a.id = mc.launch_action_id
      where mc.state = 'active' and mc.stop_action_id is null and ${REVOKED_SQL("a")}`,
  );
  let n = 0;
  for (const m of rows) if (await pauseCampaign(c, deps, m, "purchase approval revoked", now)) n++;
  return n;
}

/** A verified pause is final until a fresh approval: the campaign is recorded as paused by the system. */
async function recordPauses(c: pg.PoolClient, now: Date): Promise<number> {
  const r = await c.query(
    `update ov.managed_campaigns m set state = 'paused_by_system', state_reason = coalesce(a.payload->>'reason', 'paused'), last_check = coalesce(m.last_check, '{}'::jsonb) || jsonb_build_object('pausedAt', $1::timestamptz)
       from ov.actions a where a.id = m.stop_action_id and a.state = 'verified' and m.state = 'active'`,
    [now],
  );
  return r.rowCount ?? 0;
}

/**
 * Proposal state follows its current version's decision. Undecided ones lapse and are never requested again. A draft
 * that waited only for the account's charges on top is built once that evidence is recorded (the version still needs
 * its own purchase approval).
 */
async function syncProposalStates(c: pg.PoolClient, now: Date, choices: Choices, env: Env): Promise<{ changed: number; lapsed: number }> {
  let changed = 0;
  let lapsed = 0;
  const rows = await all(
    c,
    `select p.id, p.state, p.needs, p.updated_at, p.account_id, p.requested, acct.meta as account_meta, a.state as action_state, a.state_reason, d.state as item_state
       from ov.paid_proposals p
       left join ov.accounts acct on acct.id = p.account_id
       left join ov.actions a on a.kind = 'paid_launch' and a.payload->>'proposalVersionId' = p.current_version_id::text
       left join ov.decision_items d on d.id = a.decision_item_id
      where p.kind = 'campaign' and p.state in ('draft', 'waiting', 'approved')`,
  );
  const expiryHours = numOrNull(choices, "review.draft_expiry_hours", ["channel:paid", "global"], now, env);
  for (const r of rows) {
    let next: string = r.state;
    let why: string | null = null;
    switch (r.action_state ?? null) {
      case null: {
        // A draft waiting for a person to state an amount lapses like any undecided draft.
        if (r.needs?.length && expiryHours !== null && now.getTime() - new Date(r.updated_at).getTime() > expiryHours * 3600_000) [next, why] = ["lapsed", "no values supplied before it expired; not requested again"];
        else if (r.needs?.includes("charges")) {
          const req = r.requested ?? {};
          const currency = (typeof req.currency === "string" && /^[A-Z]{3}$/.test(req.currency) ? req.currency : null) ?? r.account_meta?.currency ?? null;
          const ch = chargesOnTop(choices, r.account_id, currency, now, env);
          if (ch.ok) await enqueue(c, { key: `paid_version:${r.id}:charges:${ch.basis.scope}:v${ch.basis.version}`, class: "paid_version", payload: { proposalId: r.id }, dueAt: now });
        }
        break;
      }
      case "pending_review":
        next = "waiting";
        break;
      case "declined":
        [next, why] = ["declined", r.state === "approved" ? "approval revoked before launch" : "rejected by the approver"];
        break;
      case "expired":
        [next, why] = ["lapsed", "no decision before it expired; not requested again"];
        break;
      case "retired":
      case "failed":
      case "unverified":
        [next, why] = ["lapsed", `launch ${r.action_state}: ${r.state_reason ?? ""}`.trim()];
        break;
      default:
        if (r.item_state === "approved") next = "approved";
    }
    if (next !== r.state) {
      await c.query(`update ov.paid_proposals set state = $2, state_reason = $3, updated_at = $4 where id = $1`, [r.id, next, why, now]);
      changed++;
      if (next === "lapsed") lapsed++;
    }
  }
  return { changed, lapsed };
}

async function checkCampaign(c: pg.PoolClient, deps: Deps, m: any, items: Array<{ metric: string; value: number | null; observedAt?: string }>, choices: Choices, now: Date, env: Env): Promise<{ paused?: boolean; ended?: boolean; waits?: string }> {
  const val = (k: string) => {
    const it = items.find((i) => i.metric === k);
    return it && it.value !== null && it.value !== undefined ? Number(it.value) : null;
  };
  // Spend is the newest report by the provider's own time. A report of an earlier moment that arrives late (a delayed
  // or replayed read) never replaces it, so it can neither lower the recorded spend nor hide a cap breach. A newer
  // report that is lower is the platform's own correction (refunded invalid clicks) and is taken as it stands.
  const read = val("spend_minor");
  const readAt = reportedAt(items.find((i) => i.metric === "spend_minor")?.observedAt, now);
  const newer = read !== null && (!m.spend_reported_at || readAt.getTime() > new Date(m.spend_reported_at).getTime());
  const spend = newer ? read : m.spend_minor === null || m.spend_minor === undefined ? null : Number(m.spend_minor);
  const clicks = val("clicks");
  const check: Record<string, unknown> = { at: now.toISOString(), spendMinor: spend, clicks, ...(read !== null && !newer ? { staleSpendReport: { value: read, reportedAt: readAt.toISOString() } } : {}) };
  await c.query(`update ov.managed_campaigns set spend_minor = case when $5 then $2 else spend_minor end, spend_reported_at = case when $5 then $3 else spend_reported_at end, last_check = $4 where id = $1`, [m.id, read, readAt, check, newer]);
  if (m.stop_action_id) return { waits: "pause in progress" };

  // Spend past the platform-enforced cap means the platform did not hold it: stop before the charges billed on top
  // could take the total past the approved maximum, and tell a person once.
  const capMinor = m.enforced_cap_minor !== null && m.enforced_cap_minor !== undefined ? Number(m.enforced_cap_minor) : m.approved_max_minor !== null ? Number(m.approved_max_minor) : null;
  if (spend !== null && capMinor !== null && spend > capMinor) {
    await openException(c, { kind: "paid_cap_drift", scope: `campaign:${m.id}`, summary: `Managed ${m.platform} campaign ${m.external_campaign_id} reports ${spend} minor units spent against a platform-enforced cap of ${capMinor} (approved maximum ${m.approved_max_minor ?? "unknown"} including charges billed on top).`, tried: ["read spend"], ifNoAnswer: "The campaign is paused by the system and stays paused until a fresh approval.", smallestFix: "Check the campaign's budget settings on the platform." });
    return { paused: await pauseCampaign(c, deps, m, `spend ${spend} above the platform-enforced cap ${capMinor} (approved maximum ${m.approved_max_minor ?? "unknown"})`, now) };
  }
  if (m.ends_at && new Date(m.ends_at).getTime() <= now.getTime()) {
    await c.query(`update ov.managed_campaigns set state = 'ended', state_reason = 'end date reached' where id = $1`, [m.id]);
    return { ended: true };
  }
  // Waste, from evidence only.
  const scopes = [`account:${m.account_id}`, `channel:${m.platform}`, "global"];
  const minSample = numOrNull(choices, "learning.min_sample", scopes, now, env);
  if (minSample === null) return { waits: "no learning.min_sample choice" };
  const v = await one(c, `select count(*) filter (where qualified and filter_reason is null)::int as q, count(*) filter (where filter_reason is null and measurable)::int as n from ov.visits where action_id = $1 and counted`, [m.launch_action_id]);
  const base = await organicBaseline(c, m, now);
  const unmeasured = await unmeasuredRun(c, m);
  const verdict = wasteVerdict({ clicks, qualified: Number(v?.q ?? 0), measuredVisits: Number(v?.n ?? 0), minSample, baseline: base, unmeasured });
  await c.query(`update ov.managed_campaigns set last_check = last_check || $2 where id = $1`, [m.id, { waste: verdict }]);
  if (verdict.waste) return { paused: await pauseCampaign(c, deps, m, `waste: ${verdict.detail}`, now) };
  return { waits: verdict.waits };
}

/**
 * Why the campaign's visits are not measured throughout its run so far, or null: the sites its launched ads send people
 * to (their tracked links) and the sites its visits landed on must each be covered from the launch on, as for its cost
 * per qualified visit. A source healthy on another site, or on other days, does not make the missing visits zero.
 */
async function unmeasuredRun(c: pg.PoolClient, m: any): Promise<string | null> {
  if (!m.launch_action_id) return null;
  const launch = await one(c, `select work_order_id, payload - 'members' - 'audience' as content, coalesce(verified_at, submitted_at, created_at) as launched_at from ov.actions where id = $1`, [m.launch_action_id]);
  if (!launch) return null;
  const landed = (await all(c, `select distinct site from ov.visits where action_id = $1 and counted and site is not null`, [m.launch_action_id])).map((r) => r.site as string);
  const linked = (launch.work_order_id ? trackedPaths(launch.content, launch.work_order_id) : []).map(siteOf).filter((x): x is string => !!x);
  const sites = [...new Set([...linked, ...landed])];
  const uncovered = [...(await siteCoverage(c, sites, new Date(launch.launched_at))).entries()].filter(([, why]) => why !== null);
  return uncovered.length ? `visits not measured on ${uncovered.map(([s, why]) => `${s} (${why})`).join("; ")}` : null;
}

/** The account's own organic qualified visits per click to the same destination group over the run so far. */
async function organicBaseline(c: pg.PoolClient, m: any, now: Date): Promise<{ qualified: number; clicks: number } | null> {
  const launch = await one(c, `select payload from ov.actions where id = $1`, [m.launch_action_id]);
  const dest = launch?.payload?.destinations?.[0] ?? null;
  if (!dest) return null;
  const since = new Date(now.getTime() - 30 * DAY);
  const r = await one(
    c,
    `with org as (select a.id from ov.actions a where a.kind = 'original' and a.state = 'verified' and a.payload->'destinations' ? $1 and a.verified_at > $2)
     select (select coalesce(sum(x.v), 0) from (select (select value from ov.action_metrics mm where mm.action_id = org.id and mm.metric = 'clicks' and mm.value is not null order by observed_at desc limit 1) as v from org) x) as clicks,
            (select count(*) from ov.visits vi where vi.action_id in (select id from org) and vi.qualified and vi.filter_reason is null and vi.counted) as q`,
    [dest, since],
  );
  if (!r || Number(r.clicks) <= 0) return null;
  return { qualified: Number(r.q), clicks: Number(r.clicks) };
}

/** A pause on a managed campaign, only where it cannot move spend elsewhere. Returns whether a pause was queued. */
export async function pauseCampaign(c: pg.PoolClient, deps: Pick<Deps, "providers">, m: any, reason: string, now: Date): Promise<boolean> {
  const safe = isSafeReduction({ kind: "pause", sharedBudget: !!m.shared_budget, portfolioBidding: !!m.portfolio_bidding, managed: true });
  const op = opFor(deps, m.platform, { kind: "paid_pause" });
  if (!safe || !op) {
    await openException(c, { kind: "paid_stop_unavailable", scope: `campaign:${m.id}`, summary: `Managed ${m.platform} campaign ${m.external_campaign_id} should stop (${reason}), but ${!safe ? "a pause could move spend elsewhere (shared budget or portfolio bidding)" : "no pause operation is registered"}.`, tried: [], ifNoAnswer: "The campaign keeps running inside its platform-enforced total and end date.", smallestFix: "Pause it on the platform." });
    return false;
  }
  const launch = await one(c, `select evidence_class from ov.actions where id = $1`, [m.launch_action_id]);
  const res = await createAction(c, {
    actionKey: `paid_pause:${m.id}`,
    assetVersionId: null,
    channel: m.platform,
    operation: op,
    spendEffect: "reduce_or_stop",
    accountId: m.account_id,
    kind: "paid_pause",
    payload: {
      text: `Pause managed campaign ${m.external_campaign_id}: ${reason}`,
      reason,
      managedCampaignId: m.id,
      request: { campaignId: m.external_campaign_id, managedCampaignIds: [m.external_campaign_id] },
      requiredChoices: [],
    },
    sendAt: now,
    evidenceClass: (launch?.evidence_class ?? "live") as EvidenceClass,
  });
  await c.query(`update ov.managed_campaigns set stop_action_id = $2, state_reason = $3 where id = $1`, [m.id, res.id, `pausing: ${reason}`]);
  return true;
}

/** After a verified launch or pause, the monitor runs at once (reconcile calls this). */
export async function afterPaidVerified(c: pg.PoolClient, a: { id: string; kind: string; spend_effect?: string | null }, now: Date): Promise<void> {
  if (a.kind !== "paid_launch" && a.kind !== "paid_pause" && a.kind !== "paid_reduce") return;
  // After a verified stop the monitor records it even while a pause is in force (D-036).
  await enqueue(c, { key: `paid_monitor:after:${a.id}`, class: "paid_monitor", payload: { after: a.id, ...stopMark(a) }, dueAt: now, fairnessKey: "paid_monitor" });
}

/**
 * A fee quoted in a conversation: the exact amount is recorded as a fee proposal version, linked to the
 * conversation. The acknowledgement stays under review A; a reply that would accept the fee needs the purchase
 * approval as well (policy engine). Paying is done by a person.
 */
export async function recordFeeQuote(c: pg.PoolClient, i: { channel: string; accountId: string; conversationId: string; amountMinor: number; currency: string; summary: string; messageId: string | null; validUntil: Date; now: Date }): Promise<string | null> {
  if (i.validUntil.getTime() <= i.now.getTime()) return null;
  if (!(i.amountMinor > 0)) return null;
  const dedupeKey = `fee:${i.conversationId}:${i.amountMinor}:${i.currency}`;
  const p = await one(c, `insert into ov.paid_proposals (platform, account_id, state, kind, conversation_id, dedupe_key, draft, updated_at) values ($1, $2, 'waiting', 'fee', $3, $4, $5, $6) on conflict do nothing returning id`, [`fee:${i.channel}`, i.accountId, i.conversationId, dedupeKey, { summary: i.summary, messageId: i.messageId }, i.now]);
  if (!p) return null;
  const spec = { kind: "fee", channel: i.channel, conversationId: i.conversationId, quoted: i.summary };
  const v = await one(
    c,
    `insert into ov.paid_proposal_versions (proposal_id, version, spec, max_total_minor, reserve_minor, currency, starts_at, ends_at, evidence, hash, created_at) values ($1, 1, $2, $3, 0, $4, $5, $6, $7, $8, $5) returning id`,
    [p.id, spec, i.amountMinor, i.currency, i.now, i.validUntil, { quotedIn: i.messageId, source: "the counterpart's message" }, sha({ spec, amount: i.amountMinor, currency: i.currency })],
  );
  await c.query(`update ov.paid_proposals set current_version_id = $2 where id = $1`, [p.id, v!.id]);
  return p.id;
}

export type { JobCtx };
