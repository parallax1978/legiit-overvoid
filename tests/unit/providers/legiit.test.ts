/**
 * Contract tests: the Legiit public-surface adapter against the Legiit emulator through the fetch router. The
 * render tests launch Chromium once for the file (one read renders every page) and route every request the
 * browser makes through the router.
 */
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../../packages/emulators/src/router";
import { createLegiitEmulator, type LegiitEmulator } from "../../../packages/emulators/src/legiit";
import { createLegiitAdapter, LEGIIT_OPERATIONS, legiitAdapter, pageIssues } from "@/providers/legiit";
import { HOSTS } from "@/providers/legiit";
import type { DiscoveryItem, ProviderContext, ReadResult } from "@/providers/types";
import { decodeServices } from "@/legiit/listed-services";
import { playwrightBrowser, type BrowserPort } from "@/legiit/render";
import { checkDestination } from "@/core/policy/seller-rule";
import { destinationHealth, type RenderedPage } from "@/engine/pipeline/ops";

const HOST = "legiit.emulator.local";
const L = "https://legiit.com";

let now: Date;
let router: Router;
let site: LegiitEmulator;
let ctx: ProviderContext;

function seedSite(e: LegiitEmulator) {
  e.addCategory({ slug: "seo", name: "SEO", description: "Rank higher with vetted SEO services.", subcategories: [{ slug: "seo-audits", name: "SEO Audits" }, { slug: "backlinks", name: "Backlinks" }] });
  e.addCategory({ slug: "writing", name: "Writing", description: "Articles, copy and editing.", subcategories: [{ slug: "blog-posts", name: "Blog Posts" }] });
  e.addCategory({ slug: "voice-over", name: "Voice Over", description: "Voice talent for any project.", subcategories: [] });
  e.addService({ user: "sellerone", slug: "technical-seo-audit", title: "Technical SEO audit", category: "seo", subcategory: "seo-audits" });
  e.addService({ user: "sellertwo", slug: "local-seo-setup", title: "Local SEO setup", category: "seo", subcategory: null });
  e.addService({ user: "sellerthree", slug: "guest-post-outreach", title: "Guest post outreach", category: "seo", subcategory: "backlinks" });
  e.addService({ user: "writerone", slug: "blog-article", title: "1000-word blog article", category: "writing", subcategory: "blog-posts" });
  e.seedPost({ slug: "how-to-hire-an-seo-freelancer", title: "How to hire an SEO freelancer", body: "<p>Start with an audit. <a href=\"https://legiit.com/categories/seo\">Browse SEO services</a>.</p>", publishedAt: "2026-11-02T10:00:00Z" });
}

beforeEach(() => {
  now = new Date("2026-12-19T12:00:00Z");
  router = createRouter();
  site = createLegiitEmulator({ now: () => now });
  router.register(HOST, site.handle);
  seedSite(site);
  ctx = { fetch: router.fetch, baseUrl: (k) => `https://${k}.emulator.local`, credential: async () => null, now: () => now };
});

const read = (operation: string, params: Record<string, unknown>, cursor: Record<string, unknown> = {}) => legiitAdapter.read!(ctx, { operation, accountId: null, externalAccountId: null, cursor, params }) as Promise<ReadResult<DiscoveryItem>>;
/** A sitemap read without its directory listing items (tested on their own below). */
const changes = async (params: Record<string, unknown>, cursor: Record<string, unknown> = {}) => {
  const r = await read("legiit.sitemap.read", params, cursor);
  return { ...r, items: r.items.filter((i) => i.kind !== "listing") };
};

