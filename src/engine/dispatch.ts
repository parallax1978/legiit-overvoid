/**
 * Outbox dispatch. Every rule is evaluated on the actual action at dispatch and at every retry.
 * One transaction claims the action (and consumes any spend approval); then exactly one provider call;
 * then the external id is stored. An unknown outcome goes to `uncertain` and reconciliation, never a resend.
 */
import type pg from "pg";
import type { Handler, JobCtx } from "./runner";
import { envClass } from "./deps";
import { workAwaitsEvidence } from "./evidence-rule";
import { all, one } from "../db/pool";
import { prepareAgain } from "./pipeline/live-state";
import { evaluatePolicy, type DispatchFacts, type PolicyResult } from "../core/policy/engine";
import { evaluateSellerRule, providerRequestSurfaces, type GateResult, type RenderedDestination, type SellerRuleSubject } from "../core/policy/seller-rule";
import { firstPartySellerBasis, namedSellerStatus } from "./seller-status";
import { scopeFor, type ControlState } from "../core/policy/approvals";
import type { RequirementKind } from "../core/types";
import { policyActionFor, type ActionRow } from "./action-model";
import { holdForReview, loadDecisions, rolesLookup } from "./decisions";
import { loadChoices, num, numOrNull } from "./choices";
import { launchGuarantee } from "./pipeline/paid";
import { enqueue, stopMark } from "./jobs";
import { nextStep } from "../core/recovery";
import { redact } from "../core/redact";
import { requireChoice, NoOperatingChoice, type ChoiceKey } from "../core/operating-choices";
import { openException } from "./exceptions";
import { excludedBrandHits, exclusionHits, parseExclusions } from "../core/policy/exclusions";
import { BULK_EMAIL_KINDS } from "./pipeline/contacts-sync";
import { offerDefects } from "../families/claims";
import { RENDER_OPERATION, renderDestinations } from "./pipeline/ops";
import { outgoingText, recordedItems, requestedItemIssues } from "./requested-items";
import { clearAtDispatch, clearanceState, isNoModel, type ClearanceState } from "./clearance";
import { WRITING_TEST } from "../roles/writing-test";
import { blockPage, contentVerdict, existingContentOf, readContent, withContentBlock } from "./content-clearance";

const OUTREACH_KINDS = new Set(["cold_outreach", "follow_up", "newsletter", "return_campaign"]);
/** Kinds of new work an opportunity's window applies to at send time (follow-ups are timed by their sequence). */
const WINDOWED_KINDS = new Set(["original", "newsletter", "return_campaign", "cold_outreach"]);
const DAY_MS = 24 * 3600_000;
/** Unsent states that will never go: work in them neither counts toward a catch-up nor is caught up. */
const NOT_GOING = ["voided", "retired", "declined", "skipped", "expired", "failed"];

