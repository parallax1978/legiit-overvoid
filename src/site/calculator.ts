/**
 * Buyer SEO outsourcing cost calculator (family 07). Pure: no I/O, no clock, no randomness.
 *
 * What it computes. The buyer says which SEO services they want, how many of each and how often, over how many
 * months they plan. For each line:
 *
 *   occurrences = 1 (once) | months (monthly) | ceil(months / 3) (quarterly) | ceil(months / 12) (yearly)
 *   subtotal    = unit price × quantity × occurrences
 *   total       = sum of the subtotals of every priced line
 *
 * Unit prices come only from verified Legiit catalogue data recorded in the directory (a `price:seo:*` fact with its
 * source URL and read date), copied into the page version when the page is planned, so a reviewer and a buyer see the
 * exact price, source and date. A line with no verified price asks the buyer for the quote they were given; until it
 * is entered the line has no subtotal and the total says it is incomplete. No benchmark, average or typical price is
 * ever used.
 *
 * Money is integer minor units (cents for USD) throughout; a quote the buyer types is rounded half up to the minor
 * unit once, on input. Nothing else rounds, so the total is exactly the sum of the line subtotals.
 */

export const FREQUENCIES = ["once", "monthly", "quarterly", "yearly"] as const;
export type Frequency = (typeof FREQUENCIES)[number];

export const CALCULATOR_ID = "seo_outsourcing_cost";
/** Bounds on what the form accepts (input validation, not business choices). */
export const BOUNDS = { quantity: 10_000, months: 120, unitMinor: 1_000_000_000, services: 30, customRows: 5, label: 80 } as const;

export interface PricedService {
  id: string; // [a-z0-9_]+, used in form field names
  label: string;
  unit: string; // what one unit is, as the catalogue states it ("per article", "per audit")
  unitMinor: number; // verified unit price in minor units
  factKey: string; // the directory fact it came from
  source: { url: string; readAt: string };
}

export interface CalculatorSpec {
  v: 1;
  id: typeof CALCULATOR_ID;
  /** ISO 4217 currency of the verified prices; null when no service has a verified price (quotes are plain amounts). */
  currency: string | null;
  minorDigits: number;
  services: PricedService[];
  /** Rows where the buyer names a service and enters the quote they were given. */
  customRows: number;
}

export interface LineInput {
  serviceId: string | null; // a priced service, or null for a buyer-named service
  label?: string;
  quantity: number;
  frequency: Frequency;
  quoteMinor?: number | null; // the buyer's own quote per unit, for a line with no verified price
}

export interface CalculatorInput {
  months: number;
  lines: LineInput[];
}

export interface LineResult {
  serviceId: string | null;
  label: string;
  quantity: number;
  frequency: Frequency;
  occurrences: number;
  unitMinor: number | null;
  priceSource: "catalogue" | "buyer_quote" | null;
  subtotalMinor: number | null;
  needsQuote: boolean;
}

export interface CalculatorResult {
  months: number;
  lines: LineResult[];
  totalMinor: number;
  /** Every line with a quantity has a price. */
  complete: boolean;
  currency: string | null;
  minorDigits: number;
}

export function occurrences(f: Frequency, months: number): number {
  switch (f) {
    case "once":
      return 1;
    case "monthly":
      return months;
    case "quarterly":
      return Math.ceil(months / 3);
    case "yearly":
      return Math.ceil(months / 12);
  }
}

const isInt = (n: unknown, min: number, max: number): n is number => typeof n === "number" && Number.isInteger(n) && n >= min && n <= max;

export function compute(spec: CalculatorSpec, input: CalculatorInput): CalculatorResult {
  if (!isInt(input.months, 1, BOUNDS.months)) throw new RangeError(`months must be a whole number from 1 to ${BOUNDS.months}`);
  const lines: LineResult[] = [];
  for (const l of input.lines) {
    if (!isInt(l.quantity, 0, BOUNDS.quantity)) throw new RangeError(`quantity must be a whole number from 0 to ${BOUNDS.quantity}`);
    if (!(FREQUENCIES as readonly string[]).includes(l.frequency)) throw new RangeError(`frequency must be one of ${FREQUENCIES.join(", ")}`);
    if (l.quantity === 0) continue;
    const svc = l.serviceId ? spec.services.find((s) => s.id === l.serviceId) : undefined;
    if (l.serviceId && !svc) throw new RangeError(`unknown service ${l.serviceId}`);
    const quote = l.quoteMinor ?? null;
    if (quote !== null && !isInt(quote, 0, BOUNDS.unitMinor)) throw new RangeError("a quote must be a non-negative amount");
    const unitMinor = svc ? svc.unitMinor : quote;
    const n = occurrences(l.frequency, input.months);
    lines.push({
      serviceId: svc?.id ?? null,
      label: svc ? svc.label : (l.label ?? "").trim().slice(0, BOUNDS.label) || "Other SEO service",
      quantity: l.quantity,
      frequency: l.frequency,
      occurrences: n,
      unitMinor,
      priceSource: svc ? "catalogue" : quote !== null ? "buyer_quote" : null,
      subtotalMinor: unitMinor === null ? null : unitMinor * l.quantity * n,
      needsQuote: unitMinor === null,
    });
  }
  // Exact integer arithmetic only: a total past the largest exactly representable amount is refused, never rounded.
  const totalMinor = lines.reduce((a, l) => {
    const t = a + (l.subtotalMinor ?? 0);
    if (!Number.isSafeInteger(t)) throw new RangeError("the total is too large to compute exactly; reduce quantities or months");
    return t;
  }, 0);
  return { months: input.months, lines, totalMinor, complete: lines.every((l) => !l.needsQuote), currency: spec.currency, minorDigits: spec.minorDigits };
}

