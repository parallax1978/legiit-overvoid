/**
 * Destination rendering. Status codes prove nothing on legiit.com: buyer pages are an app shell filled in by the
 * browser, and dead links answer 200 through a /404 page. So every destination is rendered in a real browser as a
 * signed-out visitor and judged on what a person would see.
 *
 * BrowserPort is the seam: the Playwright implementation below is used in production and in the render tests;
 * other tests can supply a stub. Every request the page makes (document, scripts, XHR) is answered through
 * `io.fetch` (ctx.fetch: emulators in tests, the network in production). The browser itself is launched behind a
 * dead proxy, so a request that ever escaped the route handler would fail instead of reaching the network.
 * Server redirects of the main document are turned into client-side navigations (a tiny stub page), because
 * Playwright does not route the target of a fulfilled redirect; every hop is therefore routed, checked and recorded.
 *
 * Selectors (chosen from legiit.com pages rendered 2026-12-19, written defensively, first match wins):
 * - main region: main, [role=main], .main-content-wrapper (Legiit), #main-content, #content, #react-root, #root,
 *   #app, #__next, else body; header, nav, footer and [role=banner|navigation|contentinfo] are never main content,
 *   and dialogs, [aria-modal=true] and [aria-hidden=true] are ignored.
 * - service cards: .new_service_week_parent (Legiit's card), [data-service-id], [class*=service-card],
 *   [class*=service_card], [class*=ServiceCard], [class*=gig-card], [class*=gigCard]; a card must be visible and
 *   hold a link. The total comes from "of N services/results" text where shown ("Showing 1-21 of 2381 services").
 * - main offer: the first visible h1 in the main region and up to two paragraphs beside it.
 * - primary CTAs: visible links and buttons in the main region outside cards; nav links: links in header, nav
 *   and footer (hidden menus included, since they are site navigation).
 */
import { createRequire } from "node:module";
import path from "node:path";
import type { Fetch } from "../providers/types";
import { launchPackedChromium } from "./chromium";
import { requestVerdict } from "./page-requests";

export interface RenderedLink {
  text: string;
  href: string;
}

/** What the browser saw for one URL. */
export interface RenderResult {
  finalUrl: string;
  /** Every hop after the requested URL, in order, ending with finalUrl (empty when there was no redirect). */
  redirectChain: string[];
  status: number | null;
  html: string;
  title: string;
  mainOffer: string;
  /** The beginning of what the main region says, as a visitor reads it. */
  mainText: string;
  fullText?: string;
  cards?: Array<{ text: string; href: string }>;
  primaryCtas: RenderedLink[];
  navLinks: RenderedLink[];
  /** `prices`: the starting prices the listed services show, where the page shows any. */
  inventory: { count: number | null; empty: boolean | null; prices?: number[] };
  soft404: boolean;
  loginGated: boolean;
  appShellEmpty: boolean;
  ogUrl: string | null;
  canonical: string | null;
}

export type RenderOutcome = { ok: true; page: RenderResult } | { ok: false; reason: string; kind: "refused" | "timeout" | "network" | "error" };

export interface RenderIO {
  /** Answers every request the page makes. */
  fetch: Fetch;
  /** Public URL -> URL actually fetched (identity in production; emulator host in tests). */
  toFetchUrl(url: string): string;
  /** Fetched URL (e.g. a Location header) -> public URL. */
  toPublicUrl(url: string): string;
  /** Why a request may not be made (non-public address), or null. */
  refuse(url: string): string | null;
  /** Why a main-frame navigation may not be made (robots.txt), or null. */
  checkNavigation?(url: string): Promise<string | null>;
  userAgent: string;
  /** Budget for one page, from navigation to extraction. */
  timeoutMs: number;
  /** Resource types not fetched (no effect on the DOM): images, media and fonts by default. */
  blockedResourceTypes?: string[];
}

export interface BrowserSession {
  render(url: string): Promise<RenderOutcome>;
  close(): Promise<void>;
}

