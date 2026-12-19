/**
 * Legiit public-surface emulator: a small site that behaves like legiit.com as observed on 2026-12-19, plus the blog
 * API contract Overvoid defines for Legiit developers (docs/contracts/blog-api.md). Tests and the simulation only.
 *
 * Public site (host, default legiit.emulator.local; absolute URLs in content use `publicOrigin`, default
 * https://legiit.com, as the real site does):
 * - /robots.txt; /sitemap.xml is a sitemap index whose children carry generation-stamp lastmods (every entry within
 *   a few seconds of the file's generation), and blogs.xml is listed as a sitemap although it is the blog feed in
 *   Legiit's non-standard shape (<posts><rss><channel>, nested <category><item><name>, zone-less pubDate).
 * - Category pages are an app shell: header, nav and footer arrive in the HTML, the main region is empty, and a
 *   script fetches the services and adds the cards, the "Showing 1-N of T services" line and the canonical link.
 *   og:url is relative (the slug), as on the real site.
 * - Unknown paths answer 302 to /404, which answers 200 (a soft 404). /orders redirects to /sign-in (login gated).
 *   /go/sell redirects to the seller sign-up path. /hire/seo-audit is a buyer page whose only seller reference is in
 *   the sitewide navigation. Published blog posts are server-rendered at /blog/<slug>.
 *
 * Blog API (apiHost, default blog.emulator.local; base path "/"): bearer tokens with scopes, Idempotency-Key replay,
 * If-Match revisions, revisions list, rollback, lookups by public URL or external reference. Error shape
 * {error:{code,message}}.
 *
 * Catalog feed (catalogHost, default catalog.emulator.local; base path "/"; docs/contracts/catalog-feed.md, the
 * reference implementation): read-only GET /programme and GET /services with bearer tokens scoped catalog:read,
 * keyset paging ordered by (updatedAt, id) with a server maximum of CATALOG_MAX_PAGE_SIZE records per page,
 * `updatedSince` (strictly later), serverTime from the emulator clock, and removals returned as records (active false,
 * seller.verifiedSeller false). Stamps are monotonic: a change made after a response always carries an updatedAt
 * later than that response's serverTime, even with a frozen test clock. A seeded active service also gets its public
 * page on the site; deactivating it removes the page.
 */
import { createHash } from "node:crypto";
import { bearer, json, type EmulatedRequest, type EmulatedResponse } from "./router";

export interface LegiitCategory {
  slug: string;
  name: string;
  description: string;
  subcategories: Array<{ slug: string; name: string }>;
}
export interface LegiitService {
  user: string;
  slug: string;
  title: string;
  category: string;
  subcategory: string | null;
  priceUsd: number;
}
export interface LegiitBlogRevision {
  revision: string;
  title: string;
  body: string;
  format: "html" | "markdown";
  createdAt: string;
  note: string;
}
export interface LegiitBlogPost {
  id: string;
  slug: string;
  status: "draft" | "published";
  title: string;
  body: string;
  format: "html" | "markdown";
  excerpt: string | null;
  categories: string[];
  revision: string;
  revisions: LegiitBlogRevision[];
  externalRef: string | null;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
  /** Legacy posts carry the feed's author and are not editable through the API unless `apiManaged`. */
  creator: string;
}

/** Seller as the catalog feed reports it (docs/contracts/catalog-feed.md). */
export interface LegiitCatalogSeller {
  id: string;
  username: string;
  verifiedSeller: boolean;
  refCode: string | null;
  contact: { email: string; consent: "seller_updates" } | null;
  audiences: Array<{ url: string; platform: string; followers: number | null }>;
}
/** Service record of the catalog feed; the seller is referenced by id and joined when served. */
export interface LegiitCatalogService {
  id: string;
  url: string;
  title: string;
  category: string | null;
  active: boolean;
  updatedAt: string;
  sellerId: string;
}
export interface LegiitProgramme {
  version: string;
  updatedAt: string;
  link: { param: string } | null;
  terms: { summary: string; url: string };
}
/** The emulator's documented maximum page size for GET /services (small, so tests exercise paging). */
export const CATALOG_MAX_PAGE_SIZE = 2;

