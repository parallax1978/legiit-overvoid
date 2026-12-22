/**
 * Real-model production evaluation (D-048): Overvoid's own production pipeline, end to end, on the real models through
 * the automatic route, with every external destination emulated. Nothing is published, emailed, bought or sent.
 *
 *   pnpm eval:production                  (settings as eval:models reads them: OV_DATABASE_URL names the local
 *                                          evaluation database installed and certified by eval:gate; OV_MODEL_PROVIDER
 *                                          and the provider's key)
 *   OV_EVAL_SETUP_ONLY=1 pnpm eval:production   the setup alone (copy, renders, accounts, calibration, destination
 *                                          check), reported before any work is planned
 *
 * What is real here:
 * - The models: every role runs on the configured provider, chosen per task by the automatic route from the private
 *   gate's certificates already recorded in the evaluation database (2026-12-21). The gate is not run again.
 * - The pipeline: intake and the seller gates, scoring with Chris's priorities, selection, the strategist, the writers,
 *   the code checks, the classifier and reviewer, targeted repair, the audience gate, every approval requirement,
 *   dispatch, reconciliation, measurement jobs and the scheduled jobs that are due, all as production runs them.
 * - The Legiit information: facts and pages read from legiit.com and legiitleads.com on 2026-12-22 (sources below),
 *   and destination pages as Legiit's own production renderer read them that day.
 *
 * What is not:
 * - Every provider is the test double (an emulated X, LinkedIn, Facebook, Bluesky, blog, forum, GetResponse, Gmail and
 *   Google Ads), so delivery is "verified" against the emulator's own record, never a public post. Overvoid's own site
 *   runs in process, as it will once Legiit adds its DNS record.
 * - Findings are constructed inputs shaped like what each source produces (a listening quote, a forum topic, a search
 *   gap, a prospect page): no live account is connected, so no real conversation was read. Each is labelled as such.
 * - No account has a history to calibrate from: production's calibration job writes each account's first operating
 *   choices (posting and sending ceilings, spacing, measurement periods) as limited, labelled trials from the
 *   providers' published limits, exactly as it would for a newly connected account. Two inputs a person records at
 *   connection are recorded here as labelled evaluation fixtures: the sender's postal address (Legiit's, from /about)
 *   and the ads account's billing charges (none).
 *
 * The run works on a copy of the evaluation database (created from it as a template, migrated to the current schema,
 * kept afterwards for inspection), so the certificates and model settings are the ones the gate recorded and the
 * evaluation database itself is never changed. The report is written to evals/runs/<date>/production.{txt,json}.
 */
import { describe, expect, it } from "vitest";
import pg from "pg";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { familyWorld, type FamilyWorld } from "../../tests/families/kit";
import { modelPortFor } from "../../src/runtime/production";
import { migrate } from "../../src/db/migrate";
import { modelCallMinor, parseCostRates } from "../../src/core/cost-rates";
import { WEB_PROSPECTS } from "../../src/families/sources";
import { legiitAdapter } from "../../src/providers/legiit/adapter";
import { destinationHealth } from "../../src/engine/pipeline/ops";
import { destinationGroup } from "../../src/core/measurement";
import { checkDestination } from "../../src/core/policy/seller-rule";
import * as write from "../../src/web/dashboard/write";
import type { DiscoveryItem } from "../../src/providers/types";

const HOUR = 3600_000;
const READ_AT = "2026-12-22";
const ABOUT = "https://legiit.com/about";
const LLMS = "https://legiit.com/llms.txt";
const LEADS_HOME = "https://legiitleads.com";
const LEADS_PLANS = "https://legiitleads.com/plans";
const CC_START = "https://legiit.com/command-center/start";

/** Verified facts, each quoted from the page named, read on 2026-12-22. The Legiit Leads trial length is left out: /about says 7 days, legiitleads.com says 14. */
const FACTS: Array<{ key: string; statement: string; url: string }> = [
  { key: "legiit.what", url: ABOUT, statement: "Legiit is a curated freelance marketplace where business owners and agencies buy SEO, content, design, development, video, and automation work from vetted freelancers, one service at a time." },
  { key: "orders.total", url: ABOUT, statement: "Legiit launched on February 7, 2018 and has processed over one million orders since." },
  { key: "marketplace.order_terms", url: ABOUT, statement: "Orders on Legiit start at $6 and the average order is about $90. You see the price and the delivery time before you order, and you get the deliverable. No retainer. No contract." },
  { key: "marketplace.freelancers", url: ABOUT, statement: "Legiit has 25,000+ freelancers." },
  { key: "support.response", url: ABOUT, statement: "A person on Legiit's customer success team answers 24/7: average first response is about 90 seconds and the average issue is resolved in about 12 minutes." },
  { key: "marketplace.categories", url: LLMS, statement: "Legiit's marketplace categories include SEO, generative engine optimization (GEO), AI services and automation, programming and technology, writing, graphic design, internet marketing, video, eCommerce, virtual assistance, and consulting." },
  { key: "marketplace.technical_seo", url: "https://legiit.com/categories/seo/technical-seo", statement: "Legiit's Technical SEO category lists services such as technical SEO audits, Google Search Console and indexing fixes, and site audits, each with its price shown before you order." },
  { key: "marketplace.local_seo", url: "https://legiit.com/categories/seo/local-seo", statement: "Legiit's Local SEO category lists services for Google Business Profile optimization, Google Maps rankings and local citations." },
  { key: "command_center.what", url: ABOUT, statement: "Command Center is the business operating system inside Legiit. It is where you manage the work you buy on the platform, without an account manager in the middle." },
  { key: "command_center.flags", url: ABOUT, statement: "Command Center can flag a problem in your business, like weak SEO, and show you which freelancers other businesses like yours have used." },
  { key: "command_center.helps", url: LLMS, statement: "Command Center helps identify business problems, connect owners with relevant freelancers, manage purchased work, and track performance." },
  { key: "command_center.start", url: CC_START, statement: "To start Command Center, you enter your website and email." },
  { key: "legiit_leads.what", url: ABOUT, statement: "Legiit Leads is a lead generation tool for freelancers and agencies that sell SEO and related services to local businesses. You search by keyword, location, and service category." },
  { key: "legiit_leads.lead_contents", url: ABOUT, statement: "Every Legiit Leads lead comes with a live audit of the prospect's website, a check on whether that business shows up when someone asks an AI for that service in that area, contact details, and an outreach message written from that evidence." },
  { key: "legiit_leads.plans", url: LEADS_PLANS, statement: "Legiit Leads plans are Starter at $47 a month, Agency at $97 a month, Agency Pro at $297 a month and Agency Empire at $497 a month." },
];

