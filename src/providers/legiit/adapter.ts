/**
 * Legiit public surface: legiit.com's sitemaps and rendered pages, read as a signed-out visitor. Read-only.
 *
 * - legiit.sitemap.read: the sitemap index and its child sitemaps (sitemaps.org protocol), gently: robots.txt is
 *   honoured, every file is read once per call, a file that is not a sitemap (blogs.xml is a feed) is recorded and
 *   not read again. Reports URLs that are new since the cursor, and URLs whose lastmod changed only where lastmod
 *   behaves like an edit time (on legiit.com it is a generation stamp; see src/legiit/sitemap.ts).
 * - legiit.pages.render: renders each URL in Chromium through a BrowserPort (src/legiit/render.ts) and reports what
 *   a visitor sees: final URL after every redirect, title, main offer, calls to action, navigation links, inventory,
 *   soft 404, login gate, empty app shell, og:url and canonical, plus issue labels with evidence. The engine's
 *   destination check and the seller rule read these fields (src/engine/pipeline/ops.ts, src/core/policy/seller-rule.ts).
 *
 * Every request goes through ctx.fetch: https://legiit.com maps to ctx.baseUrl("legiit") (the emulator in tests),
 * and every URL in the output is the public legiit.com URL. Other public origins a page redirects to are fetched as
 * public URLs with the crawler's safety checks.
 */
import { createHash } from "node:crypto";
import type { FailureInfo } from "../../core/recovery";
import type { DiscoveryItem, OperationSpec, ProviderAdapter, ProviderContext, ReadResult, Restriction } from "../types";
import { Crawler, crawlerUserAgent, crawlFailure, isLegiitUrl, LEGIIT_HOST_MAPS, LEGIIT_PUBLIC_ORIGIN, LIMITS } from "../../legiit/crawl";
import { playwrightBrowser, RendererUnavailable, type BrowserPort, type BrowserSession, type RenderResult } from "../../legiit/render";
import { SERVICES_SECTION, encodeServices } from "../../legiit/listed-services";
import { FingerprintSet, fingerprint, lastmodIsGenerationStamp, normaliseUrl, parseSitemap } from "../../legiit/sitemap";

const READ_AT = "2026-12-19";
export const SOURCES = {
  sitemapsProtocol: "https://www.sitemaps.org/protocol.html",
  googleSitemaps: "https://developers.google.com/search/docs/crawling-indexing/sitemaps/build-sitemap",
  googlebot: "https://developers.google.com/search/docs/crawling-indexing/googlebot",
  rfc9309: "https://www.rfc-editor.org/rfc/rfc9309.html",
  legiitRobots: "https://legiit.com/robots.txt",
  legiitSitemap: "https://legiit.com/sitemap.xml",
  legiitCategory: "https://legiit.com/categories/seo",
  legiit404: "https://legiit.com/404",
  playwrightRoute: "https://playwright.dev/docs/api/class-route",
  openGraph: "https://ogp.me/",
} as const;
const src = (url: string) => ({ url, readAt: READ_AT });

export const PUBLIC_ORIGIN = LEGIIT_PUBLIC_ORIGIN;
export const HOST_KEY = "legiit";
const MAPS = LEGIIT_HOST_MAPS;

const R_PUBLIC: Restriction = {
  summary: "Signed-out reads of Legiit's own public site. legiit.com/robots.txt (read 2026-12-19) is \"User-agent: * / Disallow:\", which allows every path; it is fetched and honoured on every call.",
  automated: "allowed_with_conditions",
  conditions: [
    "robots.txt is read once per call and honoured for every URL and every redirect hop (RFC 9309).",
    "One request at a time; each file or page is fetched once per call.",
    "Generic crawler User-Agent (LegiitOvervoid/0.1), optionally with the operator's contact page URL.",
    "Public pages only: no sign-in, no forms, no account pages.",
  ],
  sources: [src(SOURCES.legiitRobots), src(SOURCES.rfc9309)],
};

