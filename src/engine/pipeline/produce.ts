/**
 * Production of one work order: strategist (with validated lessons applied), who writes the creative brief from the
 * evidence → copywriter with targeted repair from machine-readable defects → network validators → a reviewer in
 * fresh context (facts and policy) → an editor in fresh context (is it worth publishing: it can send the piece back
 * or turn it down entirely, D-070) → the seller-rule classifier (second check, can only add a block) → an immutable
 * asset version → the audience seller gate → the outbox.
 * Replies and changes to published content are created like any other action and are held at dispatch by the
 * policy engine (reviews A and B, rule C, purchases). Nothing here can release a hold.
 */
import { spacingScopes } from "./newsletter-spacing";
import { linkField, promiseDefects, reachDefects, textWithDestination } from "../../providers/link-delivery";
import { evidenceStateSql } from "./exploration";
import { workAwaitsEvidence } from "../evidence-rule";
import { standsSql } from "../../families/evidence";
import { textLength, type LengthRule } from "../../providers/text-length";
import type pg from "pg";
import type { Handler, JobCtx } from "../runner";
import { LeaseLost } from "../jobs";
import { envClass } from "../deps";
import { all, one } from "../../db/pool";
import { loadChoices, num, numOrNull } from "../choices";
import { refusalBeforeCall, runRole, RoleRefused, type RoleRun, type Tier } from "../../roles/harness";
import { MODEL_REVIEWS } from "../model-review";
import { evaluateSellerRule, validateNoRecruitmentSteps, type CtaType } from "../../core/policy/seller-rule";
import { familyById } from "../../families/registry";
import type { AssetDraftContent, Defect, WorkOrderDraft } from "../../families/types";
import { contentHashOf, createAction } from "../outbox";
import { openException, resolveModelWaits } from "../exceptions";
import type { ActionKind, ChannelId, Product, RequirementKind } from "../../core/types";
import type { ActionRow } from "../action-model";
import { untrusted, adCreativeDefects, briefDefects, cleanBrief, foreignUrls, recordUrls, ROLE_SPECS, type CreativeBriefT, type RoleId, type RoleOutput } from "../../roles/specs";
import { editorialDecision, editorRepairs, fillerDefects, type EditorialDecision } from "../../core/editorial";
import { briefContextFor, taughtInput } from "./brief-context";
import { codeBrief } from "./code-brief";
import { chooseVariant, DIMENSIONS } from "./variants";
import { nextSendTime } from "./timing";
import { openSequence, recontactHold } from "./sequences";
import { draftPaidProposal, paidCapacity, preflightFrom } from "./paid";
import { complianceFooter, type Requirement, type SenderIdentity } from "../../core/policy/contact-eligibility";
import { SETUP_PATH } from "../../core/setup-settings";
import { neutralReminder, quotedPitchLines } from "../../core/policy/approvals";
import { itemInMessageDefects } from "../requested-items";
import { attachMedia, mediaPlanFor, mediaPreflight, mediaRequestFields, type ImageStepResult } from "../../media/pipeline";
import { americanSpellings, BRITISH_LOCALES, britishForm } from "../../core/spelling";
import { claimDefects, creativeFields, eventSummary, factStatement, materialFact, offerDefects, offerExpired } from "../../families/claims";
import { disclosureLine } from "../../families/kit";
import { BULK_EMAIL_KINDS, chooseRecipients, type RecipientChoice } from "./contacts-sync";
import { SELLER_ONLY_PRODUCTS } from "../../core/types";
import { namedSellerStatus } from "../seller-status";
import { attachQrToWorkOrder } from "../../measurement/links";
import { classifierText, otherSurfaces, outgoingSurface, surfaceHash } from "../../core/clearance";
import { isNoModel, recordClearance } from "../clearance";
import { existingContentOf, readContent, retireOpportunity, retirePage, withContentBlock } from "../content-clearance";

/** The disclosure a creator pitch asks for, written in code (never left to the model). */
export const CREATOR_DISCLOSURE_REQUEST = "If you mention Legiit, please say in the video and its description that it is a collaboration with Legiit.";

/** The "Needs attention" item while cold outreach waits for the sender identity, naming where the owner records it. */
export function senderMissingException(missing: string, workOrderId: string) {
  return {
    kind: "outreach_sender_identity", scope: "outreach",
    summary: `Cold outreach waits: ${missing} is not recorded, and the recipients' rules require it.`,
    tried: [workOrderId],
    ifNoAnswer: "Outreach drafts wait; every other kind of work continues.",
    smallestFix: `${SETUP_PATH} → Outreach sender identity: record the sender's name, postal address and reply address (setting outreach.sender).`,
  };
}

export const produceHandler: Handler = Object.assign(produce, {
  /** Out of attempts: the work order is blocked with the reason instead of waiting in 'producing' with no job. */
  onDead: async (c: import("pg").PoolClient, job: { id: string; payload: Record<string, unknown> }, error: string, now: Date) => {
    // A person's wording for a piece that waits for approval could not be checked (D-104): the piece is as it was
    // before the edit, and the version in its entry stands.
    const restored = await c.query(
      `update ov.work_orders set state = 'scheduled', meta = (meta - 'personEdit' - 'editOf') || $3, updated_at = $4 where id = $1 and state = 'producing' and producing_job = $2 and not preview and meta ? 'editOf'`,
      [String(job.payload.workOrderId), job.id, { editRefused: { at: now.toISOString(), defects: [{ code: "not_checked", detail: error.slice(0, 300) }] } }, now],
    );
    if (restored.rowCount) return;
    await c.query(`update ov.work_orders set state = 'blocked', meta = meta || $3, updated_at = $4 where id = $1 and state = 'producing' and producing_job = $2`, [String(job.payload.workOrderId), job.id, { blocked: { reason: "production failed", job: job.id, error: error.slice(0, 500) } }, now]);
  },
});

/** What stands where a review's result is read when no model reviewed the piece: nothing found, and no run to name. */
const NOT_REVIEWED = { runId: null, certHash: null, tier: null, defects: [], output: { pass: true, score: 0, defects: [] } } as unknown as RoleRun<RoleOutput<"reviewer">>;

/**
 * A person's wording for a piece that waits for approval (rework.ts, D-104) either takes the earlier version's place
 * in its entry or changes nothing. Whatever else this attempt came to (a wait for a model or for setup, a piece the
 * checks retired or blocked), the piece is put back as it was before the edit with what was found: the earlier
 * version stands in its entry and can be decided, and the person can give their wording again.
 */
async function produce(ctx: Parameters<Handler>[0]): Promise<Awaited<ReturnType<Handler>>> {
  const out = await produceOnce(ctx);
  const now = ctx.deps.clock.now();
  const why = out.kind === "defer" ? out.reason : out.kind === "dead" ? out.error : null;
  const restored = await ctx.tx("ov_app", (c) =>
    c.query(
      `update ov.work_orders
          set state = 'scheduled', producing_job = null, updated_at = $5,
              meta = (meta - 'personEdit' - 'editOf' - 'retired' - 'blocked' - 'modelWait')
                || jsonb_build_object('editRefused', jsonb_build_object('at', $2::text, 'by', meta->'editOf'->>'by', 'defects',
                     jsonb_build_array(jsonb_build_object('code', $3::text, 'detail', left(coalesce(meta->>'retired', meta->'blocked'->>'reason', $4::text, ''), 300)))))
        where id = $1 and not preview and meta ? 'editOf' and (producing_job = $6 or (producing_job is null and state = 'queued'))`,
      [String(ctx.job.payload.workOrderId), now.toISOString(), out.kind === "done" ? "not_usable" : "not_checked", why, now, ctx.job.id],
    ),
  );
  return restored.rowCount ? { kind: "done", result: { editRefused: [out.kind === "done" ? "not_usable" : "not_checked"], ...(why ? { why } : {}) } } : out;
}

