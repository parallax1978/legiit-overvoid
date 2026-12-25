import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { longContextStarts, modelCallMinor, modelUsageMinor, parseCostRates } from "./cost-rates";

const committed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, "../../config/cost-rates.json"), "utf8")) as Record<string, unknown>;
const src = { source: "https://example.test/pricing", readAt: "2026-12-20" };

describe("provider rates", () => {
  it("the committed file holds only sourced, dated rates, and its comment is not a rate", () => {
    const r = parseCostRates(committed);
    expect(Object.keys(r).sort()).toEqual(["models", "renderPerCpuHourMinor", "workflowPerThousandEventsMinor"]);
    for (const v of [r.workflowPerThousandEventsMinor!, r.renderPerCpuHourMinor!]) {
      expect(v.source).toMatch(/^https:\/\/vercel\.com\/docs\//);
      expect(v.readAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(v.applicability).toBeTruthy();
    }
    // As read: $0.02 per 1,000 workflow events; $0.128 per active CPU-hour in iad1, cle1 and pdx1.
    expect(r.workflowPerThousandEventsMinor!.value).toBe(2);
    expect(r.renderPerCpuHourMinor!.value).toBe(12.8);
    // As read from the AI Gateway catalog on 2026-12-21, in cents per million tokens in and out, with the two
    // long-context tiers the catalog lists (Haiku from 100,001 input tokens, GPT-6.2 Sol from 272,001).
    const m = r.models!;
    expect(Object.fromEntries(Object.entries(m).map(([id, x]) => [id, [x.inPerMTokMinor, x.outPerMTokMinor, x.longContext ?? null]]))).toEqual({
      "anthropic/claude-haiku-5.5": [10, 50, { fromInputTokens: 100001, inPerMTokMinor: 50, outPerMTokMinor: 250 }],
      "google/gemini-3.8-flash": [75, 375, null],
      "openai/gpt-6.2-sol": [200, 1000, { fromInputTokens: 272001, inPerMTokMinor: 400, outPerMTokMinor: 1500 }],
      "anthropic/claude-opus-5.5": [400, 2000, null],
      // Read 2026-12-25: Claude Fable 5.2, $8 in and $40 out per million, no context tier listed.
      "anthropic/claude-fable-5.2": [800, 4000, null],
    });
    for (const [id, x] of Object.entries(m)) {
      expect(x.source).toMatch(/^https:\/\/ai-gateway\.vercel\.sh\/v1\/models /);
      // Each rate carries the day it was read: the first four with the catalog on the 21st, Fable when it was added.
      expect(x.readAt, id).toBe(id === "anthropic/claude-fable-5.2" ? "2026-12-25" : "2026-12-21");
      expect(x.applicability).toMatch(/no region pinned and the standard service tier/);
    }
  });

  it("prices a call at its long-context tier when the input reaches it, and splits totals by tier", () => {
    const r = parseCostRates({ models: { m: { inPerMTokMinor: 10, outPerMTokMinor: 50, longContext: { fromInputTokens: 100001, inPerMTokMinor: 50, outPerMTokMinor: 250 }, ...src } } }).models!.m!;
    expect(modelCallMinor(r, 100000, 1000)).toBeCloseTo(1 + 0.05, 10);
    expect(modelCallMinor(r, 100001, 1000)).toBeCloseTo(5.00005 + 0.25, 10);
    // 3 calls: two short (2,000 in / 500 out each), one long (200,000 in / 1,000 out).
    expect(modelUsageMinor(r, { inputTokens: 204000, outputTokens: 2000, longInputTokens: 200000, longOutputTokens: 1000 })).toBeCloseTo(modelCallMinor(r, 2000, 500) * 2 + modelCallMinor(r, 200000, 1000), 10);
    const flat = parseCostRates({ models: { f: { inPerMTokMinor: 400, outPerMTokMinor: 2000, ...src } } }).models!.f!;
    expect(modelUsageMinor(flat, { inputTokens: 1e6, outputTokens: 1e6, longInputTokens: 5e5, longOutputTokens: 5e5 })).toBe(2400);
    expect(longContextStarts({ models: { m: r, f: flat } })).toEqual({ m: 100001 });
    expect(() => parseCostRates({ models: { m: { inPerMTokMinor: 1, outPerMTokMinor: 1, longContext: { fromInputTokens: 0, inPerMTokMinor: 1, outPerMTokMinor: 1 }, ...src } } })).toThrow(/fromInputTokens must be a whole number/);
    expect(() => parseCostRates({ models: { m: { inPerMTokMinor: 1, outPerMTokMinor: 1, longContext: { fromInputTokens: 5, inPerMTokMinor: 1 }, ...src } } })).toThrow(/longContext\.outPerMTokMinor/);
    expect(() => parseCostRates({ models: { m: { inPerMTokMinor: 1, outPerMTokMinor: 1, longContext: { fromInputTokens: 5, inPerMTokMinor: 1, outPerMTokMinor: 1, region: "eu" }, ...src } } })).toThrow(/unknown field region/);
    expect(() => parseCostRates({ operations: { x: { perCallMinor: 1, longContext: {}, ...src } } })).toThrow(/unknown field longContext/);
  });

  it("refuses a rate without its source or date, a negative or non-numeric amount, and an unknown key", () => {
    expect(() => parseCostRates({ renderPerCpuHourMinor: { value: 1, readAt: "2026-12-20" } })).toThrow(/has no source/);
    expect(() => parseCostRates({ renderPerCpuHourMinor: { value: 1, source: "x" } })).toThrow(/has no readAt/);
    expect(() => parseCostRates({ renderPerCpuHourMinor: { value: 1, source: "x", readAt: "soon" } })).toThrow(/has no readAt/);
    expect(() => parseCostRates({ renderPerCpuHourMinor: { value: -1, ...src } })).toThrow(/zero or more/);
    expect(() => parseCostRates({ renderPerCpuHourMinor: { value: "12.8", ...src } })).toThrow(/zero or more/);
    expect(() => parseCostRates({ hostingPlanMinor: { value: 2000, ...src } })).toThrow(/not a known rate/);
    expect(() => parseCostRates({ renderPerCpuHourMinor: { value: 1, budget: 5, ...src } })).toThrow(/unknown field budget/);
    expect(() => parseCostRates([])).toThrow(/must be an object/);
  });

  it("checks every model and per-call rate by id", () => {
    const ok = parseCostRates({ models: { "m-1": { inPerMTokMinor: 10, outPerMTokMinor: 50, ...src } }, operations: { "x.posts.read": { perCallMinor: 0.5, ...src } } });
    expect(ok.models!["m-1"]!.outPerMTokMinor).toBe(50);
    expect(ok.operations!["x.posts.read"]!.perCallMinor).toBe(0.5);
    expect(() => parseCostRates({ models: { "m-1": { inPerMTokMinor: 10, ...src } } })).toThrow(/models\.m-1\.outPerMTokMinor/);
    expect(() => parseCostRates({ operations: { "x.posts.create": { perCallMinor: 1.5, readAt: "2026-12-20" } } })).toThrow(/operations\.x\.posts\.create has no source/);
  });
});
