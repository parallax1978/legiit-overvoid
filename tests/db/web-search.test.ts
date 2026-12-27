/**
 * General web search as a discovery source (OD-24; D-054): the queries come from verified categories, a result is only
 * a lead until its page has been read, a buyer's need becomes an opportunity with its source and date, people offering
 * services do not, a missing setting or an empty balance holds the source with a reason, and nothing is read twice.
 */
import { afterEach, describe, expect, it } from "vitest";
import { asInstaller, harness, type Harness } from "../support/harness";
import { resyncAfterRelease } from "../../src/db/bootstrap";
import { coreHandlers } from "../../src/engine/handlers";
import { createModelDouble } from "../../packages/emulators/src/model-double";
import { webAdapter } from "../../src/providers/web";
import { NOT_PROSPECTS, OPEN_COMMUNITIES, searchesFor, servicePhrase, type SearchLane } from "../../src/families/search-plan";
import { findRecruitmentWording } from "../../src/core/policy/seller-rule";
import { normalizePageUrl } from "../../src/engine/pipeline/found-pages";
import { neverAsked } from "../../src/engine/pipeline/sources-sync";
import { EVIDENCE_RULE } from "../../src/families/evidence";
import type { WebSearchHit, WebSearchPort, WebSearchQuery } from "../../src/providers/types";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const page = (title: string, body: string, head = "") => `<html lang="en"><head><title>${title}</title>${head}</head><body><main>${body}</main></body></html>`;
const PAGES: Record<string, string> = {
  // The page says when it was written; the search engine gives it another date (hit(), below).
  "https://community.shopify.com/t/need-seo/101": page("Need SEO help", "<p>We need to hire an SEO freelancer for our store, who do you recommend?</p>", `<meta property="article:published_time" content="2026-12-20T09:00:00Z">`),
  "https://community.shopify.com/t/offer-seo/102": page("[Offer] SEO", "<p>I am a freelance writer looking for work and I offer my services to stores.</p>"),
  "https://show.example/guest": page("Agency Talk podcast", "<p>Agency Talk is a podcast for marketing agency owners. Apply to be a guest on our show about SEO and marketing.</p>"),
};

function world(search: (q: WebSearchQuery) => WebSearchHit[]) {
  const asked: WebSearchQuery[] = [];
  const fetched: string[] = [];
  const port: WebSearchPort = {
    async search(q) {
      asked.push(q);
      return { askedAs: q.query, engine: "test search", modelId: "m", reference: null, costUsd: 0.006, hits: search(q) };
    },
  };
  const fetch = async (u: string | URL) => {
    const url = String(u);
    if (url.endsWith("/robots.txt")) return new Response("User-agent: *\nAllow: /", { status: 200, headers: { "content-type": "text/plain" } });
    fetched.push(url);
    return PAGES[url] ? new Response(PAGES[url], { status: 200, headers: { "content-type": "text/html" } }) : new Response("gone", { status: 404 });
  };
  return { port, asked, fetched, fetch };
}
const start = async (w: ReturnType<typeof world> | null, model = createModelDouble()) => {
  h = await harness({ adapters: [webAdapter], handlers: coreHandlers, model, certify: true, search: w?.port ?? null, ...(w ? { fetch: w.fetch as never } : {}) });
  for (const [key, name] of [["category:seo", "seo"], ["category:video", "video"]]) await h.su(`insert into ov.facts (key, value, status, verified_at) values ($1, $2, 'verified', $3)`, [key, { name, level: "category" }, h.clock.now()]);
};
const pulses = async (n: number) => {
  for (let i = 0; i < n; i++) {
    await h!.tick();
    h!.clock.advance(300);
  }
};
const hit = (url: string, publishedAt: string | null = "2026-12-28T00:00:00.000Z"): WebSearchHit => ({ url, title: "t", snippet: "s", publishedAt });

