/**
 * What was kept from public pages under an earlier evidence rule is read again (D-067): each page is fetched once more
 * through the public reader, what was kept is judged by code against the page's own posts and dates, and every
 * opportunity and unsent piece of work resting on it is brought in line. Until that reading nothing is planned,
 * written or sent from it. Since rule 5 (D-072) the reader is asked one thing about a passage code lets stand: who is
 * speaking. A job advertisement or a provider's pitch that was kept as demand is withdrawn with that reason, and a
 * private draft written from the earlier reading is retired and written again from the current one. The four cases follow what production held on 2026-12-22: two "requests" read
 * from a seller's Related topics list, a request for accounts on a board for people seeking work, an eleven-month-old
 * request dated by its latest reply, and a request its asker had just come back to.
 */
import { afterEach, describe, expect, it } from "vitest";
import { harness, type Harness } from "../support/harness";
import { simAdapters, simWorld } from "../support/sim-adapters";
import { discourseTopic, hackerNewsComment, serving, sitePage } from "../support/forum-pages";
import directory from "../fixtures/legiit-directory.json";
import { coreHandlers } from "../../src/engine/handlers";
import { createModelDouble, RESPONDERS } from "../../packages/emulators/src/model-double";
import { webAdapter } from "../../src/providers/web";
import { insertOpportunity } from "../../src/engine/pipeline/discover";
import { awaitingEvidence, outdatedCount, workAwaitsEvidence } from "../../src/engine/evidence-rule";
import { stillToRead } from "../../src/engine/pipeline/strategy-wake";
import { EVIDENCE_RULE } from "../../src/families/evidence";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const START = "2026-12-23T03:00:00Z";
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.parse(START) - days * DAY).toISOString();
const SHOPIFY = "https://legiit.com/categories/ecommerce/shopify-woocommerce";
const MARKET = "https://legiit.com/marketplace";

const ASK_OLD = "I’m looking for an experienced developer for theme customization and store optimization.";
const ASK_NOW = "I’m looking for a Shopify developer to work with on an ongoing basis.";
const ASK_ACCOUNTS = "I am looking for a long-term, stable supplier. I need account resources for several AI services.";
const advert = discourseTopic({
  id: 930001, title: "Full store design for candle and tea brands, from $600", board: "Ask & Offer",
  posts: [{ author: "Lumen_Studio", at: ago(7), says: ["Hi everyone, I am Mara from Lumen, a small studio that designs full stores for product brands.", "Pricing, clearly: a full store design starts at $600, fixed."] }],
  related: [{ title: "Want help with designing a store", board: "Store Design", activity: "December 3, 2025" }, { title: "I would like to have my store checked for correct performance.", board: "Technical Q&A", activity: "April 14, 2025" }],
});
const old = discourseTopic({
  id: 930002, title: "Looking to hire a developer", board: "Ask & Offer", question: true,
  posts: [{ author: "Tessa_Shop", at: ago(338), says: ["Hi everyone!", ASK_OLD] }, { author: "DevForYou", at: ago(338), says: ["Hey, I would be happy to help you out with your store."] }, { author: "LateSeller", at: ago(9), says: ["Hi! I’m a freelance developer working with themes."] }],
});
const board = hackerNewsComment({ id: 70000001, author: "quietfox", at: ago(9), says: ASK_ACCOUNTS, on: { id: 70000000, title: "Ask HN: Who wants to be hired? (December 2026)" } });
const current = discourseTopic({
  id: 930003, title: "Looking for a Shopify developer", board: "Ask & Offer", question: true,
  posts: [{ author: "Zed_Store", at: ago(202), says: ["Hey everyone", ASK_NOW] }, { author: "DevForYou", at: ago(120), says: ["Hi Zed, I’d be interested in working with you long-term."] }, { author: "Zed_Store", at: ago(6), says: ["Thanks for reaching out. Could you share your CV?"] }],
});
const GONE = "https://community.shopify.com/t/need-a-store-audit/930004";
const NAV = "https://blog.example/suppliers";
const GUESTS = "https://agencyblog.example/write-for-us";
const PAGES: Record<string, string> = {
  // This page invites articles in its own words. What was kept from it was a list in its side box.
  [GUESTS]: sitePage({ title: "Write for us", main: "<p>We accept guest posts from people who run marketing agencies. Send a short outline and two samples.</p>", aside: `<h3>Popular tools</h3><ul><li><a href="https://a.example/">Rank tracker</a></li><li><a href="https://b.example/">Invoice maker</a></li></ul>` }),
  [advert.url]: advert.html, [old.url]: old.html, [board.url]: board.html, [current.url]: current.html,
  // "Write for us" is a link in this page's menu, not something the page says.
  [NAV]: sitePage({ title: "How we choose suppliers", nav: `<a href="/">Home</a> <a href="/write-for-us">Write for us: we accept guest posts</a>`, main: "<p>We buy packaging from three suppliers and review them every spring.</p>" }),
};

