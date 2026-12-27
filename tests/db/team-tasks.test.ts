// The team-tasks job: assignments for people, each from a record that shows a person is needed. One task for the
// developers' blog interface with the handoff, one per permission that real pieces wait for, one per kind of ticket,
// and a small number of editorial briefs ranked by search evidence. It never duplicates, never reopens what a person
// closed, checks finished tasks itself where it can, and closes a task whose need went away.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { freshDb, type TestDb } from "../support/db";
import { bootstrap } from "../../src/db/bootstrap";
import { TEST_HOST } from "../support/harness";
import { BRIEFS_AT_ONCE, syncTeamTasks, type TeamTasksResult } from "../../src/engine/pipeline/team-tasks";
import { seedAccount, seedArticleReading, seedBlogImprovement, seedOpportunity, seedPageReading, seedSearchFinding, seedTicket } from "../support/briefing-seed";
import { familyWorld } from "../families/kit";

const NOW = new Date("2027-01-04T12:00:00Z");
const later = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000);
let t: TestDb;

const sync = (at = NOW): Promise<TeamTasksResult> => t.db.tx("ov_app", (c) => syncTeamTasks(c, at, { env: {}, evidenceClass: "simulated" }));
const tasks = async (where = "true") => (await t.su.query(`select key, title, department, state, value::float as value, value_basis, body, source, verify, verification, assignee from ov.team_tasks where ${where} order by department, value desc nulls last, key`)).rows;
const task = async (key: string) => (await tasks(`key = '${key}'`))[0];
const articles = [
  { slug: "local-seo-guide", title: "The Local SEO Guide For 2024", reasons: ["dated_title"], impressions: 4200, clicks: 96, position: 7.2 },
  { slug: "etsy-seo-tools", title: "Etsy SEO Tools", reasons: ["no_internal_links"], impressions: 3100, clicks: 40, position: 9.5 },
  { slug: "hire-a-copywriter", title: "How To Hire A Copywriter", reasons: ["no_internal_links"], impressions: 2500, clicks: 61, position: 6.1 },
  { slug: "link-building-2023", title: "Link Building In 2023", reasons: ["dated_title", "no_internal_links"], impressions: 1800, clicks: 12, position: 11 },
  { slug: "logo-design-costs", title: "What Logo Design Costs", reasons: ["no_internal_links"], impressions: 900, clicks: 30, position: 5 },
  { slug: "podcast-editing", title: "Podcast Editing Basics", reasons: ["no_internal_links"], impressions: 400, clicks: 3, position: 14 },
  { slug: "youtube-thumbnails", title: "YouTube Thumbnails That Work", reasons: ["no_internal_links"], impressions: 120, clicks: 1, position: 21 },
  { slug: "never-measured", title: "An Article Search Has Not Reported", reasons: ["no_internal_links"], impressions: null, clicks: null, position: null },
];
const ogPages = Array.from({ length: 12 }, (_, i) => `https://legiit.com/categories/og-${i}`);

beforeAll(async () => {
  t = await freshDb();
  const c = await t.su.connect();
  try {
    await bootstrap(c, { env: "test", projectRef: t.name, host: TEST_HOST, now: NOW });
  } finally {
    c.release();
  }
  await seedAccount(t.su, { id: "x-legiit", channel: "x", provider: "x", signIn: "x", name: "@legiit", operations: ["x.search.recent"] });
  for (const a of articles) await seedBlogImprovement(t.su, { ...a, now: NOW });
  for (let i = 0; i < 3; i++) await seedOpportunity(t.su, { key: `post-${i}`, family: "09-organic-social", angle: `Buyers ask how to brief an SEO freelancer (${i})`, products: ["marketplace"], score: 0.6, now: NOW });
  for (let i = 0; i < 2; i++) await seedOpportunity(t.su, { key: `mail-${i}`, family: "15-outreach", workKind: "cold_outreach", angle: `A resource page omits Legiit (${i})`, products: ["marketplace"], score: 0.5, meta: { contact: `editor${i}@example.test`, sequenceKind: "cold_outreach" }, now: NOW });
  for (const url of ogPages) {
    await seedPageReading(t.su, { url, issues: ["relative_og_url"], at: later(-30) });
    await seedTicket(t.su, { kind: "relative_og_url", url, detail: { summary: `relative og url on ${url}`, quote: `relative_og_url: og:url is "${new URL(url).pathname}" (the Open Graph URL type is a URL using http:// or https://, ogp.me)` }, at: later(-29) });
  }
  for (const [i, impressions] of [300, 2400, 900].entries()) await seedTicket(t.su, { kind: "seo_low_ctr", url: `https://legiit.com/categories/ctr-${i}`, detail: { summary: "fewer clicks than the site's own rate", quote: `CTR 0.5% vs 3.1% expected; ${impressions} impressions` }, at: later(-29) });
  // Waiting for Overvoid's own page check, and a gap in the catalog: neither is work for a person.
  await seedTicket(t.su, { kind: "unverified_destination", url: "https://legiit.com/seller/new-service", at: later(-29) });
  await seedTicket(t.su, { kind: "demand_without_supply", url: "https://legiit.com/search?q=drone+footage", at: later(-29) });
});
afterAll(async () => t?.drop());

