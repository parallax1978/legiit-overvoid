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

export interface CostRates {
  /** Per million tokens, in minor units, by model id. */
  models?: Record<string, { inPerMTokMinor: number; outPerMTokMinor: number } & RateSource>;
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
  const sourced = (x: unknown, where: string, fields: string[]) => {
    if (!isObj(x)) return fail(where, "must be an object");
    for (const f of fields) amount(x[f], `${where}.${f}`);
    if (typeof x.source !== "string" || !x.source.trim()) fail(where, "has no source (the pricing page or report it was read from)");
    if (typeof x.readAt !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(x.readAt) || Number.isNaN(Date.parse(x.readAt))) fail(where, "has no readAt date (YYYY-MM-DD)");
    if (x.applicability !== undefined && typeof x.applicability !== "string") fail(where, "applicability must be text");
    const extra = Object.keys(x).filter((k) => ![...fields, "source", "readAt", "applicability"].includes(k));
    if (extra.length) fail(where, `has unknown field ${extra.join(", ")}`);
    return x;
  };
  if (!isObj(v)) return fail("the record", "must be an object");
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) {
    if (k.startsWith("$")) continue;
    if (k === "workflowPerThousandEventsMinor" || k === "workflowEventsPerDurableRun" || k === "renderPerCpuHourMinor") out[k] = sourced(x, k, ["value"]);
    else if (k === "models" || k === "operations") {
      if (!isObj(x)) fail(k, "must map ids to rates");
      out[k] = Object.fromEntries(Object.entries(x as Record<string, unknown>).map(([id, r]) => [id, sourced(r, `${k}.${id}`, k === "models" ? ["inPerMTokMinor", "outPerMTokMinor"] : ["perCallMinor"])]));
    } else fail(k, "is not a known rate");
  }
  return out as CostRates;
}
