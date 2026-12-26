/**
 * Owner instruction, 2026-12-26 (D-098): a piece is written once, saved and made available. No model reviews it,
 * scores it or sends it back to be rewritten, when it is written or when it is sent.
 *
 * What stays: the checks in code, and the seller rule with both of its checks (code and the classifier). The seller
 * rule is permanent and is not a review of quality: it can only block recruitment.
 *
 * The reviewing code is kept behind this one switch, so the decision can be reversed in one place.
 */
export const MODEL_REVIEWS: boolean = false;