/**
 * A typed amount ("1,250.5", "$99", "12.345") to minor units, rounded half up to the minor unit. Null when it is not a
 * non-negative amount.
 */
export function parseAmount(s: string, minorDigits: number): number | null {
  const t = s.trim().replace(/^[^\d.-]+/, "").replace(/,/g, ""); // a leading minus stays, so a negative amount is refused
  if (!/^\d+(?:\.\d+)?$/.test(t) || t.length > 20) return null;
  const [whole, frac = ""] = t.split(".") as [string, string?];
  const keep = (frac ?? "").padEnd(minorDigits + 1, "0");
  let minor = Number(whole) * 10 ** minorDigits + Number(keep.slice(0, minorDigits) || "0");
  if (Number(keep[minorDigits] ?? "0") >= 5) minor += 1; // half up, on the first dropped digit
  return Number.isSafeInteger(minor) && minor <= BOUNDS.unitMinor ? minor : null;
}

/** Minor units as an amount with its currency (or a plain amount when the currency is unknown). */
export function formatMinor(minor: number, currency: string | null, minorDigits: number, locale = "en"): string {
  const major = minor / 10 ** minorDigits;
  if (currency) return new Intl.NumberFormat(locale, { style: "currency", currency, minimumFractionDigits: minorDigits, maximumFractionDigits: minorDigits }).format(major);
  return new Intl.NumberFormat(locale, { minimumFractionDigits: minorDigits, maximumFractionDigits: minorDigits }).format(major);
}

