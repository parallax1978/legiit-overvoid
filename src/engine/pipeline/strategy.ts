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
 *
 * A call the provider did not take at all (an outage, a rate limit, an account it refuses, as when credit has run out)
 * is different: nobody answered and nothing was asked of a model. That is a wait. The job tries again by itself, no
 * problem is recorded against the evidence, and the call that was not taken does not count as having asked. A call the
 * provider took and then cut off is not such a wait: a model may have worked on it, so it counts as having asked.
 */
import { createHash } from "node:crypto";
import type pg from "pg";
import { all, one } from "../../db/pool";
import { redact } from "../../core/redact";
import { evidenceClassOfEnv, type EvidenceClass } from "../../core/types";
import { PROVIDER_REFUSED_WHY } from "../../gate/credit-words";
import { effortFor } from "../../roles/effort";
import { RoleRefused, runRole } from "../../roles/harness";
import { ROLE_SPECS, type StrategyBody } from "../../roles/specs";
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
import { costOfReadingFirst, creditBalanceUsd, PROVIDER_SILENT, researchBeingRead, stillToRead, WAKE_EVIDENCE, WAKE_MODEL, WAKE_PROVIDER, WAKE_RESEARCH } from "./strategy-wake";
import type { StrategyInputs } from "./strategy-types";

export type StrategyTrigger = "first" | "owner" | "direction" | "channels" | "new_evidence" | "weekly";

const DAY = 86_400_000;
const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().join("\u0000") === [...b].sort().join("\u0000");
const done = (result: Record<string, unknown>): JobOutcome => ({ kind: "done", result });
/** Dollars to the cent, for a job's own record. */
const money = (usd: number): number => Math.round(usd * 100) / 100;
/** The earlier run of this job ran out of its time (the runner's mark on a job whose lease expired). */
const cutOff = (ctx: JobCtx) => (ctx.job as unknown as { last_error?: string | null }).last_error === "lease expired";
const createdAt = (ctx: JobCtx) => new Date((ctx.job as unknown as { created_at?: Date | string }).created_at ?? ctx.now).getTime();
/**
 * How long a call that got no answer may have lasted and still count as never taken. A refusal, a rate limit, a model
 * the provider does not offer and a host that cannot be reached all come back at once, or within the HTTP client's
 * connect timeout of ten seconds. A call that failed later than three times that had been taken: a model may have been
 * working on it, and a provider may charge for that work although no answer came.
 */
const NOT_TAKEN_WITHIN_MS = 30_000;
/**
 * A run of this role is already on record for this job in which a model may have answered or been charged: an answer,
 * an answer in the wrong form, a timeout, a rejected request, and a call that was cut off after it had been taken. A
 * call the provider did not take (an outage, a rate limit, a refused account) is not one: nobody answered. Waiting
 * and asking again is free only for those, so only those are asked again by the job itself.
 */
const askedBefore = async (c: pg.PoolClient, ctx: JobCtx, role: "cmo" | "planner") =>
  !!(await one(c, `select 1 from ov.role_runs where job_id = $1 and role_id = $2 and (status not in ('unavailable', 'rate_limited') or (status = 'unavailable' and duration_ms >= $3)) limit 1`, [ctx.job.id, role, NOT_TAKEN_WITHIN_MS]));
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
  // New buyer statements alone no longer start a new strategy between reviews (owner instruction, 2026-12-26: stop
  // unnecessary strategy regeneration; D-095). They are taken up at the next review, or when the owner asks.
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
  // Reached only where waiting would not be free: a model may have worked on this job's request (askedBefore).
  if (e.code === "unavailable") return "The model provider gave no answer after a model may have worked on the request.";
  return "The model call failed.";
}

// ---- A strategy attempt that produced nothing --------------------------------------------------------------------

/**
 * How long the one model call of a strategy or campaign-plan job may take: most of the job's lease, the rest being
 * left for reading the records before the call and storing the answer after it. The role's own limit is what a test
 * question gets, which shares the model check's job with others. A real strategy is one call in a job of its own, and
 * a call that is cut off is still charged in full by the provider (D-087: the first real strategy was cut off at 300
 * seconds, stored nothing and cost about $1.81), so the call gets the time its job can hold. Never less than the role's
 * own limit; that limit alone where no lease is on record.
 */
