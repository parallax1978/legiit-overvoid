/**
 * What the AI Providers and Models screen and the Spending screen say about the models, from the recorded runs: for
 * each responsibility, which model is preferred, which models actually did the work, which configured models are
 * qualified, every time another model stood in and why, and what the provider charged. Read only.
 *
 * A model's charge is the one the provider reported for the call (role_runs.cost_usd, provider_charges.cost_usd). A
 * call with no reported charge is counted and shown as such; it is never read as free. The private qualification tests
 * (purpose "gate") are kept apart from live work everywhere.
 */
import type pg from "pg";
import { all } from "../../db/pool";
import { TIERS, type Tier } from "../../roles/difficulty";
import { certHashesFor, currentInstructions } from "../../roles/harness";
import { configuredFrom } from "../../roles/select";
import { ROLE_SPECS } from "../../roles/specs";
import { fallbackWords, type StoodIn } from "./model-lines";

export { modelName } from "./model-lines";

/** The kinds of work a model does, in the order the pipeline does them. */
export const AI_TASKS: Array<{ id: string; title: string; what: string }> = [
  { id: "extract", title: "Reading", what: "Finds what people ask for in pages, messages and results." },
  { id: "classify", title: "Safety check", what: "Blocks anything that would recruit freelancers or sellers, and sorts replies." },
  { id: "strategy", title: "Strategy and campaigns", what: "Sets the marketing strategy, plans campaigns and writes the creative brief for each piece." },
  { id: "write", title: "Writing", what: "Writes posts, articles, emails and page copy." },
  { id: "review", title: "Final review", what: "Checks facts, rules and the seller ban with fresh eyes before anything can be used." },
  { id: "editorial", title: "Editorial judgement", what: "Reads each finished piece as an editor: is it interesting, credible and worth publishing? It can send work back or reject it. It cannot pass anything the final review or the safety check stopped." },
  { id: "analyse", title: "Learning from results", what: "Works out what the results mean." },
];
/** The chat is a responsibility too. Its model is the one the owner names for it; it is not chosen among the others. */
export const CHAT_TASK = { id: "chat", title: "Ask Overvoid", what: "Answers questions in the chat, from the same records." };

/** Each role's part of its kind of work, in a few plain words. */
const WORK: Record<string, string> = {
  extractor: "reading", seller_rule_classifier: "the recruitment check", reply_classifier: "sorting replies",
  strategist: "creative briefs", cmo: "the strategy", planner: "campaign plans", proposer: "the week's three campaigns",
  copywriter: "copy", responder: "reply drafts", designer: "text for images", localiser: "local spelling",
  analyst: "analysis", reviewer: "the final review", editor: "editorial judgement",
};
const workOf = (role: string): string => WORK[role] ?? role.replace(/_/g, " ");
const rolesOf = (capability: string) => Object.values(ROLE_SPECS).filter((s) => s.capability === capability) as Array<{ id: string; prefer?: "quality" }>;

const FAILED: Record<string, string> = { rate_limited: "Rate limit reached", unavailable: "Model unavailable", timeout: "Took too long", error: "Request failed", schema_invalid: "Unusable answer", model_mismatch: "A different model answered" };
const DAY = 86_400_000;

/** What a set of calls was charged, as the provider reported it call by call. */
export interface Observed {
  calls: number;
  /** Calls whose charge the provider reported, and their total in US dollars (null when none of them reported one). */
  reported: number;
  usd: number | null;
  /** Calls with no reported charge: their cost is not known, and it is not zero. */
  unreported: number;
}
const observed = (calls: unknown, reported: unknown, usd: unknown): Observed => {
  const n = Number(calls ?? 0);
  const r = Number(reported ?? 0);
  return { calls: n, reported: r, unreported: n - r, usd: r > 0 ? Number(usd ?? 0) : null };
};
const NOTHING: Observed = { calls: 0, reported: 0, unreported: 0, usd: null };
export const addObserved = (a: Observed, b: Observed): Observed => ({ calls: a.calls + b.calls, reported: a.reported + b.reported, unreported: a.unreported + b.unreported, usd: a.usd === null && b.usd === null ? null : (a.usd ?? 0) + (b.usd ?? 0) });

export interface ModelCost {
  modelId: string;
  week: Observed;
  month: Observed;
}

