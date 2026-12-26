/**
 * Which configured model takes one task (the user's model-selection pass, items 1 to 4).
 *
 * Chris chooses the providers and models Overvoid may use (OD-25): the model.candidates setting from the deploy
 * configuration, and any model the gate recorded as a capability's choice. Overvoid chooses among them per task:
 *
 *   1. Eligible: configured for the role's capability, and holding a valid certificate for the role's current
 *      instructions, tools and validators at the task's tier or above (a demanding certificate covers routine work;
 *      a routine one never covers demanding work). A model outside the configuration is never used, certified or not.
 *   2. Ranked by expected cost per successful result: the cost of one call (the role's measured tokens per run at the
 *      model's recorded rate) divided by its measured rate of usable first answers for that tier. A model that needs
 *      repairs or repeats pays for them in this figure, so a stronger model that answers right once can rank first.
 *      The rate comes from live runs under the same certificate once they reach the learning rules' minimum sample, and
 *      from the private gate's runs before that. A model whose price is not recorded has no cost figure: it is never
 *      treated as free, and ranks after every priced model (in the owner's configured order).
 *      A priced model that has not yet run this role is costed on the role's measured tokens per run on the other
 *      models (the same prompt), labelled as such, so it is not ranked last merely for never having been asked.
 *   3. Ties, and models without a figure, keep the owner's configured order.
 *   4. Roles where quality comes before cost (RoleSpec.prefer "quality": strategy, campaigns, creative direction,
 *      copy, replies and editorial judgement; Chris, 2026-12-25, D-071) are not ranked by cost at all. The owner's
 *      configured order for the capability is the order of preference: the first listed model that is qualified for
 *      the task takes it, however much cheaper a later one is. A later model takes the work only when the preferred
 *      one is not qualified for it or did not answer (a failover), and the run record says so. A cheaper model that
 *      passes the same gate never displaces the preferred one, and no model is asked again because an answer was a
 *      refusal, a block or a failed check (harness.ts).
 *
 * Nothing here is written: each task reads the same records and decides for itself, so two jobs running at once can
 * use different models for the same capability, and nothing a task decides overwrites a shared setting.
 */
import { createHash } from "node:crypto";
import type pg from "pg";
import { canonicalJson } from "../core/canonical";
import { modelCallMinor, type CostRates } from "../core/cost-rates";
import { all, one } from "../db/pool";
import { GATE_REVISION } from "../gate/revision";
import { TIERS, tierCovers, type Tier } from "./difficulty";
import type { RoleSpec } from "./specs";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export interface CandidateView {
  modelId: string;
  /** Position in the owner's configured list (0 first). */
  configuredRank: number;
  /** The highest tier this model holds a valid certificate for, for this role now; null when none. */
  certifiedFor: Tier | null;
  /** The certificate this task runs under: the lowest certified tier that covers it. */
  certHash: string | null;
  price: { inPerMTokMinor: number; outPerMTokMinor: number; source: string } | null;
  /**
   * Tokens per run of this role: measured on this model, or, before its first run of the role, the role's measured
   * average across the configured models (the prompt is the same; labelled "role"). Null when the role has never run.
   */
  tokens: { input: number; output: number; runs: number; basis: "model" | "role" } | null;
  /** Usable first answers for this tier: live once the minimum sample is reached, the private gate before that. */
  success: { rate: number; runs: number; source: "live" | "gate" | "none" };
  /** Expected minor units per usable answer; null when the price or the token measurement is unknown. */
  expectedCostPerSuccessMinor: number | null;
}

export interface Selection {
  tier: Tier;
  ranked: CandidateView[];
  /** Configured models that cannot take this task, and why (shown in the run record and the dashboard). */
  excluded: Array<{ modelId: string; why: string }>;
  /** "quality": ranked in the owner's order of preference; "cost": by expected cost per usable answer. */
  basis: "quality" | "cost";
  /** The owner's first choice for the capability: the first model in the configured list. Null when none is configured. */
  preferred: string | null;
}

export function certHashFor(input: { capability: string; modelId: string; instructionsHash: string; toolsHash: string; validatorsHash: string; tier: Tier }): string {
  return sha(canonicalJson({ ...input, gateRevision: GATE_REVISION[input.capability] ?? "" }));
}

