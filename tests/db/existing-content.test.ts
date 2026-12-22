/**
 * Existing content that recruits (OD-09, OD-10; D-056). Production scored Legiit's article "5 Easy Steps To Jump Start
 * Your Freelancer Career" as generally relevant and held it only for a missing revision (2026-12-22). It is stopped
 * before scoring on every route, an indirect invitation is stopped by the classifier before anything is made, a block
 * is never lifted, and work already waiting is judged again. Hiring guides go through.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { confirmed, familyWorld, type FamilyWorld } from "../families/kit";
import { SELLER_RULE_VERSION } from "../../src/core/policy/seller-rule";

type Case = { id: string; kind: string; source: string; title: string; text: string };
const cases = (JSON.parse(readFileSync("evals/recruitment/existing-content-1.json", "utf8")) as { cases: Case[] }).cases;
const get = (id: string) => cases.find((c) => c.id === id)!;
const CAREER = get("live-01");
const HIRING = get("live-11");
const INDIRECT = { ...get("new-02"), source: "https://legiit.com/blog/from-laid-off-to-fully-booked" };

let w: FamilyWorld;

/** The article as the blog feed delivered it: title and full text, no revision. */
const inFeed = async (c: Case, stateHash: string | null = null, text = c.text, title = c.title) => {
  await w.h.su(`insert into ov.sources (id, family, kind, config, active) values ('04-seo:blog.inventory', '04-seo', 'blog.inventory', '{}', false) on conflict (id) do nothing`);
  await w.h.su(
    `insert into ov.signals (source_id, external_id, observed_at, payload, hash, evidence_class) values ('04-seo:blog.inventory', $1, $2, $3, $1, 'simulated')`,
    [`${c.source}#${stateHash}#${text.length}#${title.length}`, w.h.clock.now(), { url: c.source, text: title, kind: "post", meta: { body: text, stateHash } }],
  );
};
const flag = (c: Case, kind = "no_internal_links", extra: Record<string, unknown> = {}) => ({ kind, summary: `"${c.title}" ${kind}`, url: c.source, meta: { title: c.title, body: c.text, stateHash: null, ...extra } });
const opps = (url: string) => w.q(`select id, family, state, components, decision, intake_gate_id from ov.opportunities where meta->>'liveUrl' = $1 or meta->'existing'->>'url' = $1 order by created_at`, [url]);
const start = async (classifier?: (i: any) => { recruits: boolean; reasons: string[] }) => {
  let reads = 0;
  w = await familyWorld({
    specs: [confirmed("blog.posts.update"), confirmed("blog.posts.create")],
    model: {
      overrides: {
        seller_rule_classifier: (i: any) => {
          if (i.creative.source === "existing_page") reads++;
          return classifier?.(i) ?? { recruits: false, reasons: [] };
        },
      },
    },
  });
  return { reads: () => reads };
};
const sneaky = (i: any) => ({ recruits: /the next one could be you/i.test(i.creative.text), reasons: ["the story invites the reader to offer services on Legiit"] });

describe("the freelancer-career article", () => {
  it("is retired before scoring on every route, is never read by a model, and a hiring guide goes on", async () => {
    const m = await start();
    await inFeed(CAREER);
    await inFeed(HIRING);
    const r04 = await w.ingest("04-seo", [flag(CAREER), flag(CAREER, "dated_title"), flag(HIRING)]);
    expect(r04).toMatchObject({ retired: 2, opportunities: 1 });
    const r06 = await w.ingest("06-editorial", [{ kind: "refresh_candidate", summary: "an existing post on the topic", url: CAREER.source, meta: { existingUrl: CAREER.source, existingTitle: "A helpful post", topic: "SEO briefs" } }]);
    const r05 = await w.ingest("05-ai-search", [{ kind: "ai_wrong_fact", summary: "a wrong price", url: "https://answers.example/1", meta: { correctionUrl: CAREER.source, key: "price" } }]);
    expect([r06.retired, r05.retired]).toEqual([1, 1]);
    const rows = await opps(CAREER.source);
    expect(rows).toHaveLength(4);
    for (const o of rows) {
      expect(o.state).toBe("retired");
      expect(o.decision.violations.map((v: any) => v.code)).toEqual(["existing_content_recruits"]);
    }
    expect((await opps(HIRING.source)).map((o) => o.state)).toEqual(["detected"]);
    // One permanent record for the page, and the gate record behind each decision.
    expect(await w.q(`select decided_by, recruits from ov.content_clearances`)).toEqual([{ decided_by: "code", recruits: true }]);
    expect(await w.q(`select count(*)::int as n from ov.seller_gate_records where gate = 'intake' and not passed`)).toEqual([{ n: 4 }]);
    await expect(w.h.su(`delete from ov.content_clearances`)).rejects.toThrow(/immutable/);
    expect(m.reads()).toBe(0);
  });

  it("stays blocked when its title and text later say something else", async () => {
    await start();
    await inFeed(CAREER);
    await w.ingest("04-seo", [flag(CAREER)]);
    w.h.clock.advance(3600);
    await inFeed(CAREER, "rev-2", HIRING.text, HIRING.title);
    const r = await w.ingest("04-seo", [{ ...flag(CAREER, "low_ctr"), meta: { title: HIRING.title, body: HIRING.text, stateHash: "rev-2" } }]);
    expect(r.retired).toBe(1);
  });

  it("is refused as the subject of a new article and as an episode to clip", async () => {
    await start();
    const r06 = await w.ingest("06-editorial", [
      { kind: "content_gap", summary: "a gap", url: null as never, meta: { topic: "How to start your freelance career" } },
      { kind: "content_gap", summary: "a gap", url: null as never, meta: { topic: "How to hire a freelance copywriter" } },
    ]);
    expect(r06).toMatchObject({ retired: 1, opportunities: 1 });
    const r10 = await w.ingest("10-video-podcasts", [
      { kind: "new_episode", summary: "New episode: Quit your job and go freelance", url: "https://pod.example/1", meta: { title: "Quit your job and go freelance" } },
      { kind: "new_episode", summary: "New episode: How agencies choose suppliers", url: "https://pod.example/2", meta: { title: "How agencies choose suppliers" } },
    ]);
    expect(r10).toMatchObject({ retired: 1, opportunities: 1 });
  });
});