export const dispatchHandler: Handler = async (ctx) => {
  const { deps } = ctx;
  const actionId = String(ctx.job.payload.actionId);
  const now = deps.clock.now();
  const env = envClass(deps);

  // Preflight: a linked send re-renders its destinations once it is due, so a page that changed after planning (a
  // redirect to the seller sign-up path, an emptied category) is caught before the link goes out, at every attempt.
  // Only where the page renderer is registered: without it nothing renders destinations (the sweep included). A render
  // that fails fails this attempt, which is retried by the job's recorded retry choices; nothing is sent meanwhile.
  const renderer = !!deps.providers.op(RENDER_OPERATION)?.adapter.read;
  if (renderer) {
    const stale = await ctx.tx("ov_app", async (c) => {
      const a = await one<ActionRow>(c, `select * from ov.actions where id = $1`, [actionId]);
      if (!a || !["eligible", "scheduled", "deferred"].includes(a.state)) return [];
      if (ctx.job.payload.seq !== undefined && Number(ctx.job.payload.seq) !== a.dispatch_seq) return [];
      if (a.wake_at && new Date(a.wake_at).getTime() > now.getTime()) return [];
      return destinationsToCheck(c, a);
    });
    if (stale.length) await renderDestinations(ctx, stale);
  }

  // Preflight: the seller-rule classifier's and the reviewer's clearance of the message exactly as it now goes out
  // (D-044). A clearance of the current surface under still-valid certificates is reused with no model call; a message
  // changed after review, or a revoked classifier or reviewer qualification, gets both checks again on exactly what is
  // sent, at the first attempt and at every retry. A version that a recruitment verdict blocked, or whose writer is no
  // longer qualified, needs no new clearance: phase 1 retires it or writes it again. With no qualified model only this
  // action waits; an outage fails this attempt, which the job's recorded retry choices retry; nothing is sent meanwhile.
  const pending = await ctx.tx("ov_app", async (c) => {
    const a = await one<ActionRow>(c, `select * from ov.actions where id = $1`, [actionId]);
    if (!a || !["eligible", "scheduled", "deferred"].includes(a.state)) return null;
    if (ctx.job.payload.seq !== undefined && Number(ctx.job.payload.seq) !== a.dispatch_seq) return null;
    if (a.wake_at && new Date(a.wake_at).getTime() > now.getTime()) return null;
    const st = await clearanceState(c, a);
    if (!st || st.recruits || st.reviewFailed || st.revokedWriters.length) return null;
    // The existing content the work rests on is read again where it changed, or its reading's certificate was revoked
    // (content-clearance.ts): a refresh of a page that now recruits is never sent.
    const page = await existingContentFor(c, a);
    const unread = page && (await contentVerdict(c, page)).kind === "unread" ? page : null;
    return st.cleared && !unread ? null : { a, st, unread };
  });
  if (pending) {
    try {
      if (pending.unread) await readContent(ctx, pending.unread);
      if (!pending.st.cleared) await clearAtDispatch(ctx, pending.a, pending.st);
    } catch (e) {
      if (!isNoModel(e)) throw e;
      const waited = await ctx.tx("ov_app", async (c) => {
        const wake = await nextCheck(c, now, env);
        const r = await c.query(`update ov.actions set state = 'deferred', dispatch_seq = dispatch_seq + 1, wake_at = $2, state_reason = $3 where id = $1 and state in ('eligible', 'scheduled', 'deferred') and dispatch_seq = $4`, [pending.a.id, wake, `model_clearance: ${e.message}`.slice(0, 1000), pending.a.dispatch_seq]);
        if ((r.rowCount ?? 0) > 0) {
          await openException(c, {
            kind: "capability", scope: `capability:${e.code}`, summary: `A send waits for its model checks: ${e.message}`, tried: [pending.a.id],
            ifNoAnswer: "Only sends whose message needs checking again wait; everything else continues.",
            smallestFix: "Add a model for this check under Accounts → AI providers and models, then start the test there.",
          });
        }
        return (r.rowCount ?? 0) > 0;
      });
      return { kind: "done", result: { stop: waited ? "waits for a qualified model" : "stale dispatch job" } };
    }
  }

  // Phase 1: evaluate and claim, fenced on this run's lease.
  const phase1 = await ctx.tx("ov_app", async (c) => {
    const a = await one<ActionRow>(c, `select * from ov.actions where id = $1 for update`, [actionId]);
    if (!a) return { stop: "missing" as const };
    if (!["eligible", "scheduled", "deferred", "dispatching"].includes(a.state)) return { stop: `state ${a.state}` as const };
    if (a.state === "dispatching") {
      if (a.job_key !== ctx.job.key) return { stop: "in flight under another job" as const };
      // This job claimed the action before and was interrupted: it may have called the provider. Never resend.
      await c.query(`update ov.actions set state = 'uncertain', state_reason = 'run interrupted after claim' where id = $1`, [a.id]);
      await enqueue(c, { key: `reconcile:${a.id}:${a.attempts}`, class: "reconcile", payload: { actionId: a.id, channel: a.channel, accountId: a.account_id, ...stopMark(a) }, dueAt: now, fairnessKey: `reconcile:${a.channel}` });
      return { stop: "reconciling" as const };
    }
    if (ctx.job.payload.seq !== undefined && Number(ctx.job.payload.seq) !== a.dispatch_seq) return { stop: "stale dispatch job" as const };
    if (a.wake_at && new Date(a.wake_at).getTime() > now.getTime()) return { stop: "not yet due" as const };
    await c.query(`update ov.actions set dispatch_seq = dispatch_seq + 1 where id = $1`, [a.id]);
    // Work whose window closed while it waited (an outage, a deferral, a retry) is never sent late: it is retired with
    // its reason. Nothing that waits or waited for a person is touched here (review expiry handles those).
    const closed = await windowClosed(c, a, now);
    if (closed) {
      await c.query(`update ov.actions set state = 'retired', state_reason = $2 where id = $1`, [a.id, closed]);
      return { stop: "window closed" as const };
    }
    // What was kept from a public page under an earlier evidence rule is read again before anything made from it is
    // sent (evidence-rule.ts). This send waits for that reading; nothing else does.
    if (await workAwaitsEvidence(c, a.work_order_id)) {
      await c.query(`update ov.actions set state = 'deferred', wake_at = $2, state_reason = $3 where id = $1`, [a.id, await nextCheck(c, now, env), "evidence: its source page is being read again under the current evidence rule"]);
      return { stop: "evidence being read again" as const };
    }
    // A coupon that expired after this copy was written is removed before sending: the action is voided and its work
    // order written again (writers never receive an expired coupon, and the offer check repairs one stated anyway).
    const expired = await expiredOffersIn(c, a, now);
    if (expired.length) return rewrite(c, a, `coupon offer expired before sending: ${expired.join(", ")}`, now);
    // A fact the copy rests on that took a new value after the copy was written (a moved start, a changed claim) is
    // never sent as it stood: the action is voided and its work order written again from the current value.
    const changed = await factsChangedSince(c, a);
    if (changed.length) {
      // An event that moved (start or page) has a new schedule of milestones made from its new record: the old
      // invitation is retired, never sent late or twice. Any other change is written again from the current value.
      const moved = await eventMoved(c, a, changed);
      if (moved) return retireForMovedEvent(c, a, moved, now);
      return rewrite(c, a, `fact changed after this copy was written: ${changed.join(", ")}`, now);
    }
    // The pages were rendered by the preflight above, after this attempt fell due; one not rendered since (another
    // run's render, a concurrent change of the link) stops this attempt, and the next one renders it first.
    if (renderer && (await destinationsToCheck(c, a)).length) return { stop: "destination not rendered for this attempt" as const };
    // The model checks on the message as it goes out now (D-044). A recruitment verdict on any surface of the version
    // retires it through the send gate below and is never lifted. Otherwise: a strategist, writer, localiser or
    // designer whose certificate was revoked means the copy is written again by a qualified model; a review that fails
    // the message as it now goes out means it is written again, and production blocks it if the failure remains.
    const clearance = await clearanceState(c, a);
    if (clearance && !clearance.recruits && clearance.revokedWriters.length) return rewrite(c, a, `model_certificate: the copy was written under a certificate no longer valid (${clearance.revokedWriters.join(", ")}); it is written again by a qualified model`, now);
    if (clearance && !clearance.recruits && clearance.reviewFailed) return rewrite(c, a, `review: the message as it now goes out failed independent review (${clearance.reviewFailed.defects.map((d) => `${d.code}: ${d.detail}`).join("; ") || "no defect given"}); it is written again`, now);
    const choices = await loadChoices(c);
    const controls = await loadControls(c);
    const { facts, gate } = await gatherFacts(c, ctx, a, choices, clearance);
    // A held reply is known by its action, its asset and its asset version: whichever an item records it was made
    // from, it cannot leave as a post or on another channel.
    const heldDrafts = new Set(
      (await all(c, `select unnest(array[x.id::text, av.asset_id::text, x.asset_version_id::text]) as id from ov.actions x left join ov.asset_versions av on av.id = x.asset_version_id where x.state = 'pending_review' and (x.kind in ('reply', 'requested_item') or x.conversation_id is not null)`))
        .map((r) => r.id)
        .filter(Boolean),
    );
    const openHandles = new Set((await all(c, `select lower(handle) as h from ov.conversations where state = 'open' and handle is not null and channel = $1`, [a.channel])).map((r) => r.h));
    // The action as it stands now, with the recorded sender identity rule C reads (policyActionFor): rule C's binding
    // is recomputed from the actual outgoing message at every attempt, so a change anywhere in it voids an approval.
    const pa = await policyActionFor(c, a);
    const policy = evaluatePolicy({
      action: pa,
      ctx: { openConversationHandles: openHandles, heldReplyDraftIds: heldDrafts },
      controls,
      persistedRequirements: a.requirement_kinds as RequirementKind[],
      decisions: await loadDecisions(c, a.decision_item_id, pa.pitch || pa.proposesChris ? scopeFor("rule_c", pa).pitchHash : null),
      currentRoles: await rolesLookup(c),
      facts,
      classifier: { proposesChris: a.payload?.classifier?.proposesChris, commitsMoney: a.payload?.classifier?.commitsMoney },
    });
    await c.query(`update ov.actions set last_policy = $2 where id = $1`, [a.id, policy]);
    const rate = await rateCheck(c, a, choices, now, env);
    return applyVerdict(c, ctx, a, policy, gate, rate, choices);
  });
  if ("stop" in phase1) return { kind: "done", result: { stop: phase1.stop } };

  // Phase 2: exactly one provider call.
  const a = phase1.action;
  const reg = deps.providers.op(a.operation);
  if (!reg) {
    await ctx.tx("ov_app", (c) => c.query(`update ov.actions set state = 'retired', state_reason = 'operation not implemented' where id = $1`, [a.id]));
    return { kind: "done", result: { retired: "no adapter" } };
  }
  // An issue goes only to its chosen contacts still eligible now: an address suppressed since it was produced (an
  // opt-out or complaint from any channel) is dropped here, and an issue left with nobody is not sent.
  // The send carries exactly what every approval scope was computed from: the action's own recipients and live
  // target (the columns the requirements hash), never the copy taken into the request when the draft was made.
  let request = bindToScope(a.payload?.request ?? {}, a);
  let dropped = 0;
  if (BULK_EMAIL_KINDS.has(a.kind) && Array.isArray(a.payload?.members)) {
    const members = a.payload.members as Array<{ contactId: string; address: string }>;
    const gone = new Set((await deps.db.tx("ov_app", (c) => all(c, `select address from ov_contacts.suppressions where address = any($1)`, [members.map((m) => m.address.toLowerCase())]))).map((r) => String(r.address)));
    // A seller-only issue goes only to members the first-party record still shows as verified existing sellers. Members
    // carry the email provider's contact id, so they are matched to Overvoid's contact records by address.
    const sellers = a.payload?.seller?.targeting?.sellerOnly
      ? new Set((await deps.db.tx("ov_app", (c) => all(c, `select lower(email) as address, status_basis from ov_contacts.contacts where lower(email) = any($1) and seller_status = 'verified_existing_seller'`, [members.map((m) => m.address.toLowerCase())]))).filter((r) => firstPartySellerBasis(r.status_basis?.seller?.source)).map((r) => String(r.address)))
      : null;
    const keep = members.filter((m) => !gone.has(m.address.toLowerCase()) && (!sellers || sellers.has(m.address.toLowerCase())));
    dropped = members.length - keep.length;
    if (!keep.length) {
      await ctx.tx("ov_app", (c) => c.query(`update ov.actions set state = 'retired', state_reason = $2 where id = $1 and state = 'dispatching'`, [a.id, sellers ? "no chosen recipient is still eligible: suppressed, or no longer a verified existing seller in the first-party record" : "every chosen recipient was suppressed before sending"]));
      return { kind: "done", result: { retired: "no eligible recipient at send time" } };
    }
    if (dropped) request = { ...request, contactIds: keep.map((m) => m.contactId) };
  }
  ctx.usage.providerCalls++;
  const acct = await deps.db.tx("ov_app", (c) => one(c, `select external_id from ov.accounts where id = $1`, [a.account_id]));
  // Rendered files are private until here: the ones this message carries become public now, because the provider fetches
  // them by address. A file that cannot be published means nothing was sent, so this is an ordinary retry.
  const unpublished = await Promise.resolve(deps.media?.store?.publishIn?.(request)).then(() => null, (e: unknown) => redact(e instanceof Error ? e.message : String(e)));
  const raw = unpublished !== null ? { outcome: "failed" as const, failure: { class: "transient" as const, message: `media: ${unpublished}` } } : await reg.adapter.execute(deps.providerCtx, { operation: a.operation, accountId: a.account_id ?? "", externalAccountId: acct?.external_id ?? "", actionKey: a.action_key, payload: request });
  // What a provider said is stored and shown only with credentials removed, whichever adapter reported it.
  const result: typeof raw = raw.outcome === "failed" ? { ...raw, failure: { ...raw.failure, message: redact(raw.failure.message) } } : raw.outcome === "unknown" ? { ...raw, reason: redact(raw.reason) } : raw;

  // Phase 3: record the outcome.
  return ctx.tx("ov_app", async (c) => {
    const choices = await loadChoices(c);
    const probeMin = numOrNull(choices, "reconcile.probe_after_minutes", [`channel:${a.channel}`], now, env) ?? 0;
    const probeAt = new Date(deps.clock.now().getTime() + probeMin * 60_000);
    if (result.outcome === "submitted") {
      await c.query(`update ov.actions set state = 'submitted', external_id = $2, public_url = $3, submitted_at = $4 where id = $1`, [a.id, result.externalId, result.publicUrl ?? null, deps.clock.now()]);
      await c.query(`insert into ov.receipts (action_id, kind, evidence, external_id, evidence_class) values ($1, 'submitted', $2, $3, $4)`, [a.id, { publicUrl: result.publicUrl ?? null, ...(dropped ? { droppedAtSend: dropped } : {}) }, result.externalId, a.evidence_class]);
      await enqueue(c, { key: `reconcile:${a.id}:${a.attempts}`, class: "reconcile", payload: { actionId: a.id, channel: a.channel, accountId: a.account_id, ...stopMark(a) }, dueAt: probeAt, fairnessKey: `reconcile:${a.channel}` });
      return { kind: "done", result: { submitted: result.externalId } };
    }
    if (result.outcome === "unknown") {
      await c.query(`update ov.actions set state = 'uncertain', state_reason = $2 where id = $1`, [a.id, result.reason]);
      await enqueue(c, { key: `reconcile:${a.id}:${a.attempts}`, class: "reconcile", payload: { actionId: a.id, channel: a.channel, accountId: a.account_id, ...stopMark(a) }, dueAt: probeAt, fairnessKey: `reconcile:${a.channel}` });
      return { kind: "done", result: { uncertain: result.reason } };
    }
    const f = result.failure;
    const max = numOrNull(choices, "jobs.max_attempts", ["job_class:dispatch"], now, env);
    const base = num(choices, "jobs.retry_base_seconds", ["job_class:dispatch"], now, env);
    const cap = num(choices, "jobs.retry_cap_seconds", ["job_class:dispatch"], now, env);
    const step = nextStep(f, { attempt: a.attempts, sideEffect: true, deadlinePassed: !!a.payload?.deadline && new Date(a.payload.deadline) < now, baseSeconds: base, capSeconds: cap, random: deps.random, repairsTried: Number(a.payload?.repairsTried ?? 0), lastRepairMadeProgress: null, alternativeAvailable: false });
    await c.query(`insert into ov.receipts (action_id, kind, evidence, evidence_class) values ($1, 'failed', $2, $3)`, [a.id, { class: f.class, status: f.status ?? null, message: f.message }, a.evidence_class]);
    // A change to a published asset refused because the live asset moved on since approval: that approval is void.
    // The change is prepared again against the current state and returns for review once; nothing was written.
    if (a.kind === "modify_published" && f.class === "policy_denial" && f.liveStateHash) {
      await prepareAgain(c, { actionId: a.id, workOrderId: a.work_order_id, stateHash: f.liveStateHash, before: null, voidFrom: ["dispatching"] }, now);
      return { kind: "done", result: { preparedAgain: a.id } };
    }
    // An import refused because it would cross the provider's plan tier never ran: it is retired and reported once,
    // and never offered for approval (plan changes are Chris's, outside Overvoid; OD-26).
    if (a.kind === "internal" && f.class === "plan_limit") {
      await c.query(`update ov.actions set state = 'retired', state_reason = $2 where id = $1`, [a.id, `plan_limit: ${f.message}`.slice(0, 500)]);
      await openException(c, { kind: "plan_limit", scope: `operation:${a.operation}:${a.account_id ?? "*"}`, summary: `Blocked before it ran: ${f.message}`, tried: [a.operation], ifNoAnswer: "The blocked import stays blocked; all other work continues. Plan changes are yours, outside Overvoid.", smallestFix: null });
      return { kind: "done", result: { blocked: "plan_limit" } };
    }
    switch (step.kind) {
      case "retry":
        if (max !== null && a.attempts >= max) {
          await c.query(`update ov.actions set state = 'failed', state_reason = $2 where id = $1`, [a.id, `attempt limit: ${f.message}`]);
          return { kind: "done", result: { failed: f.class } };
        }
        await c.query(`update ov.actions set state = 'scheduled', wake_at = $2, state_reason = $3 where id = $1`, [a.id, new Date(now.getTime() + step.afterSeconds * 1000), step.reason]);
        return { kind: "done", result: { retryIn: step.afterSeconds } };
      case "degrade_channel":
        await c.query(`insert into ov.capability_status (operation, account_id, status, last_check_at, fix) values ($1, $2, 'degraded', $3, $4) on conflict (operation, account_id) do update set status = 'degraded', last_check_at = $3, fix = $4`, [a.operation, a.account_id ?? "*", now, step.exception]);
        await c.query(`update ov.actions set state = 'deferred', wake_at = $2, state_reason = $3 where id = $1`, [a.id, await nextCheck(c, now, env), step.reason]);
        await openException(c, { kind: "connection", scope: `account:${a.account_id}`, summary: `${a.channel} connection needs attention: ${f.message}`, tried: [a.operation], ifNoAnswer: "This account stays paused; every other channel keeps running.", smallestFix: step.exception });
        return { kind: "done", result: { degraded: a.account_id } };
      case "defer":
        await c.query(`update ov.actions set state = 'deferred', wake_at = $2, state_reason = $3 where id = $1`, [a.id, await nextCheck(c, now, env), step.reason]);
        if (step.exception) await openException(c, { kind: step.wake, scope: `provider:${reg.adapter.id}`, summary: step.exception, tried: [a.operation], ifNoAnswer: "Affected jobs wait; everything else continues.", smallestFix: null });
        return { kind: "done", result: { deferred: step.wake } };
      default:
        await c.query(`update ov.actions set state = 'retired', state_reason = $2 where id = $1`, [a.id, `${f.class}: ${f.message}`.slice(0, 500)]);
        return { kind: "done", result: { retired: f.class } };
    }
  });
};