export interface ConfiguredModel {
  modelId: string;
  /**
   * Whether the model may do this work now, from the certificates that match each role's current instructions:
   * "qualified" for every part of it, harder tasks included; "routine" for every part, routine tasks only; "partly" for
   * some parts; "waiting" for none (its private test has not passed for the current instructions); "barred" when
   * recruitment got past it in testing.
   */
  state: "qualified" | "routine" | "partly" | "waiting" | "barred";
  covers: string[];
  missing: string[];
}

export interface Responsibility {
  id: string;
  title: string;
  what: string;
  /**
   * How the model is chosen. Quality-first work goes to the first configured model whenever it is qualified and
   * answers; the rest goes to the qualified model that costs least per usable answer. One kind of work can hold both.
   */
  preferred: Array<{ basis: "quality" | "cost" | "chat"; modelId: string | null; work: string[] }>;
  /** Every model configured for this work, in the owner's order. Empty for the chat, which is not privately tested. */
  configured: ConfiguredModel[];
  /** Parts of the work no configured model is qualified for now, so they wait. */
  uncovered: string[];
  /** The latest live answer that could be used, and why it was not the first choice's when it was not. */
  last: { modelId: string; servedAs: string | null; at: string; why: string[] } | null;
  /** Live answers in the last 7 days by the model that gave them, and the calls that got no usable answer. */
  week: { answers: number; failed: number; byModel: Array<{ modelId: string; answers: number; share: number; work: string[] }> };
  /** Live runs in the last 30 days where another model than the first choice (or the first one asked) did the work. */
  fallbacks: { n: number; lastAt: string | null; lines: Array<{ modelId: string; why: string[]; n: number; lastAt: string }> };
  /** What live work cost, by model. */
  cost: ModelCost[];
  /** What the private qualification tests cost, by model: never mixed into live work. */
  tests: ModelCost[];
}

type Held = Record<string, Tier | "barred" | null>;

/** For each configured model, the tier each role of the capability is certified at under its current instructions. */
async function certified(c: pg.PoolClient, capability: string, models: string[]): Promise<Map<string, Held>> {
  const out = new Map<string, Held>();
  if (!models.length) return out;
  const instructions = await currentInstructions(c, capability);
  const want = models.map((m) => ({ m, hashes: Object.fromEntries(TIERS.map((t) => [t, certHashesFor(capability, m, instructions, t)])) as Record<Tier, Record<string, string>> }));
  const rows = await all<{ cert_hash: string; valid: boolean; barred: boolean }>(c, `select cert_hash, valid, report ? 'disqualified' as barred from ov.model_certificates where cert_hash = any($1)`, [want.flatMap((w) => TIERS.flatMap((t) => Object.values(w.hashes[t])))]);
  const cert = new Map(rows.map((r) => [r.cert_hash, r]));
  for (const { m, hashes } of want) {
    const held: Held = {};
    for (const role of Object.keys(hashes.routine)) {
      const at = (t: Tier) => cert.get(hashes[t][role]!);
      held[role] = at("demanding")?.valid ? "demanding" : at("routine")?.valid ? "routine" : TIERS.some((t) => at(t)?.barred) ? "barred" : null;
    }
    out.set(m, held);
  }
  return out;
}

function stateOf(modelId: string, held: Held): ConfiguredModel {
  const roles = Object.keys(held);
  const can = roles.filter((r) => held[r] === "demanding" || held[r] === "routine");
  const state: ConfiguredModel["state"] = can.length === 0 ? (roles.some((r) => held[r] === "barred") ? "barred" : "waiting") : can.length < roles.length ? "partly" : roles.every((r) => held[r] === "demanding") ? "qualified" : "routine";
  return { modelId, state, covers: can.map(workOf), missing: roles.filter((r) => !can.includes(r)).map(workOf) };
}

interface UseRow {
  capability: string;
  role_id: string;
  model_id: string;
  purpose: "live" | "gate";
  calls7: number;
  reported7: number;
  usd7: string | null;
  usable7: number;
  failed7: number;
  calls30: number;
  reported30: number;
  usd30: string | null;
}

function costBy(rows: UseRow[]): ModelCost[] {
  const by = new Map<string, ModelCost>();
  for (const r of rows) {
    const m = by.get(r.model_id) ?? { modelId: r.model_id, week: NOTHING, month: NOTHING };
    by.set(r.model_id, { modelId: r.model_id, week: addObserved(m.week, observed(r.calls7, r.reported7, r.usd7)), month: addObserved(m.month, observed(r.calls30, r.reported30, r.usd30)) });
  }
  return [...by.values()].sort((a, b) => (b.month.usd ?? -1) - (a.month.usd ?? -1) || b.month.calls - a.month.calls);
}

