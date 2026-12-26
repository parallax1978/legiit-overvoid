/**
 * Whether a writer must hold a passed writing test before its copy may go out. Off by the owner's decision of
 * 26 December 2026 (D-100): no model is qualified any more, so the writers the owner listed write everything, the
 * first listed first, and no writing certificate is asked for when the copy is sent. The roles that check
 * recruitment are still asked only of tested models, and a clearance still needs their valid certificate.
 */
export const WRITING_TEST = false;
