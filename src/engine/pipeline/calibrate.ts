/**
 * Calibration (plan section 7): the first operating choices for a newly granted account, written with their basis.
 * Inputs are the provider's published limits for each granted operation (recorded on the operation with source
 * and date) and the account's own history where a history read is granted. Where the account has no history the
 * value is a limited, labelled trial that expires; learning then replaces it from verified results, and calibration
 * renews an expiring trial from current data. Nothing here is a quota: every value is a ceiling or a period.
 *
 * A trial's length is the recorded learning.trial_days (OD-20), and every trial names the account whose work it is
 * judged on: a newsletter spacing trial is scoped to a segment ("segment:<id>"), which does not name the account, and
 * another account's segment with the same name is a different audience (learn.ts concludes trials on that evidence).
 *
 * Runs under the learning role, the only role that writes operating choices. Source scheduling (reactivating a
 * source once its cadence exists) is done under the application role.
 */
import { spacingScope } from "./newsletter-spacing";
import { NO_CADENCE, restoreScheduled, syncSources } from "./sources-sync";
import { openException, resolveException } from "../exceptions";
import { credentialAccepted, refusedCredentialWaits } from "../refused-credential";
import type pg from "pg";
import type { Handler, JobCtx } from "../runner";
import { envClass } from "../deps";
import { all, one } from "../../db/pool";
import { loadChoices, numOrNull, valueOrNull, writeChoiceVersion } from "../choices";
import { enqueue } from "../jobs";
import type { ChoiceKey, ChoiceReader } from "../../core/operating-choices";
import { restrictedCapability, type DiscoveryItem, type OperationSpec } from "../../providers/types";
import type { EvidenceClass, SourceRef } from "../../core/types";
import { sourceKindById } from "../../families/registry";
import { USABLE_CAPABILITY } from "./context";
import { evidenceClassOfEnv } from "../../core/types";

const HOUR = 3600_000;
const DAY = 24 * HOUR;

function evidenceClassOf(envName: string): EvidenceClass {
  return evidenceClassOfEnv(envName);
}

function srcOf(spec: OperationSpec | undefined): SourceRef[] {
  const s = spec?.limits?.source ?? spec?.metricsDelayHours?.source;
  return s ? [{ url: s.url, title: `${spec!.provider} ${spec!.id} limits`, readAt: s.readAt, applicability: spec!.id }] : [];
}

/**
 * The provider's page cited beside a starting value that is not taken from it: it bounds the value (the provider's own
 * limit) and nothing more. The starting value itself is a labelled assumption, said so in the record's rationale.
 */
function capOnly(spec: OperationSpec | undefined): SourceRef[] {
  return srcOf(spec).map((r) => ({ ...r, applicability: `${r.applicability}: the provider's own limit, which only caps this value; the starting value is an assumption` }));
}

function needs(choices: ChoiceReader, key: ChoiceKey, scope: string, now: Date): boolean {
  const r = choices.get(key, scope);
  if (!r) return true;
  // Learning concludes trials before they lapse (kept, returned or extended). Calibration steps in only as a safety
  // net once a trial has actually lapsed, so a learned value is never overwritten by the first calibration value.
  return r.status === "trial" && !!r.trial && new Date(r.trial.expiresAt).getTime() <= now.getTime();
}

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}

/** Hours (UTC) whose mean engagement in the account's own history is at or above the median hour, as windows. */
export function activeWindows(items: Array<{ observedAt: string; value: number }>, minPosts: number): Array<[number, number]> | null {
  if (items.length < minPosts) return null;
  const byHour = new Map<number, number[]>();
  for (const it of items) {
    const h = new Date(it.observedAt).getUTCHours();
    byHour.set(h, [...(byHour.get(h) ?? []), it.value]);
  }
  const means = [...byHour.entries()].map(([h, v]) => [h, v.reduce((a, b) => a + b, 0) / v.length] as const);
  const med = median(means.map(([, m]) => m))!;
  const hours = means.filter(([, m]) => m >= med).map(([h]) => h).sort((a, b) => a - b);
  const windows: Array<[number, number]> = [];
  for (const h of hours) {
    const last = windows[windows.length - 1];
    if (last && last[1] === h) last[1] = h + 1;
    else windows.push([h, h + 1]);
  }
  return windows.length ? windows : null;
}

