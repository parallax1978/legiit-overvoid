/**
 * Measurement arithmetic (brief section 7, scenario 3) and visit classification (OD-05, OD-06, OD-08).
 * Pure functions. Unknown is never zero: a missing or zero denominator yields `unknown` with a reason.
 */
import type { DestinationGroup, EvidenceClass, SellerStatus, VisitorStatus } from "./types";

export type Measured = { kind: "value"; value: number } | { kind: "unknown"; reason: string };

export const unknown = (reason: string): Measured => ({ kind: "unknown", reason });
export const value = (v: number): Measured => ({ kind: "value", value: v });

export function ratio(num: number | null | undefined, den: number | null | undefined, what: string): Measured {
  if (num === null || num === undefined) return unknown(`${what}: numerator not measured`);
  if (den === null || den === undefined) return unknown(`${what}: denominator not measured`);
  if (den === 0) return unknown(`${what}: zero denominator`);
  return value(num / den);
}

export type FilterReason = "bot" | "staff" | "preview" | "synthetic" | "link_scanner" | "prefetch" | "duplicate";

export interface SessionRecord {
  id: string;
  eventId: string; // de-duplication key
  filter: FilterReason | null;
  /** Measurable: the session carries enough attribution and landing data to evaluate qualification. */
  measurable: boolean;
  /** Qualified per the versioned metric definition in force (engagement and relevance rules). */
  qualified: boolean;
  destination: DestinationGroup;
  visitor: VisitorEvidence;
  campaignId: string | null;
}

export interface FunnelCounts {
  total: number;
  filtered: Record<FilterReason, number>;
  eligible: number;
  measurable: number;
  qualified: number;
}

export interface FunnelMetrics extends FunnelCounts {
  coverage: Measured; // measurable / eligible
  qualifiedVisitRate: Measured; // qualified / measurable
  costPerQualifiedVisit: Measured; // spend / qualified
}

/** De-duplicate by event id, apply filters, and compute the funnel. Replaying the same events changes nothing. */
export function funnel(sessions: ReadonlyArray<SessionRecord>, spendMinor: number | null): FunnelMetrics {
  const seen = new Set<string>();
  const filtered: Record<FilterReason, number> = { bot: 0, staff: 0, preview: 0, synthetic: 0, link_scanner: 0, prefetch: 0, duplicate: 0 };
  let total = 0;
  let eligible = 0;
  let measurable = 0;
  let qualified = 0;
  for (const s of sessions) {
    if (seen.has(s.eventId)) {
      filtered.duplicate++;
      continue;
    }
    seen.add(s.eventId);
    total++;
    if (s.filter) {
      filtered[s.filter]++;
      continue;
    }
    eligible++;
    if (!s.measurable) continue;
    measurable++;
    if (s.qualified) qualified++;
  }
  return {
    total,
    filtered,
    eligible,
    measurable,
    qualified,
    coverage: ratio(measurable, eligible, "coverage"),
    qualifiedVisitRate: ratio(qualified, measurable, "qualified visit rate"),
    costPerQualifiedVisit: spendMinor === null ? unknown("spend not measured") : ratio(spendMinor / 100, qualified, "cost per qualified visit"),
  };
}

/**
 * Permitted first-party evidence about one visit. A campaign's purpose is deliberately not an input:
 * a return campaign's link can bring new, returning and unknown visitors, each counted as what it is (OD-05).
 */
export interface VisitorEvidence {
  consent: "granted" | "denied" | "unknown";
  /** A consented first-party identifier and whether it was seen in an earlier session. */
  firstPartyId?: { seenBefore: boolean } | null;
  /** Signed-in state as the analytics source reports it. */
  signedIn?: { accountExistedBeforeVisit: boolean; isSeller?: boolean | null } | null;
  /** The analytics tool's own new/returning flag, where the tool reports one under consent. */
  analyticsFlag?: "new" | "returning" | null;
}

