/**
 * Everything a person can change from the dashboard. Each function checks the person's role first; the database
 * checks it again (migration 0015) and attributes the change to the signed-in person. No function here can change
 * the seller rule, provider billing or a plan: those have no operation at all.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import type { Db } from "../../db/pool";
import { all, one } from "../../db/pool";
import { recordDecision, StaleDraft } from "../../engine/decisions";
import { hasAuthority, scopeFor } from "../../core/policy/approvals";
import { toPolicyAction, type ActionRow } from "../../engine/action-model";
import { REVOKED_SQL } from "../../engine/pipeline/paid";
import { purchaseTerms, termsFingerprint } from "../../engine/pipeline/paid-terms";
import { PRODUCTS, type RequirementKind, type Role } from "../../core/types";
import { findRecruitmentWording } from "../../core/policy/seller-rule";
import { ExclusionZ } from "../../core/policy/exclusions";
import { AudienceDefZ, LIST_PREFIX_BY_CHANNEL, type AudienceDef } from "../../core/email-audience";
import type { PriorityRecord } from "../../core/priority";
import { Forbidden, requireOwner, requireRole, requireSession, requireStepUp, webTx, type WebSession } from "../session";
import { InvalidFactInput, recordFact } from "../../engine/pipeline/facts";
import { CHOICE_KEYS } from "../../core/operating-choices";
import { writeChoiceVersion } from "../../engine/choices";
import { parseListText, staffList, validateStaffList } from "../../core/staff-lists";
import { parseKit } from "../../media/brand";
import { parseSetupSetting, recordedPanelModels, setupSetting, type SetupSettingKey } from "../../core/setup-settings";
import { evidenceClassOfEnv } from "../../core/types";
import { parseCandidates } from "../../gate/candidates";
import { aliasLines, candidateLines } from "./model-lines";

export class InvalidInput extends Error {
  readonly status = 400;
}

const parse = <T>(schema: z.ZodType<T>, v: unknown): T => {
  const r = schema.safeParse(v);
  if (!r.success) throw new InvalidInput(r.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; "));
  return r.data;
};

async function audit(c: import("pg").PoolClient, s: WebSession, action: string, subject: string, detail: unknown) {
  await c.query(`insert into ov.audit_log (actor, action, subject, detail) values ($1, $2, $3, $4)`, [s.userId, action, subject, detail ?? {}]);
}

const roleOf = (s: WebSession) => (s.isOwner ? [...s.roles, "owner"] : s.roles) as Role[];

// ---------------------------------------------------------------------------------------------
// Decisions waiting
// ---------------------------------------------------------------------------------------------

const DecideInput = z.object({
  itemIds: z.array(z.string().uuid()).min(1).max(200),
  verdict: z.enum(["approve", "reject"]),
  /** The requirements shown on screen that this person decides. Omitted: every open one they have authority for. */
  kinds: z.array(z.string()).optional(),
  note: z.string().max(2000).optional(),
  /** The draft shown on screen for each entry (entry id → action id). An approval covers exactly that draft: when a
   * newer draft has replaced it in the entry since, the decision is refused and the person decides on the new one. */
  shown: z.record(z.string().uuid(), z.string().uuid()).optional(),
  /** For a paid launch, the fingerprint of the full fixed proposal shown on screen (entry id → fingerprint). A purchase
   * approval that does not name exactly the proposal now in the entry is refused (OD-27). */
  purchase: z.record(z.string().uuid(), z.string().regex(/^[0-9a-f]{64}$/)).optional(),
});

export interface DecideResult {
  itemId: string;
  decided: RequirementKind[];
  stillOpen: RequirementKind[];
  rejected: boolean;
}

/**
 * Record one person's decision on one or more entries (Chris can approve a list of pitches at once). A decision
 * names exactly the requirements it covers; requirements this person has no authority for stay open in the same
 * entry, with no second request. A purchase needs the second sign-in step; rule C needs the owner.
 */
export async function decide(db: Db, s0: WebSession | null, input: unknown, now: Date): Promise<DecideResult[]> {
  const s = requireSession(s0);
  const v = parse(DecideInput, input);
  const roles = roleOf(s);
  return webTx(db, s, async (c) => {
    const out: DecideResult[] = [];
    for (const itemId of v.itemIds) {
      const item = await one(c, `select d.id, d.current_action_id from ov.decision_items d where d.id = $1 and d.state = 'waiting'`, [itemId]);
      if (!item) throw new InvalidInput(`entry ${itemId} is no longer waiting`);
      const seen = v.shown?.[itemId];
      if (seen && seen !== item.current_action_id) throw new InvalidInput("a newer draft replaced the one you saw in this entry; decide on the current version");
      // A person's new wording for this piece is being checked (D-104): the text in the entry is about to be replaced,
      // so it is not decided now. A check that never comes back stops holding the entry after two hours.
      const rewording = await one(
        c,
        `select 1 as x from ov.actions a join ov.work_orders w on w.id = a.work_order_id
          where a.id = $1 and (exists (select 1 from ov.jobs j where j.class = 'rework' and j.state in ('queued', 'running', 'deferred') and j.payload->>'workOrderId' = w.id::text and j.payload->>'kind' = 'edit')
             or (w.meta ? 'editOf' and w.state in ('queued', 'producing', 'checking', 'repairing') and (w.meta->'editOf'->>'at')::timestamptz > $2::timestamptz - interval '2 hours'))`,
        [item.current_action_id, now],
      );
      if (rewording) throw new InvalidInput("New wording for this piece is being checked. It shows here in a few minutes; decide then.");
      const open = (await all(c, `select kind from ov.action_requirements where action_id = $1 and state in ('open', 'void')`, [item.current_action_id])).map((r) => r.kind as RequirementKind);
      const asked = v.kinds ? open.filter((k) => v.kinds!.includes(k)) : open;
      const mine = asked.filter((k) => hasAuthority(roles, k));
      if (!mine.length) throw new Forbidden(asked.length ? "you have no authority for these requirements" : "nothing open for you to decide on this entry");
      if (mine.includes("purchase") && v.verdict === "approve") {
        requireStepUp(s);
        await requireShownPurchase(c, item.current_action_id, v.purchase?.[itemId]);
      }
      const r = await recordDecision(c, { itemId, userId: s.userId, verdict: v.verdict, kinds: mine, stepUp: s.stepUp, note: v.note, now }).catch((e) => {
        throw e instanceof StaleDraft ? new InvalidInput(e.message) : e;
      });
      out.push({ itemId, decided: mine, stillOpen: r.open, rejected: r.rejected });
    }
    return out;
  });
}