export interface BrowserPort {
  open(io: RenderIO): Promise<BrowserSession>;
}

export class RendererUnavailable extends Error {}

// ------------------------------------------------------------------------------------------------
// Classification (pure, testable without a browser)

/** Facts the in-page script collects. */
export interface PageFacts {
  title: string;
  h1: string;
  hero: string[];
  headings: string[];
  mainText: string;
  /** All the visible text, up to 20,000 characters, and what each listed card says with its address. */
  fullText?: string;
  cards?: Array<{ text: string; href: string }>;
  mainTextLength: number;
  cardCount: number;
  countTotal: number | null;
  emptyState: string | null;
  prices?: number[];
  ctas: RenderedLink[];
  navLinks: RenderedLink[];
  visiblePassword: boolean;
  textOutsideLoginForms: number;
  ogUrl: string | null;
  canonical: string | null;
  html: string;
}

const SOFT_404_PATH = /^\/(?:404|not-found|page-not-found|error\/404)\/?$/i;
const SOFT_404_TEXT = /^\s*(?:404\b|not found\b|page not found\b)|\b(?:page|service|post) (?:was )?not found\b/i;
/** Legiit's own not-found wording (seen on its 404 page, 2026-12-19). */
const LEGIIT_404_TEXT = /\b(?:has been deleted or never (?:even )?existed)\b/i;
const LOGIN_PATH = /^\/(?:sign-in|signin|sign_in|login|log-in|users\/sign_in|auth\/login|account\/login)(?:\/|$)/i;
/** Legiit category and subcategory listing paths (sitemap: categories.xml, sub_categories.xml). */
const LISTING_PATH = /^\/categories\/[^/]+(?:\/[^/]+)?\/?$/i;
/** A page whose only content is a login form: less visible main text than this outside the form. */
export const LOGIN_ONLY_TEXT_CHARS = 200;

export function classify(f: PageFacts, finalUrl: string): Omit<RenderResult, "finalUrl" | "redirectChain" | "status"> {
  let pathname = "/";
  try {
    pathname = new URL(finalUrl).pathname;
  } catch {
    /* keep "/" */
  }
  const soft404 = SOFT_404_PATH.test(pathname) || SOFT_404_TEXT.test(f.title) || f.headings.some((h) => SOFT_404_TEXT.test(h)) || LEGIIT_404_TEXT.test(f.mainText);
  const loginGated = LOGIN_PATH.test(pathname) || (f.visiblePassword && f.textOutsideLoginForms < LOGIN_ONLY_TEXT_CHARS);
  const loadingOnly = /^(?:loading|please wait)[.\u2026\s]*$/i.test(f.mainText.trim());
  const appShellEmpty = (f.mainTextLength === 0 || loadingOnly) && !f.h1 && f.cardCount === 0;
  let inventory: RenderResult["inventory"] = { count: null, empty: null };
  if (!appShellEmpty) {
    if (f.countTotal !== null) inventory = { count: f.countTotal, empty: f.countTotal === 0 };
    else if (f.emptyState) inventory = { count: 0, empty: true };
    else if (f.cardCount > 0) inventory = { count: f.cardCount, empty: false };
    else if (LISTING_PATH.test(pathname) && !soft404 && !loginGated) inventory = { count: 0, empty: true };
  }
  if (f.prices?.length && !loginGated && !soft404) inventory = { ...inventory, prices: f.prices };
  // A page without a visible h1 is described by the first headings a visitor reads instead.
  const offer = [f.h1, ...f.hero].map((s) => s.trim()).filter(Boolean);
  const mainOffer = (offer.length ? offer : f.headings.filter((h) => h.trim().split(/\s+/).length > 2).slice(0, 3)).join("\n").slice(0, 600);
  return { html: f.html, title: f.title, mainOffer, mainText: f.mainText.slice(0, 2000), ...(f.fullText && !loginGated && !soft404 ? { fullText: f.fullText, cards: f.cards ?? [] } : {}), primaryCtas: f.ctas, navLinks: f.navLinks, inventory, soft404, loginGated, appShellEmpty, ogUrl: f.ogUrl, canonical: f.canonical };
}

