import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseCostRates } from "./cost-rates";

const committed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, "../../config/cost-rates.json"), "utf8")) as Record<string, unknown>;
const src = { source: "https://example.test/pricing", readAt: "2026-12-20" };

describe("provider rates", () => {
  it("the committed file holds only sourced, dated rates, and its comment is not a rate", () => {
    const r = parseCostRates(committed);
    expect(Object.keys(r).sort()).toEqual(["renderPerCpuHourMinor", "workflowPerThousandEventsMinor"]);
    for (const v of Object.values(r)) {
      expect(v.source).toMatch(/^https:\/\/vercel\.com\/docs\//);
      expect(v.readAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(v.applicability).toBeTruthy();
    }
    // As read: $0.02 per 1,000 workflow events; $0.128 per active CPU-hour in iad1, cle1 and pdx1.
    expect(r.workflowPerThousandEventsMinor!.value).toBe(2);
    expect(r.renderPerCpuHourMinor!.value).toBe(12.8);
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
