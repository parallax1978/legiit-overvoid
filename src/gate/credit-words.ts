/**
 * What the model check writes when a test stops for credit, and how the dashboard reads it back. Writing the sentence
 * and reading it are kept side by side so the screen that explains the stop cannot drift from the record it explains.
 */

/** What each kind of work is called on the dashboard (src/web/dashboard/ai.ts lists the same kinds with their titles). */
/**
 * What a job records when the model provider refused the account itself (HTTP 401, 402 or 403), ahead of the
 * provider's own words (src/engine/pipeline/strategy.ts). The dashboard knows such a record by this sentence
 * (src/web/dashboard/work-blockers.ts, creditRefusal).
 */
export const PROVIDER_REFUSED_WHY = "It refused the request for this account. That happens when the account has no credit left, or when its key or its access to the model is not accepted.";

export const WORK_NAME: Record<string, string> = {
  extract: "reading",
  classify: "the safety check",
  strategy: "strategy and campaigns",
  write: "writing",
  review: "the final review",
  editorial: "editorial judgement",
  analyse: "learning from results",
};

/** The record's closing sentence when the first choice already passed: the work runs, the comparison waits. */
export const CREDIT_STOP_LIVE = "The first choice has passed and does this work; what waits is the comparison with the others.";
/** The record's closing sentence when no model of this attempt has passed yet. */
export const creditStopHeld = (work: string) => `Work that needs a model for ${work} waits until one has passed; a model already qualified for it keeps working.`;

/** A test that stopped for credit, as recorded. An amount that was not known when it stopped is null, never zero. */
export interface CreditStop {
  capability: string;
  models: string[];
  /** What the provider held when the test stopped, and how much of it is kept back for work already running. */
  balanceUsd: number | null;
  reserveUsd: number | null;
  /** Test answers in so far, of about how many, and what they cost. */
  done: number;
  expected: number;
  spentUsd: number | null;
  /**
   * What the unanswered questions of the models that have answered are expected to cost, each at the price of its own
   * answers so far. Null when no model still being tested has an answer with a price.
   */
  remainingUsd: number | null;
  /** How many of the models still to be tested have not answered yet: they have no measured price, so no estimate. */
  unpriced: number;
  /** The first choice already passed and does this work; the test of the others is what waits. */
  live: boolean;
}

const usd = (n: number) => `$${n.toFixed(2)}`;

/** The sentence recorded for a stop. readCreditStop is its inverse. */
export function describeCreditStop(s: CreditStop): string {
  const work = WORK_NAME[s.capability] ?? s.capability;
  const credit = s.balanceUsd !== null && s.reserveUsd !== null ? `${usd(s.balanceUsd)} is left with the model provider, and ${usd(s.reserveUsd)} of it is kept for the work already running. ` : "";
  const waiting = s.unpriced === 0 ? "" : ` ${s.unpriced} of the models ${s.unpriced === 1 ? "has" : "have"} not answered yet, so the rest has no estimate.`;
  const more =
    s.remainingUsd === null
      ? ""
      : s.unpriced === 0
        ? ` Finishing it is estimated at about ${usd(s.remainingUsd)} more, from what its answers have cost so far.`
        : ` Finishing the tests already begun is estimated at about ${usd(s.remainingUsd)} more, from what their answers have cost so far.`;
  return `Testing ${s.models.join(", ")} for ${work} is waiting for AI credit. ${credit}So far ${s.done} of about ${s.expected} answers are in${s.spentUsd === null ? "" : `, for ${usd(s.spentUsd)}`}.${more}${waiting} ${s.live ? CREDIT_STOP_LIVE : creditStopHeld(work)}`;
}

const AMOUNT = "\\$(\\d+\\.\\d\\d)";
const STOP = new RegExp(
  [
    "^Testing (.+) for (.+?) is waiting for AI credit\\. ",
    `(?:${AMOUNT} is left with the model provider, and ${AMOUNT} of it is kept for the work already running\\. )?`,
    `So far (\\d+) of about (\\d+) answers are in(?:, for ${AMOUNT})?\\.`,
    `(?: Finishing (?:it|the tests already begun) is estimated at about ${AMOUNT} more, from what (?:its|their) answers have cost so far\\.)?`,
    "(?: (\\d+) of the models (?:has|have) not answered yet, so the rest has no estimate\\.)?",
    " (.+)$",
  ].join(""),
);

/** What a recorded sentence says, or null when it is not one describeCreditStop wrote. */
export function readCreditStop(capability: string, summary: string): CreditStop | null {
  const m = STOP.exec(summary);
  if (!m) return null;
  const n = (x: string | undefined) => (x === undefined ? null : Number(x));
  const work = WORK_NAME[capability] ?? capability;
  const tail = m[10]!;
  // A sentence recorded for another kind of work is not this one's, whatever its figures say.
  if (m[2] !== work || (tail !== CREDIT_STOP_LIVE && tail !== creditStopHeld(work))) return null;
  const stop: CreditStop = { capability, models: m[1]!.split(", "), balanceUsd: n(m[3]), reserveUsd: n(m[4]), done: Number(m[5]), expected: Number(m[6]), spentUsd: n(m[7]), remainingUsd: n(m[8]), unpriced: Number(m[9] ?? 0), live: tail === CREDIT_STOP_LIVE };
  // Only a sentence that says exactly this is one the model check wrote: anything else is shown as it stands.
  return describeCreditStop(stop) === summary ? stop : null;
}
