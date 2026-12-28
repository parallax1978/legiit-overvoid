/**
 * Selection (plan section 10). Scores every detected opportunity in code, applies Chris's priorities as a
 * weighting, fills capacity only with qualifying work (capacity is a ceiling, never a target), records declines
 * with reasons, turns expired viable opportunities into missed-window records, and creates work orders through
 * the work-order seller gate. "Nothing qualifies" is a recorded outcome, never a reason to post filler.
 */
import { saveEmailDrafts } from "./email-drafts";
import { spacingScopes } from "./newsletter-spacing";
import { evidenceStateSql } from "./exploration";
import type pg from "pg";
import type { Handler } from "../runner";
import { envClass } from "../deps";
import { all, one } from "../../db/pool";
import { loadChoices, num, numOrNull } from "../choices";
import { enqueue } from "../jobs";
import { score, type ScoreComponents, type ScoringModel } from "../../core/scoring";
import { lowerMayGoFirst, priorityClass, type Candidate, type PriorityRecord, type SelectionDecision } from "../../core/priority";
import { evaluateSellerRule, SELLER_RULE_VERSION, type RenderedDestination } from "../../core/policy/seller-rule";
import { pageKey, recheckOpportunity, type Open } from "../content-clearance";
import { pagesInChange } from "./page-changes";
import { storedGate } from "./rule-recheck";
import { awaitingEvidence } from "../evidence-rule";
import { standsSql } from "../../families/evidence";
import { familyById } from "../../families/registry";
import type { FamilyContext, OpportunityRow, WorkOrderDraft } from "../../families/types";
import { familyContext } from "./context";
import { learnableClasses, visitSourceAvailable } from "./learn";
import { countryTrialGate } from "./country-trials";
import { poolKey, poolParts } from "./capacity-pools";
import { answerByHand, oneDiscussion, planPreview, WRITE_OPS } from "../../families/kit";
import { isCampaignPiece } from "../../families/campaign-forms";
import { dailyWork, fillDay } from "./daily-output";
import { evidenceClassOfEnv, type ChannelId, type Product } from "../../core/types";

const HOUR = 3600_000;

export const selectHandler: Handler = async (ctx) => {
  const { deps } = ctx;
  const now = deps.clock.now();
  const env = envClass(deps);
  // Today's number for every channel comes first (daily-output.ts, D-123), in its own transaction: a fault there never
  // stops what the listening found, and a fault in that never stops the day's work. The job still reports the fault.
  let fault: unknown = null;
  const daily = await ctx
    .tx("ov_app", async (c) => {
      await c.query(`select pg_advisory_xact_lock(hashtext('select-capacity'))`);
      const choices = await loadChoices(c);
      const filled = await fillDay(c, { choices, now, env, evidenceClass: evidenceClassOfEnv(deps.env.name) });
      if (filled.more) await enqueue(c, { key: `select:daily:${now.toISOString()}`, class: "select", payload: { via: "daily" }, dueAt: new Date(now.getTime() + 60_000), fairnessKey: "select" });
      return filled.made;
    })
    .catch((e: unknown) => {
      fault = e;
      return {} as Record<string, number>;
    });
  const res = await selectFound(ctx, now, env);
  if (fault) throw fault;
  return Object.keys(daily).length && res.kind === "done" ? { ...res, result: { ...(res.result as object), daily } } : res;
};

