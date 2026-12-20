/**
 * OD-20: two jobs that write the same operating choice at the same time (calibration for two accounts that share a
 * scope, or calibration beside learning) both record their version. Neither fails on the (key, scope, version)
 * unique key because both read "no current version" or the same superseded one before either committed.
 */
import { afterEach, describe, expect, it } from "vitest";
import { harness, type Harness } from "../support/harness";
import { coreHandlers } from "../../src/engine/handlers";
import { writeChoiceVersion } from "../../src/engine/choices";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const choice = (value: number, now: Date) => ({
  key: "scheduler.pulse_interval_seconds" as const, scope: "account:race", value, unit: "seconds", status: "verified" as const, trial: null,
  evidenceClass: "simulated" as const, createdBy: "test", now, applicability: "test",
  basis: { providerRequirements: [], research: [], firstParty: [{ metric: "fixture", window: "test", n: 1, summary: `${value}s` }] },
  method: "fixture", changeTrigger: "fixture", rationale: "fixture", uncertainty: "fixture",
});

/** Writer A writes and holds its transaction open; writer B starts its write while A is open; then A commits. */
async function concurrently(a: number, b: number) {
  const ca = await h!.t.su.connect();
  const cb = await h!.t.su.connect();
  try {
    await ca.query("begin");
    await cb.query("begin");
    const ra = await writeChoiceVersion(ca, choice(a, h!.clock.now()));
    const pb = writeChoiceVersion(cb, choice(b, h!.clock.now())).then(
      (r) => ({ ok: true as const, r }),
      (e: Error) => ({ ok: false as const, e }),
    );
    // Give B time to reach the point where it waits on A (the lock, or the unique index without it).
    await new Promise((r) => setTimeout(r, 300));
    await ca.query("commit");
    const rb = await pb;
    await cb.query(rb.ok ? "commit" : "rollback");
    return { ra, rb };
  } finally {
    ca.release();
    cb.release();
  }
}

describe("operating choice versions under concurrent writers (OD-20)", () => {
  it("a first version written twice at once: the second writer sees the first and supersedes it, with no duplicate key", async () => {
    h = await harness({ adapters: [], handlers: coreHandlers, monitor: false });
    const { ra, rb } = await concurrently(120, 180);
    expect(ra).toEqual({ written: true, version: 1, errors: [] });
    expect(rb.ok ? rb.r : String(rb.e)).toEqual({ written: true, version: 2, errors: [] });
    expect(await h.su(`select version, value, superseded_at is null as current from ov.operating_choices where key = 'scheduler.pulse_interval_seconds' and scope = 'account:race' order by version`)).toEqual([
      { version: 1, value: 120, current: false },
      { version: 2, value: 180, current: true },
    ]);
  });

  it("a later version written twice at once: both land in order and exactly one is current", async () => {
    h = await harness({ adapters: [], handlers: coreHandlers, monitor: false });
    const c = await h.t.su.connect();
    try {
      await c.query("begin");
      await writeChoiceVersion(c, choice(60, h.clock.now()));
      await c.query("commit");
    } finally {
      c.release();
    }
    const { ra, rb } = await concurrently(120, 180);
    expect(ra).toEqual({ written: true, version: 2, errors: [] });
    expect(rb.ok ? rb.r : String(rb.e)).toEqual({ written: true, version: 3, errors: [] });
    expect(await h.su(`select count(*)::int n from ov.operating_choices where key = 'scheduler.pulse_interval_seconds' and scope = 'account:race' and superseded_at is null`)).toEqual([{ n: 1 }]);
  });

  it("the same value written twice at once is recorded once", async () => {
    h = await harness({ adapters: [], handlers: coreHandlers, monitor: false });
    const { ra, rb } = await concurrently(120, 120);
    expect(ra).toEqual({ written: true, version: 1, errors: [] });
    expect(rb.ok ? rb.r : String(rb.e)).toEqual({ written: false, version: 1, errors: [] });
  });
});