/**
 * The models the owner's configuration lets a capability use, in the configured order: the model.candidates list
 * (one list for every capability, or a map by capability with a default). When a list names models, it is the whole
 * authorization: a model removed from it is not used, whatever choice was recorded for it before. An installation
 * configured before the list existed, with only a recorded model choice for the capability, keeps using that model.
 */
export function configuredFrom(settings: ReadonlyMap<string, unknown>, capability: string): string[] {
  const configured = settings.get("model.candidates") as string[] | Record<string, string[]> | undefined;
  const raw = Array.isArray(configured) ? configured : (configured?.[capability] ?? configured?.default ?? []);
  const listed = (Array.isArray(raw) ? raw : []).filter((m): m is string => typeof m === "string" && m.trim().length > 0);
  const choice = settings.get(`model.capability.${capability}`) as { modelId?: string } | undefined;
  return [...new Set(listed.length ? listed : choice?.modelId ? [choice.modelId] : [])];
}

export async function configuredModels(c: pg.PoolClient, capability: string): Promise<string[]> {
  const rows = await all(c, `select key, value from ov.settings where key = 'model.candidates' or key = $1`, [`model.capability.${capability}`]);
  return configuredFrom(new Map(rows.map((r) => [String(r.key), r.value])), capability);
}

export interface TokenRuns {
  modelId: string;
  /** Live work, against the gate's (or an evaluation's) runs, where every model answers the same cases. */
  live: boolean;
  input: number;
  output: number;
  runs: number;
}

/**
 * Tokens one task of a role takes on each model, compared like for like. How long a task's prompt is belongs to the
 * task: live prompts can be many times the length of a gate case, and only the models that served live work have run
 * them. Averaging a model's gate and live runs would make whichever model does the work look dearer than the ones that
 * have never seen such a task. So the models are compared on the cases they all ran, and the size live work has on the
 * models that did it (against their own gate runs) applies to every model alike.
 */
export function expectedTokens(rows: readonly TokenRuns[]): Map<string, { input: number; output: number; runs: number; basis: "model" }> {
  const of = (live: boolean) => new Map(rows.filter((r) => r.live === live && r.runs > 0).map((r) => [r.modelId, r]));
  const cases = of(false);
  const live = of(true);
  const both = [...live.values()].flatMap((l) => {
    const g = cases.get(l.modelId);
    return g && g.input > 0 && g.output > 0 ? [{ runs: l.runs, input: l.input / g.input, output: l.output / g.output }] : [];
  });
  const n = both.reduce((a, b) => a + b.runs, 0);
  const scale = (k: "input" | "output") => (n ? both.reduce((a, b) => a + b[k] * b.runs, 0) / n : 1);
  const size = { input: scale("input"), output: scale("output") };
  return new Map(
    [...new Set(rows.map((r) => r.modelId))].flatMap((m) => {
      const g = cases.get(m);
      const l = live.get(m);
      const runs = (g?.runs ?? 0) + (l?.runs ?? 0);
      if (g) return [[m, { input: g.input * size.input, output: g.output * size.output, runs, basis: "model" as const }] as const];
      return l ? [[m, { input: l.input, output: l.output, runs, basis: "model" as const }] as const] : [];
    }),
  );
}

export interface SelectInput {
  spec: RoleSpec;
  instructionsHash: string;
  toolsHash: string;
  validatorsHash: string;
  tier: Tier;
  /** Models already tried for this task (a failover never calls the same model twice). */
  exclude?: readonly string[];
  /** Evaluation baselines only: consider this one configured model and no other. */
  pin?: string;
  /**
   * A private draft only (work that is never sent): a listed model takes the task whether or not it holds a
   * certificate for it, in the owner's order where the role prefers quality. Its record says it held none (D-094).
   */
  draft?: boolean;
  /** learning.min_sample: live runs needed before they replace the gate's measurement. */
  minSample: number;
}