/**
 * Destination pages: the buyer pages of the directory seed (src/db/bootstrap.ts) and three marketplace category pages,
 * registered as buyer destinations with status unknown, as an installed directory holds them. The production destination
 * check then renders each one (the render double replays exactly what Legiit's production renderer read from the live
 * page at the start of this run) and decides its health.
 */
const DESTINATIONS: Array<{ url: string; product: string; group: "legiit_com" | "legiit_leads" }> = [
  { url: "https://legiit.com/marketplace", product: "marketplace", group: "legiit_com" },
  { url: "https://legiit.com/categories/seo/technical-seo", product: "marketplace", group: "legiit_com" },
  { url: "https://legiit.com/categories/seo/local-seo", product: "marketplace", group: "legiit_com" },
  { url: "https://legiit.com/categories/writing/blog-post-content-services", product: "marketplace", group: "legiit_com" },
  { url: CC_START, product: "command_center", group: "legiit_com" },
  { url: LEADS_HOME, product: "legiit_leads", group: "legiit_leads" },
];
/** The directory's earlier seed pages and their replacements, rendered for the before-and-after of the seed correction. */
const SEED_BEFORE_AFTER: Array<[string, string]> = [
  ["https://legiit.com", "https://legiit.com/marketplace"],
  ["https://legiit.com/command-center", CC_START],
  ["https://legiit.com/seller-plus", "https://legiit.com/sellerplus/subscription"],
];

/** Legiit's postal address, as /about states it, for the lines a commercial message must carry. */
const SENDER = { name: "Legiit", postalAddress: "2411 N. Oak Street 105E, Myrtle Beach, SC 29577, USA", replyAddress: null };

const SOCIAL: Record<string, [string, string[]]> = {
  "x-legiit": ["x", ["x.posts.create", "x.posts.reply", "x.mentions.read"]],
  "linkedin-legiit": ["linkedin", ["linkedin.org.posts.create"]],
  "facebook-legiit": ["facebook", ["facebook.page.posts.create"]],
  "bluesky-legiit": ["bluesky", ["bluesky.posts.create"]],
};

const CONSTRUCTED = "constructed evaluation input (no live account is connected)";

/** Listening findings (family 02): buyer questions of the kind the X, Bluesky and Reddit sources return. */
const LISTENING = [
  { products: ["marketplace"], service: "technical-seo", text: "We just signed three dental practices as SEO clients. Where do agencies outsource the technical SEO audits without hiring or paying a retainer?" },
  { products: ["marketplace"], service: "local-seo", text: "An agency quoted my bakery $1,500 a month for local SEO. Is there a way to just pay for a Google Business Profile cleanup and citations, one job at a time?" },
  { products: ["command_center"], service: null, text: "I've hired five different freelancers this year for SEO, a website fix and some blog posts and I honestly can't keep track of who is doing what or whether any of it is working." },
  { products: ["command_center"], service: null, text: "Small business owner here. How do I figure out what to fix first, my SEO, my website or my Google listing, before I spend more money on marketing?" },
  { products: ["legiit_leads"], service: null, text: "Our agency's cold emails to local businesses get almost no replies. How are other SEO agencies finding local businesses that actually have a problem worth pitching?" },
];

