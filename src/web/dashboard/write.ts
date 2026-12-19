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
import { hasAuthority } from "../../core/policy/approvals";
import { PRODUCTS, type RequirementKind, type Role } from "../../core/types";
import { findRecruitmentWording } from "../../core/policy/seller-rule";
import { ExclusionZ } from "../../core/policy/exclusions";
import type { PriorityRecord } from "../../core/priority";
import { Forbidden, requireOwner, requireRole, requireSession, requireStepUp, webTx, type WebSession } from "../session";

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
      const open = (await all(c, `select kind from ov.action_requirements where action_id = $1 and state in ('open', 'void')`, [item.current_action_id])).map((r) => r.kind as RequirementKind);
      const asked = v.kinds ? open.filter((k) => v.kinds!.includes(k)) : open;
      const mine = asked.filter((k) => hasAuthority(roles, k));
      if (!mine.length) throw new Forbidden(asked.length ? "you have no authority for these requirements" : "nothing open for you to decide on this entry");
      if (mine.includes("purchase") && v.verdict === "approve") requireStepUp(s);
      const r = await recordDecision(c, { itemId, userId: s.userId, verdict: v.verdict, kinds: mine, stepUp: s.stepUp, note: v.note, now }).catch((e) => {
        throw e instanceof StaleDraft ? new InvalidInput(e.message) : e;
      });
      out.push({ itemId, decided: mine, stillOpen: r.open, rejected: r.rejected });
    }
    return out;
  });
}

// ---------------------------------------------------------------------------------------------
// Owner-only controls
// ---------------------------------------------------------------------------------------------

/**
 * Review A or B, each independently, by the owner only. Turning one off releases nothing already waiting; turning
 * one back on holds every affected unsent action at dispatch and at retry (the engine reads the control there).
 */
export async function setReviewControl(db: Db, s0: WebSession | null, control: unknown, enabled: unknown) {
  const s = requireOwner(requireSession(s0));
  const ctl = parse(z.enum(["review_a", "review_b"]), control);
  const on = parse(z.boolean(), enabled);
  return webTx(db, s, async (c) => {
    const row = await one(c, `update ov.review_controls set enabled = $2 where control = $1 returning control, enabled, changed_at`, [ctl, on]);
    await audit(c, s, `review_control.${on ? "on" : "off"}`, ctl, {});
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
// Grants: standing permissions per account
// ---------------------------------------------------------------------------------------------

const GrantInput = z.object({ accountId: z.string().min(1).max(200), operations: z.array(z.string().regex(/^[a-z0-9_]+\.[a-z0-9_.]+$/)).min(1).max(200), expiresAt: z.string().datetime().optional(), exclusions: z.array(ExclusionZ).max(200).optional() });

/**
 * Grant standing permissions for one account. Legiit's accounts and each of Chris's personal accounts are granted
 * separately; a personal account needs the owner. A grant never includes seller acquisition: no operation expresses it.
 */
export async function grantAccount(db: Db, s0: WebSession | null, input: unknown, now: Date) {
  const s = requireRole(requireSession(s0), ["operator"]);
  const v = parse(GrantInput, input);
  return webTx(db, s, async (c) => {
    const acct = await one(c, `select id, identity from ov.accounts where id = $1`, [v.accountId]);
    if (!acct) throw new InvalidInput("no such account");
    if (acct.identity === "chris_personal") requireOwner(s);
    await c.query(`update ov.grants set revoked_at = $2 where account_id = $1 and revoked_at is null`, [v.accountId, now]);
    // Exclusions are the restrictions the person granting configures for this account (OD-21): planning and the send
    // gate honour them. Nothing is excluded by default.
    const g = await one(c, `insert into ov.grants (account_id, identity, operations, granted_by, expires_at, exclusions) values ($1, $2, $3, $4, $5, $6) returning id`, [v.accountId, acct.identity, v.operations, s.userId, v.expiresAt ?? null, JSON.stringify(v.exclusions ?? [])]);
    await audit(c, s, "grant.set", v.accountId, { operations: v.operations, exclusions: v.exclusions ?? [] });
    return g.id as string;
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
