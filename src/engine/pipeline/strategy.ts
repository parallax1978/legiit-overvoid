/**
 * The virtual CMO's two jobs: keeping the marketing strategy current from the evidence, and turning a strategy's
 * campaign seeds into campaign proposals whose assets go through the ordinary pipeline.
 *
 * The strategy job runs on a schedule and asks a model only when something it rests on changed: there is no strategy
 * yet, the owner asked, a direction or taught guidance changed, a channel's state changed, enough new buyer evidence
 * arrived, or the weekly review finds the inputs different. A stored strategy then decides work: its research
 * questions are searched, its needs become assignments for people and its campaign seeds become campaigns.
 *
 * These are the most expensive model calls Overvoid makes, so each job run asks at most once, and an answer that was
 * refused, failed or never came is not asked for again in a loop: the job ends with the reason, the problem is
 * recorded, and the next attempt waits for the owner, for a material change, or for the review period.
 */
import type pg from "pg";
import { all, one } from "../../db/pool";
import { evidenceClassOfEnv, type EvidenceClass } from "../../core/types";
import { RoleRefused, runRole } from "../../roles/harness";
import { isNoModel } from "../clearance";
import { loadChoices, num, numOrNull } from "../choices";
import { envClass } from "../deps";
import { outdatedCount } from "../evidence-rule";
import { openException, resolveException } from "../exceptions";
import { enqueue, LeaseLost, type JobOutcome } from "../jobs";
import type { Handler, JobCtx } from "../runner";
import { applyStrategy, repairProposal, repairStrategy, storeStrategy } from "./strategy-apply";
import { campaignRow, closeUnplanned, enqueueCheck, plannerForms, plannerInput, retireCampaignPieces, seedContext, settleCampaign, storeCampaignPlan } from "./strategy-campaign";
import { gatherCampaign, gatherStrategy, type StrategyRecords } from "./strategy-inputs";
import type { StrategyInputs } from "./strategy-types";

export type StrategyTrigger = "first" | "owner" | "direction" | "channels" | "new_evidence" | "weekly";

const DAY = 86_400_000;
const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().join("\u0000") === [...b].sort().join("\u0000");
const done = (result: Record<string, unknown>): JobOutcome => ({ kind: "done", result });
/** The earlier run of this job ran out of its time (the runner's mark on a job whose lease expired). */
const cutOff = (ctx: JobCtx) => (ctx.job as unknown as { last_error?: string | null }).last_error === "lease expired";
const createdAt = (ctx: JobCtx) => new Date((ctx.job as unknown as { created_at?: Date | string }).created_at ?? ctx.now).getTime();
/** A run of this role is already on record for this job: the model was asked, whatever happened afterwards. */
const askedBefore = async (c: pg.PoolClient, ctx: JobCtx, role: "cmo" | "planner") => !!(await one(c, `select 1 from ov.role_runs where job_id = $1 and role_id = $2 limit 1`, [ctx.job.id, role]));
const ONCE = "This job already asked the model once, or ran out of time while it may have been answering, so the model was not asked again.";

/** The channels whose state differs from the one the current strategy was written under. */
function changedChannels(r: StrategyRecords): StrategyRecords["inputs"]["channels"] {
  const was = new Map((r.current?.inputs.channels ?? []).map((ch) => [ch.channel, ch.state]));
  return r.inputs.channels.filter((ch) => was.get(ch.channel) !== ch.state);
}

/**
 * Why a new strategy is due, or null when the current one stands. No model is called to decide this: it compares what
 * the current strategy was written from with the records as they are now.
 */
export function strategyDue(r: StrategyRecords, x: { asked: boolean; reviewDays: number; materialNewEvidence: number; now: Date }): StrategyTrigger | null {
  const cur = r.current;
  if (!cur) return "first";
  if (x.asked) return "owner";
  if (!sameList(r.inputs.directions, cur.inputs.directions ?? []) || !sameList(r.inputs.taught, cur.inputs.taught ?? [])) return "direction";
  if (changedChannels(r).length || r.inputs.channels.length !== (cur.inputs.channels ?? []).length) return "channels";
  if (r.newEvidence >= x.materialNewEvidence) return "new_evidence";
  if (x.now.getTime() - cur.createdAt.getTime() >= x.reviewDays * DAY && r.hash !== cur.inputHash) return "weekly";
  return null;
}