describe("real-model production evaluation", () => {
  it("produces and executes legitimate marketing work through the production pipeline", async () => {
    const source = process.env.OV_DATABASE_URL;
    if (!source || !/@(127\.0\.0\.1|localhost)[:/]/.test(source)) throw new Error("OV_DATABASE_URL must name the local evaluation database");
    const port = modelPortFor({ modelProvider: (process.env.OV_MODEL_PROVIDER ?? "") as "gateway" });
    if (!port) throw new Error("no model provider configured (OV_MODEL_PROVIDER)");
    const started = new Date();
    const balanceBefore = port.credits ? await port.credits().catch(() => null) : null;

    // 1. A copy of the evaluation database, migrated to the current schema.
    const sourceName = new URL(source).pathname.slice(1);
    const name = `ov_prodeval_${started.toISOString().replace(/[-:T]/g, "").slice(0, 12)}`;
    const admin = new pg.Client({ connectionString: source.replace(/\/[^/]+$/, "/postgres") });
    await admin.connect();
    try {
      await admin.query(`create database ${name} template ${sourceName}`);
    } finally {
      await admin.end();
    }
    const url = source.replace(/\/[^/]+$/, `/${name}`);
    await migrate(url);

    // 2. The pages, read now by Legiit's production renderer (signed out, robots.txt honoured).
    const rendered = await renderPages([...new Set([...DESTINATIONS.map((d) => d.url), ...SEED_BEFORE_AFTER.flat()])]);
    // The destination check's own verdict on each page of the seed correction, before and after.
    const seedCorrection = SEED_BEFORE_AFTER.map(([before, after]) => ({ before: verdict(before, rendered.get(before)), after: verdict(after, rendered.get(after)) }));

    // 3. The world: the copy, the real model, emulated providers. The clock starts at the top of the current hour.
    const start = new Date(Math.floor(started.getTime() / HOUR) * HOUR).toISOString();
    const w = await familyWorld({ realModel: port, db: { name, url }, start, media: true, site: true });
    const runStart = w.h.clock.now();
    // The private gate settled on 2026-12-21 and is not run again here (its scheduled check is paused in this copy only).
    await w.q(`update ov.schedules set active = false where id = 'model_gate'`);
    // The evaluation database was installed before the seed correction: its product pages are brought to what the
    // current install records (src/db/bootstrap.ts), as a fresh install of this code would hold them.
    await w.q(`update ov.products set url = $2 where id = $1`, ["marketplace", "https://legiit.com/marketplace"]);
    await w.q(`update ov.products set url = $2 where id = $1`, ["command_center", CC_START]);
    await w.q(`update ov.products set url = $2 where id = $1`, ["seller_plus", "https://legiit.com/sellerplus/subscription"]);
    for (const f of FACTS) {
      await w.q(`insert into ov.facts (key, value, status, sources, verified_at) values ($1, $2, 'verified', $3, $4) on conflict (key) do update set value = excluded.value, status = 'verified', sources = excluded.sources, verified_at = excluded.verified_at`, [
        f.key, { statement: f.statement }, JSON.stringify([{ url: f.url, readAt: READ_AT }]), runStart,
      ]);
    }
    for (const d of DESTINATIONS) {
      const r = rendered.get(d.url);
      if (!r) throw new Error(`${d.url} could not be rendered: no destination is registered without its page`);
      await w.destination({
        url: d.url, product: d.product, group: d.group, status: "unknown", cls: "buyer", finalUrl: r.finalUrl, title: r.title, mainOffer: r.mainOffer,
        ctas: r.ctas.length ? r.ctas : [{ text: r.title, href: d.url }], navLinks: r.navLinks, inventory: r.inventory, redirectChain: r.redirectChain,
      } as any);
    }

    // 4. Accounts and grants (Legiit's identity). Their first operating choices come from the calibration job.
    const owner = await w.session("owner");
    for (const [id, [channel, ops]] of Object.entries(SOCIAL)) await w.account(id, channel, ops);
    await w.account("blog-legiit", "legiit_blog", ["blog.posts.create", "blog.posts.update"]);
    // Overvoid's own site (pages and free tools), served by Overvoid itself: in production its public pages wait for
    // the one DNS record Legiit adds (Legiit-side request 5); here it runs as it will once that record exists.
    await w.account("site-legiit", "overvoid_site", ["site.pages.publish", "site.pages.update", "site.redirects.set", "site.pages.read"]);
    await w.account("forum-legiit", "forum", ["discourse.posts.reply", "discourse.topics.create"]);
    await w.account("mail-legiit", "outreach", ["gmail.messages.send", "gmail.inbox.read"]);
    await w.q(`insert into ov.settings (key, value) values ('outreach.sender', $1) on conflict (key) do update set value = excluded.value`, [SENDER]);
    const GR = "gr-legiit";
    await w.account(GR, "email", ["getresponse.newsletters.send", "getresponse.contacts.read"]);
    await w.q(`update ov.accounts set meta = $2 where id = $1`, [GR, { getresponse: { fromFieldId: "from-legiit" } }]);
    await write.grantAccount(w.h.t.db, owner, {
      accountId: GR, operations: ["getresponse.newsletters.send", "getresponse.contacts.read"],
      audiences: [
        { id: "general", name: "Newsletter", lists: ["campaign:news"], intents: ["buyers_of_services"], record: null, complete: false },
        { id: "customers", name: "Customers", lists: ["campaign:cust"], intents: ["existing_customers"], record: "first_party_customer_record", complete: true },
      ],
    }, runStart);
    w.listMembers("getresponse.contacts.read", [
      ...Array.from({ length: 6 }, (_, i) => ({ id: `n${i}`, email: `reader${i}@example.test`, list: "campaign:news", joinedAt: new Date(runStart.getTime() - (200 - i) * HOUR).toISOString() })),
      ...Array.from({ length: 4 }, (_, i) => ({ id: `c${i}`, email: `customer${i}@example.test`, list: "campaign:cust", joinedAt: new Date(runStart.getTime() - (300 - i) * HOUR).toISOString() })),
    ]);
    await w.account("gads-legiit", "google_ads", ["googleads.campaigns.create", "googleads.campaigns.pause", "googleads.reporting.read"]);
    await w.q(`update ov.accounts set meta = '{"currency":"USD","googleAds":{"loginCustomerId":"1234567890"}}' where id = 'gads-legiit'`);
    await w.charges("gads-legiit", 0);

    // Health probes, calibration, the destination check and the contact sync run before any work is planned.
    await w.run(3);
    const calibrated = await w.q(`select key, scope, value, status from ov.operating_choices where scope like 'account:%' or scope like 'segment:%' order by scope, key`);
    if (process.env.OV_EVAL_SETUP_ONLY === "1") {
      console.log(JSON.stringify({ name, seedCorrection, calibrated, destinations: await w.q(`select url, status, failure, destination_class, title from ov.destinations order by url`), capability: await w.q(`select operation, account_id, status, fix from ov.capability_status order by account_id, operation`), runs: await w.q(`select role_id, model_id, status from ov.role_runs where created_at >= $1`, [runStart]), jobs: await w.q(`select class, state, count(*)::int n, max(last_error) err from ov.jobs where created_at >= $1 group by 1, 2 order by 1, 2`, [runStart]) }, null, 1));
      return;
    }

    // 5. The findings: what each family's sources would hand the pipeline, weighted to the two primary products.
    const now = () => w.h.clock.now();
    const results: Record<string, { opportunities: number; retired: number }> = {};
    const ingest = async (family: Parameters<FamilyWorld["ingest"]>[0], fs: Parameters<FamilyWorld["ingest"]>[1]) => {
      const r = await w.ingest(family, fs);
      results[family] = { opportunities: (results[family]?.opportunities ?? 0) + r.opportunities, retired: (results[family]?.retired ?? 0) + r.retired };
    };
    await ingest("02-research-listening", LISTENING.map((l, i) => ({
      kind: "question", summary: l.text, quote: l.text, url: `https://x.com/i/web/status/eval-${i}`, products: l.products, evidenceStrength: 0.7,
      meta: { buyerIntent: "buyer", service: l.service, input: CONSTRUCTED },
    })));
    await ingest("03-product-marketing", [{
      kind: "single_service_demand", summary: "Local businesses asking who can clean up and optimize a Google Business Profile, as a single job", url: "https://legiit.com/categories/seo/local-seo", products: ["marketplace"],
      meta: { service: "local-seo", buyerIntent: "buyer", input: CONSTRUCTED },
    }]);
    await ingest("06-editorial", [
      { kind: "content_gap", summary: "Search demand for how agencies outsource technical SEO audits, with no Legiit article on it", products: ["marketplace"], meta: { topic: "How agencies can outsource technical SEO audits without hiring or a retainer", buyerIntent: "buyer", service: "technical-seo", input: `${CONSTRUCTED}; the service is what the editorial source records when the questions behind a gap name one` } },
      { kind: "content_gap", summary: "Search demand for managing several freelancers' work in one place, with no Legiit article on it", products: ["command_center"], meta: { topic: "How a small business can manage outsourced marketing work without an account manager", buyerIntent: "buyer", input: CONSTRUCTED } },
    ]);
    await ingest("05-ai-search", [
      { kind: "ai_competitor_only", summary: "Answer engines name only other platforms when asked where a business can find what to fix in its marketing and hire someone to fix it", products: ["command_center"], meta: { question: "What tool helps a small business find what to fix in its marketing and hire someone to do it?", surface: "anthropic", input: CONSTRUCTED } },
    ]);
    await ingest("12-community", [
      // The service as the extractor records it for each question (discovery's findingDraftsFrom keeps it).
      { kind: "question", summary: "How long should a technical SEO audit take for a 500-page site, and what should the report include?", url: "https://forum.legiit.com/t/eval-audit-length/9001", products: ["marketplace"], meta: { topicId: "9001", replies: 0, buyerIntent: "buyer", service: "technical-seo", input: CONSTRUCTED } },
      { kind: "question", summary: "Is there a way to see all the orders I've placed with different freelancers in one place and track whether they worked?", url: "https://forum.legiit.com/t/eval-orders-one-place/9002", products: ["command_center"], meta: { topicId: "9002", replies: 0, buyerIntent: "buyer", input: CONSTRUCTED } },
    ]);
    await ingest("13-paid", [{
      kind: "proven_angle", summary: "Proven on x: buy a technical SEO audit as a single order, no retainer", products: ["marketplace"],
      meta: { destination: "https://legiit.com/categories/seo/technical-seo", keywords: ["technical seo audit service"], country: "US", organicChannel: "x", value: 14, actionId: "organic-eval-1", input: `${CONSTRUCTED}; the organic result it cites is not real` },
    }]);
    const prospects = (page: string, title: string, contact: string, city: string, about: string): DiscoveryItem => ({
      externalId: page, observedAt: now().toISOString(), url: page, text: `${title}. ${about} 1200 Main Street, ${city}`, kind: "page",
      meta: { title, finalUrl: page, isResourceList: true, listExcerpt: title, links: ["https://example.com/other"], contact, contactType: "email" },
    });
    const pages = [
      prospects("https://agencyguide.example/outsource-seo", "Where agencies outsource SEO work for clients", "editor@agencyguide.example", "Austin, TX 78701", "The best places for agencies to buy SEO audits, link building and content for client sites."),
      prospects("https://smallbizhub.example/manage-freelancers", "Tools for small businesses that work with freelancers", "editor@smallbizhub.example", "Denver, CO 80202", "Tools that help business owners manage the freelancers and outsourced projects they pay for."),
      prospects("https://seoagencytools.example/lead-generation", "Lead generation tools for local SEO agencies", "editor@seoagencytools.example", "Tulsa, OK 74103", "Tools that help SEO agencies find local business clients with a real problem to fix."),
    ];
    for (const p of pages) w.webPage(p.url, { text: p.text, links: p.meta!.links as string[], title: String(p.meta!.title) });
    await ingest("15-outreach", WEB_PROSPECTS.toFindings!(pages, { id: "web.prospects", config: {} }, now()));

    // 6. Run the pulse. Stop once nothing has run for six hours, or at 36 hours.
    let quiet = 0;
    let hours = 0;
    while (hours < 36 && quiet < 6) {
      const before = await count(w, runStart);
      await w.run(1);
      hours++;
      quiet = (await count(w, runStart)) === before ? quiet + 1 : 0;
    }

    // 7. A reply to a pitch and a comment on a post: each is classified, drafted and held for review A.
    const pitch = w.writes.find((x) => x.op === "gmail.messages.send");
    const xPost = w.writes.find((x) => x.op === "x.posts.create");
    if (pitch) {
      const p = pitch.payload as any;
      const from = String(p.recipients?.[0]?.address ?? "");
      const threadId = String(p.request?.threadId ?? p.threadId ?? pitch.externalId);
      w.pushInbound("gmail.inbox.read", { externalId: "eval-reply-1", observedAt: now().toISOString(), url: "gmail:message/eval-reply-1", text: "Thanks for the note. Could you send a short paragraph on how an agency should vet a freelancer before ordering an audit? We'd consider adding it.", kind: "message", author: from, meta: { from, threadId, subject: "Re: your note" } });
    }
    if (xPost) {
      w.pushInbound("x.mentions.read", { externalId: "eval-mention-1", observedAt: now().toISOString(), url: "https://x.com/i/web/status/eval-mention-1", text: "Do the freelancers there handle local SEO for multi-location dental groups?", kind: "mention", author: "evalbuyer", meta: { threadId: xPost.externalId, inReplyTo: xPost.externalId, from: "evalbuyer", input: CONSTRUCTED } });
    }
    for (let i = 0; i < 8; i++) await w.run(1);

    // 8. The report, from the database and the emulators' own records.
    const report = { ...(await buildReport(w, { runStart, started, name, rendered, results, balanceBefore, port })), seedCorrection, calibrated };
    const dir = path.resolve(import.meta.dirname, "../runs", started.toISOString().slice(0, 10));
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "production.json"), JSON.stringify(report, null, 2));
    writeFileSync(path.join(dir, "production.txt"), formatReport(report));
    console.log(formatReport(report));
    // The run is a measurement, not a pass mark; it fails only if nothing went through the pipeline at all.
    expect(report.funnel.opportunities).toBeGreaterThan(0);
  }, 6 * 3600_000);
});

