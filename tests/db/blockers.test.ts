// The blockers model: what cannot go ahead is grouped by the one thing it waits for, each group says what is missing
// and who resolves it, and groups are ranked by what resolving them would let go ahead. The diagnosis runs the same
// planning code selection runs, so it agrees with what selection records.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { freshDb, type TestDb } from "../support/db";
import { bootstrap } from "../../src/db/bootstrap";
import { TEST_HOST } from "../support/harness";
import { resolveSession, webTx, type WebSession } from "../../src/web/session";
import { integrationFacts, integrationViews } from "../../src/web/dashboard/integrations";
import { blockers, integrationRanking, NEVER_RECOMMENDED } from "../../src/web/dashboard/blockers";
import { NOT_READY, seedAccount, seedBlogImprovement, seedCampaign, seedOpportunity } from "../support/briefing-seed";
import { familyWorld } from "../families/kit";

const NOW = new Date("2027-01-04T12:00:00Z");
let t: TestDb;
let owner: WebSession;

const read = () =>
  webTx(t.db, owner, async (c) => {
    const views = integrationViews(await integrationFacts(c, {}, []));
    return { views, b: await blockers(c, NOW, views) };
  });

beforeAll(async () => {
  t = await freshDb();
  const c = await t.su.connect();
  try {
    await bootstrap(c, { env: "test", projectRef: t.name, host: TEST_HOST, now: NOW });
  } finally {
    c.release();
  }
  // As production stands: X and the forum are connected for reading only; nothing may publish or send.
  await seedAccount(t.su, { id: "x-legiit", channel: "x", provider: "x", signIn: "x", name: "@legiit", operations: ["x.search.recent"] });
  await seedAccount(t.su, { id: "forum-legiit", channel: "forum", provider: "discourse", name: "legiit_team", operations: ["discourse.latest.read"] });
  owner = (await resolveSession(t.db, { authUserId: "owner", email: "owner@example.test", aal: "aal1" }))!;
  for (let i = 0; i < 6; i++) await seedBlogImprovement(t.su, { slug: `guide-${i}`, title: `The Local SEO Guide For 202${i}`, reasons: ["dated_title"], impressions: 100 * (i + 1), clicks: i, now: NOW });
  for (let i = 0; i < 3; i++) await seedOpportunity(t.su, { key: `post-${i}`, family: "09-organic-social", angle: `Buyers keep asking how to brief an SEO freelancer (${i})`, products: ["marketplace"], score: 0.6, now: NOW });
  for (let i = 0; i < 2; i++) await seedOpportunity(t.su, { key: `mail-${i}`, family: "15-outreach", workKind: "cold_outreach", angle: `A resource page on hiring freelancers omits Legiit (${i})`, products: ["marketplace"], score: 0.5, meta: { contact: `editor${i}@example.test`, sequenceKind: "cold_outreach", pageUrl: `https://resources.example/${i}` }, now: NOW });
  await seedOpportunity(t.su, { key: "reply-0", family: "12-community", workKind: "reply", angle: "Answer: which SEO service fits a new shop?", products: ["marketplace"], score: 0.55, meta: { topicId: "t1", threadId: "t1" }, now: NOW });
});
afterAll(async () => t?.drop());

