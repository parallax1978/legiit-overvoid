/**
 * The visit ledger takes corrected readings (plan section 10: late and corrected data reopen decisions) and accepts
 * an aggregate analytics source's new-or-returning flag only where a person recorded that source's consent basis
 * (OD-05, OD-08: unknown stays unknown).
 */
import { afterEach, describe, expect, it } from "vitest";
import { harness, fixtureAccount, type Harness } from "../support/harness";
import { coreHandlers } from "../../src/engine/handlers";
import type { DiscoveryItem, ProviderAdapter } from "../../src/providers/types";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

function analyticsDouble() {
  let items: DiscoveryItem[] = [];
  const adapter: ProviderAdapter = {
    id: "simga",
    hostKeys: ["simga"],
    operations: [{ id: "ga4.sessions.read", provider: "simga", channel: "analytics", title: "sessions", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "visits", restriction: { summary: "test double", automated: "allowed", conditions: [], sources: [] }, endpoint: { method: "POST", url: "https://simga/run", docs: "test double" } }],
    async execute() {
      return { outcome: "failed", failure: { class: "policy_denial", detail: "read-only" } } as any;
    },
    async reconcile() {
      return { state: "unknown", evidence: {} };
    },
    async read() {
      return { items, cursor: {}, usage: { reads: 1 } };
    },
  };
  return { adapter, set: (x: DiscoveryItem[]) => (items = x) };
}

const session = (i: number, engaged: boolean, flag: "new" | "returning"): DiscoveryItem => ({
  externalId: `ga4:p:2027-01-03:abc:${i}`,
  observedAt: "2027-01-03T00:00:00Z",
  url: "https://legiit.com/categories/seo",
  text: "",
  kind: "session",
  meta: { eventId: `ga4:p:2027-01-03:abc:${i}`, landingUrl: "https://legiit.com/categories/seo", engagedBySource: engaged, analyticsFlag: flag, consent: "unknown", source: "ga4" },
});

async function collect() {
  await h!.deps.db.tx("ov_app", (c) => c.query(`insert into ov.jobs (key, class, payload, due_at) values ($1, 'visits_collect', '{}', $2)`, [`visits:${h!.clock.now().toISOString()}`, h!.clock.now()]));
  await h!.tick();
  h!.clock.advance(600);
}

describe("visit ledger", () => {
  it("updates a corrected reading, ignores an identical replay, and keeps new or returning unknown without a consent basis", async () => {
    const ga = analyticsDouble();
    h = await harness({ adapters: [ga.adapter], handlers: coreHandlers, model: null });
    await fixtureAccount(h.t.su, "ga-legiit", "legiit", "analytics", "simga", ["ga4.sessions.read"]);
    ga.set([session(0, true, "new"), session(1, false, "returning")]);
    await collect();
    let v = await h.su(`select event_id, qualified, visitor_status from ov.visits order by event_id`);
    expect(v.map((x) => [x.qualified, x.visitor_status])).toEqual([[true, "unknown"], [false, "unknown"]]);

    // Identical replay: nothing changes.
    await collect();
    expect(await h.su(`select count(*)::int n from ov.visits`)).toEqual([{ n: 2 }]);

    // GA4's engaged count for the day settles higher: the second session is now engaged.
    ga.set([session(0, true, "new"), session(1, true, "returning")]);
    await collect();
    v = await h.su(`select event_id, qualified from ov.visits order by event_id`);
    expect(v.map((x) => x.qualified)).toEqual([true, true]);
    expect(await h.su(`select count(*)::int n from ov.visits`)).toEqual([{ n: 2 }]);

    // With the source's consent basis recorded, its flag is accepted as first-party evidence on the next reading.
    await h.su(`update ov.accounts set meta = '{"consentBasis":"site consent banner with analytics consent mode"}' where id = 'ga-legiit'`);
    ga.set([session(0, true, "new"), session(1, true, "returning"), session(2, false, "new")]);
    await collect();
    v = await h.su(`select event_id, visitor_status from ov.visits order by event_id`);
    expect(v.map((x) => x.visitor_status)).toEqual(["unknown", "unknown", "new"]);
  });
});
