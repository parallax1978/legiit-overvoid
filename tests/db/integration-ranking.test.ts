// Which integration Overvoid recommends next (src/app/_ui/attention.ts). It used to be the first partially set-up
// integration in the registry's order. Now it is the one prepared work waits for, the most valuable first, each with
// the number of pieces behind it; nothing is recommended that nothing waits for, and never Bluesky or a Meta network.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { freshDb, type TestDb } from "../support/db";
import { bootstrap } from "../../src/db/bootstrap";
import { TEST_HOST } from "../support/harness";
import { resolveSession, webTx, type WebSession } from "../../src/web/session";
import { integrationFacts, integrationViews } from "../../src/web/dashboard/integrations";
import { attention, setupNeeds } from "../../src/app/_ui/attention";
import { blockers, integrationRanking, NEVER_RECOMMENDED } from "../../src/web/dashboard/blockers";
import { INTEGRATIONS } from "../../src/connections/integrations";
import { seedAccount, seedBlogImprovement, seedOpportunity } from "../support/briefing-seed";

const NOW = new Date("2027-01-04T12:00:00Z");
let t: TestDb;
let owner: WebSession;
const needs = () => webTx(t.db, owner, async (c) => (await attention(c, owner, NOW, integrationViews(await integrationFacts(c, {}, [])))).setup);

beforeAll(async () => {
  t = await freshDb();
  const c = await t.su.connect();
  try {
    await bootstrap(c, { env: "test", projectRef: t.name, host: TEST_HOST, now: NOW });
  } finally {
    c.release();
  }
  await seedAccount(t.su, { id: "x-legiit", channel: "x", provider: "x", signIn: "x", name: "@legiit", operations: ["x.search.recent"] });
  owner = (await resolveSession(t.db, { authUserId: "owner", email: "owner@example.test", aal: "aal1" }))!;
});
afterAll(async () => t?.drop());

describe("analytics", () => {
  it("asks for Legiit's own Matomo by name until it is connected, and says traffic is untracked only while nothing else is read", async () => {
    const matomo = async () => (await needs()).find((n) => n.id === "matomo");
    expect(await matomo()).toMatchObject({ title: "Connect Legiit's Matomo", link: { href: "/accounts/matomo", label: "Connect Matomo" } });
    expect((await matomo())!.text).toMatch(/^Traffic is untracked\. Overvoid then reads visits, orders and revenue from the analytics Legiit already runs/);
    expect((await needs()).map((n) => n.id)).not.toContain("tracking");
  });
});

