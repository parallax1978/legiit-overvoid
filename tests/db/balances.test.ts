/**
 * The low-balance warning (plan section 4). Balances come from providers that document a balance endpoint; the burn
 * is measured from the readings since the last top-up; one exception per provider goes out ahead of time and resolves
 * itself after a top-up. Nothing buys credits or pauses work (OD-26).
 */
import { afterAll, describe, expect, it } from "vitest";
import { harness, type Harness } from "../support/harness";
import { coreHandlers } from "../../src/engine/handlers";
import { enqueue } from "../../src/engine/jobs";
import type { ProviderAdapter } from "../../src/providers/types";
import type { ModelPort } from "../../src/roles/model";

let h: Harness | undefined;
afterAll(async () => {
  await h?.close();
});

const DAY = 86_400;
const balance = { x: 20_000 as number | null, model: 5_000 as number | null, xFails: false };

const xDouble: ProviderAdapter = {
  id: "x", hostKeys: [], operations: [],
  execute: async () => ({ outcome: "failed", failure: { class: "policy_denial", message: "not used" } }),
  reconcile: async () => ({ state: "not_found" }) as never,
  balance: async () => {
    if (balance.xFails) throw new Error("x credits: 503");
    return balance.x === null ? null : { amountMinor: balance.x, currency: "USD", detail: "X API pay-per-use credits (double)" };
  },
};
const model: ModelPort = {
  kind: "test_double",
  generate: async () => {
    throw new Error("not used");
  },
  credits: async () => (balance.model === null ? null : { amountMinor: balance.model, currency: "USD", detail: "AI Gateway Credits (double)" }),
};

async function collect(tag: string) {
  await h!.deps.db.tx("ov_app", (c) => enqueue(c, { key: `cost_collect:bal:${tag}`, class: "cost_collect", dueAt: h!.clock.now() }));
  await h!.tick();
}
const open = () => h!.su(`select scope, summary, smallest_fix from ov.exceptions where kind = 'low_balance' and state = 'open' order by scope`);

describe("low-balance warning", () => {
  it("warns once per provider ahead of time from the measured burn, resolves after a top-up, and never stops other work", async () => {
    h = await harness({ adapters: [xDouble], handlers: coreHandlers, model });
    await h.su(`insert into ov.alert_destinations (id, kind, secret_ref) values ('owner', 'webhook', 'overvoid_alert_url') on conflict do nothing`);
    // The recorded lead time and the collection cadence are operating choices with their basis.
    const lead = (await h.su(`select value, status, basis from ov.operating_choices where key = 'alerts.low_balance_runway_hours' and superseded_at is null`))[0];
    expect(Number(lead.value)).toBe(72);
    expect(lead.status).toBe("labelled_assumption");
    expect(lead.basis.providerRequirements.map((s: any) => s.url)).toEqual(["https://docs.x.com/x-api/usage/get-usage-credits", "https://vercel.com/docs/ai-gateway/sdks-and-apis/rest-api"]);

    // Day 0: one reading each, no burn measured yet: no warning, no guess.
    await collect("d0");
    expect(await open()).toEqual([]);
    // X burns $20 a day from $200; the model credits stay flat. While the runway is longer than the lead time plus
    // one daily collection (72 + 24 hours) nothing is raised.
    for (let d = 1; d <= 5; d++) {
      h.clock.advance(DAY);
      balance.x! -= 2_000;
      await collect(`d${d}`);
      expect(await open()).toEqual([]);
    }
    // $80 left at $20 a day is 96 hours: the next daily reading would already be inside the 72-hour lead time, so
    // one warning goes now, for X only.
    h.clock.advance(DAY);
    balance.x! -= 2_000;
    await collect("d6");
    const warned = await open();
    expect(warned.map((w) => w.scope)).toEqual(["provider:x"]);
    expect(warned[0]!.summary).toMatch(/X API pay-per-use credits: \$80\.00 left.*\$20\.00 a day.*about 96 hours/);
    expect(warned[0]!.smallest_fix).toMatch(/X Developer Console/);
    // Another day of burn: still one exception, one alert.
    h.clock.advance(DAY);
    balance.x! -= 2_000;
    await collect("d7");
    expect(await open()).toHaveLength(1);
    expect(await h.su(`select count(*)::int n from ov.alert_outbox o join ov.exceptions e on e.id = o.exception_id where e.kind = 'low_balance'`)).toEqual([{ n: 1 }]);
    // A reading that fails is skipped and named in the log; it raises nothing and changes nothing.
    h.clock.advance(DAY);
    balance.xFails = true;
    await collect("d8");
    expect(await open()).toHaveLength(1);
    balance.xFails = false;

    // The model provider's own notice goes within the hour after credit was added, not at the next daily reading (D-110).
    await h.su(`insert into ov.exceptions (kind, scope, summary, tried, if_no_answer, smallest_fix) values ('low_balance', 'provider:model', 'AI Gateway Credits (double): $2.08 left', '[]', 'x', 'x')`);
    h.clock.advance(3700);
    await h.tick();
    expect((await open()).map((x) => x.scope)).toEqual(["provider:x"]);

    // The owner tops up at X (outside Overvoid): the rise starts a new measurement and the warning resolves itself.
    h.clock.advance(DAY);
    balance.x = 50_000;
    await collect("d9");
    expect(await open()).toEqual([]);
    expect((await h.su(`select state from ov.exceptions where kind = 'low_balance'`)).map((r) => r.state)).toEqual(["resolved", "resolved"]);
    // Readings are kept with their provider, detail and evidence class (one per collection day; the daily schedule
    // and this test both enqueue a collection); the model credits never warned.
    const readings = await h.su(`select provider, count(distinct observed_at)::int n, min(evidence_class) ec from ov.provider_balances group by provider order by provider`);
    expect(readings).toEqual([{ provider: "model", n: 11, ec: "simulated" }, { provider: "x", n: 10, ec: "simulated" }]);
    // Nothing was paused or deferred because of a balance.
    expect(await h.su(`select count(*)::int n from ov.pause_controls where paused`)).toEqual([{ n: 0 }]);
  }, 120_000);
});
