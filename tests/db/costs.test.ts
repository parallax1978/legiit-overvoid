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
import { recordChatCharge } from "../../src/cmo/eve-glue";
import { CHAT_AUTHENTICATOR } from "../../src/cmo/service";
import * as read from "../../src/web/dashboard/read";
import { figures } from "../../src/web/dashboard/overview";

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

describe("what AI work really cost", () => {
  it("counts qualification, search and chat with ordinary work, at the provider's own charge, once", async () => {
    const w = await harness({ adapters: [], handlers: coreHandlers });
    try {
      const src = { source: "fixture rate", readAt: "2027-01-04" };
      await w.su(`insert into ov.settings (key, value) values ('cost.rates', $1) on conflict (key) do update set value = excluded.value`, [{ models: { "test/priced": { inPerMTokMinor: 100, outPerMTokMinor: 500, ...src } } }]);
      const at = w.clock.now();
      const role = (await w.su(`select role_id as id, version, 'extract' as capability from ov.role_versions limit 1`))[0]!;
      const run = (purpose: string, model: string, usd: number | null, when: Date) =>
        w.su(`insert into ov.role_runs (role_id, role_version, capability, purpose, cert_hash, certified, model_id, prompt_hash, status, input_tokens, output_tokens, duration_ms, created_at, cost_usd) values ($1, $2, $3, $4, 'c', true, $5, 'p', 'ok', 1000000, 100000, 5, $6, $7)`, [role.id, role.version, role.capability, purpose, model, when, usd]);
      // Qualification three days before the first collection; ordinary work with a reported charge and without one.
      await run("gate", "test/priced", 0.004, new Date(at.getTime() - 3 * 86_400_000));
      await run("gate", "test/priced", 0.004, new Date(at.getTime() - 3 * 86_400_000));
      await run("live", "test/priced", 0.25, at);
      await run("live", "test/priced", null, at);
      await run("live", "test/unpriced", null, at);
      await w.su(`insert into ov.provider_charges (at, provider, kind, model_id, reference, cost_usd) values ($1, 'ai_gateway', 'search', 'test/priced', 'g1', 0.006), ($1, 'ai_gateway', 'search', 'test/priced', 'g2', 0.006)`, [at]);
      const chat = { principal: { authenticator: CHAT_AUTHENTICATOR }, usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.02 }, reference: "event-1" };
      expect(await recordChatCharge(chat, async () => w.deps.db, { OV_CMO_MODEL: "test/chat" })).toBe(true);
      await recordChatCharge(chat, async () => w.deps.db, { OV_CMO_MODEL: "test/chat" }); // delivered twice, recorded once
      expect(await recordChatCharge({ ...chat, principal: null, reference: "event-2" }, async () => w.deps.db, {})).toBe(false); // an evaluation session

      const collectAt = async (tag: string) => {
        w.clock.advance(6 * HOUR);
        await w.deps.db.tx("ov_app", (c) => enqueue(c, { key: `cost_collect:${tag}`, class: "cost_collect", dueAt: w.clock.now() }));
        await w.tick();
      };
      // Before the day's record is written, the screens already count these calls, from the calls themselves.
      const lineOf = async (provider: string, purpose: string, basis: string) => (await w.deps.db.tx("ov_app", (c) => read.costs(c, w.clock.now()))).lines.find((x) => x.provider === provider && x.purpose === purpose && x.basis === basis);
      const early = await w.deps.db.tx("ov_app", (c) => read.costs(c, w.clock.now()));
      expect(early.recordedUntil).toBeNull();
      expect(await lineOf("model:test/priced", "live", "provider_report")).toMatchObject({ amountMinor: 25, calls: 1, entries: 1 });
      expect(await lineOf("model:test/priced", "live", "estimate")).toMatchObject({ amountMinor: 150, calls: 1 });
      expect(await lineOf("model:test/unpriced", "live", "estimate")).toMatchObject({ amountMinor: null, entriesWithUnknownAmount: 1 });
      expect((await lineOf("search:test/priced", "live", "provider_report"))!.amountMinor).toBeCloseTo(1.2, 9);
      expect((await lineOf("chat:test/chat", "live", "provider_report"))!.amountMinor).toBeCloseTo(2, 9);
      expect((await lineOf("model:test/priced", "gate", "provider_report"))!.amountMinor).toBeCloseTo(0.8, 9);
      // The Overview's figure for a period is what that period's calls were charged: ordinary work, the tests apart,
      // and a call that was answered without a charge counted as not reported, never as free.
      const day = await w.deps.db.tx("ov_app", (c) => figures(c, w.clock.now(), "24h"));
      expect(day.charged).toBeCloseTo(28.2, 9); // 0.25 + 0.012 + 0.02 dollars
      expect(day).toMatchObject({ testsCharged: null, unreportedCalls: 2 });
      const week = await w.deps.db.tx("ov_app", (c) => figures(c, w.clock.now(), "7d"));
      expect(week.charged).toBeCloseTo(28.2, 9);
      expect(week.testsCharged).toBeCloseTo(0.8, 9); // the tests ran three days ago

      await collectAt("one");
      await collectAt("two"); // the same calls are never counted twice
      const client = await w.su(`select provider, basis, usage->>'purpose' as purpose, sum(coalesce((usage->>'usd')::numeric, -1))::float8 as usd, count(*)::int as n from ov.costs where category in ('model', 'search') group by 1, 2, 3 order by 1, 2, 3`);
      expect(client).toEqual([
        { provider: "chat:test/chat", basis: "provider_report", purpose: "live", usd: 0.02, n: 1 },
        { provider: "model:test/priced", basis: "estimate", purpose: "live", usd: 1.5, n: 1 },
        { provider: "model:test/priced", basis: "provider_report", purpose: "gate", usd: 0.008, n: 1 },
        { provider: "model:test/priced", basis: "provider_report", purpose: "live", usd: 0.25, n: 1 },
        { provider: "model:test/unpriced", basis: "estimate", purpose: "live", usd: -1, n: 1 }, // unknown, never zero
        { provider: "search:test/priced", basis: "provider_report", purpose: "live", usd: 0.012, n: 1 },
      ]);
      const view = await w.deps.db.tx("ov_app", (c) => read.costs(c, w.clock.now()));
      const line = (provider: string, purpose: string, basis: string) => view.lines.find((x) => x.provider === provider && x.purpose === purpose && x.basis === basis);
      expect(line("model:test/priced", "gate", "provider_report")).toMatchObject({ amountMinor: 0.8, calls: 2 });
      expect(line("model:test/unpriced", "live", "estimate")).toMatchObject({ amountMinor: null, entriesWithUnknownAmount: 1 });
      expect(line("search:test/priced", "live", "provider_report")).toMatchObject({ amountMinor: 1.2, calls: 2 });
      // Once written into the record, a call is counted from the record alone.
      expect(view.recordedUntil).not.toBeNull();
      expect(line("model:test/priced", "live", "provider_report")).toMatchObject({ amountMinor: 25, calls: 1, entries: 1 });
      expect(line("model:test/priced", "live", "estimate")).toMatchObject({ amountMinor: 150, calls: 1 });

      // A call made after the record was written shows at once, and moves into the next record without being counted twice.
      await run("live", "test/priced", 0.5, w.clock.now());
      expect(await lineOf("model:test/priced", "live", "provider_report")).toMatchObject({ amountMinor: 75, calls: 2, entries: 2 });
      expect((await w.deps.db.tx("ov_app", (c) => figures(c, w.clock.now(), "24h"))).charged).toBeCloseTo(78.2, 9);
      await collectAt("three");
      expect(await lineOf("model:test/priced", "live", "provider_report")).toMatchObject({ amountMinor: 75, calls: 2, entries: 2 });
      expect((await w.deps.db.tx("ov_app", (c) => figures(c, w.clock.now(), "24h"))).charged).toBeCloseTo(78.2, 9);
      // A period with no paid call: nothing was charged, and nothing is unreported.
      w.clock.advance(48 * HOUR);
      expect(await w.deps.db.tx("ov_app", (c) => figures(c, w.clock.now(), "24h"))).toMatchObject({ charged: null, testsCharged: null, unreportedCalls: 0 });
    } finally {
      await w.close();
    }
  }, 120_000);
});
