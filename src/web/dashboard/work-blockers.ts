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
import { CREDIT_STOP_LIVE, WORK_NAME } from "../../gate/credit-words";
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
/** The order the kinds of work are named in: the order a piece passes through them. */
const ORDER = ["extract", "classify", "strategy", "write", "review", "editorial", "analyse"];

export async function workBlockers(c: pg.PoolClient): Promise<BlockerGroup[]> {
  const rows = await all<{ scope: string; summary: string }>(c, `select scope, summary from ov.exceptions where state = 'open' and kind = 'model_gate_needs_credit' order by created_at, scope`);
  const stops = rows
    .map((r) => ({ capability: r.scope.replace(/^capability:/, ""), summary: r.summary, live: r.summary.endsWith(CREDIT_STOP_LIVE) }))
    .filter((r) => WORK_NAME[r.capability])
    .sort((a, b) => ORDER.indexOf(a.capability) - ORDER.indexOf(b.capability));
  if (!stops.length) return [];
  const held = stops.filter((r) => !r.live);
  const names = (xs: typeof stops) => list(xs.map((r) => WORK_NAME[r.capability]!));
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
      missing: `Credit at the model provider (Vercel AI Gateway). ${stops.map((r) => r.summary).join(" ")}`,
      why,
      who: { resolver: "owner", text: "You. Only you add credit or change billing at a provider. Overvoid never buys anything, and no staff role can approve it." },
      how: [
        "Open the Vercel dashboard for the account Overvoid already uses, then AI Gateway, then Credits.",
        "Add credit. The estimate above is what finishing these tests is expected to cost, on top of what running work needs.",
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
