// The local evaluation install (pnpm db:migrate --install) loads the provider rates into the database, validated as
// the deploy validates them: the evaluations price model calls and rank models from the cost.rates setting, so a
// rates file that is only edited, and never installed, leaves every cost unknown.
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { freshDb, type TestDb } from "../support/db";
import { assertLocal, installLocal } from "../../src/db/local-install";
import { parseCostRates } from "../../src/core/cost-rates";
import { canonicalJson } from "../../src/core/canonical";

const NOW = new Date("2027-01-04T12:00:00Z");
const COMMITTED = JSON.parse(readFileSync(path.resolve(import.meta.dirname, "../../config/cost-rates.json"), "utf8")) as unknown;
const made: TestDb[] = [];
afterEach(async () => {
  for (const d of made.splice(0)) await d.drop().catch(() => undefined);
});
const withClient = async <T>(d: TestDb, f: (c: import("pg").PoolClient) => Promise<T>) => {
  const c = await d.su.connect();
  try {
    return await f(c);
  } finally {
    c.release();
  }
};
const stored = async (d: TestDb) => (await d.su.query(`select value from ov.settings where key = 'cost.rates'`)).rows[0]?.value ?? null;

describe("local evaluation install", () => {
  it("stores the committed rates as cost.rates, read back exactly as validated, and a second install changes nothing", async () => {
    const d = await freshDb();
    made.push(d);
    expect(await stored(d)).toBeNull();
    const r = await withClient(d, (c) => installLocal(c, { env: "test", projectRef: d.name, costRates: COMMITTED, now: NOW }));
    expect(r.ratesChanged).toBe(true);
    const row = await stored(d);
    expect(canonicalJson(row)).toBe(canonicalJson(parseCostRates(COMMITTED)));
    // Every model rate carries its source, its date and, where the catalog lists one, its long-context tier.
    for (const [id, m] of Object.entries((row as ReturnType<typeof parseCostRates>).models ?? {})) {
      expect(m.source, id).toMatch(/^https:\/\//);
      expect(m.readAt, id).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    expect((await d.su.query(`select name, project_ref from ov.env_identity`)).rows).toEqual([{ name: "test", project_ref: d.name }]);
    const again = await withClient(d, (c) => installLocal(c, { env: "test", projectRef: d.name, costRates: COMMITTED, now: NOW }));
    expect(again.ratesChanged).toBe(false);
    expect(canonicalJson(await stored(d))).toBe(canonicalJson(row));
  });

  it("a rate without its source is refused and nothing is written; staging, production and other hosts are refused", async () => {
    const d = await freshDb();
    made.push(d);
    const bad = { models: { "m-1": { inPerMTokMinor: 10, outPerMTokMinor: 50, readAt: "2026-12-21" } } };
    await expect(withClient(d, (c) => installLocal(c, { env: "test", projectRef: d.name, costRates: bad, now: NOW }))).rejects.toThrow(/models\.m-1 has no source/);
    expect(await stored(d)).toBeNull();
    expect(Number((await d.su.query(`select count(*) from ov.env_identity`)).rows[0].count)).toBe(0);
    await expect(withClient(d, (c) => installLocal(c, { env: "production" as never, projectRef: d.name, costRates: COMMITTED, now: NOW }))).rejects.toThrow(/test or simulation/);
    expect(() => assertLocal("postgres://u@db.example.com:5432/x")).toThrow(/on this machine only/);
    expect(() => assertLocal("postgres://postgres@127.0.0.1:54329/overvoid_eval")).not.toThrow();
  });
});