/**
 * In-page collector, kept as plain JavaScript source so that no transpiler helper can leak into the function the
 * browser runs. It only reads the DOM.
 */
export const COLLECT_FACTS_JS = String.raw`(() => {
  const MAIN = ["main", "[role=main]", ".main-content-wrapper", "#main-content", "#content", "#react-root", "#root", "#app", "#__next"];
  const CHROME = "header, nav, footer, [role=banner], [role=navigation], [role=contentinfo]";
  const OVERLAY = "dialog, [role=dialog], [aria-modal=true], [aria-hidden=true]";
  const CARDS = [".new_service_week_parent", "[data-service-id]", "[class*='service-card']", "[class*='service_card']", "[class*='ServiceCard']", "[class*='gig-card']", "[class*='gigCard']"];
  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG"]);
  const vis = new WeakMap();
  const visible = (el) => {
    if (!el || el.nodeType !== 1) return false;
    if (vis.has(el)) return vis.get(el);
    const st = getComputedStyle(el);
    const v = st.display !== "none" && st.visibility !== "hidden" && el.getClientRects().length > 0;
    vis.set(el, v);
    return v;
  };
  const clean = (s) => (s || "").replace(/\s+/g, " ").trim();
  const chromeOrOverlay = (el) => !!(el.closest(CHROME) || el.closest(OVERLAY));
  const textUnder = (root, exclude) => {
    const out = [];
    let len = 0;
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const p = n.parentElement;
      if (!p || SKIP.has(p.tagName.toUpperCase()) || chromeOrOverlay(p) || !visible(p) || (exclude && exclude(p))) continue;
      const t = clean(n.nodeValue);
      if (!t) continue;
      len += t.length + 1;
      if (len < 20000) out.push(t);
    }
    return { text: out.join(" "), len: Math.max(0, len - 1) };
  };
  // The first main region that shows any text: a page can carry an empty one beside its real content.
  let main = null;
  for (const s of MAIN) {
    const el = Array.from(document.querySelectorAll(s)).find((e) => !e.matches(CHROME) && textUnder(e, null).len > 0);
    if (el) { main = el; break; }
  }
  if (!main) main = document.body || document.documentElement;
  const mainT = textUnder(main, null);
  const pwFields = Array.from(document.querySelectorAll("input[type=password]")).filter((i) => visible(i) && !i.closest(OVERLAY));
  const loginForms = pwFields.map((i) => i.closest("form") || i.parentElement).filter(Boolean);
  const outside = textUnder(main, (p) => loginForms.some((f) => f.contains(p)));
  const h1el = Array.from(main.querySelectorAll("h1")).find((h) => visible(h) && !chromeOrOverlay(h) && clean(h.innerText)) || Array.from(document.querySelectorAll("h1")).find((h) => visible(h) && !chromeOrOverlay(h) && clean(h.innerText));
  const h1 = h1el ? clean(h1el.innerText).slice(0, 300) : "";
  const hero = h1el && h1el.parentElement ? Array.from(h1el.parentElement.querySelectorAll("p")).filter((p) => visible(p) && clean(p.innerText)).slice(0, 2).map((p) => clean(p.innerText).slice(0, 300)) : [];
  const headings = Array.from(document.querySelectorAll("h1, h2")).filter((h) => visible(h) && !chromeOrOverlay(h)).map((h) => clean(h.innerText).slice(0, 200)).filter(Boolean).slice(0, 8);
  let cards = [];
  for (const s of CARDS) {
    const els = Array.from(main.querySelectorAll(s)).filter((e) => visible(e) && !chromeOrOverlay(e) && e.querySelector("a[href]"));
    if (els.length) { cards = els; break; }
  }
  const cardHrefs = new Set();
  for (const c of cards) { const a = c.querySelector("a[href]"); if (a) cardHrefs.add(a.href); }
  const totalM = /\bof\s+([\d,]+)\s+(?:services|results|gigs)\b/i.exec(mainT.text);
  const emptyM = /\b(no services (?:found|available|yet)|no results found|0 services\b|nothing (?:was )?found)/i.exec(mainT.text);
  const prices = Array.from(mainT.text.matchAll(/\b(?:starting (?:at|from)|starts (?:at|from)|from)\s*:?\s*\$\s?([\d,]+(?:\.\d{1,2})?)/gi)).map((m) => Number(m[1].replace(/,/g, ""))).filter((n) => n > 0 && n < 100000).slice(0, 200);
  const inCard = (el) => cards.some((c) => c.contains(el));
  const seen = new Set();
  const ctas = [];
  for (const el of Array.from(main.querySelectorAll("a[href], button, [role=button], input[type=submit], input[type=button]"))) {
    if (ctas.length >= 60) break;
    if (!visible(el) || chromeOrOverlay(el) || inCard(el)) continue;
    const text = clean(el.innerText || el.getAttribute("aria-label") || el.value || el.title || "").slice(0, 160);
    const href = el.tagName === "A" ? el.href : (el.closest("a[href]") ? el.closest("a[href]").href : (el.getAttribute("data-href") || (el.form && el.form.action) || ""));
    if (!text && !href) continue;
    const key = text + "\u0000" + href;
    if (seen.has(key)) continue;
    seen.add(key);
    ctas.push({ text, href });
  }
  const navSeen = new Set();
  const navLinks = [];
  for (const a of Array.from(document.querySelectorAll("header a[href], nav a[href], footer a[href], [role=banner] a[href], [role=navigation] a[href], [role=contentinfo] a[href]"))) {
    if (navLinks.length >= 300) break;
    const text = clean(a.innerText || a.textContent || a.getAttribute("aria-label") || "").slice(0, 160);
    const key = text + "\u0000" + a.href;
    if (navSeen.has(key)) continue;
    navSeen.add(key);
    navLinks.push({ text, href: a.href });
  }
  const og = document.querySelector("meta[property='og:url'], meta[name='og:url']");
  const canon = Array.from(document.querySelectorAll("link[rel]")).find((l) => (l.getAttribute("rel") || "").toLowerCase().split(/\s+/).includes("canonical"));
  const html = document.documentElement ? document.documentElement.outerHTML : "";
  return {
    title: clean(document.title),
    h1, hero, headings,
    mainText: mainT.text.slice(0, 4000),
    fullText: mainT.text.slice(0, 20000),
    cards: cards.slice(0, 80).map((c) => ({ text: clean(c.innerText).slice(0, 300), href: c.querySelector("a[href]").href })),
    mainTextLength: mainT.len,
    cardCount: cardHrefs.size,
    countTotal: totalM ? Number(totalM[1].replace(/,/g, "")) : null,
    emptyState: emptyM ? emptyM[1] : null,
    prices,
    ctas, navLinks,
    visiblePassword: pwFields.length > 0,
    textOutsideLoginForms: outside.len,
    ogUrl: og ? og.getAttribute("content") : null,
    canonical: canon ? canon.getAttribute("href") : null,
    html: html.length > 2097152 ? html.slice(0, 2097152) : html,
  };
})()`;