/**
 * Out of attempts before the action was claimed (a failed page render, a database fault): nothing was sent, so the
 * action is evaluated afresh once the class's recorded retry cap has passed, under a new sequence number the sweep can
 * queue. With no recorded cap it stays as it is, and replaying the dead job from the dead-letter list resumes it.
 */
dispatchHandler.onDead = async (c, job, error, now, env) => {
  const a = await one(c, `select id, state, dispatch_seq from ov.actions where id = $1 for update`, [String(job.payload.actionId)]);
  if (!a || !["eligible", "scheduled", "deferred"].includes(a.state)) return;
  if (job.payload.seq !== undefined && Number(job.payload.seq) !== a.dispatch_seq) return;
  const cap = numOrNull(await loadChoices(c), "jobs.retry_cap_seconds", ["job_class:dispatch"], now, env);
  if (cap === null) return;
  await c.query(`update ov.actions set state = 'deferred', dispatch_seq = dispatch_seq + 1, wake_at = $2, state_reason = $3 where id = $1`, [a.id, new Date(now.getTime() + cap * 1000), `dispatch failed before sending: ${error.slice(0, 300)}`]);
};

/**
 * The action's linked destinations not checked since it last became due (its wake time: scheduled, released from
 * review, or retried). A destination the directory does not hold is left to the send gate, which treats it as failing.
 */