export const LEGIIT_OPERATIONS: OperationSpec[] = [
  {
    id: "legiit.sitemap.read", provider: "legiit", channel: "legiit_destinations", title: "Watch legiit.com's sitemaps for new pages", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "discovery",
    restriction: R_PUBLIC,
    endpoint: { method: "GET", url: `${PUBLIC_ORIGIN}/sitemap.xml`, docs: SOURCES.sitemapsProtocol },
    limits: { note: "A sitemap holds at most 50,000 URLs and 50MB uncompressed; an index lists at most 50,000 sitemaps. legiit.com answers with x-ratelimit-limit: 1000 (window not published).", source: src(SOURCES.sitemapsProtocol) },
  },
  {
    id: "legiit.pages.render", provider: "legiit", channel: "legiit_destinations", title: "Render legiit.com pages as a signed-out visitor", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "discovery",
    restriction: R_PUBLIC,
    endpoint: { method: "GET", url: `${PUBLIC_ORIGIN}/{path}`, docs: SOURCES.legiitCategory },
  },
];

// ------------------------------------------------------------------------------------------------
// Helpers

const toError = (operation: string, f: FailureInfo): Error => Object.assign(new Error(`${operation} failed: ${f.class}: ${f.message}`), { failure: f });

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim()) : typeof v === "string" && v.trim() ? [v.trim()] : []);
const positiveInt = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 1 ? Math.floor(v) : null);
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
// ------------------------------------------------------------------------------------------------
// Sitemap read

interface ChildState {
  /** Fingerprints of the URLs seen in this child (see src/legiit/sitemap.ts for the bound). */
  urls: string;
  /** Fingerprints of URL+lastmod, kept only while lastmod looks like an edit time. */
  versions: string | null;
  lastmodReliable: boolean;
  count: number;
  baselineAt: string;
  readAt: string;
  etag: string | null;
  lastModified: string | null;
  /** The file is listed as a sitemap but is not one (recorded once; not read again while listed). */
  notSitemap?: string;
  /** For the services sitemap: the names of the services it listed at its last complete reading, and when. */
  services?: string;
  servicesAt?: string;
}

const sectionOf = (childUrl: string) => new URL(childUrl).pathname.replace(/^\/+/, "").replace(/\.xml(\.gz)?$/i, "") || "sitemap";

/**
 * Sections whose full listing is Legiit's category directory. Every read of one (not a 304) reports each listed URL as
 * a `listing` item, with whether the reading was complete, so the directory's category facts follow the sitemap
 * (src/legiit/categories.ts). Listing items open no findings and do not count toward maxItems.
 */
const DIRECTORY_SECTIONS = new Set(["categories", "sub_categories"]);