// ------------------------------------------------------------------------------------------------
// Playwright implementation

/**
 * Playwright installations that can be loaded, in order: the ones this module resolves normally, then any on the
 * NODE_PATH entries (a global install). Several can exist (for example a project dependency whose browser build was
 * never downloaded next to a global install with its browser); the launcher tries each until Chromium starts.
 */
export function playwrightCandidates(): Array<{ id: string; path: string; load: () => any }> {
  const req = createRequire(import.meta.url);
  const extra = (process.env.NODE_PATH ?? "").split(path.delimiter).filter(Boolean);
  const out: Array<{ id: string; path: string; load: () => any }> = [];
  const seen = new Set<string>();
  for (const id of ["playwright", "playwright-core", "@playwright/test"]) {
    // NODE_PATH semantics: a module "id" lives at <entry>/<id>.
    for (const target of [id, ...extra.map((dir) => path.join(/*turbopackIgnore: true*/ dir, id))]) {
      let resolved: string;
      try {
        resolved = req.resolve(/*turbopackIgnore: true*/ target);
      } catch {
        continue;
      }
      if (seen.has(resolved)) continue;
      seen.add(resolved);
      out.push({ id, path: resolved, load: () => req(/*turbopackIgnore: true*/ resolved) });
    }
  }
  return out;
}