/**
 * A paid launch is approved only on the full fixed proposal the person was shown: its version, account, every creative
 * variant, destination, targeting, placements, bidding, dates, currency, platform cap, reserve and maximum total. The
 * form carries the fingerprint of what it displayed; anything else (no terms, an earlier version's) is refused, and a
 * request that differs from its fixed version cannot be approved at all. Rejecting needs no terms: it only stops spend.
 */
async function requireShownPurchase(c: import("pg").PoolClient, actionId: string, shown: string | undefined) {
  const a = await one(c, `select kind from ov.actions where id = $1`, [actionId]);
  if (a?.kind !== "paid_launch") return;
  const t = await purchaseTerms(c, actionId);
  if (!t) throw new InvalidInput("this purchase has no fixed proposal version to approve");
  if (t.problems.length) throw new InvalidInput(`this purchase cannot be approved: ${t.problems.join("; ")}`);
  if (shown !== termsFingerprint(t)) throw new InvalidInput("a purchase is approved only on the full proposal shown with it (version, account, creative, destination, targeting, placements, bidding, dates, currency, cap, reserve and maximum); open the current proposal and decide again");
}

/** States in which an approved launch can still be stopped: not yet sent, being sent, or running. */
const REVOCABLE_LAUNCH = ["eligible", "scheduled", "deferred", "pending_review", "dispatching", "submitted", "uncertain", "verified"];

/**
 * Revoke a purchase approval already given (brief section 5). Anyone with purchase authority may do it, with no second
 * sign-in step: it only reduces spend. It is recorded as this person's own reject decision on the exact purchase scope,
 * so dispatch and every retry decline a launch not yet sent (the latest decision wins), and the paid monitor, queued
 * now, pauses a campaign already running and shows it as pausing until the platform confirms the pause.
 */
export async function revokePurchase(db: Db, s0: WebSession | null, launchActionId: unknown, note: unknown, now: Date) {
  const s = requireSession(s0);
  if (!hasAuthority(roleOf(s), "purchase")) throw new Forbidden("only a purchase approver or the owner can revoke a purchase approval");
  const id = parse(z.string().uuid(), launchActionId);
  const why = parse(z.string().max(2000).optional(), typeof note === "string" && note.trim() ? note.trim() : undefined);
  return webTx(db, s, async (c) => {
    const a = await one<ActionRow & { revoked: boolean }>(c, `select a.*, ${REVOKED_SQL("a")} as revoked from ov.actions a where a.id = $1 and a.kind = 'paid_launch'`, [id]);
    if (!a?.decision_item_id) throw new InvalidInput("no approved paid launch with that id");
    if (a.revoked) throw new InvalidInput("this purchase approval has already been revoked");
    if (!REVOCABLE_LAUNCH.includes(a.state)) throw new InvalidInput(`this launch is ${a.state}; there is nothing left to stop`);
    const approved = await one(c, `select 1 from ov.approval_decisions where decision_item_id = $1 and verdict = 'approve' and covers @> '[{"kind": "purchase"}]'::jsonb`, [a.decision_item_id]);
    if (!approved) throw new InvalidInput("this launch has no purchase approval to revoke");
    const managed = await one(c, `select id, state from ov.managed_campaigns where launch_action_id = $1`, [id]);
    if (managed && managed.state !== "active") throw new InvalidInput(`this campaign is already ${managed.state === "ended" ? "ended" : "paused"}`);
    const d = await one(
      c,
      `insert into ov.approval_decisions (decision_item_id, decider_user_id, verdict, covers, step_up, decided_at, note) values ($1, $2, 'reject', $3, $4, $5, $6) returning id`,
      [a.decision_item_id, s.userId, JSON.stringify([scopeFor("purchase", toPolicyAction(a))]), s.stepUp, now, `revoked${why ? `: ${why}` : ""}`],
    );
    await audit(c, s, "purchase.revoke", id, { decisionId: d!.id, launchState: a.state, managedCampaignId: managed?.id ?? null, note: why ?? null });
    await c.query(`insert into ov.jobs (key, class, payload, due_at) values ($1, 'paid_monitor', $2, $3) on conflict (key) do nothing`, [`paid_monitor:revoke:${d!.id}`, { revokedLaunch: id, stop: true }, now]);
    return { running: !!managed || ["dispatching", "submitted", "uncertain", "verified"].includes(a.state) };
  });
}

// ---------------------------------------------------------------------------------------------
// Owner-only controls
// ---------------------------------------------------------------------------------------------

/**
 * Review A or B, each independently, by the owner only. Turning one off releases nothing already waiting; turning
 * one back on holds every affected unsent action at dispatch and at retry (the engine reads the control there).
 */
export async function setReviewControl(db: Db, s0: WebSession | null, control: unknown, enabled: unknown, now: Date = new Date()) {
  const s = requireOwner(requireSession(s0));
  const ctl = parse(z.enum(["review_a", "review_b", "review_o"]), control);
  const on = parse(z.boolean(), enabled);
  return webTx(db, s, async (c) => {
    const row = await one(c, `update ov.review_controls set enabled = $2 where control = $1 returning control, enabled, changed_at`, [ctl, on]);
    await audit(c, s, `review_control.${on ? "on" : "off"}`, ctl, {});
    // Back on: every affected unsent action is held at once (the engine's review_control_on job, at the next pulse).
    if (on) await c.query(`insert into ov.jobs (key, class, payload, due_at) values ($1, 'review_control_on', $2, $3) on conflict (key) do nothing`, [`review_control_on:${ctl}:${now.toISOString()}`, { control: ctl }, now]);
    return row;
  });
}

