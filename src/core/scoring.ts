/**
 * Opportunity scoring (plan section 10). Components are computed in code and stored for every opportunity.
 * Estimates come only from verified real results and cited research, with their uncertainty. A component with
 * no evidence is `null` (unknown), which makes the item a trial candidate, never a confident bet.
 * Raw reach is not a component: relevant people over volume (OD-03).
 */
export interface ScoreComponents {
  evidenceStrength: number; // 0..1: quality and recency of the evidence behind the opportunity
  audienceRelevance: number; // 0..1: fit with the audience Legiit wants (qualified human attention)
  placementReadiness: number; // 0..1: channel connected, capability live, destination verified
  timeLeft: number | null; // hours until the window closes; null = no window
  expectedQualified: { mean: number; sd: number } | null; // qualified visits or verified relevant mentions; null = unknown
  learningValue: number; // 0..1: how much a result would reduce uncertainty for future choices
  risk: number; // 0..1: brand, platform or deliverability risk
  cost: number; // 0..1 normalised production + distribution cost
  opportunityCost: number; // 0..1: value of the best alternative use of the same capacity
}

/** Weights are a versioned model. Starting values are labelled assumptions and change only through the learning rules. */
export interface ScoringModel {
  version: number;
  weights: { evidence: number; relevance: number; readiness: number; expected: number; learning: number; risk: number; cost: number; opportunityCost: number; urgency: number };
  /** Qualification bar: the minimum each item needs to be eligible at all (labelled assumptions). */
  qualify: { minEvidence: number; minRelevance: number; minReadiness: number; maxRisk: number };
  /** Scale of expected qualified results considered "high" for normalisation (from first-party data once it exists). */
  expectedScale: number;
  /** Windows closing within this many hours count as fully urgent (labelled assumption). */
  urgencyHorizonHours: number;
  basis: { status: "labelled_assumption" | "learned"; rationale: string; evidence: string[] };
}

export const INITIAL_SCORING: ScoringModel = {
  version: 1,
  weights: { evidence: 0.2, relevance: 0.25, readiness: 0.1, expected: 0.2, learning: 0.1, risk: 0.15, cost: 0.05, opportunityCost: 0.05, urgency: 0.1 },
  qualify: { minEvidence: 0.4, minRelevance: 0.5, minReadiness: 1, maxRisk: 0.6 },
  expectedScale: 50,
  urgencyHorizonHours: 24,
  basis: {
    status: "labelled_assumption",
    rationale:
      "No Legiit outcome data exists yet. Relevance carries the largest weight because qualified human attention ranks above volume (OD-03); " +
      "evidence and expected results follow; risk subtracts. Readiness must be complete to qualify because work that cannot be delivered and verified " +
      "is not selected. These values change only through learning on verified live results.",
    evidence: [],
  },
};

export interface ScoreResult {
  score: number;
  qualifies: boolean;
  trialCandidate: boolean;
  reasons: string[];
}

export function score(m: ScoringModel, c: ScoreComponents): ScoreResult {
  const w = m.weights;
  const reasons: string[] = [];
  const expected = c.expectedQualified ? Math.min(1, Math.max(0, c.expectedQualified.mean - c.expectedQualified.sd) / m.expectedScale) : 0;
  const urgency = c.timeLeft === null || c.timeLeft <= 0 ? 0 : Math.min(1, m.urgencyHorizonHours / c.timeLeft);
  const s =
    w.evidence * c.evidenceStrength +
    w.relevance * c.audienceRelevance +
    w.readiness * c.placementReadiness +
    w.expected * expected +
    w.learning * c.learningValue +
    w.urgency * urgency -
    w.risk * c.risk -
    w.cost * c.cost -
    w.opportunityCost * c.opportunityCost;
  let qualifies = true;
  if (c.evidenceStrength < m.qualify.minEvidence) {
    qualifies = false;
    reasons.push(`evidence ${c.evidenceStrength} < ${m.qualify.minEvidence}`);
  }
  if (c.audienceRelevance < m.qualify.minRelevance) {
    qualifies = false;
    reasons.push(`relevance ${c.audienceRelevance} < ${m.qualify.minRelevance}`);
  }
  if (c.placementReadiness < m.qualify.minReadiness) {
    qualifies = false;
    reasons.push("placement not ready");
  }
  if (c.risk > m.qualify.maxRisk) {
    qualifies = false;
    reasons.push(`risk ${c.risk} > ${m.qualify.maxRisk}`);
  }
  if (c.timeLeft !== null && c.timeLeft <= 0) {
    qualifies = false;
    reasons.push("window closed");
  }
  const trialCandidate = qualifies && c.expectedQualified === null;
  if (trialCandidate) reasons.push("expected results unknown: limited, labelled trial");
  return { score: Math.round(s * 10000) / 10000, qualifies, trialCandidate, reasons };
}