async function destinationsToCheck(c: pg.PoolClient, a: ActionRow): Promise<string[]> {
  const urls: string[] = Array.isArray(a.payload?.destinations) ? a.payload.destinations : [];
  if (!urls.length) return [];
  const since = new Date(a.wake_at ?? a.created_at ?? 0);
  return (await all(c, `select url from ov.destinations where url = any($1) and (last_checked_at is null or last_checked_at < $2)`, [urls, since])).map((r) => String(r.url));
}

/** The existing content an action's work was made from (its opportunity's page, video or episode), or null. */
async function existingContentFor(c: pg.PoolClient, a: ActionRow) {
  if (!a.work_order_id) return null;
  const r = await one(c, `select o.meta, w.meta->'before' as before from ov.work_orders w join ov.opportunities o on o.id = w.opportunity_id where w.id = $1`, [a.work_order_id]);
  return r ? existingContentOf(c, { ...r.meta, ...(r.before ? { before: r.before } : {}) }) : null;
}

async function loadControls(c: pg.PoolClient): Promise<ControlState> {
  const rows = await all(c, `select control, enabled from ov.review_controls`);
  const m = Object.fromEntries(rows.map((r) => [r.control, r.enabled]));
  // A missing row reads as on: the controls never lapse. The approve-before-publishing option is the owner's to turn
  // on; where its row is missing it is off.
  return { review_a: m.review_a !== false, review_b: m.review_b !== false, review_o: m.review_o === true };
}

async function nextCheck(c: pg.PoolClient, now: Date, env: "production" | "other"): Promise<Date> {
  const choices = await loadChoices(c);
  const s = num(choices, "scheduler.pulse_interval_seconds", [], now, env);
  return new Date(now.getTime() + s * 1000);
}

type Phase1 = { stop: string } | { action: ActionRow };

const satisfiedIn = (p: PolicyResult): ReadonlySet<RequirementKind> => new Set(p.requirements.filter((r) => r.state === "satisfied").map((r) => r.kind));

type Rate = { ok: true } | { ok: false; until: Date; why: string } | { ok: false; retire: string };

async function applyVerdict(c: pg.PoolClient, ctx: JobCtx, a: ActionRow, p: PolicyResult, gate: GateResult | null, rate: Rate, choices: Awaited<ReturnType<typeof loadChoices>>): Promise<Phase1> {
  const now = ctx.now;
  const env = envClass(ctx.deps);
  const reason = (xs: { code: string; detail: string }[]) => xs.map((x) => `${x.code}: ${x.detail}`).join("; ").slice(0, 1000);
  switch (p.verdict) {
    case "refuse":
      await c.query(`update ov.actions set state = 'retired', state_reason = $2 where id = $1`, [a.id, reason(p.refusals)]);
      if (a.decision_item_id) await c.query(`update ov.decision_items set state = 'expired', resolved_at = $2 where id = $1 and state = 'waiting'`, [a.decision_item_id, now]);
      if (p.refusals.some((r) => r.code === "would_upgrade_plan")) await openException(c, { kind: "plan_limit", scope: `operation:${a.operation}`, summary: reason(p.refusals), tried: [], ifNoAnswer: "The blocked action stays blocked; all other work continues. Plan changes are yours, outside Overvoid.", smallestFix: null });
      return { stop: "refused" };
    case "skip":
      await c.query(`update ov.actions set state = 'skipped', state_reason = $2 where id = $1`, [a.id, reason(p.refusals)]);
      return { stop: "skipped" };
    case "reject":
      await c.query(`update ov.actions set state = 'declined', state_reason = 'rejected' where id = $1`, [a.id]);
      return { stop: "declined" };
    case "defer":
    case "block": {
      const wake = await nextCheck(c, now, env);
      await c.query(`update ov.actions set state = 'deferred', wake_at = $2, state_reason = $3 where id = $1`, [a.id, wake, reason([...p.deferrals, ...p.blocks])]);
      // Review requirements are requested even while the action is blocked for another reason.
      const open = p.requirements.filter((r) => r.state !== "satisfied").map((r) => r.kind);
      if (open.length && p.verdict === "block") await requestReview(c, a, open, satisfiedIn(p), now, choices, env, wake);
      return { stop: p.verdict };
    }
    case "hold": {
      const open = p.requirements.filter((r) => r.state !== "satisfied").map((r) => r.kind);
      await requestReview(c, a, [...new Set([...open, ...p.requirementKinds])], satisfiedIn(p), now, choices, env, null);
      return { stop: "held" };
    }
    case "allow": {
      if (!rate.ok && "retire" in rate) {
        await c.query(`update ov.actions set state = 'retired', state_reason = $2 where id = $1`, [a.id, rate.retire]);
        return { stop: "caught up" };
      }
      if (!rate.ok) {
        await c.query(`update ov.actions set state = 'deferred', wake_at = $2, state_reason = $3 where id = $1`, [a.id, rate.until, rate.why]);
        return { stop: "rate" };
      }
      if (a.kind === "paid_launch") {
        const purchase = p.requirements.find((r) => r.kind === "purchase");
        if (!purchase?.decisionId || !a.payload?.proposalVersionId) {
          await c.query(`update ov.actions set state = 'retired', state_reason = 'launch without a purchase approval' where id = $1`, [a.id]);
          return { stop: "refused" };
        }
        // The approval is used up in the same transaction that records the launch: at most one launch.
        const ins = await c.query(`insert into ov.spend_reservations (proposal_version_id, decision_id, launch_action_id) values ($1, $2, $3) on conflict do nothing`, [a.payload.proposalVersionId, purchase.decisionId, a.id]);
        if ((ins.rowCount ?? 0) === 0) {
          await c.query(`update ov.actions set state = 'retired', state_reason = 'approval already used' where id = $1`, [a.id]);
          return { stop: "refused" };
        }
      }
      const upd = await one<ActionRow>(c, `update ov.actions set state = 'dispatching', job_key = $2, attempts = attempts + 1, send_gate_id = coalesce($3, send_gate_id), wake_at = null where id = $1 returning *`, [a.id, ctx.job.key, gate?.passed ? (gate as any).id : null]);
      return { action: upd! };
    }
  }
}

async function requestReview(c: pg.PoolClient, a: ActionRow, kinds: RequirementKind[], satisfiedNow: ReadonlySet<RequirementKind>, now: Date, choices: Awaited<ReturnType<typeof loadChoices>>, env: "production" | "other", _wake: Date | null) {
  const hours = numOrNull(choices, "review.draft_expiry_hours", [`channel:${a.channel}`], now, env);
  const expires = hours === null ? null : new Date(now.getTime() + hours * 3600_000);
  if (a.decision_item_id) {
    const item = await one(c, `select state from ov.decision_items where id = $1`, [a.decision_item_id]);
    if (item?.state === "approved") {
      // The approval no longer matches (scope changed or authority lost): the item returns to the list once.
      const waiting = await one(c, `select id from ov.decision_items where item_key = (select item_key from ov.decision_items where id = $1) and state = 'waiting'`, [a.decision_item_id]);
      if (!waiting) await c.query(`update ov.decision_items set state = 'waiting', request_count = request_count + 1, resolved_at = null where id = $1`, [a.decision_item_id]);
    }
  }
  await holdForReview(c, a, kinds, now, expires);
  // What the recheck found unsatisfied is open again, even where its scope is unchanged: an approval whose decider has
  // since lost the authority (a removed role, a deactivated user) no longer counts, and the entry must show it as
  // waiting so that someone with the authority can decide it.
  const unsatisfied = kinds.filter((k) => !satisfiedNow.has(k));
  if (unsatisfied.length) await c.query(`update ov.action_requirements set state = 'open', decision_id = null, updated_at = $3 where action_id = $1 and kind = any($2::text[]) and state <> 'open'`, [a.id, unsatisfied, now]);
}

