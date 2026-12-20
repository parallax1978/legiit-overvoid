/**
 * The single policy engine used by selection, sending, the CMO's tools and API routes.
 * It evaluates the actual action, at dispatch and at every retry, against every rule.
 */
import type { Identity, RequirementKind, Role } from "../types";
import {
  type ActionForPolicy,
  type ControlState,
  type Decision,
  type PolicyContext,
  type Refusal,
  type RequirementStatus,
  collectRequirements,
  evaluateRequirements,
} from "./approvals";
import type { GateResult } from "./seller-rule";
import { isSafeReduction } from "../money";

export type CapabilityStatus =
  | "unsupported"
  | "manual"
  | "needs_connection"
  | "needs_review"
  | "implemented_unverified"
  | "tested_in_sandbox"
  | "verified_live"
  | "degraded"
  | "blocked";

export type EnvironmentName = "production" | "staging" | "test" | "simulation";

export interface DispatchFacts {
  env: { name: EnvironmentName; targetKind: "real" | "emulator" };
  paused: { scope: string } | null;
  grant: { active: boolean; operations: ReadonlyArray<string>; identity: Identity } | null;
  accountIdentity: Identity;
  capability: CapabilityStatus;
  certificate: { required: boolean; valid: boolean; reason?: string };
  quality: { passed: boolean } | null;
  /** Send-gate record for this exact content version. */
  sellerGate: GateResult | null;
  claims: { unverified: ReadonlyArray<string> };
  rights: { missing: ReadonlyArray<string> };
  /**
   * Requested items (OD-14): why the message the provider would receive cannot deliver its items (an item missing,
   * repeated or no longer matching its record, or a requested item without one). Empty when it can.
   */
  requestedItems?: { issues: ReadonlyArray<string> };
  contacts: { suppressed: ReadonlyArray<string>; ineligible: ReadonlyArray<string> };
  operatingChoices: { missing: ReadonlyArray<string> };
  destinations: { failing: ReadonlyArray<string> };
  planImpact: { wouldUpgradePlan: boolean; detail?: string };
  monitorRunning: boolean;
  deliveryVerifiable: boolean;
  /** What the platform permits for this operation's automation, from the adapter's verified restriction. */
  automation?: "allowed" | "allowed_with_conditions" | "not_allowed" | "unverified";
  /** Restrictions Chris configured on the account's grant (OD-21), matched against this action's actual content. */
  exclusions?: { hits: ReadonlyArray<{ kind: string; value: string; detail: string }>; invalid: number };
  /** Paid path facts (OD-27): a launch is the current version of an open proposal; a stop names one managed campaign. */
  paid?: { kind: "launch"; currentVersion: boolean; proposalOpen: boolean; editPending?: boolean; /** Whether the platform cap plus the charges billed on top stays within the approved maximum now. */ guarantee?: { ok: boolean; detail: string } } | { kind: "stop"; managed: boolean; sharedBudget: boolean; portfolioBidding: boolean; targetMatches: boolean } | null;
}

export type Verdict = "allow" | "hold" | "reject" | "defer" | "block" | "skip" | "refuse";

export interface PolicyIssue {
  code: string;
  detail: string;
}

export interface PolicyResult {
  verdict: Verdict;
  refusals: PolicyIssue[];
  blocks: PolicyIssue[];
  deferrals: PolicyIssue[];
  requirements: RequirementStatus[];
  /** Requirements as collected now; persisted on the action so a later control change cannot release them. */
  requirementKinds: RequirementKind[];
}

const LIVE_CAPABILITY: ReadonlySet<CapabilityStatus> = new Set(["implemented_unverified", "tested_in_sandbox", "verified_live"]);

export interface EvaluateInput {
  action: ActionForPolicy;
  ctx: PolicyContext;
  controls: ControlState;
  persistedRequirements: ReadonlyArray<RequirementKind>;
  decisions: ReadonlyArray<Decision>;
  currentRoles: (userId: string) => ReadonlyArray<Role>;
  facts: DispatchFacts;
  classifier?: { proposesChris?: boolean; commitsMoney?: boolean };
}