describe("what is searched for", () => {
  const cats = [{ name: "seo", level: "category" }, { name: "virtual assistant", level: "category" }, { name: "web development 1642503162", level: "subcategory" }, { name: "misc 1537163372", level: "subcategory" }, { name: "voice overs", level: "subcategory" }];
  it("asks from verified categories and published product needs, never for sellers, never about Superstar SEO", () => {
    for (const lane of ["demand", "international", "outreach", "mentions", "partners", "podcasts", "events"] as SearchLane[]) {
      const qs = searchesFor(lane, cats, ["Superstar SEO reviews", "how to become a freelancer on Legiit"], 2026);
      expect(qs.length, lane).toBeGreaterThan(0);
      expect(new Set(qs.map((q) => q.q)).size).toBe(qs.length);
      for (const q of qs) {
        expect(q.q).not.toMatch(/superstar/i);
        expect(findRecruitmentWording({ query: q.q })).toEqual([]);
        expect((q.include?.length ?? 0) <= 20 && (q.exclude?.length ?? 0) <= 20).toBe(true);
        expect(q.include && q.exclude).toBeFalsy();
      }
    }
    const demand = searchesFor("demand", cats).map((q) => q.q);
    // The marketplace and Command Center take turns from the first query on.
    expect(demand[0]).toContain("seo");
    expect(demand[1]).toMatch(/website needs fixed/);
    expect(demand.some((q) => q.includes("web development,"))).toBe(true);
    expect(demand.join()).not.toMatch(/misc|\d{5}/);
    expect(NOT_PROSPECTS).toContain("legiit.com");
    expect(OPEN_COMMUNITIES.some((d) => /reddit|x\.com/.test(d))).toBe(false);
  });
  it("leaves no kind of service out", () => {
    expect(servicePhrase("astrology psychic services")).toBe("astrology psychic");
    expect(servicePhrase("buy pbn domains")).toBe("buy pbn domains");
  });
  it("reads one page per discussion and no member profile", () => {
    expect(normalizePageUrl("https://community.shopify.com/t/need-seo/101/15")).toBe("https://community.shopify.com/t/need-seo/101");
    expect(normalizePageUrl("https://community.shopify.com/t/need-seo/101?page=2")).toBe("https://community.shopify.com/t/need-seo/101");
    expect(normalizePageUrl("https://community.shopify.com/u/someone")).toBeNull();
  });
});