/** Load Playwright lazily: the browser renderer is optional at install time and only needed for this operation. */
export function loadPlaywright(): any {
  const errors: string[] = [];
  for (const c of playwrightCandidates()) {
    try {
      const m = c.load();
      if (m?.chromium) return m;
    } catch (e) {
      errors.push(`${c.id}: ${(e as Error).message.split("\n")[0]}`);
    }
  }
  throw new RendererUnavailable(`no Playwright package with Chromium could be loaded (${errors.join("; ") || "none installed"})`);
}

/**
 * Launch Chromium from the first installation whose browser build is present, and otherwise the browser packed with
 * the deployed function (./chromium.ts). A development machine keeps using its own browser; a serverless function,
 * which has none, uses the packed one.
 */
async function launchChromium(opts: { launchOptions?: Record<string, unknown>; load?: () => any }): Promise<any> {
  const loaders = opts.load ? [{ id: "custom", path: "custom", load: opts.load }] : playwrightCandidates();
  const errors: string[] = [];
  for (const c of loaders) {
    let pw: any;
    try {
      pw = c.load();
    } catch (e) {
      errors.push(`${c.id}: ${(e as Error).message.split("\n")[0]}`);
      continue;
    }
    if (!pw?.chromium) continue;
    try {
      // A dead proxy: anything the route handler does not answer fails instead of reaching the network.
      return await pw.chromium.launch({ proxy: { server: "http://127.0.0.1:9" }, ...opts.launchOptions });
    } catch (e) {
      errors.push(`${c.id} (${c.path}): ${(e as Error).message.split("\n")[0]}`);
    }
  }
  if (!opts.load) {
    try {
      return await launchPackedChromium({ proxy: { server: "http://127.0.0.1:9" }, ...opts.launchOptions });
    } catch (e) {
      // First in the message: on a deployed function this is the browser that should have started.
      errors.unshift(`packed browser: ${(e as Error).message.split("\n").slice(0, 3).join(" ").slice(0, 400)}`);
    }
  }
  throw new RendererUnavailable(`Chromium could not be launched: ${errors.join("; ").slice(0, 900) || "no Playwright installation found"}`);
}

/** How long a page may take to go quiet before it is judged by its text instead (technical bounds, not operating choices). */
const QUIET_MS = 6_000;
const TEXT_SAMPLE_MS = 750;

/** Wait until two samples in a row show the same amount of visible text, or the page's budget is spent. */
async function textSettled(page: any, deadline: number): Promise<void> {
  let last = -1;
  for (let same = 0; same < 2 && Date.now() < deadline; ) {
    const n: number = await page.evaluate("document.body ? document.body.innerText.length : 0").catch(() => -2);
    same = n === last && n > 0 ? same + 1 : 0;
    last = n;
    if (same < 2) await page.waitForTimeout(TEXT_SAMPLE_MS).catch(() => {});
  }
}

const DROP_RESPONSE_HEADERS = new Set(["content-encoding", "content-length", "transfer-encoding", "connection", "keep-alive"]);
const DROP_REQUEST_HEADERS = new Set(["host", "connection", "content-length", "accept-encoding"]);
const REDIRECT = new Set([301, 302, 303, 307, 308]);
/** A safety bound on one subresource (a page's script bundle can be large); the document itself is cut at 2 MiB by the collector. */
const MAX_RESOURCE_BYTES = 16 * 1024 * 1024;
const MAX_HOPS = 5;

