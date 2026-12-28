/**
 * Discovery sources follow the families and the standing grants (OD-24): computed and public sources exist from
 * install, account-backed listening exists only while its read operation is granted and usable, and listening
 * queries are buyer-phrased (OD-09).
 */
import { afterEach, describe, expect, it } from "vitest";
import { harness, fixtureAccount, type Harness } from "../support/harness";
import { coreHandlers } from "../../src/engine/handlers";
import { syncSources, listeningQueries, panelConfig } from "../../src/engine/pipeline/sources-sync";
import { applyCategoryListing } from "../../src/legiit/categories";
import type { DiscoveryItem } from "../../src/providers/types";
import { allFamilies } from "../../src/families/registry";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const sync = () => h!.deps.db.tx("ov_app", (c) => syncSources(c, h!.clock.now()));

const L = "https://legiit.com";
const listing = (path: string, sitemap: string, at: string, complete = true): DiscoveryItem => ({ externalId: `listed:${L}${path}`, observedAt: at, url: `${L}${path}`, text: path, kind: "listing", author: null, meta: { sitemap: `${L}/${sitemap}`, section: sitemap.replace(".xml", ""), change: "listed", complete } });

describe("the category directory follows Legiit's sitemaps (task 19)", () => {
  it("records listed categories as verified facts with their sitemap and reading time; delisted ones stop feeding listening and the panel", async () => {
    h = await harness({ adapters: [], handlers: coreHandlers, model: null });
    const at = h.clock.now().toISOString();
    const apply = (items: DiscoveryItem[]) => h!.deps.db.tx("ov_app", (c) => applyCategoryListing(c, items, h!.clock.now()));
    // A staff-blocked category stays blocked whatever the sitemap lists.
    await h.su(`insert into ov.facts (key, value, status, note) values ('category:writing', '{"name":"writing"}', 'blocked', 'staff')`);
    expect(await apply([listing("/categories/seo", "categories.xml", at), listing("/categories/web-development", "categories.xml", at), listing("/categories/writing", "categories.xml", at), listing("/categories/seo/link-building", "sub_categories.xml", at), listing("/hire/seo-audit", "categories.xml", at)])).toEqual({ recorded: 3, delisted: 0 });
    const facts = await h.su(`select key, value, status, sources, verified_at from ov.facts where key like 'category:%' order by key`);
    expect(facts.map((f) => [f.key, f.status])).toEqual([["category:seo", "verified"], ["category:seo/link-building", "verified"], ["category:web-development", "verified"], ["category:writing", "blocked"]]);
    expect(facts[0]).toMatchObject({ value: { name: "seo", level: "category", parent: null, url: `${L}/categories/seo` }, sources: [{ url: `${L}/categories.xml`, readAt: at, value: `${L}/categories/seo` }] });
    expect(facts[1].value).toMatchObject({ name: "link building", level: "subcategory", parent: "seo" });

    // Listening and the panel take top-level categories; staff add narrower queries themselves.
    const qs = await h.deps.db.tx("ov_app", (c) => listeningQueries(c));
    expect(qs).toEqual([expect.stringMatching(/^"need an SEO.*"looking for an SEO.*"recommend an SEO.*"know a good SEO/), `"need help with web development" OR "someone for web development" OR "hire someone for web development"`]);
    const panel = await h.deps.db.tx("ov_app", (c) => panelConfig(c));
    expect(panel.questions.map((q) => q.text)).toContain("Where can I hire someone for web development?");

    // A later complete reading of categories.xml without web development delists it; a cut reading of
    // sub_categories.xml proves nothing about what it lacks.
    h.clock.advance(86400);
    expect(await apply([listing("/categories/seo", "categories.xml", h.clock.now().toISOString()), listing("/categories/seo/backlinks", "sub_categories.xml", h.clock.now().toISOString(), false)])).toEqual({ recorded: 2, delisted: 1 });
    const after = await h.su(`select key, status, note from ov.facts where key like 'category:%' order by key`);
    expect(after.map((f) => [f.key, f.status])).toEqual([["category:seo", "verified"], ["category:seo/backlinks", "verified"], ["category:seo/link-building", "verified"], ["category:web-development", "unverified"], ["category:writing", "blocked"]]);
    expect(after.find((f) => f.key === "category:web-development").note).toMatch(/^no longer listed in https:\/\/legiit\.com\/categories\.xml at /);
    expect(await h.deps.db.tx("ov_app", (c) => listeningQueries(c))).toEqual([expect.stringMatching(/^"need an SEO"/)]);
  });
});

