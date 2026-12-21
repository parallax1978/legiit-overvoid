/**
 * Provider rates for the cost report (OD-26: costs are calculated from actual choices, rates and workload evidence,
 * with estimates and unknowns labelled). Rates live in config/cost-rates.json with the page each was read from and the
 * date, and the deploy installs them as the cost.rates setting. A usage line whose rate is missing reads unknown.
 */
/** One provider rate as read from its own pricing page: where, when, and what it applies to (a region, a plan). */
export interface RateSource {
  source: string;
  readAt: string;
  applicability?: string;
}

/**
 * A model's price per million tokens, in minor units. Some providers charge more for a request whose input passes a
 * context length: `longContext` holds that tier, and a call whose input reaches `fromInputTokens` is priced at it in
 * full (input and output), the higher of the two ways a tier can be read when the provider does not say which.
 */
export type ModelRate = {
  inPerMTokMinor: number;
  outPerMTokMinor: number;
  longContext?: { fromInputTokens: number; inPerMTokMinor: number; outPerMTokMinor: number };
} & RateSource;

export interface CostRates {
  /** Per million tokens, in minor units, by model id. */
  models?: Record<string, ModelRate>;
  workflowPerThousandEventsMinor?: { value: number } & RateSource;
  /** Billed workflow events per durable job run, as measured from the host's own usage report (events divided by runs
   *  over a stated period). A durable run cannot count its own events: the runtime writes some after the step returns. */
  workflowEventsPerDurableRun?: { value: number } & RateSource;
  renderPerCpuHourMinor?: { value: number } & RateSource;
  /** Per provider operation call (for example a post or a read), in minor units. */
  operations?: Record<string, { perCallMinor: number } & RateSource>;
}

/**
 * Check a rates record before it is installed (config/cost-rates.json, through the deploy). Every rate carries the
 * page it was read from and the date it was read (OD-20, OD-26): a number without its source is refused, never
 * installed. Amounts are USD minor units and may be fractional (a rate of $0.128 is 12.8); the computed amount is
 * rounded. Keys starting with "$" are comments.
 */
export function parseCostRates(v: unknown): CostRates {
  const fail = (where: string, why: string): never => {
    throw new Error(`cost rates: ${where} ${why}`);
  };
  const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
  const amount = (x: unknown, where: string) => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : fail(where, "must be a number of minor units, zero or more"));
  const sourced = (x: unknown, where: string, fields: string[], optional: string[] = []) => {
    if (!isObj(x)) return fail(where, "must be an object");
    for (const f of fields) amount(x[f], `${where}.${f}`);
    if (typeof x.source !== "string" || !x.source.trim()) fail(where, "has no source (the pricing page or report it was read from)");
    if (typeof x.readAt !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(x.readAt) || Number.isNaN(Date.parse(x.readAt))) fail(where, "has no readAt date (YYYY-MM-DD)");
    if (x.applicability !== undefined && typeof x.applicability !== "string") fail(where, "applicability must be text");
    const extra = Object.keys(x).filter((k) => ![...fields, ...optional, "source", "readAt", "applicability"].includes(k));
    if (extra.length) fail(where, `has unknown field ${extra.join(", ")}`);
    return x;
  };
  // A long-context tier names where it starts (input tokens per request) and its own two rates; nothing else.
  const model = (x: unknown, where: string) => {
    const r = sourced(x, where, ["inPerMTokMinor", "outPerMTokMinor"], ["longContext"]);
    const lc = r.longContext;
    if (lc === undefined) return r;
    const at = `${where}.longContext`;
    if (!isObj(lc)) return fail(at, "must be an object");
    if (typeof lc.fromInputTokens !== "number" || !Number.isInteger(lc.fromInputTokens) || lc.fromInputTokens < 1) fail(`${at}.fromInputTokens`, "must be a whole number of input tokens, 1 or more");
    amount(lc.inPerMTokMinor, `${at}.inPerMTokMinor`);
    amount(lc.outPerMTokMinor, `${at}.outPerMTokMinor`);
    const extra = Object.keys(lc).filter((k) => !["fromInputTokens", "inPerMTokMinor", "outPerMTokMinor"].includes(k));
    if (extra.length) fail(at, `has unknown field ${extra.join(", ")}`);
    return r;
  };
  if (!isObj(v)) return fail("the record", "must be an object");
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) {
    if (k.startsWith("$")) continue;
    if (k === "workflowPerThousandEventsMinor" || k === "workflowEventsPerDurableRun" || k === "renderPerCpuHourMinor") out[k] = sourced(x, k, ["value"]);
    else if (k === "models" || k === "operations") {
      if (!isObj(x)) fail(k, "must map ids to rates");
      out[k] = Object.fromEntries(Object.entries(x as Record<string, unknown>).map(([id, r]) => [id, k === "models" ? model(r, `${k}.${id}`) : sourced(r, `${k}.${id}`, ["perCallMinor"])]));
    } else fail(k, "is not a known rate");
  }
  return out as CostRates;
}

/** The price of one model call, in minor units (unrounded): the long-context tier when the call's input reaches it. */
export function modelCallMinor(r: ModelRate, inputTokens: number, outputTokens: number): number {
  const t = r.longContext && inputTokens >= r.longContext.fromInputTokens ? r.longContext : r;
  return (inputTokens / 1e6) * t.inPerMTokMinor + (outputTokens / 1e6) * t.outPerMTokMinor;
}

/**
 * The price of many calls to one model, in minor units (unrounded), from their token totals and the share of those
 * totals that came from calls at or past the long-context tier (`long*`, zero when there is no tier).
 */
export function modelUsageMinor(r: ModelRate, u: { inputTokens: number; outputTokens: number; longInputTokens?: number; longOutputTokens?: number }): number {
  const li = r.longContext ? (u.longInputTokens ?? 0) : 0;
  const lo = r.longContext ? (u.longOutputTokens ?? 0) : 0;
  const base = ((u.inputTokens - li) / 1e6) * r.inPerMTokMinor + ((u.outputTokens - lo) / 1e6) * r.outPerMTokMinor;
  return r.longContext ? base + (li / 1e6) * r.longContext.inPerMTokMinor + (lo / 1e6) * r.longContext.outPerMTokMinor : base;
}

/**
 * Where each model's long-context tier starts, as one JSON parameter for a usage query: `sum(input_tokens) filter
 * (where input_tokens >= ($n::jsonb->>model_id)::bigint)` sums the calls past it (a model with no tier matches none).
 */
export function longContextStarts(rates: CostRates): Record<string, number> {
  return Object.fromEntries(Object.entries(rates.models ?? {}).flatMap(([id, r]) => (r.longContext ? [[id, r.longContext.fromInputTokens]] : [])));
}