const escAttr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const stubPage = (target: string) => `<!doctype html><html><head><meta http-equiv="refresh" content="0;url=${escAttr(target)}"><script>location.replace(${JSON.stringify(target).replace(/</g, "\\u003c")})</script></head><body></body></html>`;

export function playwrightBrowser(opts: { launchOptions?: Record<string, unknown>; load?: () => any } = {}): BrowserPort {
  return {
    async open(io) {
      const browser = await launchChromium(opts);
      const context = await browser.newContext({ userAgent: io.userAgent, serviceWorkers: "block", viewport: { width: 1366, height: 900 }, javaScriptEnabled: true, acceptDownloads: false });
      const blocked = new Set(io.blockedResourceTypes ?? ["image", "media", "font"]);
      let state = newState();

      const fetchOnce = async (url: string, init: RequestInit): Promise<Response> => {
        const ac = new AbortController();
        const t = setTimeout(() => ac.abort(new DOMException("timeout", "TimeoutError")), io.timeoutMs);
        try {
          return await io.fetch(io.toFetchUrl(url), { ...init, redirect: "manual", signal: ac.signal });
        } finally {
          clearTimeout(t);
        }
      };

      await context.route("**/*", async (route: any) => {
        const req = route.request();
        const url: string = req.url();
        let nav = false;
        try {
          nav = req.isNavigationRequest() && req.frame() === state.page?.mainFrame();
        } catch {
          nav = false;
        }
        try {
          if (!/^https?:/i.test(url)) return await route.abort("blockedbyclient");
          if (!nav && blocked.has(req.resourceType())) return await route.abort("blockedbyclient");
          if (!nav) {
            // The check is not a visitor: measurement and advertising code is never contacted (page-requests.ts).
            const verdict = requestVerdict(url, req.resourceType(), state.navs.at(-1) ?? url);
            if (verdict === "withheld" && ["script", "fetch", "xhr"].includes(req.resourceType())) state.withheld.add(new URL(url).hostname);
            if (verdict !== "load") return await route.abort("blockedbyclient");
          }
          const refused = io.refuse(url) ?? (nav && io.checkNavigation ? await io.checkNavigation(url) : null);
          if (refused) {
            if (nav) state.refused = refused;
            return await route.abort("blockedbyclient");
          }
          if (nav) {
            state.navs.push(url);
            state.pendingStub = false;
          }
          const headers: Record<string, string> = {};
          for (const [k, v] of Object.entries(req.headers() as Record<string, string>)) if (!DROP_REQUEST_HEADERS.has(k.toLowerCase())) headers[k] = v;
          headers["user-agent"] = io.userAgent;
          let current = url;
          let res = await fetchOnce(current, { method: req.method(), headers, body: req.postDataBuffer() ?? undefined });
          for (let hop = 0; REDIRECT.has(res.status) && res.headers.get("location"); hop++) {
            const target = io.toPublicUrl(new URL(res.headers.get("location")!, io.toFetchUrl(current)).toString());
            await res.body?.cancel().catch(() => {});
            if (nav) {
              state.hopStatuses.push(res.status);
              state.pendingStub = true;
              return await route.fulfill({ status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }, body: stubPage(target) });
            }
            if (hop >= MAX_HOPS || io.refuse(target)) return await route.abort("blockedbyclient");
            current = target;
            res = await fetchOnce(current, { method: "GET", headers });
          }
          const len = Number(res.headers.get("content-length") ?? "0");
          if (len > MAX_RESOURCE_BYTES) return await route.abort("blockedbyclient");
          const body = Buffer.from(await res.arrayBuffer());
          if (body.byteLength > MAX_RESOURCE_BYTES) return await route.abort("blockedbyclient");
          const out: Record<string, string> = {};
          res.headers.forEach((v, k) => {
            if (!DROP_RESPONSE_HEADERS.has(k.toLowerCase())) out[k] = v;
          });
          if (nav) state.docStatus = res.status;
          return await route.fulfill({ status: res.status, headers: out, body });
        } catch (e) {
          if (nav) state.navError = (e as Error)?.name === "TimeoutError" || (e as Error)?.name === "AbortError" ? "timeout" : `network: ${String((e as Error)?.message ?? e).slice(0, 160)}`;
          await route.abort("failed").catch(() => {});
        }
      });

      return {
        async render(url): Promise<RenderOutcome> {
          state = newState();
          const page = await context.newPage();
          state.page = page;
          const deadline = Date.now() + io.timeoutMs;
          try {
            try {
              await page.goto(url, { waitUntil: "domcontentloaded", timeout: io.timeoutMs });
            } catch (e) {
              if (state.refused) return { ok: false, kind: "refused", reason: state.refused };
              if (state.navError) return { ok: false, kind: state.navError === "timeout" ? "timeout" : "network", reason: state.navError };
              if (state.docStatus === null && !state.pendingStub) return { ok: false, kind: /timeout/i.test((e as Error).message) ? "timeout" : "error", reason: (e as Error).message.split("\n")[0]!.slice(0, 200) };
            }
            // Settle: follow client-side redirects and hydration until navigation stops or the budget is spent.
            for (;;) {
              const n = state.navs.length;
              const left = deadline - Date.now();
              if (left <= 0) break;
              await page.waitForLoadState("load", { timeout: left }).catch(() => {});
              const quiet = await page.waitForLoadState("networkidle", { timeout: Math.max(1, Math.min(QUIET_MS, deadline - Date.now())) }).then(() => true, () => false);
              // Some pages keep asking for things and never go quiet. They are ready once what they say stops changing.
              if (!quiet) await textSettled(page, deadline);
              if (state.pendingStub) {
                await page.waitForTimeout(25);
                continue;
              }
              if (state.navs.length === n) break;
            }
            if (state.refused) return { ok: false, kind: "refused", reason: state.refused };
            if (state.docStatus === null) return { ok: false, kind: state.navError === "timeout" ? "timeout" : "network", reason: state.navError ?? "no document was delivered" };
            let facts: PageFacts | null = null;
            for (let attempt = 0; attempt < 3 && !facts; attempt++) {
              try {
                facts = (await page.evaluate(COLLECT_FACTS_JS)) as PageFacts;
              } catch (e) {
                // The page navigated while it was read: wait for the new document and read again.
                if (!/context was destroyed|navigat/i.test((e as Error).message)) throw e;
                await page.waitForLoadState("load", { timeout: Math.max(1, deadline - Date.now()) }).catch(() => {});
              }
            }
            if (!facts) return { ok: false, kind: "error", reason: "the page kept navigating while it was read" };
            const finalUrl: string = page.url();
            const redirectChain = state.navs.slice(1);
            if (redirectChain.length && redirectChain[redirectChain.length - 1] !== finalUrl) redirectChain.push(finalUrl);
            if (!redirectChain.length && finalUrl !== url && new URL(finalUrl).href !== new URL(url).href) redirectChain.push(finalUrl);
            const seen = classify(facts, finalUrl);
            // An empty page is the site's fault only when everything it asked for was given to it.
            if (seen.appShellEmpty && state.withheld.size) return { ok: false, kind: "error", reason: `the page stayed empty and uses code from ${[...state.withheld].sort().slice(0, 5).join(", ")}, which the check does not load; whether the page works is not known` };
            return { ok: true, page: { finalUrl, redirectChain, status: state.docStatus, ...seen } };
          } catch (e) {
            return { ok: false, kind: "error", reason: (e as Error).message.split("\n")[0]!.slice(0, 200) };
          } finally {
            state.page = null;
            await page.close().catch(() => {});
          }
        },
        async close() {
          await context.close().catch(() => {});
          await browser.close().catch(() => {});
        },
      };
    },
  };
}

function newState(): { page: any; navs: string[]; hopStatuses: number[]; docStatus: number | null; refused: string | null; navError: string | null; pendingStub: boolean; withheld: Set<string> } {
  return { page: null, navs: [], hopStatuses: [], docStatus: null, refused: null, navError: null, pendingStub: false, withheld: new Set() };
}