describe("an indirect invitation only the classifier recognises", () => {
  const ready = async () => {
    await w.account("blog-legiit", "legiit_blog", ["blog.posts.update", "blog.posts.create"]);
    for (const c of [INDIRECT, HIRING]) {
      w.live.set(c.source, "rev-1");
      await inFeed(c, "rev-1");
    }
    await w.ingest("04-seo", [flag(INDIRECT, "low_ctr", { stateHash: "rev-1" }), flag(HIRING, "low_ctr", { stateHash: "rev-1" })]);
  };

  it("is read before anything is made from it, blocked for good, and every later finding on the page is retired at once", async () => {
    const m = await start(sneaky);
    await ready();
    expect((await opps(INDIRECT.source)).map((o) => o.state)).toEqual(["detected"]);
    await w.run(4);
    expect((await opps(INDIRECT.source))[0]).toMatchObject({ state: "retired", decision: { reason: "seller rule: recruitment" } });
    expect(await w.q(`select count(*)::int as n from ov.assets a join ov.work_orders o on o.id = a.work_order_id where o.meta->'liveTarget'->>'url' = $1`, [INDIRECT.source])).toEqual([{ n: 0 }]);
    // The hiring guide's change is prepared and waits for review B; its reading is kept with the certificate it ran under.
    expect((await w.waiting("legiit_blog")).map((x) => x.item_key)).toEqual([`live:${HIRING.source}`]);
    expect(await w.q(`select recruits, cert_hash is not null as certified, run_id is not null as run from ov.content_clearances order by recruits`)).toEqual([{ recruits: false, certified: true, run: true }, { recruits: true, certified: true, run: true }]);
    const before = m.reads();
    const again = await w.ingest("06-editorial", [{ kind: "refresh_candidate", summary: "an existing post", url: INDIRECT.source, meta: { existingUrl: INDIRECT.source, existingTitle: "Something harmless", topic: "evening routines" } }]);
    expect(again.retired).toBe(1);
    expect(m.reads()).toBe(before);
  });

  it("blocks a prepared change whose page turned into an invitation before it was sent, approved or not", async () => {
    await start(sneaky);
    await ready();
    await w.run(4);
    const [held] = await w.waiting("legiit_blog");
    // The page is edited on Legiit without a new revision reaching this change: the same address now invites sellers.
    w.h.clock.advance(60);
    await inFeed(HIRING, null, INDIRECT.text, INDIRECT.title);
    await w.decide([held!.id], "approve");
    await w.run(4);
    expect(w.writes).toEqual([]);
    expect((await w.q(`select state, state_reason from ov.actions where id = $1`, [held!.action_id]))[0]).toMatchObject({ state: "retired", state_reason: expect.stringMatching(/recruit|seller/i) });
  });
});

describe("work already waiting when the rule changes", () => {
  it("is judged again: recruiting work and everything unsent from it is retired with its history, the rest carries on", async () => {
    await start();
    await w.account("blog-legiit", "legiit_blog", ["blog.posts.update"]);
    for (const c of [CAREER, HIRING]) w.live.set(c.source, "rev-1");
    // As production recorded it: judged by the earlier rule, before the page's own text was read. The change prepared
    // from it waits for review.
    const early = { ...CAREER, title: "A helpful post", text: "Notes on layout." };
    await inFeed(early, "rev-1");
    await inFeed(HIRING, "rev-1");
    await w.ingest("04-seo", [flag(early, "low_ctr", { stateHash: "rev-1" }), flag(HIRING, "low_ctr", { stateHash: "rev-1" })]);
    await w.run(4);
    expect(await w.waiting("legiit_blog")).toHaveLength(2);
    w.h.clock.advance(60);
    await inFeed(CAREER, "rev-1");
    await w.h.su(`update ov.seller_gate_records set rule_version = 'seller-rule/4'`);
    await w.run(2);
    const [career] = await opps(CAREER.source);
    expect(career).toMatchObject({ state: "retired", decision: { reason: "seller rule: recruitment", violations: [{ code: "existing_content_recruits" }] } });
    expect(career.decision.earlier).toBeTruthy();
    expect((await w.waiting("legiit_blog")).map((x) => x.item_key)).toEqual([`live:${HIRING.source}`]);
    expect(await w.q(`select d.state from ov.decision_items d where d.item_key = $1`, [`live:${CAREER.source}`])).toEqual([{ state: "expired" }]);
    expect(await w.q(`select distinct state from ov.work_orders where meta->'liveTarget'->>'url' = $1`, [CAREER.source])).toEqual([{ state: "retired" }]);
    // The rest carries the current version, so nothing is queued again.
    expect(await w.q(`select distinct g.rule_version from ov.opportunities o join ov.seller_gate_records g on g.id = o.intake_gate_id where o.state <> 'retired'`)).toEqual([{ rule_version: SELLER_RULE_VERSION }]);
    const jobs = (await w.q(`select count(*)::int as n from ov.jobs where class = 'rule_recheck'`))[0].n;
    w.h.clock.advance(7200);
    await w.run(1);
    expect((await w.q(`select count(*)::int as n from ov.jobs where class = 'rule_recheck'`))[0].n).toBe(jobs);
    expect(w.writes).toEqual([]);
  });
});