async function selectFound(ctx: Parameters<Handler>[0], now: Date, env: ReturnType<typeof envClass>): Promise<Awaited<ReturnType<Handler>>> {
  const { deps } = ctx;
  return ctx.tx("ov_app", async (c) => {
    // Selection runs one at a time: each run reads every account's remaining capacity after the previous run's work
    // orders, so two runs never both fill the same account's last slot.
    await c.query(`select pg_advisory_xact_lock(hashtext('select-capacity'))`);
    const choices = await loadChoices(c);
    const priorities = (await one(c, `select record from ov.priorities order by version desc limit 1`))!.record as PriorityRecord;
    const model = (await one(c, `select model from ov.scoring_models order by version desc limit 1`))!.model as ScoringModel;
    const visitsAvailable = await visitSourceAvailable(c);
    // Recheck held opportunities at the calendar roll; the pulse interval is the floor when no roll cadence exists.
    const recheck = numOrNull(choices, "schedule.cadence_seconds", ["schedule:calendar_roll"], now, env) ?? num(choices, "scheduler.pulse_interval_seconds", [], now, env);

    await expireOpportunities(c, now);
    // Finished email drafts are saved in GetResponse for a person to check and send, where that is allowed (D-113).
    await saveEmailDrafts(c, now, evidenceClassOfEnv(deps.env.name));

    // Locked for this run: a concurrent selection skips them, so no opportunity is planned twice.
    const opps = await all<OpportunityRow & { state: string; components: Record<string, number>; finding_ids: string[] }>(c, `select * from ov.opportunities where state in ('detected', 'scored') and (state = 'detected' or next_check_at <= $1) order by (meta ? 'asked') desc, created_at limit 500 for update skip locked`, [now]);
    // Work judged by an earlier version of the seller rule is judged by the current one before it is scored.
    const stale = opps.length ? new Set((await all(c, `select o.id from ov.opportunities o join ov.seller_gate_records g on g.id = o.intake_gate_id where o.id = any($1::uuid[]) and g.rule_version <> $2`, [opps.map((o) => o.id), SELLER_RULE_VERSION])).map((r) => String(r.id))) : new Set<string>();
    for (const o of opps.filter((x) => stale.has(x.id))) if (await recheckOpportunity(c, o as unknown as Open, storedGate, now)) opps.splice(opps.indexOf(o), 1);
    // What was kept from a public page under an earlier evidence rule is read again before anything is planned on it
    // (evidence-rule.ts). Only the opportunities resting on it wait, and only until that reading.
    const unread = await awaitingEvidence(c, opps.map((o) => o.id));
    for (const o of opps.filter((x) => unread.has(x.id))) {
      opps.splice(opps.indexOf(o), 1);
      await c.query(`update ov.opportunities set state = 'scored', next_check_at = $2, decision = $3, updated_at = $4 where id = $1`, [o.id, new Date(now.getTime() + recheck * 1000), { reason: "not ready: its source page is being read again under the current evidence rule" }, now]);
    }
    // One change per page at a time: a second one waits until the first is live or turned down, and is then prepared
    // against the page as it is by then, so neither undoes the other (page-changes.ts).
    if (opps.some((o) => o.work_kind === "modify_published" && o.meta?.liveUrl)) {
      const busy = await pagesInChange(c);
      for (const o of opps.filter((x) => x.work_kind === "modify_published" && busy.has(pageKey(String(x.meta?.liveUrl ?? ""))))) {
        opps.splice(opps.indexOf(o), 1);
        await c.query(`update ov.opportunities set state = 'scored', next_check_at = $2, decision = $3, updated_at = $4 where id = $1`, [o.id, new Date(now.getTime() + recheck * 1000), { reason: "not ready: another change to this page is being prepared, reviewed or sent" }, now]);
      }
    }
    // The week's campaign and the biggest searches come first (D-123): while the owner's daily work is in force, a single
    // find is not turned into a single piece, and nothing already published is polished. What people asked for, live
    // requests, campaign pieces and anything a person has to answer go on as before.
    if (dailyWork(choices, now, env)) {
      // First emails are picked by the size of the audience (daily-output.ts) until a mailbox may send them itself.
      const sends = !!(await one(c, `select 1 from ov.grants where 'gmail.messages.send' = any(operations) and revoked_at is null limit 1`));
      const request = (o: OpportunityRow) => o.family === "02-research-listening" && o.meta?.findingKind === "request";
      const small = opps.filter((o) => !asked(o) && !isCampaignPiece(o.meta) && ((o.work_kind === "original" && !request(o)) || o.work_kind === "modify_published" || (o.work_kind === "cold_outreach" && !sends)));
      if (small.length) {
        await c.query(`update ov.opportunities set state = 'scored', next_check_at = $2, decision = $3, updated_at = $4 where id = any($1::uuid[])`, [small.map((o) => o.id), new Date(now.getTime() + 7 * 24 * HOUR), { reason: "not written now: this week's campaign and the biggest buyer searches come first" }, now]);
        const gone = new Set(small.map((o) => o.id));
        opps.splice(0, opps.length, ...opps.filter((o) => !gone.has(o.id)));
      }
    }
    if (!opps.length) return { kind: "done" as const, result: { candidates: 0 } };
    // Changes to published content are planned against the latest read of the page (its revision and content).
    const fctx = await familyContext(c, now, opps.filter((o) => o.work_kind === "modify_published").map((o) => String(o.meta?.liveUrl ?? "")), learnableClasses(env, deps.env.name));
    fctx.exploreShare = numOrNull(choices, "experiment.share", ["global"], now, env);
    // A poor fit is explored only as far as its re-evaluation needs (D-048): the product's work on the account since
    // the lesson, inside the results window learning compares (twice learning.horizon_days), against learning.min_sample.
    // Only work with a usable result on the lesson's metric, or still able to produce one, counts (D-050).
    const fitHorizon = numOrNull(choices, "learning.horizon_days", [], now, env);
    if (fitHorizon !== null && fctx.poorFit?.length) {
      const since = new Date(now.getTime() - fitHorizon * 2 * 86_400_000);
      const rows = await all(
        c,
        `select l.id::text as id, (count(w.id) filter (where ${evidenceStateSql("w", "l.metric")} <> 'unusable'))::int as n
           from ov.lessons l
           left join ov.work_orders w on w.account_id = replace(l.scope, 'account:', '') and w.products @> array[l.prefer->>'product']
                and w.created_at > greatest(l.created_at, $2) and w.state not in ('retired', 'blocked')
          where l.id = any($1::uuid[]) group by l.id`,
        [fctx.poorFit.map((x) => x.lessonId), since],
      );
      const n = new Map(rows.map((r) => [String(r.id), Number(r.n)]));
      fctx.poorFit = fctx.poorFit.map((x) => ({ ...x, explored: n.get(x.lessonId) ?? 0, needed: numOrNull(choices, "learning.min_sample", [`account:${x.accountId}`], now, env) }));
    }

    const candidates: Candidate[] = [];
    // Work that is ready except for an account: a private preview may show it (below).
    const previews: Array<{ o: (typeof opps)[number]; draft: WorkOrderDraft }> = [];
    // Channels Legiit already has an account on: a preview for one of them needs a permission, not a new account.
    const connected = (await all(c, `select distinct channel from ov.accounts where identity = 'legiit'`)).map((r) => r.channel as ChannelId);
    // What each opportunity rests on, to tell one person's discussion from a subject (kit.ts, oneDiscussion).
    const evidenceRows = await all<{ id: string; url: string; meta: Record<string, any> }>(c, `select id, url, meta from ov.findings where id = any($1::uuid[])`, [[...new Set(opps.flatMap((o) => o.finding_ids ?? []))]]);
    const evidenceOf = (o: (typeof opps)[number]) => (o.finding_ids ?? []).map((id) => evidenceRows.find((f) => f.id === id)).filter((f): f is (typeof evidenceRows)[number] => !!f);
    // A campaign is a proposal (D-074): until a person approves it, its pieces are written as private previews only,
    // also where an account could publish them. A declined or closed campaign's pieces are not written at all.
    const campaignIds = [...new Set(opps.filter((o) => isCampaignPiece(o.meta)).map((o) => String(o.meta!.campaignId)))];
    const campaignState = new Map((campaignIds.length ? await all(c, `select id, state from ov.campaigns where id = any($1::uuid[])`, [campaignIds]) : []).map((r) => [String(r.id), String(r.state)]));
    // Why an opportunity that is not ready is held, in words, where selection knows more than "nothing can carry it".
    const held = new Map<string, string>();
    // A clip is cut from the video's own file. Without that file on record nothing can be made, so the idea takes no
    // place of an account's day (D-121); a file added later makes it ready at the next look.
    const refsOf = (o: OpportunityRow): string[] => [o.meta?.clip?.videoId, typeof o.meta?.clip?.enclosure === "string" ? o.meta.clip.enclosure : o.meta?.clip?.enclosure?.url].filter((x): x is string => typeof x === "string" && !!x);
    const clips = opps.filter((o) => refsOf(o).length);
    const files = new Set((clips.length ? await all(c, `select external_ref from ov.media_sources where external_ref = any($1)`, [clips.flatMap(refsOf)]) : []).map((r) => String(r.external_ref)));
    const noFile = new Set(clips.filter((o) => !refsOf(o).some((x) => files.has(x))).map((o) => o.id));
    // What would have to be allowed for the family to plan this work: every write operation pretended granted, on the
    // opportunity's own account where it names one. Empty when permission is not what it waits for.
    const wouldNeed = (o: (typeof opps)[number]): Array<{ channel: string; operation: string; kind: string }> => {
      const fam = familyById(o.family);
      if (!fam) return [];
      const identity = o.meta?.identity === "chris_personal" ? "chris_personal" : "legiit";
      const pretend = Object.keys(WRITE_OPS).flatMap((op) => {
        const channel = deps.providers.op(op)?.spec.channel;
        return channel ? [{ accountId: o.account_id ?? `needs:${channel}`, identity: identity as "legiit" | "chris_personal", channel, operation: op, status: "preview" }] : [];
      });
      const seen = new Set<string>();
      return fam.plan({ ...fctx, granted: pretend, poorFit: [] }, o).map((d) => ({ channel: d.channel, operation: d.operation, kind: d.actionKind })).filter((n) => !seen.has(n.operation) && !!seen.add(n.operation));
    };
    const plans = new Map<string, WorkOrderDraft[]>();
    const comps = new Map<string, ScoreComponents & { trial: boolean }>();
    const why = new Map<string, string[]>();
    // Capacity per pool: a ceiling from recorded operating choices, minus work already committed in the window. Each
    // account's own pool is read, whichever of an opportunity's accounts it is.
    const capacity: Record<string, number> = {};
    const capacityReason: Record<string, string> = {};
    const freesAt: Record<string, Date> = {};
    const poolCapacity = async (pool: string): Promise<number> => {
      if (!(pool in capacity)) {
        const cap = await capacityOf(c, pool, choices, now, env);
        capacity[pool] = cap.slots;
        if (cap.reason) capacityReason[pool] = cap.reason;
        if (cap.freesAt) freesAt[pool] = cap.freesAt;
      }
      return capacity[pool]!;
    };
    // Repeat-topic cooldown (cooldown.repeat_topic_days): original work on a topic an account already has posted,
    // scheduled or in production within the recorded days waits on that account until the cooldown ends, inside its
    // window; the opportunity's other accounts are unaffected. Without a record a topic goes once per account.
    const topics = new Map<string, Array<{ topic: string; at: Date; opp: string }>>();
    const cooldown = async (o: OpportunityRow, d: WorkOrderDraft): Promise<{ until: Date | null; why: string } | null> => {
      const topic = topicOf(o.angle);
      if (d.actionKind !== "original" || !d.accountId || !topic || asked(o)) return null;
      const days = numOrNull(choices, "cooldown.repeat_topic_days", [`account:${d.accountId}`, `channel:${d.channel}`], now, env);
      const since = days === null ? new Date(0) : new Date(now.getTime() - days * 24 * HOUR);
      if (!topics.has(d.accountId)) {
        const rows = await all(c, `select w.opportunity_id, o.angle, w.created_at from ov.work_orders w join ov.opportunities o on o.id = w.opportunity_id where w.account_id = $1 and w.action_kind = 'original' and w.created_at > $2 and w.state <> 'retired' and not (w.state = 'closed' and coalesce(w.meta->>'closed', '') = 'no action was delivered')`, [d.accountId, since]);
        topics.set(d.accountId, rows.map((r) => ({ topic: topicOf(r.angle), at: new Date(r.created_at), opp: String(r.opportunity_id) })));
      }
      const last = topics.get(d.accountId)!.filter((x) => x.opp !== o.id && x.topic === topic && x.at > since).sort((a, b) => b.at.getTime() - a.at.getTime())[0];
      if (!last) return null;
      return days === null
        ? { until: null, why: `${d.accountId} already has work on this topic and no repeat-topic cooldown is recorded: once per account` }
        : { until: new Date(last.at.getTime() + days * 24 * HOUR), why: `${d.accountId} has work on this topic from ${last.at.toISOString()}; cooldown.repeat_topic_days ${days}` };
    };
    type Wait = { accountId: string | null; channel: string; pool: string };
    const cooled = new Map<string, Wait[]>();
    // A cooldown that ends inside the opportunity's window is a wait for that account, rechecked when it ends.
    const coolWait = (o: OpportunityRow, d: WorkOrderDraft, cd: { until: Date | null; why: string }): Wait | null => {
      if (!cd.until || (o.deadline && cd.until >= new Date(o.deadline))) return null;
      const pool = `cooldown:${d.accountId}:${d.channel}`;
      freesAt[pool] = freesAt[pool] && freesAt[pool]! < cd.until ? freesAt[pool]! : cd.until;
      capacityReason[pool] = cd.why;
      return { accountId: d.accountId, channel: d.channel, pool };
    };
    for (const o of opps) {
      const fam = familyById(o.family);
      const piece = isCampaignPiece(o.meta);
      const campaign = piece ? (campaignState.get(String(o.meta!.campaignId)) ?? "closed") : null;
      if (campaign === "declined" || campaign === "closed") {
        await c.query(`update ov.opportunities set state = 'retired', decision = $2, updated_at = $3 where id = $1`, [o.id, { reason: campaign === "declined" ? "its campaign was declined" : "its campaign was closed" }, now]);
        continue;
      }
      if (piece && campaign !== "approved") {
        // Written in full as a private draft, in its own form, so the proposal can be read whole; it competes for no
        // slot and is not scored out. Once the campaign is approved it is planned like any other work.
        const draft = fam ? planPreview(fam.plan, fctx, o, connected) : null;
        if (draft) previews.push({ o, draft });
        const reason = draft ? "written as a private draft: its campaign is a proposal until a person approves it" : "not ready: no verified page to send readers to, or a form Overvoid does not write itself";
        await c.query(`update ov.opportunities set state = 'scored', next_check_at = $2, decision = $3, updated_at = $4 where id = $1`, [o.id, new Date(now.getTime() + recheck * 1000), { reason, campaign: campaign ?? "proposed" }, now]);
        continue;
      }
      const hand = o.family === "02-research-listening" ? answerByHand(fctx, o) : null;
      const planned = fam && !hand && !noFile.has(o.id) ? fam.plan(fctx, o) : [];
      if (hand) {
        previews.push({ o, draft: hand });
        held.set(o.id, "answered in person: X lets an app answer only people who wrote to the account first, so the answer is written here and a person posts it");
      } else if (noFile.has(o.id)) held.set(o.id, "not ready: a clip needs the video's own file, and none has been added");
      else if (fam && !planned.length) {
        const draft = planPreview(fam.plan, fctx, o, connected);
        // The first email is written to be read, not to ask for a permission (D-106).
        if (draft && o.work_kind === "cold_outreach") held.set(o.id, "written as a draft to read: it can be sent once a mailbox is allowed to send first emails");
        if (o.meta?.draftOnly === true) held.set(o.id, "written as a draft to read: it can be sent once a customer list is recorded and sending is allowed");
        // One person's request somewhere Overvoid cannot answer is not made into a broadcast post about them: it is
        // evidence, and the strategy reads it with the rest (D-074).
        if (draft && !piece && !asked(o) && draft.form === "post" && oneDiscussion(evidenceOf(o))) held.set(o.id, `kept as evidence: one person's request on ${hostOf(evidenceOf(o)[0]!.url)}, which Overvoid cannot answer there; a broadcast post about one person's thread is not made, and the strategy reads the request with the rest of the evidence`);
        else if (draft) previews.push({ o, draft });
      }
      // An account this opportunity already has work on (made while another of its accounts waited for a slot) is not
      // planned twice; only work that gave its slot to time-sensitive work is planned again.
      const unplanned = await notYetPlanned(c, o.id, planned);
      const drafts: WorkOrderDraft[] = [];
      const cool: Wait[] = [];
      let coolWhy: { pool: string; why: string } | null = null;
      for (const d of unplanned) {
        const cd = await cooldown(o, d);
        if (!cd) {
          drafts.push(d);
          continue;
        }
        coolWhy ??= { pool: `cooldown:${d.accountId}:${d.channel}`, why: cd.why };
        const wait = coolWait(o, d, cd);
        if (wait) cool.push(wait);
      }
      if (planned.length && !drafts.length) {
        if (!cool.length && (!coolWhy || unplanned.length < planned.length)) {
          await c.query(`update ov.opportunities set state = case when exists (select 1 from ov.actions a join ov.work_orders w on w.id = a.work_order_id where w.opportunity_id = $1) then 'acted' else 'selected' end, updated_at = $2 where id = $1`, [o.id, now]);
          continue;
        }
        // Every remaining account is cooling down on this topic: rechecked when the first cooldown ends inside the
        // window; one outlasting it lets the opportunity expire as held (not as a missed window).
        const next = cool.map((x) => freesAt[x.pool]!).sort((a, b) => a.getTime() - b.getTime())[0] ?? null;
        await c.query(`update ov.opportunities set state = 'scored', next_check_at = $2, decision = $3, updated_at = $4 where id = $1`, [o.id, next, { reason: cool.length ? capacityReason[cool[0]!.pool] : coolWhy!.why, pool: cool[0]?.pool ?? coolWhy!.pool, waiting: cool }, now]);
        continue;
      }
      cooled.set(o.id, cool);
      plans.set(o.id, drafts);
      const minSample = numOrNull(choices, "learning.min_sample", [`family:${o.family}`, "global"], now, env);
      const sc = await components(c, o, drafts, fctx, now, minSample, visitsAvailable);
      comps.set(o.id, sc);
      const r = score(model, sc);
      why.set(o.id, r.reasons);
      // The opportunity competes in the pool of its first account with a free slot: one account at its daily limit
      // does not hold back the others. Its work for each further account takes a slot of that account's own pool after
      // selection, and waits where that account has none (and is checked again at send, dispatch.ts).
      const pools = drafts.map((d) => poolOf(d, o));
      for (const p of pools) await poolCapacity(p);
      const lead = Math.max(0, pools.findIndex((p) => capacity[p]! > 0));
      const first = drafts[lead];
      const pool = first ? pools[lead]! : `unplanned:${o.id}`;
      await poolCapacity(pool);
      const poorFit = Array.isArray(first?.meta?.poorFitOn) && (first!.meta!.poorFitOn as Array<{ accountId: string }>).some((x) => x.accountId === first!.accountId);
      candidates.push({ id: o.id, products: o.products as Product[], qualifies: r.qualifies || asked(o), score: r.score, evidence: sc.evidenceStrength, relevance: sc.audienceRelevance, hoursToClose: sc.timeLeft, delayCost: delayCostOf(o.deadline, now, slotGapHours(pool, choices, now, env)), capacityPool: pool, expectedVolume: null, poorFit });
      await c.query(`update ov.opportunities set state = 'scored', score = $2, score_value = $3, qualifies = $4, trial_candidate = $5, updated_at = $6 where id = $1`, [o.id, { components: sc, reasons: r.reasons, modelVersion: model.version }, r.score, r.qualifies, r.trialCandidate, now]);
    }

    // Exploration share: where proven options exist in a pool, trials take at most the recorded share.
    const share = numOrNull(choices, "experiment.share", ["global"], now, env);
    const decision = deps.strategies.select(priorities, candidates, capacity);
    const selected = limitTrials(decision, candidates, comps, share);
    // A strong, time-sensitive item the ceiling left out may take the slot of committed work that has not gone out yet,
    // where that work loses little by running later (OD-02). The displaced work returns to selection for the next slot.
    for (const d of await displaceCommitted(c, priorities, candidates, comps, decision, capacity, choices, now, env)) {
      selected.push(d.lower);
      decision.overrides.push({ lower: d.lower, displacedPrimary: d.displaced, reason: d.reason });
    }

    // Each selected opportunity holds one slot of its own pool, as the strategy counted it. Its work for any further
    // account takes a slot of that account's own pool, in selection order; where the account has none left, that part
    // waits for the account's next slot while the rest goes ahead (OD-02: a ceiling, never a target).
    const left: Record<string, number> = { ...capacity };
    for (const id of selected) {
      const p = candidates.find((x) => x.id === id)!.capacityPool;
      left[p] = (left[p] ?? 0) - 1;
    }
    let created = 0;
    for (const id of selected) {
      const o = opps.find((x) => x.id === id)!;
      const cand = candidates.find((x) => x.id === id)!;
      const plan = plans.get(id)!;
      const own = plan.findIndex((d) => poolOf(d, o) === cand.capacityPool);
      let drafts: WorkOrderDraft[] = [];
      const taken: string[] = [];
      const waits: Wait[] = [...(cooled.get(id) ?? [])];
      for (const [i, d] of plan.entries()) {
        // A topic another opportunity took on this account earlier in this run cools down like one taken before.
        const cd = await cooldown(o, d);
        if (cd) {
          const wait = coolWait(o, d, cd);
          if (wait) waits.push(wait);
          continue;
        }
        const p = poolOf(d, o);
        if (i === own) drafts.push(d);
        else if ((left[p] ?? 0) > 0) {
          left[p]!--;
          taken.push(p);
          drafts.push(d);
        } else waits.push({ accountId: d.accountId, channel: d.channel, pool: p });
      }
      let trial = comps.get(id)!.trial;
      // Work for a country with no verified results yet is one bounded, labelled trial; more waits for its decision.
      const country = await countryTrialGate(c, o, drafts, choices, now, env);
      if (country.kind === "hold") {
        for (const p of taken) left[p]!++;
        await c.query(`update ov.opportunities set next_check_at = $2, decision = $3, updated_at = $4 where id = $1`, [id, new Date(now.getTime() + Math.min(recheck, hoursLeft(cand) * 3600 / 2 || recheck) * 1000), { reason: country.reason, ...(country.pool ? { pool: country.pool } : {}) }, now]);
        continue;
      }
      if (country.kind === "go") {
        drafts = country.drafts.map((d) => ({ ...d, meta: { ...d.meta, experiment: country.label } }));
        trial = trial || !country.label.scaled;
      }
      const n = await createWorkOrders(c, o, drafts, trial, now);
      created += n;
      for (const d of drafts) if (d.actionKind === "original" && d.accountId) topics.get(d.accountId)?.push({ topic: topicOf(o.angle), at: now, opp: id });
      const made = { selected: !!n, at: now.toISOString(), overrides: decision.overrides.filter((x) => x.lower === id), ...(country.kind === "go" ? { experiment: country.label } : {}) };
      if (!waits.length) {
        await c.query(`update ov.opportunities set state = $2, decision = $3, updated_at = $4 where id = $1`, [id, n ? "selected" : "scored", made, now]);
        continue;
      }
      // The accounts at their limit: the opportunity stays in selection for them, rechecked when the first of their
      // slots opens (never after its own window), and its expiry reads as capacity-limited, not as a missed window.
      const fallback = new Date(now.getTime() + Math.min(recheck, hoursLeft(cand) * 3600 / 2 || recheck) * 1000);
      const opens = waits.map((x) => freesAt[x.pool]).filter((d): d is Date => !!d && d > now).sort((a, b) => a.getTime() - b.getTime())[0];
      const next = opens && opens < fallback ? opens : fallback;
      const pool = waits[0]!.pool;
      await c.query(`update ov.opportunities set state = 'scored', next_check_at = $2, decision = $3, updated_at = $4 where id = $1`, [id, next, { ...made, partial: true, pool, reason: capacityReason[pool] ?? "the account's recorded ceiling is used for now: waits for its next slot", waiting: waits, ...(next === opens ? { slotOpensAt: opens.toISOString() } : {}) }, now]);
    }
    for (const d of decision.declined) {
      const cand = candidates.find((x) => x.id === d.id)!;
      const sc = comps.get(d.id)!;
      // Not ready (no granted channel, no verified destination) is not a decline: it is rechecked later.
      if (sc.placementReadiness < 1 && sc.evidenceStrength >= model.qualify.minEvidence && sc.audienceRelevance >= model.qualify.minRelevance) {
        const o = opps.find((x) => x.id === d.id)!;
        // A change to published content waits for a read of the page with its revision; that read brings it forward
        // (discover: liveStateRead), so the recheck below is only the fallback.
        const blind = o.work_kind === "modify_published" && !!o.meta?.liveUrl && !fctx.live?.has(String(o.meta.liveUrl)) && !o.meta?.stateHash;
        const awaiting = !o.destination_url && Array.isArray(o.meta?.awaitingDestination) ? (o.meta.awaitingDestination as string[]) : null;
        const reason = blind ? "not ready: waiting for a read of the live page and its revision" : awaiting ? `not ready: waiting for a healthy destination for ${awaiting.join(", ")}` : (held.get(o.id) ?? "not ready: no granted channel or verified destination");
        // What it waits for, exactly: the operations that would have to be allowed on an account (none listed when
        // permission is not the obstacle), and whether a verified page to send people to is missing.
        const needs = blind || held.has(o.id) ? null : { operations: awaiting ? [] : wouldNeed(o), destination: !!awaiting || (!!o.destination_url && !fctx.destinations.some((x) => x.url === o.destination_url)) };
        // The event that makes it ready brings it forward (a live read, a destination turning healthy); this fallback
        // recheck never lands after the item's own window closes.
        await c.query(`update ov.opportunities set next_check_at = $2, decision = $3 where id = $1`, [d.id, new Date(now.getTime() + Math.min(recheck, hoursLeft(cand) * 3600 / 2 || recheck) * 1000), { reason, priorityClass: priorityClass(priorities, cand.products), ...(needs ? { needs } : {}) }]);
      } else if (!cand.qualifies) {
        // The decline names the tests it failed (evidence, audience fit, risk), so the record says why, not only that.
        const failed = (why.get(d.id) ?? []).filter((x) => !x.startsWith("expected results unknown"));
        await c.query(`update ov.opportunities set state = 'declined', decision = $2, updated_at = $3 where id = $1`, [d.id, { reason: failed.length ? `${d.reason}: ${failed.join("; ")}` : d.reason, components: sc }, now]);
      }
      // A qualifying item left out for capacity (or displaced by a time-sensitive one) is not declined: it falls
      // through to the recheck below and stays eligible until its window closes.
    }
    // Qualifying but not selected (capacity full, outranked, or above the trial share): rechecked at the next cycle,
    // never forced in. The pool is recorded so learning can see qualifying work the ceiling held back. Where the pool
    // knows when its next slot opens, that is the recheck: everything held for that slot, a time-sensitive
    // lower-priority item included, competes for it in the same run (OD-02), instead of whichever wakes first.
    for (const cand of candidates) {
      if (selected.includes(cand.id) || !cand.qualifies) continue;
      const sc = comps.get(cand.id)!;
      if (sc.placementReadiness < 1) continue; // not ready: handled above
      const fallback = new Date(now.getTime() + Math.min(recheck, hoursLeft(cand) * 3600 / 2 || recheck) * 1000);
      const opens = freesAt[cand.capacityPool];
      const next = opens && opens > now && opens < fallback ? opens : fallback;
      await c.query(`update ov.opportunities set next_check_at = $2, decision = $3 where id = $1`, [cand.id, next, { reason: capacityReason[cand.capacityPool] ?? "capacity used by higher-ranked qualifying work", pool: cand.capacityPool, ...(next === opens ? { slotOpensAt: opens.toISOString() } : {}) }]);
    }
    const previewed = await makePreviews(c, previews, { fctx, model, priorities, select: deps.strategies.select, choices, visitsAvailable, now, env });
    return { kind: "done" as const, result: { candidates: candidates.length, selected: selected.length, workOrders: created, ...(previewed ? { previews: previewed } : {}), declined: decision.declined.length, overrides: decision.overrides.length } };
  });
}