const PriorityInput = z.object({
  classes: z.object(Object.fromEntries(PRODUCTS.map((p) => [p, z.enum(["primary", "distant_third", "eligible", "low"])])) as Record<(typeof PRODUCTS)[number], z.ZodEnum<{ primary: "primary"; distant_third: "distant_third"; eligible: "eligible"; low: "low" }>>),
  override: z.object({ minEvidence: z.number().min(0).max(1), minRelevance: z.number().min(0).max(1), maxHoursToClose: z.number().positive().max(24 * 365), maxPrimaryDelayCost: z.number().min(0).max(1) }),
  weights: z.object({ primary: z.number().positive().max(10), distant_third: z.number().positive().max(10), eligible: z.number().positive().max(10), low: z.number().positive().max(10) }),
  rationale: z.string().min(1).max(4000),
});

/** Chris's priorities: a new immutable version, set by the owner only. Learning cannot change them. */
export async function setPriorities(db: Db, s0: WebSession | null, input: unknown, now: Date) {
  const s = requireOwner(requireSession(s0));
  const v = parse(PriorityInput, input);
  return webTx(db, s, async (c) => {
    const cur = await one(c, `select version from ov.priorities order by version desc limit 1`);
    const version = (cur?.version ?? 0) + 1;
    const record: PriorityRecord = { version, classes: v.classes, override: v.override, weights: v.weights, basis: { status: "owner_set", rationale: v.rationale, setBy: s.userId, setAt: now.toISOString() } };
    await c.query(`insert into ov.priorities (version, record, set_by, set_at) values ($1, $2, $3, $4)`, [version, record, s.userId, now]);
    await audit(c, s, "priorities.set", String(version), {});
    return record;
  });
}

const SourceZ = z.object({ url: z.string().max(2000), title: z.string().max(300), readAt: z.string().max(40), applicability: z.string().max(500) });
const ChoiceInput = z.object({
  key: z.enum(CHOICE_KEYS),
  scope: z.string().regex(/^(global|[a-z_]+:[^\s]{1,200})$/, "global, or kind:id such as account:x-legiit"),
  value: z.union([z.number().finite(), z.string().max(2000), z.boolean(), z.array(z.unknown()).max(200), z.record(z.string(), z.unknown())]),
  unit: z.string().min(1).max(100),
  status: z.enum(["verified", "trial", "labelled_assumption"]),
  basis: z.object({
    providerRequirements: z.array(SourceZ).max(20).default([]),
    research: z.array(SourceZ).max(20).default([]),
    firstParty: z.array(z.object({ metric: z.string().min(1).max(200), window: z.string().min(1).max(200), n: z.number().int().min(0), summary: z.string().min(1).max(2000) })).max(20).default([]),
  }),
  method: z.string().max(2000),
  changeTrigger: z.string().max(2000),
  rationale: z.string().max(4000),
  uncertainty: z.string().max(1000),
  applicability: z.string().max(1000),
  trial: z.object({ startedAt: z.string().max(40), expiresAt: z.string().max(40), bound: z.string().min(1).max(500) }).nullable().optional(),
});

/**
 * Record a new version of an operating value (owner only). It is validated like every other record: a value with no
 * stated method, trigger, rationale, uncertainty and applicability, a verified or trial value without a source or
 * first-party data, or a scheduler interval without the host's documented scheduling or measurements, is refused
 * (OD-20). Learning keeps tuning the value from verified results afterwards (OD-22).
 */
export async function setOperatingChoice(db: Db, s0: WebSession | null, input: unknown, now: Date) {
  const s = requireOwner(requireSession(s0));
  const v = parse(ChoiceInput, input);
  return webTx(db, s, async (c) => {
    const env = await one(c, `select name from ov.env_identity where id = 1`);
    const evidenceClass = evidenceClassOfEnv(env?.name);
    const r = await writeChoiceVersion(c, { ...v, trial: v.trial ?? null, evidenceClass, createdBy: s.userId, now });
    if (r.errors.length) throw new InvalidInput(`not recorded: ${r.errors.join("; ")}`);
    await audit(c, s, "operating_choice.set", `${v.key}@${v.scope}`, { version: r.version, written: r.written });
    return r;
  });
}

const PersonInput = z.object({ email: z.string().email().max(320), name: z.string().min(1).max(200), roles: z.array(z.enum(["reviewer", "instruction_editor", "purchase_approver", "operator", "viewer"])).max(5) });

/** Invite a staff member with assigned roles (owner only). Sign-in stays invite-only; the owner role is Chris's alone. */
export async function invitePerson(db: Db, s0: WebSession | null, input: unknown) {
  const s = requireOwner(requireSession(s0));
  const v = parse(PersonInput, input);
  return webTx(db, s, async (c) => {
    const u = await one(c, `insert into ov.users (email, display_name) values ($1, $2) on conflict do nothing returning id`, [v.email, v.name]);
    if (!u) throw new InvalidInput("that address is already invited");
    for (const r of v.roles) await c.query(`insert into ov.user_roles (user_id, role, granted_by) values ($1, $2, $3)`, [u.id, r, s.userId]);
    await audit(c, s, "person.invite", u.id, { roles: v.roles });
    return u.id as string;
  });
}

export async function setPersonRoles(db: Db, s0: WebSession | null, userId: unknown, roles: unknown) {
  const s = requireOwner(requireSession(s0));
  const id = parse(z.string().uuid(), userId);
  const rs = parse(PersonInput.shape.roles, roles);
  return webTx(db, s, async (c) => {
    const u = await one(c, `select is_owner from ov.users where id = $1`, [id]);
    if (!u) throw new InvalidInput("no such person");
    if (u.is_owner) throw new InvalidInput("the owner's role is fixed");
    await c.query(`delete from ov.user_roles where user_id = $1 and role <> all($2::text[])`, [id, rs]);
    for (const r of rs) await c.query(`insert into ov.user_roles (user_id, role, granted_by) values ($1, $2, $3) on conflict do nothing`, [id, r, s.userId]);
    await audit(c, s, "person.roles", id, { roles: rs });
  });
}

export async function setPersonActive(db: Db, s0: WebSession | null, userId: unknown, active: unknown) {
  const s = requireOwner(requireSession(s0));
  const id = parse(z.string().uuid(), userId);
  const on = parse(z.boolean(), active);
  return webTx(db, s, async (c) => {
    const r = await one(c, `update ov.users set active = $2 where id = $1 and not is_owner returning id`, [id, on]);
    if (!r) throw new InvalidInput("no such staff member");
    await audit(c, s, on ? "person.activate" : "person.deactivate", id, {});
  });
}