/** One finding as production stored it under the earlier rule: the search engine's date as its date, no page dates. */
async function stored(source: string, url: string, quote: string, over: { kind?: string; service?: string | null; summary?: string; searchDate?: string; meta?: Record<string, unknown> } = {}) {
  const now = h!.clock.now();
  const key = `${source}:${url}:${quote.slice(0, 24)}`;
  await h!.su(
    `insert into ov.findings (signal_ids, source_id, family, kind, summary, quote, url, observed_at, products, evidence_strength, fresh_until, meta, dedupe_key)
     values ('{}', $1, split_part($1, ':', 1), $2, $3, $4, $5, $6, $7, 0.8, $8, $9, $10)`,
    [source, over.kind ?? "demand", over.summary ?? "A buyer asks for help", quote, url, now, source.endsWith("web.demand") ? ["marketplace"] : [], new Date(now.getTime() + 14 * DAY),
      { buyerIntent: "buyer", service: over.service ?? "Shopify developer", itemKind: "page", publishedAt: over.searchDate ?? ago(9), found: { via: "web_search_demand", context: "looking to hire a shopify developer", publishedAt: over.searchDate ?? ago(9) }, evidenceRule: EVIDENCE_RULE, ...over.meta }, key],
  );
  return String((await h!.su(`select id from ov.findings where dedupe_key = $1`, [key]))[0].id);
}
/** The opportunity discovery made from those findings at the time: a current request, open for two weeks, linking the
 * marketplace with the service's category page on record (as production's were). */
async function opportunity(key: string, findingIds: string[], angle: string, sourceUrl: string, servicePage: string | null = SHOPIFY) {
  const now = h!.clock.now();
  const c = await h!.t.su.connect();
  try {
    expect(await insertOpportunity(c, { family: "02-research-listening", origin: "listening", findingIds, products: ["marketplace"], objective: "buyer_acquisition", audienceIntents: ["buyers_of_services"], angle, workKind: "original", destinationUrl: MARKET, deadline: new Date(now.getTime() + 14 * DAY), nextCheckAt: now, ownerRole: "strategist", dedupeKey: key, components: { evidenceStrength: 0.8, audienceRelevance: 0.8 }, meta: { sourceUrl, findingKind: "demand", ...(servicePage ? { servicePage } : {}) } }, "live", now)).toBe("inserted");
  } finally {
    c.release();
  }
  return String((await h!.su(`select id from ov.opportunities where dedupe_key = $1`, [key]))[0].id);
}
const run = async (cls: string) => h!.su(`insert into ov.jobs (key, class, payload, due_at) values ($1, $2, '{}', $3)`, [`now:${cls}:${h!.clock.now().toISOString()}`, cls, h!.clock.now()]);
const pulses = async (k: number, until?: () => Promise<boolean>) => {
  for (let i = 0; i < k; i++) {
    if (until && (await until())) return;
    await h!.tick();
    h!.clock.advance(300);
  }
};
const one = async (sql: string, params: unknown[] = []) => (await h!.su(sql, params))[0] as any;
const finding = (id: string) => one(`select evidence_strength::float as strength, fresh_until, meta from ov.findings where id = $1`, [id]);
const opp = (id: string) => one(`select state, angle, deadline, decision, finding_ids, meta from ov.opportunities where id = $1`, [id]);
const work = (oppId: string) => h!.su(`select id, state, preview, angle, meta->>'retired' as retired from ov.work_orders where opportunity_id = $1 order by created_at`, [oppId]);