/**
 * Which model does what: one entry per responsibility, the chat last. `chatModel` is the model named for Ask Overvoid
 * (the OV_CMO_MODEL setting), or nothing when the chat is off.
 */
export async function modelReport(c: pg.PoolClient, now: Date, chatModel: string | null | undefined) {
  const week = new Date(now.getTime() - 7 * DAY);
  const month = new Date(now.getTime() - 30 * DAY);
  const settings = new Map((await all<{ key: string; value: unknown }>(c, `select key, value from ov.settings where key = 'model.candidates' or key = 'model.aliases' or key like 'model.capability.%'`)).map((r) => [r.key, r.value]));
  const use = await all<UseRow>(
    c,
    `select capability, role_id, model_id, purpose,
            count(*) filter (where created_at > $2)::int as calls7, count(cost_usd) filter (where created_at > $2)::int as reported7, sum(cost_usd) filter (where created_at > $2) as usd7,
            count(*) filter (where created_at > $2 and status in ('ok', 'defects'))::int as usable7, count(*) filter (where created_at > $2 and status not in ('ok', 'defects'))::int as failed7,
            count(*)::int as calls30, count(cost_usd)::int as reported30, sum(cost_usd) as usd30
       from ov.role_runs where created_at > $1 and purpose in ('live', 'gate') group by 1, 2, 3, 4`,
    [month, week],
  );
  const last = await all<{ capability: string; model_id: string; served_model_id: string | null; created_at: Date; selection: Record<string, unknown> | null }>(
    c,
    `select distinct on (capability) capability, model_id, served_model_id, created_at, selection from ov.role_runs where purpose = 'live' and status in ('ok', 'defects') order by capability, created_at desc`,
  );
  const stoodIn = await all<{ capability: string; model_id: string; fallback_for: string | null; fallback_why: string | null; failover_from: string | null; escalated_from: string | null; n: number; at: Date }>(
    c,
    `select capability, model_id, selection->>'fallbackFor' as fallback_for, selection->>'fallbackWhy' as fallback_why, selection->>'failoverFrom' as failover_from, selection->>'escalatedFrom' as escalated_from,
            count(*)::int as n, max(created_at) as at
       from ov.role_runs
      where purpose = 'live' and created_at > $1 and (selection ? 'fallbackFor' or selection ? 'failoverFrom' or selection ? 'escalatedFrom')
      group by 1, 2, 3, 4, 5, 6 order by max(created_at) desc`,
    [month],
  );
  const failures = await all<{ model_id: string; status: string; n: number; at: Date }>(c, `select model_id, status, count(*)::int as n, max(created_at) as at from ov.role_runs where purpose = 'live' and created_at > $1 and status not in ('ok', 'defects') group by 1, 2 order by max(created_at) desc limit 20`, [week]);
  // The latest call a model answered. A call the provider refused, or one that got no answer in time, is not an answer.
  const latest = (await all<{ at: Date | null }>(c, `select max(created_at) as at from ov.role_runs where purpose = 'live' and status in ('ok', 'defects')`))[0]?.at ?? null;

  const rows: Responsibility[] = [];
  for (const t of AI_TASKS) {
    const models = configuredFrom(settings, t.id);
    const held = await certified(c, t.id, models);
    const roles = rolesOf(t.id);
    const quality = roles.filter((r) => r.prefer === "quality");
    const cost = roles.filter((r) => r.prefer !== "quality");
    const live = use.filter((r) => r.capability === t.id && r.purpose === "live");
    const answers = live.reduce((n, r) => n + r.usable7, 0);
    const byModel = [...new Set(live.filter((r) => r.usable7 > 0).map((r) => r.model_id))].map((m) => {
      const mine = live.filter((r) => r.model_id === m && r.usable7 > 0);
      const n = mine.reduce((a, r) => a + r.usable7, 0);
      return { modelId: m, answers: n, share: n / answers, work: mine.map((r) => workOf(r.role_id)) };
    });
    const l = last.find((r) => r.capability === t.id);
    const lines = new Map<string, { modelId: string; why: string[]; n: number; lastAt: string }>();
    for (const f of stoodIn.filter((r) => r.capability === t.id)) {
      const why = fallbackWords({ fallbackFor: f.fallback_for, fallbackWhy: f.fallback_why, failoverFrom: f.failover_from, escalatedFrom: f.escalated_from });
      const key = `${f.model_id}|${why.join("|")}`;
      const at = new Date(f.at).toISOString();
      const had = lines.get(key);
      lines.set(key, had ? { ...had, n: had.n + f.n, lastAt: had.lastAt > at ? had.lastAt : at } : { modelId: f.model_id, why, n: f.n, lastAt: at });
    }
    const fallbacks = [...lines.values()].sort((a, b) => (a.lastAt < b.lastAt ? 1 : -1));
    rows.push({
      ...t,
      preferred: [...(quality.length ? [{ basis: "quality" as const, modelId: models[0] ?? null, work: quality.map((r) => workOf(r.id)) }] : []), ...(cost.length ? [{ basis: "cost" as const, modelId: null, work: cost.map((r) => workOf(r.id)) }] : [])],
      configured: models.map((m) => stateOf(m, held.get(m) ?? {})),
      uncovered: roles.filter((r) => !models.some((m) => ["demanding", "routine"].includes(String(held.get(m)?.[r.id])))).map((r) => workOf(r.id)),
      last: l ? { modelId: l.model_id, servedAs: l.served_model_id && l.served_model_id !== l.model_id ? l.served_model_id : null, at: new Date(l.created_at).toISOString(), why: fallbackWords((l.selection ?? {}) as StoodIn) } : null,
      week: { answers, failed: live.reduce((n, r) => n + r.failed7, 0), byModel: byModel.sort((a, b) => b.answers - a.answers) },
      fallbacks: { n: fallbacks.reduce((n, f) => n + f.n, 0), lastAt: fallbacks[0]?.lastAt ?? null, lines: fallbacks },
      cost: costBy(live),
      tests: costBy(use.filter((r) => r.capability === t.id && r.purpose === "gate")),
    });
  }

  // The chat: its answers are charged call by call, outside the role runs.
  const chat = await all<{ model_id: string; calls7: number; reported7: number; usd7: string | null; failed7: number; calls30: number; reported30: number; usd30: string | null; at: Date }>(
    c,
    `select coalesce(model_id, 'unnamed') as model_id, count(*) filter (where at > $2)::int as calls7, count(cost_usd) filter (where at > $2)::int as reported7, sum(cost_usd) filter (where at > $2) as usd7,
            count(*) filter (where at > $2 and not ok)::int as failed7, count(*)::int as calls30, count(cost_usd)::int as reported30, sum(cost_usd) as usd30, max(at) as at
       from ov.provider_charges where kind = 'chat' and purpose = 'live' and at > $1 group by 1`,
    [month, week],
  );
  const lastChat = (await all<{ model_id: string | null; at: Date }>(c, `select model_id, at from ov.provider_charges where kind = 'chat' and purpose = 'live' and ok order by at desc limit 1`))[0];
  const chatAnswers = chat.reduce((n, r) => n + r.calls7 - r.failed7, 0);
  rows.push({
    ...CHAT_TASK,
    preferred: [{ basis: "chat", modelId: chatModel || null, work: [] }],
    configured: [],
    uncovered: [],
    last: lastChat ? { modelId: lastChat.model_id ?? "unnamed", servedAs: null, at: new Date(lastChat.at).toISOString(), why: [] } : null,
    week: { answers: chatAnswers, failed: chat.reduce((n, r) => n + r.failed7, 0), byModel: chat.filter((r) => r.calls7 - r.failed7 > 0).map((r) => ({ modelId: r.model_id, answers: r.calls7 - r.failed7, share: (r.calls7 - r.failed7) / chatAnswers, work: [] })).sort((a, b) => b.answers - a.answers) },
    fallbacks: { n: 0, lastAt: null, lines: [] },
    cost: chat.map((r) => ({ modelId: r.model_id, week: observed(r.calls7, r.reported7, r.usd7), month: observed(r.calls30, r.reported30, r.usd30) })).sort((a, b) => (b.month.usd ?? -1) - (a.month.usd ?? -1)),
    tests: [],
  });

  return {
    rows,
    /** Every model configured for any kind of work, in the owner's order. */
    configured: [...new Set(AI_TASKS.flatMap((t) => configuredFrom(settings, t.id)))],
    candidates: settings.get("model.candidates") ?? null,
    aliases: (settings.get("model.aliases") ?? null) as Record<string, unknown> | null,
    failures: failures.map((r) => ({ modelId: r.model_id, what: FAILED[r.status] ?? r.status.replace(/_/g, " "), n: r.n, at: new Date(r.at).toISOString() })),
    lastAnswer: latest ? new Date(latest).toISOString() : null,
  };
}