// ---------------------------------------------------------------------------------------------
// Pause and resume (organisation, campaign, account, channel, spend category, family)
// ---------------------------------------------------------------------------------------------

const PauseInput = z.object({
  scopeKind: z.enum(["org", "campaign", "account", "channel", "spend_category", "family"]),
  scopeId: z.string().min(1).max(200),
  paused: z.boolean(),
  reason: z.string().max(1000).optional(),
});

/** Pause or resume work at one scope. A pause holds queued work at once; recovery never undoes it. */
export async function setPause(db: Db, s0: WebSession | null, input: unknown) {
  const s = requireRole(requireSession(s0), ["operator"]);
  const v = parse(PauseInput, input);
  const scopeId = v.scopeKind === "org" ? "*" : v.scopeId;
  return webTx(db, s, async (c) => {
    await c.query(
      `insert into ov.pause_controls (scope_kind, scope_id, paused, reason) values ($1, $2, $3, $4)
       on conflict (scope_kind, scope_id) do update set paused = excluded.paused, reason = excluded.reason`,
      [v.scopeKind, scopeId, v.paused, v.reason ?? null],
    );
    await audit(c, s, v.paused ? "pause" : "resume", `${v.scopeKind}:${scopeId}`, { reason: v.reason ?? null });
  });
}

// ---------------------------------------------------------------------------------------------
// Paid proposals: values a person states before a version exists
// ---------------------------------------------------------------------------------------------

const PaidValues = z.object({
  amountMinor: z.number().int().positive().max(1e12).optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  locations: z.array(z.string().regex(/^[A-Z]{2}$/)).min(1).max(250).optional(),
  runDays: z.number().int().positive().max(365).optional(),
});

/**
 * A purchase approver states the values a proposal needs. A new version is built from them by a job; that version
 * still needs its own purchase approval with the second sign-in step before anything launches.
 */
export async function setPaidValues(db: Db, s0: WebSession | null, proposalId: unknown, values: unknown, now: Date) {
  const s = requireRole(requireSession(s0), ["purchase_approver"]);
  const id = parse(z.string().uuid(), proposalId);
  const v = parse(PaidValues, values);
  return webTx(db, s, async (c) => {
    const p = await one(c, `select state, kind from ov.paid_proposals where id = $1`, [id]);
    if (!p || p.kind !== "campaign" || !["draft", "waiting", "approved"].includes(p.state)) throw new InvalidInput("this proposal is not open");
    await c.query(`update ov.paid_proposals set requested = $2, updated_at = $3 where id = $1`, [id, v, now]);
    const key = `paid_version:${id}:${createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 16)}`;
    await c.query(`insert into ov.jobs (key, class, payload, due_at) values ($1, 'paid_version', $2, $3) on conflict (key) do nothing`, [key, { proposalId: id }, now]);
    await audit(c, s, "paid.values", id, v);
  });
}

// ---------------------------------------------------------------------------------------------
// Shared instructions and CMO directions
// ---------------------------------------------------------------------------------------------

const InstructionInput = z.object({ scope: z.string().regex(/^(global|family:[0-9]{2}|channel:[a-z0-9_.-]+)$/), text: z.string().min(1).max(4000) });

export const RECRUITMENT_REFUSAL = "Legiit Overvoid never recruits new freelancers or sellers for Legiit; this is permanent and is not a setting. Buyer work that mentions freelancers is fine.";

/**
 * The seller rule for instructions (OD-09, OD-10): an instruction or direction that asks for seller or freelancer
 * recruitment is refused, and the refusal is recorded in the audit log with the wording that triggered it (in its
 * own transaction, so the record survives the refusal). Instructions only steer work: the code gates still check
 * everything an accepted instruction leads to.
 */
async function refuseRecruitment(db: Db, s: WebSession, kind: "instruction" | "direction", text: string): Promise<void> {
  const hits = findRecruitmentWording({ [kind]: text });
  if (!hits.length) return;
  await webTx(db, s, (c) => audit(c, s, `${kind}.refused`, "seller_rule", { reason: "seller recruitment", wording: hits.map((h) => h.match).slice(0, 5), text: text.slice(0, 500), via: s.via ?? "dashboard" }));
  throw new InvalidInput(RECRUITMENT_REFUSAL);
}

/** Shared instructions steer work inside the owner decisions; they cannot change them (the seller rule is code). */
export async function addSharedInstruction(db: Db, s0: WebSession | null, input: unknown) {
  const s = requireRole(requireSession(s0), ["instruction_editor"]);
  const v = parse(InstructionInput, input);
  await refuseRecruitment(db, s, "instruction", v.text);
  return webTx(db, s, async (c) => {
    const r = await one(c, `insert into ov.shared_instructions (scope, text, created_by) values ($1, $2, $3) returning id`, [v.scope, v.text, s.userId]);
    await audit(c, s, "instruction.add", r.id, { scope: v.scope });
    return r.id as string;
  });
}

export async function setSharedInstructionActive(db: Db, s0: WebSession | null, id: unknown, active: unknown) {
  const s = requireRole(requireSession(s0), ["instruction_editor"]);
  const i = parse(z.string().uuid(), id);
  const on = parse(z.boolean(), active);
  return webTx(db, s, async (c) => {
    await c.query(`update ov.shared_instructions set active = $2 where id = $1`, [i, on]);
    await audit(c, s, on ? "instruction.activate" : "instruction.deactivate", i, {});
  });
}

/** A direction for the CMO, written as a row workers read (never chat history). */
export async function addDirection(db: Db, s0: WebSession | null, text: unknown, structured?: Record<string, unknown>) {
  const s = requireRole(requireSession(s0), ["instruction_editor"]);
  const t = parse(z.string().min(1).max(4000), text);
  await refuseRecruitment(db, s, "direction", t);
  return webTx(db, s, async (c) => {
    const r = await one(c, `insert into ov.cmo_directions (text, structured, created_by) values ($1, $2, $3) returning id`, [t, { ...structured, source: s.via ?? "dashboard" }, s.userId]);
    await audit(c, s, "direction.add", r.id, { via: s.via ?? "dashboard" });
    return r.id as string;
  });
}

