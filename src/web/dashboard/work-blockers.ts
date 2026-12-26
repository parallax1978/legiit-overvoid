/**
 * What holds back a whole kind of work, not single prepared pieces: testing of the models for that work stopped because
 * credit at the model provider ran short, or the provider refuses requests because the account has none left. Every
 * kind of work that waits for the same credit is one group ("group shared dependencies together"), told in the same
 * seven parts as a blocker of prepared pieces (blockers.ts), so the same card shows it.
 *
 * Read from the open problems the model check recorded (src/gate/runner.ts, needsCredit) and from the waits that say,
 * in the provider's own terms, that it refuses for want of credit (creditRefusal). Nothing is written here, and
 * nothing is bought anywhere: credit is added by the owner alone, at the provider (owner decision 26).
 */
import type pg from "pg";
import { all } from "../../db/pool";
import { PROVIDER_REFUSED_WHY, readCreditStop, WORK_NAME, type CreditStop } from "../../gate/credit-words";
import { workWithoutModel } from "./ai";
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

/**
 * What waits, when an open problem says the model provider refuses for want of credit; null for any other problem.
 *
 * Two records say so without interpretation. A job's wait for the provider (strategy.ts, waitForProvider) where the
 * provider refused the account and its own words speak of the account's money (credit, funds, payment): a refusal
 * over a key or over access to a model says nothing of that and stays a problem of its own. And a web search the
 * gateway answered with "payment required" (web-search.ts, class credits_exhausted): the same account's credit pays
 * for searches.
 */
const SPEAKS_OF_CREDIT = /\bcredits?\b|\binsufficient funds\b|\bpayment required\b/i;
export function creditRefusal(e: { kind: string; scope: string; summary: string }): string | null {
  if (e.kind === "source_setup" && e.scope === "operation:web.search.query" && e.summary.includes(": credits_exhausted: ")) return "web searches";
  if (e.kind !== "capability" || !e.summary.includes(PROVIDER_REFUSED_WHY)) return null;
  const words = /The provider's own words: "([\s\S]*)/.exec(e.summary)?.[1] ?? "";
  if (!SPEAKS_OF_CREDIT.test(words)) return null;
  if (e.summary.startsWith("A campaign plan waits")) return "campaign plans";
  if (e.summary.startsWith("The marketing strategy waits")) return "the marketing strategy";
  return WORK_NAME[e.scope.replace(/^capability:/, "")] ?? "work that needs a model";
}

/** The work the provider refuses for want of credit right now, each kind named once, from the open problems. */
export async function creditRefused(c: pg.PoolClient): Promise<string[]> {
  const open = await all<{ kind: string; scope: string; summary: string }>(c, `select kind, scope, summary from ov.exceptions where state = 'open' and kind in ('capability', 'source_setup') order by created_at, scope`);
  return [...new Set(open.map(creditRefusal).filter((x): x is string => x !== null))];
}

/** What to do about such a record: the credit blocker carries the whole answer. */
export const CREDIT_REFUSED_FIX = {
  text: "Nothing to change in Overvoid. The model provider refuses requests because the account has no credit left. Adding credit at the provider is the fix; this then goes on by itself.",
  link: { href: `/team/blockers?open=${encodeURIComponent(CREDIT_KEY)}`, label: "Why, and what to do" },
};

/** A kind of work with no tested model now, and why it waits. */
export interface ModelWait {
  capability: string;
  work: string;
  /**
   * "credit": its test stopped for credit (the blocker below). "problem": its test ended in a problem that is listed
   * with its own fix. "testing": it is being tested, or is next in line, and nobody needs to do anything.
   */
  why: "credit" | "testing" | "problem";
}

export interface ModelWaits {
  /** The kinds of work that wait for a tested model and have a stated reason, in the order a piece passes through them. */
  waits: ModelWait[];
  /** Test answers in so far for the work that is being tested now. */
  answers: number;
  /** Kinds of work with no tested model and no stated reason: nothing is claimed about them. */
  unexplained: number;
}

/**
 * The kinds of work that wait for a tested model, each with why. A kind of work whose harder tasks alone wait (a model
 * has passed for its routine tasks) is not one of them.
 */