/**
 * The recorded daily ceiling a kind of new work counts against on its own account (OD-02: a ceiling, never a target).
 * The same records selection reads (select.ts capacityOf). Null where the kind has none or none is recorded; the
 * policy check refuses work whose required choice is missing (produce.ts requiredChoicesFor).
 */
function dailyCeiling(a: ActionRow, choices: Awaited<ReturnType<typeof loadChoices>>, now: Date, env: "production" | "other"): { key: ChoiceKey; ceiling: number } | null {
  if (!a.account_id) return null;
  const key: ChoiceKey | null = a.kind === "original" ? "posting.max_per_day" : a.kind === "cold_outreach" ? "outreach.max_new_per_day" : null;
  if (!key) return null;
  const ceiling = numOrNull(choices, key, key === "posting.max_per_day" ? [`account:${a.account_id}`, `channel:${a.channel}`] : [`account:${a.account_id}`], now, env);
  return ceiling === null ? null : { key, ceiling };
}

/**
 * The window an action was made for, when it closed before the action could be sent: the work order's own closing
 * time (an event milestone), or the opportunity's deadline for work planned to go before it. Work planned from the
 * start for after its opportunity's deadline keeps the time production gave it. Never for work that waits or waited
 * for a person.
 */
async function windowClosed(c: pg.PoolClient, a: ActionRow, now: Date): Promise<string | null> {
  if (a.decision_item_id || !a.work_order_id || !WINDOWED_KINDS.has(a.kind)) return null;
  const w = await one(c, `select w.meta->>'closesAt' as closes, o.deadline from ov.work_orders w left join ov.opportunities o on o.id = w.opportunity_id where w.id = $1`, [a.work_order_id]);
  if (!w) return null;
  const closes = w.closes ? new Date(w.closes) : null;
  if (closes && !Number.isNaN(closes.getTime()) && closes <= now) return `its window closed at ${closes.toISOString()} before it could be sent; it is not sent late`;
  const planned = plannedAt(a);
  const deadline = w.deadline ? new Date(w.deadline) : null;
  if (deadline && deadline <= now && planned < deadline) return `delayed past its opportunity's window (closed ${deadline.toISOString()}, planned for ${planned.toISOString()}); it is not sent late`;
  return null;
}

/** When production planned the action to go (its recorded send time; the time it was made where none is recorded). */
function plannedAt(a: ActionRow): Date {
  const t = typeof a.payload?.sendAt === "string" ? new Date(a.payload.sendAt) : null;
  return t && !Number.isNaN(t.getTime()) ? t : new Date(a.created_at ?? 0);
}

/**
 * Catch-up after an outage (catchup.max_items_after_outage, recorded in days of the account's daily ceiling). Work that
 * missed a whole ceiling period (a day past its planned time) is delayed work, and delayed work of one kind on one
 * account goes freshest first: it is retired once at least that many days' worth of the account's work planned after
 * it is still waiting, or has gone since it became a day late, so a backlog never pushes stale items ahead of fresh
 * work in the days after reconnection. Work in flight counts as gone, so the outcome does not depend on the order the
 * dispatches run in. A wait for the next slot or a retry within the day is not an outage and is never caught up.
 * Without a record nothing is retired for its age alone: the daily ceiling (rechecked below) and each item's own window
 * still bound what goes. Nothing that waits or waited for a person is retired or counted.
 */
async function caughtUp(c: pg.PoolClient, a: ActionRow, day: { ceiling: number }, choices: Awaited<ReturnType<typeof loadChoices>>, now: Date, env: "production" | "other"): Promise<string | null> {
  if (a.decision_item_id) return null;
  const days = numOrNull(choices, "catchup.max_items_after_outage", [`account:${a.account_id}`, `channel:${a.channel}`], now, env);
  if (days === null) return null;
  const keep = Math.max(0, Math.floor(days * day.ceiling));
  const planned = plannedAt(a);
  if (now.getTime() - planned.getTime() < DAY_MS) return null;
  // Unsent work whose own window has closed will never go (windowClosed): it takes no place in the catch-up. Work that
  // went before this item was a day late was ordinary work, not catch-up.
  const fresher = Number((await one(c,
    `with x as (
       select x.id, x.state, x.submitted_at, o.deadline,
              case when x.payload->>'sendAt' ~ '^[0-9]{4}-' then (x.payload->>'sendAt')::timestamptz else x.created_at end as planned,
              case when w.meta->>'closesAt' ~ '^[0-9]{4}-' then (w.meta->>'closesAt')::timestamptz end as closes
         from ov.actions x left join ov.work_orders w on w.id = x.work_order_id left join ov.opportunities o on o.id = w.opportunity_id
        where x.account_id = $1 and x.kind = $2 and x.id <> $3 and x.decision_item_id is null and x.state <> all($6::text[]))
     select count(*)::int n from x
      where (x.planned, x.id) > ($4::timestamptz, $3::uuid) and x.planned <= $5
        and (x.submitted_at >= $7 or (x.submitted_at is null and x.state not in ('verified', 'delivered_not_public')))
        and not (x.state in ('eligible', 'scheduled', 'deferred') and (coalesce(x.closes <= $5, false) or coalesce(x.deadline <= $5 and x.planned < x.deadline, false)))`,
    [a.account_id, a.kind, a.id, planned, now, NOT_GOING, new Date(planned.getTime() + DAY_MS)]))!.n);
  if (fresher < keep) return null;
  return `catch-up after a delay: ${fresher} fresher item(s) on this account fell due since it was planned (${planned.toISOString()}); catchup.max_items_after_outage keeps ${days} day(s) of its ceiling (${keep}), freshest first`.slice(0, 1000);
}

