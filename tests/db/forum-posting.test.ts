/** The owner's "Forum posting on" (D-112) adds exactly two operations to the forum's permission and nothing else. */
import { readFileSync } from "node:fs";
import { afterAll, expect, it } from "vitest";
import { fixtureAccount, harness, type Harness } from "../support/harness";
import { coreHandlers } from "../../src/engine/handlers";

let h: Harness | undefined;
afterAll(async () => {
  await h?.close();
});

it("adds starting topics and replying to the forum's permission, once, and leaves every other permission and review alone", async () => {
  h = await harness({ adapters: [], handlers: coreHandlers, model: null });
  const sql = readFileSync(new URL("../../supabase/migrations/0066_forum_posting_on.sql", import.meta.url), "utf8");
  await h.su(sql); // no forum account: nothing happens
  expect(await h.su(`select count(*)::int n from ov.grants`)).toEqual([{ n: 0 }]);
  await fixtureAccount(h.t.su, "discourse:legiit", "legiit", "forum", "discourse", ["discourse.latest.read"]);
  await fixtureAccount(h.t.su, "x-legiit", "legiit", "x", "x", ["x.search.recent"]);
  await h.su(`update ov.grants set exclusions = '[{"kind":"topic","value":"gambling"}]' where account_id = 'discourse:legiit'`);
  const controls = await h.su(`select control, enabled from ov.review_controls order by control`);
  await h.su(sql);
  await h.su(sql);
  expect(await h.su(`select account_id, operations, exclusions, revoked_at is null as active from ov.grants order by account_id, revoked_at nulls first`)).toEqual([
    { account_id: "discourse:legiit", operations: ["discourse.latest.read", "discourse.posts.reply", "discourse.topics.create"], exclusions: [{ kind: "topic", value: "gambling" }], active: true },
    { account_id: "discourse:legiit", operations: ["discourse.latest.read"], exclusions: [{ kind: "topic", value: "gambling" }], active: false },
    { account_id: "x-legiit", operations: ["x.search.recent"], exclusions: [], active: true },
  ]);
  expect(await h.su(`select control, enabled from ov.review_controls order by control`)).toEqual(controls);
  expect((await h.su(`select actor, detail->>'via' as via from ov.audit_log where action = 'grant.set'`)) as any[]).toEqual([{ actor: "development-session", via: expect.stringContaining("Forum posting on") }]);
}, 60_000);