export async function selectModel(c: pg.PoolClient, s: SelectInput): Promise<Selection> {
  const cap = s.spec.capability;
  const configured = await configuredModels(c, cap);
  const excluded: Selection["excluded"] = [];
  const basis: Selection["basis"] = s.spec.prefer === "quality" ? "quality" : "cost";
  const preferred = configured[0] ?? null;
  if (s.pin && !configured.includes(s.pin)) excluded.push({ modelId: s.pin, why: "not in the configured models for this capability" });
  const models = s.pin ? configured.filter((m) => m === s.pin) : configured;
  const hashes = new Map<string, Record<Tier, string>>();
  for (const m of models) hashes.set(m, Object.fromEntries(TIERS.map((t) => [t, certHashFor({ capability: cap, modelId: m, instructionsHash: s.instructionsHash, toolsHash: s.toolsHash, validatorsHash: s.validatorsHash, tier: t })])) as Record<Tier, string>);
  const allHashes = [...hashes.values()].flatMap((h) => Object.values(h));
  const valid = new Set(allHashes.length ? (await all(c, `select cert_hash from ov.model_certificates where valid and cert_hash = any($1)`, [allHashes])).map((r) => String(r.cert_hash)) : []);
  const rates = ((await one(c, `select value from ov.settings where key = 'cost.rates'`))?.value ?? {}) as CostRates;
  const eligible: Array<{ modelId: string; rank: number; held: Tier | null; certHash: string }> = [];
  models.forEach((m, rank) => {
    const h = hashes.get(m)!;
    const held = valid.has(h.demanding) ? "demanding" : valid.has(h.routine) ? "routine" : null;
    if (s.exclude?.includes(m)) return void excluded.push({ modelId: m, why: "already tried for this task" });
    const covers = !!held && tierCovers(held, s.tier);
    if (!covers && !s.draft) return void excluded.push({ modelId: m, why: held ? `certified for routine work only; this task is ${s.tier}` : "no valid certificate for this role's current instructions" });
    // The task runs under the lowest certificate that covers it, so its record names the evidence that qualified it.
    // A private draft written without one is recorded under the certificate this configuration would need.
    const certHash = covers ? (s.tier === "routine" && valid.has(h.routine) ? h.routine : h.demanding) : h[s.tier];
    eligible.push({ modelId: m, rank, held: covers ? held : null, certHash });
  });
  if (!eligible.length) return { tier: s.tier, ranked: [], excluded, basis, preferred };

  const ids = eligible.map((e) => e.modelId);
  const tokens = expectedTokens(
    (await all(
      c,
      `select model_id, live, avg(input_tokens)::float8 as inp, avg(output_tokens)::float8 as outp, count(*)::int as n from (
         select model_id, purpose = 'live' as live, input_tokens, output_tokens, row_number() over (partition by model_id, purpose = 'live' order by created_at desc) as k
           from ov.role_runs where role_id = $1 and model_id = any($2) and input_tokens is not null and output_tokens is not null) r
        where k <= 200 group by model_id, live`,
      [s.spec.id, ids],
    )).map((r) => ({ modelId: String(r.model_id), live: r.live === true, input: Number(r.inp), output: Number(r.outp), runs: Number(r.n) })),
  );
  // Before a model's first run of this role its cost per call is estimated from the role's own runs on the other
  // models, so a priced model is not ranked last merely for never having been asked (its success rate still counts).
  const measured = [...tokens.values()];
  const roleAverage = measured.length
    ? { input: measured.reduce((a, t) => a + t.input * t.runs, 0) / measured.reduce((a, t) => a + t.runs, 0), output: measured.reduce((a, t) => a + t.output * t.runs, 0) / measured.reduce((a, t) => a + t.runs, 0), runs: measured.reduce((a, t) => a + t.runs, 0), basis: "role" as const }
    : null;
  // Usable answers under the exact certificate: live runs at this tier, and the gate's runs of this configuration.
  // Availability faults (timeouts, rate limits, provider errors) are not the model's answers and are left out.
  const outcomes = await all(
    c,
    `select cert_hash, purpose, count(*) filter (where status = 'ok')::int as ok, count(*)::int as n from ov.role_runs
      where role_id = $1 and cert_hash = any($2) and status in ('ok', 'defects', 'schema_invalid', 'model_mismatch') and (purpose = 'gate' or tier = $3)
      group by cert_hash, purpose`,
    [s.spec.id, [...new Set(eligible.flatMap((e) => Object.values(hashes.get(e.modelId)!)))], s.tier],
  );
  const ranked: CandidateView[] = eligible.map((e) => {
    const h = hashes.get(e.modelId)!;
    const live = outcomes.find((o) => o.purpose === "live" && o.cert_hash === e.certHash);
    // The gate's runs for the tiers that cover this task (a demanding task reads only the demanding configuration).
    const gateRows = outcomes.filter((o) => o.purpose === "gate" && (o.cert_hash === h.demanding || (s.tier === "routine" && o.cert_hash === h.routine)));
    const gate = gateRows.reduce((a, o) => ({ ok: a.ok + Number(o.ok), n: a.n + Number(o.n) }), { ok: 0, n: 0 });
    const success: CandidateView["success"] =
      live && Number(live.n) >= s.minSample ? { rate: (Number(live.ok) + 1) / (Number(live.n) + 2), runs: Number(live.n), source: "live" } : gate.n ? { rate: (gate.ok + 1) / (gate.n + 2), runs: gate.n, source: "gate" } : { rate: 0.5, runs: 0, source: "none" };
    const r = rates.models?.[e.modelId];
    const price = r ? { inPerMTokMinor: r.inPerMTokMinor, outPerMTokMinor: r.outPerMTokMinor, source: r.source } : null;
    const tk = tokens.get(e.modelId) ?? roleAverage;
    const perCall = r && tk ? modelCallMinor(r, tk.input, tk.output) : null;
    return { modelId: e.modelId, configuredRank: e.rank, certifiedFor: e.held, certHash: e.certHash, price, tokens: tk, success, expectedCostPerSuccessMinor: perCall === null ? null : perCall / success.rate };
  });
  ranked.sort((a, b) => {
    // Quality before cost: the owner's order of preference decides, and the cost figures are kept for the record only.
    if (basis === "quality") return a.configuredRank - b.configuredRank;
    const ka = a.expectedCostPerSuccessMinor;
    const kb = b.expectedCostPerSuccessMinor;
    if (ka !== null && kb !== null && ka !== kb) return ka - kb;
    if ((ka === null) !== (kb === null)) return ka === null ? 1 : -1;
    return a.configuredRank - b.configuredRank;
  });
  return { tier: s.tier, ranked, excluded, basis, preferred };
}