const CALL_SHARE_OF_LEASE = 0.8;
function callSeconds(choices: Awaited<ReturnType<typeof loadChoices>>, role: "cmo" | "planner", now: Date, env: ReturnType<typeof envClass>): number {
  const lease = numOrNull(choices, "jobs.lease_seconds", [], now, env);
  const own = ROLE_SPECS[role].timeLimitSeconds;
  return lease === null ? own : Math.max(own, Math.floor(lease * CALL_SHARE_OF_LEASE));
}

/**
 * How the marketing lead is asked: its instructions and the checks on its answer, the reasoning level, and the time
 * the call gets. An attempt that stored nothing is remembered with this, because it is evidence about that way of
 * asking only: a release that changes any of the three makes a different request.
 */
const askOf = (input: unknown, seconds: number): string => {
  const spec = ROLE_SPECS.cmo;
  return createHash("sha256").update([spec.validatorsVersion, spec.instructions, effortFor(spec, input) ?? "", seconds].join("\n")).digest("hex").slice(0, 8);
};

const problemScope = (hash: string, ask: string) => `strategy:${hash.slice(0, 16)}:${ask}`;

/** One open problem at a time: the latest attempt that stored nothing, under the inputs it was made from and the way it was asked. */
async function recordProblem(c: pg.PoolClient, hash: string, ask: string, summary: string, tried: string[], now: Date): Promise<void> {
  await c.query(`update ov.exceptions set state = 'resolved', resolved_at = $2 where kind = 'strategy' and state = 'open' and scope <> $1`, [problemScope(hash, ask), now]);
  await openException(c, {
    kind: "strategy", scope: problemScope(hash, ask), summary: summary.slice(0, 1000), tried,
    ifNoAnswer: "Nothing was stored and the strategy in force stays as it is. Overvoid does not ask again on the same evidence. It tries again after enough new buyer statements, a new direction from the owner or the review period.",
    smallestFix: "Ask for a fresh strategy on the Strategy screen to try again now.",
  });
}

/**
 * After an attempt that stored nothing, the scheduled job does not ask a model again until something material
 * happened since: enough new buyer statements (strategy.material_new_evidence), a new direction from the owner, or the
 * review period (strategy.review_days). The same request is never sent twice. Returns why the job waits, or null.
 *
 * All of that is about one way of asking. When the request itself has changed since the attempt (another reasoning
 * level, more time for the call, other instructions: askOf), the attempt says nothing about it and the job asks. A
 * record written before the way of asking was kept with it counts as asked another way.
 */
async function waitsAfterProblem(c: pg.PoolClient, r: StrategyRecords, x: { reviewDays: number; materialNewEvidence: number; now: Date; ask: string }): Promise<string | null> {
  const last = await one<{ scope: string; created_at: Date }>(c, `select scope, created_at from ov.exceptions where kind = 'strategy' and state = 'open' order by created_at desc limit 1`);
  if (!last) return null;
  if (last.scope.split(":")[2] !== x.ask) return null;
  if (last.scope === problemScope(r.hash, x.ask)) return "the last attempt on this same evidence stored nothing; waiting for the evidence to change or for a person to ask again";
  const since = new Date(last.created_at).getTime();
  if (x.now.getTime() - since >= x.reviewDays * DAY) return null;
  if (r.arrived.filter((t) => t > since).length >= x.materialNewEvidence) return null;
  if (await one(c, `select 1 from ov.cmo_directions where status = 'active' and created_at > $1 limit 1`, [new Date(since)])) return null;
  return "the last attempt stored nothing; the next one waits for enough new buyer statements, a new direction, the review period or a request for a fresh strategy";
}

// ---- Waiting for a model, or for the provider ------------------------------------------------------------------------

/** The one record both waits share: the dashboard explains this scope, and the model check closes it when a model passes. */
const WAIT_SCOPE = "capability:strategy";

type WaitRecord = Parameters<typeof openException>[1];
/** One open record for the wait. Its words follow what is waited for now, and a change of reason sends no second alert. */
async function waitRecord(c: pg.PoolClient, e: WaitRecord): Promise<void> {
  const r = await openException(c, e);
  if (!r.isNew) await c.query(`update ov.exceptions set summary = $2, if_no_answer = $3, smallest_fix = $4 where id = $1 and (summary, if_no_answer, smallest_fix) is distinct from ($2, $3, $4)`, [r.id, e.summary, e.ifNoAnswer, e.smallestFix]);
}

