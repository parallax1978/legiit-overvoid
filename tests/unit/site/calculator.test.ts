import { describe, expect, it } from "vitest";
import { BOUNDS, compute, FREQUENCIES, formatMinor, inputFromQuery, occurrences, parseAmount, specFromFacts, validateCalculatorSpec, type CalculatorInput, type CalculatorSpec, type Frequency, type PriceFact } from "@/site/calculator";

const src = { url: "https://legiit.com/categories/seo", readAt: "2026-12-19" };
const facts: PriceFact[] = [
  { key: "price:seo:link_building", value: { label: "Link building", unit: "per link", amount: 25, currency: "USD" }, sources: [src] },
  { key: "price:seo:seo_audit", value: { label: "SEO audit", unit: "per audit", amount: 149.99, currency: "usd" }, sources: [src] },
  { key: "price:seo:articles", value: { label: "SEO article", unit: "per article", amount: 40.5, currency: "USD" }, sources: [src] },
];
const spec: CalculatorSpec = specFromFacts(facts);

/** Deterministic PRNG (mulberry32): property checks are reproducible, no flaky randomness. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = <T>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;

function randomInput(r: () => number): CalculatorInput {
  const lines = spec.services.map((s) => ({ serviceId: s.id, quantity: Math.floor(r() * 50), frequency: pick(r, FREQUENCIES) }));
  const custom = Array.from({ length: 2 }, () => ({ serviceId: null, label: "Local SEO", quantity: Math.floor(r() * 20), frequency: pick(r, FREQUENCIES), quoteMinor: r() < 0.3 ? null : Math.floor(r() * 500_000) }));
  return { months: 1 + Math.floor(r() * 36), lines: [...lines, ...custom] };
}

describe("cost calculator spec from verified catalogue prices", () => {
  it("uses only facts with a label, unit, amount, currency and a dated https source", () => {
    const s = specFromFacts([
      ...facts,
      { key: "price:seo:no_source", value: { label: "X", unit: "per x", amount: 10, currency: "USD" }, sources: [] },
      { key: "price:seo:http_source", value: { label: "X", unit: "per x", amount: 10, currency: "USD" }, sources: [{ url: "http://legiit.com", readAt: "2026-12-19" }] },
      { key: "price:seo:negative", value: { label: "X", unit: "per x", amount: -1, currency: "USD" }, sources: [src] },
      { key: "price:seo:no_currency", value: { label: "X", unit: "per x", amount: 1 }, sources: [src] },
      { key: "price:other:thing", value: { label: "X", unit: "per x", amount: 1, currency: "USD" }, sources: [src] },
      { key: "price:seo:gated_source", value: { label: "X", unit: "per x", amount: 1, currency: "USD" }, sources: [{ url: "https://legiit.com/tools/seo", readAt: "2026-12-19" }] },
    ]);
    expect(s.services.map((x) => x.id)).toEqual(["articles", "link_building", "seo_audit"]);
    expect(s.currency).toBe("USD");
    expect(s.minorDigits).toBe(2);
    expect(s.services.find((x) => x.id === "seo_audit")).toMatchObject({ unitMinor: 14999, factKey: "price:seo:seo_audit", source: { url: src.url, readAt: "2026-12-19" } });
    expect(validateCalculatorSpec(s)).toEqual({ ok: true });
  });

  it("keeps one currency (the one most verified prices share) and has no prices when none is verified", () => {
    const mixed = specFromFacts([...facts, { key: "price:seo:eur_only", value: { label: "EUR", unit: "per x", amount: 1, currency: "EUR" }, sources: [src] }]);
    expect(mixed.currency).toBe("USD");
    expect(mixed.services.some((x) => x.id === "eur_only")).toBe(false);
    const none = specFromFacts([]);
    expect(none).toMatchObject({ currency: null, services: [], customRows: 3 });
    expect(validateCalculatorSpec(none)).toEqual({ ok: true });
  });

  it("refuses a spec with an unverified price, an unknown key or a mismatched minor unit", () => {
    expect(validateCalculatorSpec({ ...spec, extra: 1 }).ok).toBe(false);
    expect(validateCalculatorSpec({ ...spec, minorDigits: 3 }).ok).toBe(false);
    expect(validateCalculatorSpec({ ...spec, services: [{ ...spec.services[0]!, source: { url: "https://x", readAt: "" } }] }).ok).toBe(false);
    expect(validateCalculatorSpec({ ...spec, currency: null }).ok).toBe(false);
    expect(validateCalculatorSpec({ ...spec, services: [{ ...spec.services[0]!, source: { url: "https://legiit.com/tools", readAt: "2026-12-19" } }] }).ok).toBe(false); // login-gated
  });
});

describe("cost calculator formula", () => {
  it("multiplies unit price, quantity and occurrences over the period", () => {
    expect(FREQUENCIES.map((f) => occurrences(f, 7))).toEqual([1, 7, 3, 1]);
    expect(FREQUENCIES.map((f) => occurrences(f, 13))).toEqual([1, 13, 5, 2]);
    const r = compute(spec, { months: 6, lines: [{ serviceId: "link_building", quantity: 4, frequency: "monthly" }, { serviceId: "seo_audit", quantity: 1, frequency: "quarterly" }, { serviceId: "articles", quantity: 3, frequency: "once" }] });
    expect(r.lines.map((l) => l.subtotalMinor)).toEqual([2500 * 4 * 6, 14999 * 1 * 2, 4050 * 3]);
    expect(r.totalMinor).toBe(60000 + 29998 + 12150);
    expect(r.complete).toBe(true);
    expect(formatMinor(r.totalMinor, r.currency, r.minorDigits)).toBe("$1,021.48");
  });

  it("asks for the buyer's own quote where no verified price exists", () => {
    const r = compute(spec, { months: 3, lines: [{ serviceId: null, label: "Local citations", quantity: 2, frequency: "monthly" }, { serviceId: "articles", quantity: 1, frequency: "monthly" }] });
    expect(r.lines[0]).toMatchObject({ needsQuote: true, subtotalMinor: null, priceSource: null });
    expect(r.complete).toBe(false);
    expect(r.totalMinor).toBe(4050 * 3);
    const q = compute(spec, { months: 3, lines: [{ serviceId: null, label: "Local citations", quantity: 2, frequency: "monthly", quoteMinor: 1999 }] });
    expect(q.lines[0]).toMatchObject({ priceSource: "buyer_quote", subtotalMinor: 1999 * 2 * 3 });
  });

  it("refuses inputs outside the form's bounds and never rounds an inexact total", () => {
    expect(() => compute(spec, { months: 0, lines: [] })).toThrow(RangeError);
    expect(() => compute(spec, { months: 1, lines: [{ serviceId: "articles", quantity: -1, frequency: "once" }] })).toThrow(RangeError);
    expect(() => compute(spec, { months: 1, lines: [{ serviceId: "articles", quantity: 1.5, frequency: "once" }] })).toThrow(RangeError);
    expect(() => compute(spec, { months: 1, lines: [{ serviceId: "nope", quantity: 1, frequency: "once" }] })).toThrow(RangeError);
    expect(() => compute(spec, { months: 1, lines: [{ serviceId: null, quantity: 1, frequency: "once", quoteMinor: -5 }] })).toThrow(RangeError);
    const huge = Array.from({ length: 8 }, () => ({ serviceId: null, quantity: BOUNDS.quantity, frequency: "monthly" as Frequency, quoteMinor: BOUNDS.unitMinor }));
    expect(() => compute(spec, { months: BOUNDS.months, lines: huge })).toThrow(/too large/);
  });

  it("holds its invariants on random inputs: non-negative, total = sum of lines, integer minor units", () => {
    const r = rng(20261219);
    for (let n = 0; n < 500; n++) {
      const res = compute(spec, randomInput(r));
      expect(res.totalMinor).toBeGreaterThanOrEqual(0);
      expect(Number.isSafeInteger(res.totalMinor)).toBe(true);
      expect(res.totalMinor).toBe(res.lines.reduce((a, l) => a + (l.subtotalMinor ?? 0), 0));
      for (const l of res.lines) {
        if (l.subtotalMinor !== null) {
          expect(l.subtotalMinor).toBeGreaterThanOrEqual(0);
          expect(Number.isInteger(l.subtotalMinor)).toBe(true);
          expect(l.subtotalMinor).toBe(l.unitMinor! * l.quantity * l.occurrences);
        }
      }
      expect(res.complete).toBe(res.lines.every((l) => l.subtotalMinor !== null));
    }
  });

  it("is monotonic: more of any line, or more months, never lowers the total", () => {
    const r = rng(7);
    for (let n = 0; n < 300; n++) {
      const input = randomInput(r);
      const base = compute(spec, input).totalMinor;
      const k = Math.floor(r() * input.lines.length);
      const more = { ...input, lines: input.lines.map((l, i) => (i === k ? { ...l, quantity: l.quantity + 1 + Math.floor(r() * 10) } : l)) };
      expect(compute(spec, more).totalMinor).toBeGreaterThanOrEqual(base);
      if (input.months < BOUNDS.months) expect(compute(spec, { ...input, months: input.months + 1 }).totalMinor).toBeGreaterThanOrEqual(base);
    }
  });
});

describe("typed amounts", () => {
  it("round half up to the currency's minor unit, once, on input", () => {
    expect(parseAmount("12.345", 2)).toBe(1235);
    expect(parseAmount("12.344", 2)).toBe(1234);
    expect(parseAmount("0.005", 2)).toBe(1);
    expect(parseAmount("0.004", 2)).toBe(0);
    expect(parseAmount("$1,250.5", 2)).toBe(125050);
    expect(parseAmount("99", 2)).toBe(9900);
    expect(parseAmount("12.5", 0)).toBe(13);
    expect(parseAmount("12.4", 0)).toBe(12);
  });

  it("refuses anything that is not a non-negative amount", () => {
    for (const bad of ["", "abc", "-5", "$-5", "1.2.3", "1e5", "12,34.5x"]) expect(parseAmount(bad, 2)).toBeNull();
  });

  it("agrees with exact decimal rounding on random amounts", () => {
    const r = rng(99);
    for (let n = 0; n < 500; n++) {
      const cents = Math.floor(r() * 10_000_000);
      const third = Math.floor(r() * 10);
      const typed = `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}${third}`;
      expect(parseAmount(typed, 2)).toBe(cents + (third >= 5 ? 1 : 0));
    }
  });
});

describe("the calculator form", () => {
  it("reads the buyer's inputs from the query string and reports fixable problems", () => {
    expect(inputFromQuery(spec, new URLSearchParams(""))).toBeNull();
    const ok = inputFromQuery(spec, new URLSearchParams("m=6&q_link_building=4&f_link_building=monthly&c1_label=Local+SEO&c1_q=2&c1_f=once&c1_price=99.50"))!;
    expect(ok.problems).toEqual([]);
    expect(ok.input.months).toBe(6);
    expect(ok.input.lines.find((l) => l.serviceId === "link_building")).toMatchObject({ quantity: 4, frequency: "monthly" });
    expect(ok.input.lines.find((l) => l.serviceId === null)).toMatchObject({ label: "Local SEO", quantity: 2, frequency: "once", quoteMinor: 9950 });
    const bad = inputFromQuery(spec, new URLSearchParams("m=0&q_articles=-1&c1_q=1&c1_price=free"))!;
    expect(bad.problems.length).toBeGreaterThanOrEqual(2);
  });
});