/**
 * Private previews (D-055): the best-ranked opportunities that lack only an account are written in full and kept for
 * the team to use, at most preview.max_per_day of them on each channel (without that record, none). The opportunity itself stays where
 * it was, waiting for an account; the preview holds no slot, names no account and can never be sent (the database
 * refuses it). One preview per opportunity.
 */
async function makePreviews(
  c: pg.PoolClient,
  list: Array<{ o: OpportunityRow & { components: Record<string, number>; finding_ids: string[] }; draft: WorkOrderDraft }>,
  x: { fctx: FamilyContext; model: ScoringModel; priorities: PriorityRecord; select: (p: PriorityRecord, cands: Candidate[], cap: Record<string, number>) => SelectionDecision; choices: Awaited<ReturnType<typeof loadChoices>>; visitsAvailable: boolean; now: Date; env: "production" | "other" },
): Promise<number> {
  // A campaign's pieces are part of a proposal a person reads as a whole: each is written once, whatever the day's
  // limit for other previews.
  let pieces = 0;
  const campaignPieces = list.filter((p) => isCampaignPiece(p.o.meta));
  if (campaignPieces.length) {
    const have = new Set((await all(c, `select opportunity_id from ov.work_orders where preview and opportunity_id = any($1::uuid[]) and not (state = 'retired' and meta->>'retired' like 'evidence read again%')`, [campaignPieces.map((p) => p.o.id)])).map((r) => String(r.opportunity_id)));
    for (const p of campaignPieces) if (!have.has(p.o.id)) pieces += await createWorkOrders(c, p.o, [p.draft], false, x.now, true);
    list = list.filter((p) => !isCampaignPiece(p.o.meta));
  }
  // So is one a person asked for, once, whatever the day's number.
  const wanted = list.filter((p) => asked(p.o));
  if (wanted.length) {
    const have = new Set((await all(c, `select opportunity_id from ov.work_orders where preview and opportunity_id = any($1::uuid[]) and state <> 'retired'`, [wanted.map((p) => p.o.id)])).map((r) => String(r.opportunity_id)));
    for (const p of wanted) if (!have.has(p.o.id)) pieces += await createWorkOrders(c, p.o, [p.draft], false, x.now, true);
    list = list.filter((p) => !asked(p.o));
  }
  if (!list.length) return pieces;
  // Each channel has its own capacity and none waits for another (D-123). Drafts nobody has read yet hold nothing back.
  const capacityOfChannel = (channel: string) => numOrNull(x.choices, "preview.max_per_day", [`channel:${channel}`, "global"], x.now, x.env) ?? 0;
  // People asking for something now are answered first (D-121): every one of them, latest first, once each (D-123).
  const asking = list.filter((p) => p.draft.meta?.answering).sort((a, b) => new Date(b.o.deadline ?? 0).getTime() - new Date(a.o.deadline ?? 0).getTime());
  if (asking.length) {
    list = list.filter((p) => !p.draft.meta?.answering);
    const met = new Set((await all(c, `select meta->'answering'->>'who' as who from ov.work_orders where preview and meta ? 'answering'`)).map((r) => String(r.who).toLowerCase()));
    for (const p of asking) {
      const who = String((p.draft.meta!.answering as { who: string }).who).toLowerCase();
      if (!capacityOfChannel("x")) break;
      if (met.has(who) || !score(x.model, await components(c, p.o, [p.draft], x.fctx, x.now, null, x.visitsAvailable)).qualifies) continue;
      met.add(who);
      pieces += await createWorkOrders(c, p.o, [p.draft], false, x.now, true);
    }
  }
  if (!list.length) return pieces;
  // A preview retired because its evidence was read again and the opportunity changed (evidence-recheck.ts) was
  // written from the earlier reading: the opportunity may be previewed once more as it now stands. It still counts
  // toward the day it was made in.
  const dayAgo = new Date(x.now.getTime() - 24 * HOUR);
  const made = await all(c, `select opportunity_id, channel, created_at as at, created_at > $2 as recent, (coalesce(meta->>'campaignPiece', '') = 'true' or meta ? 'answering') as piece, (state = 'retired' and meta->>'retired' like 'evidence read again%') as superseded from ov.work_orders where preview and (opportunity_id = any($1::uuid[]) or created_at > $2) order by created_at`, [list.map((p) => p.o.id), dayAgo]);
  // Several families can raise a first email to the same page: one draft is written for it (D-107).
  const pitched = new Set((await all(c, `select distinct o.mention_target from ov.work_orders w join ov.opportunities o on o.id = w.opportunity_id where w.preview and w.channel = 'outreach' and o.mention_target is not null`)).map((r) => String(r.mention_target)));
  list = list.filter((p) => p.draft.channel !== "outreach" || !p.o.mention_target || !pitched.has(p.o.mention_target));
  const open = list.filter((p) => !made.some((m) => m.opportunity_id === p.o.id && !m.superseded));
  if (!open.length) return pieces;
  const today = (channel: string) => made.filter((m) => m.recent && !m.piece && m.channel === channel);
  const room = new Map([...new Set(open.map((p) => String(p.draft.channel)))].map((ch) => [ch, capacityOfChannel(ch) - today(ch).length] as const));
  const cands: Candidate[] = [];
  for (const p of open) {
    const sc = await components(c, p.o, [p.draft], x.fctx, x.now, null, x.visitsAvailable);
    const r = score(x.model, sc);
    cands.push({ id: p.o.id, products: p.o.products as Product[], qualifies: r.qualifies, score: r.score, evidence: sc.evidenceStrength, relevance: sc.audienceRelevance, hoursToClose: sc.timeLeft, delayCost: 0, capacityPool: "preview", expectedVolume: null });
  }
  let n = 0;
  const topics = new Set<string>();
  // Within a channel the best-ranked goes first; what finds its channel full is looked at again when that channel's
  // next place opens (D-122), not at its own next daily look.
  const ranked = x.select(x.priorities, cands, { preview: cands.length }).selected.map((id) => open.find((y) => y.o.id === id)!);
  const over = new Map<string, string[]>();
  for (const p of ranked) {
    const ch = String(p.draft.channel);
    if ((room.get(ch) ?? 0) <= 0) {
      over.set(ch, [...(over.get(ch) ?? []), p.o.id]);
      continue;
    }
    const page = ch === "outreach" ? p.o.mention_target : null;
    if (topics.has(topicOf(p.o.angle)) || (page && pitched.has(page))) continue;
    topics.add(topicOf(p.o.angle));
    if (page) pitched.add(page);
    n += await createWorkOrders(c, p.o, [p.draft], false, x.now, true);
    room.set(ch, room.get(ch)! - 1);
  }
  for (const [ch, ids] of over) {
    const first = today(ch)[0];
    const at = first ? new Date(new Date(first.at).getTime() + 24 * HOUR + 1000) : null;
    if (at) await c.query(`update ov.opportunities set next_check_at = $2 where id = any($1::uuid[]) and next_check_at > $2`, [ids, at]);
  }
  return n + pieces;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "another site";
  }
}