/** Minor-unit digits of an ISO 4217 currency, from the runtime's currency data. */
export function minorDigitsOf(currency: string): number | null {
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------------------------------------
// The spec from verified directory facts

/** Legiit's own tools page needs a sign-in, so no page links it (as a destination or as a price source). */
export const isLoginGatedToolsUrl = (u: string): boolean => /^https?:\/\/(?:www\.)?legiit\.com\/tools(?:[/?#]|$)/i.test(u);

export interface PriceFact {
  key: string; // price:seo:<service>
  value: { label?: unknown; unit?: unknown; amount?: unknown; currency?: unknown };
  sources: Array<{ url?: unknown; readAt?: unknown }>;
}

/**
 * Priced services from verified `price:seo:<service>` facts. A fact without a label, a unit, a non-negative amount,
 * a currency or a source with URL and read date is left out (its service is then priced by the buyer's quote). Only
 * one currency is used: the one most of the usable facts share.
 */
export function specFromFacts(facts: PriceFact[], customRows = 3): CalculatorSpec {
  const usable: Array<PricedService & { currency: string; digits: number }> = [];
  for (const f of [...facts].sort((a, b) => a.key.localeCompare(b.key))) {
    const m = /^price:seo:([a-z0-9_]{1,40})$/.exec(f.key);
    const v = f.value ?? {};
    const src = (f.sources ?? []).find((s) => typeof s?.url === "string" && s.url.startsWith("https://") && !isLoginGatedToolsUrl(s.url) && typeof s.readAt === "string" && /^\d{4}-\d{2}-\d{2}/.test(s.readAt));
    const currency = typeof v.currency === "string" ? v.currency.toUpperCase() : null;
    const digits = currency ? minorDigitsOf(currency) : null;
    if (!m || !src || typeof v.label !== "string" || !v.label.trim() || typeof v.unit !== "string" || !v.unit.trim() || typeof v.amount !== "number" || !(v.amount >= 0) || !currency || digits === null) continue;
    const unitMinor = Math.round(v.amount * 10 ** digits);
    if (!Number.isSafeInteger(unitMinor) || unitMinor > BOUNDS.unitMinor) continue;
    usable.push({ id: m[1]!, label: v.label.trim().slice(0, BOUNDS.label), unit: v.unit.trim().slice(0, BOUNDS.label), unitMinor, factKey: f.key, source: { url: String(src.url), readAt: String(src.readAt).slice(0, 10) }, currency, digits });
  }
  const counts = new Map<string, number>();
  for (const u of usable) counts.set(u.currency, (counts.get(u.currency) ?? 0) + 1);
  const currency = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? null;
  const chosen = usable.filter((u) => u.currency === currency).slice(0, BOUNDS.services);
  return {
    v: 1,
    id: CALCULATOR_ID,
    currency,
    minorDigits: chosen[0]?.digits ?? 2,
    services: chosen.map(({ currency: _c, digits: _d, ...s }) => s),
    customRows: Math.max(1, Math.min(BOUNDS.customRows, customRows)),
  };
}

export function validateCalculatorSpec(t: unknown): { ok: true } | { ok: false; errors: string[] } {
  const e: string[] = [];
  if (!t || typeof t !== "object" || Array.isArray(t)) return { ok: false, errors: ["a tool page needs its calculator"] };
  const s = t as Record<string, any>;
  for (const k of Object.keys(s)) if (!["v", "id", "currency", "minorDigits", "services", "customRows"].includes(k)) e.push(`${k} is not part of the calculator`);
  if (s.v !== 1 || s.id !== CALCULATOR_ID) e.push(`the calculator must be ${CALCULATOR_ID} v1`);
  if (s.currency !== null && (typeof s.currency !== "string" || minorDigitsOf(s.currency) === null)) e.push("currency must be null or an ISO 4217 code");
  if (!isInt(s.minorDigits, 0, 4) || (typeof s.currency === "string" && minorDigitsOf(s.currency) !== s.minorDigits)) e.push("minorDigits must match the currency");
  if (!isInt(s.customRows, 1, BOUNDS.customRows)) e.push(`customRows must be 1-${BOUNDS.customRows}`);
  if (!Array.isArray(s.services) || s.services.length > BOUNDS.services) e.push(`services must be a list of at most ${BOUNDS.services}`);
  else {
    if (s.services.length && s.currency === null) e.push("priced services need a currency");
    const ids = new Set<string>();
    s.services.forEach((x: any, i: number) => {
      const ok =
        x && typeof x === "object" && /^[a-z0-9_]{1,40}$/.test(x.id) && !ids.has(x.id) && typeof x.label === "string" && x.label.trim() && x.label.length <= BOUNDS.label &&
        typeof x.unit === "string" && x.unit.trim() && x.unit.length <= BOUNDS.label && isInt(x.unitMinor, 0, BOUNDS.unitMinor) && typeof x.factKey === "string" && x.factKey.startsWith("price:seo:") &&
        x.source && typeof x.source.url === "string" && x.source.url.startsWith("https://") && !isLoginGatedToolsUrl(x.source.url) && typeof x.source.readAt === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x.source.readAt) &&
        Object.keys(x).every((k) => ["id", "label", "unit", "unitMinor", "factKey", "source"].includes(k));
      if (!ok) e.push(`services[${i}] needs an id, label, unit, verified unit price, fact key and a source with URL and read date`);
      if (x?.id) ids.add(x.id);
    });
  }
  return e.length ? { ok: false, errors: e } : { ok: true };
}

/**
 * The buyer's inputs from the form's query string. Field names: m (months); q_<id> and f_<id> for priced services;
 * cN_label, cN_q, cN_f, cN_price for buyer-named rows (N from 1). Returns null when the form was not submitted
 * (no months), and the problems a buyer can fix otherwise.
 */
export function inputFromQuery(spec: CalculatorSpec, q: URLSearchParams): { input: CalculatorInput; problems: string[] } | null {
  const mRaw = q.get("m");
  if (mRaw === null) return null;
  const problems: string[] = [];
  const int = (raw: string | null, max: number, what: string): number => {
    if (raw === null || raw.trim() === "") return 0;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0 || n > max) {
      problems.push(`${what} must be a whole number from 0 to ${max}`);
      return 0;
    }
    return n;
  };
  const freq = (raw: string | null): Frequency => ((FREQUENCIES as readonly string[]).includes(raw ?? "") ? (raw as Frequency) : "once");
  let months = int(mRaw, BOUNDS.months, "Months");
  if (months < 1) {
    if (!problems.length) problems.push(`Months must be a whole number from 1 to ${BOUNDS.months}`);
    months = 1;
  }
  const lines: LineInput[] = [];
  for (const s of spec.services) lines.push({ serviceId: s.id, quantity: int(q.get(`q_${s.id}`), BOUNDS.quantity, `How many: ${s.label}`), frequency: freq(q.get(`f_${s.id}`)) });
  for (let n = 1; n <= spec.customRows; n++) {
    const label = (q.get(`c${n}_label`) ?? "").trim().slice(0, BOUNDS.label);
    const quantity = int(q.get(`c${n}_q`), BOUNDS.quantity, `How many: row ${n}`);
    const priceRaw = (q.get(`c${n}_price`) ?? "").trim();
    let quoteMinor: number | null = null;
    if (priceRaw) {
      quoteMinor = parseAmount(priceRaw, spec.minorDigits);
      if (quoteMinor === null) problems.push(`Quote for row ${n} must be an amount such as 120 or 99.50`);
    }
    if (quantity > 0 || label || priceRaw) lines.push({ serviceId: null, label, quantity, frequency: freq(q.get(`c${n}_f`)), quoteMinor });
  }
  return { input: { months, lines }, problems };
}