/**
 * A run that ends without waiting for a model or for the provider closes the wait's record: the call succeeded, or the
 * work is no longer wanted. The record stays while another strategy or campaign-plan job still waits that way, so it
 * is not closed by one job and opened again, with a second alert, by the next.
 *
 * The run's own work is done and stored by then. Closing the record never costs it: if that fails the reason is
 * logged, and the next run of either job closes the record.
 */
const closingWait = (run: (ctx: JobCtx) => Promise<JobOutcome>): Handler => async (ctx) => {
  const out = await run(ctx);
  if (out.kind === "defer" && (out.wake === WAKE_MODEL || out.wake === WAKE_PROVIDER)) return out;
  try {
    await ctx.tx("ov_app", async (c) => {
      const other = await one(c, `select 1 from ov.jobs where class in ('strategy', 'campaign_plan') and id <> $1 and state in ('deferred', 'running') and wake_condition in ($2, $3) limit 1`, [ctx.job.id, WAKE_MODEL, WAKE_PROVIDER]);
      if (!other) await resolveException(c, "capability", WAIT_SCOPE, ctx.now);
    });
  } catch (e) {
    if (e instanceof LeaseLost) throw e;
    ctx.deps.log("strategy_wait_not_closed", { job: ctx.job.id, error: redact(String((e as Error)?.message ?? e)).slice(0, 300) });
  }
  return out;
};

/**
 * No configured model may take this work at its level: the job waits and wakes by itself (never on a weaker model),
 * as production does. Nothing was asked of any model. Everything else continues.
 */
async function waitForModel(ctx: JobCtx, e: RoleRefused, what: "strategy" | "campaign plan"): Promise<JobOutcome> {
  const env = envClass(ctx.deps);
  const wait = await ctx.tx("ov_app", async (c) => {
    await waitRecord(c, {
      kind: "capability", scope: WAIT_SCOPE, summary: `The marketing ${what} waits: ${e.message}`.slice(0, 1000), tried: [ctx.job.id],
      ifNoAnswer: "The strategy and its campaigns wait for a qualified model; discovery, measurement and work other models can take continue.",
      smallestFix: e.code === "no_qualified_model" ? "Add a stronger model under Accounts → AI providers and models, so the private check can approve it for this level of work." : "Configure a model provider; the private model check runs automatically.",
    });
    return num(await loadChoices(c), "scheduler.pulse_interval_seconds", [], ctx.now, env);
  });
  return { kind: "defer", dueAt: new Date(ctx.now.getTime() + wait * 4 * 1000), wake: WAKE_MODEL, reason: e.message };
}

/**
 * Why no answer came, as far as the refusal says. The harness names the reason in its message (src/roles/harness.ts:
 * "<model>: <reason>: <the provider's words>"). `words` is what the provider itself said, with anything that looks like
 * a credential removed: it is shown on the wait's record as the provider's words, never as Overvoid's own statement.
 *
 * `wake` is what ends the wait. A refused account or a provider that cannot be reached stops every model behind it, so
 * only the provider answering does (WAKE_PROVIDER). A fault of the models that were tried (a rate limit, a fault of
 * their own, a model no longer offered) also ends when another model passes the check, as a missing model does
 * (WAKE_MODEL).
 */
function unanswered(e: RoleRefused): { why: string; fix: string; words: string; wake: string } {
  const m = /^[^\n]*?: (rate_limit|server|network|model_not_served|provider_refused): ([\s\S]*)$/.exec(e.message);
  const words = redact(String(m?.[2] ?? "")).replace(/\s+/g, " ").trim().slice(0, 240);
  const passes = "Nothing to do: this usually passes by itself.";
  switch (m?.[1]) {
    case "provider_refused":
      return {
        words, wake: WAKE_PROVIDER,
        why: PROVIDER_REFUSED_WHY,
        fix: "If the account has no credit left, adding credit is the owner's decision, made at the provider and never by Overvoid. If its key is no longer accepted, check the provider under Accounts → AI providers and models. The work then goes on by itself.",
      };
    case "network":
      return { words, wake: WAKE_PROVIDER, why: "It could not be reached.", fix: passes };
    case "rate_limit":
      return { words, wake: WAKE_MODEL, why: "Its rate limit was reached.", fix: passes };
    case "server":
      return { words, wake: WAKE_MODEL, why: "It reported a fault of its own.", fix: passes };
    case "model_not_served":
      return { words, wake: WAKE_MODEL, why: "It does not offer the model chosen for this work at the moment.", fix: "If this lasts, check under Accounts → AI providers and models that the provider still offers the models chosen for this work." };
    default:
      return { words, wake: WAKE_MODEL, why: "", fix: passes };
  }
}