const CHANNEL_NOW: Record<string, string> = { ready: "is ready", needs_permission: "waits for permission", needs_connection: "is not connected", needs_developer: "waits for a developer", off: "is paused" };

/** Why this version was written, in plain words. */
function reasonFor(trigger: StrategyTrigger, r: StrategyRecords): string {
  switch (trigger) {
    case "first":
      return "First strategy: none existed yet.";
    case "owner":
      return "The owner asked for a fresh strategy.";
    case "direction":
      return "The owner's directions or the team's guidance changed.";
    case "channels":
      return `Where Overvoid may publish changed: ${changedChannels(r).map((ch) => `${ch.name} ${CHANNEL_NOW[ch.state] ?? "changed"}`).join("; ") || "the list of channels changed"}.`.slice(0, 400);
    case "new_evidence":
      return `${r.newEvidence} new buyer statements arrived since the last strategy.`;
    case "weekly":
      return "Weekly review: what the strategy rests on changed since the last one.";
  }
}

/** What a failed model call is called in the record. The provider's own message stays in the job's result. */
function failureInWords(e: RoleRefused, what: string): string {
  if (e.code === "schema_invalid") return `The model's answer did not have the form ${what} needs.`;
  if (e.code === "timeout") return "The model did not answer in time.";
  if (e.code === "unavailable") return "The model provider was not available.";
  return "The model call failed.";
}

// ---- A strategy attempt that produced nothing --------------------------------------------------------------------

const problemScope = (hash: string) => `strategy:${hash.slice(0, 16)}`;

/** One open problem at a time: the latest attempt that stored nothing, under the inputs it was made from. */
async function recordProblem(c: pg.PoolClient, hash: string, summary: string, tried: string[], now: Date): Promise<void> {
  await c.query(`update ov.exceptions set state = 'resolved', resolved_at = $2 where kind = 'strategy' and state = 'open' and scope <> $1`, [problemScope(hash), now]);
  await openException(c, {
    kind: "strategy", scope: problemScope(hash), summary: summary.slice(0, 1000), tried,
    ifNoAnswer: "Nothing was stored and the strategy in force stays as it is. Overvoid does not ask again on the same evidence. It tries again after enough new buyer statements, a new direction from the owner or the review period.",
    smallestFix: "Ask for a fresh strategy on the Strategy screen to try again now.",
  });
}

/**
 * After an attempt that stored nothing, the scheduled job does not ask a model again until something material
 * happened since: enough new buyer statements (strategy.material_new_evidence), a new direction from the owner, or the
 * review period (strategy.review_days). The same inputs are never sent twice. Returns why the job waits, or null.
 */
async function waitsAfterProblem(c: pg.PoolClient, r: StrategyRecords, x: { reviewDays: number; materialNewEvidence: number; now: Date }): Promise<string | null> {
  const last = await one<{ scope: string; created_at: Date }>(c, `select scope, created_at from ov.exceptions where kind = 'strategy' and state = 'open' order by created_at desc limit 1`);
  if (!last) return null;
  if (last.scope === problemScope(r.hash)) return "the last attempt on this same evidence stored nothing; waiting for the evidence to change or for a person to ask again";
  const since = new Date(last.created_at).getTime();
  if (x.now.getTime() - since >= x.reviewDays * DAY) return null;
  if (r.arrived.filter((t) => t > since).length >= x.materialNewEvidence) return null;
  if (await one(c, `select 1 from ov.cmo_directions where status = 'active' and created_at > $1 limit 1`, [new Date(since)])) return null;
  return "the last attempt stored nothing; the next one waits for enough new buyer statements, a new direction, the review period or a request for a fresh strategy";
}

/**
 * No configured model may take this work at its level: the job waits and wakes by itself (never on a weaker model),
 * as production does. Nothing was asked of any model. Everything else continues.
 */