/** Discovery sizing from a read operation's limits: reads per cycle and cycles per day for each source sharing it. */
export function discoverySizing(spec: OperationSpec | undefined, sourcesSharing: number): { cadenceSeconds: number; maxReads: number; why: string } {
  const n = Math.max(1, sourcesSharing);
  const perDay = spec?.limits?.perDay ?? (spec?.limits?.per15Min ? spec.limits.per15Min * 96 : spec?.limits?.perHour ? spec.limits.perHour * 24 : null);
  if (perDay === null) {
    return { cadenceSeconds: 3600, maxReads: 100, why: "No published read limit: hourly cycles keep findings inside the hour-scale windows opportunities are tracked in, with one page of results per cycle." };
  }
  const budget = Math.floor(perDay / n);
  const cycles = Math.max(1, Math.min(24, Math.floor(budget / 10)));
  const maxReads = Math.max(1, Math.floor(budget / cycles));
  return { cadenceSeconds: Math.ceil(86400 / cycles), maxReads, why: `Provider limit of ${perDay} reads per day shared by ${n} source(s): ${cycles} cycles per day of up to ${maxReads} items stays inside the limit.` };
}

export const calibrateHandler: Handler = async (ctx) => {
  const { deps } = ctx;
  const now = deps.clock.now();
  const env = envClass(deps);
  // Public and computed sources get their intervals without any account (D-053).
  if (ctx.job.payload.scope === "public") {
    const r = await scheduleSources(ctx, null, now);
    return { kind: "done", result: r };
  }
  const accountId = String(ctx.job.payload.accountId);
  const ec = evidenceClassOf(deps.env.name);
  const acct = await ctx.tx("ov_learning", (c) => one(c, `select * from ov.accounts where id = $1`, [accountId]));
  if (!acct) return { kind: "done", result: { skipped: "no account" } };
  const ops = await ctx.tx("ov_learning", (c) =>
    all(c, `select op as operation, s.status from ov.grants g cross join lateral unnest(g.operations) op join ov.capability_status s on s.operation = op and s.account_id = g.account_id where g.account_id = $1 and g.revoked_at is null and (g.expires_at is null or g.expires_at > $2) and s.status = any($3)`, [accountId, now, USABLE_CAPABILITY]),
  );
  const specs = ops.map((o) => deps.providers.op(o.operation)).filter((x): x is NonNullable<typeof x> => !!x);
  const writes = specs.filter((s) => !s.spec.isRead);
  const historyOp = specs.find((s) => s.spec.isRead && s.spec.readKind === "history");

  // How far back the account's own history is read: the recorded learning horizon (learning.horizon_days, OD-20). Its
  // established rate is read over the horizon; spacing and active hours over twice it. Without one, no history is read
  // and only values that need none (labelled first trials) are written.
  const horizonDays = await ctx.tx("ov_learning", async (c) => numOrNull(await loadChoices(c), "learning.horizon_days", [`account:${accountId}`], now, env));
  let history: DiscoveryItem[] = [];
  if (historyOp?.adapter.read && horizonDays !== null) {
    ctx.usage.providerCalls++;
    try {
      const r = await historyOp.adapter.read(deps.providerCtx, { operation: historyOp.spec.id, accountId, externalAccountId: acct.external_id, cursor: {}, params: { since: new Date(now.getTime() - 2 * horizonDays * DAY).toISOString() } });
      history = r.items as DiscoveryItem[];
    } catch (e) {
      deps.log("calibrate_history_failed", { accountId, error: (e as Error).message });
    }
  }

  const written: string[] = [];
  await ctx.tx("ov_learning", async (c) => {
    const choices = await loadChoices(c);
    const minSample = numOrNull(choices, "learning.min_sample", [`account:${accountId}`], now, env) ?? null;
    // The recorded trial length; without one no value can be bounded as a trial, so none is written (OD-20).
    const trialDays = numOrNull(choices, "learning.trial_days", [`account:${accountId}`], now, env);
    const write = async (key: ChoiceKey, scope: string, value: unknown, unit: string, status0: "verified" | "trial" | "labelled_assumption", basis: { providerRequirements: SourceRef[]; firstParty: Array<{ metric: string; window: string; n: number; summary: string }> }, method: string, changeTrigger: string, rationale: string, uncertainty: string) => {
      // A trial rests on a cited provider rule or first-party data. Where the operation publishes no limit and the
      // account has no history (a channel whose platform states no rate), the same value is recorded as what it is:
      // a labelled assumption, sized by the same method and moved by the same triggers.
      const status = status0 === "trial" && basis.providerRequirements.length + basis.firstParty.length === 0 ? "labelled_assumption" : status0;
      if (status === "trial" && trialDays === null) {
        deps.log("calibrate_no_trial_length", { key, scope, accountId });
        return;
      }
      const w = await writeChoiceVersion(c, {
        key, scope, value, unit, status, basis: { providerRequirements: basis.providerRequirements, research: [], firstParty: basis.firstParty }, method, changeTrigger, rationale, uncertainty, applicability: scope,
        trial: status === "trial" ? { startedAt: now.toISOString(), expiresAt: new Date(now.getTime() + trialDays! * DAY).toISOString(), bound: `${key} = ${JSON.stringify(value)} for ${trialDays} days unless results say otherwise`, accountId } : null,
        evidenceClass: ec, createdBy: "calibration", now,
      });
      if (w.written) written.push(`${key}@${scope}`);
      else if (w.errors.length) deps.log("calibrate_invalid_choice", { key, scope, errors: w.errors });
    };
    const scope = `account:${accountId}`;
    const posts = history.filter((h) => h.kind === "post" || h.kind === "video" || h.kind === "message" || h.kind === "campaign");
    // History is read only with a recorded horizon, so `horizon` is set whenever there is any.
    const horizon = horizonDays ?? 0;
    const recent = posts.filter((p) => now.getTime() - new Date(p.observedAt).getTime() <= horizon * DAY);
    const spanDays = recent.length ? (now.getTime() - Math.min(...recent.map((p) => new Date(p.observedAt).getTime()))) / DAY : 0;
    const histBasis = (summary: string, n: number) => ({ providerRequirements: [], firstParty: [{ metric: "own published items", window: `last ${horizon} days (learning.horizon_days)`, n, summary }] });

    const posting = writes.find((w) => w.spec.actionKinds.includes("original"));
    if (posting && needs(choices, "posting.max_per_day", scope, now)) {
      const providerMax = posting.spec.limits?.perDay ?? null;
      if (recent.length && trialDays !== null && spanDays >= trialDays) {
        const perDay = Math.max(1, Math.ceil(recent.length / Math.min(horizon, spanDays)));
        await write("posting.max_per_day", scope, providerMax ? Math.min(providerMax, perDay) : perDay, "posts per day (ceiling)", "trial", histBasis(`the account published ${recent.length} items over ${spanDays.toFixed(0)} days`, recent.length), "The account's own established daily rate, as a ceiling, inside the provider limit.", "Learning raises it one step when qualifying work is held back and results hold; lowers it on fatigue.", "Starting from what this audience already receives avoids a sudden change in volume while results are measured.", "medium: past rate, not yet tested higher or lower");
      } else if (minSample !== null && trialDays !== null) {
        const perDay = Math.ceil((2 * minSample) / trialDays);
        const value = providerMax ? Math.min(providerMax, perDay) : perDay;
        await write("posting.max_per_day", scope, value, "posts per day (ceiling)", "trial", { providerRequirements: srcOf(posting.spec), firstParty: [] }, `Smallest ceiling at which a two-arm comparison can reach the minimum sample (${minSample}) within a ${trialDays}-day trial (learning.trial_days), inside the provider limit. Only qualifying work fills it.`, "Fatigue signals lower it at once; results per post and qualifying supply move it afterwards.", "No history on this account: a limited, labelled trial sized to what a first comparison needs.", "high: no first-party data");
      }
    }
    const ceiling = valueOrNull<number>(await loadChoices(c), "posting.max_per_day", [scope], now, env);
    if (posting && ceiling && needs(choices, "posting.min_gap_minutes", scope, now)) {
      const times = recent.map((p) => new Date(p.observedAt).getTime()).sort((a, b) => a - b);
      const gaps = times.slice(1).map((t, i) => (t - times[i]!) / 60_000);
      if (gaps.length >= 5) {
        const g = Math.round(median(gaps)! / 2);
        await write("posting.min_gap_minutes", scope, g, "minutes", "trial", histBasis(`median gap between the account's posts is ${Math.round(median(gaps)!)} minutes`, gaps.length), "Half the account's median gap between posts.", "Fatigue or results per post moving with spacing.", "Lets posts follow audience activity while never stacking closer than the account normally does.", "medium");
      } else {
        await write("posting.min_gap_minutes", scope, Math.floor(1440 / (ceiling * 2)), "minutes", "labelled_assumption", { providerRequirements: [], firstParty: [] }, "Half the even spacing of the daily ceiling.", "The account's own spacing once five gaps exist.", "Posts may cluster in the audience's active hours but never stack back to back.", "high: no first-party data");
      }
    }
    if (posting && needs(choices, "timing.active_hours_utc", scope, now)) {
      const engaged = posts.map((p) => ({ observedAt: p.observedAt, value: Number(p.metrics?.engagements ?? p.metrics?.likes ?? NaN) })).filter((x) => Number.isFinite(x.value));
      const windows = minSample !== null ? activeWindows(engaged, minSample) : null;
      if (windows) await write("timing.active_hours_utc", scope, windows, "UTC hour windows", "verified", histBasis(`hours whose mean engagement is at or above the median hour across ${engaged.length} posts`, engaged.length), "Hours (UTC) at or above the median hour for engagement in the account's own history.", "A shift in measured activity by hour.", "Sends go in the periods the audience's own activity supports.", "medium: past engagement by hour");
    }
    // Every account that sends anything needs a measurement period: the operation with a published reporting delay,
    // else the posting operation, else any write (outreach is measured on replies and placements).
    const metricsOp = writes.find((w) => w.spec.metricsDelayHours) ?? posting ?? writes[0];
    if (metricsOp && needs(choices, "measurement.evaluate_after_hours", scope, now)) {
      const delay = metricsOp.spec.metricsDelayHours?.value ?? 0;
      await write("measurement.evaluate_after_hours", scope, delay + 48, "hours", "labelled_assumption", { providerRequirements: srcOf(metricsOp.spec), firstParty: [] }, "Provider reporting delay plus two days until the account's own accrual curves exist (accrualAgeHours replaces it).", "The account's own curves reach the minimum sample.", "A first comparison is not made before feed distribution and reporting have had time to happen; replaced by measured curves.", "high: no first-party curves");
    }
    const outreach = writes.find((w) => w.spec.actionKinds.includes("cold_outreach"));
    if (outreach && needs(choices, "outreach.max_new_per_day", scope, now)) {
      const sends = history.filter((h) => h.kind === "message" && now.getTime() - new Date(h.observedAt).getTime() <= horizon * DAY);
      const providerMax = outreach.spec.limits?.perDay ?? null;
      // The sending history counts once it holds at least as many messages as a trial has days.
      if (trialDays !== null && sends.length >= trialDays) {
        const perDay = Math.max(1, Math.ceil(sends.length / horizon));
        await write("outreach.max_new_per_day", scope, providerMax ? Math.min(providerMax, perDay) : perDay, "new contacts per day", "trial", histBasis(`the sending account sent ${sends.length} messages in ${horizon} days`, sends.length), "The sending account's established daily volume, inside the provider limit.", "Bounce, complaint or reply rates; a provider warning.", "Keeps volume where the account's reputation was built.", "medium");
      } else {
        const value = Math.min(providerMax ?? 10, 10);
        await write("outreach.max_new_per_day", scope, value, "new contacts per day", "trial", { providerRequirements: capOnly(outreach.spec), firstParty: [] }, "A small first batch so bounce, complaint and reply rates become readable within the trial before volume rises.", "Raised only on verified deliverability and replies; lowered on bounces or complaints.", `Labelled assumption: no sending history, and no source gives a starting volume for this account; ${value} a day is a judgement, capped by the provider's own limit (the only part the cited page supports), run as a limited trial.`, "high: no first-party data; the value is not from research");
      }
      for (const [key, value, unit, why] of [["outreach.follow_up_max", 2, "follow-ups", "Two follow-ups to a non-responder give a reply rate per touch to measure; more waits for evidence that later touches earn useful replies."], ["outreach.follow_up_gap_days", 4, "days", "Four days spans a working week's reading pattern with one weekend at most, so each touch is seen."]] as const) {
        if (needs(choices, key, scope, now)) await write(key, scope, value, unit, "trial", { providerRequirements: capOnly(outreach.spec), firstParty: [] }, why, "Reply, opt-out and complaint rates per touch.", `Labelled assumption: no sending history, and no source gives this value; ${value} ${unit} is a judgement run as a limited trial. The cited provider page bounds sending, not this value.`, "high: no first-party data; the value is not from research");
      }
    }
    const newsletter = writes.find((w) => w.spec.actionKinds.includes("newsletter") || w.spec.actionKinds.includes("return_campaign"));
    if (newsletter) {
      const segments = await all(c, `select id from ov.audiences where account_id = $1`, [accountId]).catch(() => [] as any[]);
      for (const seg of [{ id: "all" }, ...segments]) {
        // The whole list is this account's own list: its spacing is the account's record, not one shared by accounts.
        const s = spacingScope(accountId, seg.id);
        if (!needs(choices, "newsletter.min_days_between_issues", s, now)) continue;
        const campaigns = history.filter((h) => h.kind === "campaign" && (seg.id === "all" || h.meta?.segment === seg.id)).map((h) => new Date(h.observedAt).getTime()).sort((a, b) => a - b);
        const gaps = campaigns.slice(1).map((t, i) => (t - campaigns[i]!) / DAY);
        if (gaps.length >= 3) await write("newsletter.min_days_between_issues", s, Math.max(1, Math.round(median(gaps)!)), "days", "trial", histBasis(`median ${median(gaps)!.toFixed(1)} days between past issues`, gaps.length), "The list's own established spacing.", "Complaint, unsubscribe or deliverability movement; verified visits per issue.", "Keeps the rhythm the list already tolerates while results are measured.", "medium");
        else await write("newsletter.min_days_between_issues", s, 7, "days", "trial", { providerRequirements: capOnly(newsletter.spec), firstParty: [] }, "Weekly at most until the segment's own tolerance is measured: four readings a month on engagement, unsubscribes and complaints.", "Complaint, unsubscribe or deliverability movement.", "Labelled assumption: no send history for this segment, and no source gives this spacing; seven days is a judgement run as a limited trial. The cited provider page bounds sending, not this value.", "high: no first-party data; the value is not from research");
      }
    }
  });

  const schedules = await scheduleSources(ctx, accountId, now);
  written.push(...schedules.written);
  // A newly recorded account choice (a posting ceiling, a gap, a measurement period) can make held work placeable:
  // opportunities waiting for a recheck are brought forward. The condition is on the state alone, so a selection
  // in progress (which may have read the choices before this record) is waited for and then rechecked.
  if (ctx.job.payload.recheck === true || written.some((w) => w.includes("@account:"))) {
    await ctx.tx("ov_app", async (c) => {
      const r = await c.query(`update ov.opportunities set next_check_at = least(coalesce(next_check_at, $1), $1) where state in ('detected', 'scored')`, [now]);
      if (r.rowCount) await enqueue(c, { key: `select:calibrated:${accountId}:${now.toISOString()}`, class: "select", payload: {}, dueAt: now, fairnessKey: "select" });
    });
  }
  return { kind: "done", result: { written, reactivated: schedules.reactivated, history: history.length } };
};