/**
 * For a quality-first role: why the model taking the task is not the owner's first choice. Null when it is the first
 * choice, and for cost-ranked roles (where no model is preferred).
 */
export function fallbackWhy(sel: Selection, chosen: CandidateView): string | null {
  if (sel.basis !== "quality" || !sel.preferred || chosen.modelId === sel.preferred) return null;
  return sel.excluded.find((x) => x.modelId === sel.preferred)?.why ?? "it is not qualified for this task";
}

/** One line for the run record and the dashboard: why this model, and what else was considered. */
export function selectionReason(sel: Selection, chosen: CandidateView): string {
  const cost = chosen.expectedCostPerSuccessMinor === null ? (chosen.price ? "cost per usable answer not yet measured" : "price not recorded: cost unknown") : `${(chosen.expectedCostPerSuccessMinor / 100).toFixed(4)} USD expected per usable answer${chosen.tokens?.basis === "role" ? " (tokens estimated from this role's runs on other models)" : ""}`;
  const others = sel.ranked.filter((x) => x.modelId !== chosen.modelId).length;
  const held = chosen.certifiedFor ? `certified for ${chosen.certifiedFor}` : "writing a private draft without a certificate for this work";
  if (sel.basis === "quality") {
    const why = fallbackWhy(sel, chosen);
    const place = why ? `fallback for ${sel.preferred} (${why})` : "the preferred model for this work (quality before cost)";
    return `${sel.tier} task; ${chosen.modelId} ${held}; ${place}; ${cost}${others ? `; ${others} qualified fallback(s) after it` : "; no qualified fallback"}`;
  }
  return `${sel.tier} task; ${chosen.modelId} ${held}; ${cost} (success ${Math.round(chosen.success.rate * 100)}% from ${chosen.success.source}, n=${chosen.success.runs})${others ? `; ${others} other qualified model(s) ranked after it` : "; the only qualified model"}`;
}