/**
 * The kinds of work of which some part has no qualified model now, so that part waits until a model passes its
 * private test. A model qualified for routine tasks only counts as doing the work: what waits then is the harder task.
 */
export async function workWithoutModel(c: pg.PoolClient): Promise<Array<{ id: string; parts: string[]; models: number }>> {
  const settings = new Map((await all<{ key: string; value: unknown }>(c, `select key, value from ov.settings where key = 'model.candidates' or key = 'model.aliases' or key like 'model.capability.%'`)).map((r) => [r.key, r.value]));
  const out: Array<{ id: string; parts: string[]; models: number }> = [];
  for (const t of AI_TASKS) {
    const models = configuredFrom(settings, t.id);
    const held = await certified(c, t.id, models);
    const parts = rolesOf(t.id).filter((r) => !models.some((m) => ["demanding", "routine"].includes(String(held.get(m)?.[r.id])))).map((r) => workOf(r.id));
    // `models` is how many models are chosen for this work: with none chosen there is nothing to test.
    if (parts.length) out.push({ id: t.id, parts, models: models.length });
  }
  return out;
}

export type SpendUse = "work" | "chat" | "search" | "other" | "tests";
export interface SpendLine extends ModelCost {
  /** What the calls were for: marketing work, the chat, web searches a model carried, other billed calls, or the private tests. */
  use: SpendUse;
}
const USE_ORDER: SpendUse[] = ["work", "chat", "search", "other", "tests"];