/**
 * An interval and a read limit for each of the account's sources (`accountId`), or for the public and computed sources
 * that belong to no account (null): from the provider's published read limit where there is one, else the labelled
 * hourly starting value of discoverySizing. A record that exists is kept. A source that was off only for want of an
 * interval is switched back on with its cursor. One that still has none is raised for a person, never left silent.
 * In id order: calibrations of several accounts run at once, and each takes the choice locks in the same order.
 */
async function scheduleSources(ctx: JobCtx, accountId: string | null, now: Date): Promise<{ written: string[]; reactivated: number; unscheduled: string[] }> {
  const { deps } = ctx;
  const env = envClass(deps);
  const ec = evidenceClassOf(deps.env.name);
  const written: string[] = [];
  const unscheduled: string[] = [];
  const scheduled: string[] = [];
  await ctx.tx("ov_learning", async (c) => {
    const every = await all(c, `select * from ov.sources order by id`);
    const sources = every.filter((s) => s.account_id === accountId);
    const choices = await loadChoices(c);
    // Sources of every operation drawing on the same provider quota share it (YouTube's search.list bucket), as far
    // as this account's own quota or the public one goes.
    const bucketOf = (k: string) => {
      const op = sourceKindById(k)?.operation;
      const sp = op ? deps.providers.op(op)?.spec : undefined;
      return sp?.limits?.bucket ?? (op ? `op:${op}` : `kind:${k}`);
    };
    for (const s of sources) {
      const kind = sourceKindById(s.kind);
      const spec = kind?.operation ? deps.providers.op(kind.operation)?.spec : undefined;
      const sharing = spec?.limits?.bucket ? sources.filter((x) => bucketOf(x.kind) === spec.limits!.bucket).length : sources.filter((x) => x.kind === s.kind).length;
      const size = discoverySizing(spec, sharing);
      const scope = `source:${s.id}`;
      for (const [key, value, unit] of [["schedule.cadence_seconds", size.cadenceSeconds, "seconds"], ["listening.max_reads_per_cycle", size.maxReads, "items"]] as const) {
        if (!needs(choices, key, scope, now)) continue;
        // A decision recorded for the whole source kind (with its own basis, such as the billed answer panel) holds.
        if (choices.get(key, `source_kind:${s.kind}`)) continue;
        const w = await writeChoiceVersion(c, {
          key, scope, value, unit, status: "labelled_assumption", basis: { providerRequirements: srcOf(spec), research: [], firstParty: [] },
          method: "discoverySizing: the read limit shared across sources on the operation; hourly where no limit is published.", changeTrigger: "Findings per run (a source that rarely changes is read less often), rate-limit responses, or a limit change.",
          rationale: size.why, uncertainty: "medium: change rate of the source not yet measured", applicability: scope, trial: null, evidenceClass: ec, createdBy: "calibration", now,
        });
        if (w.written) written.push(`${key}@${scope}`);
        else if (w.errors.length) deps.log("calibrate_invalid_choice", { key, scope, errors: w.errors });
      }
    }
    const after = await loadChoices(c);
    for (const s of sources) {
      const cadence = numOrNull(after, "schedule.cadence_seconds", [`source:${s.id}`, `source_kind:${s.kind}`], now, env);
      if (cadence === null) {
        if (s.active || s.last_error === NO_CADENCE) unscheduled.push(s.id);
        continue;
      }
      scheduled.push(s.id);
    }
  });
  let reactivated = 0;
  await ctx.tx("ov_app", async (c) => {
    reactivated = await restoreScheduled(c, now);
    for (const id of unscheduled) await openException(c, { kind: "configuration", scope: `source:${id}`, summary: `Source ${id} has no usable reading interval, so it is not scheduled.`, tried: ["calibration"], ifNoAnswer: "This source stays off and calibration tries again every hour; all other sources keep running.", smallestFix: "Record a reading interval for this source under Learning → Operating values (schedule.cadence_seconds)." });
    for (const id of scheduled) await resolveException(c, "configuration", `source:${id}`, now);
  });
  return { written, reactivated, unscheduled };
}