describe("what becomes a task", () => {
  it("writes one task per need, each from a record, with the eight parts of an assignment", async () => {
    const r = await sync();
    const all = await tasks();
    expect(r).toMatchObject({ current: all.length, created: all.length, closed: 0, verified: 0, ticketsClosed: 0 });
    expect(all.map((x) => [x.department, x.key.replace(/^brief:.*/, "brief")])).toEqual([
      ["developer", "ticket:relative_og_url"],
      ["developer", "blocker:integration:blog"],
      ["marketer", "ticket:seo_low_ctr"],
      ["owner", "blocker:integration:x:x.posts.create"],
      ["owner", "blocker:integration:gmail:gmail.messages.send"],
      ...Array.from({ length: BRIEFS_AT_ONCE }, () => ["writer", "brief"]),
    ]);
    for (const x of all) {
      for (const part of ["problem", "importance", "expected", "unlocks", "meanwhile"]) expect(String(x.body[part]).length, `${x.key} ${part}`).toBeGreaterThan(15);
      for (const part of ["evidence", "instructions", "criteria", "urls"]) expect(x.body[part].length, `${x.key} ${part}`).toBeGreaterThan(0);
      expect(x.value_basis.length).toBeGreaterThan(10);
      expect(x.state).toBe("open");
      // Nothing a person reads carries the sentence selection records, a table name or an id.
      expect(JSON.stringify([x.title, x.body, x.value_basis])).not.toMatch(/granted channel|verified destination|ov\.[a-z_]+|modify_published|site_issue/);
    }
    expect(all.some((x) => /unverified|demand/.test(x.key))).toBe(false);
  });

  it("the blog interface: a task for the developers with the handoff, impossible to mistake for anything else", async () => {
    const blog = await task("blocker:integration:blog");
    expect(blog).toMatchObject({ department: "developer", title: "Build the blog publishing interface: 8 improvements to published articles wait for it", source: { kind: "handoff", ref: "integration:blog" }, verify: { kind: "integration", integration: "blog" } });
    expect(blog.body.problem).toMatch(/Legiit's blog has no publishing interface/);
    const steps = blog.body.instructions.join("\n");
    for (const part of ["POST /posts", "POST /posts/{id}/publish", "PUT /posts/{id}", "GET /posts/{id}/revisions", "POST /posts/{id}/rollback", "GET /posts/{id}", "blog.posts:read", "blog.posts:write", "Idempotency-Key", "If-Match", "--interface blog", "password manager"]) expect(steps).toContain(part);
    expect(blog.body.urls.map((u: { url: string }) => u.url)).toEqual(expect.arrayContaining(["/settings/developers", "/accounts/blog", "docs/LEGIIT-OVERVOID-DEVELOPER-HANDOFF.md", "docs/contracts/blog-api.md"]));
    expect(blog.body.unlocks).toMatch(/approves the exact before and after/);
    // What the task says to build is what the contract in the repository says.
    const contract = readFileSync(path.join(import.meta.dirname, "../../docs/contracts/blog-api.md"), "utf8");
    for (const call of ["`POST /posts`", "`POST /posts/{id}/publish`", "`PUT /posts/{id}`", "`GET /posts/{id}/revisions`", "`POST /posts/{id}/rollback`", "`GET /posts/{id}`", "GET /posts?externalRef=", "412 revision_mismatch", "https://legiit.com/api/overvoid/blog/v1"]) expect(contract).toContain(call);
    const handoff = readFileSync(path.join(import.meta.dirname, "../../docs/LEGIIT-OVERVOID-DEVELOPER-HANDOFF.md"), "utf8");
    expect(handoff).toMatch(/\| 2 \| \*\*Blog publishing interface\*\*/);
    expect(handoff).toContain("## 1. Message to send");
  });

  it("tickets: one task per kind, for the right people, with example pages and what Overvoid saw", async () => {
    const og = await task("ticket:relative_og_url");
    expect(og).toMatchObject({ department: "developer", title: "Give 12 pages a full share address", value: 12, verify: { kind: "tickets", ticketKind: "relative_og_url" }, source: { kind: "ticket_group", ref: "relative_og_url" } });
    expect(og.value_basis).toBe("12 pages affected. Overvoid found each one by opening the page as a visitor does.");
    expect(og.body.evidence).toHaveLength(10); // the count, eight examples, and where the rest are
    expect(og.body.evidence[1]).toEqual({ text: 'legiit.com/categories/og-0: og:url is "/categories/og-0" (the Open Graph URL type is a URL using http:// or https://, ogp.me)', url: ogPages[0] });
    expect(og.body.evidence[9].text).toBe("And 4 more. The full list is in Overvoid under Settings, For developers.");
    expect(og.body.instructions[0]).toBe("Set og:url to the page's full address, starting with https://legiit.com/.");
    const ctr = await task("ticket:seo_low_ctr");
    expect(ctr).toMatchObject({ department: "marketer", value: 3, verify: { kind: "none" } });
    // The page most searchers see comes first, in words a marketer reads.
    expect(ctr.body.evidence[1].text).toBe("legiit.com/categories/ctr-1: shown 2,400 times in search and opened 0.5% of the time. Legiit pages at the same position get 3.1%.");
  });

  it("permissions: one task for the owner per permission real pieces wait for, with the exact clicks", async () => {
    const x = await task("blocker:integration:x:x.posts.create");
    expect(x).toMatchObject({ department: "owner", title: "No account may publish posts on X", source: { kind: "blocker", ref: "integration:x:x.posts.create" }, verify: { kind: "grant", operation: "x.posts.create", identity: "legiit" } });
    expect(x.body.instructions).toEqual(["Open Accounts, then X, and go to Permissions.", 'Tick "Publish an original post".', 'Press "Save permissions".', "Overvoid confirms the permission works within a few minutes."]);
    expect(x.body.urls[0]).toEqual({ label: "Choose permissions for X", url: "/accounts/x#permissions" });
    expect(x.body.evidence[0].text).toBe("3 posts for X wait for this.");
    expect(x.body.evidence[1].url).toMatch(/^\/opportunities\/[0-9a-f-]{36}$/);
    const mail = await task("blocker:integration:gmail:gmail.messages.send");
    expect(mail.title).toBe("No account may send first emails");
    expect(mail.body.problem).toBe("No Gmail account is connected.");
  });

  it("editorial briefs: only the few most valuable, ranked by search evidence, and each says how many more are prepared", async () => {
    const briefs = await tasks(`source->>'kind' = 'editorial_brief'`);
    expect(briefs).toHaveLength(BRIEFS_AT_ONCE);
    expect(briefs.map((b) => [b.title, b.value])).toEqual([
      ["Editorial brief: The Local SEO Guide For 2024", 4200],
      ["Editorial brief: Etsy SEO Tools", 3100],
      ["Editorial brief: How To Hire A Copywriter", 2500],
      ["Editorial brief: Link Building In 2023", 1800],
      ["Editorial brief: What Logo Design Costs", 900],
    ]);
    const first = briefs[0];
    expect(first.department).toBe("writer");
    expect(first.value_basis).toBe("4,200 search impressions and 96 clicks in the latest reading. Number 1 of 8 prepared improvements, ranked by search impressions, then clicks; 1 article with no search reading comes last.");
    expect(first.body.meanwhile).toMatch(/^3 more improvements are prepared and stay in the backlog\. Overvoid keeps at most 5 briefs open at a time, a starting assumption/);
    expect(first.body.urls[0]).toEqual({ label: "The article", url: "https://legiit.com/blog/local-seo-guide" });
    expect(first.body.evidence[0].text).toBe("Google, latest reading (2027-01-04): 4,200 searchers saw it, 96 opened it, average position 7.2.");
    expect(first.body.instructions[0]).toMatch(/^The title presents an old year as current \("The Local SEO Guide For 2024"\)\. Bring the article up to date first/);
    expect(first.verify).toMatchObject({ kind: "page", url: "https://legiit.com/blog/local-seo-guide", reasons: ["dated_title"] });
    // A link suggestion never points a writer at a page that recruits sellers.
    expect(briefs[1].body.instructions[0]).toMatch(/Link only pages for buyers, never a page that invites people to sell on Legiit\./);
  });
});

describe("running it again", () => {
  it("writes nothing twice", async () => {
    const before = await tasks();
    const r = await sync(later(1));
    expect(r).toMatchObject({ created: 0, closed: 0, verified: 0 });
    const after = await tasks();
    expect(after.map((x) => x.key)).toEqual(before.map((x) => x.key));
    expect((await t.su.query(`select count(*)::int as n from ov.team_tasks where updated_at > $1`, [NOW])).rows[0].n).toBe(0);
  });

  it("a dismissed task stays dismissed, and the next most valuable article takes the free place", async () => {
    const dismissed = (await tasks(`title = 'Editorial brief: Etsy SEO Tools'`))[0];
    await t.su.query(`update ov.team_tasks set state = 'dismissed' where key = $1`, [dismissed.key]);
    await t.su.query(`update ov.team_tasks set state = 'dismissed' where key = 'ticket:seo_low_ctr'`);
    const r = await sync(later(2));
    expect(r.created).toBe(1);
    expect((await task(dismissed.key)).state).toBe("dismissed");
    expect((await task("ticket:seo_low_ctr")).state).toBe("dismissed");
    expect(await tasks(`key like 'ticket:seo_low_ctr%'`)).toHaveLength(1);
    const open = await tasks(`source->>'kind' = 'editorial_brief' and state = 'open'`);
    expect(open.map((b) => b.title)).toEqual(["Editorial brief: The Local SEO Guide For 2024", "Editorial brief: How To Hire A Copywriter", "Editorial brief: Link Building In 2023", "Editorial brief: What Logo Design Costs", "Editorial brief: Podcast Editing Basics"]);
    // An assigned task keeps its place and its assignee; what it says stays current.
    await t.su.query(`update ov.team_tasks set state = 'assigned', assignee = 'Sam' where key = $1`, [open[0].key]);
    await sync(later(3));
    expect(await task(open[0].key)).toMatchObject({ state: "assigned", assignee: "Sam" });
    expect(await tasks(`source->>'kind' = 'editorial_brief' and state in ('open', 'assigned')`)).toHaveLength(BRIEFS_AT_ONCE);
  });
});

describe("checking finished tasks", () => {
  const finish = (key: string, at: Date) => t.su.query(`update ov.team_tasks set state = 'done', completed_at = $2 where key = $1`, [key, at]);

  it("a permission: not yet while nothing is allowed, checked once it is", async () => {
    await finish("blocker:integration:x:x.posts.create", later(4));
    await finish("blocker:integration:gmail:gmail.messages.send", later(4));
    expect((await sync(later(5))).verified).toBe(0);
    const x = await task("blocker:integration:x:x.posts.create");
    expect(x).toMatchObject({ state: "done", verification: { ok: false, detail: "Not yet. No account on X is allowed to: publish an original post." } });
    // The same answer an hour later is not written again.
    await sync(later(6));
    expect((await task("blocker:integration:x:x.posts.create")).verification.at).toBe(x.verification.at);
    // The owner allows posting on X. Overvoid sees it on its next pass.
    await t.su.query(`update ov.grants set operations = operations || '{x.posts.create}' where account_id = 'x-legiit'`);
    await t.su.query(`insert into ov.capability_status (operation, account_id, status) values ('x.posts.create', 'x-legiit', 'tested_in_sandbox')`);
    expect((await sync(later(7))).verified).toBe(1);
    expect(await task("blocker:integration:x:x.posts.create")).toMatchObject({ state: "verified", verification: { ok: true, detail: '"Publish an original post" is allowed on "@legiit". Overvoid has confirmed that it works.' } });
    expect((await task("blocker:integration:gmail:gmail.messages.send")).state).toBe("done");
    // Nothing was released by the job: the pieces that waited are still held, for selection to read again.
    expect((await t.su.query(`select count(*)::int as n from ov.opportunities where family = '09-organic-social' and state = 'scored'`)).rows[0].n).toBe(3);
    expect((await t.su.query(`select count(*)::int as n from ov.work_orders`)).rows[0].n).toBe(0);
  });

  it("pages: waits for the next read, says what is still broken, closes the tickets that are fixed", async () => {
    await finish("ticket:relative_og_url", later(8));
    await sync(later(9));
    expect(await task("ticket:relative_og_url")).toMatchObject({ state: "done", verification: { ok: false, pending: true, detail: "Not checked yet. Overvoid has not opened these 12 pages again since the task was marked done." } });
    // Overvoid opens ten of them again: eight are fixed, two still carry the short address.
    for (const url of ogPages.slice(0, 8)) await seedPageReading(t.su, { url, issues: [], at: later(10) });
    for (const url of ogPages.slice(8, 10)) await seedPageReading(t.su, { url, issues: ["relative_og_url", "missing_canonical"], at: later(10) });
    const r = await sync(later(11));
    expect(r.ticketsClosed).toBe(8);
    expect(await task("ticket:relative_og_url")).toMatchObject({ state: "done", verification: { ok: false, detail: "Not yet. 2 pages still show the problem after Overvoid opened them again, for example legiit.com/categories/og-8." } });
    for (const url of ogPages.slice(8)) await seedPageReading(t.su, { url, issues: ["missing_canonical"], at: later(12) });
    expect(await sync(later(13))).toMatchObject({ ticketsClosed: 4, verified: 1 });
    expect(await task("ticket:relative_og_url")).toMatchObject({ state: "verified", verification: { ok: true, detail: "Overvoid opened these pages again. None shows the problem any more." } });
    expect((await t.su.query(`select state, count(*)::int as n from ov.tickets where kind = 'relative_og_url' group by state`)).rows).toEqual([{ state: "resolved", n: 12 }]);
  });

  it("an editorial brief: checked when Overvoid's next read of the article finds the reason gone", async () => {
    const brief = (await tasks(`title = 'Editorial brief: The Local SEO Guide For 2024'`))[0];
    await finish(brief.key, later(14));
    await sync(later(15));
    expect((await task(brief.key)).verification).toMatchObject({ ok: false, pending: true });
    // The pipeline reads the article again and closes its own proposal (page-changes.ts).
    await seedArticleReading(t.su, { url: brief.verify.url, title: "The Local SEO Guide", internalLinks: 3, at: later(16) });
    await t.su.query(`update ov.opportunities set state = 'retired', decision = '{"reason": "closed: the page as it stands now needs no change"}' where id = $1`, [brief.verify.opportunityId]);
    expect((await sync(later(17))).verified).toBe(1);
    expect(await task(brief.key)).toMatchObject({ state: "verified", verification: { ok: true, detail: "Overvoid read the article again and found nothing left to change." } });
    // Its place goes to the next article; a brief is never written twice for one proposal.
    expect(await tasks(`source->>'kind' = 'editorial_brief' and state in ('open', 'assigned')`)).toHaveLength(BRIEFS_AT_ONCE);
    expect(await tasks(`source->>'ref' = '${brief.verify.opportunityId}'`)).toHaveLength(1);
  });
});

describe("a need that goes away, and one that comes back", () => {
  it("closes the task as checked when its own check passes, and as withdrawn when nothing waits any more", async () => {
    // The first emails expire: nothing waits for Gmail any more. Its task is marked done, so it is left as it is.
    await t.su.query(`update ov.opportunities set state = 'expired' where family = '15-outreach'`);
    // A new kind of ticket appears, and its pages are fixed before anyone touches the task.
    for (const i of [0, 1]) {
      await seedPageReading(t.su, { url: `https://legiit.com/categories/blank-${i}`, issues: ["app_shell_empty"], at: later(18) });
      await seedTicket(t.su, { kind: "app_shell_empty", url: `https://legiit.com/categories/blank-${i}`, at: later(18.5) });
    }
    await sync(later(19));
    expect(await task("ticket:app_shell_empty")).toMatchObject({ state: "open", department: "developer", title: "Fix 2 pages that stay blank" });
    expect((await task("blocker:integration:gmail:gmail.messages.send")).state).toBe("done");
    for (const i of [0, 1]) await seedPageReading(t.su, { url: `https://legiit.com/categories/blank-${i}`, issues: [], at: later(20) });
    const r = await sync(later(21));
    expect(r).toMatchObject({ ticketsClosed: 2, closed: 1 });
    expect(await task("ticket:app_shell_empty")).toMatchObject({ state: "verified", verification: { ok: true, detail: "Overvoid opened these pages again. None shows the problem any more." } });
    // The blog improvements are set aside: the developers' task and the open briefs have nothing left behind them.
    await t.su.query(`update ov.opportunities set state = 'retired' where work_kind = 'modify_published' and state = 'scored'`);
    const gone = await sync(later(22));
    expect(gone.closed).toBe(1 + BRIEFS_AT_ONCE);
    expect(await task("blocker:integration:blog")).toMatchObject({ state: "dismissed", verification: { ok: false, withdrawn: true, detail: "Withdrawn by Overvoid: nothing waits for this any more." } });
    expect(await tasks(`source->>'kind' = 'editorial_brief' and state in ('open', 'assigned')`)).toHaveLength(0);
  });

  it("a need that returns after Overvoid closed its task is a new task; one a person dismissed is not asked again", async () => {
    await seedPageReading(t.su, { url: "https://legiit.com/categories/blank-9", issues: ["app_shell_empty"], at: later(23) });
    await seedTicket(t.su, { kind: "app_shell_empty", url: "https://legiit.com/categories/blank-9", at: later(23.5) });
    await seedTicket(t.su, { kind: "seo_low_ctr", url: "https://legiit.com/categories/ctr-9", detail: { quote: "CTR 0.1% vs 2.0% expected; 50 impressions" }, at: later(23.5) });
    await seedBlogImprovement(t.su, { slug: "a-new-article", title: "A New Article", reasons: ["no_internal_links"], impressions: 10, now: later(23) });
    const r = await sync(later(24));
    expect(r.created).toBe(3);
    expect((await tasks(`key like 'ticket:app_shell_empty%'`)).map((x) => [x.key, x.state])).toEqual([["ticket:app_shell_empty", "verified"], ["ticket:app_shell_empty#2", "open"]]);
    expect(Object.fromEntries((await tasks(`key like 'blocker:integration:blog%'`)).map((x) => [x.key, x.state]))).toEqual({ "blocker:integration:blog": "dismissed", "blocker:integration:blog#2": "open" });
    expect((await tasks(`key like 'ticket:seo_low_ctr%'`)).map((x) => [x.key, x.state])).toEqual([["ticket:seo_low_ctr", "dismissed"]]);
  });

  it("a problem that comes back on the same page opens its ticket again, though the pipeline files a ticket only once", async () => {
    // The page was fixed and its ticket closed. A later reading shows it blank again.
    const url = "https://legiit.com/categories/blank-0";
    const ticket = async () => (await t.su.query(`select state, resolved_at from ov.tickets where kind = 'app_shell_empty' and url = $1`, [url])).rows;
    expect((await ticket()).map((x) => x.state)).toEqual(["resolved"]);
    await seedPageReading(t.su, { url, issues: ["app_shell_empty"], at: later(25) });
    // The pipeline's own insert changes nothing: a ticket for this page and problem already exists.
    await seedTicket(t.su, { kind: "app_shell_empty", url, at: later(25.5) });
    expect((await ticket()).map((x) => x.state)).toEqual(["resolved"]);
    expect(await sync(later(26))).toMatchObject({ ticketsReopened: 1, ticketsClosed: 0, created: 0 });
    expect(await ticket()).toEqual([{ state: "open", resolved_at: null }]);
    // The open task of this kind now covers this page too.
    expect(await task("ticket:app_shell_empty#2")).toMatchObject({ state: "open", title: "Fix 2 pages that stay blank" });
    // Running again changes nothing; fixed again, it is closed again.
    expect(await sync(later(26.5))).toMatchObject({ ticketsReopened: 0, ticketsClosed: 0 });
    await seedPageReading(t.su, { url, issues: [], at: later(27) });
    expect(await sync(later(28))).toMatchObject({ ticketsClosed: 1, ticketsReopened: 0 });
    expect((await ticket()).map((x) => x.state)).toEqual(["resolved"]);
    expect(await task("ticket:app_shell_empty#2")).toMatchObject({ state: "open", title: "Fix 1 page that stays blank" });
  });
});

describe("a search task rests on what Google shows now (D-105)", () => {
  it("leaves out a page only an old Bing reading named, and tells the current Google reading instead of the one that opened the ticket", async () => {
    await t.su.query(`delete from ov.team_tasks where key like 'ticket:seo_low_ctr%'`);
    const ticket = (url: string, quote: string) => t.su.query(`insert into ov.tickets (family, url, kind, detail, dedupe_key, created_at) values ('04-seo', $1, 'seo_low_ctr', $2, $3, $4)`, [url, { quote }, `seo_low_ctr:${url}:low_ctr`, later(-20)]);
    const [bingOnly, both] = ["https://legiit.com/categories/bing-only", "https://legiit.com/categories/backlinks-x"];
    const old = later(-24 * 400);
    for (const url of [bingOnly, both]) {
      await ticket(url, "CTR 0.0% vs 2.0% expected; 395 impressions");
      await seedSearchFinding(t.su, { kind: "low_ctr", url, quote: "CTR 0.0% vs 2.0% expected; 395 impressions", at: old, engine: "bing.queries" });
    }
    // Google shows the second page today, and its people do open it.
    await seedSearchFinding(t.su, { kind: "low_ctr", url: both, quote: "CTR 0.4% vs 1.4% expected; 3500 impressions", at: later(-48), query: "buy backlinks", country: "usa" });
    await seedSearchFinding(t.su, { kind: "low_ctr", url: both, quote: "CTR 0.5% vs 1.3% expected; 3620 impressions", at: later(-1), query: "buy backlinks", country: "usa" });
    await seedSearchFinding(t.su, { kind: "low_ctr", url: both, quote: "CTR 0.2% vs 1.3% expected; 90 impressions", at: later(-1), query: "backlink shop", country: "gbr" });
    await sync(later(0));
    const said = (await task("ticket:seo_low_ctr")).body.evidence.map((e: { text: string }) => e.text);
    expect(said.join("\n")).not.toMatch(/bing-only|395/);
    expect(said[1]).toBe('legiit.com/categories/backlinks-x: for "buy backlinks" (USA), shown 3,620 times in search and opened 0.5% of the time. Legiit pages at the same position get 1.3%.');
    // Taken away again, so the tests after this one see the pages they were written for.
    await t.su.query(`delete from ov.team_tasks where key like 'ticket:seo_low_ctr%'`);
    await t.su.query(`delete from ov.tickets where url = any($1::text[])`, [[bingOnly, both]]);
    await t.su.query(`delete from ov.findings where url = any($1::text[])`, [[bingOnly, both]]);
  });
});

describe("a task only a person can judge", () => {
  it("ends when it is marked done; pages found afterwards are a new task for those pages only", async () => {
    await t.su.query(`delete from ov.team_tasks where key like 'ticket:seo_low_ctr%'`);
    await sync(later(30));
    const first = await task("ticket:seo_low_ctr");
    expect(first).toMatchObject({ state: "open", value: 4, verify: { kind: "none" } });
    await t.su.query(`update ov.team_tasks set state = 'done', completed_at = $1 where key = 'ticket:seo_low_ctr'`, [later(31)]);
    // Nothing new: nothing is written, and the finished task is left alone however often the job runs.
    expect((await sync(later(32))).created).toBe(0);
    expect((await sync(later(33))).created).toBe(0);
    expect((await tasks(`key like 'ticket:seo_low_ctr%'`)).map((x) => [x.key, x.state, x.verification])).toEqual([["ticket:seo_low_ctr", "done", null]]);
    // Two more pages cross the line later. They get their own task; the four already handled are not in it.
    for (const i of [20, 21]) await seedTicket(t.su, { kind: "seo_low_ctr", url: `https://legiit.com/categories/ctr-${i}`, detail: { quote: `CTR 0.2% vs 2.5% expected; ${100 + i} impressions` }, at: later(34) });
    expect((await sync(later(35))).created).toBe(1);
    const second = await task("ticket:seo_low_ctr#2");
    expect(second).toMatchObject({ state: "open", value: 2, title: "Rewrite the search titles of 2 pages people see in Google but rarely open" });
    expect(second.value_basis).toBe("2 pages affected. From Google's latest reading of Legiit's pages. All found after the earlier task of this kind was marked done on 2027-01-05.");
    expect(second.body.evidence.map((e: { text: string }) => e.text).join("\n")).not.toMatch(/ctr-[0-9]\b/);
    // The new one stays one task while it is open.
    expect((await sync(later(36))).created).toBe(0);
    expect(await tasks(`key like 'ticket:seo_low_ctr%'`)).toHaveLength(2);
  });

  it("records the same answer once for each time a task is marked done", async () => {
    await t.su.query(`update ov.team_tasks set state = 'done', completed_at = $1 where key = 'blocker:integration:blog#2'`, [later(37)]);
    await sync(later(38));
    const first = (await task("blocker:integration:blog#2")).verification;
    expect(first).toMatchObject({ ok: false, at: later(38).toISOString() });
    expect(first.detail).toMatch(/^Not yet\. Legiit blog: /);
    await sync(later(39));
    expect((await task("blocker:integration:blog#2")).verification.at).toBe(later(38).toISOString());
    // Reopened and marked done again: the next check is recorded with its own time, though it finds the same.
    await t.su.query(`update ov.team_tasks set state = 'open', completed_at = null where key = 'blocker:integration:blog#2'`);
    await t.su.query(`update ov.team_tasks set state = 'done', completed_at = $1 where key = 'blocker:integration:blog#2'`, [later(40)]);
    await sync(later(41));
    expect((await task("blocker:integration:blog#2")).verification).toMatchObject({ ok: false, detail: first.detail, at: later(41).toISOString() });
  });
});

describe("tracking that Legiit's own Matomo does not record yet", () => {
  const sentence = (ecommerce: "on" | "off", goals: number) =>
    `Matomo accepted the token. Matomo 5.1.0, site "Legiit" (legiit.com), time zone UTC, currency USD, ecommerce ${ecommerce}, ${goals} goal${goals === 1 ? "" : "s"}, campaign plugin off. Overvoid's link marker can be read.`;
  // What a connection check writes: the sentence the Accounts screen shows, with when it was made.
  const checked = (at: Date, ecommerce: "on" | "off", goals: number) =>
    t.su.query(
      `insert into ov.integration_checks (integration, outcome, detail, checked_at) values ('matomo', 'passed', $1, $2)
       on conflict (integration) do update set outcome = excluded.outcome, detail = excluded.detail, checked_at = excluded.checked_at`,
      [sentence(ecommerce, goals), at],
    );
  const gaps = () => tasks(`source->>'kind' = 'measurement_gap'`);

  it("asks nothing of a developer before Matomo is connected", async () => {
    await sync(later(50));
    expect(await gaps()).toEqual([]);
  });

  it("one assignment for a developer per gap, with the steps in the existing Matomo and how Overvoid will tell", async () => {
    await seedAccount(t.su, { id: "matomo-legiit", channel: "analytics", provider: "matomo", name: "Legiit", operations: ["matomo.visits.read"] });
    await checked(later(51), "off", 0);
    expect((await sync(later(52))).created).toBe(2);
    const found = await gaps();
    expect(found.map((x) => [x.key, x.department, x.state])).toEqual([["measurement:ecommerce_off", "developer", "open"], ["measurement:no_goals", "developer", "open"]]);
    const orders = found[0]!;
    expect(orders.title).toBe("Orders and revenue are not tracked in Matomo");
    expect(orders.body.instructions.join(" ")).toContain("_paq.push(['trackEcommerceOrder', orderId, grandTotal, subTotal, tax, shipping, discount]);");
    // The fix is in the Matomo Legiit already has: never a second script, account or property, and never a seller sign-up as a result.
    expect(JSON.stringify(orders.body)).not.toMatch(/install|new (analytics )?account|second tracking|new property/i);
    expect(orders.body.instructions.join(" ")).toMatch(/Seller sign-ups and new service listings are never counted as results/);
    for (const part of ["problem", "importance", "expected", "unlocks", "meanwhile"]) expect(orders.body[part].length).toBeGreaterThan(20);
    expect(orders.body.criteria).toEqual([expect.stringMatching(/Check now on the Matomo card in Accounts/)]);
    expect(orders.body.urls.map((u: { url: string }) => u.url)).toEqual(["/accounts/matomo", "/results#missing"]);
    expect(orders).toMatchObject({ value: null, verify: { kind: "measurement_gap", code: "ecommerce_off" } });
    // Running again writes nothing twice.
    expect((await sync(later(53))).created).toBe(0);
    expect((await gaps()).length).toBe(2);
  });

  it("marked done: waits for a newer reading of Matomo, says what it still finds, and is checked once the reading shows the fix", async () => {
    await t.su.query(`update ov.team_tasks set state = 'done', completed_at = $1 where key = 'measurement:ecommerce_off'`, [later(54)]);
    await sync(later(55));
    expect((await task("measurement:ecommerce_off")).verification).toMatchObject({ ok: false, pending: true, detail: expect.stringMatching(/^Not checked yet\. Overvoid has not read Matomo again/) });
    // A newer check that still finds ecommerce off.
    await checked(later(56), "off", 0);
    await sync(later(57));
    expect(await task("measurement:ecommerce_off")).toMatchObject({ state: "done", verification: { ok: false, detail: "Not yet. Overvoid's latest reading of Matomo still finds this: orders and revenue are not tracked in Matomo." } });
    // The developer switches ecommerce on. Both gaps are gone: the one marked done is checked, the open one closes as checked too.
    await checked(later(58), "on", 0);
    const r = await sync(later(59));
    expect(r.verified).toBe(1);
    expect(r.closed).toBe(1);
    expect((await gaps()).map((x) => [x.key, x.state, x.verification.ok, x.verification.detail])).toEqual([
      ["measurement:ecommerce_off", "verified", true, "Overvoid read Matomo again and no longer finds this."],
      ["measurement:no_goals", "verified", true, "Overvoid read Matomo again and no longer finds this."],
    ]);
  });

  it("a gap that returns after Overvoid closed its task is a new task", async () => {
    await checked(later(60), "off", 3);
    expect((await sync(later(61))).created).toBe(1);
    expect((await gaps()).map((x) => [x.key, x.state])).toEqual([["measurement:ecommerce_off", "verified"], ["measurement:ecommerce_off#2", "open"], ["measurement:no_goals", "verified"]]);
  });
});

describe("as the engine runs it", () => {
  it("the hourly job writes the tasks under the engine's own role, and contacts nobody", async () => {
    const w = await familyWorld();
    await seedAccount(w.h.t.su, { id: "x-legiit", channel: "x", provider: "x", signIn: "x", name: "@legiit", operations: ["x.search.recent"] });
    await w.ingest("09-organic-social", [{ kind: "recurring_need", summary: "Shop owners ask how to judge an SEO audit before paying for one", products: ["marketplace"] }]);
    await w.run(3);
    const runs = await w.q(`select r.outcome, r.error from ov.jobs j join ov.job_runs r on r.job_id = j.id where j.class = 'team_tasks' order by r.started_at`);
    expect(runs.length).toBeGreaterThan(0);
    expect(runs.map((x) => [x.outcome, x.error])).toEqual(runs.map(() => ["done", null]));
    expect(await w.q(`select key, department, state from ov.team_tasks`)).toEqual([{ key: "blocker:integration:x:x.posts.create", department: "owner", state: "open" }]);
    expect(w.writes).toEqual([]);
    expect(await w.q(`select count(*)::int as n from ov.actions`)).toEqual([{ n: 0 }]);
  });
});