export async function setDirectionStatus(db: Db, s0: WebSession | null, id: unknown, status: unknown) {
  const s = requireRole(requireSession(s0), ["instruction_editor"]);
  const i = parse(z.string().uuid(), id);
  const st = parse(z.enum(["active", "done", "withdrawn"]), status);
  return webTx(db, s, async (c) => {
    await c.query(`update ov.cmo_directions set status = $2 where id = $1`, [i, st]);
    await audit(c, s, `direction.${st}`, i, {});
  });
}

// ---------------------------------------------------------------------------------------------
// Facts and events: recorded with their public source page; verified only by the job that reads that page
// ---------------------------------------------------------------------------------------------

/**
 * Record a claim or an event with the page it comes from and the excerpt copied from that page. It stays unverified,
 * and nothing uses it, until the verification job finds the excerpt (and an event's title) on the page.
 */
export async function recordFactEntry(db: Db, s0: WebSession | null, input: unknown, now: Date) {
  const s = requireRole(requireSession(s0), ["instruction_editor"]);
  return webTx(db, s, async (c) => {
    const r = await recordFact(c, input, { recordedBy: s.userId, now }).catch((e) => {
      throw e instanceof InvalidFactInput ? new InvalidInput(e.message) : e;
    });
    await audit(c, s, "fact.record", r.key, { replaced: r.replaced, status: r.status });
    return r;
  });
}

// ---------------------------------------------------------------------------------------------
// Grants: standing permissions per account
// ---------------------------------------------------------------------------------------------

const GrantInput = z.object({ accountId: z.string().min(1).max(200), operations: z.array(z.string().regex(/^[a-z0-9_]+\.[a-z0-9_.]+$/)).min(1).max(200), expiresAt: z.string().datetime().optional(), exclusions: z.array(ExclusionZ).max(200).optional(), audiences: z.array(AudienceDefZ).max(50).optional() });

/**
 * Grant standing permissions for one account. Legiit's accounts and each of Chris's personal accounts are granted
 * separately; a personal account needs the owner. A grant never includes seller acquisition: no operation expresses it.
 */
export async function grantAccount(db: Db, s0: WebSession | null, input: unknown, now: Date) {
  const s = requireRole(requireSession(s0), ["operator"]);
  const v = parse(GrantInput, input);
  return webTx(db, s, async (c) => {
    const acct = await one(c, `select id, identity, channel from ov.accounts where id = $1`, [v.accountId]);
    if (!acct) throw new InvalidInput("no such account");
    if (acct.identity === "chris_personal") requireOwner(s);
    if (v.audiences?.length) {
      // An email account's audiences are its email lists and segments; the push interface's are Legiit's push segments.
      const prefixes = LIST_PREFIX_BY_CHANNEL[acct.channel];
      if (!prefixes) throw new InvalidInput(`audiences are recorded on an email or push account, not on a ${acct.channel} account`);
      const wrong = v.audiences.flatMap((a) => a.lists.filter((l) => !prefixes.some((p) => l.startsWith(p))));
      if (wrong.length) throw new InvalidInput(`a ${acct.channel} audience's lists are written ${prefixes.map((p) => `${p}<id>`).join(" or ")}: ${wrong.join(", ")}`);
    }
    await c.query(`update ov.grants set revoked_at = $2 where account_id = $1 and revoked_at is null`, [v.accountId, now]);
    // Exclusions are the restrictions the person granting configures for this account (OD-21): planning and the send
    // gate honour them. Nothing is excluded by default.
    // The account's audiences (email lists) are kept unless this grant names them: an update without the field leaves
    // them as they are.
    const prior = await one(c, `select audiences from ov.grants where account_id = $1 and revoked_at = $2 order by granted_at desc limit 1`, [v.accountId, now]);
    const audiences = v.audiences ?? (Array.isArray(prior?.audiences) ? prior.audiences : []);
    const g = await one(c, `insert into ov.grants (account_id, identity, operations, granted_by, expires_at, exclusions, audiences) values ($1, $2, $3, $4, $5, $6, $7) returning id`, [v.accountId, acct.identity, v.operations, s.userId, v.expiresAt ?? null, JSON.stringify(v.exclusions ?? []), JSON.stringify(audiences)]);
    if (v.audiences) await recordAudiences(c, s, v.accountId, v.audiences, now);
    // The granted operations' read-only checks run at the next pulse, not at the next scheduled probe: eligible work
    // starts as soon as they pass (OD-28).
    await c.query(`insert into ov.jobs (key, class, payload, due_at) values ($1, 'health_probe', $2, $3) on conflict (key) do nothing`, [`health_probe:grant:${g.id}`, { grantId: g.id, accountId: v.accountId }, now]);
    await audit(c, s, "grant.set", v.accountId, { operations: v.operations, exclusions: v.exclusions ?? [], ...(v.audiences ? { audiences: v.audiences } : {}) });
    return g.id as string;
  });
}

/**
 * The audiences the person granting records for an email account: each one's lists, intents and, where it is one, the
 * first-party Legiit record it is (existing sellers; existing customers, complete or not). Selection reads only these
 * (email-audience.ts). An audience dropped from the grant keeps its row with no lists and is no longer sent to.
 */
