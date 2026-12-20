/**
 * Cost collection for durable job runs (plan section 4, operating costs; OD-26: estimates and unknowns labelled). A
 * durable run cannot count its own billed workflow events, so without a measured events-per-run figure recorded from
 * the host's usage report the workflow amount is unknown, never zero; with one, it is estimated from that figure.
 * In-process runs (tests, simulation) bill no workflow events.
 */
import { afterAll, describe, expect, it } from "vitest";
import { harness, type Harness } from "../support/harness";
import { coreHandlers } from "../../src/engine/handlers";
import { enqueue } from "../../src/engine/jobs";
import { durableEvents } from "../../src/engine/pipeline/ops";

let h: Harness | undefined;
afterAll(async () => {
  await h?.close();
});

const HOUR = 3600;

async function runs(n: number, executor: "durable" | "in_process", cls: string) {
  for (let i = 0; i < n; i++) {
    const j = (await h!.su(`insert into ov.jobs (key, class, due_at, state) values ($1, $2, $3, 'succeeded') returning id`, [`${cls}:${executor}:${i}:${h!.clock.now().getTime()}`, cls, h!.clock.now()]))[0];
    await h!.su(`insert into ov.job_runs (job_id, lease_no, started_at, finished_at, outcome, usage, executor) values ($1, 1, $2, $2, 'done', $3, $4)`, [j.id, new Date(h!.clock.now().getTime() - 2 * HOUR * 1000), { events: 0, providerCalls: 0, renderSeconds: 0 }, executor]);
  }
}

async function collect(tag: string) {
  await h!.deps.db.tx("ov_app", (c) => enqueue(c, { key: `cost_collect:${tag}`, class: "cost_collect", dueAt: h!.clock.now() }));
  await h!.tick();
  return h!.su(`select job_class, amount_minor, usage from ov.costs where category = 'workflow' and period_end = (select max(period_end) from ov.costs where category = 'workflow') order by job_class`);
}

describe("workflow cost of durable runs", () => {
  it("counts measured events, and durable runs at the measured events per run; unknown without it", () => {
    expect(durableEvents(0, 0, {})).toBe(0);
    expect(durableEvents(12, 0, {})).toBe(12);
    expect(durableEvents(0, 5, {})).toBeNull();
    expect(durableEvents(0, 5, { workflowEventsPerDurableRun: { value: 7, source: "host usage report", readAt: "2027-01-10" } })).toBe(35);
  });

  it("reads a durable run's workflow amount as unknown until events per run are recorded, then estimates it", async () => {
    h = await harness({ adapters: [], handlers: coreHandlers });
    const src = { source: "fixture rate", readAt: "2027-01-04" };
    await h.su(`insert into ov.settings (key, value) values ('cost.rates', $1) on conflict (key) do update set value = excluded.value`, [{ workflowPerThousandEventsMinor: { value: 2, ...src } }]);
    h.clock.advance(6 * HOUR);
    await runs(3, "durable", "discover");
    await runs(2, "in_process", "measure");
    const first = await collect("a");
    const discover = first.find((r) => r.job_class === "discover")!;
    expect(discover.amount_minor).toBeNull();
    expect(discover.usage).toMatchObject({ events: null, durableRuns: 3, runs: 3 });
    expect(discover.usage.note).toMatch(/no measured events per durable run/);
    // In-process runs bill no workflow events: a known zero.
    const measure = first.find((r) => r.job_class === "measure")!;
    expect(Number(measure.amount_minor)).toBe(0);
    expect(measure.usage).toMatchObject({ events: 0, durableRuns: 0 });

    // The events per durable run measured in the host's usage report are recorded (config/cost-rates.json, installed by
    // the deploy); the next period is estimated.
    await h.su(`update ov.settings set value = value || $1 where key = 'cost.rates'`, [{ workflowEventsPerDurableRun: { value: 1000, source: "host usage report: events / runs, 2027-01-03 to 2027-01-09", readAt: "2027-01-10" } }]);
    h.clock.advance(6 * HOUR);
    await runs(3, "durable", "discover");
    const second = await collect("b");
    const d2 = second.find((r) => r.job_class === "discover")!;
    expect(d2.usage).toMatchObject({ events: 3000, durableRuns: 3 });
    expect(Number(d2.amount_minor)).toBe(6);
  }, 120_000);

  it("prices provider calls at a fractional per-call rate and records a whole amount", async () => {
    const src = { source: "fixture rate", readAt: "2027-01-04" };
    await h!.su(`update ov.settings set value = value || $1 where key = 'cost.rates'`, [{ operations: { "x.post.create": { perCallMinor: 1.5, ...src } } }]);
    h!.clock.advance(6 * HOUR);
    const at = new Date(h!.clock.now().getTime() - 2 * HOUR * 1000);
    for (const k of ["a", "b", "c"]) {
      await h!.su(`insert into ov.actions (action_key, channel, operation, account_id, kind, content_hash, state, wake_at, submitted_at, job_key) values ($1, 'x', 'x.post.create', null, 'read', $1, 'submitted', $2, $2, $1)`, [`k-cost-${k}`, at]);
    }
    await collect("c");
    const api = await h!.su(`select amount_minor, usage from ov.costs where category = 'api' order by period_end desc limit 1`);
    // Three calls at 1.5 minor units each: 4.5, recorded as 5 (amounts are whole minor units).
    expect(api).toEqual([{ amount_minor: "5", usage: { operation: "x.post.create", calls: 3 } }]);
  }, 120_000);
});

