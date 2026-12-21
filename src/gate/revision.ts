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
 * write 2: copy is specific when it names the angle's problem, service or product, as the repair note asks ("SEO provider"
 *   for a brief to hire one), not only one word of it.
 */
export const EXPECTATIONS_VERSION: Readonly<Record<string, number>> = { extract: 1, classify: 1, strategy: 1, write: 2, review: 2, analyse: 2 };

export const GATE_REVISION: Readonly<Record<string, string>> = {
  extract: "c41a45ab5a2d58dd",
  classify: "73c412fbff32dd91",
  strategy: "7bb12bff9cea39a2",
  write: "71747d07689fd1f5",
  review: "dfd7c7edd492172b",
  analyse: "892a73b5bfac6690",
};