async function recordAudiences(c: import("pg").PoolClient, s: WebSession, accountId: string, list: AudienceDef[], now: Date) {
  const ids = list.map((a) => a.id);
  const taken = await all(c, `select id, account_id from ov.audiences where id = any($1) and account_id is distinct from $2`, [ids, accountId]);
  if (taken.length) throw new InvalidInput(`audience id(s) already used by another account: ${taken.map((t) => t.id).join(", ")}`);
  for (const a of list) {
    const verification = { source: a.record, complete: a.record === "first_party_customer_record" ? a.complete : false, allMembersVerified: a.record === "first_party_seller_record", declaredBy: s.userId, declaredAt: now.toISOString() };
    await c.query(
      `insert into ov.audiences (id, name, kind, intents, seller_only, verification, provider_ref, account_id, lists, updated_at) values ($1, $2, 'list', $3, $4, $5, $6, $7, $8, $9)
       on conflict (id) do update set name = excluded.name, kind = 'list', intents = excluded.intents, seller_only = excluded.seller_only, verification = excluded.verification,
         provider_ref = excluded.provider_ref, account_id = excluded.account_id, lists = excluded.lists, updated_at = excluded.updated_at`,
      [a.id, a.name, a.intents, a.record === "first_party_seller_record", JSON.stringify(verification), a.lists.join(","), accountId, a.lists, now],
    );
  }
  await c.query(
    `update ov.audiences set lists = '{}', verification = verification || jsonb_build_object('removedAt', $3::text, 'removedBy', $4::text), updated_at = $5 where account_id = $1 and not (id = any($2)) and cardinality(lists) > 0`,
    [accountId, ids, now.toISOString(), s.userId, now],
  );
}

const ImportInput = z.object({
  accountId: z.string().min(1).max(200),
  listRef: z.string().trim().regex(/^campaign:[A-Za-z0-9_-]{1,64}$/, "a list is written campaign:<list id>"),
  contacts: z.array(z.object({ email: z.string().trim().min(3).max(254), name: z.string().trim().max(128).nullable().optional() })).min(1).max(10_000),
  consent: z.string().trim().min(10, "state how these people agreed to receive email").max(500),
});

/**
 * Staff import contacts into one of an email account's lists, stating how those people consented. The engine sends
 * only new, valid, unsuppressed addresses; the provider adapter blocks an import that would cross the plan's contact
 * tier before it runs, and that block is reported once, never offered for approval (OD-26).
 */
export async function requestContactsImport(db: Db, s0: WebSession | null, input: unknown, now: Date) {
  const s = requireRole(requireSession(s0), ["operator"]);
  const v = parse(ImportInput, input);
  return webTx(db, s, async (c) => {
    const acct = await one(c, `select id, identity, channel from ov.accounts where id = $1`, [v.accountId]);
    if (!acct || acct.channel !== "email") throw new InvalidInput("contacts are imported into an email account's list");
    if (acct.identity === "chris_personal") requireOwner(s);
    const requestId = createHash("sha256").update(`${v.accountId}\n${v.listRef}\n${now.toISOString()}\n${s.userId}`).digest("hex").slice(0, 24);
    await c.query(`insert into ov.jobs (key, class, payload, due_at) values ($1, 'contacts_import', $2, $3) on conflict (key) do nothing`, [`contacts_import:${requestId}`, { requestId, accountId: v.accountId, listRef: v.listRef, contacts: v.contacts, consent: v.consent, requestedBy: s.userId }, now]);
    await audit(c, s, "contacts.import_requested", v.accountId, { listRef: v.listRef, rows: v.contacts.length, consent: v.consent, requestId });
    return requestId;
  });
}

export async function revokeGrant(db: Db, s0: WebSession | null, accountId: unknown, now: Date) {
  const s = requireRole(requireSession(s0), ["operator"]);
  const id = parse(z.string().min(1).max(200), accountId);
  return webTx(db, s, async (c) => {
    const acct = await one(c, `select identity from ov.accounts where id = $1`, [id]);
    if (acct?.identity === "chris_personal") requireOwner(s);
    await c.query(`update ov.grants set revoked_at = $2 where account_id = $1 and revoked_at is null`, [id, now]);
    await audit(c, s, "grant.revoke", id, {});
  });
}

/** Replay one dead job: it is queued now with its attempts counted afresh, and runs every check it always runs. */
export async function replayJob(db: Db, s0: WebSession | null, jobId: unknown, now: Date) {
  const s = requireRole(requireSession(s0), ["operator"]);
  const id = parse(z.string().uuid(), jobId);
  return webTx(db, s, async (c) => {
    const r = await one(c, `update ov.jobs set state = 'queued' where id = $1 and state = 'dead' returning class, last_error`, [id]);
    if (!r) throw new InvalidInput("that job is not in the dead-letter list");
    await audit(c, s, "job.replay", id, { jobClass: r.class, lastError: r.last_error, at: now.toISOString() });
    return { jobClass: r.class as string };
  });
}

/**
 * Replace one staff list (task 19). Instruction editors and the owner; the change is attributed, takes effect at the
 * next pulse (the database queues the source sync) and is audited with what was added and removed.
 */
export async function setStaffList(db: Db, s0: WebSession | null, key: unknown, text: unknown) {
  const s = requireRole(requireSession(s0), ["instruction_editor"]);
  const def = staffList(parse(z.string(), key));
  if (!def) throw new InvalidInput("unknown list");
  const items = parseListText(parse(z.string().max(200_000), text));
  const errors = validateStaffList(def, items);
  if (errors.length) throw new InvalidInput(errors.slice(0, 5).join(" "));
  return webTx(db, s, async (c) => {
    const prev = await one(c, `select items from ov.staff_lists where key = $1`, [def.key]);
    const before: string[] = Array.isArray(prev?.items) ? prev!.items.map(String) : [];
    if (JSON.stringify(before) === JSON.stringify(items)) return { title: def.title, count: items.length, changed: false };
    await c.query(`insert into ov.staff_lists (key, items) values ($1, $2) on conflict (key) do update set items = excluded.items`, [def.key, JSON.stringify(items)]);
    await audit(c, s, "staff_list.set", def.key, { added: items.filter((i) => !before.includes(i)).slice(0, 50), removed: before.filter((i) => !items.includes(i)).slice(0, 50), count: items.length });
    return { title: def.title, count: items.length, changed: true };
  });
}

/** The logo in the recorded brand kit, kept when the kit is saved again without a new file. */
export async function recordedLogo(db: Db, s0: WebSession | null) {
  const s = requireRole(requireSession(s0), ["operator"]);
  const row = await webTx(db, s, (c) => one(c, `select value from ov.settings where key = 'brand.kit.legiit'`));
  const kit = row ? parseKit(row.value) : null;
  return kit?.ok ? kit.kit.logo : null;
}

