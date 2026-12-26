/**
 * Which notices send an alert (D-101): a support request routed to support is written down and sends none, however
 * many arrive; every other kind alerts once.
 */
import { afterEach, describe, expect, it } from "vitest";
import { harness, type Harness } from "../support/harness";
import { createModelDouble } from "../../packages/emulators/src/model-double";
import { openException } from "../../src/engine/exceptions";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe("which notices send an alert (D-101)", () => {
  it("writes a support request down without an alert, and alerts once for any other kind", async () => {
    h = await harness({ adapters: [], handlers: {}, model: createModelDouble({ tokens: () => ({ inputTokens: 1, outputTokens: 1 }) }), certify: false });
    await h.su(`insert into ov.alert_destinations (id, kind, secret_ref) values ('owner-alerts', 'webhook', 'alert:owner-alerts') on conflict (id) do nothing`);
    const open = (kind: string, scope: string) => h!.deps.db.tx("ov_app", (c) => openException(c, { kind, scope, summary: "s", tried: [], ifNoAnswer: "n", smallestFix: null }));
    const first = await open("support_routing", "conversation:1");
    const second = await open("support_routing", "conversation:2");
    const credit = await open("low_balance", "provider:model");
    expect([first.isNew, second.isNew, credit.isNew]).toEqual([true, true, true]);
    const rows = (await h.su(
      `select e.kind, count(o.exception_id)::int as alerts from ov.exceptions e left join ov.alert_outbox o on o.exception_id = e.id
        where e.scope in ('conversation:1', 'conversation:2', 'provider:model') group by 1 order by 1`,
    )) as any[];
    expect(rows).toEqual([{ kind: "low_balance", alerts: 1 }, { kind: "support_routing", alerts: 0 }]);
  });
});
