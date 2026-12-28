/**
 * Who is on a list is read only for an account that sends newsletters itself or adds people to a list, and only for
 * the lists chosen on its permission (D-117).
 */
import { afterEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { fixtureAccount, harness, type Harness } from "../support/harness";
import { coreHandlers } from "../../src/engine/handlers";
import type { ProviderAdapter } from "../../src/providers/types";

const spec = (id: string, over: Record<string, unknown>) => ({ id, provider: "getresponse", channel: "email", title: id, spendEffect: "none", actionKinds: [], verification: "none", isRead: false, restriction: { summary: "test", automated: "allowed", sources: [] }, endpoint: { method: "GET", url: "https://mail.example.test", docs: "test" }, ...over });
let h: Harness | null = null;
afterEach(async () => {
  await h?.close();
  h = null;
});

describe("reading who is on a list", () => {
  it.each([
    ["drafts only, with the read left from an earlier permission", ["getresponse.drafts.save", "getresponse.contacts.read"], false, []],
    ["sending", ["getresponse.newsletters.send", "getresponse.contacts.read"], true, ["campaign:legiit"]],
  ] as const)("%s", async (_name, operations, reads, kept) => {
    let calls = 0;
    const mail = {
      id: "getresponse", hostKeys: [],
      operations: [spec("getresponse.drafts.save", { actionKinds: ["internal"] }), spec("getresponse.newsletters.send", { actionKinds: ["newsletter"] }), spec("getresponse.contacts.read", { isRead: true, readKind: "contacts" })],
      execute: async () => ({ outcome: "failed" }),
      reconcile: async () => ({ outcome: "unknown" }),
      read: async () => {
        calls++;
        const one = (externalId: string, listRef: string) => ({ externalId, observedAt: "2026-12-01T00:00:00Z", url: "", text: "", kind: "contact", author: null, meta: { email: `${externalId}@example.test`, listRef } });
        return { items: [one("a", "campaign:legiit"), one("b", "campaign:other-business")], cursor: { done: true }, usage: { reads: 1 } };
      },
    } as unknown as ProviderAdapter;
    h = await harness({ adapters: [mail], handlers: coreHandlers, model: null });
    await fixtureAccount(h.t.su, "gr", "legiit", "email", "getresponse", [...operations]);
    await h.su(`insert into ov.audiences (id, name, kind, intents, seller_only, account_id, lists) values ('buyers', 'Buyers', 'list', '{buyers_of_services}', false, 'gr', '{campaign:legiit,segment:LAPSED}')`);
    await h.deps.db.tx("ov_app", (c) => c.query(`insert into ov.jobs (key, class, payload, due_at) values ($1, 'contacts_sync', '{}', $2)`, [`contacts_sync:test:${randomUUID()}`, h!.clock.now()]));
    await h.tick();
    expect(await h.su(`select state from ov.jobs where key like 'contacts_sync:test:%'`)).toEqual([{ state: "succeeded" }]);
    expect(calls > 0).toBe(reads);
    expect((await h.su(`select list_ref from ov_contacts.list_members order by 1`)).map((x) => x.list_ref)).toEqual([...kept]);
  });
});