describe("what is recommended", () => {
  it("recommends nothing in particular when nothing prepared waits for an account", async () => {
    const setup = await needs();
    expect(setup.map((n) => n.id)).toEqual(["publishing", "matomo"]);
    // X is the first partially set-up integration in the list. That alone is no reason to recommend it.
    expect(setup[0]).toMatchObject({ title: "Nothing may publish or send yet", link: { href: "/accounts?show=publishing" } });
    expect(JSON.stringify(setup)).not.toMatch(/\bX\b/);
  });

  it("the integration the most valuable work waits for comes first, whatever its place in the list", async () => {
    // One piece waits for X, which is first in the list and already connected. Ten better ones wait for the forum.
    await seedOpportunity(t.su, { key: "x-0", family: "09-organic-social", angle: "A post", products: ["legiit_leads"], score: 0.2, now: NOW, decision: { needs: { operations: [{ channel: "x", operation: "x.posts.create", kind: "original" }], destination: false } } });
    await seedAccount(t.su, { id: "forum-legiit", channel: "forum", provider: "discourse", name: "legiit_team", operations: ["discourse.latest.read"] });
    for (let i = 0; i < 10; i++) await seedOpportunity(t.su, { key: `reply-${i}`, family: "12-community", workKind: "reply", angle: `Answer a buyer's question (${i})`, products: ["marketplace"], score: 0.7, meta: { topicId: `t${i}`, threadId: `t${i}` }, now: NOW });
    const setup = await needs();
    expect(setup.map((n) => n.id)).toEqual(["unlock-forum", "unlock-x", "matomo"]);
    expect(setup[0]).toEqual({ id: "unlock-forum", icon: "key", tone: "brand", title: "No account may reply on the Legiit forum", text: "10 forum replies wait for it.", link: { href: "/accounts/forum#permissions", label: "Choose permissions for Legiit forum" } });
    expect(setup[1]).toMatchObject({ title: "No account may publish posts on X", text: "1 post for X waits for it." });
    expect(INTEGRATIONS.findIndex((i) => i.id === "x")).toBeLessThan(INTEGRATIONS.findIndex((i) => i.id === "forum"));
  });

  it("an integration Legiit's developers have to build is recommended by the same measure", async () => {
    for (let i = 0; i < 40; i++) await seedBlogImprovement(t.su, { slug: `article-${i}`, title: `Article ${i}`, reasons: ["no_internal_links"], score: 0.6, now: NOW });
    const setup = await needs();
    expect(setup.map((n) => n.id)).toEqual(["unlock-blog", "unlock-forum", "unlock-x", "matomo"]);
    expect(setup[0]).toMatchObject({ icon: "code", title: "The Legiit blog cannot be published to yet", text: "40 improvements to published articles wait for it.", link: { href: "/settings/developers", label: "See what the developers need" } });
  });

  it("never Bluesky or a Meta network, even when one is connected and work waits for it alone", async () => {
    await seedAccount(t.su, { id: "fb-legiit", channel: "facebook", provider: "facebook", signIn: "meta", name: "Legiit Page", operations: ["facebook.page.comments.read"] });
    await seedAccount(t.su, { id: "bsky-legiit", channel: "bluesky", provider: "bluesky", name: "legiit.bsky.social", operations: ["bluesky.notifications.read"] });
    for (let i = 0; i < 60; i++) await seedOpportunity(t.su, { key: `fb-${i}`, family: "09-organic-social", angle: `A post for the Page (${i})`, products: ["marketplace"], score: 0.9, accountId: i % 2 ? "fb-legiit" : "bsky-legiit", now: NOW });
    const { setup, ranking } = await webTx(t.db, owner, async (c) => {
      const views = integrationViews(await integrationFacts(c, {}, []));
      const b = await blockers(c, NOW, views);
      return { setup: (await attention(c, owner, NOW, views, b)).setup, ranking: integrationRanking(b) };
    });
    expect(setup.map((n) => n.id)).toEqual(["unlock-blog", "unlock-forum", "unlock-x", "matomo"]);
    expect(ranking.some((r) => NEVER_RECOMMENDED.has(r.integration))).toBe(false);
    expect(JSON.stringify(setup)).not.toMatch(/Facebook|Instagram|Threads|Bluesky|Meta/);
    // Every recommendation carries its numbers, and each is an integration with pieces behind it.
    for (const r of ranking) expect(r.pieces).toBeGreaterThan(0);
    expect(setupNeeds(ranking).every((n) => /^\d[\d,]* .* waits? for it\.$/.test(n.text))).toBe(true);
  });
});

describe("analytics, once something is read", () => {
  it("still asks for Matomo beside another source, without calling traffic untracked; connected, it asks no more", async () => {
    await seedAccount(t.su, { id: "ga4-legiit", channel: "analytics", provider: "ga4", signIn: "google", name: "Legiit", operations: ["ga4.sessions.read"] });
    const beside = (await needs()).find((n) => n.id === "matomo")!;
    expect(beside.title).toBe("Connect Legiit's Matomo");
    expect(beside.text).not.toMatch(/untracked/);
    await seedAccount(t.su, { id: "matomo-legiit", channel: "analytics", provider: "matomo", name: "Legiit", operations: ["matomo.visits.read"] });
    const ids = (await needs()).map((n) => n.id);
    expect(ids).not.toContain("matomo");
    expect(ids).not.toContain("tracking");
  });
});