export function evaluatePolicy(i: EvaluateInput): PolicyResult {
  const { action: a, facts: f } = i;
  const refusals: PolicyIssue[] = [];
  const blocks: PolicyIssue[] = [];
  const deferrals: PolicyIssue[] = [];

  // Emulator hosts are refused in production and real hosts everywhere else (plan section 9, item 18).
  const envOk = f.env.name === "production" ? f.env.targetKind === "real" : f.env.targetKind === "emulator";
  if (!envOk) refusals.push({ code: "environment_mismatch", detail: `${f.env.name} cannot use a ${f.env.targetKind} target` });

  // Seller rule: send gate for this exact version.
  if (a.kind !== "read" && a.kind !== "internal" && a.kind !== "paid_reduce" && a.kind !== "paid_pause") {
    const g = f.sellerGate;
    if (!g) blocks.push({ code: "seller_gate_missing", detail: "no passed send-gate record for this content version" });
    else if (g.outcome === "retire") refusals.push({ code: "seller_rule", detail: g.violations.map((v) => `${v.code}: ${v.detail}`).join("; ") });
    else if (g.outcome === "skip") refusals.push({ code: "seller_only_unverifiable", detail: g.violations.map((v) => v.detail).join("; ") });
    else if (g.outcome === "defer") deferrals.push({ code: "seller_second_check_unavailable", detail: "the second seller-rule check is unavailable" });
  }

  if (a.kind === "paid_launch") {
    const pf = f.paid;
    if (pf?.kind === "launch" && pf.currentVersion && pf.proposalOpen && pf.editPending) deferrals.push({ code: "proposal_edited", detail: "the proposal was edited after this version was built; its new version needs its own approval" });
    else if (!pf || pf.kind !== "launch" || !pf.currentVersion || !pf.proposalOpen) refusals.push({ code: "proposal_version", detail: "a launch must carry the current version of an open proposal; an edited or closed proposal needs a new version and approval" });
    // A maximum that cannot be guaranteed, charges billed on top included, leaves the purchase unexecuted with the reason.
    if (pf?.kind === "launch" && pf.guarantee && !pf.guarantee.ok) blocks.push({ code: "maximum_not_guaranteed", detail: pf.guarantee.detail });
  }
  if (a.kind === "paid_pause" || a.kind === "paid_reduce") {
    const pf = f.paid;
    const ok = !!pf && pf.kind === "stop" && pf.targetMatches && isSafeReduction({ kind: a.kind === "paid_pause" ? "pause" : "reduce_budget", sharedBudget: pf.sharedBudget, portfolioBidding: pf.portfolioBidding, managed: pf.managed });
    if (!ok) refusals.push({ code: "unsafe_spend_change", detail: "only a managed campaign named alone, without a shared budget or portfolio bidding, can be paused or reduced without approval" });
  }

  if (f.planImpact.wouldUpgradePlan) refusals.push({ code: "would_upgrade_plan", detail: f.planImpact.detail ?? "would raise the provider's plan tier: plan changes are Chris's alone, outside Overvoid (OD-26)" });

  // A message that does not carry its requested item exactly as recorded, once, never goes out as its delivery.
  if (f.requestedItems?.issues.length) refusals.push({ code: "requested_item_not_in_message", detail: f.requestedItems.issues.join("; ") });

  const contactsOut = [...f.contacts.suppressed, ...f.contacts.ineligible];
  if (contactsOut.length) refusals.push({ code: "recipient_not_eligible", detail: `${contactsOut.length} recipient(s) suppressed or not eligible` });

  if (f.paused) deferrals.push({ code: "paused", detail: f.paused.scope });

  if (!f.grant || !f.grant.active) blocks.push({ code: "no_grant", detail: "no active standing grant for this account" });
  else {
    if (f.grant.identity !== f.accountIdentity) refusals.push({ code: "identity_mismatch", detail: `grant for ${f.grant.identity} cannot act on a ${f.accountIdentity} account` });
    if (a.kind !== "read" && !f.grant.operations.includes(a.operation) && !f.grant.operations.includes("*")) blocks.push({ code: "operation_not_granted", detail: a.operation });
  }
  // Configured restrictions: a covered action is refused (never rerouted); a restriction that cannot be read holds the
  // account's work until it is fixed, so a damaged entry never widens what the account may do.
  if (a.kind !== "read" && a.kind !== "internal" && a.kind !== "paid_reduce" && a.kind !== "paid_pause" && f.exclusions) {
    if (f.exclusions.hits.length) refusals.push({ code: "owner_exclusion", detail: f.exclusions.hits.map((h) => h.detail).join("; ") });
    if (f.exclusions.invalid > 0) blocks.push({ code: "exclusions_unreadable", detail: `${f.exclusions.invalid} exclusion(s) on this account's grant cannot be read` });
  }
  if (!LIVE_CAPABILITY.has(f.capability)) blocks.push({ code: "capability", detail: f.capability });
  if (f.certificate.required && !f.certificate.valid) blocks.push({ code: "model_certificate", detail: f.certificate.reason ?? "no valid certificate" });
  if (a.kind !== "read" && a.kind !== "internal" && a.kind !== "paid_reduce" && a.kind !== "paid_pause" && !f.quality?.passed) blocks.push({ code: "quality_evidence", detail: "asset version has no passed quality record" });
  if (f.claims.unverified.length) blocks.push({ code: "unverified_claims", detail: f.claims.unverified.join(", ") });
  if (f.rights.missing.length) blocks.push({ code: "rights", detail: f.rights.missing.join(", ") });
  if (f.operatingChoices.missing.length) blocks.push({ code: "no_operating_choice", detail: f.operatingChoices.missing.join(", ") });
  if (f.destinations.failing.length) blocks.push({ code: "destination", detail: f.destinations.failing.join(", ") });
  if (a.kind !== "read" && a.kind !== "internal") {
    if (f.automation === "not_allowed") refusals.push({ code: "automation_not_allowed", detail: "the platform does not allow this operation to be automated" });
    else if (f.automation === "unverified" || f.automation === undefined) blocks.push({ code: "automation_unverified", detail: "the platform's rules for automating this operation are not verified" });
  }
  if (!f.monitorRunning) blocks.push({ code: "monitor_not_running", detail: "the independent monitor has no fresh heartbeat" });
  if (!f.deliveryVerifiable && a.kind !== "read" && a.kind !== "internal") blocks.push({ code: "no_verification_path", detail: "no way to verify delivery for this operation" });

  const req = collectRequirements(a, i.ctx, i.controls, i.persistedRequirements, {
    classifierProposesChris: i.classifier?.proposesChris,
    classifierCommitsMoney: i.classifier?.commitsMoney,
  });
  for (const r of req.refusals) refusals.push(refusalIssue(r));
  const statuses = evaluateRequirements(a, req.requirements, i.decisions, i.currentRoles);

  let verdict: Verdict = "allow";
  if (refusals.some((r) => r.code === "seller_only_unverifiable") && refusals.length === 1) verdict = "skip";
  else if (refusals.length) verdict = "refuse";
  else if (statuses.some((s) => s.state === "rejected")) verdict = "reject";
  else if (deferrals.length) verdict = "defer";
  else if (blocks.length) verdict = "block";
  else if (statuses.some((s) => s.state !== "satisfied")) verdict = "hold";

  return { verdict, refusals, blocks, deferrals, requirements: statuses, requirementKinds: req.requirements };
}

function refusalIssue(r: Refusal): PolicyIssue {
  return { code: r.code, detail: r.detail };
}