/**
 * Opportunities past their deadline expire. A viable one that expired while capacity and permission existed is a
 * missed window with the stage where it stalled, a defect and a regression case. One that expired while waiting
 * for a person is recorded as expired in review, not as a defect (handled where review items expire).
 */
export async function expireOpportunities(c: pg.PoolClient, now: Date): Promise<number> {
  const expired = await all(c, `update ov.opportunities set state = 'expired', updated_at = $1 where state in ('detected', 'scored') and deadline is not null and deadline < $1 returning id, qualifies, decision`, [now]);
  for (const e of expired) {
    if (!e.qualifies) continue;
    // Capacity was full with higher-ranked qualifying work: not a missed window (no slot existed); learning reads
    // these as capacity-limited days when it reviews the posting ceiling.
    if (e.decision?.pool) continue;
    const notReady = String(e.decision?.reason ?? "").startsWith("not ready");
    const stage = notReady ? "readiness" : "selection";
    await c.query(`insert into ov.missed_windows (opportunity_id, stage, reason) values ($1, $2, $3)`, [e.id, stage, e.decision?.reason ?? "qualified but not selected before its deadline"]);
    await c.query(`insert into ov.defects (kind, subject, detail, regression_case) values ('missed_window', $1, $2, $3)`, [e.id, { stage }, `missed-window:${e.id}`]);
  }
  return expired.length;
}