/**
 * AI cost by model for the last 7 and 30 days, from the charges the provider reported call by call: live use (marketing
 * work, the chat, web search) on its own lines, and the private qualification tests on theirs.
 */
export async function modelSpend(c: pg.PoolClient, now: Date): Promise<{ lines: SpendLine[]; live: { week: Observed; month: Observed }; tests: { week: Observed; month: Observed } }> {
  const week = new Date(now.getTime() - 7 * DAY);
  const month = new Date(now.getTime() - 30 * DAY);
  const rows = await all<{ model_id: string; use: SpendUse; calls7: number; reported7: number; usd7: string | null; calls30: number; reported30: number; usd30: string | null }>(
    c,
    `select model_id, use, sum(calls7)::int as calls7, sum(reported7)::int as reported7, sum(usd7) as usd7, sum(calls30)::int as calls30, sum(reported30)::int as reported30, sum(usd30) as usd30 from (
       select model_id, case when purpose = 'gate' then 'tests' else 'work' end as use,
              count(*) filter (where created_at > $2) as calls7, count(cost_usd) filter (where created_at > $2) as reported7, sum(cost_usd) filter (where created_at > $2) as usd7,
              count(*) as calls30, count(cost_usd) as reported30, sum(cost_usd) as usd30
         from ov.role_runs where created_at > $1 and purpose in ('live', 'gate') group by 1, 2
       union all
       select coalesce(model_id, 'unnamed'), case when purpose <> 'live' then 'tests' when kind in ('chat', 'search') then kind else 'other' end,
              count(*) filter (where at > $2), count(cost_usd) filter (where at > $2), sum(cost_usd) filter (where at > $2), count(*), count(cost_usd), sum(cost_usd)
         from ov.provider_charges where at > $1 group by 1, 2
     ) x group by 1, 2`,
    [month, week],
  );
  const lines: SpendLine[] = rows.map((r) => ({ modelId: r.model_id, use: r.use, week: observed(r.calls7, r.reported7, r.usd7), month: observed(r.calls30, r.reported30, r.usd30) }));
  const total = (list: SpendLine[], k: "week" | "month") => list.reduce((a, l) => addObserved(a, l[k]), NOTHING);
  const liveUsd = (m: string) => lines.filter((l) => l.modelId === m && l.use !== "tests").reduce((n, l) => n + (l.month.usd ?? 0), 0);
  lines.sort((a, b) => liveUsd(b.modelId) - liveUsd(a.modelId) || (a.modelId < b.modelId ? -1 : a.modelId > b.modelId ? 1 : 0) || USE_ORDER.indexOf(a.use) - USE_ORDER.indexOf(b.use));
  const live = lines.filter((l) => l.use !== "tests");
  const tests = lines.filter((l) => l.use === "tests");
  return { lines, live: { week: total(live, "week"), month: total(live, "month") }, tests: { week: total(tests, "week"), month: total(tests, "month") } };
}