describe("from a search to an opportunity", () => {
  it("reads the page a result names, keeps the buyer's own words and date, drops the seller, and never reads it twice", async () => {
    const w = world((q) => (q.query.startsWith("looking to hire") ? [hit("https://community.shopify.com/t/need-seo/101/15"), hit("https://community.shopify.com/t/need-seo/101"), hit("https://community.shopify.com/t/offer-seo/102")] : q.query.includes("podcast") ? [hit("https://show.example/guest", null)] : []));
    await start(w);
    await h!.su(`insert into ov.jobs (key, class, payload, due_at) values ('sync-now', 'sources_sync', '{}', $1)`, [h!.clock.now()]);
    await pulses(40);
    expect(await h!.su(`select count(*)::int n from ov.accounts`)).toEqual([{ n: 0 }]);
    const found = await h!.su(`select f.summary, f.quote, f.url, f.meta, f.fresh_until from ov.findings f where source_id = '02-research-listening:web.demand'`);
    expect(found.length).toBe(1);
    expect(found[0]).toMatchObject({ url: "https://community.shopify.com/t/need-seo/101" });
    expect(found[0].quote).toContain("hire an SEO freelancer");
    // The request is dated by the page's own date. The search engine's date is kept as that and nothing else (D-067).
    expect(found[0].meta.publishedAt).toBe("2026-12-20T09:00:00.000Z");
    expect(found[0].meta).toMatchObject({ freshness: "current", evidenceRule: EVIDENCE_RULE, dates: { said: "2026-12-20T09:00:00.000Z", searchEngine: "2026-12-28T00:00:00.000Z" } });
    expect(new Date(found[0].fresh_until).toISOString()).toBe("2027-01-19T09:00:00.000Z");
    expect(found[0].meta.found).toMatchObject({ via: "web_search_demand" });
    const opps = await h!.su(`select family, products, state, meta from ov.opportunities where family = '02-research-listening'`);
    expect(opps.length).toBe(1);
    expect(opps[0].products).toEqual(["marketplace"]);
    expect(opps[0].meta.sourceUrl).toBe("https://community.shopify.com/t/need-seo/101");
    // The same thread under two addresses, returned by every search, is one read.
    expect(w.fetched.filter((u) => u.includes("/101")).length).toBe(1);
    // A show that invites guests goes to the show reader through its own search.
    expect((await h!.su(`select kind from ov.findings where url = 'https://show.example/guest'`)).map((r) => r.kind)).toContain("podcast_guest_invitation");
    // Searches take turns through the list instead of asking the first ones again.
    const demand = w.asked.filter((q) => q.includeDomains?.length).map((q) => q.query);
    expect(new Set(demand.slice(0, 5)).size).toBe(5);
    const reads = await h!.su(`select outcome, new_items from ov.source_reads where source_id = '02-research-listening:web.search' order by id`);
    expect(reads[0]).toMatchObject({ outcome: "read" });
  });

  it("no search configured, or no credit left, holds the source with one item and leaves everything else running", async () => {
    await start(null);
    await pulses(3);
    const s = (await h!.su(`select active, last_outcome, last_outcome_detail from ov.sources where id = '02-research-listening:web.search'`))[0];
    expect(s).toMatchObject({ active: true, last_outcome: "held" });
    expect(s.last_outcome_detail).toMatch(/no web search is configured|no question to search for/);
    expect((await h!.su(`select count(*)::int n from ov.exceptions where kind = 'source_setup' and scope = 'operation:web.search.query' and state = 'open'`))[0].n).toBe(1);
    await h!.close();
    let empty = true;
    const w = world(() => {
      if (empty) throw Object.assign(new Error("web search failed: credits_exhausted: no credit left"), { failure: { class: "credits_exhausted", message: "no credit left" } });
      return [];
    });
    await start(w);
    await h!.su(`insert into ov.jobs (key, class, payload, due_at) values ('sync-now', 'sources_sync', '{}', $1)`, [h!.clock.now()]);
    await pulses(80);
    const open = async () => (await h!.su(`select summary from ov.exceptions where kind = 'source_setup' and scope = 'operation:web.search.query' and state = 'open'`)).map((r) => String(r.summary));
    expect((await open()).join()).toMatch(/no credit left/);
    expect((await h!.su(`select count(*)::int n from ov.source_reads where source_id = '01-virtual-cmo:results.review' and outcome <> 'failed'`))[0].n).toBeGreaterThan(3);
    empty = false; // the owner added credit: the next run works and the item closes by itself
    await pulses(300);
    expect(await open()).toEqual([]);
  }, 120_000);

  it("goes on searching within minutes of the credit coming back, not at the next interval (D-108)", async () => {
    let empty = true;
    let balanceMinor = 0;
    const w = world(() => {
      if (empty) throw Object.assign(new Error("web.search.query failed: credits_exhausted: AI Gateway has no credit left for web searches"), { failure: { class: "credits_exhausted", message: "AI Gateway has no credit left for web searches" } });
      return [];
    });
    const model = Object.assign(createModelDouble(), { credits: async () => ({ amountMinor: balanceMinor, currency: "USD", detail: "test" }) });
    await start(w, model);
    await h!.su(`insert into ov.jobs (key, class, payload, due_at) values ('sync-now', 'sources_sync', '{}', $1)`, [h!.clock.now()]);
    const held = async () => (await h!.su(`select id from ov.sources where kind = 'web.search' and last_outcome = 'held' and last_outcome_detail like '%credits_exhausted%' order by id`)).map((r) => String(r.id));
    for (let i = 0; i < 80 && (await held()).length < 3; i++) await pulses(1);
    await pulses(5);
    const waiting = await held();
    expect(waiting.length).toBeGreaterThan(2);
    // No credit: nothing is asked again before its own time.
    const before = w.asked.length;
    await pulses(4);
    expect(w.asked.length).toBe(before);
    empty = false;
    balanceMinor = 2000;
    await pulses(8);
    expect(await held()).toEqual([]);
    const jobs = await h!.su(`select payload->>'sourceId' as id, count(*)::int n from ov.jobs where class = 'discover' and state = 'queued' and payload->>'sourceId' = any($1::text[]) group by 1`, [waiting]);
    expect(jobs.every((j) => Number(j.n) <= 1)).toBe(true);
  }, 120_000);

  it("asks a question that was never asked before the round, and the round keeps its place", async () => {
    const w = world(() => []);
    await start(w);
    const searches = ["q0", "q1", "q2", "q3", "q4", "q5", "q6", "q7"].map((q) => ({ q }));
    const read = (cursor: Record<string, unknown>, maxItems = 3) => webAdapter.read!(h!.deps.providerCtx, { operation: "web.search.query", accountId: null, externalAccountId: null, cursor, params: { lane: "demand", searches, maxItems } });
    const asked = () => w.asked.splice(0).map((q) => q.query);

    // Nothing new: the round goes on from where it stands.
    expect((await read({ next: 3 })).cursor).toMatchObject({ next: 6 });
    expect(asked()).toEqual(["q3", "q4", "q5"]);
    // One new question, and one that has left the list since: the new one first, then the round, which moves by two.
    const one = await read({ next: 3, first: ["q7", "no longer asked"] });
    expect(asked()).toEqual(["q7", "q3", "q4"]);
    expect(one.cursor).toMatchObject({ next: 5 });
    expect(one.cursor.first).toBeUndefined();
    // More new questions than one run asks: the rest stay first for the next run, and the round has not moved.
    const many = await read({ next: 3, first: ["q7", "q6", "q0", "q1"] });
    expect(asked()).toEqual(["q7", "q6", "q0"]);
    expect(many.cursor).toMatchObject({ next: 3, first: ["q1"] });
    // A new question that is the round's next one is asked once, and the round passes over it.
    const same = await read({ next: 3, first: ["q3"] });
    expect(asked()).toEqual(["q3", "q4", "q5"]);
    expect(same.cursor).toMatchObject({ next: 6 });
    expect(same.cursor.first).toBeUndefined();
    await h!.close();

    // A search that fails after one succeeded ends the run there: what was not asked stays first, the round stays put.
    let n = 0;
    const failing = world(() => {
      if (++n === 2) throw Object.assign(new Error("web search failed"), { failure: { class: "transient", message: "the search engine did not answer" } });
      return [];
    });
    await start(failing);
    const cut = await webAdapter.read!(h!.deps.providerCtx, { operation: "web.search.query", accountId: null, externalAccountId: null, cursor: { next: 3, first: ["q7", "q6"] }, params: { lane: "demand", searches, maxItems: 3 } });
    expect(cut.cursor).toMatchObject({ next: 3, first: ["q6"], error: "transient: the search engine did not answer" });

    // Which questions are new when a list changes: those the list before it did not hold. A first list has none.
    expect(neverAsked([{ q: "a" }, { q: "b" }], ["n1", "a", "n2", "b"], undefined)).toEqual({ all: ["n1", "n2"], added: 2 });
    expect(neverAsked([{ q: "a" }, { q: "b" }], ["a", "b", "n3"], ["n1", "dropped"])).toEqual({ all: ["n3"], added: 1 });
    expect(neverAsked([{ q: "a" }, { q: "n1" }], ["a", "n1", "n3"], ["n1"])).toEqual({ all: ["n1", "n3"], added: 1 });
    expect(neverAsked([{ q: "a" }], ["a"], ["a"])).toEqual({ all: ["a"], added: 0 });
    expect(neverAsked(undefined, ["a", "b"], undefined)).toEqual({ all: [], added: 0 });
    expect(neverAsked([], ["a", "b"], undefined)).toEqual({ all: [], added: 0 });
  });

  it("a new question is searched at once and not when the round returns to it; the early read leaves one series of runs, not two", async () => {
    const w = world(() => []);
    await start(w);
    const SEARCH = "02-research-listening:web.search";
    const src = async () => (await h!.su(`select config, cursor, next_run_at, last_run_at from ov.sources where id = $1`, [SEARCH]))[0]!;
    // The buyers' lane asks inside the open communities and names no country.
    const demand = () => w.asked.filter((q) => (q.includeDomains ?? []).includes(OPEN_COMMUNITIES[0]) && !q.country).map((q) => q.query);
    const scheduled = () => h!.su<{ id: string; due_at: Date }>(`select id, due_at from ov.jobs where class = 'discover' and payload->>'sourceId' = $1 and state = 'queued' and coalesce(payload->>'pendingOnly', 'false') <> 'true' and coalesce(payload->>'foundOnly', 'false') <> 'true' order by due_at`, [SEARCH]);
    const sync = (key: string) => h!.su(`insert into ov.jobs (key, class, payload, due_at) values ($1, 'sources_sync', '{}', $2)`, [key, h!.clock.now()]);
    await sync("sync-now");
    for (let i = 0; i < 60 && !(await src())?.last_run_at; i++) await pulses(1);
    const first = await src();
    const perRun = (first.cursor.ran as unknown[]).length;
    expect(perRun).toBeGreaterThan(0);
    expect(first.cursor.first).toBeUndefined();
    const interval = new Date(first.next_run_at).getTime() - new Date(first.last_run_at).getTime();
    expect(interval).toBeGreaterThan(3600_000);
    expect(await scheduled()).toHaveLength(1);

    // Half an interval later staff add questions, more than one run asks. They have never been asked: the source is
    // due now.
    h!.clock.advance(Math.floor(interval / 2000));
    const fresh = Array.from({ length: perRun + 1 }, (_, i) => `need a bookkeeper for my cafe ${i + 1}`);
    await h!.su(`insert into ov.staff_lists (key, items) values ('listening_queries', $1) on conflict (key) do update set items = excluded.items`, [JSON.stringify(fresh)]);
    const before = demand().length;
    await sync("sync-again");
    await pulses(1);
    expect((await src()).cursor.first).toEqual(fresh);
    expect(new Date((await src()).next_run_at).getTime()).toBeLessThanOrEqual(h!.clock.now().getTime());
    // Within a few pulses every one of them has been asked, the new ones before anything else, in two runs: the first
    // asked as many as a run asks and ran again at the next pulse for the one left.
    await pulses(4);
    const asked = demand().slice(before);
    expect(asked.slice(0, fresh.length)).toEqual(fresh);
    expect(asked).toHaveLength(2 * perRun);
    const after = await src();
    expect(after.cursor.first).toBeUndefined();
    expect(new Date(after.next_run_at).getTime() - new Date(after.last_run_at).getTime()).toBe(interval);

    // A question the list gains while a search run is under way (the plan is rebuilt in another job) is not lost
    // when that run records where its round stands: it is asked by the next run, once.
    const late = "need a bookkeeper for my cafe, added during a run";
    const port = h!.deps.providerCtx.search!;
    const realSearch = port.search.bind(port);
    let added = false;
    port.search = async (q) => {
      if (!added && (q.includeDomains ?? []).includes(OPEN_COMMUNITIES[0]) && !q.country) {
        added = true;
        await h!.su(`update ov.sources set config = jsonb_set(config, '{searches}', (config->'searches') || $2::jsonb), cursor = jsonb_set(cursor, '{first}', $3::jsonb) where id = $1`, [SEARCH, JSON.stringify([{ q: late, include: [...OPEN_COMMUNITIES] }]), JSON.stringify([late])]);
      }
      return realSearch(q);
    };
    await h!.su(`insert into ov.jobs (key, class, payload, due_at) values ('test:search:widened', 'discover', $2, $1)`, [h!.clock.now(), JSON.stringify({ sourceId: SEARCH, family: "02-research-listening", widened: true })]);
    const wasAdded = () => added;
    for (let i = 0; i < 5 && !wasAdded(); i++) await pulses(1);
    expect(added).toBe(true);
    port.search = realSearch;
    expect((await src()).cursor.first).toEqual([late]);
    for (let i = 0; i < 5 && (await src()).cursor.first; i++) await pulses(1);
    expect((await src()).cursor.first).toBeUndefined();
    expect(demand().filter((q) => q === late)).toHaveLength(1);

    // Several runs of the source's own series are queued by now: the one from before the early read and the
    // successors of the runs since. All but the last were overtaken: each reads nothing and queues nothing when its
    // time comes, and one series remains.
    const waiting = await scheduled();
    expect(waiting.length).toBeGreaterThanOrEqual(3);
    const state = async (id: string) => (await h!.su(`select state, result from ov.jobs where id = $1`, [id]))[0]!;
    const runAt = async (job: { id: string; due_at: Date }) => {
      h!.clock.advance(Math.max(0, Math.ceil((new Date(job.due_at).getTime() - h!.clock.now().getTime()) / 1000)));
      for (let i = 0; i < 5 && (await state(job.id)).state === "queued"; i++) await pulses(1);
      return state(job.id);
    };
    const searchesBefore = demand().length;
    for (const overtaken of waiting.slice(0, -1)) {
      expect(await runAt(overtaken)).toMatchObject({ state: "succeeded", result: { skipped: "another run read this source since this one was queued" } });
      expect(demand().length).toBe(searchesBefore);
    }
    expect((await scheduled()).map((j) => j.id)).toEqual([waiting.at(-1)!.id]);
    // At its own time the remaining run reads as usual and queues its successor.
    expect((await runAt(waiting.at(-1)!)).state).toBe("succeeded");
    expect(demand().slice(searchesBefore)).toHaveLength(perRun);
    expect(await scheduled()).toHaveLength(1);
  }, 120_000);

  it("a release that goes live over a running system rebuilds the search plans once; a database with no search source queues nothing", async () => {
    await start(world(() => []));
    const queued = () => h!.su(`select key, state from ov.jobs where class = 'sources_sync' and key like 'sources_sync:release:%' order by key`);
    const release = (revision: string) => asInstaller(h!, (c) => resyncAfterRelease(c, revision, h!.clock.now()));
    // No search source yet: nothing to rebuild.
    expect(await release("rev-1")).toBe(false);
    expect(await queued()).toEqual([]);
    // Once the system runs, a release queues one rebuild, however often the deploy is repeated for it.
    await h!.su(`insert into ov.jobs (key, class, payload, due_at) values ('sync-now', 'sources_sync', '{}', $1)`, [h!.clock.now()]);
    await pulses(2);
    expect((await h!.su(`select 1 from ov.sources where kind = 'web.search'`)).length).toBeGreaterThan(0);
    expect(await release("rev-2")).toBe(true);
    expect(await release("rev-2")).toBe(false);
    expect(await queued()).toEqual([{ key: "sources_sync:release:rev-2", state: "queued" }]);
    await pulses(2);
    expect(await queued()).toEqual([{ key: "sources_sync:release:rev-2", state: "succeeded" }]);
    expect(await release("rev-3")).toBe(true);
  });

  it("a release asks for no strategy, also when the last attempt at one stored nothing (D-100)", async () => {
    await start(world(() => []));
    const looks = () => h!.su(`select key, class, state, payload from ov.jobs where key like 'strategy:release:%' order by key`);
    const release = (revision: string) => asInstaller(h!, (c) => resyncAfterRelease(c, revision, h!.clock.now()));
    await release("rev-1");
    expect(await looks()).toEqual([]);
    // The attempt the replaced release made, on record as the strategy job leaves it.
    await h!.su(`insert into ov.exceptions (kind, scope, summary, tried, if_no_answer, smallest_fix) values ('strategy', 'strategy:0123456789abcdef', 'No new marketing strategy was stored. The model did not answer in time.', '{}', 'x', 'y')`);
    await release("rev-2");
    await release("rev-2");
    expect(await looks()).toEqual([]);
  });
});
