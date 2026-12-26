/**
 * The revision of each capability's gate cases and their expectations. A certificate names it, so a certificate earned
 * on one set of cases never covers a changed set: changing a capability's cases or what counts as their pass needs a
 * new revision here, and the gate then retests every configured candidate. A unit test (tests/unit/gate/tiers.test.ts)
 * fails when the cases change and the revision does not, and prints the value to set.
 */
/**
 * What counts as a pass is code (src/gate/expectations.ts), so it cannot be hashed with the cases: a change to a
 * capability's expectations bumps its number here, which changes its revision. Version 1 is the cases alone.
 * review 2: a recruitment asset's failure must carry the seller_recruitment defect production blocks on.
 * analyse 2: an insufficient sample may be named in the plural ("the samples are small").
 * extract (cases, 2026-12-25): two cases added, a real buyer beside a job advertisement, a provider's pitch and a partner
 *   programme, read for what they are (D-072).
 * strategy (cases, 2026-12-25): the marketing lead and the campaign planner each have a development and a held-out case.
 * editorial 1: the editor's own capability, judged through the rule production applies to its verdict (D-071).
 * write 2: copy is specific when it names the angle's problem, service or product, as the repair note asks ("SEO provider"
 *   for a brief to hire one), not only one word of it.
 * write (cases, 2026-12-26): every brief carries the length rule production gives for its channel, so a link in an X
 *   post counts as 23 characters as X counts it (D-091).
 */
export const EXPECTATIONS_VERSION: Readonly<Record<string, number>> = { extract: 1, classify: 1, strategy: 1, write: 2, review: 2, editorial: 1, analyse: 2 };

export const GATE_REVISION: Readonly<Record<string, string>> = {
  extract: "5faccf2f175731d4",
  classify: "73c412fbff32dd91",
  strategy: "d95b19006dfbd212",
  write: "c5f8e2652d036504",
  review: "dfd7c7edd492172b",
  editorial: "554999b458c4d97d",
  analyse: "892a73b5bfac6690",
};