export async function modelWaits(c: pg.PoolClient): Promise<ModelWaits> {
  const without = (await workWithoutModel(c)).filter((w) => WORK_NAME[w.id]);
  if (!without.length) return { waits: [], answers: 0, unexplained: 0 };
  const open = await all<{ kind: string; scope: string }>(c, `select kind, scope from ov.exceptions where state = 'open' and kind = any($1)`, [["model_gate_needs_credit", "model_gate_failed", "model_gate_unavailable", "model_gate_no_candidates"]]);
  const running = await all<{ capability: string; answers: number }>(
    c,
    `select a.capability, (select count(*) from ov.gate_results g join ov.gate_runs r on r.id = g.run_id where r.attempt_id = a.id)::int as answers from ov.gate_attempts a where a.status = 'running'`,
  );
  // A test is under way, or one is due: the model check runs on its own schedule and continues by itself.
  const coming =
    running.length > 0 ||
    (await all(c, `select 1 from ov.schedules where id = 'model_gate' and active union all select 1 from ov.jobs where class = 'model_gate' and state in ('queued', 'running', 'deferred') limit 1`)).length > 0;
  const waits: ModelWait[] = [];
  for (const w of without.sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id))) {
    const scope = `capability:${w.id}`;
    const why = open.some((e) => e.kind === "model_gate_needs_credit" && e.scope === scope) ? "credit" : open.some((e) => e.scope === scope) ? "problem" : coming && w.models > 0 ? "testing" : null;
    if (why) waits.push({ capability: w.id, work: WORK_NAME[w.id]!, why });
  }
  const tested = new Set(waits.filter((w) => w.why === "testing").map((w) => w.capability));
  return { waits, answers: running.filter((r) => tested.has(r.capability)).reduce((a, r) => a + Number(r.answers), 0), unexplained: without.length - waits.length };
}

/**
 * The kinds of model work a private draft waits for: while one has no tested model, no piece is finished. Writing is
 * not among them: a private draft is written by the first listed writer without waiting for the writing test (D-094).
 */
export const PIECE_WORK: ReadonlySet<string> = new Set(["strategy", "classify", "review", "editorial"]);

/**
 * Why a piece that is planned and not written yet is not being written now: a kind of model work on its way that has
 * no tested model, with the reason. Where several kinds wait, the reason that needs someone to act comes first: a test
 * that stopped for credit, then one that ended in a problem, then one that is simply under way. Null when each kind
 * has a tested model, so the piece is in fact being written.
 */
export async function pieceWait(c: pg.PoolClient): Promise<ModelWait | null> {
  const waits = (await modelWaits(c)).waits.filter((w) => PIECE_WORK.has(w.capability));
  return waits.find((w) => w.why === "credit") ?? waits.find((w) => w.why === "problem") ?? waits[0] ?? null;
}

/** The same list of names the credit blocker uses: "strategy and campaigns" is said as "strategy" in a list of several. */
const workNames = (xs: ModelWait[]) => list(xs.map((w) => (xs.length > 1 && w.capability === "strategy" ? "strategy" : w.work)));

/**
 * The line for "Working on now" while models are being tested: which work waits for it, and that nobody needs to do
 * anything. Null when no kind of work is being tested.
 */
export function testingLine(w: ModelWaits): string | null {
  const tested = w.waits.filter((x) => x.why === "testing");
  if (!tested.length) return null;
  const so = w.answers ? ` ${w.answers} test ${w.answers === 1 ? "answer is" : "answers are"} in so far.` : "";
  return `The models you chose for ${workNames(tested)} are being tested on Legiit's own cases. A model does that work only after it has passed with the current instructions, so that work waits and starts again by itself.${so} Nothing is needed from you.`;
}

/**
 * How a recorded "this work waits for a tested model" problem (kind "capability", written by production, dispatch,
 * discovery and the strategy job) is told while the reason is known: "credit" when the credit blocker tells it,
 * "testing" when the models are being tested, "problem" when the model check's own problem carries the fix. Null when
 * the record is not about a missing model, or no reason is known for some kind of work: then it is shown as written.
 */
export function modelWaitOf(e: { kind: string; scope: string }, w: ModelWaits): ModelWait["why"] | null {
  if (e.kind !== "capability" || !e.scope.startsWith("capability:")) return null;
  if (!w.waits.length || w.unexplained > 0) return null;
  const named = e.scope.slice("capability:".length);
  const own = w.waits.find((x) => x.capability === named);
  if (own) return own.why;
  // It names a kind of work that has a tested model: what it waits for is something else (the model provider did not
  // answer, say), and another kind of work's reason would be untrue of it. It is shown as written.
  if (ORDER.includes(named)) return null;
  // A record that names no kind of work stands for whichever work waits: credit first, since that needs the owner.
  return w.waits.some((x) => x.why === "credit") ? "credit" : w.waits.some((x) => x.why === "testing") ? "testing" : "problem";
}

