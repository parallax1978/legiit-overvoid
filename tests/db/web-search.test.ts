/**
 * General web search as a discovery source (OD-24; D-054): the queries come from verified categories, a result is only
 * a lead until its page has been read, a buyer's need becomes an opportunity with its source and date, people offering
 * services do not, a missing setting or an empty balance holds the source with a reason, and nothing is read twice.
 */
import { afterEach, describe, expect, it } from "vitest";
import { harness, type Harness } from "../support/harness";
import { coreHandlers } from "../../src/engine/handlers";
import { createModelDouble } from "../../packages/emulators/src/model-double";
import { webAdapter } from "../../src/providers/web";
import { NOT_PROSPECTS, OPEN_COMMUNITIES, searchesFor, servicePhrase, type SearchLane } from "../../src/families/search-plan";
import { findRecruitmentWording } from "../../src/core/policy/seller-rule";
import { normalizePageUrl } from "../../src/engine/pipeline/found-pages";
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
});