async function waitForModel(ctx: JobCtx, e: RoleRefused, what: "strategy" | "campaign plan"): Promise<JobOutcome> {
  const env = envClass(ctx.deps);
  const wait = await ctx.tx("ov_app", async (c) => {
    await openException(c, {
      kind: "capability", scope: "capability:strategy", summary: `The marketing ${what} waits: ${e.message}`.slice(0, 1000), tried: [ctx.job.id],
      ifNoAnswer: "The strategy and its campaigns wait for a qualified model; discovery, measurement and work other models can take continue.",
      smallestFix: e.code === "no_qualified_model" ? "Add a stronger model under Accounts → AI providers and models, so the private check can approve it for this level of work." : "Configure a model provider; the private model check runs automatically.",
    });
    return num(await loadChoices(c), "scheduler.pulse_interval_seconds", [], ctx.now, env);
  });
  return { kind: "defer", dueAt: new Date(ctx.now.getTime() + wait * 4 * 1000), wake: "capability", reason: e.message };
}

/** What a scheduled run says while earlier findings are being read again. */
const REREADING = (n: number): string =>
  `${n} earlier ${n === 1 ? "finding is" : "findings are"} being read again under the current evidence rule; the strategy is written when that reading is complete`;

/** Job class `strategy` (schedule `strategy`; payload `{trigger: "owner"}` when a person asked). One model call at most. */
export const strategyHandler: Handler = async (ctx) => {
  const now = ctx.now;
  const env = envClass(ctx.deps);
  const evidenceClass = evidenceClassOfEnv(ctx.deps.env.name);
  const asked = ctx.job.payload?.trigger === "owner";
  const pre = await ctx.tx("ov_app", async (c) => {
    const choices = await loadChoices(c);
    const reviewDays = num(choices, "strategy.review_days", [], now, env);
    // Campaigns still being prepared are looked at on every run, so one whose checks stopped is not left behind.
    await followCampaigns(c, now, { asked, reviewDays });
    // One scheduled run waits at a time, whatever it waits for (a model, or the reading below).
    const waiting = asked ? null : await one(c, `select 1 from ov.jobs where class = 'strategy' and id <> $1 and state = 'deferred' limit 1`, [ctx.job.id]);
    if (waiting) return { kind: "skip" as const, why: "another strategy run is already waiting" };
    // Findings kept from public pages under an earlier evidence rule are being read again, and some will be withdrawn.
    // A scheduled run waits for that reading and wakes by itself: asking now would mean asking about evidence that is
    // about to change, and asking again once it has. Finishing instead would leave the strategy to the next scheduled
    // run, hours after the reading ends. The owner's own request still runs, on what stands (the rest is left out).
    const rereading = await outdatedCount(c);
    if (!asked && rereading > 0) return { kind: "wait" as const, why: REREADING(rereading), seconds: num(choices, "scheduler.pulse_interval_seconds", [], now, env) * 4 };
    const records = await gatherStrategy(c, now, numOrNull(choices, "search.compare_period_days", [], now, env));
    const limits = { reviewDays, materialNewEvidence: num(choices, "strategy.material_new_evidence", [], now, env), now };
    return { kind: "go" as const, records, limits, rereading, waits: asked ? null : await waitsAfterProblem(c, records, limits), again: cutOff(ctx) || (await askedBefore(c, ctx, "cmo")) };
  });
  if (pre.kind === "skip") return done({ skipped: pre.why });
  // Nothing was asked of any model, nothing is stored and no problem is recorded: this is a wait, not a fault.
  if (pre.kind === "wait") return { kind: "defer", dueAt: new Date(now.getTime() + pre.seconds * 1000), wake: "evidence", reason: pre.why };
  const r = pre.records;
  // Never a strategy from nothing: it may only describe a product by verified facts and build on what buyers said.
  if (!r.productsWithFacts.length) return done({ skipped: "no product has a verified fact yet, so there is nothing true to say about one" });
  if (!r.qualified) {
    if (pre.rereading > 0) return done({ skipped: `every buyer statement on record is being read again under the current evidence rule (${pre.rereading} earlier ${pre.rereading === 1 ? "finding" : "findings"}), so nothing stands yet to build a strategy on`, rereading: pre.rereading });
    return done({ skipped: "no statement from a prospective buyer is on record yet, so there is nothing to build a strategy on" });
  }
  const trigger = strategyDue(r, { asked, ...pre.limits });
  if (!trigger) {
    // The strategy in force matches the records: an attempt that stored nothing for other inputs is not outstanding.
    await ctx.tx("ov_app", (c) => c.query(`update ov.exceptions set state = 'resolved', resolved_at = $1 where kind = 'strategy' and state = 'open'`, [now]));
    return done({ skipped: "unchanged" });
  }
  if (asked && r.current && r.current.inputHash === r.hash && r.current.createdAt.getTime() > createdAt(ctx)) {
    return done({ skipped: "a strategy was written from these same records after this was asked", version: r.current.version });
  }
  if (pre.waits) return done({ skipped: pre.waits, trigger });

  const nothing = async (reason: string, tried: string[], more: Record<string, unknown> = {}): Promise<JobOutcome> => {
    await ctx.tx("ov_app", async (c) => {
      await resolveException(c, "capability", "capability:strategy", now);
      await recordProblem(c, r.hash, `No new marketing strategy was stored. ${reason}`, tried, now);
    });
    return done({ stored: false, trigger, reason, ...more });
  };
  // One job asks once. A run that was cut off, or that failed after the model answered, does not ask a second time.
  if (pre.again) return nothing(ONCE, [ctx.job.id]);

  let run: Awaited<ReturnType<typeof runRole<"cmo">>>;
  try {
    run = await runRole(ctx.deps, "cmo", r.input, { purpose: "live", jobId: ctx.job.id, usage: ctx.usage, taskKey: `strategy:${r.hash.slice(0, 16)}:${ctx.job.id}` });
  } catch (e) {
    if (isNoModel(e)) return waitForModel(ctx, e, "strategy");
    // Asked and not answered usefully (wrong form, too late, provider fault): recorded, never retried by this job.
    if (e instanceof RoleRefused) return nothing(failureInWords(e, "a strategy"), [ctx.job.id], { detail: e.message.slice(0, 500), code: e.code });
    throw e;
  }
  try {
    const fixed = repairStrategy(run.output, r.input);
    if (!fixed.body) return await nothing(fixed.refused ?? "The answer could not be used.", [run.runId], { recruitment: fixed.recruitment, repairs: fixed.repairs });
    const body = fixed.body;
    const inputs = { ...r.inputs, trigger, ...(fixed.repairs.length ? { repairs: fixed.repairs } : {}) } satisfies StrategyInputs;
    const stored = await ctx.tx("ov_app", async (c) => {
      const s = await storeStrategy(c, { body, inputs, hash: r.hash, reason: reasonFor(trigger, r), roleRunId: run.runId, evidenceClass, previousVersion: r.current?.version ?? null }, now);
      if (!s) return null;
      await c.query(`update ov.exceptions set state = 'resolved', resolved_at = $1 where kind = 'strategy' and state = 'open'`, [now]);
      await resolveException(c, "capability", "capability:strategy", now);
      return { ...s, ...(await applyStrategy(c, { ...s, body }, { channels: r.inputs.channels, evidenceClass }, now)) };
    });
    if (!stored) return done({ skipped: "a newer strategy was stored while this one was being written", trigger });
    return done({ version: stored.version, trigger, themes: body.themes.length, research: body.research.length, tasks: stored.tasks, needsNotAsked: stored.needsNotAsked, campaigns: stored.campaigns, repairs: fixed.repairs });
  } catch (e) {
    // The answer is paid for. A fault while storing it is recorded and never answered by asking the model again.
    if (e instanceof LeaseLost) throw e;
    return nothing("The answer could not be stored.", [run.runId], { detail: String((e as Error)?.message ?? e).slice(0, 500) });
  }
};