/** What to do about such a record, in place of the fix the engine wrote before it could know why no model had passed. */
export const MODEL_WAIT_FIX: Record<ModelWait["why"], { text: string; link: { href: string; label: string } }> = {
  credit: {
    text: "Nothing to change in Overvoid. The models chosen for this work could not finish their test because AI credit ran short. Adding credit at the provider is the fix; the work then goes on by itself.",
    link: { href: `/team/blockers?open=${encodeURIComponent(CREDIT_KEY)}`, label: "Why, and what to do" },
  },
  testing: {
    text: "Nothing to do. The models chosen for this work are being tested now, and the work goes on by itself once one has passed.",
    link: { href: "/accounts/ai", label: "See which model does what" },
  },
  problem: {
    text: "The test of the models chosen for this work ended in a problem that is listed here with its own fix. This work goes on by itself once a model has passed.",
    link: { href: "/accounts/ai#choices", label: "Choose models" },
  },
};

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
  // Work the provider refuses for want of credit, in its own terms (the campaign plans, the web searches): the same
  // dependency, so the same blocker. A plan or a strategy is not named again when its whole kind of work waits anyway.
  const strategyHeld = stops.some((r) => !r.live && r.capability === "strategy");
  const refused = (await creditRefused(c)).filter((x) => !(strategyHeld && (x === "campaign plans" || x === "the marketing strategy")));
  if (!stops.length && !refused.length) return [];
  const held = stops.filter((r) => !r.live);
  // In a list of several, "strategy and campaigns" is said as "strategy", so the list reads as a list.
  const names = (xs: typeof stops) => list(xs.map((r) => (xs.length > 1 && r.capability === "strategy" ? "strategy" : WORK_NAME[r.capability]!)));
  const all_ = names(stops);
  // Everything that waits, in the order it happens: the plans, the kinds of work with no tested model, the searches.
  const searches = refused.filter((x) => x === "web searches");
  const waiting = [...refused.filter((x) => x !== "web searches"), ...held.map((r) => (held.length + refused.length > 1 && r.capability === "strategy" ? "strategy" : WORK_NAME[r.capability]!)), ...searches];
  const one = (xs: string[]) => xs.length === 1 && !xs[0]!.endsWith("s");
  const why = [
    refused.length ? `The provider refuses every request while the account has no credit, so ${list(refused)} ${one(refused) ? "waits" : "wait"} and ${one(refused) ? "asks" : "ask"} again by ${one(refused) ? "itself" : "themselves"}.` : "",
    held.length ? `Until a model has passed, ${list(held.map((r) => STOPS[r.capability]!))}.` : "",
    stops.length > held.length
      ? `For ${names(stops.filter((r) => r.live))} the first choice has already passed and does the work. What waits there is the test of the fallback models: without a tested fallback, that work stops if the first choice becomes unavailable.`
      : "",
  ].filter(Boolean).join(" ");
  const tests = stops.length ? `Test the models you chose for ${all_} on Legiit's own cases, and then do that work with the first one that passes. No model does marketing work for Legiit before it has passed.` : "";
  const refusedNow = "The provider now refuses every request for this account: by its own words, the account has no credit left.";
  return [
    {
      key: CREDIT_KEY,
      kind: "other",
      integration: null,
      integrationTitle: null,
      operation: null,
      identity: "legiit",
      title: refused.length
        ? `AI credit has run out: ${list(waiting)} ${one(waiting) ? "waits" : "wait"} for it`
        : held.length
          ? `AI credit ran short: ${names(held)} ${held.length === 1 ? "waits" : "wait"} for it`
          : `AI credit ran short before the fallback models for ${all_} were tested`,
      wants: [refused.length ? `Go on with ${list(refused)}.` : "", tests].filter(Boolean).join(" "),
      missing: [
        stops.length ? (missingFrom(stops) ?? `Credit at the model provider (Vercel AI Gateway). ${stops.map((r) => r.summary).join(" ")}`) : "Credit at the model provider (Vercel AI Gateway).",
        refused.length ? (stops.length ? `Since those figures were read, the provider has begun to refuse every request for this account: by its own words, the account has no credit left.` : refusedNow) : "",
      ].filter(Boolean).join(" "),
      why,
      who: { resolver: "owner", text: "You. Only you add credit or change billing at a provider. Overvoid never buys anything, and no staff role can approve it." },
      how: [
        "Open the Vercel dashboard for the account Overvoid already uses, then AI Gateway, then Credits.",
        "Add credit. The figure under What is missing covers the tests only, as far as their cost has been measured. The work that follows the tests needs credit as well.",
        "Nothing needs to be done in Overvoid. At its next check, within about 15 minutes, it reads the balance again and continues where it stopped. No answer that was already paid for is asked again.",
      ],
      unlocks: [
        refused.length ? `${cap(list(refused))} ${one(refused) ? "goes" : "go"} ahead at ${one(refused) ? "its" : "their"} next try, with nothing to do in Overvoid.` : "",
        held.length
          ? `${cap(names(held))} by the model you chose, tested on Legiit's own cases. What waited for it is then written and judged in its turn. Nothing is published by this: every piece still needs each approval that applies.`
          : stops.length
            ? `A tested fallback for ${all_}, so the work keeps going if the first choice becomes unavailable.`
            : "",
      ].filter(Boolean).join(" "),
      meanwhile: refused.length
        ? "Everything that needs no model keeps running: pages are fetched and saved to be read later, destinations are checked, results are measured and the schedule is kept. Nothing that needs a model can run until credit is there."
        : "Finding and reading sources, scoring, measurement and every kind of work that already has a tested model keep running, on the credit that is kept back for them.",
      action: { label: "See AI cost", href: "/spending#by-model" },
      more: [{ label: "See which model does what", href: "/accounts/ai" }],
      what: waiting.length ? list(waiting) : "the test of the fallback models",
      alternatives: [],
      count: Math.max(1, waiting.length),
      drafted: 0,
      pieces: [],
      value: 0,
      valueBasis: "Shown first: it holds back a whole kind of work, not single pieces.",
    },
  ];
}