describe("grouping", () => {
  it("groups by the one thing each piece waits for, with the seven parts and the pieces behind it", async () => {
    const { b } = await read();
    expect(b.open).toBe(12);
    expect(b.blocked).toBe(12);
    expect(b.queued).toBe(0);
    const by = Object.fromEntries(b.groups.map((g) => [g.key, g]));
    expect(Object.keys(by).sort()).toEqual(["integration:blog", "integration:forum:discourse.posts.reply", "integration:gmail:gmail.messages.send", "integration:x:x.posts.create"]);

    const blog = by["integration:blog"]!;
    expect(blog).toMatchObject({ kind: "developer", integration: "blog", count: 6, title: "The Legiit blog cannot be published to yet" });
    expect(blog.who.resolver).toBe("developer");
    expect(blog.what).toBe("6 improvements to published articles");
    expect(blog.unlocks).toMatch(/6 improvements to published articles can move forward/);
    // Review B is on: resolving the dependency releases nothing by itself.
    expect(blog.unlocks).toMatch(/checks each waiting piece again/);
    expect(blog.unlocks).toMatch(/approves the exact before and after/);
    expect(blog.action).toEqual({ label: "See what the developers need", href: "/settings/developers" });

    const x = by["integration:x:x.posts.create"]!;
    expect(x).toMatchObject({ kind: "permission", integration: "x", operation: "x.posts.create", count: 3, title: "No account may publish posts on X" });
    expect(x.missing).toMatch(/X is connected as "@legiit", but nobody has allowed it to publish posts/);
    expect(x.how.join(" ")).toMatch(/Tick "Publish an original post"/);
    expect(x.how.join(" ")).toMatch(/Save permissions/);
    expect(x.action).toEqual({ label: "Choose permissions for X", href: "/accounts/x#permissions" });
    expect(x.who).toMatchObject({ resolver: "owner" });
    // The other networks that could carry a post are named, never Bluesky or a Meta network.
    expect(x.alternatives).toContain("LinkedIn");
    for (const no of ["Bluesky", "Facebook and Instagram", "Threads"]) expect(x.alternatives).not.toContain(no);

    const mail = by["integration:gmail:gmail.messages.send"]!;
    expect(mail).toMatchObject({ kind: "connection", count: 2, title: "No account may send first emails" });
    expect(mail.missing).toBe("No Gmail account is connected.");
    expect(mail.action!.href).toBe("/accounts/gmail");
    expect(mail.how.join(" ")).toMatch(/Connecting alone allows nothing/);

    const forum = by["integration:forum:discourse.posts.reply"]!;
    expect(forum).toMatchObject({ kind: "permission", count: 1, title: "No account may reply on the Legiit forum" });
    expect(forum.unlocks).toMatch(/approves every reply before it is sent/);

    // Every group carries all seven parts and its pieces, each leading to its own record.
    for (const g of b.groups) {
      for (const part of [g.wants, g.missing, g.why, g.who.text, g.unlocks, g.meanwhile]) expect(part.length).toBeGreaterThan(10);
      expect(g.how.length).toBeGreaterThan(0);
      expect(g.pieces).toHaveLength(g.count);
      expect(g.pieces.every((p) => /^\/opportunities\/[0-9a-f-]{36}$/.test(p.href) && p.recorded !== null)).toBe(true);
      expect(g.valueBasis).toMatch(/waiting/);
    }
    // The raw recorded sentence is kept for the technical details and is never a title or a part.
    expect(JSON.stringify(b.groups.map((g) => [g.title, g.wants, g.missing, g.why, g.who, g.how, g.unlocks, g.meanwhile]))).not.toMatch(/granted channel|verified destination/);
    expect(x.pieces[0]!.recorded).toBe(NOT_READY);
  });

  it("ranks by what resolving each would let go ahead: pieces weighted by recorded score and product priority", async () => {
    const { b } = await read();
    // 3 primary posts at 0.6 (1.8) outrank 6 unassigned improvements at 0.4 with the eligible weight 0.5 (1.2).
    expect(b.groups.map((g) => g.key)).toEqual(["integration:x:x.posts.create", "integration:blog", "integration:gmail:gmail.messages.send", "integration:forum:discourse.posts.reply"]);
    expect(b.groups.map((g) => Math.round(g.value * 100) / 100)).toEqual([1.8, 1.2, 1, 0.55]);
    expect(b.basis).toMatch(/weighted by the score Overvoid recorded/);
    // More waiting pieces move a group up: nothing else changed.
    for (let i = 6; i < 12; i++) await seedBlogImprovement(t.su, { slug: `guide-${i}`, title: `Etsy SEO tools ${i}`, reasons: ["no_internal_links"], now: NOW });
    const again = (await read()).b;
    expect(again.groups[0]!.key).toBe("integration:blog");
    expect(again.groups[0]!.count).toBe(12);
  });

  it("a piece that has never been scored counts at the average, and is never treated as worthless", async () => {
    await seedOpportunity(t.su, { key: "post-new", family: "09-organic-social", angle: "A need found a minute ago", products: ["marketplace"], score: null, state: "detected", reason: null, now: NOW });
    const x = (await read()).b.groups.find((g) => g.key === "integration:x:x.posts.create")!;
    expect(x.count).toBe(4);
    expect(x.pieces.find((p) => p.title === "A need found a minute ago")).toMatchObject({ score: null, recorded: null });
    expect(x.value).toBeGreaterThan(1.8);
    expect(x.valueBasis).toMatch(/1 piece not scored yet counts at the average score/);
  });
});