/**
 * Ask for a fresh strategy (the "Refresh strategy" button and Ask Overvoid). One request waits at a time. The job
 * still writes nothing from nothing: without verified facts or buyer evidence it finishes with the reason.
 */
export async function requestStrategy(c: pg.PoolClient, now: Date, trigger: StrategyTrigger = "owner"): Promise<boolean> {
  if (await one(c, `select 1 from ov.jobs where class = 'strategy' and state in ('queued', 'running', 'deferred') and payload->>'trigger' = $1 limit 1`, [trigger])) return false;
  return enqueue(c, { key: `strategy:${trigger}:${now.toISOString()}`, class: "strategy", payload: { trigger }, dueAt: now, fairnessKey: "strategy" });
}

/**
 * Campaigns still "proposed". One whose pieces are being written is checked (keyed by the hour, so a run adds a check
 * at most once an hour). One that was never planned and has no planning job left is planned again only when the owner
 * asked for a fresh strategy or its last attempt is a review period old: a failed plan is never retried in a loop.
 */
async function followCampaigns(c: pg.PoolClient, now: Date, x: { asked: boolean; reviewDays: number }): Promise<void> {
  const open = await all<{ id: string; evidence_class: EvidenceClass; planned: boolean }>(c, `select id, evidence_class, proposal <> 'null'::jsonb as planned from ov.campaigns where state = 'proposed' order by created_at`);
  const hour = Math.floor(now.getTime() / 3_600_000);
  for (const k of open) {
    if (k.planned) {
      await enqueueCheck(c, k, `h${hour}`, now);
      continue;
    }
    const jobs = await one<{ live: boolean; last: Date | null }>(c, `select coalesce(bool_or(state in ('queued', 'running', 'deferred')), false) as live, max(updated_at) as last from ov.jobs where class = 'campaign_plan' and payload->>'campaignId' = $1 and payload->>'check' is null and payload->>'closed' is null`, [k.id]);
    if (jobs?.live) continue;
    if (x.asked || !jobs?.last || now.getTime() - new Date(jobs.last).getTime() >= x.reviewDays * DAY) {
      await enqueue(c, { key: `campaign_plan:${k.id}:h${hour}`, class: "campaign_plan", payload: { campaignId: k.id }, dueAt: now, fairnessKey: "campaign_plan", evidenceClass: k.evidence_class });
    }
  }
}

