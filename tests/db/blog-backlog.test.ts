/**
 * The blog backlog (D-057). On 2026-12-22 production held 299 proposals for 292 blog pages, 298 of them waiting for a
 * revision nothing could read: the public feed carries none, and once read it answers "unchanged". One page gets one
 * proposal with every reason kept, a reason that no longer holds is dropped, and connecting the blog account alone
 * brings the waiting ones forward, with the feed still answering "unchanged".
 */
import { describe, expect, it } from "vitest";
import { confirmed, familyWorld, type FamilyWorld } from "../families/kit";
import { syncSources } from "../../src/engine/pipeline/sources-sync";
import { settlePages } from "../../src/engine/pipeline/page-changes";

const A = "https://legiit.com/blog/local-seo-guide";
const B = "https://legiit.com/blog/etsy-seo-tools";
const C = "https://legiit.com/blog/weekly-roundup-3-12-2021";
let w: FamilyWorld;
let n = 0;

const feed = (url: string, title: string, body = "<p>Plain advice on briefs and budgets.</p>") => ({
  externalId: `${url}#${++n}`, observedAt: w.h.clock.now().toISOString(), url, text: title, kind: "post" as const, author: null,
  meta: { body, internalLinks: (body.match(/href="https:\/\/legiit\.com/g) ?? []).length, contentHash: `c${n}`, stateHash: null, postId: null },
});
const open = () => w.q(`select id, family, state, angle, finding_ids, meta, decision from ov.opportunities where work_kind = 'modify_published' and state in ('detected', 'scored') order by meta->>'liveUrl'`);
const publicFeed = async (items: ReturnType<typeof feed>[]) => {
  await w.h.su(`insert into ov.sources (id, family, kind, config, active, next_run_at) values ('04-seo:blog.inventory', '04-seo', 'blog.inventory', '{}', true, $1) on conflict (id) do update set next_run_at = $1, active = true`, [w.h.clock.now()]);
  await w.choice("schedule.cadence_seconds", "source:04-seo:blog.inventory", 3600);
  for (const i of items) w.pushInbound("blog.feed.read", i);
  await w.run(2);
};
const start = async () => {
  w = await familyWorld({ specs: [confirmed("blog.posts.update"), confirmed("blog.posts.create")] });
};

describe("one proposal per page", () => {
  it("joins every reason for a page, across families, and proposes nothing for a dated record", async () => {
    await start();
    await publicFeed([feed(A, "The Ultimate Local SEO Guide For 2024"), feed(C, "Legiit Weekly Roundup 3/12/2021", `<p>News. <a href="https://legiit.com/marketplace">Browse</a></p>`)]);
    await w.ingest("06-editorial", [{ kind: "refresh_candidate", summary: "an existing post on local SEO", url: A, meta: { existingUrl: `${A}/?utm_source=x`, existingTitle: "The Ultimate Local SEO Guide For 2024", topic: "local SEO" } }]);
    const rows = await open();
    expect(rows).toHaveLength(1);
    expect(rows[0].meta.liveUrl).toBe(A);
    expect(rows[0].finding_ids).toHaveLength(3);
    expect([...rows[0].meta.reasons].sort()).toEqual(["dated_title", "no_internal_links", "refresh_candidate"]);
    expect(rows[0].angle).toMatch(/no internal links/);
    expect(rows[0].angle).toMatch(/presents 2024 as current/);
  });

  it("merges proposals made before this rule, and drops reasons that do not hold", async () => {
    await start();
    // As production holds them: one proposal per flag, the roundup flagged for its year.
    await publicFeed([feed(A, "The Ultimate Local SEO Guide For 2024")]);
    const [one] = await open();
    for (const kind of ["a", "b"]) {
      await w.h.su(`insert into ov.opportunities (family, origin, finding_ids, products, objective, audience_intents, angle, next_check_at, state, owner_role, intake_gate_id, dedupe_key, components, meta, work_kind, evidence_class, created_at)
        select family, origin, finding_ids[1:1], products, objective, audience_intents, angle, next_check_at, 'scored', owner_role, intake_gate_id, dedupe_key || $2, components, meta, work_kind, evidence_class, created_at + interval '1 minute' from ov.opportunities where id = $1`, [one.id, kind]);
    }
    await w.ingest("04-seo", [{ kind: "dated_title", summary: `"Legiit Weekly Roundup 3/12/2021" carries 2021 in its title`, url: C, meta: { title: "Legiit Weekly Roundup 3/12/2021", body: "News." } }]);
    expect(await open()).toHaveLength(4);
    const r = await w.h.deps.db.tx("ov_app", (c) => settlePages(c, null, w.h.clock.now()));
    expect(r).toEqual({ merged: 2, closed: 1, dropped: 1 });
    expect((await open()).map((o) => o.id)).toEqual([one.id]);
    const closed = await w.q(`select meta->>'liveUrl' as url, decision from ov.opportunities where state = 'retired' order by decision->>'reason'`);
    expect(closed.map((x) => x.decision.reason)).toEqual([expect.stringMatching(/^closed/), expect.stringMatching(/^merged/), expect.stringMatching(/^merged/)]);
    expect(closed[1].decision.mergedInto).toBe(one.id);
    // The findings behind all of them are still there.
    expect((await w.q(`select count(*)::int as n from ov.findings`))[0].n).toBe(3);
  });

  it("follows the page when it changes: fixed flags are dropped, and the proposal closes when none is left", async () => {
    await start();
    await publicFeed([feed(A, "The Ultimate Local SEO Guide For 2024"), feed(B, "How to sell on Etsy with SEO help")]);
    expect((await open()).map((o) => o.meta.reasons ?? [o.meta.reason])).toHaveLength(2);
    w.h.clock.advance(3600);
    const linked = `<p>Advice. <a href="https://legiit.com/categories/seo">SEO services</a></p>`;
    await publicFeed([feed(A, "The Ultimate Local SEO Guide For 2024", linked), feed(B, "How to sell on Etsy with SEO help", linked)]);
    const left = await open();
    expect(left.map((o) => o.meta.liveUrl)).toEqual([A]);
    expect(left[0].meta.reasons).toEqual(["dated_title"]);
    expect(left[0].angle).not.toMatch(/internal links/);
  });
});

describe("revision backfill on connection", () => {
  it("reads the waiting pages' revisions once the blog is granted, with the feed unchanged, and prepares each once for review", async () => {
    await start();
    await publicFeed([feed(A, "The Ultimate Local SEO Guide For 2024"), feed(B, "SEO tools for Etsy shops")]);
    await w.run(6);
    // No blog account: the proposals wait and say why, nothing was read or prepared, and the feed keeps being read.
    expect((await open()).map((o) => o.decision?.reason)).toEqual(Array(2).fill(expect.stringMatching(/waiting for a read of the live page/)));
    expect(w.postReads).toEqual([]);

    // The account is connected and granted. The feed has nothing new to say.
    w.posts.set(A, { title: "The Ultimate Local SEO Guide For 2024", body: "<p>Live body A.</p>", revision: "rev-A1" });
    w.posts.set(B, { title: "SEO tools for Etsy shops", body: "<p>Live body B.</p>", revision: "rev-B1" });
    w.live.set(A, "rev-A1");
    w.live.set(B, "rev-B1");
    await w.account("blog-legiit", "legiit_blog", ["blog.posts.update", "blog.posts.read"]);
    await w.h.deps.db.tx("ov_app", (c) => syncSources(c, w.h.clock.now()));
    await w.run(6);
    expect(w.postReads.flat().sort()).toEqual([B, A]);
    const held = await w.waiting("legiit_blog");
    expect(held.map((x) => x.item_key).sort()).toEqual([`live:${B}`, `live:${A}`]);
    for (const x of held) expect(x.requirements).toEqual(["review_b"]);
    const before = await w.q(`select live_target->>'stateHash' as rev, (select w2.meta->'before'->>'body' from ov.work_orders w2 where w2.id = a.work_order_id) as body from ov.actions a where state = 'pending_review' order by 1`);
    expect(before).toEqual([{ rev: "rev-A1", body: "<p>Live body A.</p>" }, { rev: "rev-B1", body: "<p>Live body B.</p>" }]);
    expect(w.writes).toEqual([]);

    // Nothing waits for a revision any more: the source says so instead of reporting an empty success.
    await w.run(3);
    expect(w.postReads.flat()).toHaveLength(2);
    expect((await w.q(`select last_outcome, last_detail from ov.sources where kind = 'blog.revisions'`).catch(() => w.q(`select last_outcome from ov.sources where kind = 'blog.revisions'`)))[0]).toMatchObject({ last_outcome: "held" });
  });

  it("prepares one change per page at a time: a later reason waits for the one in review", async () => {
    await start();
    w.posts.set(A, { title: "The Ultimate Local SEO Guide For 2024", body: "<p>Live body A.</p>", revision: "rev-A1" });
    w.live.set(A, "rev-A1");
    await w.account("blog-legiit", "legiit_blog", ["blog.posts.update", "blog.posts.read"]);
    await w.h.deps.db.tx("ov_app", (c) => syncSources(c, w.h.clock.now()));
    await publicFeed([feed(A, "The Ultimate Local SEO Guide For 2024")]);
    for (let i = 0; i < 12 && !(await w.waiting("legiit_blog")).length; i++) await w.run(1);
    const [first] = await w.waiting("legiit_blog");
    expect(first!.item_key).toBe(`live:${A}`);
    await w.ingest("04-seo", [{ kind: "low_ctr", summary: "many impressions, few clicks", url: A, meta: { title: "The Ultimate Local SEO Guide For 2024" } }]);
    await w.run(4);
    const now = await w.waiting("legiit_blog");
    expect(now.map((x) => x.action_id)).toEqual([first!.action_id]);
    expect((await open())[0].decision.reason).toMatch(/another change to this page/);
  });
});