/** Rate ceilings from operating choices (a ceiling, never a quota). */
async function rateCheck(c: pg.PoolClient, a: ActionRow, choices: Awaited<ReturnType<typeof loadChoices>>, now: Date, env: "production" | "other"): Promise<Rate> {
  // The account's daily ceiling is rechecked at send time against the current record, whichever account the work's
  // opportunity was planned for alongside: work selected before the ceiling was lowered, dispatches running at the same
  // time, retries and sends recovered after an interruption all count. Dispatches for one account check and mark one at
  // a time (the same lock production takes for send times); a send in flight or still being reconciled counts as now.
  const day = dailyCeiling(a, choices, now, env);
  if (day) {
    await c.query(`select pg_advisory_xact_lock(hashtext($1))`, [`send-time:${a.account_id}`]);
    const stale = await caughtUp(c, a, day, choices, now, env);
    if (stale) return { ok: false, retire: stale };
    const sent = await all(c,
      `select coalesce(submitted_at, $3::timestamptz) as at from ov.actions
        where account_id = $1 and kind = $4 and id <> $2 and (submitted_at > $5 or (submitted_at is null and state in ('dispatching', 'uncertain')))
        order by 1`, [a.account_id, a.id, now, a.kind, new Date(now.getTime() - DAY_MS)]);
    if (sent.length >= day.ceiling) {
      const until = day.ceiling > 0 ? new Date(new Date(sent[sent.length - day.ceiling]!.at).getTime() + DAY_MS) : new Date(now.getTime() + DAY_MS);
      return { ok: false, until, why: `${day.key} ${day.ceiling}: ${sent.length} sent on this account in the past 24 hours; waits for its next slot` };
    }
  }
  // The minimum gap between original posts on one account is rechecked at send time against the current record, so
  // drafts scheduled before the gap was recorded, or finished together, still go out no closer than it. Dispatches
  // for one account check and mark one at a time; a post being sent right now counts as sent now.
  if (a.kind === "original" && a.account_id) {
    const gap = numOrNull(choices, "posting.min_gap_minutes", [`account:${a.account_id}`, `channel:${a.channel}`], now, env);
    if (gap !== null && gap > 0) {
      await c.query(`select pg_advisory_xact_lock(hashtext($1))`, [`send-time:${a.account_id}`]);
      const last = await one(c, `select max(case when state = 'dispatching' then $3::timestamptz else submitted_at end) at from ov.actions where account_id = $1 and kind = 'original' and id <> $2 and (submitted_at is not null or state = 'dispatching')`, [a.account_id, a.id, now]);
      if (last?.at) {
        const until = new Date(new Date(last.at).getTime() + gap * 60_000);
        if (until > now) return { ok: false, until, why: `posting.min_gap_minutes ${gap} since the account's last post` };
      }
    }
  }
  const rl = a.payload?.rateLimit as { key: string; scopes: string[]; windowHours: number } | undefined;
  if (!rl || !a.account_id) return { ok: true };
  const ceiling = numOrNull(choices, rl.key as any, rl.scopes, now, env);
  if (ceiling === null) return { ok: true }; // the missing choice is reported by the policy check
  const rows = await all(c, `select submitted_at from ov.actions where account_id = $1 and channel = $2 and submitted_at > $3 and id <> $4 order by submitted_at asc`, [a.account_id, a.channel, new Date(now.getTime() - rl.windowHours * 3600_000), a.id]);
  if (rows.length < ceiling) return { ok: true };
  const until = new Date(new Date(rows[0].submitted_at).getTime() + rl.windowHours * 3600_000 + 1000);
  return { ok: false, until, why: `${rl.key} ceiling ${ceiling} reached` };
}