/** Health probe (schedule): read-only per-operation checks; then calibration for every granted account. */
const WAITING_FIX = "waiting for this operation's first read-only check, which runs at the next pulse after the grant";

export const healthProbeHandler: Handler = async (ctx: JobCtx) => {
  const { deps } = ctx;
  const now = deps.clock.now();
  // A probe started by a grant checks that grant's operations; the scheduled probe checks every granted operation.
  // One started by a new or corrected connection checks what is granted on the accounts it serves.
  const grantId = typeof ctx.job.payload?.grantId === "string" ? ctx.job.payload.grantId : null;
  const connectionId = typeof ctx.job.payload?.connectionId === "string" ? ctx.job.payload.connectionId : null;
  const rows = await ctx.tx("ov_app", (c) => all(c, `select g.account_id, a.external_id, a.channel, op from ov.grants g join ov.accounts a on a.id = g.account_id cross join lateral unnest(g.operations) op where g.revoked_at is null and (g.expires_at is null or g.expires_at > $1) and ($2::uuid is null or g.id = $2::uuid) and ($3::uuid is null or a.connection_id = $3::uuid)`, [now, grantId, connectionId]));
  let ok = 0;
  let degraded = 0;
  // Accounts with an operation that became usable in this probe: calibrated and rechecked now, whatever ran earlier today.
  const recovered = new Set<string>();
  // A granted operation is out of use until its first check passes: the grant alone starts nothing (OD-28).
  await ctx.tx("ov_app", async (c) => {
    for (const r of rows) await c.query(`insert into ov.capability_status (operation, account_id, status, last_check_at, fix) values ($1, $2, 'needs_connection', $3, $4) on conflict (operation, account_id) do nothing`, [r.op, r.account_id, now, WAITING_FIX]);
  });
  for (const r of rows) {
    const reg = deps.providers.op(r.op);
    // A platform rule outranks any probe: an operation the platform does not allow to be automated stays blocked,
    // and one whose rules are unverified waits for a person, however healthy the connection is.
    const restricted = reg ? restrictedCapability(reg.spec) : null;
    if (restricted) {
      await ctx.tx("ov_app", (c) => c.query(`update ov.capability_status set status = $3, last_check_at = $4, fix = $5 where operation = $1 and account_id = $2 and status <> $3`, [r.op, r.account_id, restricted.status, now, restricted.fix]));
      continue;
    }
    if (!reg) {
      // A name no adapter implements (a typing mistake in the grant) can never run: say so on the dashboard instead
      // of leaving it waiting for a check that will never come, and name the operations this account's channel has.
      const known = [...deps.providers.adapters.values()].flatMap((a) => a.operations.filter((o) => o.channel === r.channel).map((o) => o.id)).sort();
      const fix = `no operation is named ${r.op}; ${known.length ? `operations on a ${r.channel} account: ${known.join(", ")}` : `no operation runs on a ${r.channel} account`}. Correct the grant.`;
      await ctx.tx("ov_app", (c) => c.query(`update ov.capability_status set status = 'unsupported', last_check_at = $3, fix = $4 where operation = $1 and account_id = $2`, [r.op, r.account_id, now, fix]));
      continue;
    }
    if (!reg.adapter.probe) {
      // No read-only check exists for this operation: its first real call is the check (a failure marks it degraded).
      const u = await ctx.tx("ov_app", (c) => c.query(`update ov.capability_status set status = 'implemented_unverified', last_check_at = $3, fix = null where operation = $1 and account_id = $2 and status = 'needs_connection' and fix = $4`, [r.op, r.account_id, now, WAITING_FIX]));
      if (u.rowCount) recovered.add(r.account_id);
      continue;
    }
    // A credential this provider refused is not sent again by the scheduled probe. A replaced credential or a saved
    // grant starts its own probe, and a check a person ran that passed lets this one through (refused-credential.ts).
    if (reg.adapter.refusedCredential && !grantId && !connectionId && (await ctx.tx("ov_app", (c) => refusedCredentialWaits(c, { provider: reg.adapter.id, operation: r.op, accountId: r.account_id })))) continue;
    ctx.usage.providerCalls++;
    const p: { ok: boolean; detail: string; status?: "needs_connection" } = await reg.adapter.probe(deps.providerCtx, { operation: r.op, accountId: r.account_id, externalAccountId: r.external_id }).catch((e) => ({ ok: false, detail: (e as Error).message }));
    await ctx.tx("ov_app", async (c) => {
      if (p.ok) {
        if (reg.adapter.refusedCredential) await credentialAccepted(c, r.account_id, now);
        const was = await one(c, `select status from ov.capability_status where operation = $1 and account_id = $2`, [r.op, r.account_id]);
        if (was && ["degraded", "needs_connection"].includes(was.status)) recovered.add(r.account_id);
        await c.query(`update ov.capability_status set status = case when status in ('degraded', 'needs_connection') then 'implemented_unverified' else status end, last_check_at = $3, fix = null where operation = $1 and account_id = $2`, [r.op, r.account_id, now]);
        ok++;
      } else {
        // A probe that reports missing setup (a key or a configured host) leaves the operation needing a connection.
        await c.query(`update ov.capability_status set status = $5, last_check_at = $3, fix = $4 where operation = $1 and account_id = $2 and status <> 'blocked'`, [r.op, r.account_id, now, p.detail, p.status === "needs_connection" ? "needs_connection" : "degraded"]);
        degraded++;
      }
    });
  }
  const accounts = [...new Set(rows.map((r) => r.account_id as string))];
  await ctx.tx("ov_app", async (c) => {
    // Capability changes can add or remove listening sources; calibration then sizes the ones that exist.
    await syncSources(c, now);
    for (const a of accounts) {
      const changed = !!grantId || !!connectionId || recovered.has(a);
      await enqueue(c, { key: changed ? `calibrate:${a}:${ctx.job.key}` : `calibrate:${a}:${Math.floor(now.getTime() / DAY)}`, class: "calibrate", payload: { accountId: a, ...(changed ? { recheck: true } : {}) }, dueAt: now, fairnessKey: "calibrate" });
    }
  });
  return { kind: "done", result: { probed: ok + degraded, ok, degraded, calibrations: accounts.length } };
};

export type { pg };