export interface LegiitEmulator {
  host: string;
  apiHost: string;
  catalogHost: string;
  publicOrigin: string;
  handle: (req: EmulatedRequest) => EmulatedResponse;
  categories: Map<string, LegiitCategory>;
  services: LegiitService[];
  posts: Map<string, LegiitBlogPost>;
  /** Bearer token -> scopes for the blog API. */
  blogTokens: Map<string, string[]>;
  /** Published posts the public site does not show (accepted but not public). */
  hiddenPosts: Set<string>;
  robotsTxt: string;
  /** Time the sitemap files were generated (their lastmod stamp). */
  generatedAt: Date;
  /** Per-URL lastmod overrides (public URL -> W3C datetime), for a sitemap whose lastmod tracks edits. */
  lastmods: Map<string, string>;
  addCategory(c: LegiitCategory): void;
  addService(s: Omit<LegiitService, "priceUsd"> & { priceUsd?: number }): LegiitService;
  /** A post that already exists on the blog (published, legacy author). */
  seedPost(p: { slug: string; title: string; body: string; publishedAt?: string; categories?: string[] }): LegiitBlogPost;
  /** Bearer token -> scopes for the catalog feed (catalog:read). */
  catalogTokens: Map<string, string[]>;
  catalogServices: Map<string, LegiitCatalogService>;
  catalogSellers: Map<string, LegiitCatalogSeller>;
  programme: LegiitProgramme;
  /** A live service in the catalog. The seller is matched by id or username and created when new (verified by default). */
  seedService(s: { id?: string; slug?: string; title: string; category?: string | null; active?: boolean; url?: string; seller: Partial<LegiitCatalogSeller> & { username: string } }): LegiitCatalogService;
  /** Replace programme fields; a new version is set by the caller. updatedAt defaults to the emulator clock. */
  setProgramme(p: Partial<LegiitProgramme>): LegiitProgramme;
  /** Change a service record (stamps updatedAt). */
  updateService(id: string, patch: Partial<Omit<LegiitCatalogService, "id" | "updatedAt" | "sellerId">>): LegiitCatalogService;
  /** Change a seller (stamps updatedAt on each of their services, so an incremental reader sees it). */
  updateSeller(id: string, patch: Partial<Omit<LegiitCatalogSeller, "id">>): LegiitCatalogSeller;
  deactivateService(id: string): LegiitCatalogService;
  unverifySeller(id: string): LegiitCatalogSeller;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const html = (body: string, headers: Record<string, string> = {}): EmulatedResponse => ({ status: 200, body, headers: { "content-type": "text/html; charset=utf-8", ...headers } });
const xml = (body: string): EmulatedResponse => ({ status: 200, body, headers: { "content-type": "text/xml; charset=utf-8" } });
const apiError = (status: number, code: string, message: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}): EmulatedResponse => json(status, { error: { code, message, ...extra } }, headers);

/** "2026-12-18T15:01:02-05:00": Legiit's sitemap timestamps are written in US Eastern with an offset. */
function easternStamp(d: Date): string {
  const t = new Date(d.getTime() - 5 * 3_600_000);
  return `${t.toISOString().slice(0, 19)}-05:00`;
}