describe("Legiit adapter: operation declarations", () => {
  it("tags every operation fully and maps the host key", () => {
    expect(LEGIIT_OPERATIONS.map((o) => o.id).sort()).toEqual(["legiit.pages.render", "legiit.sitemap.read"]);
    for (const op of LEGIIT_OPERATIONS) {
      expect(op.provider).toBe("legiit");
      expect(op.spendEffect).toBe("none");
      expect(op.actionKinds).toEqual([]);
      expect(op.verification).toBe("none");
      expect(op.isRead).toBe(true);
      expect(op.readKind).toBe("discovery");
      expect(op.channel).toBe("legiit_destinations");
      expect(op.restriction.automated).toBe("allowed_with_conditions");
      expect(op.restriction.sources.length).toBeGreaterThan(0);
      for (const s of op.restriction.sources) expect(s.readAt).toBe("2026-12-19");
      expect(op.endpoint.url.startsWith("https://legiit.com/")).toBe(true);
      expect(op.endpoint.docs).toMatch(/^https:\/\//);
    }
    expect(HOSTS).toEqual({ legiit: "https://legiit.com" });
  });

  it("is read-only: execute refuses without a call and reconcile finds nothing", async () => {
    const r = await legiitAdapter.execute(ctx, { operation: "legiit.pages.render", accountId: "a", externalAccountId: "a", actionKey: "k", payload: {} });
    expect(r.outcome).toBe("failed");
    expect(router.ledger).toHaveLength(0);
  });
});

describe("legiit.sitemap.read", () => {
  it("takes a baseline on first sight, then reports only new URLs, with public legiit.com URLs and a bounded cursor", async () => {
    const first = await changes({ maxItems: 50 });
    expect(first.items).toEqual([]);
    const children = first.cursor.children as Record<string, any>;
    expect(Object.keys(children).sort()).toEqual([`${L}/blogs.xml`, `${L}/categories.xml`, `${L}/services.xml`, `${L}/sub_categories.xml`]);
    expect(children[`${L}/services.xml`].count).toBe(4);
    expect(children[`${L}/services.xml`].lastmodReliable).toBe(false); // generation stamps
    // 40-bit fingerprints: 5 bytes per URL (base64).
    expect(Buffer.from(children[`${L}/services.xml`].urls, "base64").length).toBe(4 * 5);
    expect(children[`${L}/blogs.xml`].notSitemap).toMatch(/not <urlset>/);
    expect((first.cursor.issues as string[]).some((i) => i.includes("blogs.xml"))).toBe(true);
    expect(router.ledger.every((e) => e.method === "GET")).toBe(true);
    expect(router.ledger[0]!.path).toBe("/robots.txt");

    site.addService({ user: "sellerfour", slug: "schema-markup", title: "Schema markup", category: "seo", subcategory: null });
    site.categories.get("seo")!.subcategories.push({ slug: "keyword-research", name: "Keyword Research" });
    router.ledger.length = 0;
    const second = await changes({ maxItems: 50 }, first.cursor);
    expect(second.items.map((i) => i.url).sort()).toEqual([`${L}/categories/seo/keyword-research`, `${L}/sellerfour/schema-markup`]);
    const svc = second.items.find((i) => i.url.endsWith("schema-markup"))!;
    expect(svc).toMatchObject({ externalId: `${L}/sellerfour/schema-markup`, kind: "page", text: "/sellerfour/schema-markup" });
    expect(svc.meta).toMatchObject({ change: "new", section: "services", lastmodReliable: false, inventory: null, thin: null });
    // blogs.xml was recorded as not a sitemap and is not downloaded again.
    expect(router.ledger.some((e) => e.path === "/blogs.xml")).toBe(false);
    expect(second.usage.reads).toBe(router.ledger.length);

    const third = await changes({ maxItems: 50 }, second.cursor);
    expect(third.items).toEqual([]);
  });

  it("holds the names of the services listed, reading the file in full once when it has none, and keeps them while it is unchanged", async () => {
    const child = (r: ReadResult<DiscoveryItem>) => (r.cursor.children as Record<string, any>)[`${L}/services.xml`];
    const first = await changes({});
    expect(decodeServices(child(first).services)).toEqual(["blog article", "guest post outreach", "local seo setup", "technical seo audit"]);
    // A state kept before names were held: the file is fetched whole although it has not changed, and nothing is news.
    const { services: _s, servicesAt: _a, ...earlier } = child(first);
    const before = { ...first.cursor, children: { ...(first.cursor.children as object), [`${L}/services.xml`]: earlier } };
    const again = await changes({}, before);
    expect(again.items).toEqual([]);
    expect(decodeServices(child(again).services)).toHaveLength(4);
    site.addService({ user: "SuperstarSEO", slug: "map-citations", title: "Map citations", category: "seo", subcategory: null });
    site.addService({ user: "sellerfour", slug: "schema-markup-1797417952", title: "Schema markup", category: "seo", subcategory: null });
    // The words of the service only: no seller, no number, and nothing of the excluded brand's.
    expect(decodeServices(child(await changes({}, again.cursor)).services)).toEqual(["blog article", "guest post outreach", "local seo setup", "schema markup", "technical seo audit"]);
  });

  it("honours maxItems: the remainder is reported by the next call", async () => {
    const base = await changes({});
    for (let i = 0; i < 3; i++) site.addService({ user: `newseller${i}`, slug: `offer-${i}`, title: `Offer ${i}`, category: "writing", subcategory: null });
    const a = await changes({ maxItems: 2 }, base.cursor);
    expect(a.items).toHaveLength(2);
    expect(a.cursor.pending).toBe(1);
    const b = await changes({ maxItems: 2 }, a.cursor);
    expect(b.items.map((i) => i.url)).toEqual([`${L}/newseller2/offer-2`]);
  });

  it("drops configured path prefixes and reports lastmod changes only where lastmod tracks edits", async () => {
    site.lastmods.set(`${L}/categories/seo`, "2026-10-01T09:00:00+00:00");
    site.lastmods.set(`${L}/categories/writing`, "2026-11-15T09:00:00+00:00");
    site.lastmods.set(`${L}/categories/voice-over`, "2026-12-01T09:00:00+00:00");
    const base = await changes({ excludePathPrefixes: ["/excludedbrand"] });
    expect((base.cursor.children as any)[`${L}/categories.xml`].lastmodReliable).toBe(true);
    site.lastmods.set(`${L}/categories/writing`, "2026-12-19T08:00:00+00:00");
    site.addService({ user: "excludedbrand", slug: "anything", title: "x", category: "seo", subcategory: null });
    const next = await changes({ excludePathPrefixes: ["/excludedbrand"] }, base.cursor);
    expect(next.items.map((i) => [i.url, i.meta?.change])).toEqual([[`${L}/categories/writing`, "lastmod_changed"]]);
    expect(next.items[0]!.externalId).toBe(`${L}/categories/writing@2026-12-19T08:00:00+00:00`);
  });

  it("lists every category and subcategory page on each reading of those sitemaps, outside maxItems", async () => {
    const r = await read("legiit.sitemap.read", { maxItems: 1 });
    const listed = r.items.filter((i) => i.kind === "listing");
    expect(listed.map((i) => i.url).sort()).toEqual([`${L}/categories/seo`, `${L}/categories/seo/backlinks`, `${L}/categories/seo/seo-audits`, `${L}/categories/voice-over`, `${L}/categories/writing`, `${L}/categories/writing/blog-posts`]);
    expect(listed.find((i) => i.url === `${L}/categories/seo`)).toMatchObject({ externalId: `listed:${L}/categories/seo`, text: "/categories/seo", meta: { sitemap: `${L}/categories.xml`, section: "categories", change: "listed", complete: true } });
    expect(listed.find((i) => i.url.endsWith("/backlinks"))!.meta).toMatchObject({ sitemap: `${L}/sub_categories.xml`, section: "sub_categories" });
    expect(r.items.some((i) => i.kind !== "listing")).toBe(false); // the first reading is a baseline
  });

  it("honours robots.txt: a disallowed sitemap is not fetched", async () => {
    site.robotsTxt = "User-agent: LegiitOvervoid\nDisallow: /sitemap.xml\n";
    const err = await read("legiit.sitemap.read", {}).catch((e) => e);
    expect(err.failure.class).toBe("hard_refusal");
    expect(router.ledger.map((e) => e.path)).toEqual(["/robots.txt"]);
  });

  it("maps a 429 with Retry-After to rate_limited with the provider's reset", async () => {
    router.inject({ host: HOST, path: "/sitemap.xml", kind: "status", status: 429, headers: { "retry-after": "120" } });
    const err = await read("legiit.sitemap.read", {}).catch((e) => e);
    expect(err.failure).toMatchObject({ class: "rate_limited", retryAfterSeconds: 120 });
  });

  it("probe makes only GET calls", async () => {
    const p = await legiitAdapter.probe!(ctx, { operation: "legiit.sitemap.read", accountId: "", externalAccountId: "" });
    expect(p.ok).toBe(true);
    expect(router.ledger.length).toBeGreaterThan(0);
    expect(router.ledger.every((e) => e.method === "GET")).toBe(true);
  });
});

describe("legiit.pages.render (pure parts)", () => {
  const base = { finalUrl: `${L}/categories/seo`, redirectChain: [], status: 200, html: "", title: "SEO", mainOffer: "SEO Gigs & Services", mainText: "SEO Gigs & Services", primaryCtas: [], navLinks: [], inventory: { count: 3, empty: false }, soft404: false, loginGated: false, appShellEmpty: false, ogUrl: `${L}/categories/seo`, canonical: `${L}/categories/seo` };
  it("labels issues most specific first", () => {
    expect(pageIssues(base)).toEqual([]);
    expect(pageIssues({ ...base, ogUrl: "seo", canonical: null }).map((i) => i.issue)).toEqual(["relative_og_url", "missing_canonical"]);
    expect(pageIssues({ ...base, soft404: true, appShellEmpty: true, canonical: null }).map((i) => i.issue)).toEqual(["soft_404"]);
    expect(pageIssues({ ...base, appShellEmpty: true }).map((i) => i.issue)).toEqual(["app_shell_empty"]);
    expect(pageIssues({ ...base, inventory: { count: 0, empty: true } }).map((i) => i.issue)).toEqual(["empty_inventory"]);
  });

  it("a category page that shows the whole marketplace is reported as a defect of that page", () => {
    const p = { finalUrl: `${L}/categories/a/b`, redirectChain: [], status: 200, html: "", title: "Lead Generation Sites", mainOffer: "", mainText: "Services Filters", primaryCtas: [], navLinks: [], inventory: { count: 4375, empty: false }, soft404: false, loginGated: false, appShellEmpty: false, ogUrl: null, canonical: `${L}/categories/a/b` };
    expect(pageIssues(p)).toEqual([{ issue: "category_lists_everything", evidence: expect.stringContaining("4375") }]);
    expect(pageIssues({ ...p, finalUrl: `${L}/marketplace`, canonical: `${L}/marketplace` })).toEqual([]);
    expect(pageIssues({ ...p, mainOffer: "Lead generation services" })).toEqual([]);
  });

  it("a limited read takes the pages in turns and goes round the list; without a limit every page is read", async () => {
    const seen: string[][] = [];
    const stub: BrowserPort = { async open() { const urls: string[] = []; seen.push(urls); return { async render(u) { urls.push(u); return { ok: false as const, kind: "timeout" as const, reason: "t" }; }, async close() {} }; } };
    const all = [1, 2, 3, 4, 5].map((i) => `${L}/categories/c${i}`);
    const readAll = (cursor: Record<string, unknown>, maxItems?: number) => createLegiitAdapter(stub).read!(ctx, { operation: "legiit.pages.render", accountId: null, externalAccountId: null, cursor, params: { urls: all, maxItems } }).catch((e: Error) => e);
    await readAll({}, 2);
    await readAll({ next: 4 }, 2);
    await readAll({ next: 4 });
    expect(seen.map((s) => s.map((u) => u.slice(-2)))).toEqual([["c1", "c2"], ["c5", "c1"], ["c1", "c2", "c3", "c4", "c5"]]);
  });

  it("a renderer that cannot start is a setup_required read failure, with no page fetched", async () => {
    const broken: BrowserPort = { open: async () => Promise.reject(new Error("Executable doesn't exist")) };
    const err = await createLegiitAdapter(broken).read!(ctx, { operation: "legiit.pages.render", accountId: null, externalAccountId: null, cursor: {}, params: { urls: [`${L}/categories/seo`] } }).catch((e) => e);
    expect(err.failure.class).toBe("setup_required");
    expect(router.ledger).toHaveLength(0);
  });
});

describe("legiit.pages.render (Chromium)", () => {
  const urls = {
    healthy: `${L}/categories/seo`,
    sub: `${L}/categories/seo/backlinks`,
    empty: `${L}/categories/voice-over`,
    dead: `${L}/categories/seo/no-such-subcategory`,
    gated: `${L}/orders`,
    sellerLink: `${L}/go/sell`,
    buyer: `${L}/hire/seo-audit`,
    post: `${L}/blog/how-to-hire-an-seo-freelancer`,
    robotsBlocked: `${L}/private/report`,
    metadata: "http://169.254.169.254/latest/meta-data/",
  };
  let result: ReadResult<DiscoveryItem>;
  let byUrl: Map<string, DiscoveryItem>;
  let shared: { router: Router; site: LegiitEmulator };
  const page = (u: string): RenderedPage => {
    const m = byUrl.get(u)!.meta as any;
    return { url: u, finalUrl: m.finalUrl, redirectChain: m.redirectChain, title: m.title, mainOffer: m.mainOffer, primaryCtas: m.primaryCtas, navLinks: m.navLinks, inventory: m.inventory, soft404: m.soft404, loginGated: m.loginGated, appShellEmpty: m.appShellEmpty };
  };
  const seller = (u: string) => {
    const p = page(u);
    return checkDestination({ requestedUrl: u, redirectChain: p.redirectChain, finalUrl: p.finalUrl, title: p.title, mainOffer: p.mainOffer, primaryCtas: p.primaryCtas, navLinks: p.navLinks, directoryClass: "unknown" });
  };

  beforeAll(async () => {
    const r = createRouter();
    const s = createLegiitEmulator({ now: () => new Date("2026-12-19T12:00:00Z") });
    seedSite(s);
    r.register(HOST, s.handle);
    shared = { router: r, site: s };
    const c: ProviderContext = { fetch: r.fetch, baseUrl: (k) => `https://${k}.emulator.local`, credential: async () => null, now: () => new Date("2026-12-19T12:00:00Z") };
    result = (await createLegiitAdapter(playwrightBrowser()).read!(c, { operation: "legiit.pages.render", accountId: null, externalAccountId: null, cursor: {}, params: { urls: Object.values(urls), timeoutMs: 15_000 } })) as ReadResult<DiscoveryItem>;
    byUrl = new Map(result.items.map((i) => [i.url, i]));
  }, 120_000);

  it("returns one item per rendered URL, keyed by the URL exactly as requested", () => {
    expect(result.items.map((i) => i.url).sort()).toEqual([urls.buyer, urls.dead, urls.empty, urls.gated, urls.healthy, urls.post, urls.sellerLink, urls.sub].sort());
    for (const item of result.items) {
      expect(item.kind).toBe("page");
      expect(item.externalId.startsWith(`${item.url}#`)).toBe(true);
      expect(item.text).toBe((item.meta as any).title);
      expect(item.meta).not.toHaveProperty("html");
      expect((item.meta as any).htmlBytes).toBeGreaterThan(0);
    }
  });

  it("skips URLs robots.txt disallows and non-public addresses, with reasons, without fetching them", () => {
    const skipped = result.cursor.skipped as Array<{ url: string; reason: string }>;
    expect(skipped.find((s) => s.url === urls.robotsBlocked)?.reason).toMatch(/robots\.txt disallows/);
    expect(skipped.find((s) => s.url === urls.metadata)?.reason).toMatch(/link-local/);
    expect(shared.router.ledger.some((e) => e.path.startsWith("/private"))).toBe(false);
    expect(shared.router.ledger.every((e) => e.host === HOST && e.method === "GET")).toBe(true);
  });

  it("sees the hydrated category page: inventory, h1, canonical added by script, relative og:url", () => {
    const m = byUrl.get(urls.healthy)!.meta as any;
    expect(m.finalUrl).toBe(urls.healthy);
    expect(m.redirectChain).toEqual([]);
    expect(m.inventory).toMatchObject({ count: 3, empty: false });
    expect(m.mainOffer).toMatch(/^SEO Gigs & Services\nRank higher/);
    expect(m.canonical).toBe(urls.healthy);
    expect(m.ogUrl).toBe("seo");
    expect(m.issues).toEqual(["relative_og_url"]);
    expect(m.evidence).toMatch(/og:url is "seo"/);
    expect(m.navLinks.some((l: any) => l.href === `${L}/become-a-seller`)).toBe(true);
    expect(m.primaryCtas.some((l: any) => /View All Categories/.test(l.text))).toBe(true);
    expect(m.primaryCtas.some((l: any) => /technical-seo-audit/.test(l.href))).toBe(false); // cards are inventory, not CTAs
    expect(destinationHealth(page(urls.healthy), "legiit_com")).toEqual({ status: "healthy", failure: null });
    expect(seller(urls.healthy)).toEqual([]);
    expect(byUrl.get(urls.sub)!.meta).toMatchObject({ inventory: { count: 1, empty: false }, ogUrl: "backlinks" });
  });

  it("an empty category is empty inventory and fails the destination check", () => {
    const m = byUrl.get(urls.empty)!.meta as any;
    expect(m.inventory).toEqual({ count: 0, empty: true });
    expect(m.issues).toContain("empty_inventory");
    expect(destinationHealth(page(urls.empty), "legiit_com").status).toBe("failing");
  });

  it("a dead link that redirects to /404 (answering 200) is a soft 404", () => {
    const m = byUrl.get(urls.dead)!.meta as any;
    expect(m.finalUrl).toBe(`${L}/404`);
    expect(m.redirectChain).toEqual([`${L}/404`]);
    expect(m.status).toBe(200);
    expect(m.soft404).toBe(true);
    expect(m.issues).toEqual(["soft_404"]);
    expect(destinationHealth(page(urls.dead), "legiit_com").failure).toMatch(/soft 404/);
  });

  it("a page that redirects to sign-in is login-gated", () => {
    const m = byUrl.get(urls.gated)!.meta as any;
    expect(m.finalUrl).toBe(`${L}/sign-in?redirect=%2Forders`);
    expect(m.loginGated).toBe(true);
    expect(m.issues).toEqual(["login_gated"]);
    expect(destinationHealth(page(urls.gated), "legiit_com").failure).toMatch(/login-gated/);
  });

  it("a link that redirects to the seller sign-up path is caught by the seller rule through the redirect chain", () => {
    const m = byUrl.get(urls.sellerLink)!.meta as any;
    expect(m.redirectChain).toEqual([`${L}/become-a-seller`]);
    expect(m.finalUrl).toBe(`${L}/become-a-seller`);
    const v = seller(urls.sellerLink);
    expect(v.map((x) => x.code)).toContain("recruitment_redirect");
  });

  it("a buyer page whose only seller reference is the sitewide navigation passes the seller rule", () => {
    const m = byUrl.get(urls.buyer)!.meta as any;
    expect(m.navLinks.some((l: any) => /become-a-seller/.test(l.href))).toBe(true);
    expect(m.primaryCtas).toEqual([{ text: "Browse SEO audit services", href: `${L}/categories/seo/seo-audits` }]);
    expect(seller(urls.buyer)).toEqual([]);
    expect(destinationHealth(page(urls.buyer), "legiit_com").status).toBe("healthy");
    expect(m.issues).toEqual([]);
  });

  it("a server-rendered blog post has its canonical and no issues", () => {
    const m = byUrl.get(urls.post)!.meta as any;
    expect(m.canonical).toBe(urls.post);
    expect(m.issues).toEqual([]);
    expect(m.mainOffer).toMatch(/^How to hire an SEO freelancer/);
  });
});