async function readSitemap(ctx: ProviderContext, input: { cursor: Record<string, unknown>; params: Record<string, unknown> }): Promise<ReadResult<DiscoveryItem>> {
  const op = "legiit.sitemap.read";
  const p = input.params;
  const crawler = new Crawler(ctx, { userAgent: crawlerUserAgent(p.contactUrl), maps: MAPS });
  const indexUrl = typeof p.sitemapUrl === "string" && isLegiitUrl(p.sitemapUrl) ? p.sitemapUrl : `${PUBLIC_ORIGIN}/sitemap.xml`;
  const max = positiveInt(p.maxItems) ?? Number.POSITIVE_INFINITY;
  const exclude = strings(p.excludePathPrefixes).map((x) => (x.startsWith("/") ? x : `/${x}`));
  const excluded = (u: string) => {
    try {
      const path = new URL(u).pathname;
      return exclude.some((x) => path === x || path.startsWith(x.endsWith("/") ? x : `${x}/`));
    } catch {
      return true;
    }
  };
  const prevChildren = ((input.cursor.children ?? {}) as Record<string, ChildState>) || {};
  const observedAt = ctx.now().toISOString();
  const accept = "application/xml,text/xml;q=0.9,*/*;q=0.5";

  const idx = await crawler.get(indexUrl, { maxBytes: LIMITS.sitemapBytes.value, accept });
  if (idx.kind !== "ok" || idx.status < 200 || idx.status >= 300) throw toError(op, crawlFailure(ctx, idx));
  const parsed = parseSitemap(idx.text);
  const issues: string[] = parsed.issues.map((i) => `${indexUrl}: ${i}`);
  if (idx.truncated) issues.push(`${indexUrl}: cut at ${LIMITS.sitemapBytes.value} bytes`);
  let children: string[];
  if (parsed.kind === "index") children = parsed.entries.map((e) => normaliseUrl(e.loc));
  else if (parsed.kind === "urlset") children = [indexUrl];
  else throw toError(op, { class: "content_defect", message: `${indexUrl} is not a sitemap (${parsed.issues.join("; ")})` });

  const items: DiscoveryItem[] = [];
  const listings: DiscoveryItem[] = [];
  const nextChildren: Record<string, ChildState> = {};
  const errors: Array<{ url: string; failure: string }> = [];
  let pending = 0;
  for (const childUrl of children.slice(0, LIMITS.sitemapUrls.value)) {
    const prev = prevChildren[childUrl];
    if (prev?.notSitemap) {
      nextChildren[childUrl] = prev;
      continue;
    }
    if (!isLegiitUrl(childUrl)) {
      issues.push(`${childUrl}: not on legiit.com; not read`);
      continue;
    }
    const section = sectionOf(childUrl);
    const conditional: Record<string, string> = {};
    // A services sitemap whose names are not held yet is read in full once, changed or not.
    const whole = section === SERVICES_SECTION && !!prev && !prev.services;
    if (prev?.etag && !whole) conditional["if-none-match"] = prev.etag;
    if (prev?.lastModified && !whole) conditional["if-modified-since"] = prev.lastModified;
    const r = childUrl === indexUrl ? idx : await crawler.get(childUrl, { maxBytes: LIMITS.sitemapBytes.value, accept, headers: conditional });
    if (r.kind === "ok" && r.status === 304 && prev) {
      nextChildren[childUrl] = prev;
      continue;
    }
    if (r.kind !== "ok" || r.status < 200 || r.status >= 300) {
      const f = crawlFailure(ctx, r);
      errors.push({ url: childUrl, failure: `${f.class}: ${f.message}` });
      if (prev) nextChildren[childUrl] = prev;
      if (f.class === "rate_limited") break; // the site asked for fewer requests: stop this call
      continue;
    }
    const sm = parseSitemap(r.text);
    if (sm.kind !== "urlset") {
      const why = sm.kind === "index" ? "a sitemap index listed inside a sitemap index (not allowed by the protocol)" : sm.issues[sm.issues.length - 1] ?? "not a sitemap";
      nextChildren[childUrl] = { urls: "", versions: null, lastmodReliable: false, count: 0, baselineAt: observedAt, readAt: observedAt, etag: null, lastModified: null, notSitemap: why };
      issues.push(`${childUrl}: ${why}`);
      continue;
    }
    if (r.truncated) issues.push(`${childUrl}: cut at ${LIMITS.sitemapBytes.value} bytes; URLs after the cut are not seen`);
    const entries = sm.entries.slice(0, LIMITS.sitemapUrls.value).map((e) => ({ loc: normaliseUrl(e.loc), lastmod: e.lastmod })).filter((e) => isLegiitUrl(e.loc) && !excluded(e.loc));
    const reliable = entries.some((e) => e.lastmod) && !lastmodIsGenerationStamp(entries);
    const etag = r.headers.get("etag");
    const lastModified = r.headers.get("last-modified");
    const complete = !r.truncated && sm.entries.length <= LIMITS.sitemapUrls.value;
    // A partial reading leaves the names of the last complete one standing.
    const named = section !== SERVICES_SECTION ? {} : complete && entries.length ? { services: encodeServices(entries.map((e) => e.loc)), servicesAt: observedAt } : prev?.services ? { services: prev.services, servicesAt: prev.servicesAt } : {};
    if (DIRECTORY_SECTIONS.has(section)) {
      for (const e of entries) listings.push({ externalId: `listed:${e.loc}`, observedAt, url: e.loc, text: new URL(e.loc).pathname, kind: "listing", author: null, meta: { sitemap: childUrl, section, change: "listed", complete } });
    }
    if (!prev) {
      // First sight: a baseline. Everything already listed is the starting state, not news.
      const urls = new FingerprintSet();
      const versions = new FingerprintSet();
      for (const e of entries) {
        urls.add(fingerprint(e.loc));
        if (e.lastmod) versions.add(fingerprint(`${e.loc} ${e.lastmod}`));
      }
      nextChildren[childUrl] = { urls: urls.encode(), versions: reliable ? versions.encode() : null, lastmodReliable: reliable, count: entries.length, baselineAt: observedAt, readAt: observedAt, etag, lastModified, ...named };
      continue;
    }
    const oldUrls = new FingerprintSet(prev.urls);
    const oldVersions = prev.versions && prev.lastmodReliable ? new FingerprintSet(prev.versions) : null;
    const urls = new FingerprintSet();
    const versions = new FingerprintSet();
    for (const e of entries) {
      const fu = fingerprint(e.loc);
      const fv = e.lastmod ? fingerprint(`${e.loc} ${e.lastmod}`) : null;
      if (!oldUrls.has(fu)) {
        if (items.length >= max) {
          pending++; // left out of the set, so it is reported by a later call
          continue;
        }
        items.push(sitemapItem(e.loc, e.lastmod, "new", childUrl, section, reliable, observedAt));
        urls.add(fu);
        if (fv) versions.add(fv);
        continue;
      }
      urls.add(fu);
      if (!fv) continue;
      if (reliable && oldVersions && !oldVersions.has(fv)) {
        if (items.length >= max) {
          pending++;
          continue;
        }
        items.push(sitemapItem(e.loc, e.lastmod, "lastmod_changed", childUrl, section, reliable, observedAt));
      }
      versions.add(fv);
    }
    nextChildren[childUrl] = { urls: urls.encode(), versions: reliable ? versions.encode() : null, lastmodReliable: reliable, count: entries.length, baselineAt: prev.baselineAt, readAt: observedAt, etag, lastModified, ...named };
  }
  if (errors.length && errors.length === children.length) throw toError(op, { class: "transient", message: `no child sitemap could be read: ${errors.map((e) => e.failure).join("; ").slice(0, 300)}` });
  return {
    items: [...items, ...listings],
    cursor: { children: nextChildren, readAt: observedAt, pending, issues, errors, excludePathPrefixes: exclude },
    usage: { reads: crawler.requests },
  };
}