/**
 * Record one setup setting (Settings → Brand and sender, Accounts → AI providers and models): the outreach sender identity, the
 * answer-panel models or Legiit's brand kit. Operators and the owner, as for every account setting; the database checks the role again
 * (migration 0015) and refuses any model.* key (migration 0031). Only the settings in SETUP_SETTINGS can be written
 * here, and none of them holds a credential. Recording one closes the "Needs attention" item that was waiting on it;
 * work that waited picks it up at its next attempt (the panel's sources are synced at the next pulse).
 */
export async function setSetupSetting(db: Db, s0: WebSession | null, key: unknown, value: unknown, now: Date) {
  const s = requireRole(requireSession(s0), ["operator"]);
  const def = setupSetting(parse(z.string().max(100), key));
  if (!def) throw new InvalidInput("unknown setting: the dashboard records the outreach sender identity, the answer-panel models and the brand kit here");
  const v = parseSetupSetting(def.key as SetupSettingKey, value);
  if (!v.ok) throw new InvalidInput(`${def.title}: ${v.errors.slice(0, 5).join("; ")}`);
  return webTx(db, s, async (c) => {
    const prev = await one(c, `select value, value = $2::jsonb as same from ov.settings where key = $1`, [def.key, JSON.stringify(v.value)]);
    if (prev?.same) return { title: def.title, changed: false };
    await c.query(`insert into ov.settings (key, value, updated_at) values ($1, $2, $3) on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at`, [def.key, JSON.stringify(v.value), now]);
    if (def.key === "outreach.sender") {
      // Drafting retries on its own; if the recipients' rules still need something not recorded, it says so again.
      await c.query(`update ov.exceptions set state = 'resolved', resolved_at = $1 where kind = 'outreach_sender_identity' and state = 'open'`, [now]);
    } else if (def.key === "brand.kit.legiit") {
      await c.query(`update ov.exceptions set state = 'resolved', resolved_at = $1 where kind = 'media_setup' and scope = 'media:brand_kit' and state = 'open'`, [now]);
    } else {
      const surfaces = Object.keys(recordedPanelModels(v.value)).map((x) => `ai.panel.models:${x}`);
      await c.query(`update ov.exceptions set state = 'resolved', resolved_at = $2 where kind = 'setup_setting' and scope = any($1) and state = 'open'`, [surfaces, now]);
      // The panel's sources carry the models: the sync that applies them runs at the next pulse.
      await c.query(`insert into ov.jobs (key, class, payload, due_at, fairness_key) values ($1, 'sources_sync', $2, $3, 'sources_sync') on conflict (key) do nothing`, [`sources_sync:setup:${def.key}:${now.toISOString()}`, { setting: def.key }, now]);
    }
    await audit(c, s, "setup_setting.set", def.key, { before: prev?.value ?? null, after: v.value });
    return { title: def.title, changed: true };
  });
}

/**
 * Staff confirm that a visits source stopped measuring for an interval (the tag failed to load after a release, a GA4
 * property stopped collecting). Overvoid never infers an outage from visit counts, so a partial-day failure is known
 * only when someone confirms it here. The reconciler records it and decides the affected days again: a working source
 * counts instead, otherwise the interval reads unknown and stays out of learning, costs and the paid waste check.
 */
export async function recordVisitSourceOutage(db: Db, s0: WebSession | null, input: unknown, now: Date) {
  const s = requireRole(requireSession(s0), ["operator"]);
  const i = parse(
    z.object({
      source: z.string().trim().min(1).max(100),
      site: z.string().trim().max(253).optional().nullable(),
      from: z.string().trim().min(1).max(40),
      to: z.string().trim().min(1).max(40),
      reason: z.string().trim().min(3).max(300),
    }),
    input,
  );
  // A datetime-local value has no zone: the form states UTC.
  const at = (v: string) => new Date(/(?:z|[+-]\d\d:?\d\d)$/i.test(v) ? v : `${v.length === 16 ? `${v}:00` : v}Z`);
  const from = at(i.from);
  const to = at(i.to);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) throw new InvalidInput("give the start and end of the outage as a date and time (UTC)");
  if (from >= to) throw new InvalidInput("the outage must end after it starts");
  if (to.getTime() > now.getTime()) throw new InvalidInput("an outage can be confirmed only up to now");
  const raw = (i.site ?? "").toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^www\./, "");
  if (raw && !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(raw)) throw new InvalidInput("the site is a host name such as legiit.com, or empty for every site the source measures");
  const site = raw || null;
  return webTx(db, s, async (c) => {
    const known = (await all(c, `select distinct source from ov.visit_coverage union select distinct source from ov.visit_source_sites union select 'tag'`)).map((r) => String(r.source));
    if (!known.includes(i.source)) throw new InvalidInput(`unknown visits source: choose one of ${known.sort().join(", ")}`);
    const payload = { source: i.source, site, from: from.toISOString(), to: to.toISOString(), reason: i.reason, confirmedBy: `staff:${s.userId}` };
    const key = `visit_outage:${i.source}:${site ?? "*"}:${payload.from}:${payload.to}`;
    const r = await c.query(`insert into ov.jobs (key, class, payload, due_at, fairness_key) values ($1, 'visit_outage', $2, $3, 'visit_outage') on conflict (key) do nothing`, [key, payload, now]);
    if (r.rowCount) await audit(c, s, "visit_outage.confirm", `${i.source}:${site ?? "*"}`, payload);
    return { queued: !!r.rowCount, site, from: payload.from, to: payload.to };
  });
}

/** Release a job class the system isolated for unusual usage; its exception closes. It can be isolated again later. */
export async function releaseJobClass(db: Db, s0: WebSession | null, jobClass: unknown, now: Date) {
  const s = requireRole(requireSession(s0), ["operator"]);
  const jc = parse(z.string().min(1).max(100), jobClass);
  return webTx(db, s, async (c) => {
    const r = await one(c, `update ov.job_class_isolation set released_at = $2 where job_class = $1 and released_at is null returning job_class`, [jc, now]);
    if (!r) throw new InvalidInput("that job class is not isolated");
    await c.query(`update ov.exceptions set state = 'resolved', resolved_at = $2 where kind = 'usage_outlier' and scope = $1 and state = 'open'`, [`job_class:${jc}`, now]);
    await audit(c, s, "job_class.release", jc, {});
  });
}