/**
 * The provider did not take the call (RoleRefused "unavailable": an outage, a rate limit, a refused account) and no
 * model may have answered for this job. No answer came, so nothing is recorded against the evidence or the campaign:
 * the job waits and asks again by itself, as often as the wait for a model does. The reason it records is a clause, as
 * every reason of these jobs is: the screens put "It is waiting:" in front of it.
 */
async function waitForProvider(ctx: JobCtx, e: RoleRefused, what: "strategy" | "campaign plan"): Promise<JobOutcome> {
  const env = envClass(ctx.deps);
  const u = unanswered(e);
  const subject = what === "strategy" ? "The marketing strategy" : "A campaign plan";
  const wait = await ctx.tx("ov_app", async (c) => {
    await waitRecord(c, {
      kind: "capability", scope: WAIT_SCOPE, tried: [ctx.job.id],
      summary: [`${subject} waits because the model provider did not answer, and it tries again by itself.`, u.why, u.words ? `The provider's own words: "${u.words}".` : ""].filter(Boolean).join(" ").slice(0, 1000),
      ifNoAnswer: "No answer came, so nothing is stored and nothing is lost. Overvoid asks again by itself until the provider answers. Work that needs no model continues.",
      smallestFix: u.fix,
    });
    return num(await loadChoices(c), "scheduler.pulse_interval_seconds", [], ctx.now, env);
  });
  return { kind: "defer", dueAt: new Date(ctx.now.getTime() + wait * 4 * 1000), wake: u.wake, reason: [PROVIDER_SILENT, u.why, "Overvoid tries again by itself"].filter(Boolean).join(" ") };
}

/** What a scheduled run says while earlier findings have not been tried yet by the re-reading. */
const REREADING = (n: number): string =>
  `${n} earlier ${n === 1 ? "finding is" : "findings are"} still to be read again under the current evidence rule; the strategy is written once that has been tried for ${n === 1 ? "it" : "each of them"}, and a page that cannot be loaded is not waited for`;

/** What a scheduled run says while research already found is still being read. */
const READING = (n: number): string =>
  `${n} ${n === 1 ? "page" : "pages"} the research found ${n === 1 ? "is" : "are"} still being read; the strategy is written once ${n === 1 ? "it has" : "they have"} been read, or one strategy interval after this run was due, whichever comes first`;