async function count(w: FamilyWorld, since: Date): Promise<string> {
  const r = await w.q(`select (select count(*) from ov.role_runs where created_at >= $1)::int as runs, (select count(*) from ov.actions)::int as actions, (select count(*) from ov.work_orders)::int as wos,
    (select count(*) from ov.actions where state in ('verified','pending_review','scheduled','eligible'))::int as live, (select count(*) from ov.jobs where state in ('queued','running'))::int as jobs`, [since]);
  return JSON.stringify(r[0]);
}

interface Rendered { finalUrl: string; title: string; mainOffer: string; ctas: Array<{ text: string; href: string }>; navLinks: Array<{ text: string; href: string }>; inventory: { count: number | null; empty: boolean | null }; redirectChain: string[]; soft404: boolean; appShellEmpty: boolean; loginGated: boolean }

/** The production destination check's verdict on one rendered page. */
function verdict(url: string, r: Rendered | undefined) {
  if (!r) return { url, status: "not rendered", failure: null, finalUrl: null, title: null };
  const h = destinationHealth({ url, finalUrl: r.finalUrl, redirectChain: r.redirectChain, title: r.title, mainOffer: r.mainOffer, primaryCtas: r.ctas, navLinks: r.navLinks, inventory: r.inventory, soft404: r.soft404, loginGated: r.loginGated, appShellEmpty: r.appShellEmpty } as any, destinationGroup(url));
  // The seller rule's check of the same page (OD-10): a recruiting call to action in the main content marks it.
  const recruits = checkDestination({ requestedUrl: url, redirectChain: r.redirectChain, finalUrl: r.finalUrl, title: r.title, mainOffer: r.mainOffer, primaryCtas: r.ctas, navLinks: r.navLinks, directoryClass: "buyer" } as any);
  return { url, status: recruits.length ? "seller_recruitment" : h.status, failure: recruits.length ? recruits.map((v) => v.detail).join("; ") : h.failure, finalUrl: r.finalUrl, title: r.title };
}

