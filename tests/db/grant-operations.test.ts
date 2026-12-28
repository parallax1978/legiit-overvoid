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
import { grantOptions, withMembershipReads } from "../../src/web/dashboard/grant-options";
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

  it("offers each account its own provider's operations, grouped by what waits for a person", () => {
    const of = (channel: string, provider: string, identity = "legiit") => grantOptions({ channel, provider, identity });
    const by = (list: ReturnType<typeof grantOptions>, id: string) => list.find((o) => o.id === id)!;
    const bluesky = of("bluesky", "bluesky");
    expect(by(bluesky, "bluesky.posts.create")).toMatchObject({ group: "automatic", suggested: true });
    expect(by(bluesky, "bluesky.posts.reply")).toMatchObject({ group: "review", suggested: true });
    expect(by(bluesky, "bluesky.search.posts")).toMatchObject({ group: "read", suggested: true });
    // Chris's own account starts with reading only.
    expect(of("bluesky", "bluesky", "chris_personal").filter((o) => o.suggested).every((o) => o.group === "read")).toBe(true);
    // Analytics accounts are offered their own provider's read, not every analytics tool's.
    expect(of("analytics", "clicky").map((o) => o.id)).toEqual(["clicky.visitors.read"]);
    // First emails to strangers, newsletters, imports and spending are never suggested, and say what they are.
    const mail = by(of("outreach", "gmail"), "gmail.messages.send");
    expect(mail).toMatchObject({ group: "automatic", suggested: false });
    expect(mail.note).toMatch(/people who have never written to us, and follow-ups/);
    expect(mail.note).toMatch(/Replies still wait/);
    for (const [channel, provider] of [["email", "getresponse"], ["google_ads", "googleads"], ["meta_ads", "metaads"], ["tiktok", "tiktok"], ["legiit_blog", "blog"]] as const) {
      for (const o of of(channel, provider)) if (o.group !== "read" && o.id !== "getresponse.drafts.save") expect(o.suggested, o.id).toBe(false);
    }
    // Saving a draft emails nobody: it is ticked to start with, and says who sends it (D-113). Sending stays unticked.
    const drafts = by(of("email", "getresponse"), "getresponse.drafts.save");
    expect(drafts).toMatchObject({ group: "review", suggested: true });
    expect(drafts.note).toMatch(/Overvoid cannot send these/);
    expect(by(of("email", "getresponse"), "getresponse.newsletters.send")).toMatchObject({ group: "automatic", suggested: false });
    expect(by(of("google_ads", "googleads"), "googleads.campaigns.create").group).toBe("purchase");
    expect(by(of("legiit_blog", "blog"), "blog.posts.update").group).toBe("review");
    // Every operation of every provider is offered on its own channel.
    const all = ADAPTERS.flatMap((a) => a.operations.map((o) => ({ a: a.id, channel: o.channel, id: o.id })));
    for (const x of all) expect(of(x.channel, x.a).some((o) => o.id === x.id), x.id).toBe(x.id !== "getresponse.contacts.read");
  });

  it("allows reading who is on a list only together with sending to it or adding to it, never as a choice of its own (D-117)", () => {
    const [read, drafts, send, add] = ["getresponse.contacts.read", "getresponse.drafts.save", "getresponse.newsletters.send", "getresponse.contacts.import"] as const;
    expect(withMembershipReads([drafts, read])).toEqual([drafts]);
    expect(withMembershipReads([drafts, send])).toEqual([drafts, send, read]);
    expect(withMembershipReads([add, read])).toEqual([add, read]);
    expect(withMembershipReads(["x.posts.create"])).toEqual(["x.posts.create"]);
    expect(grantOptions({ channel: "email", provider: "getresponse", identity: "legiit" }).find((o) => o.id === send)!.note).toMatch(/keeps a copy of who is on the lists you choose, and of no other list/);
  });
});
