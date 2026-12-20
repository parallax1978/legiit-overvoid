/**
 * Task 22 (OD-20, plan sections 7 and 11): the scheduler pulse is tuned from observed pickup latency, missed
 * opportunities and cost, and the monitor's thresholds from the host's measured lateness and recovery time.
 */
import { afterEach, describe, expect, it } from "vitest";
import { asInstaller, harness, type Harness } from "../support/harness";
import { coreHandlers } from "../../src/engine/handlers";
import { pulseDue } from "../../src/engine/tick";
import { writeChoiceVersion } from "../../src/engine/choices";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const WEEK = 604800;

async function setup() {
  h = await harness({ adapters: [], handlers: coreHandlers, monitor: false });
  await h.su(`insert into ov.heartbeats (name, at) values ('monitor', $1)`, [h.clock.now()]);
}

/** Pulses from the harness start every `gap(i)` seconds for a week; returns the time of the next pulse after them. */
async function logWeek(gap: (i: number) => number, claimed: (i: number) => number): Promise<number> {
  const at: string[] = [];
  const n: number[] = [];
  let t = h!.clock.t;
  for (let i = 0; t < h!.clock.t + WEEK * 1000; i++) {
    t += gap(i) * 1000;
    at.push(new Date(t).toISOString());
    n.push(claimed(i));
  }
  await h!.su(`insert into ov.pulse_log (at, via, claimed) select a, 'pulse', c from unnest($1::timestamptz[], $2::int[]) as u(a, c)`, [at, n]);
  return t;
}

/** Pulses until the tuning job created at or after now has run (a pulse claims a bounded batch, fairly by class). */
async function tune(): Promise<any> {
  const since = h!.clock.now();
  for (let i = 0; i < 10; i++) {
    await h!.tick();
    const r = await h!.su(`select result from ov.jobs where class = 'scheduler_tune' and state = 'succeeded' and created_at >= $1`, [since]);
    if (r.length) return r[0].result;
    h!.clock.advance(1);
  }
  throw new Error("the tuning job did not run");
}

const current = async (key: string) => (await h!.su(`select value, status, basis, rationale, created_by from ov.operating_choices where key = $1 and scope = 'global' and superseded_at is null`, [key]))[0];

describe("scheduler tuning (OD-20)", () => {
  it("changes nothing until a full window is observed; then shortens the pulse for late pickups and sets thresholds from measured lateness and recovery", async () => {
    await setup();
    expect(await current("scheduler.pulse_interval_seconds")).toMatchObject({ value: 300, status: "labelled_assumption" });
    expect(await tune()).toMatchObject({ skipped: "less than one tuning window of pulses observed" }); // the first weekly run
    expect(await current("scheduler.pulse_interval_seconds")).toMatchObject({ value: 300, status: "labelled_assumption" });

    // A week in which one pulse in ten came a minute late, half the pulses found nothing, and one recovery took 40s.
    const t0 = h!.clock.t;
    const last = await logWeek((i) => (i % 10 === 9 ? 360 : 300), (i) => i % 2);
    await h!.su(`insert into ov.recovery_requests (requested_at, reason, handled_at) values ($1, 'test', $2)`, [new Date(t0 + 86400_000), new Date(t0 + 86440_000)]);
    h!.clock.advance((last + 300_000 - h!.clock.t) / 1000);
    expect(await tune()).toMatchObject({ interval: { from: 300, to: 150, written: true }, missed: 0 });

    const pulse = await current("scheduler.pulse_interval_seconds");
    expect(pulse).toMatchObject({ value: 150, status: "verified", created_by: "scheduler tuning" });
    expect(pulse.rationale).toMatch(/p95 pickup 360s against a need of 300s/);
    expect(pulse.basis.firstParty.map((f: any) => f.metric)).toEqual(["pulse gaps, p95", "dispatch queue delay, p95", "qualifying opportunities missed before selection", "pulses that found nothing due"]);
    expect(pulse.basis.firstParty[3].summary).toBe("50%");
    // Late after two new intervals plus the measured p99 lateness (60s); an incident after the measured recovery (40s).
    expect(await current("monitor.pulse_late_after_seconds")).toMatchObject({ value: 360, status: "verified" });
    expect(await current("monitor.incident_after_seconds")).toMatchObject({ value: 400, status: "verified" });
    // The log keeps only the window it was tuned on.
    const older = await h!.su(`select count(*)::int n from ov.pulse_log where at < $1`, [new Date(h!.clock.t - WEEK * 1000)]);
    expect(older[0].n).toBe(0);
  });

  it("lengthens the pulse when nearly every pulse finds nothing and twice the pickup still meets the need; a paused pulse is not observed", async () => {
    await setup();
    await asInstaller(h!, (c) =>
      writeChoiceVersion(c, {
        key: "scheduler.pulse_interval_seconds", scope: "global", value: 120, unit: "seconds", status: "verified", trial: null, evidenceClass: "simulated", createdBy: "test", now: h!.clock.now(), applicability: "test",
        basis: { providerRequirements: [], research: [], firstParty: [{ metric: "fixture", window: "test", n: 1, summary: "120s" }] },
        method: "fixture", changeTrigger: "fixture", rationale: "fixture", uncertainty: "fixture",
      }),
    );
    await tune();
    const before = (await h!.su(`select count(*)::int n from ov.pulse_log`))[0].n;
    await h!.su(`insert into ov.pause_controls (scope_kind, scope_id, paused) values ('org', 'org', true)`);
    await h!.tick();
    expect((await h!.su(`select count(*)::int n from ov.pulse_log`))[0].n).toBe(before);
    await h!.su(`update ov.pause_controls set paused = false`);

    const last = await logWeek(() => 120, (i) => (i % 50 === 0 ? 1 : 0));
    h!.clock.advance((last + 120_000 - h!.clock.t) / 1000);
    await tune();
    const pulse = await current("scheduler.pulse_interval_seconds");
    expect(pulse).toMatchObject({ value: 240, status: "verified", created_by: "scheduler tuning" });
    expect(pulse.rationale).toMatch(/9\d% of pulses found nothing due, and twice the p95 pickup of 120s still meets the need of 300s/);
    // No recovery measured: an incident after two more intervals.
    expect(await current("monitor.pulse_late_after_seconds")).toMatchObject({ value: 480 });
    expect(await current("monitor.incident_after_seconds")).toMatchObject({ value: 960 });
  });

  it("skips calls from a scheduler registered faster than the recorded interval, and only then", async () => {
    await setup();
    expect(await pulseDue(h!.deps)).toEqual({ due: true });
    await h!.tick();
    h!.clock.advance(60);
    expect(await pulseDue(h!.deps)).toEqual({ due: true }); // nothing registered: every call is a pulse
    await h!.su(`insert into ov.settings (key, value) values ('scheduler.registered_pulse_seconds', '60')`);
    expect(await pulseDue(h!.deps)).toEqual({ due: false, nextInSeconds: 240 });
    h!.clock.advance(209);
    expect(await pulseDue(h!.deps)).toEqual({ due: false, nextInSeconds: 31 });
    h!.clock.advance(1); // within half a registered period of the interval: the host's jitter does not cost a whole period
    expect(await pulseDue(h!.deps)).toEqual({ due: true });
    await h!.su(`update ov.settings set value = '300' where key = 'scheduler.registered_pulse_seconds'`);
    h!.clock.advance(-200);
    expect(await pulseDue(h!.deps)).toEqual({ due: true }); // registered no faster than the interval
  });
});