export function classifyVisitor(e: VisitorEvidence): VisitorStatus {
  if (e.consent !== "granted") return "unknown";
  if (e.signedIn) return e.signedIn.accountExistedBeforeVisit ? "returning" : "new";
  if (e.firstPartyId) return e.firstPartyId.seenBefore ? "returning" : "new";
  if (e.analyticsFlag) return e.analyticsFlag;
  return "unknown";
}

export function classifyVisitSellerStatus(e: VisitorEvidence): SellerStatus {
  if (e.consent !== "granted" || !e.signedIn || e.signedIn.isSeller === null || e.signedIn.isSeller === undefined) return "unknown";
  return e.signedIn.isSeller ? "verified_existing_seller" : "not_seller";
}

/** Reporting split by destination (Legiit.com, Legiit Leads, other). */
export function destinationGroup(url: string): DestinationGroup {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return "other";
  }
  if (host === "legiitleads.com" || host.endsWith(".legiitleads.com")) return "legiit_leads";
  if (host === "legiit.com" || host.endsWith(".legiit.com")) return "legiit_com";
  return "other";
}

export interface VisitBreakdown {
  byDestination: Record<DestinationGroup, { new: number; returning: number; unknown: number; qualified: number }>;
}

export function breakdown(sessions: ReadonlyArray<SessionRecord>): VisitBreakdown {
  const z = () => ({ new: 0, returning: 0, unknown: 0, qualified: 0 });
  const out: VisitBreakdown = { byDestination: { legiit_com: z(), legiit_leads: z(), other: z() } };
  const seen = new Set<string>();
  for (const s of sessions) {
    if (seen.has(s.eventId) || s.filter) continue;
    seen.add(s.eventId);
    const b = out.byDestination[s.destination];
    b[classifyVisitor(s.visitor)]++;
    if (s.measurable && s.qualified) b.qualified++;
  }
  return out;
}

/**
 * Link-free awareness: a verified mention in an outlet relevant to the audience. It is reported as awareness
 * and never converted into visits (OD-06).
 */
export interface AwarenessRecord {
  id: string;
  outlet: string;
  url: string;
  verifiedAt: string;
  relevance: number; // 0..1 audience relevance of the outlet
  locale: string | null;
  campaignId: string | null;
  evidenceClass: EvidenceClass;
}

/** Reach is never summed across platforms: each platform's reach stays separate. */
export function reachByPlatform(rows: ReadonlyArray<{ platform: string; reach: number | null }>): Record<string, Measured> {
  const out: Record<string, Measured> = {};
  for (const r of rows) {
    const prev = out[r.platform];
    if (r.reach === null) {
      out[r.platform] ??= unknown("platform reports no reach");
      continue;
    }
    out[r.platform] = prev?.kind === "value" ? value(prev.value + r.reach) : value(r.reach);
  }
  return out;
}

/** Only live evidence may reach production learning or operating choices (OD-23). */
export function learnable<T extends { evidenceClass: EvidenceClass }>(rows: ReadonlyArray<T>, env: "production" | "other"): T[] {
  return env === "production" ? rows.filter((r) => r.evidenceClass === "live") : rows.filter((r) => r.evidenceClass !== "assisted");
}

/** Every decision declares the metrics it depends on; a missing source holds back only those decisions (OD-24). */
export function decisionsHeldBack<T extends { id: string; dependsOn: ReadonlyArray<string> }>(decisions: ReadonlyArray<T>, availableSources: ReadonlySet<string>): { runnable: T[]; heldBack: Array<{ id: string; missing: string[] }> } {
  const runnable: T[] = [];
  const heldBack: Array<{ id: string; missing: string[] }> = [];
  for (const d of decisions) {
    const missing = d.dependsOn.filter((m) => !availableSources.has(m));
    if (missing.length) heldBack.push({ id: d.id, missing });
    else runnable.push(d);
  }
  return { runnable, heldBack };
}
