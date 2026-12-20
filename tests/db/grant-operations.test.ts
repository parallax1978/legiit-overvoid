/**
 * A grant names operations by their exact ids. A name no adapter implements (a typing mistake) runs nothing: the
 * grant's health probe marks it unsupported with the operations the account's channel actually has, so the dashboard
 * says so instead of showing it as waiting for a check that never comes. The dashboard lists the same operations
 * beside the grant form.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { fixtureAccount, harness, type Harness } from "../support/harness";
import { coreHandlers } from "../../src/engine/handlers";
import { operationsByChannel } from "../../src/web/dashboard/connect-options";
import { ADAPTERS } from "../../src/providers/registry";
import type { ProviderAdapter } from "../../src/providers/types";

const spec = (id: string, isRead: boolean) => ({ id, provider: "demo", channel: "bluesky", title: id, spendEffect: "none", actionKinds: isRead ? [] : ["original_post"], verification: isRead ? "none" : "public_fetch", isRead, restriction: { automated: "allowed", summary: "test double", alternative: null, sources: [] }, endpoint: { method: "POST", url: "https://demo.emulator.local/x", docs: "https://demo.emulator.local/docs" } });
const demo = { id: "demo", hostKeys: [], operations: [spec("demo.posts.create", false), spec("demo.search.posts", true)], execute: async () => ({ outcome: "failed" }), reconcile: async () => ({ outcome: "unknown" }) } as unknown as ProviderAdapter;

let h: Harness;
beforeAll(async () => {
  h = await harness({ adapters: [demo], handlers: coreHandlers, model: null });
  await fixtureAccount(h.t.su, "acc-demo", "legiit", "bluesky", "demo", ["demo.posts.create", "demo.post"]);
}, 120_000);
afterAll(async () => h?.close());

describe("operations named in a grant", () => {
  it("marks a name no adapter implements as unsupported and names the channel's real operations", async () => {
    await h.deps.db.tx("ov_app", (c) => c.query(`insert into ov.jobs (key, class, payload, due_at) values ($1, 'health_probe', '{}', $2)`, [`health_probe:test:${randomUUID()}`, h.clock.now()]));
    await h.tick();
    const caps = await h.su(`select operation, status, fix from ov.capability_status where account_id = 'acc-demo' order by operation`);
    const typo = caps.find((c) => c.operation === "demo.post")!;
    expect(typo.status).toBe("unsupported");
    expect(typo.fix).toBe("no operation is named demo.post; operations on a bluesky account: demo.posts.create, demo.search.posts. Correct the grant.");
    // The real operation is untouched by the typo next to it.
    expect(caps.find((c) => c.operation === "demo.posts.create")!.status).not.toBe("unsupported");
  });

  it("lists, per channel, the operations a grant can name: writes first, then reads", () => {
    expect(operationsByChannel([demo])).toEqual({ bluesky: ["demo.posts.create", "demo.search.posts"] });
    const all = operationsByChannel();
    // Every production operation appears exactly once, under its own channel.
    const ids = ADAPTERS.flatMap((a) => a.operations.map((o) => o.id));
    expect(Object.values(all).flat().sort()).toEqual([...ids].sort());
    expect(all.x).toContain("x.posts.create");
  });
});