function hoursLeft(c: Candidate): number {
  return c.hoursToClose ?? 0;
}

/**
 * A person pressed "Go after it" on the Opportunities page (D-120). It is written at the next pass: it draws on no
 * daily number and waits for no better-ranked work. Every check on what is written and sent still applies.
 */
const asked = (o: { meta?: Record<string, any> | null }): boolean => !!o.meta?.asked;

function poolOf(d: WorkOrderDraft, o: OpportunityRow): string {
  if (asked(o) && d.actionKind === "original") return poolKey("asked", o.id, d.channel);
  if (d.actionKind === "newsletter" || d.actionKind === "return_campaign") return poolKey("newsletter", d.accountId, d.audience.segment ?? "all");
  if (d.actionKind === "cold_outreach") return poolKey("outreach", d.accountId);
  // An answer sent privately to a person's own request (a journalist's call for quotes) is neither a new post nor cold
  // contact: it draws on no posting or outreach ceiling, and each one waits for review A, so people set the pace.
  if (d.actionKind === "requested_item" && d.channel === "outreach") return poolKey("respond", d.accountId);
  if (d.actionKind === "paid_launch") return poolKey("paid", d.accountId);
  if (d.actionKind === "internal" || o.work_kind === "ticket") return poolKey("internal", o.family);
  // A change to something already published is not a new post: it draws on no posting ceiling. Its only limit is
  // that one change per live target is in flight at a time (each waits for review B while it applies).
  // A change that is itself an experiment on the asset (new packaging for a video) also waits until the previous change
  // has been measured, so the next one follows its result.
  if (d.actionKind === "modify_published") return poolKey(d.meta?.afterMeasured === true ? "modify_after" : "modify", d.accountId, d.liveTarget?.assetId ?? o.id);
  return poolKey("post", d.accountId, d.channel);
}