/** Coupon codes in the action's copy whose offer has expired by now. */
async function expiredOffersIn(c: pg.PoolClient, a: ActionRow, now: Date): Promise<string[]> {
  const p = a.payload ?? {};
  const rows = await all(c, `select key, value from ov.facts where key like 'coupon.%' and status = 'verified'`);
  if (!rows.length) return [];
  const fields = Object.fromEntries(
    [["text", p.text], ["title", p.title], ["subject", p.subject], ["html", p.html], ["requestText", p.request?.text], ["requestSubject", p.request?.subject], ...(Array.isArray(p.imageText) ? p.imageText.map((t: unknown, i: number) => [`imageText.${i}`, t]) : [])]
      .filter((x): x is [string, string] => typeof x[1] === "string" && x[1].length > 0),
  );
  return [...new Set(offerDefects(fields, new Map(rows.map((r) => [String(r.key), r.value])), now).map((d) => /"([^"]+)"/.exec(d.detail)?.[1] ?? d.detail))];
}

/**
 * The facts an action's copy rests on: those its writer cited, and the event record its work order is about (an
 * invitation states its own event whether or not the writer cited it).
 */
async function citedFacts(c: pg.PoolClient, a: ActionRow): Promise<{ keys: string[]; writtenAt: Date | null }> {
  const av = a.asset_version_id ? await one(c, `select claims, created_at from ov.asset_versions where id = $1`, [a.asset_version_id]) : null;
  const wo = a.work_order_id ? await one(c, `select meta->>'event' as event from ov.work_orders where id = $1`, [a.work_order_id]) : null;
  const keys = [...new Set([...((av?.claims ?? []) as string[]), ...(typeof wo?.event === "string" && wo.event ? [wo.event] : [])])];
  return { keys, writtenAt: av ? new Date(av.created_at) : null };
}

/** Cited facts whose current value was first recorded after the copy was written (sources[0].valueSince). */
async function factsChangedSince(c: pg.PoolClient, a: ActionRow): Promise<string[]> {
  const { keys, writtenAt } = await citedFacts(c, a);
  if (!keys.length || !writtenAt) return [];
  return (await all(c, `select key from ov.facts where key = any($1) and (sources->0->>'valueSince')::timestamptz > $2 order by key`, [keys, writtenAt])).map((r) => String(r.key));
}

/** The work's own event record, when it is among the changed facts and its start or page is no longer the work's. */
async function eventMoved(c: pg.PoolClient, a: ActionRow, changed: string[]): Promise<string | null> {
  if (!a.work_order_id) return null;
  const wo = await one(c, `select meta->>'event' as event, meta->>'startsAt' as starts, coalesce(meta->>'exactDestination', destination_url) as url from ov.work_orders where id = $1`, [a.work_order_id]);
  if (!wo?.event || !changed.includes(wo.event)) return null;
  const f = await one(c, `select value->>'startsAt' as starts, value->>'url' as url, value->>'replayUrl' as replay from ov.facts where key = $1`, [wo.event]);
  if (!f) return null;
  const sameStart = !!wo.starts && !!f.starts && new Date(wo.starts).getTime() === new Date(f.starts).getTime();
  const samePage = !wo.url || wo.url === f.url || wo.url === f.replay;
  return sameStart && samePage ? null : `${wo.event}: ${sameStart ? "" : `start ${wo.starts} → ${f.starts}`}${!sameStart && !samePage ? "; " : ""}${samePage ? "" : `page ${wo.url} → ${f.url}`}`;
}

async function retireForMovedEvent(c: pg.PoolClient, a: ActionRow, moved: string, now: Date): Promise<{ stop: "rewrite" }> {
  const reason = `event moved after this copy was written (${moved}); its new milestones replace this invitation`.slice(0, 1000);
  await c.query(`update ov.actions set state = 'retired', state_reason = $2 where id = $1`, [a.id, reason]);
  if (a.decision_item_id) await c.query(`update ov.decision_items set state = 'expired', resolved_at = $2 where id = $1 and state = 'waiting'`, [a.decision_item_id, now]);
  if (a.work_order_id) await c.query(`update ov.work_orders set state = 'retired', meta = meta || $2, updated_at = $3 where id = $1 and state in ('scheduled', 'eligible')`, [a.work_order_id, { retired: reason }, now]);
  return { stop: "rewrite" };
}

/** Void an unsent action whose copy is no longer usable and queue its work order to be written again (once). */
async function rewrite(c: pg.PoolClient, a: ActionRow, reason: string, now: Date): Promise<{ stop: "rewrite" }> {
  await c.query(`update ov.actions set state = 'voided', state_reason = $2 where id = $1`, [a.id, reason.slice(0, 1000)]);
  if (a.decision_item_id) await c.query(`update ov.decision_items set state = 'expired', resolved_at = $2 where id = $1 and state = 'waiting'`, [a.decision_item_id, now]);
  if (a.work_order_id) {
    const w = await one(c, `update ov.work_orders set state = 'queued', updated_at = $2, meta = jsonb_set(meta, '{revision}', to_jsonb(coalesce((meta->>'revision')::int, 1) + 1), true) where id = $1 and state in ('scheduled', 'eligible') returning id, channel, account_id, family, (meta->>'revision')::int as revision`, [a.work_order_id, now]);
    if (w) await enqueue(c, { key: `produce:${w.id}:r${w.revision}`, class: "produce", payload: { workOrderId: w.id, channel: w.channel, accountId: w.account_id, family: w.family }, dueAt: now, fairnessKey: `produce:${w.channel}` });
  }
  return { stop: "rewrite" };
}

async function gatherFacts(c: pg.PoolClient, ctx: JobCtx, a: ActionRow, choices: Awaited<ReturnType<typeof loadChoices>>, clearance: ClearanceState | null): Promise<{ facts: DispatchFacts; gate: (GateResult & { id: string }) | null }> {
  const { deps, now } = ctx;
  const env = envClass(deps);
  const p = a.payload ?? {};
  const pauses = await all(c, `select scope_kind, scope_id from ov.pause_controls where paused`);
  // A pause holds work, never a stop: pausing or reducing a managed campaign only lowers spend (D-036).
  const stop = (a.kind === "paid_pause" || a.kind === "paid_reduce") && a.spend_effect === "reduce_or_stop";
  const pausedHit = stop ? undefined : pauses.find((x) => x.scope_kind === "org" || (x.scope_kind === "channel" && x.scope_id === a.channel) || (x.scope_kind === "account" && x.scope_id === a.account_id) || (x.scope_kind === "campaign" && x.scope_id === p.campaignId) || (x.scope_kind === "family" && x.scope_id === p.family) || (x.scope_kind === "spend_category" && x.scope_id === p.spendCategory));
  const acct = a.account_id ? await one(c, `select identity from ov.accounts where id = $1`, [a.account_id]) : null;
  const grant = a.account_id ? await one(c, `select operations, identity, exclusions from ov.grants where account_id = $1 and revoked_at is null and (expires_at is null or expires_at > $2)`, [a.account_id, now]) : null;
  const cap = await one(c, `select status from ov.capability_status where operation = $1 and account_id in ($2, '*') order by (account_id = '*') asc limit 1`, [a.operation, a.account_id ?? "*"]);
  const av = a.asset_version_id ? await one(c, `select * from ov.asset_versions where id = $1`, [a.asset_version_id]) : null;
  let certificate = { required: false, valid: true } as DispatchFacts["certificate"];
  // The version's own hash is its writer's: asked for only while a writing test decides what goes out (D-100).
  if (WRITING_TEST && av?.model_cert_hash) {
    const cert = await one(c, `select valid from ov.model_certificates where cert_hash = $1`, [av.model_cert_hash]);
    certificate = { required: true, valid: !!cert?.valid, reason: cert ? (cert.valid ? undefined : "certificate revoked") : "no certificate" };
  }
  // A version models made goes only with a clearance of the message exactly as it now goes out, under certificates
  // still valid (the preflight made one where it was missing; one made since by another run counts too).
  if (clearance && !clearance.recruits && !clearance.cleared && certificate.valid) certificate = { required: true, valid: false, reason: "no model clearance of the message as it now goes out" };
  // The existing content the work rests on: recruiting content blocks it for good, and content the classifier has not
  // read as it stands now holds it.
  const page = await existingContentFor(c, a);
  const existing = page ? await contentVerdict(c, page) : null;
  if (page && existing?.kind === "recruits" && !existing.recorded) await blockPage(c, page, existing.reason);
  if (clearance && existing?.kind === "unread" && certificate.valid) certificate = { required: true, valid: false, reason: "no seller-rule clearance of the existing page as it stands now" };
  // Every fact the copy rests on must be verified now, the work's own event record included (a withdrawn or no longer
  // confirmed event sends nothing).
  const claims: string[] = (await citedFacts(c, a)).keys;
  const unverified = claims.length ? (await all(c, `select key from ov.facts where key = any($1) and status = 'verified'`, [claims])).map((r) => r.key) : [];
  const rights = ((av?.rights ?? []) as Array<{ id: string; licensed: boolean }>).filter((r) => !r.licensed).map((r) => r.id);
  // A requested item reaches the text the provider receives exactly as recorded with this version, once; a message that
  // only says it is attached is never sent as its delivery (requested-items.ts).
  const itemIssues = a.kind === "read" || a.kind === "internal" ? [] : requestedItemIssues(a.kind, recordedItems(av?.inputs), outgoingText(p));
  const addrs = (a.recipients ?? []).map((r) => r.address.toLowerCase());
  const suppressed = addrs.length ? (await all(c, `select address from ov_contacts.suppressions where address = any($1)`, [addrs])).map((r) => r.address) : [];
  let ineligible: string[] = [];
  if (OUTREACH_KINDS.has(a.kind) && addrs.length) {
    const ok = (await all(c, `select lower(coalesce(email, handle)) as addr from ov_contacts.contacts where lower(coalesce(email, handle)) = any($1) and eligibility->>'status' = 'eligible'`, [addrs])).map((r) => r.addr);
    ineligible = addrs.filter((x) => !ok.includes(x));
  }
  const missingChoices: string[] = [];
  for (const rc of (p.requiredChoices ?? []) as Array<{ key: string; scopes: string[] }>) {
    try {
      requireChoice(choices, rc.key as any, [...rc.scopes, "global"], now, env);
    } catch (e) {
      if (e instanceof NoOperatingChoice) missingChoices.push(`${rc.key}@${rc.scopes.join(">")}`);
    }
  }
  const destUrls: string[] = p.destinations ?? [];
  const dests = destUrls.length ? await all(c, `select * from ov.destinations where url = any($1)`, [destUrls]) : [];
  const failing = destUrls.filter((u) => !dests.find((d) => d.url === u && d.status === "healthy"));
  // Seller rule send gate, recomputed now with the destinations as currently rendered (redirects included).
  let gate: (GateResult & { id: string }) | null = null;
  if (av) {
    // Seller-only work to named people: each recipient's seller status is read again now from the first-party record
    // that set it, so a seller the record no longer shows is skipped at send and at every retry (seller-status.ts).
    const named = p.seller?.targeting?.sellerOnly && !Array.isArray(p.members) && (a.recipients ?? []).length ? await namedSellerStatus(c, a.recipients ?? []) : null;
    // The terms a paid request will actually target (search keywords) are targeting too, read from the exact request
    // the provider would receive, so a keyword added to a version after its copy was written is still checked.
    const requestTerms = [p.request?.campaign?.targeting?.keywords, p.proposal?.spec?.targeting?.keywords].flatMap((x) => (Array.isArray(x) ? x.map(String) : []));
    const baseTargeting = named ? { ...p.seller.targeting, sellerVerification: named.verification } : p.seller?.targeting;
    const targeting = requestTerms.length
      ? { intents: [], sellerOnly: false, expansion: { lookalike: false, broadMatch: false, interestExpansion: false }, ...baseTargeting, descriptors: [...new Set([...(baseTargeting?.descriptors ?? []), ...requestTerms])] }
      : baseTargeting;
    // The copy as it will go out: every text and link of the exact request the provider receives (its subject line,
    // its text, its media captions), beside the draft's own fields, at dispatch and at every retry.
    const sent = providerRequestSurfaces(bindToScope(p.request ?? {}, a));
    const subject: SellerRuleSubject = {
      objective: p.seller?.objective ?? "buyer_acquisition",
      products: p.seller?.products ?? [],
      targeting,
      recipients: named ? named.recipients : p.seller?.recipients,
      // Every surface the provider will show: a search ad's headlines and descriptions (from the copy, the exact
      // request and the proposal) and the image's alt text are creative as much as the text (OD-10).
      creative: sendCreative(p, sent),
      destinations: dests.map((d): RenderedDestination => ({ requestedUrl: d.url, redirectChain: d.redirect_chain ?? [], finalUrl: d.final_url ?? d.url, title: d.title ?? "", mainOffer: d.main_offer ?? "", primaryCtas: d.primary_ctas ?? [], navLinks: [], directoryClass: d.destination_class })),
    };
    const judged = evaluateSellerRule("send", subject);
    const g = existing?.kind === "recruits" ? withContentBlock(judged, existing.reason) : judged;
    // The classifier's block, from production's record or from any clearance of this version, is never lifted.
    const classifierBlock = av.quality?.sellerClassifier?.recruits === true || !!clearance?.recruits;
    const final: GateResult = classifierBlock ? { ...g, passed: false, outcome: "retire", violations: [...g.violations, { code: "classifier_block", detail: (av.quality?.sellerClassifier?.recruits === true ? av.quality.sellerClassifier.reason : clearance?.recruits?.reason) ?? "" }] } : g;
    const row = await one(c, `insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome, violations) values ('send', 'asset_version', $1, $2, $3, $4, $5, $6) returning id`, [av.id, final.subjectHash, final.ruleVersion, final.passed, final.outcome, JSON.stringify(final.violations)]);
    gate = { ...final, id: row.id };
  }
  // Paid path: a launch must be the current version of an open proposal; a pause or reduction must name exactly one
  // managed campaign where it cannot move spend elsewhere (OD-27).
  let paid: DispatchFacts["paid"] = null;
  if (a.kind === "paid_launch") {
    // A version built before the values now on the proposal is stale: the edit voids its approval, and the launch waits
    // for the new version (which voids this action) instead of going out on the old terms.
    const v = p.proposalVersionId ? await one(c, `select p.state, p.current_version_id = v.id as current, p.requested is distinct from v.built_from as edited, v.max_total_minor, v.reserve_minor, v.currency from ov.paid_proposal_versions v join ov.paid_proposals p on p.id = v.proposal_id where v.id = $1`, [p.proposalVersionId]) : null;
    // The approved maximum includes what the platform bills on top: the request's platform cap plus the worst-case
    // charges under the account's evidence as it stands now must fit within it, at dispatch and at every retry.
    const guarantee = v ? launchGuarantee(choices, a.account_id, { maxTotalMinor: Number(v.max_total_minor), reserveMinor: Number(v.reserve_minor), currency: v.currency }, p.request, now, env) : undefined;
    paid = { kind: "launch", currentVersion: !!v?.current, proposalOpen: !!v && ["draft", "waiting", "approved"].includes(v.state), editPending: !!v?.current && !!v?.edited, guarantee };
  } else if (a.kind === "paid_pause" || a.kind === "paid_reduce") {
    const m = p.managedCampaignId ? await one(c, `select * from ov.managed_campaigns where id = $1`, [p.managedCampaignId]) : null;
    const target = p.request?.campaignId ?? null;
    paid = { kind: "stop", managed: !!m && m.account_id === a.account_id && m.platform === a.channel && ["active", "paused_created"].includes(m.state), sharedBudget: !!m?.shared_budget, portfolioBidding: !!m?.portfolio_bidding, targetMatches: !!m && target === m.external_campaign_id && Array.isArray(p.request?.managedCampaignIds) && p.request.managedCampaignIds.length === 1 && p.request.managedCampaignIds[0] === target };
  }
  // Restrictions Chris configured on this account's grant, matched against the actual action: its text, every link and
  // destination as rendered (redirects included), its targeted locations and its products (OD-21).
  const ex = parseExclusions(grant?.exclusions);
  const locations = [p.seller?.targeting?.locations, p.proposal?.spec?.targeting?.locations, p.request?.approved?.locations, p.request?.targeting?.locations].flatMap((x) => (Array.isArray(x) ? x : []));
  const exSubject = {
    texts: [p.text, p.title, p.subject, p.html, ...(Array.isArray(p.imageText) ? p.imageText : []), ...(Array.isArray(p.captions) ? p.captions : []), p.request?.text, p.request?.title, ...(Array.isArray(p.ad?.headlines) ? p.ad.headlines : []), ...(Array.isArray(p.ad?.descriptions) ? p.ad.descriptions : []), ...(Array.isArray(p.request?.headlines) ? p.request.headlines : []), ...(Array.isArray(p.request?.descriptions) ? p.request.descriptions : [])],
    urls: [...destUrls, ...(p.links ?? []), p.request?.link, p.request?.destination, ...dests.flatMap((d) => [d.final_url, ...(d.redirect_chain ?? [])])],
    countries: [...locations, p.country, p.request?.country],
    products: p.seller?.products ?? [],
  };
  // Superstar SEO is excluded completely (OD-07): named anywhere in the action, it is refused like an exclusion.
  const exclusions = { invalid: ex.invalid, hits: [...exclusionHits(ex.list, exSubject), ...excludedBrandHits({ texts: [...exSubject.texts, p.altText, p.request?.altText, ...strs(p.request?.campaign?.creative?.headlines, p.request?.campaign?.creative?.descriptions, p.request?.campaign?.creative?.headline, p.request?.campaign?.creative?.text)], urls: exSubject.urls })] };
  const monAfter = numOrNull(choices, "monitor.incident_after_seconds", [], now, env);
  const mon = await one(c, `select at from ov.heartbeats where name = 'monitor'`);
  const monitorRunning = monAfter !== null && !!mon && now.getTime() - new Date(mon.at).getTime() <= monAfter * 1000;
  const reg = deps.providers.op(a.operation);
  return {
    gate,
    facts: {
      env: deps.env,
      paused: pausedHit ? { scope: `${pausedHit.scope_kind}:${pausedHit.scope_id}` } : null,
      grant: grant ? { active: true, operations: grant.operations, identity: grant.identity } : null,
      accountIdentity: acct?.identity ?? "legiit",
      capability: cap?.status ?? "needs_connection",
      certificate,
      quality: av ? { passed: av.quality_passed } : null,
      sellerGate: gate,
      claims: { unverified: claims.filter((k) => !unverified.includes(k)) },
      rights: { missing: rights },
      requestedItems: { issues: itemIssues },
      contacts: { suppressed, ineligible },
      operatingChoices: { missing: missingChoices },
      destinations: { failing },
      planImpact: p.planImpact ?? { wouldUpgradePlan: false },
      monitorRunning,
      deliveryVerifiable: !!reg && (reg.spec.verification !== "none" || a.kind === "read" || a.kind === "internal"),
      automation: reg?.spec.restriction.automated,
      exclusions,
      paid,
    },
  };
}

/** Overwrite the request's recipients and live target with the action's own (approved, rechecked) values. */
export function bindToScope(request: Record<string, any>, a: { recipients?: Array<{ id: string; address: string }> | null; live_target?: unknown }): Record<string, any> {
  const out = { ...request };
  if ("recipients" in out) out.recipients = (a.recipients ?? []).map((r) => ({ ...r }));
  if ("liveTarget" in out) out.liveTarget = a.live_target ?? null;
  return out;
}

/** Strings from fields that may each be a string, a list of strings or absent, without repeats. */
/**
 * The creative the send gate checks: every field of the draft and every text and link of the exact request the
 * provider receives (`sent`, from providerRequestSurfaces of the request bound to the action's scope).
 */
export function sendCreative(p: Record<string, any>, sent: { texts: Record<string, string>; links: string[] }): NonNullable<SellerRuleSubject["creative"]> {
  const destUrls: string[] = p.destinations ?? [];
  return { text: p.text, title: p.title, html: p.html, imageText: p.imageText, captions: p.captions, transcript: p.transcript, headlines: strs(p.ad?.headlines, p.request?.headlines, p.request?.campaign?.creative?.headlines, p.proposal?.spec?.creative?.headlines, p.request?.campaign?.creative?.headline, p.proposal?.spec?.creative?.headline), descriptions: strs(p.ad?.descriptions, p.request?.descriptions, p.request?.campaign?.creative?.descriptions, p.proposal?.spec?.creative?.descriptions, p.request?.campaign?.creative?.text, p.proposal?.spec?.creative?.text), altText: typeof (p.altText ?? p.request?.altText) === "string" ? (p.altText ?? p.request?.altText) : undefined, sent: sent.texts, ctas: p.ctas ?? [], links: [...new Set([...(p.links ?? destUrls), ...sent.links])] };
}

function strs(...xs: unknown[]): string[] {
  const out = xs.flatMap((x) => (Array.isArray(x) ? x : x == null ? [] : [x])).filter((x): x is string => typeof x === "string" && x.trim().length > 0);
  return [...new Set(out)];
}