async function produceOnce(ctx: Parameters<Handler>[0]): Promise<Awaited<ReturnType<Handler>>> {
  const { deps } = ctx;
  const now = deps.clock.now();
  const env = envClass(deps);
  const woId = String(ctx.job.payload.workOrderId);
  const wo = await ctx.tx("ov_app", async (c) => {
    const w = await one(c, `select * from ov.work_orders where id = $1 for update`, [woId]);
    // This job's earlier attempt claimed the work order and then failed or died; this attempt resumes it. A replayed
    // dead job resumes the work order its last attempt blocked.
    const resumes = w?.producing_job === ctx.job.id && (w.state === "producing" || (w.state === "blocked" && w.meta?.blocked?.job === ctx.job.id));
    if (!w || !(["queued", "repairing"].includes(w.state) || resumes)) return null;
    // What was kept from a public page under an earlier evidence rule is read again before anything is written from
    // it (evidence-rule.ts): this work order waits for that reading, unclaimed.
    if (await workAwaitsEvidence(c, woId)) return { waits: num(await loadChoices(c), "scheduler.pulse_interval_seconds", [], now, env) };
    await c.query(`update ov.work_orders set state = 'producing', producing_job = $3, updated_at = $2 where id = $1`, [woId, now, ctx.job.id]);
    return w;
  });
  if (!wo) return { kind: "done", result: { skipped: "not queued" } };
  if (typeof wo.waits === "number") return { kind: "defer", dueAt: new Date(now.getTime() + wo.waits * 4 * 1000), wake: "evidence", reason: "its source page is being read again under the current evidence rule" };
  const family = familyById(wo.family);
  if (!family) return { kind: "dead", error: `unknown family ${wo.family}` };

  const loaded = await ctx.tx("ov_app", async (c) => {
    const opp = wo.opportunity_id ? await one(c, `select * from ov.opportunities where id = $1`, [wo.opportunity_id]) : null;
    const findings = opp?.finding_ids?.length ? await all(c, `select id, kind, quote, url, meta->>'who' as who, meta->>'wants' as wants, meta->>'signal' as signal from ov.findings f where id = any($1) and ${standsSql("f")}`, [opp.finding_ids]) : [];
    // What people taught Overvoid, the current strategy's reading of this product and the piece's campaign (D-070).
    const context = await briefContextFor(c, wo, opp);
    // A campaign's piece links to the verified page its plan names (D-092). A piece queued before that rule, or before
    // the page was verified, is brought in line here, before anything reads its destination. A piece that carries no
    // link stays without one.
    const page = context.planned?.page ?? null;
    if (page && wo.destination_url && page !== wo.destination_url) {
      await c.query(`update ov.work_orders set destination_url = $2, updated_at = $3 where id = $1`, [wo.id, page, now]);
      if (opp) await c.query(`update ov.opportunities set destination_url = $2, updated_at = $3 where id = $1`, [opp.id, page, now]);
      wo.destination_url = page;
    }
    // Its angle reaches every role in the words its campaign's screen uses, never in the planner's own ids.
    if (context.angle) wo.angle = context.angle;
    const { factRows, facts } = await verifiedFactsFor(c, wo, now);
    const factValues = new Map<string, unknown>(factRows.map((f) => [f.key as string, f.value]));
    // Event work states its record as it stands now: a copy written again after the record changed says the new thing.
    const eventNow = wo.meta?.event && wo.meta?.milestone ? factRows.find((f) => f.key === wo.meta.event) : null;
    if (eventNow) wo.angle = eventSummary(String(wo.meta.milestone), String(eventNow.key), eventNow.value);
    // Lessons in force: every active lesson for this account, channel or family, whenever it was learned. Time does not
    // end a lesson; the learning pass re-evaluates each one and changes it only on evidence (D-047).
    // OD-09/OD-10: learning never writes a lesson worded as recruitment (learn.ts validates every version), and one that
    // reaches the table by any other path is skipped here: it is never shown to a model, chosen as a variant or applied.
    const lessons = (deps.strategies.applyLessons
      ? await all(c, `select id, statement, dimension, prefer, baseline from ov.lessons where status = 'active' and evidence_class = $1 and scope = any($2) order by created_at desc`, [wo.evidence_class, [`account:${wo.account_id}`, `account:${wo.account_id}:family:${wo.family}`, `channel:${wo.channel}`, `family:${wo.family}`, "global"]])
      : []
    ).filter((l) => validateNoRecruitmentSteps([{ id: String(l.id), description: `${l.statement ?? ""} ${typeof l.prefer?.arm === "string" ? l.prefer.arm : ""}` }]).length === 0);
    const account = wo.account_id ? await one(c, `select identity, meta from ov.accounts where id = $1`, [wo.account_id]) : null;
    const audienceRow = wo.audience?.segment ? await one(c, `select * from ov.audiences where id = $1`, [wo.audience.segment]) : null;
    const choices = await loadChoices(c);
    const senderRow = OUTREACH_KINDS.has(wo.action_kind) ? await one(c, `select value from ov.settings where key = 'outreach.sender'`) : null;
    return { opp, findings, facts, factValues, lessons, account, audienceRow, choices, context, sender: (senderRow?.value ?? null) as Partial<SenderIdentity> | null };
  });
  const { opp, findings, facts, factValues, lessons, account, audienceRow, choices, context } = loaded;
  // Work made from a page, a video or an episode that already exists starts with who that content speaks to: the
  // seller-rule classifier reads it before anything is drafted, rendered or scheduled (content-clearance.ts).
  const existing = await ctx.tx("ov_app", (c) => existingContentOf(c, { ...opp?.meta, ...(wo.meta?.before ? { before: wo.meta.before } : {}) }));
  if (existing) {
    let verdict: Awaited<ReturnType<typeof readContent>>;
    try {
      verdict = await readContent(ctx, existing);
    } catch (e) {
      if (!isNoModel(e)) throw e;
      return waitForModel(ctx, wo, e, now, env);
    }
    if (verdict.kind === "recruits") {
      const reason = verdict.reason;
      await ctx.tx("ov_app", async (c) => {
        const gate = withContentBlock(evaluateSellerRule("intake", { objective: wo.objective ?? opp?.objective, products: (wo.products ?? []) as Product[] }), reason);
        if (opp) await retireOpportunity(c, opp as { id: string; dedupe_key: string | null }, gate, now);
        await retirePage(c, existing.page, reason, now);
        await c.query(`update ov.work_orders set state = 'retired', meta = meta || $2, updated_at = $3 where id = $1 and state <> 'retired'`, [wo.id, { retired: "seller rule: recruitment" }, now]);
      });
      return { kind: "done", result: { retired: "the existing content recruits freelancers or sellers", page: existing.page } };
    }
  }
  // Cold outreach carries the lines the recipient's verified rule requires (sender identity, postal address,
  // opt-out), written in code. When the recorded sender identity cannot meet them, nothing is drafted and one
  // exception names the missing item; other work continues.
  let footer: string[] = [];
  if (OUTREACH_KINDS.has(wo.action_kind)) {
    const reqs = ((wo.meta?.eligibility?.requirements ?? []) as Requirement[]).filter(Boolean);
    const f = complianceFooter(reqs, { name: loaded.sender?.name ?? null, postalAddress: loaded.sender?.postalAddress ?? null, replyAddress: loaded.sender?.replyAddress ?? null });
    if ("missing" in f) {
      await ctx.tx("ov_app", async (c) => {
        await c.query(`update ov.work_orders set state = 'queued', updated_at = $2 where id = $1`, [wo.id, now]);
        await openException(c, senderMissingException(f.missing, wo.id));
      });
      const wait = num(choices, "scheduler.pulse_interval_seconds", [], now, env);
      return { kind: "defer", dueAt: new Date(now.getTime() + wait * 4 * 1000), wake: "setup", reason: `sender identity: ${f.missing}` };
    }
    footer = f.lines;
    // A creator pitch and its follow-ups ask that any mention be disclosed (family 19 counts only disclosed content).
    if (wo.meta?.sequenceKind === "creator" && (wo.action_kind === "cold_outreach" || wo.action_kind === "follow_up")) footer = [CREATOR_DISCLOSURE_REQUEST, ...footer];
  }
  // An issue goes to the contacts chosen for it from the audience's stored membership, before any model call: one per
  // address, none suppressed, no seller-only contact in a buyer issue, only verified sellers in a seller-only issue.
  // Without a recorded audience or a completed membership pass it waits; with nobody eligible it is not sent.
  const sellerOnlyIssue = !!wo.audience?.sellerOnly || !!audienceRow?.seller_only || ((wo.products ?? []) as Product[]).some((p) => SELLER_ONLY_PRODUCTS.has(p));
  let issue: Extract<RecipientChoice, { kind: "ok" }> | null = null;
  if (BULK_EMAIL_KINDS.has(wo.action_kind) && wo.channel !== "push") {
    const choice = await ctx.tx("ov_app", (c) => chooseRecipients(c, { accountId: wo.account_id, audience: audienceRow, segment: wo.audience?.segment ?? null, sellerOnly: sellerOnlyIssue }));
    if (choice.kind === "wait") {
      await ctx.tx("ov_app", async (c) => {
        await c.query(`update ov.work_orders set state = 'queued', updated_at = $2 where id = $1`, [wo.id, now]);
        await openException(c, { kind: "email_audience", scope: `audience:${wo.audience?.segment ?? "none"}`, summary: `An email issue waits: ${choice.reason}.`, tried: [wo.id], ifNoAnswer: "This issue waits; every other kind of work continues.", smallestFix: choice.fix });
      });
      const wait = num(choices, "scheduler.pulse_interval_seconds", [], now, env);
      return { kind: "defer", dueAt: new Date(now.getTime() + wait * 4 * 1000), wake: "setup", reason: choice.reason };
    }
    if (choice.kind === "none") {
      await ctx.tx("ov_app", (c) => c.query(`update ov.work_orders set state = 'retired', meta = meta || $2, updated_at = $3 where id = $1`, [wo.id, { retired: choice.reason }, now]));
      return { kind: "done", result: { retired: choice.reason } };
    }
    issue = choice;
  }
  // A push or an on-site placement goes to the audience recorded on the grant of Legiit's push interface: one of
  // Legiit's opted-in segments and its intents (docs/contracts/placements-api.md). Legiit defines the segment's members,
  // so Overvoid chooses none; without that record the work waits, and an audience the grant no longer names is not sent to.
  const pushAudience = wo.channel === "push" ? audienceRow : null;
  if (wo.channel === "push") {
    const segments = ((audienceRow?.lists ?? []) as string[]).filter((l) => l.startsWith("segment:"));
    if (audienceRow && audienceRow.account_id === wo.account_id && !segments.length && audienceRow.verification?.removedAt) {
      await ctx.tx("ov_app", (c) => c.query(`update ov.work_orders set state = 'retired', meta = meta || $2, updated_at = $3 where id = $1`, [wo.id, { retired: `audience ${audienceRow.id} was removed from the push account's grant` }, now]));
      return { kind: "done", result: { retired: "push audience removed" } };
    }
    const why = !audienceRow
      ? `segment "${wo.audience?.segment ?? "none"}" is not an audience recorded on the push account's grant`
      : audienceRow.account_id !== wo.account_id
        ? `audience ${audienceRow.id} is not recorded on this push account`
        : !segments.length
          ? `audience ${audienceRow.id} names no push segment`
          : wo.operation === "push.campaigns.send" && segments.length > 1
            ? `audience ${audienceRow.id} names ${segments.length} push segments; a push goes to one`
            : null;
    if (why) {
      await ctx.tx("ov_app", async (c) => {
        await c.query(`update ov.work_orders set state = 'queued', updated_at = $2 where id = $1`, [wo.id, now]);
        await openException(c, { kind: "push_audience", scope: `audience:${wo.audience?.segment ?? "none"}`, summary: `Push or on-site work waits: ${why}.`, tried: [wo.id], ifNoAnswer: "This work waits; every other kind of work continues.", smallestFix: "Record the audience on the push account's grant: one Legiit push segment (segment:<id>) and its intents." });
      });
      const wait = num(choices, "scheduler.pulse_interval_seconds", [], now, env);
      return { kind: "defer", dueAt: new Date(now.getTime() + wait * 4 * 1000), wake: "setup", reason: why };
    }
  }
  // Paid drafts: the open-proposal list is sized by its operating choice; a full list spends no model call.
  if (wo.action_kind === "paid_launch") {
    const cap = await ctx.tx("ov_app", (c) => paidCapacity(c, choices, now, env));
    if (!cap.ok) {
      await ctx.tx("ov_app", (c) => c.query(`update ov.work_orders set state = 'retired', meta = meta || $2, updated_at = $3 where id = $1`, [wo.id, { retired: `open paid proposals ${cap.open} of ${cap.max ?? "no recorded limit"}` }, now]));
      return { kind: "done", result: { retired: "paid proposal list full" } };
    }
  }
  // Variants: a validated lesson picks its arm for its rollout share (applied learning), less the recorded exploration
  // share, which keeps the arms it set aside under test (D-047); otherwise exploration. Chosen before the media
  // preflight, since an arm can decide whether the item needs an image. Replies carry no variant.
  const explore = numOrNull(choices, "experiment.share", [`account:${wo.account_id}`, `channel:${wo.channel}`, "global"], now, env);
  // Exploration of an established lesson is sized to what its re-evaluation needs (D-048): the learning pass compares
  // the results inside its window (twice learning.horizon_days) and needs learning.min_sample on each arm. Toward that
  // sample count only explorations inside the window whose work produced a usable result on the lesson's metric or can
  // still produce one; work that ended without one does not, so the arms set aside keep being explored until enough
  // usable evidence exists, while work on its way stops overproduction (D-050, exploration.ts). The share counts every
  // exploration made. Without a recorded horizon nothing is judged, and the share alone bounds exploration.
  const horizonDays = numOrNull(choices, "learning.horizon_days", [], now, env);
  const sample = horizonDays === null ? null : numOrNull(choices, "learning.min_sample", [`account:${wo.account_id}`, `family:${wo.family}`], now, env);
  const since = horizonDays === null ? null : new Date(now.getTime() - horizonDays * 2 * 86_400_000);
  const counted = lessons.filter((l) => l.dimension && !String(l.dimension).startsWith("fit:")).map((l) => String(l.id));
  const counts = new Map<string, { applied: number; explored: number; counted: number }>();
  if (counted.length && wo.role !== "responder") {
    const rows = await ctx.tx("ov_app", (c) =>
      all(
        c,
        `select l.id::text as id,
                (select count(*)::int from ov.lesson_applications a join ov.work_orders w on w.id = a.work_order_id
                  where a.lesson_id = l.id and ($2::timestamptz is null or a.applied_at > $2) and w.state not in ('retired', 'blocked')) as applied,
                (select count(*)::int from ov.lesson_explorations e join ov.work_orders w on w.id = e.work_order_id
                  where e.lesson_id = l.id and ($2::timestamptz is null or e.explored_at > $2) and w.state not in ('retired', 'blocked')) as explored,
                (select count(*)::int from ov.lesson_explorations e join ov.work_orders w on w.id = e.work_order_id
                  where e.lesson_id = l.id and ($2::timestamptz is null or e.explored_at > $2) and ${evidenceStateSql("w", "l.metric")} <> 'unusable') as counted
           from ov.lessons l where l.id = any($1::uuid[])`,
        [counted, since],
      ),
    );
    for (const r of rows) counts.set(r.id, { applied: r.applied, explored: r.explored, counted: r.counted });
  }
  // The choice is made once for the job: an attempt that goes on after a wait writes the piece its first attempt
  // set out to write, so the brief and the copy that attempt already paid for are the ones it needs (D-095).
  const chosen = wo.role === "responder" ? null : await keptChoice(ctx, "variant", () => chooseVariant(wo.channel as ChannelId, wo.form, lessons, deps.random, explore, counts, sample));
  // A private preview is text: no image is rendered or waited for on work that cannot go out.
  const chosenVariant: Record<string, unknown> = { ...chosen?.variant, ...wo.variant, ...(wo.preview ? { image: false } : {}) };
  // Lessons this item tests an alternative to (an arm the plan fixed, such as a platform's link rule, is not one).
  const exploredIds = (chosen?.explored ?? []).filter((id) => {
    const d = lessons.find((l) => l.id === id)?.dimension;
    return !(d && wo.variant?.[d] !== undefined);
  });
  // Media the form needs: setup checks, and for video the isolated media_render job, before any model call.
  const mediaWait = await mediaPreflight(ctx, { ...wo, variant: chosenVariant });
  if (mediaWait) return mediaWait;
  // A piece is started only when every kind of model work it passes through has a tested model. One that would stop
  // at its writer or its editor pays for no brief first, at this attempt or at any retry: it waits whole, and starts
  // by itself once the model check has passed a model for that work (D-083).
  // A task the difficulty rules send to the harder level is known only once its input exists, after earlier steps
  // were paid for. A piece refused there records the role and the level, and asks about that level too from then on:
  // it pays for those earlier steps once, not at every retry.
  const ahead = rolesAhead(wo, mediaPlanFor({ ...wo, variant: chosenVariant })?.kind === "image");
  const harder = refusedLevelOf(wo);
  let ownBrief = !!wo.meta?.daily || !!wo.meta?.agent;
  for (const roleId of ahead) {
    // A private preview is a draft that is never sent: its writer does not wait for the writing test (D-094).
    const draft = !!wo.preview && (roleId === "copywriter" || roleId === "localiser");
    const refusal = (await refusalBeforeCall(deps, roleId, "routine", draft)) ?? (harder?.roleId === roleId ? await refusalBeforeCall(deps, roleId, harder.tier, draft) : null);
    // No tested strategist: the brief is made in code and the piece is written now (D-123). Nothing waits for a brief.
    if (refusal && roleId === "strategist" && !MODEL_REVIEWS) {
      ownBrief = true;
      continue;
    }
    if (refusal) return waitForModel(ctx, wo, refusal, now, env);
  }
  const draft: WorkOrderDraft = { channel: wo.channel, accountId: wo.account_id, operation: wo.operation, form: wo.form, actionKind: wo.action_kind, audience: wo.audience, destinationUrl: wo.destination_url, mentionTarget: wo.mention_target, measurement: wo.measurement, role: wo.role, recipients: wo.meta?.recipients ?? [], conversationId: wo.meta?.conversationId ?? null, liveTarget: wo.meta?.liveTarget ?? null, variant: wo.variant, meta: wo.meta };

  try {
    const reg = deps.providers.op(wo.operation);
    // A length bound only where the provider publishes one (recorded with its source); otherwise the form decides.
    const maxChars = reg?.spec.textLimit?.maxChars ?? null;
    // How the provider counts toward that limit (X counts every URL as 23 characters, D-049).
    const lengthRule = reg?.spec.textLimit?.rule ?? "chars";
    const adLimits = reg?.spec.creativeLimits ? { headlines: reg.spec.creativeLimits.headlines, descriptions: reg.spec.creativeLimits.descriptions } : null;
    // Written once (D-098): nothing is sent back to be rewritten.
    const maxRepairs = MODEL_REVIEWS ? (numOrNull(choices, "jobs.max_attempts", ["job_class:produce"], now, env) ?? 0) : 0;
    const voice = account?.identity === "chris_personal" ? ("chris_personal" as const) : ("legiit_brand" as const);
    let strat: { output: { angle: string; objective: string; cta: CtaType }; runId: string | null; certHash: string | null };
    let copy: RoleRun<any>;
    let content: AssetDraftContent;
    let defects: Defect[];
    let repairs = 0;
    // What the repair loop was asked to fix, kept with the version so a removed claim is visible in its record.
    const repaired: Array<{ code: string; detail?: string }> = [];
    let variant: Record<string, unknown> = { ...wo.variant };
    let applied: typeof lessons = [];
    let destination: string | null = null;
    let attachments: Array<{ id: string; hash: string; kind: string; title: string; body?: string }> = [];
    let responderFlags = { proposesChris: false, acceptsFee: false };
    let media: Pick<ImageStepResult, "rights" | "designerRuns"> = { rights: [], designerRuns: [] };
    // The image step's inputs, kept so a design the final review faults can be asked for again (below).
    let mediaArgs: Parameters<typeof attachMedia>[1] | null = null;
    // Review in fresh context: the reviewer sees the asset, the brief, the verified facts and the channel's rules only.
    // Lines appended in code after the writers (an approved pitch quoted in a follow-up, the recipient's required
    // lines) are named to the reviewer so they are not read as claims.
    let codeLines: string[] = [];
    // A reply is reviewed with what the person wrote and what we pitched, as the responder's own check is: figures they
    // stated (a quoted fee, a date) are theirs to restate.
    let conversation: { theirMessage: string; ourPitch: string } | null = null;
    // The reviewer also reads every other text the provider will show with the asset (a subject line, a button label,
    // text on an image): the same outgoing surface the classifier reads and the clearance is bound to (D-044).
    const emailReq = issue ? emailRequest(issue, account?.meta) : null;
    const shownBesides = (cnt: AssetDraftContent, cta: string) => otherSurfaces(outgoingSurface(outgoingOf(wo, cnt, draft, { destination, ctaType: cta }, emailReq)), { ...cnt, exclude: [cta] });
    const reviewOf = (cnt: AssetDraftContent, angle: string, cta: string) => {
      // No model reviews a piece (D-098): nothing is asked, and nothing is recorded as a review.
      if (!MODEL_REVIEWS) return Promise.resolve(NOT_REVIEWED);
      const other = shownBesides(cnt, cta);
      return runRole(deps, "reviewer", { asset: { channel: wo.channel, form: wo.form, title: cnt.title, text: cnt.text, ...(cnt.headlines?.length ? { headlines: cnt.headlines } : {}), ...(cnt.descriptions?.length ? { descriptions: cnt.descriptions } : {}), ...(cnt.altText ? { altText: cnt.altText } : {}), ...(codeLines.length ? { requiredLines: codeLines } : {}), ...(other.length ? { otherSurfaces: other } : {}) }, ...(conversation ? { conversation } : {}), brief: { angle, audience: reviewAudience(wo), cta }, facts, rules: channelRules(wo.channel) }, { purpose: "live", jobId: ctx.job.id, usage: ctx.usage });
    };
    let reviewed: { title: string | null; text: string; other: string[]; run: Awaited<ReturnType<typeof reviewOf>> } | null = null;
    // The creative brief the writer worked from, the editor's reading of the finished piece and what code made of it.
    let creative: (CreativeBriefT & { guidance?: string[]; examples?: { good: string[]; bad: string[] }; feedback?: string[]; campaign?: typeof context.campaign }) | null = null;
    let edited: { run: RoleRun<RoleOutput<"editor">>; decision: EditorialDecision; title: string | null; text: string } | null = null;
    let briefWithheld: string[] = [];
    let person: { title: string | null; text: string; by: string | null; at: string | null } | null = null;
    // Every other model run whose output is in the version (a requested item, a localisation), for its record.
    const otherRuns: Array<{ role: string; run: RoleRun<any> }> = [];
    // A follow-up to a first pitch that proposed Chris (its sequence recorded the approved pitch) is built in code.
    const ruleCFollowUp = isRuleCFollowUp(wo);

    if (wo.role === "responder") {
      // A reply or requested item: drafted from the typed classification (never the raw reply), held at dispatch.
      const cls = wo.meta?.classification ?? {};
      let item: { kind: string; title: string; body: string } | null = null;
      let idef: Array<{ code: string; detail: string }> = [];
      if (wo.meta?.requestedItem) {
        const itemBrief = { angle: wo.meta?.requestedTopic ?? wo.angle, channel: wo.channel, form: String(wo.meta.requestedItem), language: (cls.language ?? "en").slice(0, 2), locale: null, facts, destinationUrl: null, cta: "none" as const, maxChars: null, voice, recipientName: wo.meta?.counterpartName ?? null, requestedItem: String(wo.meta.requestedItem), hook: null };
        let itemRun = await runRole(deps, "copywriter", { brief: itemBrief }, { purpose: "live", draft: !!wo.preview, jobId: ctx.job.id, usage: ctx.usage });
        // The requested item is checked like any original work (numbers and claims only from verified facts, no
        // expired offer) and repaired from its defects while repairs make progress; what remains blocks the reply.
        const itemDefects = (o: typeof itemRun.output, own: typeof itemRun.defects) => {
          const fields = creativeFields({ title: o.title ?? undefined, text: o.text });
          return [...own, ...claimDefects(fields, factValues), ...offerDefects(fields, factValues, now)];
        };
        idef = itemDefects(itemRun.output, itemRun.defects);
        let itemEscalated = false;
        const itemLog = repairLog();
        for (let n = 0; idef.length && n < maxRepairs; n++) {
          const ask = itemLog.ask(idef);
          for (const d of idef) if (!repaired.some((r) => r.code === d.code && r.detail === d.detail)) repaired.push({ code: d.code, detail: `item: ${d.detail}` });
          const next = await runRole(deps, "copywriter", { brief: itemBrief, repair: ask }, { purpose: "live", draft: !!wo.preview, jobId: ctx.job.id, usage: ctx.usage, escalate: itemEscalated }).catch(unlessNoDemanding(itemEscalated));
          if (!next) break;
          itemRun = next;
          idef = itemDefects(itemRun.output, itemRun.defects);
          if (!itemLog.progressed(idef)) {
            if (!itemEscalated && itemRun.tier === "routine") {
              itemEscalated = true;
              continue;
            }
            break;
          }
        }
        item = { kind: String(wo.meta.requestedItem), title: itemRun.output.title ?? String(wo.meta.requestedTopic ?? wo.meta.requestedItem), body: itemRun.output.text };
        otherRuns.push({ role: "copywriter", run: itemRun });
        // The item's text is kept with the version, so a later read can recognise it where the recipient publishes it.
        attachments = [{ id: `item:${wo.id}`, hash: contentHashOf({ title: item.title, body: item.body }), kind: item.kind, title: item.title, body: item.body }];
      }
      // A reply links a buyer destination only when its work order planned one (a community that bans promotion has none).
      destination = wo.variant?.link === false ? null : wo.destination_url ? trackedUrl(wo.destination_url, wo) : null;
      const respIn = { classification: cls, conversation: { channel: wo.channel, counterpartName: wo.meta?.counterpartName ?? null, ourPitchSummary: String(wo.meta?.ourPitchSummary ?? "").slice(0, 600) }, facts, item, destinationUrl: destination };
      conversation = conversationForReview(wo);
      let resp = await runRole(deps, "responder", respIn, { purpose: "live", jobId: ctx.job.id, usage: ctx.usage });
      // The requested item goes out inside the reply, exactly as written and checked, once: a draft that only says it is
      // attached or included (or repeats it) gets that defect to repair, and what remains blocks the reply. A requested
      // item with no item prepared cannot be delivered by a reply either (requested-items.ts).
      const withItem = (r: typeof resp): typeof resp => ({
        ...r,
        defects: [...r.defects, ...(item ? itemInMessageDefects(r.output.text, item) : wo.action_kind === "requested_item" ? [{ code: "item_not_prepared", detail: "the person asked for an item and none was prepared; a reply cannot deliver it" }] : [])],
      });
      resp = withItem(resp);
      strat = { output: { angle: wo.angle, objective: wo.objective ?? "awareness", cta: destination ? "learn_more" : "reply" }, runId: null, certHash: null };
      // The planned destination is linked in code when the draft leaves it out; the affiliation disclosure of a
      // community answer is written in code too (family 12), and is named to the reviewer as a required line, so it
      // is read as the disclosure it is and not as a claim the writer made.
      const base = destination ? destination.split("?")[0]! : null;
      const disclosure = wo.meta?.disclose === true ? disclosureLine(account?.identity) : null;
      if (disclosure) codeLines = [...codeLines, disclosure];
      const replyOf = (r: typeof resp) => {
        const linked = base && !r.output.text.includes(base) ? `${r.output.text}\n\n${destination}` : r.output.text;
        const replyText = disclosure ? `${linked}\n\n${disclosure}` : linked;
        const cnt: AssetDraftContent = { channel: wo.channel, form: wo.form, title: null, text: replyText, links: (replyText.match(/\bhttps?:\/\/[^\s)]+/g) ?? []) as string[], imageText: item ? [] : undefined };
        return { cnt, defects: [...r.defects, ...family.validate(cnt, draft, factValues), ...channelValidators(cnt, maxChars, adLimits, deliveryOf(wo, destination), lengthRule), ...offerDefects(creativeFields(cnt), factValues, now)] };
      };
      // Targeted repair, as for original work and inside the same repair limit, only while repairs make progress:
      // first the reply's own defects and the channel's checks (an invented number, a reply over the platform's
      // length), then the review's machine-readable defects. A drafted fee acceptance is not repaired away: it stays
      // a defect and the reply is blocked. Seller recruitment is never repaired into eligibility.
      let built = replyOf(resp);
      let respEscalated = false;
      const log = repairLog();
      const noProgress = (left: Defect[]): "retry" | "stop" | "go" => {
        if (log.progressed(left)) return "go";
        if (!respEscalated && resp.tier === "routine") {
          respEscalated = true;
          return "retry";
        }
        return "stop";
      };
      while (built.defects.length && repairs < maxRepairs && !resp.output.acceptsFee) {
        const ask = log.ask(built.defects);
        for (const d of built.defects) if (!repaired.some((r) => r.code === d.code && r.detail === d.detail)) repaired.push({ code: d.code, detail: d.detail });
        const next = await runRole(deps, "responder", { ...respIn, repair: ask }, { purpose: "live", jobId: ctx.job.id, usage: ctx.usage, escalate: respEscalated }).catch(unlessNoDemanding(respEscalated));
        if (!next) break;
        resp = withItem(next);
        built = replyOf(resp);
        repairs++;
        const step = noProgress(built.defects);
        if (step === "stop") break;
      }
      let rv = await reviewOf(built.cnt, strat.output.angle, strat.output.cta);
      while (!rv.output.pass && repairs < maxRepairs && !resp.output.acceptsFee && !rv.output.defects.some((d) => d.code === "seller_recruitment")) {
        const asked = [...built.defects, ...rv.output.defects.map((d) => ({ code: d.code, detail: `review: ${d.detail}` }))];
        const ask = log.ask(asked);
        for (const d of asked) if (!repaired.some((r) => r.code === d.code && r.detail === d.detail)) repaired.push({ code: d.code, detail: d.detail });
        const next = await runRole(deps, "responder", { ...respIn, repair: ask }, { purpose: "live", jobId: ctx.job.id, usage: ctx.usage, escalate: respEscalated }).catch(unlessNoDemanding(respEscalated));
        if (!next) break;
        resp = withItem(next);
        built = replyOf(resp);
        repairs++;
        rv = await reviewOf(built.cnt, strat.output.angle, strat.output.cta);
        const step = noProgress([...built.defects, ...(rv.output.pass ? [] : rv.output.defects)]);
        if (step === "stop") break;
      }
      content = built.cnt;
      reviewed = { title: content.title, text: content.text, other: shownBesides(content, strat.output.cta), run: rv };
      copy = resp;
      responderFlags = { proposesChris: resp.output.proposesChris, acceptsFee: resp.output.acceptsFee };
      // What the requested item still lacks blocks the reply; a reply cannot repair the item (its own loop did).
      defects = [...built.defects, ...(item && idef.length ? idef.map((d) => ({ code: d.code, detail: `item: ${d.detail}` })) : [])];
    } else if (ruleCFollowUp) {
      // A follow-up to a pitch proposing Chris is written in code, never by a model (OD-13, OD-17): a known neutral
      // reminder above the approved pitch quoted unchanged, then the sender's required lines. Made only of parts that
      // carry no proposal, it stays covered by his approval of that pitch, its subject and its named recipients and
      // goes on its own. A new offer can reach it only by a change to the message itself, which rule C then holds for
      // his fresh approval at dispatch and at every retry (approvals.ts ruleCReading).
      const reminder = neutralReminder(Number(wo.meta?.followUpStep ?? 1));
      const quoted = quotedPitchLines(String(wo.meta.pitch));
      strat = { output: { angle: wo.angle, objective: wo.objective ?? "awareness", cta: "reply" }, runId: null, certHash: null };
      copy = { runId: null, certHash: null, defects: [], output: { title: null, text: reminder, altText: null, factIds: [] } } as unknown as RoleRun<any>;
      content = { channel: wo.channel, form: wo.form, title: null, text: reminder, links: [] };
      defects = [...family.validate(content, draft, factValues), ...channelValidators(content, maxChars, adLimits, deliveryOf(wo, destination), lengthRule), ...offerDefects(creativeFields(content), factValues, now)];
      content = { ...content, text: [reminder, quoted.join("\n"), ...(footer.length ? [footer.join("\n")] : [])].join("\n\n") };
      codeLines = [reminder, ...quoted, ...footer];
    } else {
      // Strategy, with validated lessons applied (the strategist may move fit and angle quality one bounded step). The
      // strategist is given what people actually wrote, who was speaking and what they wanted, and writes the brief.
      // A campaign's text reaches the strategist with the statements it cites numbered ("the buyer in statement 1").
      // Those statements come first in the evidence, in that order, each with its number beside who was speaking: the
      // strategist's input keeps the shape its model test covered, so the number has no field of its own (D-092).
      const cited = (f: { id?: unknown }) => context.statements[String(f.id)] ?? null;
      const place = (f: { id?: unknown }) => Number(/\d+$/.exec(cited(f) ?? "")?.[0] ?? Number.MAX_SAFE_INTEGER);
      const speakerOf = (f: { id?: unknown; who?: unknown }) => [f.who ? String(f.who).slice(0, 120) : "", cited(f) ? (f.who ? `(${cited(f)})` : cited(f)!) : ""].filter(Boolean).join(" ");
      const evidence = [...findings].sort((a, b) => place(a) - place(b)).map((f) => ({ quote: String(f.quote), url: String(f.url ?? ""), ...(speakerOf(f) ? { speaker: speakerOf(f) } : {}), ...(f.wants ? { wants: String(f.wants).slice(0, 200) } : {}), ...(f.signal ? { signal: String(f.signal) } : {}) })).slice(0, 5);
      // The lines the campaign's text points at are the writer's (CampaignBrief): the strategist is given its text only.
      const campaignText = context.campaign ? { title: context.campaign.title, concept: context.campaign.concept, role: context.campaign.role, audience: context.campaign.audience, positioning: context.campaign.positioning } : null;
      const taught = taughtInput(context.taught);
      const answering = wo.preview && wo.meta?.answering?.service ? (wo.meta.answering as { service: string }) : null;
      // A person's wording for a piece that waits for approval (rework.ts, D-104) keeps the angle and the action the
      // version it replaces was written and checked under: no model writes a new brief for text no model writes.
      const rewordOf = editOfPiece(wo);
      const kept = rewordOf ? await ctx.tx("ov_app", (c) => one<{ review: { angle?: unknown; cta?: unknown } | null }>(c, `select v.inputs->'review' as review from ov.actions a join ov.asset_versions v on v.id = a.asset_version_id where a.id = $1 and a.work_order_id = $2`, [rewordOf.actionId, wo.id])) : null;
      const keptCta = typeof kept?.review?.cta === "string" && kept.review.cta ? (kept.review.cta as CtaType) : null;
      // The day's own pieces, and any piece no tested strategist can be asked about, are briefed in code.
      const coded = !keptCta && ownBrief ? codeBrief({ angle: wo.angle, objective: wo.objective, form: wo.form, channel: wo.channel, destinationUrl: wo.destination_url, meta: { ...wo.meta, before: wo.meta?.before ?? opp?.meta?.before ?? null }, evidence, facts }) : null;
      const s1 = keptCta ? ({ runId: null, certHash: null, tier: null, defects: [], output: { angle: typeof kept?.review?.angle === "string" && kept.review.angle ? kept.review.angle : wo.angle, objective: wo.objective ?? "awareness", cta: keptCta, brief: null } } as unknown as RoleRun<RoleOutput<"strategist">>) : coded ? ({ runId: null, certHash: null, tier: null, defects: [], output: { angle: coded.angle, objective: coded.objective, cta: coded.cta, brief: coded.brief } } as unknown as RoleRun<RoleOutput<"strategist">>) : await runRole(deps, "strategist", {
        opportunity: { id: wo.opportunity_id ?? wo.id, kind: opp?.work_kind ?? wo.kind, product: (wo.products?.[0] as string) ?? "unknown", topic: answering ? `A reply to one person who just wrote on X that they need ${answering.service}. Speak to that person about exactly what they asked for, in one or two short, friendly sentences, and point them to the page where they can compare people who do it` : wo.angle, evidence, audience: wo.audience?.segment ?? (wo.audience?.intents ?? []).join(","), language: (wo.meta?.locale ?? "en").slice(0, 2), country: wo.meta?.country ?? null },
        facts,
        channels: [wo.channel],
        // A lesson this item explores against is not given as guidance for it: the item tests the arm it set aside.
        lessons: lessons.filter((l) => !exploredIds.includes(l.id)).map((l) => ({ id: l.id, statement: l.statement })),
        playbook: `${wo.family}/${wo.form}`,
        form: wo.form,
        ...(context.strategy ? { strategy: context.strategy } : {}),
        ...(campaignText ? { campaign: campaignText } : {}),
        ...(taught ? { taught } : {}),
      }, { purpose: "live", jobId: ctx.job.id, usage: ctx.usage });
      // The brief as the writer gets it: only words found in the evidence and only facts that exist go on, and a piece
      // of a campaign keeps the approach, register and amount of selling its plan gave it.
      const planned = context.planned;
      // A brief whose idea, action or offer reads as recruitment is never handed to the writer (OD-09, before content
      // generation): the piece is then written from the angle and the facts alone, and the record says why.
      briefWithheld = keptCta ? [] : briefDefects(s1.output.brief, evidence, facts).filter((d) => d.code === "recruitment").map((d) => d.detail);
      creative = keptCta || briefWithheld.length ? null : {
        ...cleanBrief(s1.output.brief, evidence, facts),
        ...(planned?.approach ? { approach: planned.approach } : {}),
        ...(planned?.register ? { register: planned.register } : {}),
        ...(planned?.sell ? { sell: planned.sell } : {}),
        ...taught,
        ...(coded?.guidance.length ? { guidance: [...coded.guidance, ...(taught?.guidance ?? [])].slice(0, 12) } : {}),
        ...(context.campaign ? { campaign: context.campaign } : {}),
      };
      strat = { output: { ...s1.output, cta: keptCta ?? ctaForDestination(s1.output.cta, wo.destination_url) }, runId: s1.runId, certHash: s1.certHash };
      variant = chosenVariant;
      applied = lessons.filter((l) => !!chosen?.applied.includes(l.id) && !(l.dimension && wo.variant?.[l.dimension] !== undefined));
      destination = variant.link === false ? null : wo.destination_url ? trackedUrl(wo.destination_url, wo) : null;
      const brief = {
        angle: s1.output.angle,
        channel: wo.channel,
        form: wo.form,
        language: (wo.meta?.locale ?? "en").slice(0, 2),
        locale: wo.meta?.locale ?? null,
        facts,
        destinationUrl: destination,
        pageUrl: draft.liveTarget?.url ?? null,
        cta: strat.output.cta,
        maxChars,
        lengthRule,
        ad: adLimits,
        voice,
        recipientName: (draft.recipients?.[0] as any)?.name ?? null,
        requestedItem: wo.meta?.requestedItem ?? null,
        hook: (variant.hook as "question" | "statement" | undefined) ?? null,
        ...(creative ? { creative } : {}),
      };
      // A person's own wording for a private draft (rework.ts) is the copy as they wrote it. No model rewrites it and
      // no editor judges it: the person is the editor. Every check in code, the factual and policy review and the
      // seller-rule classifier read it like any draft, and what they find blocks it; nothing is repaired for them.
      person = hasOwnWording(wo) ? { title: typeof wo.meta.personEdit.title === "string" && wo.meta.personEdit.title.trim() ? String(wo.meta.personEdit.title).trim() : null, text: String(wo.meta.personEdit.text), by: wo.meta.personEdit.by ?? null, at: wo.meta.personEdit.at ?? null } : null;
      const repairLimit = person ? 0 : maxRepairs;
      if (person) {
        const own = { title: person.title, text: person.text, altText: null, factIds: [] as string[] };
        copy = { runId: null, certHash: null, tier: null, defects: ROLE_SPECS.copywriter.validate(own as any, { brief } as any), output: own } as unknown as RoleRun<any>;
      } else {
        // Copy, then targeted repair from machine-readable defects, only while repairs make progress.
        copy = await runRole(deps, "copywriter", { brief }, { purpose: "live", draft: !!wo.preview, jobId: ctx.job.id, usage: ctx.usage });
      }
      content = toContent(wo, copy.output, destination);
      // Validated against the variant actually chosen (a link-free arm carries no destination by design).
      const chosenDraft: WorkOrderDraft = { ...draft, variant: variant as WorkOrderDraft["variant"] };
      const said = wo.action_kind === "original" && wo.account_id ? await ctx.tx("ov_app", (c) => saidBefore(c, wo.account_id, wo.id)) : new Map<string, Date>();
      // Stock wording and requests for engagement are found in code, so the writer is asked to fix exactly that line.
      const checked = (): Defect[] => [...copy.defects, ...family.validate(content, chosenDraft, factValues), ...channelValidators(content, maxChars, adLimits, deliveryOf(wo, destination), lengthRule), ...offerDefects(creativeFields(content), factValues, now), ...repeatDefects(content.text, said), ...fillerDefects([content.title ?? "", content.text, ...(content.headlines ?? []), ...(content.descriptions ?? [])].join("\n"), wo.form)];
      defects = checked();
      let escalated = false;
      const log = repairLog();
      while (defects.length && repairs < repairLimit) {
        const ask = log.ask(defects);
        for (const d of defects) if (!repaired.some((r) => r.code === d.code && r.detail === d.detail)) repaired.push({ code: d.code, detail: d.detail });
        const next = await runRole(deps, "copywriter", { brief, repair: ask }, { purpose: "live", draft: !!wo.preview, jobId: ctx.job.id, usage: ctx.usage, escalate: escalated }).catch(unlessNoDemanding(escalated));
        if (!next) break;
        copy = next;
        content = toContent(wo, copy.output, destination);
        defects = checked();
        repairs++;
        if (!log.progressed(defects)) {
          // No progress: once on a demanding-tier model when the routine one could not fix it, then stop repairing.
          if (!escalated && copy.tier === "routine") {
            escalated = true;
            continue;
          }
          break;
        }
      }
      // The review's machine-readable defects are repaired the same way, inside the same repair limit and only while
      // repairs make progress. Seller recruitment is never repaired into eligibility: it blocks the item.
      let rv = await reviewOf(content, s1.output.angle, strat.output.cta);
      while (!rv.output.pass && repairs < repairLimit && !rv.output.defects.some((d) => d.code === "seller_recruitment")) {
        const asked = [...defects, ...rv.output.defects.map((d) => ({ code: d.code, detail: `review: ${d.detail}` }))];
        const ask = log.ask(asked);
        for (const d of asked) if (!repaired.some((r) => r.code === d.code && r.detail === d.detail)) repaired.push({ code: d.code, detail: d.detail });
        const next = await runRole(deps, "copywriter", { brief, repair: ask }, { purpose: "live", draft: !!wo.preview, jobId: ctx.job.id, usage: ctx.usage, escalate: escalated }).catch(unlessNoDemanding(escalated));
        if (!next) break;
        copy = next;
        content = toContent(wo, copy.output, destination);
        defects = checked();
        repairs++;
        rv = await reviewOf(content, s1.output.angle, strat.output.cta);
        if (!log.progressed([...defects, ...(rv.output.pass ? [] : rv.output.defects)])) {
          if (!escalated && copy.tier === "routine") {
            escalated = true;
            continue;
          }
          break; // no progress: stop repairing
        }
      }
      // The editor reads the piece once it has passed the checks in code and the review: is it worth a reader's time,
      // and will it do its commercial job? A piece it sends back is rewritten from its named problems, inside the same
      // repair limit and only while rewrites make progress; every rewrite passes the checks in code and the review
      // again before the editor reads it. A piece it turns down is not repaired: the work ends with the reason.
      if (MODEL_REVIEWS && !person && !defects.length && rv.output.pass) {
        const editorOf = async (cnt: AssetDraftContent) => {
          const run = await runRole(deps, "editor", { asset: { channel: wo.channel, form: wo.form, title: cnt.title, text: cnt.text, ...(cnt.headlines?.length ? { headlines: cnt.headlines } : {}), ...(cnt.descriptions?.length ? { descriptions: cnt.descriptions } : {}) }, brief: { angle: s1.output.angle, creative: creative ? cleanBrief(creative, evidence, facts) : null }, facts, ...(taught ? { taught } : {}) }, { purpose: "live", jobId: ctx.job.id, usage: ctx.usage });
          return { run, decision: editorialDecision(run.output, creative?.sell ?? null), title: cnt.title, text: cnt.text };
        };
        edited = await editorOf(content);
        while (edited.decision.outcome === "revise" && repairs < maxRepairs) {
          const asked = editorRepairs(edited.run.output, edited.decision);
          const ask = log.ask(asked);
          for (const d of asked) if (!repaired.some((r) => r.code === d.code && r.detail === d.detail)) repaired.push({ code: d.code, detail: d.detail });
          const next = await runRole(deps, "copywriter", { brief, repair: ask }, { purpose: "live", draft: !!wo.preview, jobId: ctx.job.id, usage: ctx.usage, escalate: escalated }).catch(unlessNoDemanding(escalated));
          if (!next) break;
          copy = next;
          content = toContent(wo, copy.output, destination);
          defects = checked();
          repairs++;
          rv = await reviewOf(content, s1.output.angle, strat.output.cta);
          if ((defects.length || !rv.output.pass) && repairs < maxRepairs && !rv.output.defects.some((d) => d.code === "seller_recruitment")) {
            // The rewrite broke something the earlier version had right: one repair of exactly that.
            const broke = [...defects, ...(rv.output.pass ? [] : rv.output.defects.map((d) => ({ code: d.code, detail: `review: ${d.detail}` })))];
            for (const d of broke) if (!repaired.some((r) => r.code === d.code && r.detail === d.detail)) repaired.push({ code: d.code, detail: d.detail });
            const fix = await runRole(deps, "copywriter", { brief, repair: log.ask(broke) }, { purpose: "live", draft: !!wo.preview, jobId: ctx.job.id, usage: ctx.usage, escalate: escalated }).catch(unlessNoDemanding(escalated));
            if (!fix) break;
            copy = fix;
            content = toContent(wo, copy.output, destination);
            defects = checked();
            repairs++;
            rv = await reviewOf(content, s1.output.angle, strat.output.cta);
          }
          // A rewrite that no longer passes the checks or the review is not read by the editor: those defects block it.
          if (defects.length || !rv.output.pass) break;
          const before = edited.run.output.problems.length;
          edited = await editorOf(content);
          if (edited.decision.outcome === "revise" && edited.run.output.problems.length >= before) {
            // No progress: once on a demanding-tier writer when the routine one could not do it, then stop.
            if (!escalated && copy.tier === "routine") {
              escalated = true;
              continue;
            }
            break;
          }
        }
      }
      reviewed = { title: content.title, text: content.text, other: shownBesides(content, strat.output.cta), run: rv };
      // Locale adaptation (for example British spelling for a UK audience), with URL preservation checked.
      // The adaptation is confirmed in code: words still in American spelling get one more pass with their British
      // forms named; any left after it make a content defect, so the copy is never sent with American spelling.
      if (!person && wo.meta?.locale && BRITISH_LOCALES.test(wo.meta.locale)) {
        let loc = await runRole(deps, "localiser", { text: content.text, locale: wo.meta.locale, glossary: [] }, { purpose: "live", draft: !!wo.preview, jobId: ctx.job.id, usage: ctx.usage });
        otherRuns.push({ role: "localiser", run: loc });
        const left = americanSpellings(loc.output?.text ?? content.text);
        if (left.length && !loc.defects.some((d) => d.code === "urls_changed")) {
          loc = await runRole(deps, "localiser", { text: loc.output?.text ?? content.text, locale: wo.meta.locale, glossary: left.map((w) => ({ from: w, to: britishForm(w) })) }, { purpose: "live", draft: !!wo.preview, jobId: ctx.job.id, usage: ctx.usage });
          otherRuns.push({ role: "localiser", run: loc });
        }
        if (!loc.defects.length) content = { ...content, text: loc.output.text };
        else defects = [...defects, ...loc.defects.map((d) => ({ ...d, code: d.code === "american_spelling" ? "locale_spelling" : `localiser_${d.code}` }))];
      }
      if (footer.length) {
        // A person's wording taken from the earlier version already ends with these lines: they are not added twice.
        if (!(person && content.text.trimEnd().endsWith(footer.join("\n")))) content = { ...content, text: `${content.text}\n\n${footer.join("\n")}` };
        codeLines = [...codeLines, ...footer];
      }
      // An item a person asked for and that is written whole here (a journalist's quote) is recorded as the item, so
      // its approval covers it and a later read can recognise it where it is published.
      if (wo.action_kind === "requested_item" && wo.meta?.requestedItem) {
        const title = content.title ?? String(wo.meta.requestedTopic ?? wo.meta.requestedItem);
        attachments = [{ id: `item:${wo.id}`, hash: contentHashOf({ title, body: content.text }), kind: String(wo.meta.requestedItem), title, body: content.text }];
      }
      // Rendered media (src/media), attached before the quality passes so they read the text on it.
      const onImage = (fields: Record<string, string>) => claimDefects(fields, factValues);
      const layoutArm = typeof variant.layout === "string" ? (variant.layout as "list" | "checklist" | "title" | "stat") : undefined;
      const args: Parameters<typeof attachMedia>[1] = { wo: { ...wo, variant }, content, facts, voice, maxRepairs, textDefects: onImage, layout: layoutArm };
      const m = await attachMedia(ctx, args);
      media = m;
      if (m.designerRuns.length && !m.defects.length) mediaArgs = args;
      // The claims checks also read what the media put on screen: a rendered image was already repaired against
      // them; captions and text burned into a video cannot be rewritten here, so a blocked claim there blocks it.
      const fromMedia = (m.content.media ?? []).flatMap((e) => [...e.imageText, ...(e.captions ?? []).map((x) => x.text)]);
      const mediaClaims = m.defects.length ? [] : claimDefects(Object.fromEntries(fromMedia.map((t, i) => [`media.${i}`, t])), factValues);
      content = m.content;
      defects = [...defects, ...m.defects, ...mediaClaims];
    }
    // Links are checked in code on what will actually be sent, whatever the writers' own checks returned: only the
    // planned destination may appear, so a link a model was led to by text it read never goes out (plan section 9
    // item 14). Lines written in code (an approved pitch quoted in a follow-up, the sender's required lines) are not
    // the writers' and are left out. A requested item is checked the same way.
    const written = (t: string) => t.split("\n").filter((l) => !codeLines.includes(l)).join("\n");
    const linkable = [destination, draft.liveTarget?.url, ...recordUrls(facts.map((f) => f.statement))];
    const linkDefects = [
      ...foreignUrls([content.title ?? "", written(content.text), ...(content.headlines ?? []), ...(content.descriptions ?? [])].join("\n"), linkable),
      ...attachments.flatMap((a) => foreignUrls(`${a.title}\n${written(a.body ?? "")}`, linkable).map((d) => ({ ...d, detail: `item: ${d.detail}` }))),
    ];
    // A finished draft an agent wrote may link the pages it names as its sources: a person posts it (D-125).
    for (const ld of wo.meta?.agent && wo.preview ? [] : linkDefects) if (!defects.some((x) => x.code === ld.code && (x.detail === ld.detail || x.detail === `item: ${ld.detail}`))) defects.push(ld);
    // Each requested item is in the text that will be sent exactly as recorded, once (requested-items.ts).
    const inMessage = attachments.flatMap((a) => (typeof a.body === "string" ? itemInMessageDefects(content.text, { kind: a.kind, title: a.title, body: a.body }) : []));
    for (const d of inMessage) if (!defects.some((x) => x.code === d.code && x.detail === d.detail)) defects.push(d);
    // The classifier reads every text the provider will receive, in the exact request as well as the draft (a subject
    // line, a button label, a caption field), so wording split across them is read together; its verdict and the
    // review's are recorded against the hash of that surface, which dispatch checks at the send and every retry (D-044).
    let surface = outgoingSurface(outgoingOf(wo, content, draft, { destination, ctaType: strat.output.cta }, emailReq));
    const classify = (sf: typeof surface) => runRole(deps, "seller_rule_classifier", { creative: untrusted(classifierText(sf), "own_draft"), ctaText: strat.output.cta, destinationTitle: null }, { purpose: "live", jobId: ctx.job.id, usage: ctx.usage });
    let classifier = await classify(surface);
    // The final asset is reviewed; a review of exactly this title, text and other shown text inside the repair loop
    // stands for it.
    let review = reviewed && reviewed.title === content.title && reviewed.text === content.text && JSON.stringify(reviewed.other) === JSON.stringify(shownBesides(content, strat.output.cta)) ? reviewed.run : await reviewOf(content, strat.output.angle, strat.output.cta);
    // Words the image step put beside copy that passed its own review unchanged (the text drawn on the image, and alt
    // text taken from it) are first read by this review. Its findings go back to the designer as a repair, inside the
    // same repair limit and only while they make progress, when every check in code passes; each new design is checked
    // in code, read by the classifier and reviewed again. Recruitment is never repaired into eligibility.
    if (mediaArgs && reviewed?.run.output.pass && reviewed.title === content.title && reviewed.text === content.text) {
      while (!review.output.pass && !defects.length && !classifier.output.recruits && repairs < maxRepairs && !review.output.defects.some((d) => d.code === "seller_recruitment")) {
        const before = review.output.defects.length;
        const asked = review.output.defects.map((d) => ({ code: d.code, detail: `review: ${d.detail}` }));
        for (const d of asked) if (!repaired.some((r) => r.code === d.code && r.detail === d.detail)) repaired.push({ code: d.code, detail: d.detail });
        const m = await attachMedia(ctx, { ...mediaArgs, repair: asked });
        repairs++;
        if (m.defects.length) break;
        const drawn = (m.content.media ?? []).flatMap((e) => [...e.imageText, ...(e.captions ?? []).map((x) => x.text)]);
        if (claimDefects(Object.fromEntries(drawn.map((t, i) => [`media.${i}`, t])), factValues).length) break;
        content = m.content;
        media = m;
        surface = outgoingSurface(outgoingOf(wo, content, draft, { destination, ctaType: strat.output.cta }, emailReq));
        classifier = await classify(surface);
        review = await reviewOf(content, strat.output.angle, strat.output.cta);
        if (review.output.defects.length >= before && !review.output.pass) break; // no progress
      }
    }
    // The final request, exactly as the adapter receives it: when a destination is planned, the reader must be able to
    // follow exactly it there (a link facet, a URL in the text, the link field), or the asset does not pass (D-049).
    for (const d of reachDefects(wo.operation, outgoingOf(wo, content, draft, { destination, ctaType: strat.output.cta }, emailReq).request, destination)) {
      if (!defects.some((x) => x.code === d.code)) defects.push(d);
    }
    // The editor's verdict stands for the text it read. A piece it would not publish is not sent: one it asked to be
    // rewritten and that was not made good is blocked with its problems; one it turned down ends here (below).
    const editorial = edited ? edited.decision : null;
    if (editorial && editorial.outcome !== "publish" && !defects.some((d) => d.code === "editorial")) defects.push({ code: "editorial", detail: `the editor ${editorial.outcome === "reject" ? "turned it down" : "would not publish it as it is"}: ${editorial.why}`.slice(0, 600) });
    const qualityPassed = defects.length === 0 && review.output.pass && !classifier.output.recruits;

    return await ctx.tx("ov_app", async (c) => {
      const asset = await one(c, `insert into ov.assets (work_order_id, kind, channel, derived_from) values ($1, $2, $3, $4) returning id`, [wo.id, wo.form, wo.channel, wo.meta?.derivedFrom ?? []]);
      const certs = [strat, copy, classifier, review].map((r) => r.certHash).filter(Boolean);
      // Every model run whose output is in this version or cleared it, with the certificate it ran under: dispatch
      // rechecks each at the send and every retry (a writer no longer qualified means the work is written again).
      const designer = media.designerRuns.length ? await all(c, `select id, role_id, cert_hash, tier from ov.role_runs where id = any($1)`, [media.designerRuns]) : [];
      const modelRuns = [
        ...(strat.runId ? [{ role: "strategist", runId: strat.runId, certHash: strat.certHash }] : []),
        ...(copy.runId ? [{ role: wo.role === "responder" ? "responder" : "copywriter", runId: copy.runId, certHash: copy.certHash, tier: copy.tier }] : []),
        ...otherRuns.map((r) => ({ role: r.role, runId: r.run.runId, certHash: r.run.certHash, tier: r.run.tier })),
        ...designer.map((r) => ({ role: String(r.role_id), runId: String(r.id), certHash: r.cert_hash ?? null, tier: r.tier ?? null })),
        { role: "seller_rule_classifier", runId: classifier.runId, certHash: classifier.certHash, tier: classifier.tier },
        ...(review.runId ? [{ role: "reviewer", runId: review.runId, certHash: review.certHash, tier: review.tier }] : []),
        ...(edited ? [{ role: "editor", runId: edited.run.runId, certHash: edited.run.certHash, tier: edited.run.tier }] : []),
      ];
      // What the reviewer was given besides the asset, so a review made again at dispatch has the same brief.
      const reviewContext = { angle: strat.output.angle, audience: reviewAudience(wo), cta: strat.output.cta, requiredLines: codeLines };
      const av = await one(
        c,
        `insert into ov.asset_versions (asset_id, version, content, content_hash, inputs, quality, quality_passed, model_cert_hash, claims, rights) values ($1, 1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
        [asset!.id, content, contentHashOf(content as any), { strategist: strat.runId, copy: copy.runId, lessons: applied.map((l) => l.id), ...(exploredIds.length ? { exploredAgainst: exploredIds } : {}), facts: copy.output.factIds ?? [], certs, modelRuns, review: reviewContext, attachments, ...(media.designerRuns.length ? { designer: media.designerRuns } : {}), ...(creative ? { brief: creative } : {}), ...(briefWithheld.length ? { briefWithheld } : {}), ...(context.refs.strategyVersion || context.refs.campaignId ? { context: context.refs } : {}), ...(person ? { person: { by: person.by, at: person.at } } : {}), ...(wo.meta?.rework ? { request: wo.meta.rework } : {}) }, { defects, repairs, repaired, reviewer: review.runId ? review.output : null, sellerClassifier: { recruits: classifier.output.recruits, reason: classifier.output.reasons.join("; ") }, ...(edited ? { editor: { ...edited.run.output, decision: edited.decision } } : {}) }, qualityPassed, copy.certHash, ((copy.output as any).factIds as string[]) ?? [], JSON.stringify(media.rights)],
      );
      await recordClearance(c, { assetVersionId: av!.id, surfaceHash: surfaceHash(surface), classifier, review: review.runId ? review : null, source: "produce", actionId: null });
      // A piece has just passed through every role it needs: a record that work waits for a model is closed. Work
      // that still waits records it again at its next attempt, so the record never outlives its cause.
      await resolveModelWaits(c, "write", now);
      // A private preview is not work that went out: no lesson counts it as applied or explored.
      if (!wo.preview) for (const l of applied) {
        await c.query(`insert into ov.lesson_applications (lesson_id, work_order_id, applied_at) values ($1, $2, $3) on conflict do nothing`, [l.id, wo.id, now]);
      }
      if (!wo.preview) for (const id of exploredIds) {
        await c.query(`insert into ov.lesson_explorations (lesson_id, work_order_id, explored_at) values ($1, $2, $3) on conflict do nothing`, [id, wo.id, now]);
      }
      // Turned down by the editor: the piece should not exist as it was conceived. The work ends with the reason and is
      // not written again by itself; the version is kept so the decision can be read.
      if (editorial?.outcome === "reject" && review.output.pass && !classifier.output.recruits) {
        await c.query(`update ov.work_orders set state = 'retired', variant = $2, meta = meta || $3, updated_at = $4 where id = $1`, [wo.id, variant, { retired: `editor: ${editorial.why}`.slice(0, 600), editorRejected: { at: now.toISOString(), version: av!.id } }, now]);
        return { kind: "done" as const, result: { retired: "the editor turned it down", why: editorial.why } };
      }
      // Written once (D-098): what the checks in code found is kept with a private draft and does not hide it; only
      // recruitment does. Work that would be sent still goes only when every check in code passes.
      const held = !MODEL_REVIEWS && wo.preview ? classifier.output.recruits : !qualityPassed;
      // A person's wording for a piece that waits for approval (D-104). Wording the checks refuse changes nothing: the
      // piece is as it was before the edit and the version in its entry stands, with what was found on record.
      const reword = editOfPiece(wo);
      const refuseEdit = async (found: Array<{ code: string; detail?: string }>) => {
        await c.query(`update ov.work_orders set state = 'scheduled', meta = (meta - 'personEdit' - 'editOf') || $2, updated_at = $3 where id = $1`, [wo.id, JSON.stringify({ editRefused: { at: now.toISOString(), by: reword!.by, version: av!.id, defects: found.slice(0, 8).map((d) => ({ code: d.code, detail: String(d.detail ?? "").slice(0, 300) })) } }), now]);
        await c.query(`insert into ov.defects (kind, subject, detail) values ('quality', $1, $2)`, [wo.id, { edit: true, defects: found, recruits: classifier.output.recruits }]);
        return { kind: "done" as const, result: { editRefused: found.map((d) => d.code) } };
      };
      if (held && reword) return refuseEdit([...defects, ...(review.output.pass ? [] : [{ code: "review", detail: "the review did not pass it" }]), ...(classifier.output.recruits ? [{ code: "seller_classifier", detail: "it reads as recruiting freelancers or sellers" }] : [])]);
      // The entry it waited in was decided, or its version replaced, while the wording was being checked: the wording
      // is not used, so nothing goes out that nobody approved and nothing is asked for twice.
      const entry = reword ? await one<{ expires_at: string | null }>(c, `select d.expires_at from ov.decision_items d join ov.actions a on a.id = d.current_action_id where d.id = $1 and d.state = 'waiting' and a.id = $2 and a.state = 'pending_review' for update of d`, [reword.itemId, reword.actionId]) : null;
      if (reword && !entry) return refuseEdit([{ code: "decided", detail: "the earlier wording was decided before this one was checked" }]);
      if (held) {
        await c.query(`update ov.work_orders set state = 'blocked', variant = $2, updated_at = $3 where id = $1`, [wo.id, variant, now]);
        await c.query(`insert into ov.defects (kind, subject, detail) values ('quality', $1, $2)`, [wo.id, { defects, reviewer: review.output, recruits: classifier.output.recruits }]);
        return { kind: "done" as const, result: { blocked: defects.map((d) => d.code).concat(review.output.pass ? [] : ["review"]).concat(classifier.output.recruits ? ["seller_classifier"] : []) } };
      }
      // Audience gate: targeting, segments, prospect lists, community choice.
      // An issue's audience is the one recorded on the grant: its intents are the targeting, and a seller-only audience
      // makes the issue seller-only (never widened, skipped without a first-party seller record).
      const sellerOnly = !!wo.audience?.sellerOnly || (!!(issue || pushAudience) && sellerOnlyIssue);
      // Seller-only work to named people (a share pack to an existing seller): each recipient's status is read now
      // from the first-party record that set it, never taken from the plan (seller-status.ts).
      const named = sellerOnly && !issue && !audienceRow?.seller_only ? await namedSellerStatus(c, draft.recipients ?? []) : null;
      const sellerVerification = audienceRow?.seller_only ? { source: (audienceRow.verification?.source ?? "none") as "first_party_seller_record" | "none", verifiedAt: audienceRow.verification?.verifiedAt, allMembersVerified: !!audienceRow.verification?.allMembersVerified } : named ? named.verification : undefined;
      const recipients = issue ? issue.recipients.map((r) => ({ id: r.contactId, sellerStatus: r.sellerStatus as any })) : named ? named.recipients : (draft.recipients ?? []).map((r) => ({ id: r.id, sellerStatus: (r.sellerStatus ?? "unknown") as any }));
      const targeting = { intents: (issue || pushAudience) && audienceRow ? (audienceRow.intents ?? []) : (wo.audience?.intents ?? []), descriptors: wo.audience?.descriptors ?? [], sellerOnly, sellerVerification, expansion: { lookalike: false, broadMatch: false, interestExpansion: false } };
      const gate = evaluateSellerRule("audience", { objective: wo.objective ?? strat.output.objective, products: (wo.products ?? []) as Product[], targeting, recipients: sellerOnly ? recipients : undefined, creative: { text: content.text, title: content.title ?? undefined, imageText: content.imageText, captions: content.captions, headlines: content.headlines, descriptions: content.descriptions, altText: content.altText ?? undefined, ctas: [{ type: strat.output.cta, text: strat.output.cta }], links: content.links } });
      const g = await one(c, `insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome, violations) values ('audience', 'work_order', $1, $2, $3, $4, $5, $6) returning id`, [wo.id, gate.subjectHash, gate.ruleVersion, gate.passed, gate.outcome, JSON.stringify(gate.violations)]);
      if (!gate.passed && reword) return refuseEdit([{ code: "seller_rule", detail: gate.violations.map((v) => v.code).join("; ") || "the seller rule" }]);
      if (!gate.passed) {
        await c.query(`update ov.work_orders set state = 'retired', audience_gate_id = $2, meta = meta || $3, updated_at = $4 where id = $1`, [wo.id, g!.id, { retired: gate.outcome === "skip" ? "seller-only audience not verifiable: skipped" : "seller rule" }, now]);
        return { kind: "done" as const, result: { retired: gate.outcome } };
      }
      // A private preview ends here: written, checked, reviewed and through the audience gate, and kept to be read. No
      // action is made (the database refuses one). When an account is granted, its opportunity is planned from the
      // start, so nothing checked now stands in for a check then (D-055).
      if (wo.preview) {
        await c.query(`update ov.work_orders set state = 'preview', variant = $2, audience_gate_id = $3, updated_at = $4 where id = $1`, [wo.id, variant, g!.id, now]);
        return { kind: "done" as const, result: { preview: av!.id } };
      }
      // Work tied to a window (an event milestone) that has no sending time left inside it is not sent late.
      const closes = typeof wo.meta?.closesAt === "string" ? new Date(wo.meta.closesAt) : null;
      // The opportunity's window orders sends on the account (earliest deadline first, timing.ts).
      const oppWindow = wo.opportunity_id ? await one(c, `select deadline from ov.opportunities where id = $1`, [wo.opportunity_id]) : null;
      const windows = [closes, oppWindow?.deadline ? new Date(oppWindow.deadline) : null].filter((d): d is Date => !!d && !Number.isNaN(d.getTime()));
      const deadline = windows.length ? new Date(Math.min(...windows.map((d) => d.getTime()))) : null;
      const sendAt = await nextSendTime(c, { accountId: wo.account_id, channel: wo.channel, kind: wo.action_kind, choices, now, env, random: deps.random, deadline });
      if (closes && !Number.isNaN(closes.getTime()) && sendAt >= closes) {
        await c.query(`update ov.work_orders set state = 'retired', audience_gate_id = $2, meta = meta || $3, updated_at = $4 where id = $1`, [wo.id, g!.id, { retired: `no sending time inside its window (closes ${closes.toISOString()}; next ${sendAt.toISOString()})` }, now]);
        return { kind: "done" as const, result: { retired: "window closed" } };
      }
      const actionKind: ActionKind = wo.action_kind;
      const proposesChris = wo.meta?.proposesChris === true || responderFlags.proposesChris;
      const pitch = proposesChris ? (typeof wo.meta?.pitch === "string" && wo.meta.pitch ? wo.meta.pitch : content.text) : undefined;
      // A person already pitched is not cold-pitched again while an earlier sequence is open or inside the recorded
      // re-contact cooldown (sequences.ts).
      const recontact = actionKind === "cold_outreach" ? await recontactHold(c, { recipients: draft.recipients ?? [], accountId: wo.account_id, choices, now, env }) : null;
      if (recontact) {
        await c.query(`update ov.work_orders set state = 'retired', audience_gate_id = $2, meta = meta || $3, updated_at = $4 where id = $1`, [wo.id, g!.id, { retired: `re-contact: ${recontact}` }, now]);
        return { kind: "done" as const, result: { retired: "re-contact cooldown" } };
      }
      // A first cold pitch opens its sequence; follow-ups to non-responders come from it (sequences.ts).
      const seq = actionKind === "cold_outreach" ? await openSequence(c, { wo, recipients: draft.recipients ?? [], sendAt, choices, now, env, pitch: pitch ?? null, subject: content.title }) : null;
      // The draft's fields and the provider request, exactly as the classifier and reviewer read them above.
      const outgoing = outgoingOf(wo, content, draft, { destination, ctaType: strat.output.cta }, emailReq);
      const payload = {
        ...outgoing,
        family: wo.family,
        campaignId: wo.id,
        variant,
        segment: wo.audience?.segment ?? null,
        seller: { objective: wo.objective ?? strat.output.objective, products: wo.products ?? [], targeting, recipients: sellerOnly ? recipients : undefined },
        country: wo.meta?.country ?? null,
        requiredChoices: requiredChoicesFor(wo),
        // The chosen contacts, kept so send time can drop an address suppressed since (dispatch).
        ...(issue ? { audience: { id: audienceRow?.id ?? null, lists: issue.lists, chosen: issue.recipients.length, excluded: issue.excluded, membershipReadAt: issue.syncedAt }, members: issue.recipients.map((r) => ({ contactId: r.contactId, address: r.address })) } : {}),
        request: { ...outgoing.request, ...(pushAudience ? pushRequest(wo.operation, pushAudience, { sellerOnly, endsAt: deadline }) : {}) },
        before: wo.meta?.before ?? null,
        after: wo.action_kind === "modify_published" ? content : null,
        proposesChris,
        pitch,
        financial: responderFlags.acceptsFee ? { commits: true, description: "drafted reply accepts a fee" } : (wo.meta?.financial ?? undefined),
        classifier: { proposesChris: responderFlags.proposesChris, commitsMoney: responderFlags.acceptsFee },
        attachments: attachments.map((x) => ({ id: x.id, hash: x.hash, kind: x.kind, title: x.title })),
        conversationId: draft.conversationId ?? null,
        // What this item was made from (assets or actions), so dispatch can refuse one made from a held reply.
        derivedFrom: Array.isArray(wo.meta?.derivedFrom) ? wo.meta.derivedFrom.filter(Boolean).map(String) : [],
        sequenceId: seq?.id ?? wo.meta?.sequenceId ?? undefined,
        sendAt: sendAt.toISOString(),
        decisionItemKey: wo.meta?.decisionItemKey ?? undefined,
      };
      if (actionKind === "paid_launch") {
        // A proposal version, not a send: it waits for its own purchase approval (policy engine) once it exists.
        const r = await draftPaidProposal(c, { wo, payload, assetVersionId: av!.id, sendAt, spendEffect: reg?.spec.spendEffect ?? "may_commit_or_increase", choices, now, env, preflight: preflightFrom(deps, now) });
        const state = r.kind === "action" ? "scheduled" : r.kind === "needs" || r.kind === "blocked" ? "eligible" : "retired";
        await c.query(`update ov.work_orders set state = $2, variant = $3, audience_gate_id = $4, meta = meta || $5, updated_at = $6 where id = $1`, [wo.id, state, variant, g!.id, { paid: r }, now]);
        if (wo.opportunity_id) await c.query(`update ov.opportunities set state = 'acted', updated_at = $2 where id = $1 and state = 'selected'`, [wo.opportunity_id, now]);
        return { kind: "done" as const, result: { paid: r } };
      }
      const res = await createAction(c, {
        // A change prepared again (its live page changed) is a new revision of the same work order.
        actionKey: `wo:${wo.id}:${Number(wo.meta?.revision ?? 1)}`,
        workOrderId: wo.id,
        assetVersionId: av!.id,
        channel: wo.channel,
        operation: wo.operation,
        spendEffect: reg?.spec.spendEffect ?? "may_commit_or_increase",
        accountId: wo.account_id,
        kind: actionKind,
        recipients: (draft.recipients ?? []).map((r) => ({ id: r.id, address: r.address })),
        attachments: attachments.length ? attachments.map((a) => ({ id: a.id, hash: a.hash })) : (wo.meta?.attachments ?? []),
        liveTarget: draft.liveTarget ?? null,
        conversationId: draft.conversationId ?? null,
        payload,
        sendAt,
        evidenceClass: wo.evidence_class,
      });
      if (seq) await c.query(`update ov.sequences set first_action_id = $2 where id = $1`, [seq.id, res.id]);
      if (reword) {
        // The checked wording takes the earlier version's place in the entry it waited in, under every approval that
        // version needed and any the controls ask for now. The earlier version is voided there: nobody approved it.
        const { holdForReview } = await import("../decisions");
        const row = await one<ActionRow>(c, `select * from ov.actions where id = $1`, [res.id]);
        const needed = (await all(c, `select kind from ov.action_requirements where action_id = $1`, [reword.actionId])).map((r) => r.kind as RequirementKind);
        const kinds = [...new Set([...needed, ...((row!.requirement_kinds ?? []) as RequirementKind[])])];
        if (!kinds.length) throw new Error(`the version being replaced (${reword.actionId}) waits for no approval`);
        await holdForReview(c, row!, kinds, now, entry!.expires_at ? new Date(entry!.expires_at) : null);
        await c.query(`update ov.work_orders set meta = (meta - 'personEdit' - 'editOf' - 'editRefused') || $2 where id = $1`, [wo.id, JSON.stringify({ reworded: { at: reword.at, by: reword.by, version: av!.id } })]);
      }
      // A scannable code for linked work that carries one (event invitations): it encodes this work order's short
      // link. Made once per work order; the send never waits for it (links.ts).
      if (wo.meta?.qr === true && destination && !wo.meta?.qrCode?.code) await attachQrToWorkOrder(c, { workOrderId: wo.id, now }, { base: deps.links?.base ?? null, store: deps.media?.store ?? null });
      await c.query(`update ov.work_orders set state = 'scheduled', variant = $2, audience_gate_id = $3, next_decision_at = $4, updated_at = $5 where id = $1`, [wo.id, variant, g!.id, sendAt, now]);
      if (wo.opportunity_id) await c.query(`update ov.opportunities set state = 'acted', updated_at = $2 where id = $1 and state = 'selected'`, [wo.opportunity_id, now]);
      return { kind: "done" as const, result: { action: res.id, sendAt: sendAt.toISOString(), applied: applied.length } };
    });
  } catch (e) {
    if (isNoModel(e)) return waitForModel(ctx, wo, e, now, env);
    throw e;
  }
}

/**
 * No configured model may take a task at its tier: only this work order waits (never on a weaker model), and it
 * resumes by itself once the gate certifies one. Everything that needs no model, or a model it has, continues.
 */
async function waitForModel(ctx: JobCtx, wo: { id: string }, e: RoleRefused, now: Date, env: ReturnType<typeof envClass>): Promise<Awaited<ReturnType<Handler>>> {
  await ctx.tx("ov_app", async (c) => {
    // The role and the level that had no tested model are kept with the piece: its next attempt asks about them first.
    await c.query(`update ov.work_orders set state = 'queued', meta = case when $3::jsonb is null then meta else meta || jsonb_build_object('modelWait', $3::jsonb) end, updated_at = $2 where id = $1`, [wo.id, now, e.need ? JSON.stringify(e.need) : null]);
    await openException(c, {
      kind: "capability", scope: `capability:${e.code}`, summary: `Production waits: ${e.message}`, tried: [wo.id],
      ifNoAnswer: "This work waits for a qualified model; discovery, measurement and work other models can take continue.",
      smallestFix: e.code === "no_qualified_model" ? "Add a stronger model under Accounts → AI providers and models, so the private check can approve it for this level of work." : "Configure a model provider; the private model check runs automatically.",
    });
  });
  const wait = num(await ctx.tx("ov_app", (c) => loadChoices(c)), "scheduler.pulse_interval_seconds", [], now, env);
  return { kind: "defer", dueAt: new Date(now.getTime() + wait * 4 * 1000), wake: "capability", reason: e.message };
}

/**
 * What a job chose by chance is chosen once: kept with the answers its models gave (table ov.job_answers, cleared when
 * the job ends), and taken again by a later attempt. A choice that cannot be kept or read is simply made.
 */
async function keptChoice<T>(ctx: JobCtx, name: string, choose: () => T): Promise<T> {
  const key = `choice:${name}`;
  try {
    const row = await ctx.tx("ov_app", (c) => one<{ run: { value: T } }>(c, `select run from ov.job_answers where job_id = $1 and key = $2`, [ctx.job.id, key]));
    if (row?.run && "value" in row.run) return row.run.value;
    const value = choose();
    await ctx.tx("ov_app", (c) => c.query(`insert into ov.job_answers (job_id, key, role_id, run, created_at) values ($1, $2, 'choice', $3, $4) on conflict (job_id, key) do nothing`, [ctx.job.id, key, JSON.stringify({ value }), ctx.now]));
    return value;
  } catch (e) {
    if (e instanceof LeaseLost) throw e;
    ctx.deps.log("choice_not_kept", { job: ctx.job.id, name, error: String((e as Error)?.message ?? e).slice(0, 200) });
    return choose();
  }
}

const OUTREACH_KINDS = new Set(["cold_outreach", "follow_up"]);

/** The fields of a work order that decide which roles write and check it. */
interface PieceShape {
  role?: string | null;
  action_kind?: string | null;
  preview?: boolean | null;
  meta?: { pitch?: unknown; daily?: unknown; agent?: unknown; personEdit?: { text?: unknown } | null; editOf?: unknown; requestedItem?: unknown; locale?: unknown } | null;
}
/** What a person's wording for a piece that waits for approval is meant to replace (rework.ts, D-104), if this is one. */
function editOfPiece(wo: { preview?: boolean | null; meta?: Record<string, any> | null }): { actionId: string; itemId: string; by: string | null; at: string | null } | null {
  const e = wo.meta?.editOf;
  if (wo.preview || !e || typeof e.actionId !== "string" || typeof e.itemId !== "string") return null;
  return { actionId: e.actionId, itemId: e.itemId, by: typeof e.by === "string" ? e.by : null, at: typeof e.at === "string" ? e.at : null };
}
/** The role and the level of work an earlier attempt of this piece found no tested model for, if it recorded one. */
function refusedLevelOf(wo: { meta?: { modelWait?: unknown } | null }): { roleId: RoleId; tier: Tier } | null {
  const w = wo.meta?.modelWait as { roleId?: unknown; tier?: unknown } | undefined;
  return w && typeof w.roleId === "string" && w.roleId in ROLE_SPECS && (w.tier === "routine" || w.tier === "demanding") ? { roleId: w.roleId as RoleId, tier: w.tier } : null;
}
/** A follow-up to a first pitch that proposed Chris: its sequence recorded the approved pitch, and code builds it. */
const isRuleCFollowUp = (wo: PieceShape): boolean => wo.action_kind === "follow_up" && typeof wo.meta?.pitch === "string" && wo.meta.pitch.trim().length > 0;
/** A private draft, or a piece that waits for approval, that carries a person's own wording (rework.ts): the copy as they wrote it. */
const hasOwnWording = (wo: PieceShape): boolean => (!!wo.preview || !!wo.meta?.editOf || !!wo.meta?.agent) && typeof wo.meta?.personEdit?.text === "string" && wo.meta.personEdit.text.trim().length > 0;

/**
 * The model roles a piece passes through, in the order it reaches them, from the same conditions its steps use. A
 * reply has no brief and no editor. A follow-up built in code has no writer. A person's own wording has no writer
 * and no editor: the person is both. Every piece is read by the factual and policy review and by the seller-rule
 * classifier, whoever wrote it.
 */
export function rolesAhead(wo: PieceShape, image: boolean): RoleId[] {
  const ahead = everyRoleAhead(wo, image);
  // No model reviews a piece (D-098), so none waits for a reviewing model.
  return MODEL_REVIEWS ? ahead : ahead.filter((r) => r !== "reviewer" && r !== "editor");
}

function everyRoleAhead(wo: PieceShape, image: boolean): RoleId[] {
  if (wo.role === "responder") return [...(wo.meta?.requestedItem ? (["copywriter"] as const) : []), "responder", "reviewer", "seller_rule_classifier"];
  if (isRuleCFollowUp(wo)) return ["reviewer", "seller_rule_classifier"];
  const own = hasOwnWording(wo);
  const localised = !own && typeof wo.meta?.locale === "string" && BRITISH_LOCALES.test(wo.meta.locale);
  // Wording for a piece that waits for approval keeps the brief of the version it replaces: no strategist either.
  return [...((own && !wo.preview) || wo.meta?.daily || wo.meta?.agent ? [] : (["strategist"] as const)), ...(own ? [] : (["copywriter"] as const)), "reviewer", ...(own ? [] : (["editor"] as const)), ...(localised ? (["localiser"] as const) : []), ...(image ? (["designer"] as const) : []), "seller_rule_classifier"];
}

/**
 * A repair that made no progress at routine tier is tried on a model certified for demanding work of the same role:
 * the remaining defects say the routine model could not fix them. With no such model configured the escalated call is
 * refused, the defects stay, and they block the item as before: nothing is downgraded or sent with them.
 */
const unlessNoDemanding = (escalated: boolean) => (e: unknown): null => {
  if (escalated && e instanceof RoleRefused && e.code === "no_qualified_model") return null;
  throw e;
};

/**
 * What one repair loop has asked for so far. A writer gets only the brief and the list of defects, never its earlier
 * draft, so a list naming just the newest one lets the next version bring back what an earlier one fixed: every
 * repair is therefore given everything asked until then, the newest first. A repair made progress when fewer defects
 * are left, or when all that is left is of a kind nobody had asked about: it fixed what it was given and showed
 * something new. Each kind counts as new once, so a loop always ends.
 */
function repairLog(): { ask(defects: readonly Defect[]): Defect[]; progressed(left: readonly Defect[]): boolean } {
  const asked: Defect[] = [];
  let latest = 0;
  return {
    ask(defects) {
      latest = defects.length;
      const same = (a: Defect, b: Defect) => a.code === b.code && a.detail === b.detail;
      const earlier = asked.filter((e) => !defects.some((d) => same(d, e)));
      for (const d of defects) if (!asked.some((e) => same(d, e))) asked.push({ code: d.code, detail: d.detail });
      return [...defects.map((d) => ({ code: d.code, detail: d.detail })), ...earlier];
    },
    progressed: (left) => left.length < latest || left.every((d) => !asked.some((e) => e.code === d.code)),
  };
}

/** What a piece of work is about, as the words its subcategories are matched against. */
const topicWords = (texts: unknown[]): string[] => [...new Set(texts.flatMap((t) => String(t ?? "").toLowerCase().split(/[^a-z0-9]+/)).filter((w) => w.length > 2 && !GENERIC_WORDS.has(w)))];
const GENERIC_WORDS = new Set("the and for with from your you our their his her its what who how why when where which that this these those are was were has have had can could should would will not but any all more most some into about than then them they does did service services misc other http https www com legiit categories".split(" "));

/** Whether a directory subcategory has to do with the work: one of its own words, or the start of one, is in the work's. */
export function subcategoryConcerns(name: string, topic: readonly string[]): boolean {
  const same = (a: string, b: string) => a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)));
  return topicWords([name]).some((w) => topic.some((t) => same(w, t)));
}

/** Where a fact comes from, when that is a name. The address of the page it was read on is for the record: a writer
 * shown one links it, and the link check then refuses the draft. */
const namedSource = (source: unknown): string | undefined => (typeof source === "string" && !/^https?:\/\//i.test(source) ? source : undefined);

/**
 * The verified facts a work order's writers and reviewer are given (an expired coupon offer is never among them).
 * Of Legiit's directory they get every top-level category and the subcategories the work has to do with: the whole
 * list of some 160 subcategories in every call cost more than the writing and said nothing about the item (D-061).
 * `factRows` stays complete: the checks in code compare the copy with everything verified.
 */
export async function verifiedFactsFor(c: pg.PoolClient, wo: { angle?: string | null; destination_url?: string | null; evidence?: { findingIds?: string[] } | null; meta?: Record<string, any> | null }, now: Date) {
  const factRows = (await all(c, `select key, value from ov.facts where status = 'verified' order by key`)).filter((f) => materialFact(f.key, wo.meta?.event));
  // A coupon whose offer has expired is never given to a writer; one stated anyway is removed by repair (offerDefects).
  const ids = Array.isArray(wo.evidence?.findingIds) ? wo.evidence.findingIds : [];
  const evidence = ids.length ? await all(c, `select summary, quote from ov.findings f where id = any($1) and ${standsSql("f")}`, [ids]) : [];
  const topic = topicWords([wo.angle, wo.destination_url, wo.meta?.service, wo.meta?.requestedTopic, ...evidence.flatMap((e) => [e.summary, e.quote])]);
  // The day's own pieces know their subject: they get the facts of the product they are about and the categories the
  // subject names, and nothing else, which is most of what a short piece costs (D-123).
  const about = wo.meta?.daily ? (/command[- ]center/i.test(`${wo.angle ?? ""} ${wo.destination_url ?? ""}`) ? /^claim\.command-center/ : /^claim\.marketplace/) : null;
  const concerns = (f: { key: string; value: any }) => {
    // A starting price belongs to the piece that sends people to that page, or to one about prices in general.
    if (String(f.key).startsWith("price:")) return !!wo.meta?.daily?.prices || (typeof f.value?.source === "string" && f.value.source === wo.destination_url);
    const category = String(f.key).startsWith("category:");
    if (about && !category) return about.test(f.key);
    return !category || (!about && f.value?.level !== "subcategory") || !wo.angle || subcategoryConcerns(String(f.value?.name ?? ""), topic);
  };
  const facts = factRows.filter((f) => !offerExpired(f.value, now) && concerns(f as { key: string; value: any })).map((f) => ({ id: f.key as string, statement: factStatement(f.key, f.value), source: namedSource(f.value?.source) }));
  return { factRows, facts };
}

/**
 * The call to action that fits where the link goes. The strategist does not see the planned page; asked to "view the
 * category" while the link opened the whole marketplace, a writer added a category address of its own and the item was
 * refused for it.
 */
export function ctaForDestination(cta: CtaType, destinationUrl: string | null | undefined): CtaType {
  if (cta !== "view_category" && cta !== "view_service") return cta;
  let path = "/";
  try {
    path = new URL(destinationUrl ?? "").pathname.replace(/\/+$/, "") || "/";
  } catch {
    /* no page is linked */
  }
  const general = path === "/" || path === "/marketplace";
  return (cta === "view_category" ? path.startsWith("/categories/") : !general && !path.startsWith("/categories/")) ? cta : "browse_services";
}

/** The audience a review's brief names. */
export function reviewAudience(wo: { audience?: { intents?: string[] } | null }): string {
  return (wo.audience?.intents ?? []).join(",");
}

/** For a reply: what the person wrote (its classified summary and any quoted fee) and what we pitched them. */
export function conversationForReview(wo: { role?: string; meta?: Record<string, any> | null }): { theirMessage: string; ourPitch: string } | null {
  if (wo.role !== "responder") return null;
  const cls = wo.meta?.classification ?? {};
  const feeText = cls.fee ? `Quoted fee: ${cls.fee.amountMinor / 100} ${cls.fee.currency}.` : "";
  return { theirMessage: [String(cls.summary ?? ""), feeText].filter(Boolean).join(" ").slice(0, 2000), ourPitch: String(wo.meta?.ourPitchSummary ?? "").slice(0, 600) };
}

/**
 * What an action carries to the provider, apart from its routing: the draft's text fields and the provider request.
 * Produce computes the outgoing surface the classifier and reviewer read from this, and builds the action's payload
 * from it, so the two are the same surface (src/core/clearance.ts).
 */
function outgoingOf(wo: any, content: AssetDraftContent, draft: WorkOrderDraft, chosen: { destination: string | null; ctaType: string }, email: Record<string, unknown> | null) {
  return {
    text: content.text,
    title: content.title,
    links: content.links,
    imageText: content.imageText ?? [],
    ...(content.captions ? { captions: content.captions } : {}),
    media: content.media ?? [],
    ...(content.headlines ? { ad: { headlines: content.headlines, descriptions: content.descriptions ?? [] } } : {}),
    ctas: [{ type: chosen.ctaType, text: chosen.ctaType, href: chosen.destination ?? undefined }],
    destinations: wo.destination_url && chosen.destination ? [wo.destination_url] : [],
    request: { ...providerRequest(wo, content, draft, chosen), ...email },
  };
}

/** A text as its reader sees it repeated: without links, case, spacing or punctuation. */
const wordsOnly = (text: string) => text.replace(/\bhttps?:\/\/\S+/gi, " ").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Every original post this account has out, scheduled or in flight, by its words, with the day it was made. */
async function saidBefore(c: pg.PoolClient, accountId: string, workOrderId: string): Promise<Map<string, Date>> {
  const rows = await all(
    c,
    `select v.content->>'text' as text, a.created_at from ov.actions a join ov.asset_versions v on v.id = a.asset_version_id
      where a.account_id = $1 and a.kind = 'original' and a.work_order_id is distinct from $2 and a.state not in ('declined', 'expired', 'voided', 'retired', 'skipped', 'failed')
      order by a.created_at`,
    [accountId, workOrderId],
  );
  return new Map(rows.map((r) => [wordsOnly(String(r.text ?? "")), new Date(r.created_at)]));
}

/**
 * Follow-on work builds on a topic that did well; it never posts the same words again. Platforms treat that as
 * duplicate content, and its readers have seen it. The writer is asked for something new; what cannot be made new is
 * not sent.
 */
function repeatDefects(text: string, said: ReadonlyMap<string, Date>): Defect[] {
  const words = wordsOnly(text);
  const at = words ? said.get(words) : undefined;
  return at ? [{ code: "repeats_own_post", detail: `this account already posted these words on ${at.toISOString().slice(0, 10)}: say something new that builds on them` }] : [];
}

function toContent(wo: any, out: { title: string | null; text: string; altText: string | null; headlines?: string[]; descriptions?: string[] }, destination: string | null): AssetDraftContent {
  // Where the provider follows links written in the text, the planned destination is written into the copy when the
  // writer left it out, before the checks and the review read it: what is reviewed is what is sent (D-049).
  // An email's subject has its own place; a writer sometimes repeats it as the first line of the text.
  if (out.title && /^subject:/i.test(out.text.trimStart())) out = { ...out, text: out.text.trimStart().replace(/^subject:[^\n]*\n+/i, "") };
  out = { ...out, text: textWithDestination(wo.operation, out.text, destination) };
  const links = (out.text.match(/\bhttps?:\/\/[^\s)]+/g) ?? []).filter((u: string, i: number, a: string[]) => a.indexOf(u) === i);
  if (destination && !links.includes(destination)) links.push(destination);
  return { channel: wo.channel, form: wo.form, title: out.title, text: out.text, links, altText: out.altText, ...(out.headlines ? { headlines: out.headlines } : {}), ...(out.descriptions ? { descriptions: out.descriptions } : {}) };
}

/** Provider text limits are provider facts recorded on the operation; empty text never passes. */
/** Where the work's link leads: the operation that sends it, the tracked link and the planned destination itself. */
function deliveryOf(wo: any, destination: string | null): { operation: string | null; tracked: string | null; url: string | null } {
  return { operation: wo.operation ?? null, tracked: destination, url: destination ? (wo.destination_url ?? null) : null };
}

function channelValidators(c: AssetDraftContent, maxChars: number | null, ad: Parameters<typeof adCreativeDefects>[1] | null, delivery?: ReturnType<typeof deliveryOf>, lengthRule: LengthRule = "chars"): Defect[] {
  const d: Defect[] = [];
  if (!c.text.trim()) d.push({ code: "empty", detail: "no text" });
  // What the copy promises against where its link leads, on the operation that sends it (D-049).
  if (delivery) d.push(...promiseDefects(delivery.operation, c.text, delivery));
  const length = textLength(c.text, lengthRule);
  if (maxChars !== null && length > maxChars) d.push({ code: "too_long", detail: `${length} > ${maxChars}${lengthRule === "chars" ? "" : ` (${lengthRule})`}` });
  // Ad creative the platform requires: checked in code, never truncated (the approved creative is what launches).
  if (ad) d.push(...adCreativeDefects({ headlines: c.headlines ?? [], descriptions: c.descriptions ?? [] }, ad));
  return d;
}

export function channelRules(channel: string): string[] {
  const common = ["Claims only from verified facts", "No seller or freelancer recruitment", "No false urgency, fake testimonials or impersonation"];
  if (channel === "instagram") return [...common, "Captions carry no clickable link"];
  if (channel === "x") return [...common, "Automated account label is set on the account; no unsolicited mentions"];
  return common;
}

function requiredChoicesFor(wo: any): Array<{ key: string; scopes: string[] }> {
  const acct = wo.account_id ? [`account:${wo.account_id}`] : [];
  const req: Array<{ key: string; scopes: string[] }> = [{ key: "measurement.evaluate_after_hours", scopes: [`channel:${wo.channel}`, ...acct] }];
  if (wo.action_kind === "original") req.push({ key: "posting.max_per_day", scopes: acct });
  if (wo.action_kind === "cold_outreach" || wo.action_kind === "follow_up") req.push({ key: "outreach.max_new_per_day", scopes: acct });
  if ((wo.action_kind === "newsletter" || wo.action_kind === "return_campaign") && wo.account_id) req.push({ key: "newsletter.min_days_between_issues", scopes: spacingScopes(wo.account_id, wo.audience?.segment) });
  return req;
}

/** The provider request body is built by the family's operation mapping; adapters translate it to the API call. */
function providerRequest(wo: any, content: AssetDraftContent, draft: WorkOrderDraft, chosen: { destination: string | null; ctaType: string }): Record<string, unknown> {
  return {
    text: content.text,
    title: content.title,
    // The provider's own link field, where its adapter has one: Pinterest's link, or a preview card on a Facebook or
    // Threads post without media (a photo post's link belongs in its text). Never another URL found in the text (D-049).
    link: linkField(wo.operation, chosen.destination, (content.media ?? wo.meta?.media ?? []).length > 0),
    // A Pin's text is its description (the Pinterest adapter sends `description`).
    ...(wo.operation === "pinterest.pins.create" ? { description: content.text } : {}),
    altText: content.altText ?? null,
    recipients: draft.recipients ?? [],
    conversationId: draft.conversationId ?? null,
    threadId: wo.meta?.threadId ?? null,
    subject: wo.meta?.subject ?? content.title ?? null,
    inReplyTo: wo.meta?.inReplyTo ?? null,
    liveTarget: draft.liveTarget ?? null,
    segment: wo.audience?.segment ?? null,
    form: wo.form,
    // The tracked destination and call-to-action type the strategist chose (the site builds its buyer button from them).
    destination: chosen.destination,
    ctaType: chosen.ctaType,
    media: content.media ?? wo.meta?.media ?? [],
    ...mediaRequestFields(wo.operation, content.media ?? []),
    ...wo.meta?.request,
  };
}

/** The email provider's request for an issue: its lists, the chosen contacts and the account's recorded sender ids. */
function emailRequest(issue: Extract<RecipientChoice, { kind: "ok" }>, meta: Record<string, any> | null | undefined): Record<string, unknown> {
  const ids = issue.lists.map((l) => l.replace(/^campaign:/, ""));
  const gr = (meta?.getresponse ?? {}) as Record<string, unknown>;
  return {
    campaignIds: ids,
    campaignId: ids[0],
    contactIds: issue.recipients.map((r) => r.contactId),
    ...(typeof gr.fromFieldId === "string" ? { fromFieldId: gr.fromFieldId } : {}),
    ...(typeof gr.replyToFieldId === "string" ? { replyToFieldId: gr.replyToFieldId } : {}),
  };
}

/**
 * Legiit's request for a push or an on-site placement to an audience recorded on the push interface's grant: the push
 * goes to its one segment; the placement is for the audience's intents and ends when the work's own window closes.
 */
function pushRequest(operation: string, audience: { lists?: string[] | null; intents?: string[] | null }, o: { sellerOnly: boolean; endsAt: Date | null }): Record<string, unknown> {
  if (operation === "placements.create") return { intents: audience.intents ?? [], sellerOnly: o.sellerOnly, endsAt: o.endsAt ? o.endsAt.toISOString() : null };
  return { segmentIds: (audience.lists ?? []).filter((l) => l.startsWith("segment:")).map((l) => l.slice("segment:".length)) };
}

/** Stable campaign, asset and variant ids on every link; existing parameters (affiliate ids, Legiit tracking) are kept. */
export function trackedUrl(url: string, wo: { id: string; channel: string; family: string }): string {
  const u = new URL(url);
  if (!u.searchParams.has("utm_source")) u.searchParams.set("utm_source", "overvoid");
  if (!u.searchParams.has("utm_medium")) u.searchParams.set("utm_medium", wo.channel);
  if (!u.searchParams.has("utm_campaign")) u.searchParams.set("utm_campaign", wo.family);
  u.searchParams.set("ov_c", wo.id);
  return u.toString();
}

export { DIMENSIONS };
export type { JobCtx, pg };