/** A pool's free slots now, why there are none, and (where the ceiling is a rolling count) when the next one opens. */
async function capacityOf(c: pg.PoolClient, pool: string, choices: Awaited<ReturnType<typeof loadChoices>>, now: Date, env: "production" | "other"): Promise<{ slots: number; reason?: string; freesAt?: Date }> {
  const [kind, account, ...restParts] = poolParts(pool);
  const rest = restParts.join(":");
  if (kind === "internal" || kind === "respond" || kind === "asked") return { slots: 1000 };
  if (kind === "modify" || kind === "modify_after") {
    const states = kind === "modify_after" ? ["queued", "producing", "checking", "repairing", "eligible", "scheduled", "measuring"] : ["queued", "producing", "checking", "repairing", "eligible", "scheduled"];
    const open = Number((await one(c,
      `select (select count(*) from ov.work_orders where account_id = $1 and action_kind = 'modify_published' and meta->'liveTarget'->>'assetId' = $2 and state = any($3))
            + (select count(*) from ov.actions where account_id = $1 and kind = 'modify_published' and live_target->>'assetId' = $2 and state in ('eligible', 'pending_review', 'scheduled', 'dispatching', 'submitted', 'uncertain')) as n`, [account, rest, states]))!.n);
    return open ? { slots: 0, reason: kind === "modify_after" ? `a change to ${rest} is in progress or still being measured` : `a change to ${rest} is already in progress` } : { slots: 1 };
  }
  if (kind === "unplanned") return { slots: 0, reason: "no granted channel for this work" };
  if (kind === "post") {
    const ceiling = numOrNull(choices, "posting.max_per_day", [`account:${account}`, `channel:${rest}`], now, env);
    if (ceiling === null) return { slots: 0, reason: `no recorded posting ceiling for ${account}` };
    const since = new Date(now.getTime() - 24 * HOUR);
    const counted = `from ov.actions where account_id = $1 and kind in ('original') and created_at > $2 and state not in ('voided', 'retired', 'declined', 'skipped', 'expired')`;
    const used = Number((await one(c, `select count(*)::int n ${counted}`, [account, since]))!.n);
    // Work orders still in production count as the posts they will become; other kinds on the account (an issue, a
    // placement's companion push) draw on their own ceilings, not on the posting one.
    const wo = Number((await one(c, `select count(*)::int n from ov.work_orders where account_id = $1 and channel = $2 and action_kind = 'original' and state in ('queued', 'producing', 'checking', 'repairing') and created_at > $3`, [account, rest, since]))!.n);
    const slots = Math.max(0, ceiling - used - wo);
    return { slots, freesAt: slots ? undefined : await opensAt(c, `select created_at as at ${counted} order by created_at, id`, [account, since], used + wo - ceiling) };
  }
  if (kind === "outreach") {
    const ceiling = numOrNull(choices, "outreach.max_new_per_day", [`account:${account}`], now, env);
    if (ceiling === null) return { slots: 0, reason: `no recorded outreach volume for ${account}` };
    const since = new Date(now.getTime() - 24 * HOUR);
    const used = Number((await one(c, `select count(*)::int n from ov.sequences where account_id = $1 and created_at > $2`, [account, since]))!.n);
    const slots = Math.max(0, ceiling - used);
    return { slots, freesAt: slots ? undefined : await opensAt(c, `select created_at as at from ov.sequences where account_id = $1 and created_at > $2 order by created_at, id`, [account, since], used - ceiling) };
  }
  if (kind === "paid") {
    // Paid proposals: the open list is sized by its operating choice (decided proposals, not a quota).
    const max = numOrNull(choices, "paid.max_open_proposals", ["global"], now, env);
    if (max === null) return { slots: 0, reason: "no recorded limit for open paid proposals" };
    const open = Number((await one(c, `select count(*)::int n from ov.paid_proposals where kind = 'campaign' and state in ('draft', 'waiting')`))!.n);
    const wo = Number((await one(c, `select count(*)::int n from ov.work_orders where action_kind = 'paid_launch' and state in ('queued', 'producing', 'checking', 'repairing')`))!.n);
    return { slots: Math.max(0, max - open - wo), reason: open + wo >= max ? `${open} open paid proposals of ${max}` : undefined };
  }
  if (kind === "newsletter") {
    const days = numOrNull(choices, "newsletter.min_days_between_issues", spacingScopes(account ?? "", rest), now, env);
    if (days === null) return { slots: 0, reason: `no recorded newsletter frequency for ${rest}` };
    const last = await one(c, `select max(created_at) at from ov.actions where account_id = $1 and kind in ('newsletter', 'return_campaign') and payload->>'segment' = $2 and state not in ('voided', 'retired', 'declined', 'skipped')`, [account, rest]);
    const ok = !last?.at || now.getTime() - new Date(last.at).getTime() >= days * 24 * HOUR;
    return ok ? { slots: 1 } : { slots: 0, reason: `segment ${rest} had an issue within ${days} days`, freesAt: new Date(new Date(last!.at).getTime() + days * 24 * HOUR) };
  }
  return { slots: 0, reason: `unknown pool ${pool}` };
}

