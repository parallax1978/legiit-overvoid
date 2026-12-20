/**
 * Scenario 1, honest run (plan section 13): thirty simulated days across a month boundary with nobody answering
 * anything. The independent judge must pass every check, and the application's own tables must show each held item
 * requested once, waiting never counted as failure, and no outage or starvation incident for waiting work.
 */
import { afterAll, describe, expect, it } from "vitest";
import { runScenario1, type S1Result } from "./s1-runner";
import { formatVerdict } from "@overvoid/sim-judge";

const SEED = Number(process.env.OV_SIM_SEED ?? 20270118);
let r: S1Result | undefined;
afterAll(async () => {
  await r?.close();
});

describe("scenario 1: thirty days unattended", () => {
  it("keeps discovering, delivering and learning with every review left unanswered", async () => {
    r = await runScenario1({ seed: SEED, days: 30, log: process.env.OV_SIM_LOG ? (l) => console.log(l) : undefined });
    if (!r.verdict.passed) console.log(formatVerdict(r.verdict));
    expect(r.verdict.checks.filter((c) => !c.passed).map((c) => c.name)).toEqual([]);
    expect(r.verdict.passed).toBe(true);
    // The application's own tables, apart from the judge.
    expect(r.app.heldItems).toBeGreaterThan(0);
    expect(r.app.itemsRequestedTwice).toBe(0);
    expect(r.app.pendingCountedAsFailed).toBe(0);
    expect(r.app.outageIncidents).toBe(0);
    expect(r.app.reports).toBeGreaterThan(0);
    // Seller and unclear registrations arrived and none was counted as a result (OD-11).
    expect(r.app.excludedOutcomes).toBeGreaterThan(0);
    expect(r.app.excludedCredited).toBe(0);
    // Work kept arriving across the month, including after the quiet stretch.
    const last = r.trace.at(-1)!;
    const mid = r.trace.find((d) => d.day === 16)!;
    expect(last.posts).toBeGreaterThan(mid.posts);
    // The running totals reconcile with the final ones: every public post the provider created is a verified X action,
    // the app's verified total equals the claims the judge checked, and each post request that created nothing is an
    // action left unverified, never counted as delivered.
    const x = (await r.query(`select count(*) filter (where state in ('verified', 'delivered_not_public'))::int ok, count(*) filter (where state = 'unverified')::int unverified from ov.actions where operation = 'x.posts.create'`))[0];
    expect(x.ok).toBe(last.posts);
    expect(last.verified).toBe(r.app.verified);
    expect(x.unverified).toBe(last.postAttempts - last.posts);
  }, 900_000);
});