/**
 * The model candidates and the names providers answer with. Only the owner can change them (also checked in the
 * database), and a new candidate is used only after it passes the private tests, exactly as before.
 */
export async function setModelConfiguration(db: Db, s0: WebSession | null, input: { candidates: string; aliases: string }): Promise<{ changed: boolean }> {
  const s = requireOwner(s0);
  const lines = input.candidates.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const all_: string[] = [];
  const by: Record<string, string[]> = {};
  for (const l of lines) {
    const m = /^([a-z_]+)\s*=\s*(.+)$/.exec(l);
    if (m) by[m[1]!] = m[2]!.split(",").map((x) => x.trim()).filter(Boolean);
    else all_.push(...l.split(",").map((x) => x.trim()).filter(Boolean));
  }
  if (!all_.length) throw new InvalidInput("Name at least one model for every task, one id per line. Nothing was changed.");
  for (const id of [...all_, ...Object.values(by).flat()]) if (!/^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._:-]*$/i.test(id)) throw new InvalidInput(`"${id}" is not a model id. Ids look like provider/model-name, as the AI Gateway's model list shows them. Nothing was changed.`);
  let candidates: unknown;
  try {
    candidates = parseCandidates(JSON.stringify(Object.keys(by).length ? { default: [...new Set(all_)], ...by } : [...new Set(all_)]));
  } catch (e) {
    throw new InvalidInput(`${(e as Error).message.replace("OV_MODEL_CANDIDATES: ", "").replace(/^./, (x) => x.toUpperCase())}. Nothing was changed.`);
  }
  const today = new Date().toISOString().slice(0, 10);
  const aliases: Record<string, { served: string[]; source: string; readAt: string }> = {};
  for (const l of input.aliases.split(/\r?\n/).map((x) => x.trim()).filter(Boolean)) {
    const m = /^(\S+)\s*=\s*([^;]+);\s*(https?:\/\/\S+)$/.exec(l);
    if (!m) throw new InvalidInput(`Write each answering name as "model id = name it answers with; https address of the page that documents it". Could not read: ${l}. Nothing was changed.`);
    aliases[m[1]!] = { served: m[2]!.split(",").map((x) => x.trim()).filter(Boolean), source: m[3]!.trim(), readAt: today };
  }
  return webTx(db, s, async (c) => {
    const now_ = async (k: string) => (await one(c, `select value from ov.settings where key = $1`, [k]))?.value;
    let changed = false;
    if (candidateLines(await now_("model.candidates")) !== candidateLines(candidates)) {
      await c.query(`select ov.set_model_configuration('model.candidates', $1::jsonb)`, [JSON.stringify(candidates)]);
      changed = true;
    }
    if (aliasLines(await now_("model.aliases")) !== aliasLines(aliases)) {
      await c.query(`select ov.set_model_configuration('model.aliases', $1::jsonb)`, [JSON.stringify(aliases)]);
      changed = true;
    }
    if (changed) await audit(c, s, "models.configure", "model.candidates", { candidates, aliases: Object.keys(aliases) });
    return { changed };
  });
}

/**
 * The owner starts a test of the models now. Tests are paid from the AI credit, so none starts by itself (D-095):
 * this queues the one job that tests every kind of work that has no passed test for its instructions as they are
 * written today, and it continues by itself until it is through. One request a minute: a second press adds nothing.
 */
export async function testModelsNow(db: Db, s0: WebSession | null, _input: unknown, now: Date = new Date()): Promise<{ key: string; queued: boolean }> {
  const s = requireOwner(requireSession(s0));
  return webTx(db, s, async (c) => {
    const key = `model_gate:owner:${now.toISOString().slice(0, 16)}`;
    const r = await c.query(`insert into ov.jobs (key, class, payload, due_at) values ($1, 'model_gate', '{}', $2) on conflict (key) do nothing`, [key, now]);
    const queued = (r.rowCount ?? 0) > 0;
    if (queued) await audit(c, s, "models.test_requested", key, {});
    return { key, queued };
  });
}

const OpportunityChoice = z.object({ id: z.uuid(), choice: z.enum(["go", "drop"]) });
/**
 * What a person wants done with something Overvoid found (D-120): go after it now, or drop it. Going after it only puts
 * it first in line. What is written is checked, and anything that would go out still waits for whatever approval applies.
 */
export async function chooseOpportunity(db: Db, s0: WebSession | null, input: unknown, now: Date): Promise<"go" | "drop"> {
  const s = requireRole(requireSession(s0), ["reviewer"]);
  const v = parse(OpportunityChoice, input);
  return webTx(db, s, async (c) => {
    const o = await one<{ state: string; work_kind: string; started: boolean }>(
      c,
      `select o.state, o.work_kind, exists (select 1 from ov.work_orders w where w.opportunity_id = o.id and w.state not in ('retired', 'blocked')) as started from ov.opportunities o where o.id = $1 for update`,
      [v.id],
    );
    if (!o) throw new InvalidInput("That opportunity is no longer on record.");
    if (o.started) throw new InvalidInput("Overvoid has already started on this one. Answer the piece it wrote instead.");
    if (!["detected", "scored", ...(v.choice === "go" ? ["declined"] : [])].includes(o.state)) throw new InvalidInput("This one is over: it passed its date or no longer stands.");
    if (v.choice === "go" && o.work_kind === "modify_published") throw new InvalidInput("Your team changes published pages, so Overvoid cannot do this one itself.");
    const by = { by: s.userId, at: now.toISOString() };
    if (v.choice === "go") {
      await c.query(`update ov.opportunities set state = 'scored', next_check_at = $2, updated_at = $2, decision = $3, meta = coalesce(meta, '{}'::jsonb) || $4 where id = $1`, [v.id, now, JSON.stringify({ reason: "asked for by a person" }), JSON.stringify({ asked: by })]);
    } else {
      await c.query(`update ov.opportunities set state = 'declined', updated_at = $2, decision = $3, meta = coalesce(meta, '{}'::jsonb) - 'asked' where id = $1`, [v.id, now, JSON.stringify({ reason: "dropped by a person", ...by })]);
    }
    await audit(c, s, v.choice === "go" ? "opportunity.go" : "opportunity.drop", v.id, {});
    return v.choice;
  });
}