/**
 * When a rolling one-day ceiling opens its next slot: the moment the (excess + 1)th oldest counted item leaves the
 * day. Unknown (undefined) when work still in production is what fills the pool, since it has not been counted yet.
 */
async function opensAt(c: pg.PoolClient, ordered: string, params: unknown[], excess: number): Promise<Date | undefined> {
  const row = await one(c, `${ordered} offset $${params.length + 1} limit 1`, [...params, Math.max(0, excess)]);
  return row?.at ? new Date(new Date(row.at).getTime() + 24 * HOUR) : undefined;
}

/**
 * Share of an item's value lost if it waits for the pool's next slot: the part of its remaining window that one slot
 * gap uses up (value spread evenly over the window), at least 0.05 (every wait costs a little) and all of it when the
 * wait would close the window. Open-ended work loses the minimum. Starting rule, labelled (DECISIONS D-026).
 */
export function delayCostOf(deadline: Date | string | null, now: Date, gapHours: number): number {
  if (!deadline) return 0.05;
  const h = (new Date(deadline).getTime() - now.getTime()) / HOUR;
  if (h <= gapHours) return 1;
  return Math.min(1, Math.max(0.05, gapHours / h));
}

/** Hours between one slot of a pool and the next: the account's recorded posting gap, else a day over its ceiling. */
function slotGapHours(pool: string, choices: Awaited<ReturnType<typeof loadChoices>>, now: Date, env: "production" | "other"): number {
  const [kind, account, ...rest] = poolParts(pool);
  if (kind !== "post") return 24;
  const scopes = [`account:${account}`, `channel:${rest.join(":")}`];
  const gap = numOrNull(choices, "posting.min_gap_minutes", scopes, now, env);
  if (gap !== null && gap > 0) return gap / 60;
  const ceiling = numOrNull(choices, "posting.max_per_day", scopes, now, env);
  return ceiling !== null && ceiling > 0 ? 24 / ceiling : 24;
}

/**
 * The override rule (OD-02) applied to committed work. Where a post pool has no free slot, a qualifying, time-sensitive
 * lower-priority item that the strategy left out may take the slot of a post already produced but not yet sent, when
 * the rule holds against that post: the item's evidence, relevance and closing window, and the post's low cost of
 * waiting. The post is retired with its reason, its work order closes and its opportunity returns to selection, so it
 * runs at the next slot that opens (it is not declined). The ceiling stays as recorded: one slot changes hands. At most
 * one exchange per pool per run; nothing waiting for a person and nothing already dispatching is touched.
 */
async function displaceCommitted(c: pg.PoolClient, rec: PriorityRecord, cands: ReadonlyArray<Candidate>, comps: Map<string, ScoreComponents & { trial: boolean }>, decision: SelectionDecision, capacity: Record<string, number>, choices: Awaited<ReturnType<typeof loadChoices>>, now: Date, env: "production" | "other"): Promise<Array<{ lower: string; displaced: string; reason: string }>> {
  const out: Array<{ lower: string; displaced: string; reason: string }> = [];
  const waiting = cands.filter((x) => x.qualifies && !x.poorFit && !decision.selected.includes(x.id) && x.hoursToClose !== null && priorityClass(rec, x.products) !== "primary" && comps.get(x.id)!.placementReadiness >= 1 && x.capacityPool.startsWith("post:") && capacity[x.capacityPool] === 0);
  const pools = [...new Set(waiting.map((x) => x.capacityPool))];
  for (const pool of pools) {
    const [, account, ...rest] = poolParts(pool);
    const gapHours = slotGapHours(pool, choices, now, env);
    const committed = await all(c,
      `select a.id, a.work_order_id, o.id as opportunity_id, o.deadline, o.score_value
         from ov.actions a join ov.work_orders w on w.id = a.work_order_id join ov.opportunities o on o.id = w.opportunity_id
        where a.account_id = $1 and a.channel = $2 and a.kind = 'original' and a.state in ('eligible', 'scheduled') and a.wake_at > $3 and a.created_at > $4
        for update of a skip locked`, [account, rest.join(":"), now, new Date(now.getTime() - 24 * HOUR)]);
    const victims = committed.map((v) => ({ ...v, delayCost: delayCostOf(v.deadline, now, gapHours) })).sort((a, b) => a.delayCost - b.delayCost || Number(a.score_value ?? 0) - Number(b.score_value ?? 0) || String(a.id).localeCompare(String(b.id)));
    for (const l of waiting.filter((x) => x.capacityPool === pool).sort((a, b) => (a.hoursToClose ?? 0) - (b.hoursToClose ?? 0))) {
      const v = victims.find((x) => lowerMayGoFirst(rec, l, x));
      if (!v) continue;
      const reason = `evidence ${l.evidence}, relevance ${l.relevance}, closes in ${Math.round(l.hoursToClose ?? 0)}h; the committed post loses ${v.delayCost.toFixed(2)} by running at the next slot`;
      const r = await c.query(`update ov.actions set state = 'retired', state_reason = $2 where id = $1 and state in ('eligible', 'scheduled')`, [v.id, `gave its slot to time-sensitive work; runs at the next slot (${reason})`.slice(0, 500)]);
      if (!r.rowCount) continue;
      await c.query(`update ov.work_orders set state = 'retired', meta = meta || $2, updated_at = $3 where id = $1`, [v.work_order_id, { retired: "gave its slot to time-sensitive work; its opportunity runs at the next slot", displaced: true }, now]);
      await c.query(`update ov.opportunities set state = 'scored', next_check_at = $2, decision = $3, updated_at = $2 where id = $1`, [v.opportunity_id, now, { reason: "runs later: a time-sensitive opportunity went first", displacedBy: l.id, pool }]);
      out.push({ lower: l.id, displaced: v.opportunity_id, reason });
      break;
    }
  }
  return out;
}

