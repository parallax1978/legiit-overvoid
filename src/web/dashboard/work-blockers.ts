/**
 * What holds back a whole kind of work, not single prepared pieces: testing of the models for that work stopped because
 * credit at the model provider ran short. Every kind of work that waits for the same credit is one group ("group
 * shared dependencies together"), told in the same seven parts as a blocker of prepared pieces (blockers.ts), so the
 * same card shows it.
 *
 * Read from the open problems the model check recorded (src/gate/runner.ts, needsCredit). Nothing is written here,
 * and nothing is bought anywhere: credit is added by the owner alone, at the provider (owner decision 26).
 */
import type pg from "pg";
import { all } from "../../db/pool";
import { readCreditStop, WORK_NAME, type CreditStop } from "../../gate/credit-words";
import type { BlockerGroup } from "./blockers";

export const CREDIT_KEY = "credit:ai";

/** What stops while no model has passed for a kind of work, as the end of "Until a model has passed, …". */
const STOPS: Record<string, string> = {
  extract: "nothing new can be read from the sources",
  classify: "the safety check cannot run, so no piece can become ready",
  strategy: "no strategy, campaign plan or creative brief can be written",
  write: "no new piece can be written, the campaign pieces included",
  review: "the final review cannot run, so no piece can become ready",
  editorial: "no written piece can get its editorial judgement, so none becomes ready",
  analyse: "results cannot be interpreted",
};

const list = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
const cap = (s: string) => s.replace(/^./, (ch) => ch.toUpperCase());
const usd = (n: number) => `$${n.toFixed(2)}`;
/** A whole-dollar figure to act on: an estimate is never shown to the cent. */
const about = (n: number) => `$${Math.max(1, Math.ceil(Math.round(n * 100) / 100)).toLocaleString("en-US")}`;

/**
 * What is missing, from the figures each stop recorded: what is left and what is kept back, how far each test got,
 * and about how much more would finish them. A model that has not answered has no measured price, so its test is
 * named as not estimated and never guessed at. Null where a record is not one the model check wrote in this form.
 */
function missingFrom(stops: Array<{ capability: string; facts: CreditStop | null }>): string | null {
  if (stops.some((r) => !r.facts)) return null;
  const known = stops.map((r) => r.facts as CreditStop);
  // Every stop read the same balance within a minute or so; the latest recorded is the one shown.
  const held = known.findLast((f) => f.balanceUsd !== null && f.reserveUsd !== null);
  const left = held ? `${usd(held.balanceUsd!)} is left there, and ${usd(held.reserveUsd!)} of it is kept for the work already running.` : "What is left there could not be read when the test stopped.";
  const each = known.map((f) => `${cap(WORK_NAME[f.capability]!)}: ${f.done === 0 ? "its test has not begun" : `${f.done} of about ${f.expected} test answers are in${f.spentUsd === null ? "" : `, for ${usd(f.spentUsd)}`}`}.`);
  const priced = known.filter((f) => f.remainingUsd !== null);
  const whole = priced.length === known.length && known.every((f) => f.unpriced === 0);
  const rest = priced.reduce((a, f) => a + f.remainingUsd!, 0);
  // What is there beyond the amount kept back already counts towards the tests.
  const sum = held ? `${about(rest - Math.max(0, held.balanceUsd! - held.reserveUsd!))} more than is there now` : about(rest);
  const tests = known.length === 1 ? "this test" : "these tests";
  const more = !priced.length
    ? "How much more finishing takes cannot be estimated yet: no model being tested has an answer with a measured price."
    : whole
      ? `Going by what the answers have cost so far, about ${sum} would finish ${tests}.`
      : `Going by what the answers have cost so far, at least ${sum} is needed: that finishes the tests already begun. A model that has not answered yet has no measured price, so its test is not in that figure.`;
  return `Credit at the model provider (Vercel AI Gateway). ${left} ${each.join(" ")} ${more}`;
}
/** The order the kinds of work are named in: the order a piece passes through them. */
const ORDER = ["extract", "classify", "strategy", "write", "review", "editorial", "analyse"];

export async function workBlockers(c: pg.PoolClient): Promise<BlockerGroup[]> {
  const rows = await all<{ scope: string; summary: string }>(c, `select scope, summary from ov.exceptions where state = 'open' and kind = 'model_gate_needs_credit' order by created_at, scope`);
  const stops = rows
    .map((r) => ({ capability: r.scope.replace(/^capability:/, ""), summary: r.summary }))
    .filter((r) => WORK_NAME[r.capability])
    .map((r) => {
      const facts = readCreditStop(r.capability, r.summary);
      return { ...r, facts, live: facts?.live === true };
    })
    .sort((a, b) => ORDER.indexOf(a.capability) - ORDER.indexOf(b.capability));
  if (!stops.length) return [];
  const held = stops.filter((r) => !r.live);
  // In a list of several, "strategy and campaigns" is said as "strategy", so the list reads as a list.
  const names = (xs: typeof stops) => list(xs.map((r) => (xs.length > 1 && r.capability === "strategy" ? "strategy" : WORK_NAME[r.capability]!)));
  const all_ = names(stops);
  const why = [
    held.length ? `Until a model has passed, ${list(held.map((r) => STOPS[r.capability]!))}.` : "",
    stops.length > held.length
      ? `For ${names(stops.filter((r) => r.live))} the first choice has already passed and does the work. What waits there is the test of the fallback models: without a tested fallback, that work stops if the first choice becomes unavailable.`
      : "",
  ].filter(Boolean).join(" ");
  return [
    {
      key: CREDIT_KEY,
      kind: "other",
      integration: null,
      integrationTitle: null,
      operation: null,
      identity: "legiit",
      title: held.length ? `AI credit ran short: ${names(held)} ${held.length === 1 ? "waits" : "wait"} for it` : `AI credit ran short before the fallback models for ${all_} were tested`,
      wants: `Test the models you chose for ${all_} on Legiit's own cases, and then do that work with the first one that passes. No model does marketing work for Legiit before it has passed.`,
      missing: missingFrom(stops) ?? `Credit at the model provider (Vercel AI Gateway). ${stops.map((r) => r.summary).join(" ")}`,
      why,
      who: { resolver: "owner", text: "You. Only you add credit or change billing at a provider. Overvoid never buys anything, and no staff role can approve it." },
      how: [
        "Open the Vercel dashboard for the account Overvoid already uses, then AI Gateway, then Credits.",
        "Add credit. The figure under What is missing covers the tests only, as far as their cost has been measured. The work that follows the tests needs credit as well.",
        "Nothing needs to be done in Overvoid. At its next check, within about 15 minutes, it reads the balance again and continues where it stopped. No answer that was already paid for is asked again.",
      ],
      unlocks: held.length
        ? `${cap(names(held))} by the model you chose, tested on Legiit's own cases. What waited for it is then written and judged in its turn. Nothing is published by this: every piece still needs each approval that applies.`
        : `A tested fallback for ${all_}, so the work keeps going if the first choice becomes unavailable.`,
      meanwhile: "Finding and reading sources, scoring, measurement and every kind of work that already has a tested model keep running, on the credit that is kept back for them.",
      action: { label: "See AI cost", href: "/spending#by-model" },
      more: [{ label: "See which model does what", href: "/accounts/ai" }],
      what: held.length ? names(held) : "the test of the fallback models",
      alternatives: [],
      count: Math.max(1, held.length),
      drafted: 0,
      pieces: [],
      value: 0,
      valueBasis: "Shown first: it holds back a whole kind of work, not single pieces.",
    },
  ];
}