describe("staff lists configure the public-page sources the sync owns (task 19)", () => {
  it("sets the listed pages on every owned source of that kind, reads them at once, and leaves other sources alone", async () => {
    h = await harness({ adapters: [], handlers: coreHandlers, model: null });
    await sync();
    const later = new Date(h.clock.now().getTime() + 86400_000);
    await h.su(`update ov.sources set next_run_at = $1`, [later]);
    await h.su(`insert into ov.sources (id, family, kind, channel, account_id, config, next_run_at) values ('src-own', '15-outreach', 'web.prospects', 'outreach', null, '{"urls": ["https://example.com/kept"]}', $1)`, [later]);
    const owned = allFamilies().flatMap((f) => f.sourceKinds.filter((k) => k.id === "web.prospects").map(() => `${f.id}:web.prospects`));
    expect(owned.length).toBeGreaterThan(0);
    await h.su(`insert into ov.staff_lists (key, items) values ('watched_pages', $1), ('speaking_events', $2)`, [JSON.stringify(["https://example.org/resources"]), JSON.stringify(["https://events.example.org/cfp"])]);
    // The database queued the sync that applies them.
    expect((await h.su(`select count(*)::int n from ov.jobs where class = 'sources_sync' and state = 'queued'`))[0].n).toBe(2);
    await sync();
    const rows = await h.su(`select id, config, next_run_at from ov.sources where kind in ('web.prospects', 'events.speaking') order by id`);
    for (const r of rows.filter((x) => x.id !== "src-own")) {
      expect(r.config.urls).toEqual(r.id.endsWith("web.prospects") ? ["https://example.org/resources"] : ["https://events.example.org/cfp"]);
      expect(new Date(r.next_run_at).getTime()).toBe(h.clock.now().getTime());
    }
    expect(rows.find((x) => x.id === "src-own")).toMatchObject({ config: { urls: ["https://example.com/kept"] } });
    expect(new Date(rows.find((x) => x.id === "src-own").next_run_at).getTime()).toBe(later.getTime());
    // Unchanged lists leave the next read where it was.
    await h.su(`update ov.sources set next_run_at = $1`, [later]);
    await sync();
    expect((await h.su(`select count(*)::int n from ov.sources where next_run_at < $1`, [later]))[0].n).toBe(0);
  });
});