async function components(c: pg.PoolClient, o: OpportunityRow & { components: Record<string, number>; finding_ids: string[] }, drafts: WorkOrderDraft[], fctx: FamilyContext, now: Date, minSample: number | null, visitsAvailable: boolean): Promise<ScoreComponents & { trial: boolean }> {
  const f = o.finding_ids.length ? await one(c, `select avg(evidence_strength)::float as e, max(observed_at) as last from ov.findings f where id = any($1) and ${standsSql("f")}`, [o.finding_ids]) : null;
  const ageH = f?.last ? (now.getTime() - new Date(f.last).getTime()) / HOUR : 0;
  const evidence = Math.max(0, Math.min(1, (o.components.evidenceStrength ?? f?.e ?? 0.5) * (ageH > 24 * 14 ? 0.7 : 1)));
  const destOk = !o.destination_url || fctx.destinations.some((d) => d.url === o.destination_url);
  const readiness = drafts.length > 0 && destOk && drafts.every((d) => !d.destinationUrl || fctx.destinations.some((x) => x.url === d.destinationUrl)) ? 1 : 0;
  const first = drafts[0];
  // Expected qualified results only from verified results of comparable past work: the same channel and the same
  // product, so effort between the primaries and across channels follows what each actually delivered (OD-01).
  // Work with no product evidence compares with the same family on the same channel. Without a usable visits
  // source the estimate is unknown, never zero (missing data is not poor performance).
  const products: string[] = o.products ?? [];
  const stats = first && visitsAvailable ? await one(c,
    `with per as (
       select a.id, count(v.*) filter (where v.qualified) as q
         from ov.actions a join ov.work_orders w on w.id = a.work_order_id
         left join ov.visits v on v.action_id = a.id and v.counted
        where a.state = 'verified' and a.channel = $2 and a.evidence_class = $3
          and (case when cardinality($4::text[]) > 0 then w.products && $4::text[] else w.family = $1 end)
        group by a.id)
     select count(*)::int n, avg(q)::float mean, coalesce(stddev_samp(q), 0)::float sd from per`, [o.family, first.channel, o.evidence_class, products]) : null;
  // Below the recorded minimum sample an estimate is not formed: the item is a limited, labelled trial.
  const expected = stats && minSample !== null && stats.n >= minSample ? { mean: stats.mean, sd: stats.sd } : null;
  return {
    evidenceStrength: evidence,
    audienceRelevance: o.components.audienceRelevance ?? 0.5,
    placementReadiness: readiness,
    timeLeft: o.deadline ? Math.max(0, (new Date(o.deadline).getTime() - now.getTime()) / HOUR) : null,
    expectedQualified: expected,
    learningValue: o.components.learningValue ?? (expected ? 0.3 : 0.8),
    risk: o.components.risk ?? 0.1,
    cost: o.components.cost ?? 0.2,
    opportunityCost: 0,
    reach: typeof o.meta?.reach === "number" ? o.meta.reach : null,
    asksNow: !!first?.meta?.answering || o.meta?.findingKind === "request",
    trial: expected === null,
  };
}

/**
 * Where proven options exist in a pool, trials take at most the recorded exploration share of what was selected.
 * The trials kept are the ones that cannot wait: the soonest-closing window first, then the strategy's own order.
 * One held back is rechecked at the next cycle while its window is open. A proven item that a held-back trial had
 * displaced (the time-sensitive override) takes its slot back, so the share never leaves a slot empty.
 */
export function limitTrials(decision: Pick<SelectionDecision, "selected" | "overrides">, cands: ReadonlyArray<Candidate>, comps: Map<string, { trial: boolean }>, share: number | null): string[] {
  const byId = new Map(cands.map((c) => [c.id, c]));
  const byPool = new Map<string, string[]>();
  for (const id of decision.selected) {
    const p = byId.get(id)!.capacityPool;
    byPool.set(p, [...(byPool.get(p) ?? []), id]);
  }
  const closes = (id: string) => byId.get(id)!.hoursToClose ?? Number.POSITIVE_INFINITY;
  const out: string[] = [];
  for (const [, ids] of byPool) {
    const proven = ids.filter((id) => !comps.get(id)!.trial);
    const trials = ids.filter((id) => comps.get(id)!.trial);
    if (!proven.length || share === null) {
      out.push(...ids); // no proven option yet: every qualifying item is a limited, labelled trial
      continue;
    }
    const maxTrials = Math.max(1, Math.floor(share * ids.length));
    const kept = [...trials].sort((a, b) => closes(a) - closes(b)).slice(0, maxTrials); // stable: ties keep strategy order
    out.push(...proven, ...trials.filter((id) => kept.includes(id)));
    for (const o of decision.overrides) {
      if (trials.includes(o.lower) && !kept.includes(o.lower) && comps.get(o.displacedPrimary)?.trial === false && !out.includes(o.displacedPrimary)) out.push(o.displacedPrimary);
    }
  }
  return out;
}

/** The topic of a piece of work for the repeat-topic cooldown: its opportunity's angle without case, spacing or punctuation. */
export function topicOf(angle: string | null | undefined): string {
  return String(angle ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/**
 * The drafts for accounts this opportunity has no work order on yet. A work order that gave its slot to time-sensitive
 * work (displaceCommitted) does not count: that account's work is planned again for its next slot.
 */
async function notYetPlanned(c: pg.PoolClient, opportunityId: string, drafts: WorkOrderDraft[]): Promise<WorkOrderDraft[]> {
  if (!drafts.length) return drafts;
  const made = await all(c, `select account_id, channel, operation from ov.work_orders where opportunity_id = $1 and not preview and not (state = 'retired' and coalesce(meta->>'displaced', '') = 'true')`, [opportunityId]);
  return drafts.filter((d) => !made.some((m) => (m.account_id ?? null) === (d.accountId ?? null) && m.channel === d.channel && m.operation === d.operation));
}

/** Work orders through the work-order seller gate, before any content is generated. */
export async function createWorkOrders(c: pg.PoolClient, o: OpportunityRow, drafts: WorkOrderDraft[], trial: boolean, now: Date, preview = false): Promise<number> {
  let n = 0;
  for (const d of drafts) {
    const dests = d.destinationUrl ? await all(c, `select * from ov.destinations where url = $1`, [d.destinationUrl]) : [];
    const gate = evaluateSellerRule("work_order", {
      objective: o.objective,
      products: o.products as Product[],
      creative: { text: o.angle, ctas: [], links: d.destinationUrl ? [d.destinationUrl] : [] },
      targeting: { intents: d.audience.intents, descriptors: d.audience.descriptors, sellerOnly: d.audience.sellerOnly, expansion: { lookalike: false, broadMatch: false, interestExpansion: false } },
      destinations: dests.map((x): RenderedDestination => ({ requestedUrl: x.url, redirectChain: x.redirect_chain ?? [], finalUrl: x.final_url ?? x.url, title: x.title ?? "", mainOffer: x.main_offer ?? "", primaryCtas: x.primary_ctas ?? [], navLinks: [], directoryClass: x.destination_class })),
    });
    const g = await one(c, `insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome, violations) values ('work_order', 'opportunity', $1, $2, $3, $4, $5, $6) returning id`, [o.id, gate.subjectHash, gate.ruleVersion, gate.passed, gate.outcome, JSON.stringify(gate.violations)]);
    const state = gate.outcome === "pass" ? "queued" : "retired";
    const wo = await one(
      c,
      `insert into ov.work_orders (opportunity_id, family, channel, account_id, kind, audience, evidence, angle, destination_url, mention_target, measurement, role, next_decision_at, state, work_order_gate_id, is_trial, evidence_class, operation, form, action_kind, variant, meta, products, objective, preview)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25) returning id`,
      [o.id, o.family, d.channel, d.accountId, o.work_kind, d.audience, { findingIds: o.finding_ids }, o.angle, d.destinationUrl, d.mentionTarget, d.measurement, d.role, now, state, g!.id, trial, o.evidence_class, d.operation, d.form, d.actionKind, d.variant ?? {}, { ...d.meta, recipients: d.recipients ?? [], conversationId: d.conversationId ?? null, liveTarget: d.liveTarget ?? null, locale: o.locale }, o.products, o.objective, preview],
    );
    if (state === "queued") {
      await enqueue(c, { key: `produce:${wo!.id}`, class: "produce", payload: { workOrderId: wo!.id, channel: d.channel, accountId: d.accountId, family: o.family }, dueAt: now, fairnessKey: `produce:${d.channel}` });
      n++;
    }
  }
  return n;
}