/** Minimal markdown for the public page: paragraphs, headings and links (enough to render what the API stores). */
export function renderMarkdown(md: string): string {
  const inline = (s: string) => esc(s).replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>").replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, t: string, u: string) => `<a href="${u.replace(/&amp;/g, "&").replace(/"/g, "%22")}">${t}</a>`);
  return md
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean)
    .map((b) => {
      const h = /^(#{1,6})\s+(.*)$/.exec(b);
      return h ? `<h${h[1]!.length + 1}>${inline(h[2]!)}</h${h[1]!.length + 1}>` : `<p>${inline(b).replace(/\n/g, "<br>")}</p>`;
    })
    .join("\n");
}

export function createLegiitEmulator(opts: { now: () => Date; host?: string; apiHost?: string; catalogHost?: string; publicOrigin?: string }): LegiitEmulator {
  const host = opts.host ?? "legiit.emulator.local";
  const apiHost = opts.apiHost ?? "blog.emulator.local";
  const catalogHost = opts.catalogHost ?? "catalog.emulator.local";
  const origin = (opts.publicOrigin ?? "https://legiit.com").replace(/\/+$/, "");
  const categories = new Map<string, LegiitCategory>();
  const services: LegiitService[] = [];
  const posts = new Map<string, LegiitBlogPost>();
  const blogTokens = new Map<string, string[]>();
  const hiddenPosts = new Set<string>();
  const idem = new Map<string, { at: number; hash: string; res: EmulatedResponse }>();
  let postSeq = 1000;
  let revSeq = 1;
  const nextRev = () => `rev-${revSeq++}`;
  const catalogTokens = new Map<string, string[]>();
  const catalogServices = new Map<string, LegiitCatalogService>();
  const catalogSellers = new Map<string, LegiitCatalogSeller>();
  /** Public site pages of catalog services (service id -> the site's record), present while the service is active. */
  const catalogPages = new Map<string, LegiitService>();
  let serviceSeq = 1000;
  let sellerSeq = 100;
  let lastServed = 0;
  /** Monotonic change stamp: later than every serverTime already returned. */
  const changeStamp = () => new Date(Math.max(opts.now().getTime(), lastServed + 1)).toISOString();
  const slugify = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 120);
  const sitePath = (url: string) => {
    if (!url.startsWith(`${origin}/`)) return null;
    const m = /^\/([^/]+)\/([^/?#]+)$/.exec(url.slice(origin.length));
    return m ? { user: m[1]!, slug: m[2]! } : null;
  };
  /** Keep the public service page in step with the catalog record (only for URLs of the form origin/<user>/<slug>). */
  const syncPage = (svc: LegiitCatalogService) => {
    const cur = catalogPages.get(svc.id);
    if (cur) {
      const i = services.indexOf(cur);
      if (i >= 0) services.splice(i, 1);
      catalogPages.delete(svc.id);
    }
    const at = sitePath(svc.url);
    if (!svc.active || !at) return;
    const rec: LegiitService = { user: at.user, slug: at.slug, title: svc.title, category: svc.category ? slugify(svc.category) : "", subcategory: null, priceUsd: 25 };
    services.push(rec);
    catalogPages.set(svc.id, rec);
  };
  const sellerOf = (id: string) => {
    const seller = catalogSellers.get(id) ?? [...catalogSellers.values()].find((x) => x.username === id);
    if (!seller) throw new Error(`no catalog seller ${id}`);
    return seller;
  };
  const defined = <T extends object>(o: T): Partial<T> => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;

  const emu: LegiitEmulator = {
    host, apiHost, catalogHost, publicOrigin: origin, categories, services, posts, blogTokens, hiddenPosts, catalogTokens, catalogServices, catalogSellers,
    programme: { version: "2026-12-01", updatedAt: opts.now().toISOString(), link: { param: "ref" }, terms: { summary: "Emulator programme: existing sellers and affiliates earn a commission when a buyer they refer orders.", url: `${origin}/affiliates` } },
    robotsTxt: "User-agent: *\nDisallow: /private/\n",
    generatedAt: opts.now(),
    lastmods: new Map(),
    addCategory: (c) => void categories.set(c.slug, c),
    addService(s) {
      const rec: LegiitService = { priceUsd: 25, ...s };
      services.push(rec);
      return rec;
    },
    seedPost(p) {
      const at = p.publishedAt ?? opts.now().toISOString();
      const rev = nextRev();
      const post: LegiitBlogPost = {
        id: String(postSeq++), slug: p.slug, status: "published", title: p.title, body: p.body, format: "html", excerpt: null, categories: p.categories ?? ["Community"],
        revision: rev, revisions: [{ revision: rev, title: p.title, body: p.body, format: "html", createdAt: at, note: "imported" }], externalRef: null, createdAt: at, updatedAt: at, publishedAt: at, creator: "Legiit",
      };
      posts.set(post.id, post);
      return post;
    },
    seedService(s) {
      const want = s.seller;
      let seller = [...catalogSellers.values()].find((x) => (want.id && x.id === want.id) || x.username === want.username);
      if (seller) Object.assign(seller, defined({ ...want, id: undefined }));
      else {
        seller = { id: want.id ?? `usr-${sellerSeq++}`, username: want.username, verifiedSeller: want.verifiedSeller ?? true, refCode: want.refCode ?? null, contact: want.contact ?? null, audiences: want.audiences ?? [] };
        catalogSellers.set(seller.id, seller);
      }
      const id = s.id ?? `svc-${serviceSeq++}`;
      const svc: LegiitCatalogService = { id, url: s.url ?? `${origin}/${seller.username}/${s.slug ?? slugify(s.title)}`, title: s.title, category: s.category ?? null, active: s.active ?? true, updatedAt: changeStamp(), sellerId: seller.id };
      catalogServices.set(id, svc);
      syncPage(svc);
      return svc;
    },
    setProgramme(p) {
      emu.programme = { ...emu.programme, updatedAt: opts.now().toISOString(), ...defined(p) };
      return emu.programme;
    },
    updateService(id, patch) {
      const svc = catalogServices.get(id);
      if (!svc) throw new Error(`no catalog service ${id}`);
      Object.assign(svc, defined(patch), { updatedAt: changeStamp() });
      syncPage(svc);
      return svc;
    },
    updateSeller(id, patch) {
      const seller = sellerOf(id);
      Object.assign(seller, defined(patch));
      const at = changeStamp();
      for (const svc of catalogServices.values()) if (svc.sellerId === seller.id) svc.updatedAt = at;
      return seller;
    },
    deactivateService: (id) => emu.updateService(id, { active: false }),
    unverifySeller: (id) => emu.updateSeller(id, { verifiedSeller: false }),
    handle: (req) => (req.url.host === apiHost ? api(req) : req.url.host === catalogHost ? catalogApi(req) : site(req)),
  };

  const postUrl = (p: LegiitBlogPost) => `${origin}/blog/${p.slug}`;
  const publicPost = (p: LegiitBlogPost) => p.status === "published" && !hiddenPosts.has(p.id);

  // ------------------------------------------------------------------------------------------
  // Public site
  const shell = (o: { title: string; ogUrl?: string | null; canonical?: string | null; main?: string; script?: boolean; extraHead?: string }) => `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(o.title)}</title>
${o.ogUrl === undefined || o.ogUrl === null ? "" : `<meta property="og:url" content="${esc(o.ogUrl)}" />`}
${o.canonical ? `<link rel="canonical" href="${esc(o.canonical)}">` : ""}${o.extraHead ?? ""}
</head><body>
<div id="main-content-wrapper"><div id="react-root" class="my-app">
<div class="sticky top-0"><header class="site-header"><a href="${origin}/">Legiit</a>
<nav class="flex"><a href="${origin}/categories/seo">SEO</a><a href="${origin}/categories/writing">Writing</a><a href="${origin}/become-a-seller">Become a Seller</a><a href="${origin}/sign-in">Sign in</a></nav></header></div>
<div class="main-content-wrapper min-h-screen">${o.main ?? ""}</div>
<footer class="site-footer"><a href="${origin}/about">About</a><a href="${origin}/become-a-seller">Sell on Legiit</a><a href="${origin}/blog">Blog</a></footer>
</div></div>
<div role="dialog" aria-modal="true" style="display:none"><form id="cus-login-form"><input type="password" name="password"></form></div>
${o.script ? `<script src="/js/app.js"></script>` : ""}
</body></html>`;

  const APP_JS = `(function(){
  var path = location.pathname;
  fetch('/api/listing?path=' + encodeURIComponent(path)).then(function(r){ return r.json(); }).then(function(d){
    var main = document.querySelector('.main-content-wrapper');
    var h = '<div class="max-w-7xl mx-auto"><div class="mb-8"><h1 class="text-2xl">' + d.heading + '</h1><p>' + d.description + '</p></div>';
    if (!d.services.length) h += '<div class="empty-state"><p>No services found</p></div>';
    else h += '<p>Showing 1-' + d.services.length + ' of ' + d.total + ' services</p>';
    h += '<div class="grid">';
    d.services.forEach(function(s){ h += '<div class="new_service_week_parent"><a class="cursor-pointer" href="/' + s.user + '/' + s.slug + '">' + s.title + '</a><span>From $' + s.price + '</span></div>'; });
    h += '</div><a class="btn" href="/categories">View All Categories</a></div>';
    main.innerHTML = h;
    var l = document.createElement('link'); l.rel = 'canonical'; l.href = '${origin}' + path; document.head.appendChild(l);
  });
})();`;

  const redirect = (to: string, status = 302): EmulatedResponse => ({ status, body: "", headers: { location: to.startsWith("http") ? to : `${origin}${to}`, "content-type": "text/html; charset=utf-8" } });

  function listing(path: string): { heading: string; description: string; services: Array<{ user: string; slug: string; title: string; price: number }>; total: number } | null {
    const m = /^\/categories\/([^/]+)(?:\/([^/]+))?\/?$/.exec(path);
    if (!m) return null;
    const cat = categories.get(m[1]!);
    if (!cat) return null;
    const sub = m[2] ? cat.subcategories.find((s) => s.slug === m[2]) : null;
    if (m[2] && !sub) return null;
    const rows = services.filter((s) => s.category === cat.slug && (!sub || s.subcategory === sub.slug));
    return { heading: sub ? `${sub.name} Services` : `${cat.name} Gigs & Services`, description: cat.description, services: rows.slice(0, 21).map((s) => ({ user: s.user, slug: s.slug, title: s.title, price: s.priceUsd })), total: rows.length };
  }

  function feedXml(): string {
    const items = [...posts.values()]
      .filter(publicPost)
      .sort((a, b) => Date.parse(a.publishedAt ?? a.createdAt) - Date.parse(b.publishedAt ?? b.createdAt))
      .map((p) => {
        const bodyHtml = p.format === "markdown" ? renderMarkdown(p.body) : p.body;
        const pub = (p.publishedAt ?? p.createdAt).replace("T", " ").slice(0, 19);
        return `
<item>
            <creator>${esc(p.creator)}</creator>
        <title>${esc(p.title)}</title>
    <link>${postUrl(p)}</link>
    <pubDate>${pub}</pubDate>
            <category>${p.categories.map((c) => `
                            <item>
                    <name>${esc(c)}</name>
                </item>`).join("")}
                    </category>
        <description><![CDATA[ ${bodyHtml} ]]></description>
</item>`;
      })
      .join("");
    return `<?xml version="1.0" encoding="UTF-8"?>
<posts>
<rss version="2.0">
<channel>
<title>The Legiit Marketplace Blog – News, Tips and Tutorials</title>
<description>Blog</description>
<link>${origin}/blog</link>
${items}
</channel>
</rss>
</posts>`;
  }

  function urlset(locs: string[]): string {
    const base = emu.generatedAt.getTime();
    return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${locs.map((l, i) => `<url><loc>${esc(l)}</loc><lastmod>${emu.lastmods.get(l) ?? easternStamp(new Date(base + Math.min(2, Math.floor(i / 50)) * 1000))}</lastmod></url>`).join("\n")}
</urlset>`;
  }

  function site(req: EmulatedRequest): EmulatedResponse {
    if (req.method !== "GET" && req.method !== "HEAD") return { status: 405, body: "", headers: { allow: "GET" } };
    const path = req.url.pathname;
    if (path === "/robots.txt") return { status: 200, body: emu.robotsTxt, headers: { "content-type": "text/plain; charset=utf-8" } };
    if (path === "/sitemap.xml") {
      const stamp = easternStamp(emu.generatedAt);
      const kids = ["categories.xml", "sub_categories.xml", "services.xml", "blogs.xml"];
      return xml(`<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${kids.map((k) => `<sitemap><loc>${origin}/${k}</loc><lastmod>${stamp}</lastmod></sitemap>`).join("\n")}
</sitemapindex>`);
    }
    if (path === "/categories.xml") return xml(urlset([...categories.values()].map((c) => `${origin}/categories/${c.slug}`)));
    if (path === "/sub_categories.xml") return xml(urlset([...categories.values()].flatMap((c) => c.subcategories.map((s) => `${origin}/categories/${c.slug}/${s.slug}`))));
    if (path === "/services.xml") return xml(urlset(services.map((s) => `${origin}/${s.user}/${s.slug}`)));
    if (path === "/blogs.xml") return xml(feedXml());
    if (path === "/js/app.js") return { status: 200, body: APP_JS, headers: { "content-type": "application/javascript; charset=utf-8" } };
    if (path === "/api/listing") {
      const d = listing(req.url.searchParams.get("path") ?? "");
      return d ? json(200, d) : json(404, { message: "not found" });
    }
    if (path === "/404") return html(shell({ title: "404", main: `<div class="text-center"><h2>Oops!</h2><p>The page you are looking for has been deleted or never even existed.</p><a href="${origin}/">Go Home</a></div>` }));
    if (path === "/sign-in") return html(shell({ title: "Login | Legiit", main: "" }).replace("</body>", `<div class="login-page"><form id="login-form" action="${origin}/login-check" method="post"><h2>Login</h2><input type="email" name="email"><input type="password" name="password"><button type="submit">Login</button></form></div></body>`));
    if (path === "/orders" || path === "/messaging") return redirect(`/sign-in?redirect=${encodeURIComponent(path)}`);
    if (path === "/go/sell") return redirect("/become-a-seller");
    if (path === "/become-a-seller") return html(shell({ title: "Become a Seller | Legiit", canonical: `${origin}/become-a-seller`, ogUrl: `${origin}/become-a-seller`, main: `<section><h1>Become a Seller on Legiit</h1><p>Sell your skills to thousands of buyers.</p><a class="btn" href="${origin}/seller/register">Start selling</a></section>` }));
    if (path === "/hire/seo-audit") {
      return html(shell({ title: "Hire an SEO Auditor | Legiit", canonical: `${origin}/hire/seo-audit`, ogUrl: `${origin}/hire/seo-audit`, main: `<section class="hero"><h1>Hire an SEO auditor</h1><p>Compare vetted technical SEO audits, with fixed prices and delivery dates.</p><a class="btn" href="${origin}/categories/seo/seo-audits">Browse SEO audit services</a></section>` }));
    }
    const listingMatch = /^\/categories\/([^/]+)(?:\/([^/]+))?\/?$/.exec(path);
    if (listingMatch && listing(path)) {
      const slug = listingMatch[2] ?? listingMatch[1]!;
      const cat = categories.get(listingMatch[1]!)!;
      return html(shell({ title: `Buy ${cat.name} Services from Vetted Freelancers | Legiit`, ogUrl: slug, canonical: null, script: true }));
    }
    const blog = /^\/blog\/([^/]+)\/?$/.exec(path);
    if (blog) {
      const p = [...posts.values()].find((x) => x.slug === blog[1]);
      if (!p || !publicPost(p)) return redirect("/404");
      const body = p.format === "markdown" ? renderMarkdown(p.body) : p.body;
      return html(shell({ title: `${p.title} | Legiit Blog`, canonical: postUrl(p), ogUrl: postUrl(p), main: `<article class="blog-post"><h1>${esc(p.title)}</h1><div class="post-body">${body}</div></article>` }));
    }
    if (path === "/blog") return html(shell({ title: "The Legiit Marketplace Blog – News, Tips and Tutorials", canonical: `${origin}/blog`, main: `<h1>Our Blog</h1>${[...posts.values()].filter(publicPost).map((p) => `<a href="${postUrl(p)}">${esc(p.title)}</a>`).join("")}` }));
    const svc = /^\/([^/]+)\/([^/]+)\/?$/.exec(path);
    if (svc) {
      const s = services.find((x) => x.user === svc[1] && x.slug === svc[2]);
      if (s) return html(shell({ title: `${s.title} | Legiit`, canonical: `${origin}/${s.user}/${s.slug}`, ogUrl: `${origin}/${s.user}/${s.slug}`, main: `<section><h1>${esc(s.title)}</h1><p>From $${s.priceUsd}</p><button type="button">Add to cart</button></section>` }));
    }
    return redirect("/404");
  }

  // ------------------------------------------------------------------------------------------
  // Blog API (contract)
  const view = (p: LegiitBlogPost) => ({
    id: p.id, status: p.status, slug: p.slug, url: p.status === "published" ? postUrl(p) : null, title: p.title, body: p.body, format: p.format, excerpt: p.excerpt, categories: p.categories,
    canonicalUrl: postUrl(p), revision: p.revision, createdAt: p.createdAt, updatedAt: p.updatedAt, publishedAt: p.publishedAt, externalRef: p.externalRef,
  });
  const etag = (p: LegiitBlogPost) => ({ etag: `"${p.revision}"` });
  const bodyHash = (b: unknown) => createHash("sha256").update(JSON.stringify(b ?? null)).digest("hex");

  function api(req: EmulatedRequest): EmulatedResponse {
    const token = bearer(req);
    const scopes = token ? blogTokens.get(token) : undefined;
    if (!scopes) return apiError(401, "unauthorized", "missing, invalid or expired token", {}, { "www-authenticate": 'Bearer realm="legiit-blog"' });
    const write = req.method !== "GET";
    if (!scopes.includes(write ? "blog.posts:write" : "blog.posts:read")) return apiError(403, "insufficient_scope", `token lacks ${write ? "blog.posts:write" : "blog.posts:read"}`);
    const path = req.url.pathname.replace(/\/+$/, "");
    let key: string | null = null;
    if (write) {
      key = req.headers.get("idempotency-key");
      if (!key || key.length > 255 || !/^[\x21-\x7e]+$/.test(key)) return apiError(400, "invalid_request", "Idempotency-Key header (1-255 printable ASCII characters) is required on writes");
      const prior = idem.get(key);
      const h = bodyHash({ m: req.method, p: path, b: req.body, ifMatch: req.headers.get("if-match") });
      if (prior && opts.now().getTime() - prior.at < 86_400_000) {
        if (prior.hash !== h) return apiError(422, "idempotency_key_reused", "this Idempotency-Key was used with a different request");
        return { ...prior.res, headers: { ...prior.res.headers, "idempotency-replayed": "true" } };
      }
      const res = writeOp(req, path);
      if (res.status < 500) idem.set(key, { at: opts.now().getTime(), hash: h, res });
      return res;
    }
    if (path === "/posts") {
      const url = req.url.searchParams.get("url");
      const ref = req.url.searchParams.get("externalRef");
      if (!url && !ref) return apiError(400, "invalid_request", "url or externalRef is required");
      const rows = [...posts.values()].filter((p) => (url ? postUrl(p) === url.replace(/[?#].*$/, "").replace(/\/+$/, "") : true) && (ref ? p.externalRef === ref : true));
      return json(200, { posts: rows.map(view) });
    }
    const one = /^\/posts\/([^/]+)$/.exec(path);
    if (one) {
      const p = posts.get(one[1]!);
      return p ? json(200, { post: view(p) }, etag(p)) : apiError(404, "not_found", "no such post");
    }
    const revs = /^\/posts\/([^/]+)\/revisions$/.exec(path);
    if (revs) {
      const p = posts.get(revs[1]!);
      return p ? json(200, { revisions: p.revisions.toReversed().map((r) => ({ revision: r.revision, createdAt: r.createdAt, title: r.title, note: r.note })) }) : apiError(404, "not_found", "no such post");
    }
    return apiError(404, "not_found", `no route ${req.method} ${path}`);
  }

  function writeOp(req: EmulatedRequest, path: string): EmulatedResponse {
    const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, any>;
    const now = opts.now().toISOString();
    const newRevision = (p: LegiitBlogPost, note: string) => {
      p.revision = nextRev();
      p.updatedAt = now;
      p.revisions.push({ revision: p.revision, title: p.title, body: p.body, format: p.format, createdAt: now, note });
    };
    const ifMatch = () => (req.headers.get("if-match") ?? "").replace(/^W\//, "").replace(/"/g, "").trim();
    if (req.method === "POST" && path === "/posts") {
      const allowed = new Set(["title", "body", "format", "status", "slug", "excerpt", "categories", "externalRef"]);
      const extra = Object.keys(b).filter((k) => !allowed.has(k));
      if (extra.length) return apiError(400, "invalid_request", `unknown field(s): ${extra.join(", ")}`);
      if (b.status !== "draft") return apiError(422, "validation_failed", "status must be \"draft\": create makes a draft; publish is its own call", { field: "status" });
      if (typeof b.title !== "string" || !b.title.trim() || b.title.length > 200) return apiError(422, "validation_failed", "title is required (1-200 characters)", { field: "title" });
      if (typeof b.body !== "string" || !b.body.trim()) return apiError(422, "validation_failed", "body is required", { field: "body" });
      if (b.format !== "html" && b.format !== "markdown") return apiError(422, "validation_failed", "format must be html or markdown", { field: "format" });
      const slug = String(b.slug ?? b.title).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 120);
      if ([...posts.values()].some((p) => p.slug === slug)) return apiError(409, "slug_taken", `slug ${slug} is in use`);
      const rev = nextRev();
      const p: LegiitBlogPost = {
        id: String(postSeq++), slug, status: "draft", title: b.title, body: b.body, format: b.format, excerpt: b.excerpt ?? null, categories: Array.isArray(b.categories) ? b.categories.map(String) : [],
        revision: rev, revisions: [{ revision: rev, title: b.title, body: b.body, format: b.format, createdAt: now, note: "created" }], externalRef: typeof b.externalRef === "string" ? b.externalRef : null, createdAt: now, updatedAt: now, publishedAt: null, creator: "Legiit",
      };
      posts.set(p.id, p);
      return json(201, { post: view(p) }, etag(p));
    }
    const pub = /^\/posts\/([^/]+)\/publish$/.exec(path);
    if (req.method === "POST" && pub) {
      const p = posts.get(pub[1]!);
      if (!p) return apiError(404, "not_found", "no such post");
      if (b.expectedRevision !== p.revision) return apiError(412, "revision_mismatch", "the post changed since expectedRevision", { currentRevision: p.revision });
      if (p.status !== "published") {
        p.status = "published";
        p.publishedAt = now;
        p.updatedAt = now;
      }
      return json(200, { post: view(p) }, etag(p));
    }
    const one = /^\/posts\/([^/]+)$/.exec(path);
    if (req.method === "PUT" && one) {
      const p = posts.get(one[1]!);
      if (!p) return apiError(404, "not_found", "no such post");
      if (!req.headers.get("if-match")) return apiError(428, "precondition_required", "If-Match with the expected revision is required");
      if (ifMatch() !== p.revision) return apiError(412, "revision_mismatch", "the post changed since the expected revision", { currentRevision: p.revision });
      const allowed = new Set(["title", "body", "format", "excerpt", "categories"]);
      const extra = Object.keys(b).filter((k) => !allowed.has(k));
      if (extra.length) return apiError(400, "invalid_request", `unknown field(s): ${extra.join(", ")}`);
      if (b.title !== undefined && (typeof b.title !== "string" || !b.title.trim())) return apiError(422, "validation_failed", "title may not be empty", { field: "title" });
      if (b.body !== undefined && (typeof b.body !== "string" || !b.body.trim())) return apiError(422, "validation_failed", "body may not be empty", { field: "body" });
      if (b.title !== undefined) p.title = b.title;
      if (b.body !== undefined) p.body = b.body;
      if (b.format === "html" || b.format === "markdown") p.format = b.format;
      if (b.excerpt !== undefined) p.excerpt = b.excerpt;
      if (Array.isArray(b.categories)) p.categories = b.categories.map(String);
      newRevision(p, "updated");
      return json(200, { post: view(p) }, etag(p));
    }
    const rb = /^\/posts\/([^/]+)\/rollback$/.exec(path);
    if (req.method === "POST" && rb) {
      const p = posts.get(rb[1]!);
      if (!p) return apiError(404, "not_found", "no such post");
      if (!req.headers.get("if-match")) return apiError(428, "precondition_required", "If-Match with the current revision is required");
      if (ifMatch() !== p.revision) return apiError(412, "revision_mismatch", "the post changed since the expected revision", { currentRevision: p.revision });
      const target = p.revisions.find((r) => r.revision === b.toRevision);
      if (!target) return apiError(404, "not_found", "no such revision");
      p.title = target.title;
      p.body = target.body;
      p.format = target.format;
      newRevision(p, `rollback to ${target.revision}`);
      return json(200, { post: view(p) }, etag(p));
    }
    return apiError(404, "not_found", `no route ${req.method} ${path}`);
  }

  // ------------------------------------------------------------------------------------------
  // Catalog feed (contract, read-only)
  const serviceView = (svc: LegiitCatalogService) => {
    const seller = catalogSellers.get(svc.sellerId)!;
    return {
      id: svc.id, url: svc.url, title: svc.title, category: svc.category, active: svc.active, updatedAt: svc.updatedAt,
      seller: { id: seller.id, username: seller.username, verifiedSeller: seller.verifiedSeller, refCode: seller.refCode, contact: seller.contact ? { ...seller.contact } : null, audiences: seller.audiences.map((a) => ({ ...a })) },
    };
  };
  const after = (a: { updatedAt: string; id: string }, b: { u: string; i: string }) => {
    const d = Date.parse(a.updatedAt) - Date.parse(b.u);
    return d > 0 || (d === 0 && a.id > b.i);
  };
  const encodeCursor = (c: { u: string; i: string; s: string | null }) => Buffer.from(JSON.stringify(c)).toString("base64url");
  const decodeCursor = (raw: string): { u: string; i: string; s: string | null } | null => {
    try {
      const c = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
      return c && typeof c.u === "string" && typeof c.i === "string" && Number.isFinite(Date.parse(c.u)) ? { u: c.u, i: c.i, s: typeof c.s === "string" ? c.s : null } : null;
    } catch {
      return null;
    }
  };

  function catalogApi(req: EmulatedRequest): EmulatedResponse {
    const token = bearer(req);
    const scopes = token ? catalogTokens.get(token) : undefined;
    if (!scopes) return apiError(401, "unauthorized", "missing, invalid or expired token", {}, { "www-authenticate": 'Bearer realm="legiit-catalog"' });
    if (!scopes.includes("catalog:read")) return apiError(403, "insufficient_scope", "token lacks catalog:read");
    if (req.method !== "GET") return apiError(405, "method_not_allowed", "the catalog feed is read-only", {}, { allow: "GET" });
    const path = req.url.pathname.replace(/\/+$/, "");
    if (path === "/programme") return json(200, { programme: { ...emu.programme, link: emu.programme.link ? { ...emu.programme.link } : null, terms: { ...emu.programme.terms } } });
    if (path !== "/services") return apiError(404, "not_found", `no route ${req.method} ${path}`);
    const q = req.url.searchParams;
    const since = q.get("updatedSince");
    if (since !== null && !Number.isFinite(Date.parse(since))) return apiError(400, "invalid_request", "updatedSince must be an RFC 3339 time");
    const limitRaw = q.get("limit");
    if (limitRaw !== null && (!/^\d+$/.test(limitRaw) || Number(limitRaw) < 1)) return apiError(400, "invalid_request", "limit must be a positive integer");
    const size = Math.min(limitRaw === null ? CATALOG_MAX_PAGE_SIZE : Number(limitRaw), CATALOG_MAX_PAGE_SIZE);
    const rawCursor = q.get("cursor");
    const cur = rawCursor === null ? null : decodeCursor(rawCursor);
    if (rawCursor !== null && (!cur || cur.s !== since)) return apiError(400, "invalid_cursor", "unknown or expired cursor; restart the pass from updatedSince");
    const servedAt = Math.max(opts.now().getTime(), lastServed);
    lastServed = servedAt;
    const rows = [...catalogServices.values()]
      .filter((svc) => (since === null ? svc.active : Date.parse(svc.updatedAt) > Date.parse(since)))
      .filter((svc) => !cur || after(svc, cur))
      .sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const pageRows = rows.slice(0, size);
    const last = pageRows[pageRows.length - 1];
    const nextCursor = rows.length > size && last ? encodeCursor({ u: last.updatedAt, i: last.id, s: since }) : null;
    return json(200, { services: pageRows.map(serviceView), nextCursor, serverTime: new Date(servedAt).toISOString() });
  }

  return emu;
}
