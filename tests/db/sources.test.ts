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
});
