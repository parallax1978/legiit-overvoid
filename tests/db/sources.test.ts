/**
 * Discovery sources follow the families and the standing grants (OD-24): computed and public sources exist from
 * install, account-backed listening exists only while its read operation is granted and usable, and listening
 * queries are buyer-phrased (OD-09).
 */
import { afterEach, describe, expect, it } from "vitest";
import { harness, fixtureAccount, type Harness } from "../support/harness";
import { coreHandlers } from "../../src/engine/handlers";
import { syncSources, listeningQueries } from "../../src/engine/pipeline/sources-sync";
import { allFamilies } from "../../src/families/registry";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const sync = () => h!.deps.db.tx("ov_app", (c) => syncSources(c, h!.clock.now()));

describe("discovery sources follow grants", () => {
  it("creates computed sources at install, listening per granted account and query, and stops them on revoke", async () => {
    h = await harness({ adapters: [], handlers: coreHandlers, model: null });
    const first = await sync();
    const computed = allFamilies().flatMap((f) => f.sourceKinds.filter((k) => !k.needsAccount).map((k) => `${f.id}:${k.id}`));
    expect(first.created).toBe(computed.length);
    expect(await h.su(`select count(*)::int n from ov.sources where account_id is not null`)).toEqual([{ n: 0 }]);

    // A verified category in the directory and one staff query; a recruitment-worded staff query is dropped.
    await h.su(`insert into ov.facts (key, value, status, verified_at) values ('category:seo', '{"name":"SEO"}', 'verified', $1)`, [h.clock.now()]);
    await h.su(`insert into ov.settings (key, value) values ('listening.queries', $1)`, [JSON.stringify(["agency link building help", "become a seller and earn money freelancing"])]);
    const qs = await h.deps.db.tx("ov_app", (c) => listeningQueries(c));
    expect(qs).toContain("agency link building help");
    expect(qs.some((q) => /hire seo/.test(q))).toBe(true);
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
    await h.su(`insert into ov.settings (key, value) values ('ai.panel.questions', $1), ('ai.panel.models', $2)`, [JSON.stringify(["Which marketplace is best for agencies outsourcing SEO?", "Where can I find freelance jobs and become a seller?"]), JSON.stringify({ openai: "gpt-6.3-astra" })]);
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