describe("re-reading what was kept under an earlier evidence rule (D-067)", () => {
  it("withdraws what the page does not say, keeps real requests with their own dates, and brings opportunities and previews in line, asking the reader only who is speaking", async () => {
    const web = serving(PAGES);
    const w = simWorld();
    h = await harness({ adapters: [...simAdapters(w).filter((a) => a.id !== "simweb"), webAdapter], handlers: coreHandlers, model: createModelDouble(), certify: true, fetch: web.fetch as never, start: START });
    for (const d of directory as Array<{ name: string; level: string; parent: string | null; url: string }>) await h.su(`insert into ov.facts (key, value, status, verified_at) values ($1, $2, 'verified', $3)`, [`category:${d.parent ? `${d.parent}/` : ""}${d.name}`, d, h.clock.now()]);
    for (const url of [SHOPIFY, MARKET]) await h.su(`insert into ov.destinations (url, final_url, destination_class, destination_group, product, status, title, main_offer, last_rendered_at) values ($1, $1, 'buyer', 'legiit_com', 'marketplace', 'healthy', 'Hire freelancers', 'Services', $2)`, [url, h.clock.now()]);
    const DEMAND = "02-research-listening:web.demand";
    const PROSPECTS = "15-outreach:web.prospects";
    await h.su(`insert into ov.sources (id, family, kind, config, active) values ($1, '02-research-listening', 'web.demand', '{}', false), ($2, '15-outreach', 'web.prospects', '{}', false)`, [DEMAND, PROSPECTS]);

    // What production held.
    const a1 = await stored(DEMAND, advert.url, "Want help with designing a store", { service: "Shopify store design", searchDate: ago(7) });
    const a2 = await stored(DEMAND, advert.url, "I would like to have my store checked for correct performance.", { service: "Shopify store performance review", searchDate: ago(7) });
    const b1 = await stored(DEMAND, old.url, ASK_OLD, { service: "Shopify development: theme customization and store optimization", summary: "Hiring a Shopify developer for theme customization" });
    const c1 = await stored(DEMAND, board.url, ASK_ACCOUNTS, { service: "Supply of account resources for AI services", summary: "Buyer seeking a long-term supplier of AI account resources" });
    const d1 = await stored(DEMAND, current.url, ASK_NOW, { service: "Ongoing Shopify developer for store development", summary: "Ongoing Shopify developer hire", searchDate: ago(6) });
    const e1 = await stored(DEMAND, GONE, "We need someone to audit our store this month.", { service: "Shopify store audit" });
    const n1 = await stored(PROSPECTS, NAV, "Write for us: we accept guest posts", { kind: "contribution_invitation", service: null, summary: "How we choose suppliers invites contributions", meta: { buyerIntent: undefined, itemKind: undefined } });
    const g1 = await stored(PROSPECTS, GUESTS, "Popular tools - Rank tracker - Invoice maker", { kind: "resource_page_omits_legiit", service: null, summary: "Write for us lists resources in Legiit's categories without Legiit", meta: { buyerIntent: undefined, itemKind: undefined } });
    const B = await opportunity("b", [b1], "Hiring a Shopify developer for theme customization", old.url);
    const C = await opportunity("c", [c1], "Buyer seeking a long-term supplier of AI account resources", board.url, null);
    const D = await opportunity("d", [d1], "Ongoing Shopify developer hire", current.url);

    // Private previews were written from three of them, by the real path (the day's ceiling is three).
    await run("select");
    await pulses(40, async () => (await one(`select count(*)::int n from ov.work_orders where preview and state = 'preview'`)).n >= 3);
    expect((await h.su(`select opportunity_id from ov.work_orders where preview and state = 'preview'`)).map((r: any) => r.opportunity_id).sort()).toEqual([B, C, D].sort());
    const A = await opportunity("a", [a1, a2], "Help designing a store", advert.url);
    const E = await opportunity("e", [e1], "A store audit this month", GONE);

    // The records as they were before the rule: none carries the rule it was read under.
    await h.su(`update ov.findings set meta = meta - 'evidenceRule'`);
    const before = { extractor: (await one(`select count(*)::int n from ov.role_runs where role_id = 'extractor'`)).n, fetched: web.asked.length };
    const c = await h.t.su.connect();
    try {
      // Until they are read again nothing is planned on them and nothing made from them is written or sent.
      expect([...(await awaitingEvidence(c, [A, B, C, D, E]))].sort()).toEqual([A, B, C, D, E].sort());
      const wo = (await work(B))[0] as any;
      expect(await workAwaitsEvidence(c, wo.id)).toBe(true);
    } finally {
      c.release();
    }

    // The scheduler notices and reads every page again, by itself.
    await pulses(6, async () => (await one(`select count(*)::int n from ov.jobs where class = 'evidence_recheck' and state = 'succeeded'`)).n > 0);
    const job = await one(`select result from ov.jobs where class = 'evidence_recheck' and state = 'succeeded' order by updated_at limit 1`);
    expect(job.result).toMatchObject({ rule: EVIDENCE_RULE, pages: 7, kept: 3, withdrawn: 4, unread: 1 });

    // 1. The two "requests" were titles in the seller's Related topics list: withdrawn, and their opportunity retired.
    for (const id of [a1, a2]) expect((await finding(id)).meta.withdrawn.reason).toMatch(/not in the page's own content/);
    expect(await opp(A)).toMatchObject({ state: "retired", decision: { reason: expect.stringMatching(/evidence did not stand/), evidenceRule: EVIDENCE_RULE } });

    // 2. The request for accounts was posted where people post to be hired: withdrawn, its preview retired, nothing sent.
    expect((await finding(c1)).meta.withdrawn.reason).toMatch(/where people post to be hired/);
    expect((await opp(C)).state).toBe("retired");
    expect(await work(C)).toMatchObject([{ state: "retired", retired: expect.stringMatching(/evidence did not stand/) }]);

    // 3. The eleven-month-old request stands as what it is: written in January, last touched by somebody else, the
    // search engine's date recorded as that. It has no window, its angle says so, and the preview written as if it were
    // fresh demand is retired.
    const fb = await finding(b1);
    expect(fb.meta).toMatchObject({ freshness: "older", evidenceRule: EVIDENCE_RULE, publishedAt: ago(338), dates: { said: ago(338), speakerLastActive: ago(338), lastPost: ago(9), lastPostBy: "somebody else", searchEngine: ago(9) }, speaker: { name: "Tessa_Shop", role: "opened the discussion" } });
    expect(fb.fresh_until).toBeNull();
    expect(fb.strength).toBeLessThan(0.7);
    const ob = await opp(B);
    expect(ob.angle).toMatch(/^A lasting topic from an older discussion \(January 2026\), not a current request: Hiring a Shopify developer/);
    expect(ob.deadline).toBeNull();
    expect(ob.meta).toMatchObject({ demand: "older", saidAt: ago(338), sourceUrl: old.url });
    expect((await work(B))[0]).toMatchObject({ state: "retired", retired: expect.stringMatching(/^evidence read again/) });

    // 4. The request its asker came back to last week is current, from the asker's own last post, and the reader says
    // who is speaking: a person asking to hire. The draft written from the earlier reading is retired with that reason
    // and the request is planned again, so the next draft comes from the current reading.
    const fd = await finding(d1);
    expect(fd.meta).toMatchObject({ freshness: "current", signal: "buying_request", buyerIntent: "buyer", dates: { said: ago(202), speakerLastActive: ago(6), lastPostBy: "the person quoted" } });
    expect(fd.meta.wants).toContain("Shopify developer");
    expect(new Date(fd.fresh_until).toISOString()).toBe(new Date(Date.parse(ago(6)) + 30 * DAY).toISOString());
    expect(await opp(D)).toMatchObject({ state: "detected", angle: "Ongoing Shopify developer hire", meta: { demand: "current" } });
    expect(await work(D)).toMatchObject([{ state: "retired", retired: expect.stringMatching(/^evidence read again: this draft was written from an earlier reading/) }]);

    // A reading taken from the page's menu is withdrawn too.
    expect((await finding(n1)).meta.withdrawn.reason).toMatch(/navigation|not its content/);
    // A page whose own content shows something else than was kept from its side box keeps its finding as what it shows.
    const g = await one(`select kind, dedupe_key, quote, meta from ov.findings where id = $1`, [g1]);
    expect(g).toMatchObject({ kind: "contribution_invitation", dedupe_key: `${PROSPECTS}:contrib:${GUESTS}` });
    expect(g.quote).toMatch(/accept guest posts/i);
    expect(g.meta.withdrawn).toBeUndefined();
    expect(g.meta.reread).toMatchObject({ was: "resource_page_omits_legiit" });

    // The reader was asked about the two pages whose passage code let stand, never about one code had already turned
    // down, and each page was fetched once.
    expect((await one(`select count(*)::int n from ov.role_runs where role_id = 'extractor'`)).n).toBe(before.extractor + 2);
    expect(web.asked.length - before.fetched).toBe(7);
    expect(w.writes).toEqual([]);

    // A page that cannot be read stays unevaluated and holds only its own opportunity, then is withdrawn as unverifiable.
    expect((await finding(e1)).meta.withdrawn).toBeUndefined();
    expect((await finding(e1)).meta.evidenceRecheck).toMatchObject({ tries: 1, last: "HTTP 404" });
    const c2 = await h.t.su.connect();
    try {
      expect([...(await awaitingEvidence(c2, [A, B, C, D, E]))]).toEqual([E]);
    } finally {
      c2.release();
    }
    await pulses(40, async () => !!(await finding(e1)).meta.withdrawn);
    expect((await finding(e1)).meta.withdrawn.reason).toMatch(/could not be read again/);
    expect((await opp(E)).state).toBe("retired");

    // Both requests now say who is speaking, and each is one person's thread: evidence, not a subject for a broadcast
    // post about them (D-074). Neither is drafted again, and each opportunity says why.
    h.clock.advance(25 * 3600);
    await h.su(`update ov.opportunities set next_check_at = $1 where id = any($2::uuid[])`, [h.clock.now(), [B, D]]);
    await run("select");
    await pulses(10);
    expect(((await work(B)) as any[]).map((x) => x.state)).toEqual(["retired"]);
    expect(((await work(D)) as any[]).map((x) => x.state)).toEqual(["retired"]);
    for (const id of [B, D]) expect((await opp(id)).decision.reason).toMatch(/^kept as evidence: one person's request on community\.shopify\.com/);
    const c3 = await h.t.su.connect();
    try {
      expect(await outdatedCount(c3)).toBe(0);
    } finally {
      c3.release();
    }
    // Nothing waits any more, so nothing more is queued.
    const queued = (await one(`select count(*)::int n from ov.jobs where class = 'evidence_recheck'`)).n;
    await pulses(14);
    expect((await one(`select count(*)::int n from ov.jobs where class = 'evidence_recheck'`)).n).toBe(queued);
  }, 240_000);

  it("asks the reader who is speaking: a job advertisement kept as demand is withdrawn as one, a demand count made from it is counted again, and with no qualified reader the page waits", async () => {
    const HIRING = "We need a Shopify developer for a full-time role with salary and benefits.";
    const job = discourseTopic({ id: 930010, title: "Shopify developer wanted", board: "Ask & Offer", question: true, posts: [{ author: "BrandCo", at: ago(5), says: ["Hi all.", HIRING] }] });
    const web = serving({ [job.url]: job.html, [current.url]: current.html });
    const w = simWorld();
    h = await harness({ adapters: [...simAdapters(w).filter((a) => a.id !== "simweb"), webAdapter], handlers: coreHandlers, model: createModelDouble(), certify: true, fetch: web.fetch as never, start: START });
    for (const d of directory as Array<{ name: string; level: string; parent: string | null; url: string }>) await h.su(`insert into ov.facts (key, value, status, verified_at) values ($1, $2, 'verified', $3)`, [`category:${d.parent ? `${d.parent}/` : ""}${d.name}`, d, h.clock.now()]);
    for (const url of [SHOPIFY, MARKET]) await h.su(`insert into ov.destinations (url, final_url, destination_class, destination_group, product, status, title, main_offer, last_rendered_at) values ($1, $1, 'buyer', 'legiit_com', 'marketplace', 'healthy', 'Hire freelancers', 'Services', $2)`, [url, h.clock.now()]);
    const DEMAND = "02-research-listening:web.demand";
    const COUNTRIES = "21-international-experiments:international.signals";
    await h.su(`insert into ov.sources (id, family, kind, config, active) values ($1, '02-research-listening', 'web.demand', '{}', false), ($2, '21-international-experiments', 'international.signals', '{}', false) on conflict (id) do nothing`, [DEMAND, COUNTRIES]);

    // What production held: an employer's advertisement kept as a buyer's request, beside a real one.
    const j1 = await stored(DEMAND, job.url, HIRING, { service: "Shopify developer", summary: "Hiring a Shopify developer" });
    const d1 = await stored(DEMAND, current.url, ASK_NOW, { service: "Ongoing Shopify developer for store development", summary: "Ongoing Shopify developer hire", searchDate: ago(6) });
    const J = await opportunity("j", [j1], "Hiring a Shopify developer", job.url);
    const D = await opportunity("d5", [d1], "Ongoing Shopify developer hire", current.url);
    // And a count of demand from a country made from such findings, with the opportunity it opened.
    const now = h.clock.now();
    await h.su(
      `insert into ov.findings (signal_ids, source_id, family, kind, summary, quote, url, observed_at, products, evidence_strength, fresh_until, meta, dedupe_key)
       values ('{}', $1, '21-international-experiments', 'country_opportunity', 'Demand from US seen in 21 findings across 6 sources', 'Partner Program: Earn Recurring Commission', '', $2, '{}', 0.8, $3, $4, 'countries:US:old')`,
      [COUNTRIES, now, new Date(now.getTime() + 14 * DAY), { country: "US", findingIds: [j1], buyerIntent: "unknown" }],
    );
    const u1 = String((await one(`select id from ov.findings where dedupe_key = 'countries:US:old'`)).id);
    const c0 = await h.t.su.connect();
    let U = "";
    try {
      expect(await insertOpportunity(c0, { family: "21-international-experiments", origin: "international", findingIds: [u1], products: ["marketplace"], objective: "buyer_acquisition", audienceIntents: ["buyers_of_services"], angle: "For buyers in US: Partner Program: Earn Recurring Commission", workKind: "original", destinationUrl: null, linkFree: true, nextCheckAt: new Date(now.getTime() + 30 * DAY), ownerRole: "strategist", dedupeKey: "opp-us", components: { evidenceStrength: 0.8, audienceRelevance: 0.6 }, meta: { country: "US", linkFree: true } } as any, "simulated", now)).toBe("inserted");
      U = String((await one(`select id from ov.opportunities where dedupe_key = 'opp-us'`)).id);
    } finally {
      c0.release();
    }
    await run("select");
    await pulses(40, async () => (await one(`select count(*)::int n from ov.work_orders where preview and state = 'preview' and opportunity_id = any($1::uuid[])`, [[J, D]])).n >= 2);
    await h.su(`update ov.findings set meta = meta - 'evidenceRule'`);

    // No model is qualified to read: the pages wait, what was kept from them stays held, and nothing is withdrawn.
    const choice = await h.su(`select * from ov.settings where key = 'model.capability.extract'`);
    await h.su(`delete from ov.settings where key = 'model.capability.extract'`);
    await run("evidence_recheck");
    await pulses(4, async () => (await one(`select count(*)::int n from ov.jobs where class = 'evidence_recheck' and state = 'succeeded'`)).n > 0);
    const waited = await one(`select result from ov.jobs where class = 'evidence_recheck' and state = 'succeeded' order by updated_at desc limit 1`);
    expect(waited.result).toMatchObject({ rule: EVIDENCE_RULE, kept: 0, withdrawn: 0, waiting: 2, left: 2 });
    expect((await finding(j1)).meta.withdrawn).toBeUndefined();
    expect((await finding(u1)).meta.withdrawn).toBeUndefined();
    const c1 = await h.t.su.connect();
    try {
      expect([...(await awaitingEvidence(c1, [J, D]))].sort()).toEqual([J, D].sort());
    } finally {
      c1.release();
    }
    expect((await work(J))[0]).toMatchObject({ state: "preview" });

    // A reader qualifies. The next run asks it once for each page.
    for (const r of choice as any[]) await h.su(`insert into ov.settings (key, value) values ($1, $2)`, [r.key, JSON.stringify(r.value)]);
    const asked = (await one(`select count(*)::int n from ov.role_runs where role_id = 'extractor'`)).n;
    h.clock.advance(3600);
    await pulses(8, async () => (await one(`select count(*)::int n from ov.findings f where f.id = any($1::uuid[]) and (f.meta ? 'withdrawn' or f.meta->>'evidenceRule' = $2)`, [[j1, d1], String(EVIDENCE_RULE)])).n >= 2);
    expect((await one(`select count(*)::int n from ov.role_runs where role_id = 'extractor'`)).n).toBe(asked + 2);

    // The advertisement is an employer hiring staff: withdrawn with that reason, its opportunity and its draft ended.
    expect((await finding(j1)).meta.withdrawn.reason).toBe("a job advertisement: an employer hiring staff, not a buyer of a service");
    expect(await opp(J)).toMatchObject({ state: "retired", decision: { reason: expect.stringMatching(/evidence did not stand.*a job advertisement/) } });
    expect(await work(J)).toMatchObject([{ state: "retired", retired: expect.stringMatching(/a job advertisement/) }]);
    // The real request stands, now says who is speaking, and is planned again for a draft from the current reading.
    expect((await finding(d1)).meta).toMatchObject({ signal: "buying_request", buyerIntent: "buyer", evidenceRule: EVIDENCE_RULE });
    expect((await opp(D)).state).toBe("detected");
    expect((await work(D))[0]).toMatchObject({ state: "retired", retired: expect.stringMatching(/^evidence read again: this draft was written from an earlier reading/) });

    // With everything read again, the count of demand from the country is withdrawn with what it opened, to be counted
    // again from what stands.
    expect((await finding(u1)).meta.withdrawn.reason).toMatch(/counted again from what stands/);
    expect(await opp(U)).toMatchObject({ state: "retired", decision: { reason: expect.stringMatching(/counted again from what stands/) } });
    expect(w.writes).toEqual([]);
  }, 240_000);

  it("counts a page the reader cannot read as tried: nothing waits for it for good, and after the last try what was kept from it is withdrawn", async () => {
    const ASK_HARD = "I’m looking for a Shopify developer to rebuild our product pages before spring.";
    const hard = discourseTopic({ id: 930020, title: "Need a Shopify developer for product pages", board: "Ask & Offer", question: true, posts: [{ author: "Fern_Goods", at: ago(4), says: ["Hello all.", ASK_HARD] }] });
    const web = serving({ [hard.url]: hard.html, [current.url]: current.html });
    const w = simWorld();
    // The reader answers in a form no reading can be made from, for this one page, every time it is asked.
    const model = createModelDouble({ overrides: { extractor: (i: any) => (String(i.item.text).includes("rebuild our product pages") ? { relevant: true, findings: "not a list of findings" } : RESPONDERS.extractor!(i)) } });
    h = await harness({ adapters: [...simAdapters(w).filter((a) => a.id !== "simweb"), webAdapter], handlers: coreHandlers, model, certify: true, fetch: web.fetch as never, start: START });
    for (const d of directory as Array<{ name: string; level: string; parent: string | null; url: string }>) await h.su(`insert into ov.facts (key, value, status, verified_at) values ($1, $2, 'verified', $3)`, [`category:${d.parent ? `${d.parent}/` : ""}${d.name}`, d, h.clock.now()]);
    const DEMAND = "02-research-listening:web.demand";
    await h.su(`insert into ov.sources (id, family, kind, config, active) values ($1, '02-research-listening', 'web.demand', '{}', false) on conflict (id) do nothing`, [DEMAND]);
    const f1 = await stored(DEMAND, hard.url, ASK_HARD, { service: "Shopify developer", summary: "Shopify developer for product pages", searchDate: ago(4) });
    const d1 = await stored(DEMAND, current.url, ASK_NOW, { service: "Ongoing Shopify developer for store development", summary: "Ongoing Shopify developer hire", searchDate: ago(6) });
    await h.su(`update ov.findings set meta = meta - 'evidenceRule'`);
    const untried = async () => {
      const c = await h!.t.su.connect();
      try {
        return await stillToRead(c);
      } finally {
        c.release();
      }
    };
    expect(await untried()).toBe(2);
    const rechecks = async () => (await one(`select count(*)::int n from ov.jobs where class = 'evidence_recheck' and state = 'succeeded'`)).n as number;

    // The first run: the page that reads is settled, and the other is recorded as tried with what the reader did.
    await pulses(4, async () => (await rechecks()) >= 1);
    expect((await finding(d1)).meta).toMatchObject({ signal: "buying_request", buyerIntent: "buyer", evidenceRule: EVIDENCE_RULE });
    const first = await finding(f1);
    expect(first.meta.withdrawn).toBeUndefined();
    expect(first.meta.evidenceRecheck).toMatchObject({ tries: 1, last: "the reader could not read the page again: its answer did not have the form a reading needs" });
    // Nothing is left untried, so nothing that waits for the re-reading waits for this page. It still does not stand.
    expect(await untried()).toBe(0);
    const c1 = await h.t.su.connect();
    try {
      expect(await outdatedCount(c1)).toBe(1);
    } finally {
      c1.release();
    }

    // It is asked for again at the next hours. After the last try what was kept from it is withdrawn, with the reason.
    for (let k = 2; k <= 3; k++) {
      h.clock.advance(3600);
      await pulses(4, async () => (await rechecks()) >= k);
    }
    expect((await finding(f1)).meta.withdrawn.reason).toBe("the page could not be read again to check it (the reader could not read the page again: its answer did not have the form a reading needs)");
    expect((await finding(f1)).strength).toBe(0);
    expect((await one(`select count(*)::int n from ov.role_runs where role_id = 'extractor' and status = 'schema_invalid'`)).n).toBe(3);
    expect(w.writes).toEqual([]);
  }, 240_000);
});