describe("what a person is never asked to do", () => {
  it("never puts Bluesky or a Meta network forward, even when one is the nearest", async () => {
    // A Facebook Page is connected for reading only, exactly as near as X is.
    await seedAccount(t.su, { id: "fb-legiit", channel: "facebook", provider: "facebook", signIn: "meta", name: "Legiit Page", operations: ["facebook.page.comments.read"] });
    const { b } = await read();
    expect(b.groups.some((g) => g.integration !== null && NEVER_RECOMMENDED.has(g.integration))).toBe(false);
    const ranking = integrationRanking(b);
    expect(ranking.map((r) => r.integration)).toEqual(["blog", "x", "gmail", "forum"]);
    expect(ranking[0]).toMatchObject({ title: "Legiit blog", pieces: 12, text: "12 improvements to published articles wait for it." });
    expect(ranking[1]).toMatchObject({ pieces: 4, text: "4 posts for X wait for it.", action: { href: "/accounts/x#permissions" } });
  });

  it("pieces only a parked network could carry are named as parked, with nothing to click", async () => {
    await seedOpportunity(t.su, { key: "fb-only", family: "09-organic-social", angle: "A post for the Page only", products: ["marketplace"], accountId: "fb-legiit", now: NOW });
    const g = (await read()).b.groups.find((x) => x.kind === "parked")!;
    expect(g).toMatchObject({ count: 1, action: null, integration: null });
    expect(g.who.resolver).toBe("nobody");
    expect(g.missing).toMatch(/you asked that Bluesky and Meta's networks not be connected/);
    // Parked work never outranks something a person can resolve.
    expect((await read()).b.groups.at(-1)!.kind).toBe("parked");
  });
});

describe("what selection recorded", () => {
  it("groups by the operations selection recorded the piece needs, in place of working them out again", async () => {
    const w = await familyWorld();
    await seedAccount(w.h.t.su, { id: "x-legiit", channel: "x", provider: "x", signIn: "x", name: "@legiit", operations: ["x.search.recent"] });
    await seedAccount(w.h.t.su, { id: "forum-legiit", channel: "forum", provider: "discourse", name: "legiit_team", operations: ["discourse.latest.read"] });
    const s = await w.session("owner");
    const now = w.h.clock.now();
    // Worked out here, this original piece could go to X. Selection recorded that only a forum topic carries it.
    await seedOpportunity(w.h.t.su, { key: "topic-only", family: "09-organic-social", angle: "A question for existing customers", products: ["marketplace"], now, decision: { needs: { operations: [{ channel: "forum", operation: "discourse.topics.create", kind: "original" }], destination: false } } });
    // A record with nothing in it says permission is not what the piece waits for; it is then worked out here.
    await seedOpportunity(w.h.t.su, { key: "x-post", family: "09-organic-social", angle: "A post for X", products: ["marketplace"], now, decision: { needs: { operations: [], destination: false } } });
    const b = await webTx(w.h.t.db, s, async (c) => blockers(c, now, integrationViews(await integrationFacts(c, {}, []))));
    expect(b.groups.map((g) => [g.key, g.count]).sort()).toEqual([["integration:forum:discourse.topics.create", 1], ["integration:x:x.posts.create", 1]]);
    expect(b.groups.find((g) => g.integration === "forum")).toMatchObject({ kind: "permission", title: "No account may start topics on the Legiit forum", what: "1 forum topic" });
  });

  it("counts apart what is held on purpose: a request kept as evidence and a campaign that waits for a decision", async () => {
    const w = await familyWorld();
    await seedAccount(w.h.t.su, { id: "x-legiit", channel: "x", provider: "x", signIn: "x", name: "@legiit", operations: ["x.search.recent"] });
    const s = await w.session("owner");
    const now = w.h.clock.now();
    await seedOpportunity(w.h.t.su, { key: "one-thread", family: "09-organic-social", angle: "Someone asks where to find a logo designer", products: ["marketplace"], now, reason: "kept as evidence: one person's request on reddit.com, which Overvoid cannot answer there; a broadcast post about one person's thread is not made, and the strategy reads the request with the rest of the evidence" });
    const proposal = await seedCampaign(w.h.t.su, { key: "seo-audits", title: "SEO audits for shop owners" });
    const approved = await seedCampaign(w.h.t.su, { key: "command-center", title: "Command Center for agencies", state: "approved" });
    const declined = await seedCampaign(w.h.t.su, { key: "old-idea", title: "An idea that was turned down", state: "declined" });
    const piece = (campaignId: string, key: string) =>
      seedOpportunity(w.h.t.su, { key, family: "09-organic-social", angle: `A campaign post (${key})`, products: ["marketplace"], now, reason: "written as a private draft: its campaign is a proposal until a person approves it", decision: { campaign: "proposed" }, meta: { campaignAsset: true, campaignId, campaignKey: key, form: "post" } });
    await piece(proposal, "p1");
    await piece(proposal, "p2");
    await piece(approved, "a1");
    await piece(declined, "d1");
    const b = await webTx(w.h.t.db, s, async (c) => blockers(c, now, integrationViews(await integrationFacts(c, {}, []))));
    expect(b.kept).toBe(1);
    expect(b.proposed).toEqual([{ id: proposal, key: "seo-audits", title: "SEO audits for shop owners", pieces: 2, ready: false }]);
    // Only the approved campaign's piece waits for something a person can resolve; nothing else is called blocked.
    expect(b.groups.map((g) => [g.key, g.pieces.map((p) => p.title)])).toEqual([["integration:x:x.posts.create", ["A campaign post (a1)"]]]);
    expect(b.blocked).toBe(1);
  });
});

describe("pages and Overvoid's own reads", () => {
  it("a piece whose page failed its check waits for the page, not for a permission", async () => {
    await t.su.query(`insert into ov.destinations (url, destination_class, destination_group, product, status, failure) values ('https://legiit.com/leads', 'buyer', 'legiit_leads', 'legiit_leads', 'failing', 'the page shows no offer')`);
    await seedOpportunity(t.su, { key: "leads-0", family: "15-outreach", workKind: "cold_outreach", angle: "A directory of lead tools omits Legiit Leads", products: ["legiit_leads"], destinationUrl: "https://legiit.com/leads", meta: { contact: "x@example.test", sequenceKind: "cold_outreach" }, now: NOW });
    const g = (await read()).b.groups.find((x) => x.key === "integration:gmail:gmail.messages.send")!;
    // Gmail comes first; the page is named as the second thing the piece needs.
    expect(g.pieces.find((p) => p.title.includes("Legiit Leads"))!.also).toBe("The page it links to also has to pass its check.");
  });

  it("with the permission given, the same piece is a page blocker with the developer as resolver", async () => {
    const w = await familyWorld();
    await seedAccount(w.h.t.su, { id: "x-legiit", channel: "x", provider: "x", signIn: "x", name: "@legiit", operations: ["x.search.recent", "x.posts.create"] });
    await w.h.su(`insert into ov.destinations (url, destination_class, destination_group, product, status, failure) values ('https://legiit.com/leads', 'buyer', 'legiit_leads', 'legiit_leads', 'failing', 'the page shows no offer')`);
    const s = await w.session("owner");
    const now = w.h.clock.now();
    await seedOpportunity(w.h.t.su, { key: "leads-post", family: "09-organic-social", angle: "A post about finding leads", products: ["legiit_leads"], destinationUrl: "https://legiit.com/leads", now });
    await seedOpportunity(w.h.t.su, { key: "plain-post", family: "09-organic-social", angle: "A post with no link", products: ["marketplace"], now });
    const b = await webTx(w.h.t.db, s, async (c) => blockers(c, now, integrationViews(await integrationFacts(c, {}, []))));
    // The link-free post can go ahead: it only waits its turn, so it is not a blocker.
    expect(b.queued).toBe(1);
    expect(b.groups).toHaveLength(1);
    expect(b.groups[0]).toMatchObject({ key: "page:legiit_leads", kind: "page", title: "No verified buyer page for Legiit Leads", count: 1 });
    expect(b.groups[0]!.missing).toMatch(/1 page failed Overvoid's check as a visitor sees it: the page shows no offer/);
    expect(b.groups[0]!.who.resolver).toBe("developer");
  });

  it("agrees with selection: what selection holds as not ready is what the model explains", async () => {
    const w = await familyWorld();
    await seedAccount(w.h.t.su, { id: "x-legiit", channel: "x", provider: "x", signIn: "x", name: "@legiit", operations: ["x.search.recent"] });
    const s = await w.session("owner");
    // Findings enter through the real ingestion; selection scores them and records its own reason.
    await w.ingest("09-organic-social", [{ kind: "recurring_need", summary: "Shop owners ask how to judge an SEO audit before paying for one", products: ["marketplace"] }]);
    await w.ingest("04-seo", [{ kind: "dated_title", summary: `"The Local SEO Guide For 2024" still presents 2024 as current`, url: "https://legiit.com/blog/local-seo-guide", meta: { title: "The Local SEO Guide For 2024", body: "Advice." } }]);
    await w.run(2);
    const held = await w.q(`select work_kind, decision->>'reason' as reason from ov.opportunities where state = 'scored' order by work_kind`);
    expect(held).toEqual([{ work_kind: "modify_published", reason: "not ready: waiting for a read of the live page and its revision" }, { work_kind: "original", reason: NOT_READY }]);
    const now = w.h.clock.now();
    const b = await webTx(w.h.t.db, s, async (c) => blockers(c, now, integrationViews(await integrationFacts(c, {}, []))));
    expect(b.groups.map((g) => [g.key, g.count])).toEqual([["integration:x:x.posts.create", 1], ["integration:blog", 1]]);
    // The private preview selection had written for the post is counted, and stays unsendable.
    const x = b.groups[0]!;
    const previews = (await w.q(`select count(*)::int as n from ov.work_orders where state = 'preview'`))[0].n;
    expect(x.drafted).toBe(previews);
    if (previews) expect(x.meanwhile).toMatch(/private draft .* already written and can never be sent/);
  });
});