function sitemapItem(url: string, lastmod: string | null, change: "new" | "lastmod_changed", sitemap: string, section: string, reliable: boolean, observedAt: string): DiscoveryItem {
  return {
    externalId: change === "new" ? url : `${url}@${lastmod}`,
    observedAt,
    url,
    text: new URL(url).pathname,
    kind: "page",
    author: null,
    meta: { sitemap, section, lastmod, lastmodReliable: reliable, change, inventory: null, thin: null },
  };
}

// ------------------------------------------------------------------------------------------------
// Render read

export type RenderIssue = "app_shell_empty" | "soft_404" | "login_gated" | "relative_og_url" | "missing_canonical" | "empty_inventory" | "category_lists_everything";

/**
 * Issue labels for a rendered page, most specific first. A soft 404 or a login gate explains an empty main region,
 * so app_shell_empty is reported only without them; canonical and inventory are judged only on a page that
 * otherwise rendered its content.
 */
export function pageIssues(p: RenderResult): Array<{ issue: RenderIssue; evidence: string }> {
  const out: Array<{ issue: RenderIssue; evidence: string }> = [];
  const path = (() => {
    try {
      return new URL(p.finalUrl).pathname;
    } catch {
      return p.finalUrl;
    }
  })();
  if (p.soft404) out.push({ issue: "soft_404", evidence: `final URL ${p.finalUrl} answered ${p.status ?? "?"} with a not-found page (title "${p.title}")` });
  if (p.loginGated) out.push({ issue: "login_gated", evidence: `a signed-out visitor sees a sign-in form at ${path}` });
  if (p.appShellEmpty && !p.soft404 && !p.loginGated) out.push({ issue: "app_shell_empty", evidence: "after the page settled the main region had no visible text, no h1 and no service cards" });
  const usable = !p.soft404 && !p.loginGated && !p.appShellEmpty;
  if (usable && p.ogUrl !== null && p.ogUrl.trim() && !/^[a-z][a-z0-9+.-]*:\/\//i.test(p.ogUrl.trim())) out.push({ issue: "relative_og_url", evidence: `og:url is "${p.ogUrl.trim().slice(0, 200)}" (the Open Graph URL type is a URL using http:// or https://, ogp.me)` });
  if (usable && !p.canonical?.trim()) out.push({ issue: "missing_canonical", evidence: "no <link rel=\"canonical\"> after the page rendered" });
  if (usable && /^\/categories\/[^/]+/.test(path) && !p.mainOffer.trim() && p.inventory.empty === false) out.push({ issue: "category_lists_everything", evidence: `the page has no heading of its category and lists ${p.inventory.count ?? "all"} services, the whole marketplace` });
  if (usable && p.inventory.empty === true) out.push({ issue: "empty_inventory", evidence: `the listing shows ${p.inventory.count ?? 0} services` });
  return out;
}

function renderItem(requestedUrl: string, p: RenderResult, observedAt: string): DiscoveryItem {
  const found = pageIssues(p);
  const { html, ...fields } = p;
  const state = sha256(JSON.stringify({ finalUrl: p.finalUrl, title: p.title, mainOffer: p.mainOffer, inventory: p.inventory, issues: found.map((f) => f.issue), canonical: p.canonical, ogUrl: p.ogUrl }));
  return {
    externalId: `${requestedUrl}#${state.slice(0, 16)}`,
    observedAt,
    url: requestedUrl,
    text: p.title,
    kind: "page",
    author: null,
    meta: {
      requestedUrl,
      ...fields,
      htmlBytes: Buffer.byteLength(html),
      htmlHash: sha256(html),
      issues: found.map((f) => f.issue),
      evidence: found.map((f) => `${f.issue}: ${f.evidence}`).join("; "),
      evidenceByIssue: Object.fromEntries(found.map((f) => [f.issue, f.evidence])),
    },
  };
}

/** Per-page budget from navigation to extraction (a technical bound, not an operating choice). */
const RENDER_TIMEOUT_MS = 30_000;

async function readRender(ctx: ProviderContext, browser: BrowserPort, input: { cursor?: Record<string, unknown>; params: Record<string, unknown> }): Promise<ReadResult<DiscoveryItem>> {
  const op = "legiit.pages.render";
  const p = input.params;
  const all = [...new Set(strings(p.urls))];
  // With a limit, the pages take turns: this read starts where the last one stopped and goes round the list.
  const max = positiveInt(p.maxItems);
  const paged = max !== null && max < all.length;
  const from = paged ? (positiveInt(input.cursor?.next) ?? 0) % all.length : 0;
  const urls = paged ? Array.from({ length: max }, (_, i) => all[(from + i) % all.length]!) : all;
  const place = paged ? { next: (from + max) % all.length } : {};
  const observedAt = ctx.now().toISOString();
  if (!urls.length) return { items: [], cursor: { renderedAt: observedAt, skipped: [], failed: [] }, usage: { reads: 0 } };
  const userAgent = crawlerUserAgent(p.contactUrl);
  const timeoutMs = Math.min(positiveInt(p.timeoutMs) ?? RENDER_TIMEOUT_MS, 120_000);
  const crawler = new Crawler(ctx, { userAgent, maps: MAPS, timeoutMs });
  let session: BrowserSession;
  try {
    session = await browser.open({
      fetch: ctx.fetch,
      toFetchUrl: (u) => crawler.toFetchUrl(u),
      toPublicUrl: (u) => crawler.toPublicUrl(u),
      refuse: (u) => crawler.refusal(u),
      checkNavigation: async (u) => {
        const rb = await crawler.robotsAllows(u);
        return rb.allowed ? null : `robots.txt disallows ${new URL(u).pathname} (${rb.rule})`;
      },
      userAgent,
      timeoutMs,
    });
  } catch (e) {
    const message = e instanceof RendererUnavailable ? e.message : `the browser could not be started: ${String((e as Error)?.message ?? e).split("\n")[0]}`;
    throw toError(op, { class: "setup_required", message });
  }
  const items: DiscoveryItem[] = [];
  const skipped: Array<{ url: string; reason: string }> = [];
  const failed: Array<{ url: string; kind: string; reason: string }> = [];
  let renders = 0;
  try {
    for (const url of urls) {
      const refused = crawler.refusal(url);
      if (refused) {
        skipped.push({ url, reason: refused });
        continue;
      }
      const rb = await crawler.robotsAllows(url);
      if (!rb.allowed) {
        skipped.push({ url, reason: `robots.txt disallows ${new URL(url).pathname} (${rb.rule})` });
        continue;
      }
      renders++;
      const out = await session.render(url);
      if (!out.ok) {
        if (out.kind === "refused") skipped.push({ url, reason: out.reason });
        else failed.push({ url, kind: out.kind, reason: out.reason });
        continue;
      }
      items.push(renderItem(url, out.page, observedAt));
    }
  } finally {
    await session.close();
  }
  if (!items.length && failed.length && !skipped.length) throw toError(op, { class: "transient", message: `no page rendered: ${failed.map((f) => `${f.url}: ${f.reason}`).join("; ").slice(0, 300)}` });
  return { items, cursor: { ...place, renderedAt: observedAt, skipped, failed }, usage: { reads: crawler.requests + renders } };
}

// ------------------------------------------------------------------------------------------------

export function createLegiitAdapter(browser: BrowserPort): ProviderAdapter {
  return {
    id: "legiit",
    hostKeys: [HOST_KEY],
    operations: LEGIIT_OPERATIONS,
    async execute() {
      return { outcome: "failed", failure: { class: "hard_refusal", message: "the Legiit public-surface adapter is read-only" } };
    },
    async reconcile() {
      return { state: "not_found", evidence: { reason: "the Legiit public-surface adapter is read-only and creates nothing" } };
    },
    async read(ctx, input) {
      if (input.operation === "legiit.sitemap.read") return readSitemap(ctx, input);
      if (input.operation === "legiit.pages.render") return readRender(ctx, browser, input);
      throw toError(input.operation, { class: "hard_refusal", message: `unknown operation ${input.operation}` });
    },
    async probe(ctx, input) {
      // Read-only: robots.txt and the sitemap index (and, for rendering, that Chromium starts).
      const crawler = new Crawler(ctx, { userAgent: crawlerUserAgent(), maps: MAPS });
      const rules = await crawler.robotsFor(`${PUBLIC_ORIGIN}/`);
      if (rules.kind === "disallow_all") return { ok: false, detail: `robots.txt: ${rules.basis}` };
      if (input.operation === "legiit.pages.render") {
        try {
          const s = await browser.open({ fetch: ctx.fetch, toFetchUrl: (u) => crawler.toFetchUrl(u), toPublicUrl: (u) => crawler.toPublicUrl(u), refuse: (u) => crawler.refusal(u), userAgent: crawler.userAgent, timeoutMs: RENDER_TIMEOUT_MS });
          await s.close();
        } catch (e) {
          return { ok: false, detail: `renderer unavailable: ${String((e as Error)?.message ?? e).split("\n")[0]}` };
        }
        return { ok: true, detail: "robots.txt read and Chromium started" };
      }
      const r = await crawler.get(`${PUBLIC_ORIGIN}/sitemap.xml`, { maxBytes: LIMITS.sitemapBytes.value, accept: "application/xml,text/xml;q=0.9,*/*;q=0.5" });
      if (r.kind === "ok" && r.status >= 200 && r.status < 300) {
        const sm = parseSitemap(r.text);
        return sm.kind === "other" ? { ok: false, detail: `sitemap.xml is not a sitemap: ${sm.issues.join("; ")}` } : { ok: true, detail: `sitemap.xml is a ${sm.kind} with ${sm.entries.length} entries` };
      }
      const f = crawlFailure(ctx, r);
      return { ok: false, detail: `${f.class}: ${f.message}` };
    },
  };
}

/** Production adapter: Playwright is loaded the first time a page is rendered (or the render probe runs). */
export const legiitAdapter: ProviderAdapter = createLegiitAdapter(playwrightBrowser());