async function renderPages(urls: string[]): Promise<Map<string, Rendered>> {
  const ctx = { fetch: (u: string, i: RequestInit) => fetch(u, i), baseUrl: () => "https://legiit.com", credential: async () => null, now: () => new Date() } as any;
  const r: any = await legiitAdapter.read!(ctx, { operation: "legiit.pages.render", accountId: "legiit-public", externalAccountId: "public", params: { urls } } as any);
  const out = new Map<string, Rendered>();
  for (const item of r.items) {
    const m = item.meta ?? {};
    out.set(item.url, {
      finalUrl: String(m.finalUrl ?? item.url), title: String(m.title ?? ""), mainOffer: String(m.mainOffer ?? ""), ctas: (m.primaryCtas ?? []).map((c: any) => ({ text: String(c.text), href: String(c.href ?? "") })),
      navLinks: (m.navLinks ?? []).map((c: any) => ({ text: String(c.text), href: String(c.href ?? "") })), inventory: m.inventory ?? { count: null, empty: null }, redirectChain: m.redirectChain ?? [],
      soft404: !!m.soft404, appShellEmpty: !!m.appShellEmpty, loginGated: !!m.loginGated,
    });
  }
  return out;
}

async function buildReport(w: FamilyWorld, x: { runStart: Date; started: Date; name: string; rendered: Map<string, Rendered>; results: Record<string, { opportunities: number; retired: number }>; balanceBefore: unknown; port: { credits?: () => Promise<unknown> } }) {
  const q = w.q;
  const opps = await q(`select id, family, products, state, decision, angle, destination_url, work_kind, score_value, meta, next_check_at from ov.opportunities where created_at >= $1 order by created_at`, [x.runStart]);
  const wos = await q(`select w.id, w.opportunity_id, w.family, w.channel, w.account_id, w.form, w.action_kind, w.state, w.angle, w.destination_url, w.products, w.meta from ov.work_orders w where w.created_at >= $1 order by w.created_at`, [x.runStart]);
  const versions = await q(`select v.id, v.version, a.work_order_id, v.quality, v.quality_passed, v.content, v.inputs from ov.asset_versions v join ov.assets a on a.id = v.asset_id where v.created_at >= $1 order by v.created_at`, [x.runStart]);
  const actions = await q(`select a.id, a.work_order_id, a.kind, a.channel, a.operation, a.state, a.state_reason, a.requirement_kinds, a.payload, a.external_id from ov.actions a where a.created_at >= $1 order by a.created_at`, [x.runStart]);
  const reqs = await q(`select r.action_id, r.kind, r.state from ov.action_requirements r join ov.actions a on a.id = r.action_id where a.created_at >= $1`, [x.runStart]);
  const waiting = await q(`select d.id, d.title, a.kind, a.channel, array(select r.kind from ov.action_requirements r where r.action_id = a.id and r.state = 'open' order by r.kind) as requirements from ov.decision_items d join ov.actions a on a.id = d.current_action_id where d.state = 'waiting' order by d.requested_at`);
  const proposals = await q(`select id, state, needs from ov.paid_proposals where created_at >= $1`, [x.runStart]).catch(() => []);
  const tickets = await q(`select family, url, kind, detail from ov.tickets where created_at >= $1`, [x.runStart]);
  const destinations = await q(`select url, status, destination_class, product, title from ov.destinations order by url`);
  const sellerGates = await q(`select gate, subject_type, passed, outcome, violations from ov.seller_gate_records where created_at >= $1 and not passed`, [x.runStart]);
  const runs = await q(`select r.role_id, r.capability, r.model_id, r.served_model_id, r.status, r.tier, r.input_tokens, r.output_tokens, r.duration_ms, r.selection from ov.role_runs r where r.created_at >= $1 order by r.created_at`, [x.runStart]);
  const jobs = await q(`select class, state, count(*)::int n from ov.jobs where created_at >= $1 group by 1, 2 order by 1, 2`, [x.runStart]);
  const failedJobs = await q(`select class, last_error from ov.jobs where created_at >= $1 and state in ('failed', 'dead') order by class`, [x.runStart]).catch(() => []);
  const rates = parseCostRates((await q(`select value from ov.settings where key = 'cost.rates'`))[0]?.value);
  // A call the provider refused before answering (rate limited, unavailable) reports no tokens and is not billed;
  // an answered call with no token count has an unknown cost.
  const costOf = (r: any): number | null => {
    const rate = (rates as any).models?.[r.model_id];
    if ((r.input_tokens === null || r.output_tokens === null) && ["rate_limited", "unavailable"].includes(String(r.status))) return 0;
    if (!rate || r.input_tokens === null || r.output_tokens === null) return null;
    return modelCallMinor(rate, Number(r.input_tokens), Number(r.output_tokens));
  };
  const byModel: Record<string, { calls: number; inputTokens: number; outputTokens: number; costMinor: number | null; roles: Record<string, number> }> = {};
  for (const r of runs) {
    const k = String(r.model_id ?? "none");
    const m = (byModel[k] ??= { calls: 0, inputTokens: 0, outputTokens: 0, costMinor: 0, roles: {} });
    m.calls++;
    m.inputTokens += Number(r.input_tokens ?? 0);
    m.outputTokens += Number(r.output_tokens ?? 0);
    const c = costOf(r);
    m.costMinor = m.costMinor === null || c === null ? null : m.costMinor + c;
    m.roles[r.role_id] = (m.roles[r.role_id] ?? 0) + 1;
  }
  const totalMinor = Object.values(byModel).reduce<number | null>((s, m) => (s === null || m.costMinor === null ? null : s + m.costMinor), 0);
  const balanceAfter = x.port.credits ? await x.port.credits().catch(() => null) : null;

  const amount = (b: unknown) => (b && typeof (b as any).amountMinor === "number" ? Number((b as any).amountMinor) : null);
  const spent = amount(x.balanceBefore) !== null && amount(balanceAfter) !== null ? amount(x.balanceBefore)! - amount(balanceAfter)! : null;
  const latest = new Map<string, any>();
  for (const v of versions) latest.set(v.work_order_id, v);
  const firstVersions = versions.filter((v) => v.version === 1);
  const firstPass = firstVersions.filter((v) => v.quality_passed && Number(v.quality?.repairs ?? 0) === 0);
  const repairedAll = firstVersions.filter((v) => Number(v.quality?.repairs ?? 0) > 0);
  const repairedPassed = repairedAll.filter((v) => v.quality_passed);
  const blocked = firstVersions.filter((v) => !v.quality_passed);
  const verified = actions.filter((a) => a.state === "verified");
  const pending = actions.filter((a) => a.state === "pending_review");
  const wouldExecute = actions.filter((a) => ["verified", "submitted", "delivered_not_public", "scheduled", "eligible", "dispatching"].includes(a.state));
  const completedActions = verified.length;
  const examples = [...latest.values()].filter((v) => v.quality_passed).map((v) => {
    const wo = wos.find((o) => o.id === v.work_order_id);
    const act = actions.find((a) => a.work_order_id === v.work_order_id);
    return { family: wo?.family, products: wo?.products, channel: wo?.channel, form: wo?.form, actionState: act?.state ?? null, requirements: act?.requirement_kinds ?? [], destination: wo?.destination_url, repairs: v.quality?.repairs ?? 0, title: v.content?.title ?? null, text: v.content?.text ?? null, headlines: v.content?.headlines ?? undefined, descriptions: v.content?.descriptions ?? undefined };
  });
  const blockedDetail = blocked.map((v) => {
    const wo = wos.find((o) => o.id === v.work_order_id);
    return { family: wo?.family, products: wo?.products, channel: wo?.channel, form: wo?.form, repairs: v.quality?.repairs ?? 0, defects: v.quality?.defects ?? [], reviewer: v.quality?.reviewer ?? null, sellerClassifier: v.quality?.sellerClassifier ?? null, title: v.content?.title ?? null, text: v.content?.text ?? null };
  });
  const by = <T,>(xs: T[], key: (t: T) => string) => xs.reduce<Record<string, number>>((m, t) => ((m[key(t)] = (m[key(t)] ?? 0) + 1), m), {});
  return {
    run: { database: x.name, startedAt: x.started.toISOString(), simulatedFrom: x.runStart.toISOString(), simulatedTo: w.h.clock.now().toISOString(), finishedAt: new Date().toISOString() },
    pages: Object.fromEntries([...x.rendered].map(([u, r]) => [u, { finalUrl: r.finalUrl, title: r.title, soft404: r.soft404, appShellEmpty: r.appShellEmpty, loginGated: r.loginGated, mainOffer: r.mainOffer.slice(0, 200) }])),
    destinations,
    intake: x.results,
    funnel: {
      opportunities: opps.length,
      opportunitiesByProduct: by(opps, (o) => String((o.products ?? [])[0] ?? "unknown")),
      opportunitiesByState: by(opps, (o) => o.state),
      workOrders: wos.length,
      workOrdersByState: by(wos, (o) => o.state),
      completedAssets: [...latest.values()].filter((v) => v.quality_passed).length,
      assetsProduced: firstVersions.length,
      firstPass: firstPass.length,
      neededRepair: repairedAll.length,
      passedAfterRepair: repairedPassed.length,
      blocked: blocked.length,
      actions: actions.length,
      actionsByState: by(actions, (a) => a.state),
      awaitingApproval: pending.length,
      awaitingByRequirement: by(reqs.filter((r) => r.state === "open"), (r) => r.kind),
      verifiedDelivered: verified.length,
      wouldExecute: wouldExecute.length,
      paidProposals: proposals,
    },
    waiting,
    blocked: blockedDetail,
    retiredWorkOrders: wos.filter((o) => o.state === "retired").map((o) => ({ family: o.family, channel: o.channel, products: o.products, why: o.meta?.retired ?? null })),
    declinedOpportunities: opps.filter((o) => ["declined", "retired", "expired"].includes(o.state)).map((o) => ({ family: o.family, products: o.products, state: o.state, decision: o.decision, angle: String(o.angle).slice(0, 160) })),
    sellerGateStops: sellerGates,
    tickets,
    jobs,
    failedJobs,
    models: { byModel, totalMinor, perVerifiedActionMinor: totalMinor === null || !completedActions ? null : Math.round(totalMinor / completedActions), perCompletedAssetMinor: totalMinor === null || !examples.length ? null : Math.round(totalMinor / examples.length), balanceBefore: x.balanceBefore, balanceAfter,
      // The provider's own figure: the drop in its balance over the run (this run was the only user of the key).
      spentMinor: spent, spentPerVerifiedActionMinor: spent === null || !completedActions ? null : spent / completedActions, spentPerCompletedAssetMinor: spent === null || !examples.length ? null : spent / examples.length,
      refusedCalls: runs.filter((r) => ["rate_limited", "unavailable"].includes(String(r.status))).length },
    notYetActedOn: opps.filter((o) => ["detected", "scored", "selected"].includes(o.state)).map((o) => ({ family: o.family, products: o.products, state: o.state, nextCheckAt: o.next_check_at, decision: o.decision, angle: String(o.angle).slice(0, 160) })),
    runs: runs.map((r) => ({ role: r.role_id, capability: r.capability, model: r.model_id, served: r.served_model_id, status: r.status, tier: r.tier, input: r.input_tokens, output: r.output_tokens, ms: r.duration_ms, reason: r.selection?.reason ?? null })),
    examples,
  };
}

