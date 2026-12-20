/**
 * Data retention (OD-20, plan section 7): a daily job applies the recorded retention choices. Raw event payloads past
 * retention.raw_events_days and inbound reply bodies past retention.raw_text_days are emptied; what was derived from
 * them (classifications, conversations, visits) stays, and newer data is untouched. Without a recorded choice nothing
 * is pruned.
 */
import { afterEach, describe, expect, it } from "vitest";
import { harness, type Harness } from "../support/harness";
import { coreHandlers } from "../../src/engine/handlers";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const DAY = 86_400_000;

async function runRetention(): Promise<any> {
  const since = h!.clock.now();
  await h!.su(`update ov.schedules set next_due_at = $1 where id = 'retention'`, [since]);
  for (let i = 0; i < 10; i++) {
    await h!.tick();
    const r = await h!.su(`select result from ov.jobs where class = 'retention' and state = 'succeeded' and created_at >= $1 order by created_at desc`, [since]);
    if (r.length) return r[0].result;
    h!.clock.advance(1);
  }
  throw new Error("the retention job did not run");
}

describe("data retention (OD-20)", () => {
  it("empties raw event payloads and reply bodies past their recorded periods, keeps the classification and anything newer", async () => {
    h = await harness({ adapters: [], handlers: coreHandlers, monitor: false });
    await h.su(`insert into ov.heartbeats (name, at) values ('monitor', $1)`, [h.clock.now()]);
    const now = h.clock.now().getTime();
    const ago = (d: number) => new Date(now - d * DAY);
    await h.su(`insert into ov.events_raw (event_id, source, received_at, payload) values ('old-1', 'tag', $1, '{"session_key":"s1","type":"page_view"}'), ('new-1', 'tag', $2, '{"session_key":"s2","type":"page_view"}')`, [ago(401), ago(10)]);
    const conv = (await h.su(`insert into ov.conversations (channel) values ('outreach') returning id`))[0];
    await h.su(`insert into ov.inbound_messages (conversation_id, external_id, received_at, body, classification, evidence_class) values ($1, 'm-old', $2, 'Please stop emailing me', '{"kind":"opt_out"}', 'sandbox'), ($1, 'm-new', $3, 'Send the article', '{"kind":"request_item"}', 'sandbox')`, [conv.id, ago(91), ago(5)]);

    const r = await runRetention();
    expect(r).toMatchObject({ rawEventsPruned: 1, rawTextPruned: 1 });
    const events = await h.su(`select event_id, payload from ov.events_raw order by event_id`);
    expect(events.find((e) => e.event_id === "old-1").payload).toMatchObject({ pruned: true, rule: "retention.raw_events_days" });
    expect(events.find((e) => e.event_id === "new-1").payload).toEqual({ session_key: "s2", type: "page_view" });
    expect(await h.su(`select external_id, body, classification from ov.inbound_messages order by external_id`)).toEqual([
      { external_id: "m-new", body: "Send the article", classification: { kind: "request_item" } },
      { external_id: "m-old", body: "", classification: { kind: "opt_out" } },
    ]);
    // A second run finds nothing more to do.
    h.clock.advance(86400);
    expect(await runRetention()).toMatchObject({ rawEventsPruned: 0 });

    // Without a recorded choice, nothing of that kind is pruned.
    await h.su(`update ov.operating_choices set superseded_at = $1 where key = 'retention.raw_text_days' and superseded_at is null`, [h.clock.now()]);
    h.clock.advance(86400);
    expect(await runRetention()).toMatchObject({ rawText: "no recorded retention.raw_text_days: nothing pruned" });
  }, 120_000);
});