describe("discovery sources follow grants", () => {
  it("creates computed sources at install, listening per granted account and query, and stops them on revoke", async () => {
    h = await harness({ adapters: [], handlers: coreHandlers, model: null });
    const first = await sync();
    const computed = allFamilies().flatMap((f) => f.sourceKinds.filter((k) => !k.needsAccount).map((k) => `${f.id}:${k.id}`));
    expect(first.created).toBe(computed.length);
    expect(await h.su(`select count(*)::int n from ov.sources where account_id is not null`)).toEqual([{ n: 0 }]);

    // A verified category in the directory and one staff query; a recruitment-worded staff query is dropped.
    await h.su(`insert into ov.facts (key, value, status, verified_at) values ('category:seo', '{"name":"SEO"}', 'verified', $1)`, [h.clock.now()]);
    await h.su(`insert into ov.staff_lists (key, items) values ('listening_queries', $1)`, [JSON.stringify(["agency link building help", "become a seller and earn money freelancing"])]);
    const qs = await h.deps.db.tx("ov_app", (c) => listeningQueries(c));
    expect(qs).toContain("agency link building help");
    expect(qs.some((q) => /need an seo/i.test(q))).toBe(true);
    expect(qs.some((q) => /become a seller/i.test(q))).toBe(false);

    await fixtureAccount(h.t.su, "x-legiit", "legiit", "x", "simx", ["x.search.recent"]);
    const second = await sync();
    expect(second.created).toBe(qs.length);
    const xs = await h.su(`select id, config, active from ov.sources where kind = 'x.search'`);
    expect(xs).toHaveLength(qs.length);
    expect(new Set(xs.map((s) => s.config.query))).toEqual(new Set(qs));
    // A source kind whose read operation was not granted gets no source.
    expect(await h.su(`select count(*)::int n from ov.sources where kind = 'bluesky.search'`)).toEqual([{ n: 0 }]);

    // Idempotent; a staff-configured source on a granted operation is left running.
    await h.su(`insert into ov.sources (id, family, kind, channel, account_id, config, next_run_at) values ('staff-x', '02-research-listening', 'x.search', 'x', 'x-legiit', '{"query":"outsource seo audits"}', $1)`, [h.clock.now()]);
    expect(await sync()).toEqual({ created: 0, activated: 0, deactivated: 0 });
    expect(await h.su(`select active from ov.sources where id = 'staff-x'`)).toEqual([{ active: true }]);

    // Revoked: listening stops with its cursor kept; re-granted: it resumes.
    await h.su(`update ov.grants set revoked_at = $1 where account_id = 'x-legiit'`, [h.clock.now()]);
    const off = await sync();
    expect(off.deactivated).toBe(qs.length + 1);
    expect(await h.su(`select count(*)::int n from ov.sources where kind = 'x.search' and active`)).toEqual([{ n: 0 }]);
    const owner = (await h.su(`select id from ov.users where is_owner`))[0].id;
    await h.su(`insert into ov.grants (account_id, identity, operations, granted_by) values ('x-legiit', 'legiit', $1, $2)`, [["x.search.recent"], owner]);
    const on = await sync();
    expect(on.activated).toBe(qs.length + 1);
    expect(await h.su(`select count(*)::int n from ov.sources where kind = 'x.search' and active`)).toEqual([{ n: qs.length + 1 }]);
  });

  it("stops a query it no longer asks, keeps what it read, and starts it again if it returns (D-110)", async () => {
    h = await harness({ adapters: [], handlers: coreHandlers, model: null });
    await h.su(`insert into ov.facts (key, value, status, verified_at) values ('category:seo', '{"name":"seo"}', 'verified', $1), ('category:video', '{"name":"video"}', 'verified', $1)`, [h.clock.now()]);
    await fixtureAccount(h.t.su, "x-legiit", "legiit", "x", "simx", ["x.search.recent"]);
    await sync();
    // One this sync made under the old wording, and one a person set up.
    const old = `"hire video" OR "need video" OR "video recommendations"`;
    await h.su(`insert into ov.sources (id, family, kind, channel, account_id, config, cursor, next_run_at) values ('02-research-listening:x.search:x-legiit:hire-video-or-need-video-or-video-recommendations', '02-research-listening', 'x.search', 'x', 'x-legiit', $1, '{"since_id":"7"}', $2), ('staff-x', '02-research-listening', 'x.search', 'x', 'x-legiit', '{"query":"outsource seo audits"}', '{}', $2)`, [JSON.stringify({ query: old }), h.clock.now()]);
    const active = async () => (await h!.su(`select id from ov.sources where kind = 'x.search' and active order by id`)).map((r) => String(r.id));
    await sync();
    const now = await active();
    expect(now).toHaveLength(3);
    expect(now).toContain("staff-x");
    expect(now.some((id) => id.includes("hire-video"))).toBe(false);
    expect(await h.su(`select cursor, last_error from ov.sources where id like '%hire-video%'`)).toEqual([{ cursor: { since_id: "7" }, last_error: "this query is no longer asked" }]);
    // A category that goes and comes back.
    await h.su(`update ov.facts set status = 'unverified' where key = 'category:video'`);
    await sync();
    expect(await active()).toHaveLength(2);
    await h.su(`update ov.facts set status = 'verified' where key = 'category:video'`);
    await sync();
    expect(await active()).toEqual(now);
  });

  it("does not create listening for a granted operation whose capability is not usable", async () => {
    h = await harness({ adapters: [], handlers: coreHandlers, model: null });
    await h.su(`insert into ov.facts (key, value, status, verified_at) values ('category:seo', '{"name":"SEO"}', 'verified', $1)`, [h.clock.now()]);
    await fixtureAccount(h.t.su, "x-legiit", "legiit", "x", "simx", ["x.search.recent"]);
    await h.su(`update ov.capability_status set status = 'needs_review' where operation = 'x.search.recent'`);
    await sync();
    expect(await h.su(`select count(*)::int n from ov.sources where kind = 'x.search'`)).toEqual([{ n: 0 }]);
  });

  it("gives each granted answer surface the versioned panel: buyer questions, verified fact checks and the recorded model", async () => {
    h = await harness({ adapters: [], handlers: coreHandlers, model: null });
    await h.su(`insert into ov.facts (key, value, status, verified_at) values ('category:seo', '{"name":"SEO"}', 'verified', $1)`, [h.clock.now()]);
    await h.su(`insert into ov.facts (key, value, status, verified_at) values ('orders.total', $1, 'verified', $2)`, [JSON.stringify({ statement: "over one million orders since 2018", value: "one million", question: "How many orders has Legiit processed?", answerPattern: "(\\w+ million) orders" }), h.clock.now()]);
    // A conflicting fact is never checked or asked about.
    await h.su(`insert into ov.facts (key, value, status) values ('leads.trial_days', $1, 'conflict')`, [JSON.stringify({ value: 7, question: "How long is the Legiit Leads trial?", answerPattern: "(\\d+)[- ]day" })]);
    await h.su(`insert into ov.staff_lists (key, items) values ('ai_panel_questions', $1)`, [JSON.stringify(["Which marketplace is best for agencies outsourcing SEO?", "Where can I find freelance jobs and become a seller?"])]);
    await h.su(`insert into ov.settings (key, value) values ('ai.panel.models', $1)`, [JSON.stringify({ openai: "gpt-6.3-astra" })]);
    await fixtureAccount(h.t.su, "ai-openai", "legiit", "ai_search", "ai_answers", ["ai.answers.query"]);
    await sync();
    const src = (await h.su(`select config from ov.sources where kind = 'ai.panel'`))[0];
    const texts: string[] = src.config.questions.map((q: any) => q.text);
    expect(texts).toContain("Where can I hire someone for seo?");
    expect(texts).toContain("How many orders has Legiit processed?");
    expect(texts).toContain("Which marketplace is best for agencies outsourcing SEO?");
    expect(texts.some((t) => /freelance jobs|trial/i.test(t))).toBe(false);
    expect(src.config.checks).toEqual([{ key: "orders.total", pattern: "(\\w+ million) orders" }]);
    expect(src.config.models).toEqual({ openai: "gpt-6.3-astra" });
    const v1 = src.config.panelVersion;
    // A changed model is a new panel version.
    await h.su(`update ov.settings set value = $1 where key = 'ai.panel.models'`, [JSON.stringify({ openai: "gpt-6.2-sol" })]);
    await sync();
    const v2 = (await h.su(`select config from ov.sources where kind = 'ai.panel'`))[0].config.panelVersion;
    expect(v2).not.toBe(v1);
  });
});