/** Job class `strategy` (schedule `strategy`; payload `{trigger: "owner"}` when a person asked). One model call at most. */
export const strategyHandler: Handler = closingWait(async (ctx) => {
  const now = ctx.now;
  // The owner approved a plan, or put back a campaign he had left out: what the plan sets in motion (no model call).
  if (typeof ctx.job.payload?.apply === "string") return applyApproved(ctx, ctx.job.payload.apply);
  const env = envClass(ctx.deps);
  const evidenceClass = evidenceClassOfEnv(ctx.deps.env.name);
  const asked = ctx.job.payload?.trigger === "owner";
  // The provider's prepaid credit, for the one decision below that depends on it (whether found research is read
  // first). The owner's own request never waits, so it does not ask.
  const balanceUsd = asked ? null : await creditBalanceUsd(ctx.deps);
  const pre = await ctx.tx("ov_app", async (c) => {
    const choices = await loadChoices(c);
    const reviewDays = num(choices, "strategy.review_days", [], now, env);
    // Campaigns still being prepared are looked at on every run, so one whose checks stopped is not left behind.
    await followCampaigns(c, now, { asked, reviewDays });
    // One scheduled run at a time: two at once could pay for the same strategy twice. Jobs that fall due together are
    // run together, so this run gives way to another that waits (for a model, for the provider, or for the reading
    // below), to the owner's request being run now, and to an older scheduled run being run now. The oldest of
    // several scheduled runs goes on, so they never all give way to each other.
    const other = asked
      ? null
      : await one<{ state: string }>(
          c,
          `select o.state from ov.jobs o join ov.jobs me on me.id = $1
            where o.class = 'strategy' and o.id <> me.id and not (o.payload ? 'apply')
              and (o.state = 'deferred' or (o.state = 'running' and o.lease_until > $2 and (o.payload->>'trigger' = 'owner' or (o.created_at, o.id) < (me.created_at, me.id))))
            order by (o.state = 'deferred') desc limit 1`,
          [ctx.job.id, now],
        );
    if (other) return { kind: "skip" as const, why: other.state === "deferred" ? "another strategy run is already waiting" : "another strategy run is under way" };
    // Findings kept from public pages under an earlier evidence rule are being read again, and some will be withdrawn.
    // A scheduled run waits for the ones that reading has not tried yet, and wakes by itself (the re-reading makes it
    // due when none is left untried: strategy-wake.ts). Asking now would mean asking about evidence that is about to
    // change, and asking again once it has; finishing instead would leave the strategy to the next scheduled run,
    // hours later. A finding whose page could not be loaded is not waited for: it does not stand until it is read, so
    // it is left out like any finding that does not stand, and it counts as new evidence if it is read later. The
    // owner's own request still runs, on what stands. Like the wait for found research below, this one lasts at most
    // one strategy interval from when the run was created: a finding can be waiting for a reader that no tested model
    // can be yet (a long page needs one tested for demanding reading), and the strategy is then written from what
    // stands.
    const interval = numOrNull(choices, "schedule.cadence_seconds", ["schedule:strategy"], now, env);
    const waitedOut = interval !== null && now.getTime() - createdAt(ctx) >= interval * 1000;
    const untried = asked || waitedOut ? 0 : await stillToRead(c);
    const look = num(choices, "scheduler.pulse_interval_seconds", [], now, env) * 4;
    if (untried > 0) return { kind: "wait" as const, why: REREADING(untried), seconds: look, wake: WAKE_EVIDENCE };
    // Research already found is read first. Pages the searches found for the reader of buyers' own words, which that
    // reader is still going through, are evidence about to arrive: a strategy written now would be due again as soon
    // as they have been read (new evidence makes one due), and each strategy and each campaign plan is a paid call.
    // A scheduled run waits for them for at most one strategy interval from when it was created, then goes on with
    // what has been read. The reader wakes it when the last page is read (strategy-wake.ts). The owner's own request
    // runs at once.
    const reading = asked || interval === null || waitedOut ? 0 : await researchBeingRead(c, now);
    // Reading first saves a second strategy only if the credit pays for both. The reading and the strategy draw on
    // the same prepaid credit, and a reader tested for long pages costs many times the routine one. When what is
    // left would not cover the reading still to do and this run's own calls, the run goes on now, from what has been
    // read: reading on first could leave nothing to write the strategy with. What is read afterwards counts as new
    // evidence, as always. With a balance or a cost that is not on record the run waits as before.
    const cost = reading > 0 && balanceUsd !== null ? await costOfReadingFirst(c, reading, now) : null;
    const ahead = cost && balanceUsd !== null && balanceUsd < cost.readingUsd + cost.ownUsd ? { pages: reading, readingUsd: money(cost.readingUsd), ownUsd: money(cost.ownUsd), balanceUsd: money(balanceUsd) } : null;
    if (reading > 0 && !ahead) return { kind: "wait" as const, why: READING(reading), seconds: look, wake: WAKE_RESEARCH };
    const rereading = await outdatedCount(c);
    const records = await gatherStrategy(c, now, numOrNull(choices, "search.compare_period_days", [], now, env));
    // Going ahead of the reading is for writing a strategy. With no buyer statement standing there is none to write,
    // and the reading is what could bring one: the run waits for it after all.
    if (ahead && !records.qualified) return { kind: "wait" as const, why: READING(reading), seconds: look, wake: WAKE_RESEARCH };
    const seconds = callSeconds(choices, "cmo", now, env);
    const ask = askOf(records.input, seconds);
    const limits = { reviewDays, materialNewEvidence: num(choices, "strategy.material_new_evidence", [], now, env), now, ask };
    return { kind: "go" as const, records, limits, rereading, ahead, seconds, ask, waits: asked ? null : await waitsAfterProblem(c, records, limits), again: cutOff(ctx) || (await askedBefore(c, ctx, "cmo")) };
  });
  if (pre.kind === "skip") return done({ skipped: pre.why });
  // Nothing was asked of any model, nothing is stored and no problem is recorded: this is a wait, not a fault.
  if (pre.kind === "wait") return { kind: "defer", dueAt: new Date(now.getTime() + pre.seconds * 1000), wake: pre.wake, reason: pre.why };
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
    await ctx.tx("ov_app", (c) => recordProblem(c, r.hash, pre.ask, `No new marketing strategy was stored. ${reason}`, tried, now));
    return done({ stored: false, trigger, reason, ...more });
  };
  // One job asks once. A run that was cut off, or that failed after the model answered, does not ask a second time.
  if (pre.again) return nothing(ONCE, [ctx.job.id]);

  let run: Awaited<ReturnType<typeof runRole<"cmo">>>;
  try {
    run = await runRole(ctx.deps, "cmo", r.input, { purpose: "live", jobId: ctx.job.id, usage: ctx.usage, taskKey: `strategy:${r.hash.slice(0, 16)}:${ctx.job.id}`, timeLimitSeconds: pre.seconds });
  } catch (e) {
    if (isNoModel(e)) return waitForModel(ctx, e, "strategy");
    // The provider did not take the call and no model may have worked for this job: a wait, not an attempt.
    if (e instanceof RoleRefused && e.code === "unavailable" && !(await ctx.tx("ov_app", (c) => askedBefore(c, ctx, "cmo")))) return waitForProvider(ctx, e, "strategy");
    // Asked and not answered usefully (wrong form, too late, a rejected request, cut off after it was taken): recorded,
    // never retried by this job.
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
      // Stored as waiting: it sets nothing in motion until the owner approves it (applyApproved; D-103).
      return s;
    });
    if (!stored) return done({ skipped: "a newer strategy was stored while this one was being written", trigger });
    return done({ version: stored.version, waiting: true, trigger, themes: body.themes.length, research: body.research.length, campaigns: body.campaigns.map((k) => k.key), repairs: fixed.repairs, ...(pre.ahead ? { aheadOfReading: pre.ahead } : {}) });
  } catch (e) {
    // The answer is paid for. A fault while storing it is recorded and never answered by asking the model again.
    if (e instanceof LeaseLost) throw e;
    return nothing("The answer could not be stored.", [run.runId], { detail: String((e as Error)?.message ?? e).slice(0, 500) });
  }
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * What the plan in use sets in motion, once the owner has approved it: its needs become tasks, the campaigns he did
 * not leave out are prepared, and its research questions are asked. Run again when he puts back a campaign he had
 * left out: everything here is keyed, so what exists is left as it is. A plan that is not approved, or that a newer
 * approved plan has taken the place of, sets nothing in motion.
 */