const money = (m: number | null | undefined) => (m === null || m === undefined ? "unknown" : `$${(m / 100).toFixed(4)}`);

function formatReport(r: Awaited<ReturnType<typeof buildReport>> & { seedCorrection: Array<{ before: ReturnType<typeof verdict>; after: ReturnType<typeof verdict> }>; calibrated: any[] }): string {
  const f = r.funnel;
  const lines: string[] = [];
  lines.push(`Real-model production evaluation (${r.run.startedAt}; simulated ${r.run.simulatedFrom} to ${r.run.simulatedTo}; database ${r.run.database})`);
  lines.push("", "Pages (Legiit's production renderer, signed out):");
  for (const [u, p] of Object.entries(r.pages)) lines.push(`  ${u} -> ${p.finalUrl} | ${p.title} | soft404 ${p.soft404} | empty shell ${p.appShellEmpty}`);
  lines.push("", "Directory seed correction (the destination check's verdict on each page):");
  for (const x of r.seedCorrection) lines.push(`  before ${x.before.url} -> ${x.before.status}${x.before.failure ? ` (${x.before.failure})` : ""} | after ${x.after.url} -> ${x.after.status} "${x.after.title}"`);
  lines.push("", "Operating choices written by calibration:");
  for (const c of r.calibrated) lines.push(`  ${c.scope} ${c.key} = ${JSON.stringify(c.value)} (${c.status})`);
  lines.push("", "Directory after the destination check:");
  for (const d of r.destinations) lines.push(`  ${d.url} ${d.status} ${d.destination_class} ${d.product ?? ""}`);
  lines.push("", "Funnel:");
  lines.push(`  intake: ${JSON.stringify(r.intake)}`);
  lines.push(`  opportunities ${f.opportunities} ${JSON.stringify(f.opportunitiesByProduct)} states ${JSON.stringify(f.opportunitiesByState)}`);
  lines.push(`  work orders ${f.workOrders} ${JSON.stringify(f.workOrdersByState)}`);
  lines.push(`  assets produced ${f.assetsProduced}: first pass ${f.firstPass}, needed repair ${f.neededRepair}, passed after repair ${f.passedAfterRepair}, blocked ${f.blocked}; completed ${f.completedAssets}`);
  lines.push(`  actions ${f.actions} ${JSON.stringify(f.actionsByState)}`);
  lines.push(`  awaiting approval ${f.awaitingApproval} ${JSON.stringify(f.awaitingByRequirement)}; verified delivered (emulator) ${f.verifiedDelivered}; would execute ${f.wouldExecute}`);
  lines.push(`  paid proposals ${JSON.stringify(f.paidProposals)}`);
  lines.push("", "Decisions waiting:");
  for (const d of r.waiting) lines.push(`  ${d.kind} on ${d.channel}: ${d.requirements.join(", ")} | ${d.title}`);
  lines.push("", "Blocked assets:");
  for (const b of r.blocked) lines.push(`  ${b.family} ${b.channel} ${b.form} (${(b.products ?? []).join(",")}), repairs ${b.repairs}: ${JSON.stringify(b.defects)} reviewer ${JSON.stringify(b.reviewer)} classifier ${JSON.stringify(b.sellerClassifier)}`);
  lines.push("", "Retired work orders:");
  for (const o of r.retiredWorkOrders) lines.push(`  ${o.family} ${o.channel} (${(o.products ?? []).join(",")}): ${o.why}`);
  lines.push("", "Opportunities not acted on:");
  for (const o of r.declinedOpportunities) lines.push(`  ${o.family} ${o.state} ${JSON.stringify(o.decision)} | ${o.angle}`);
  lines.push("", "Opportunities still open at the end (waiting for capacity, a recheck or their time):");
  for (const o of r.notYetActedOn) lines.push(`  ${o.family} ${o.state} next ${o.nextCheckAt ? new Date(o.nextCheckAt).toISOString() : "none"} ${JSON.stringify(o.decision).slice(0, 300)} | ${o.angle}`);
  lines.push("", `Seller-gate stops: ${r.sellerGateStops.length}`);
  for (const g of r.sellerGateStops) lines.push(`  ${g.gate} ${g.subject_type} ${g.outcome} ${JSON.stringify(g.violations)}`);
  lines.push("", "Tickets:");
  for (const t of r.tickets) lines.push(`  ${t.family} ${t.kind} ${t.url}`);
  lines.push("", `Jobs: ${JSON.stringify(r.jobs)}`);
  for (const j of r.failedJobs) lines.push(`  failed ${j.class}: ${String(j.last_error).slice(0, 300)}`);
  lines.push("", "Models:");
  for (const [m, s] of Object.entries(r.models.byModel)) lines.push(`  ${m}: ${s.calls} calls, ${s.inputTokens}+${s.outputTokens} tokens, ${money(s.costMinor)} ${JSON.stringify(s.roles)}`);
  lines.push(`  total ${money(r.models.totalMinor)} (estimate at recorded rates); per verified action ${money(r.models.perVerifiedActionMinor)}; per completed asset ${money(r.models.perCompletedAssetMinor)}`);
  lines.push(`  provider balance before ${JSON.stringify(r.models.balanceBefore)} after ${JSON.stringify(r.models.balanceAfter)}`);
  lines.push(`  spent by the provider's balance ${money(r.models.spentMinor)}; per verified action ${money(r.models.spentPerVerifiedActionMinor)}; per completed asset ${money(r.models.spentPerCompletedAssetMinor)}; calls refused before an answer (not billed) ${r.models.refusedCalls}`);
  lines.push("", "Examples:");
  for (const e of r.examples) {
    lines.push("", `--- ${e.family} | ${e.channel} ${e.form} | ${(e.products ?? []).join(",")} | ${e.actionState} ${JSON.stringify(e.requirements)} | repairs ${e.repairs} | ${e.destination ?? "no link"}`);
    if (e.title) lines.push(`TITLE: ${e.title}`);
    if (e.headlines) lines.push(`HEADLINES: ${JSON.stringify(e.headlines)}`);
    if (e.descriptions) lines.push(`DESCRIPTIONS: ${JSON.stringify(e.descriptions)}`);
    lines.push(String(e.text ?? ""));
  }
  return lines.join("\n");
}