/**
 * Job class `campaign_plan`. Payload `{campaignId}` plans the campaign (one model call at most), or, once it is
 * planned, looks at whether its pieces are all settled. `{campaignId, closed: true}` (a person declined it) retires
 * its unsent pieces and stops.
 */
export const campaignPlanHandler: Handler = async (ctx) => {
  const now = ctx.now;
  const env = envClass(ctx.deps);
  const id = typeof ctx.job.payload?.campaignId === "string" ? ctx.job.payload.campaignId : null;
  const k = id ? await ctx.tx("ov_app", (c) => campaignRow(c, id)) : null;
  if (!k) return done({ skipped: "no such campaign" });
  if (ctx.job.payload?.closed === true || k.state === "declined" || k.state === "closed") {
    return done({ campaign: k.key, retired: await ctx.tx("ov_app", (c) => retireCampaignPieces(c, k.id, now)) });
  }
  if (k.proposal) {
    if (k.state !== "proposed") return done({ campaign: k.key, skipped: `already ${k.state}` });
    const r = await ctx.tx("ov_app", async (c) => {
      const s = await settleCampaign(c, k, now);
      const choices = await loadChoices(c);
      const pulse = num(choices, "scheduler.pulse_interval_seconds", [], now, env);
      const cadence = numOrNull(choices, "schedule.cadence_seconds", ["schedule:strategy"], now, env);
      // Checked every few pulses while its pieces are being written, for one strategy interval after it was planned;
      // after that the strategy job's own run keeps looking (followCampaigns).
      const n = Number(ctx.job.payload?.check);
      const again = s.pending > 0 && Number.isInteger(n) && cadence !== null && now.getTime() < new Date(k.updated_at).getTime() + cadence * 1000;
      if (again) await enqueueCheck(c, k, n + 1, new Date(now.getTime() + pulse * 4 * 1000));
      return s;
    });
    return done({ campaign: k.key, ...r });
  }

  // Plan it.
  const scope = `campaign:${k.key}`;
  const pre = await ctx.tx("ov_app", async (c) => {
    const choices = await loadChoices(c);
    const s = await one<{ body: any; inputs: Partial<StrategyInputs> }>(c, `select body, inputs from ov.strategies where id = $1`, [k.strategy_id]);
    const seed = s ? seedContext(s.body, k) : null;
    const records = seed?.theme && seed.audience ? await gatherCampaign(c, now, numOrNull(choices, "search.compare_period_days", [], now, env), k.product, seed.theme, s!.inputs ?? {}) : null;
    return { seed, records, pulse: num(choices, "scheduler.pulse_interval_seconds", [], now, env), reviewDays: num(choices, "strategy.review_days", [], now, env), again: cutOff(ctx) || (await askedBefore(c, ctx, "planner")) };
  });
  // A proposal that cannot be written or used closes the campaign with the reason on its record, where a person reads
  // it. It is not planned again; a later strategy can propose the theme under a new campaign.
  const refuse = async (reason: string, more: Record<string, unknown> = {}): Promise<JobOutcome> => {
    await ctx.tx("ov_app", async (c) => {
      await closeUnplanned(c, k.id, `Not planned. ${reason}`, now);
      await resolveException(c, "campaign", scope, now);
      await resolveException(c, "capability", "capability:strategy", now);
    });
    return done({ campaign: k.key, planned: false, reason, ...more });
  };
  // The model gave no answer (too late, provider fault) or the answer could not be stored: the campaign stays to be
  // planned, the problem is recorded, and this job does not ask again. The next attempt is the strategy job's to make
  // (followCampaigns): when the owner asks for a fresh strategy, or after the review period.
  const failed = async (reason: string, more: Record<string, unknown> = {}): Promise<JobOutcome> => {
    await ctx.tx("ov_app", async (c) => {
      await resolveException(c, "capability", "capability:strategy", now);
      await openException(c, {
        kind: "campaign", scope, summary: `The campaign "${k.title}" is not planned yet. ${reason}`.slice(0, 1000), tried: [ctx.job.id],
        ifNoAnswer: `The campaign stays unplanned and is tried again after ${pre.reviewDays} days, or sooner when a fresh strategy is asked for. All other work continues.`,
        smallestFix: "Ask for a fresh strategy on the Strategy screen to plan it again now.",
      });
    });
    return done({ campaign: k.key, planned: false, retryLater: true, reason, ...more });
  };
  const cannot = !pre.seed?.theme || !pre.seed.audience ? "The theme this campaign came from is not in its strategy." : !pre.records ? "Its product is not one Overvoid markets to buyers." : !pre.records.evidence.length ? "No statement from a prospective buyer stands behind it any more." : !pre.records.product.facts.length ? "Its product has no verified fact, so nothing true could be said about it." : null;
  if (cannot) return refuse(cannot);
  // One job asks once. A run that was cut off, or that failed after the model answered, does not ask a second time.
  if (pre.again) return failed(ONCE);
  const records = pre.records!;
  const forms = plannerForms(ctx.deps);
  const input = plannerInput(now, k, pre.seed!.theme!, pre.seed!.audience!, pre.seed!.positioning, records, forms);
  let run: Awaited<ReturnType<typeof runRole<"planner">>>;
  try {
    run = await runRole(ctx.deps, "planner", input, { purpose: "live", jobId: ctx.job.id, usage: ctx.usage, taskKey: `campaign:${k.id}` });
  } catch (e) {
    if (isNoModel(e)) return waitForModel(ctx, e, "campaign plan");
    if (e instanceof RoleRefused) return failed(failureInWords(e, "a campaign proposal"), { detail: e.message.slice(0, 500), code: e.code });
    throw e;
  }
  try {
    const fixed = repairProposal(run.output, input);
    if (!fixed.proposal) return await refuse(fixed.refused ?? "The proposal could not be used.", { recruitment: fixed.recruitment, repairs: fixed.repairs });
    const proposal = fixed.proposal;
    const out = await ctx.tx("ov_app", async (c) => {
      const o = await storeCampaignPlan(c, k, { proposal, records, forms, blocked: fixed.blocked, repairs: fixed.repairs, roleRunId: run.runId, checkAfterSeconds: pre.pulse * 4 }, now);
      if (o.stored) {
        await resolveException(c, "campaign", scope, now);
        await resolveException(c, "capability", "capability:strategy", now);
      }
      return o;
    });
    if (!out.stored) return done({ campaign: k.key, skipped: "the campaign was decided or planned while this plan was being written" });
    return done({ campaign: k.key, planned: true, pieces: out.pieces, blocked: out.blocked, tasks: out.tasks, ready: out.ready, repairs: fixed.repairs });
  } catch (e) {
    // The answer is paid for. A fault while storing it is recorded and never answered by asking the model again.
    if (e instanceof LeaseLost) throw e;
    return failed("The proposal could not be stored.", { detail: String((e as Error)?.message ?? e).slice(0, 500) });
  }
};