async function applyApproved(ctx: JobCtx, id: string): Promise<JobOutcome> {
  if (!UUID_RE.test(id)) return done({ skipped: "not a plan" });
  const out = await ctx.tx("ov_app", async (c) => {
    const s = await one<{ id: string; version: number; body: StrategyBody; inputs: Partial<StrategyInputs> | null; state: string; left_out: string[] | null; decided_by: string | null; decided_at: Date | null; evidence_class: EvidenceClass }>(
      c,
      `select id, version, body, inputs, state, left_out, decided_by, decided_at, evidence_class from ov.strategies where id = $1`,
      [id],
    );
    if (!s) return { skipped: "no such plan" };
    if (s.state !== "approved") return { skipped: `the plan is ${s.state}, so it sets nothing in motion`, version: Number(s.version) };
    const inUse = await one<{ id: string }>(c, `select id from ov.strategies where state = 'approved' order by version desc limit 1`);
    if (inUse?.id !== s.id) return { skipped: "a newer plan is in use", version: Number(s.version) };
    const r = await applyStrategy(
      c,
      { id: s.id, version: Number(s.version), body: s.body },
      { channels: s.inputs?.channels ?? [], evidenceClass: s.evidence_class, leftOut: s.left_out ?? [], decidedBy: s.decided_by, decidedAt: s.decided_at ? new Date(s.decided_at) : null },
      ctx.now,
    );
    return { applied: true, version: Number(s.version), ...r };
  });
  return done(out);
}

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
export const campaignPlanHandler: Handler = closingWait(async (ctx) => {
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
    // What that strategy was given to cite: its sentences are carried over to the planner's own numbering (D-093).
    const cites = s ? { evidence: s.inputs?.evidence ?? [], search: s.inputs?.search ?? [], facts: s.inputs?.facts ?? [] } : null;
    return { seed, records, cites, pulse: num(choices, "scheduler.pulse_interval_seconds", [], now, env), reviewDays: num(choices, "strategy.review_days", [], now, env), seconds: callSeconds(choices, "planner", now, env), again: cutOff(ctx) || (await askedBefore(c, ctx, "planner")) };
  });
  // A proposal that cannot be written or used closes the campaign with the reason on its record, where a person reads
  // it. It is not planned again; a later strategy can propose the theme under a new campaign.
  const refuse = async (reason: string, more: Record<string, unknown> = {}): Promise<JobOutcome> => {
    await ctx.tx("ov_app", async (c) => {
      await closeUnplanned(c, k.id, `Not planned. ${reason}`, now);
      await resolveException(c, "campaign", scope, now);
    });
    return done({ campaign: k.key, planned: false, reason, ...more });
  };
  // The model gave no answer (too late, provider fault) or the answer could not be stored: the campaign stays to be
  // planned, the problem is recorded, and this job does not ask again. The next attempt is the strategy job's to make
  // (followCampaigns): when the owner asks for a fresh strategy, or after the review period.
  const failed = async (reason: string, more: Record<string, unknown> = {}): Promise<JobOutcome> => {
    await ctx.tx("ov_app", (c) =>
      openException(c, {
        kind: "campaign", scope, summary: `The campaign "${k.title}" is not planned yet. ${reason}`.slice(0, 1000), tried: [ctx.job.id],
        ifNoAnswer: `The campaign stays unplanned and is tried again after ${pre.reviewDays} days, or sooner when a fresh strategy is asked for. All other work continues.`,
        smallestFix: "Ask for a fresh strategy on the Strategy screen to plan it again now.",
      }),
    );
    return done({ campaign: k.key, planned: false, retryLater: true, reason, ...more });
  };
  const cannot = !pre.seed?.theme || !pre.seed.audience ? "The theme this campaign came from is not in its strategy." : !pre.records ? "Its product is not one Overvoid markets to buyers." : !pre.records.evidence.length ? "No statement from a prospective buyer stands behind it any more." : !pre.records.product.facts.length ? "Its product has no verified fact, so nothing true could be said about it." : null;
  if (cannot) return refuse(cannot);
  // One job asks once. A run that was cut off, or that failed after the model answered, does not ask a second time.
  if (pre.again) return failed(ONCE);
  const records = pre.records!;
  const forms = plannerForms(ctx.deps);
  const input = plannerInput(now, k, pre.seed!.theme!, pre.seed!.audience!, pre.seed!.positioning, records, forms, pre.cites);
  let run: Awaited<ReturnType<typeof runRole<"planner">>>;
  try {
    run = await runRole(ctx.deps, "planner", input, { purpose: "live", jobId: ctx.job.id, usage: ctx.usage, taskKey: `campaign:${k.id}`, timeLimitSeconds: pre.seconds });
  } catch (e) {
    if (isNoModel(e)) return waitForModel(ctx, e, "campaign plan");
    // The provider did not take the call and no model may have worked for this job: a wait, not an attempt.
    if (e instanceof RoleRefused && e.code === "unavailable" && !(await ctx.tx("ov_app", (c) => askedBefore(c, ctx, "planner")))) return waitForProvider(ctx, e, "campaign plan");
    if (e instanceof RoleRefused) return failed(failureInWords(e, "a campaign proposal"), { detail: e.message.slice(0, 500), code: e.code });
    throw e;
  }
  try {
    const fixed = repairProposal(run.output, input);
    if (!fixed.proposal) return await refuse(fixed.refused ?? "The proposal could not be used.", { recruitment: fixed.recruitment, repairs: fixed.repairs });
    const proposal = fixed.proposal;
    const out = await ctx.tx("ov_app", async (c) => {
      const o = await storeCampaignPlan(c, k, { proposal, records, forms, blocked: fixed.blocked, repairs: fixed.repairs, roleRunId: run.runId, checkAfterSeconds: pre.pulse * 4, reason: input.seed.whyNow }, now);
      if (o.stored) await resolveException(c, "campaign", scope, now);
      return o;
    });
    if (!out.stored) return done({ campaign: k.key, skipped: "the campaign was decided or planned while this plan was being written" });
    return done({ campaign: k.key, planned: true, pieces: out.pieces, blocked: out.blocked, tasks: out.tasks, ready: out.ready, repairs: fixed.repairs });
  } catch (e) {
    // The answer is paid for. A fault while storing it is recorded and never answered by asking the model again.
    if (e instanceof LeaseLost) throw e;
    return failed("The proposal could not be stored.", { detail: String((e as Error)?.message ?? e).slice(0, 500) });
  }
});
