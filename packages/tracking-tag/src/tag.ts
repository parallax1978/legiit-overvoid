/**
 * Legiit Overvoid first-party tag (event contract v1). Dependency-free browser code; the release build wraps it in
 * one minified IIFE (packages/tracking-tag/release/overvoid-tag.min.js) for Tag Manager.
 *
 * What it does on each page:
 * - sends one `page_view` when the page is shown (after activation if the page was prerendered);
 * - sends `engagement` with the cumulative visible seconds when the page is hidden or unloaded;
 * - reads consent from `window.overvoidConsent` ("granted" | "denied") if the site sets it, otherwise from Google
 *   consent mode's `analytics_storage` in the dataLayer; anything else is unknown;
 * - only when consent is granted, sets and reads two first-party cookies: a visitor marker (new or returning) and a
 *   session key for the visit. With consent denied it removes them. With consent unknown it neither reads nor writes.
 * No third-party code, no fingerprinting, no personal data: the visitor cookie holds only "1" and is never sent.
 */
import { CAMPAIGN_KEY, CONTRACT_VERSION, COOKIE_SESSION, COOKIE_VISITOR, MAX_URL_CHARS, TAG_DEFAULT_VALUES, type Campaign, type ConsentState, type TagEvent } from "./contract";

export const TAG_VERSION = "1.0.0";

export interface TagConfig {
  /** Absolute URL of the app's event route, for example https://overvoid.example/api/events. */
  endpoint: string;
  sessionTimeoutMinutes?: number;
  visitorCookieDays?: number;
  /** Cookie domain for sites spread over subdomains, for example "legiit.com". Omit for the current host only. */
  cookieDomain?: string;
  /** Other hosts of the same site whose referrals are internal navigation, not arrivals. */
  internalHosts?: string[];
}

export interface OvervoidTagApi {
  version: string;
  /** Call on a single-page-app route change (for example from a Tag Manager History Change trigger). */
  pageView(): void;
  /** Send the current page's engagement now. */
  flush(): void;
}

/** The parts of `window` the tag uses (a real window, or a test double). */
export interface TagWindow {
  document: {
    cookie: string;
    referrer: string;
    visibilityState: string;
    prerendering?: boolean;
    addEventListener(type: string, fn: (e?: any) => void): void;
  };
  location: { href: string; hostname: string; protocol: string };
  navigator: { sendBeacon?: (url: string, data: string) => boolean };
  crypto?: { randomUUID?: () => string; getRandomValues?: (a: Uint8Array) => Uint8Array };
  performance?: { now(): number; getEntriesByType?: (t: string) => Array<{ type?: string }> };
  fetch?: (url: string, init: Record<string, unknown>) => Promise<unknown>;
  addEventListener(type: string, fn: (e?: any) => void): void;
  dataLayer?: ArrayLike<any>;
  overvoidConsent?: unknown;
  overvoid?: OvervoidTagApi;
}

/** Consent for analytics storage: the site's explicit signal first, then Google consent mode, else unknown. */
export function readConsent(win: Pick<TagWindow, "overvoidConsent" | "dataLayer">): ConsentState {
  const explicit = win.overvoidConsent;
  if (explicit === "granted" || explicit === "denied") return explicit;
  let state: ConsentState = "unknown";
  const dl = win.dataLayer;
  if (!dl || typeof dl.length !== "number") return state;
  for (let i = 0; i < dl.length; i++) {
    const e = dl[i];
    // gtag('consent', 'default' | 'update', {...}) pushes an arguments object; the latest applicable entry wins.
    if (!e || typeof e !== "object" || e[0] !== "consent") continue;
    const cmd = e[1];
    const p = e[2];
    if ((cmd !== "default" && cmd !== "update") || !p || typeof p !== "object") continue;
    // A region-specific default applies only to visitors in those regions, which the tag cannot know.
    if (cmd === "default" && p.region) continue;
    if (p.analytics_storage === "granted" || p.analytics_storage === "denied") state = p.analytics_storage;
  }
  return state;
}

export function campaignOf(href: string): Campaign {
  const out: Campaign = {};
  try {
    new URL(href).searchParams.forEach((v, k) => {
      if (CAMPAIGN_KEY.test(k) && !Object.prototype.hasOwnProperty.call(out, k)) out[k] = v.slice(0, MAX_URL_CHARS);
    });
  } catch {
    /* an unparsable URL carries no campaign */
  }
  return out;
}

export function cleanPageUrl(href: string): string {
  try {
    const u = new URL(href);
    u.hash = "";
    return u.href.slice(0, MAX_URL_CHARS);
  } catch {
    return String(href).slice(0, MAX_URL_CHARS);
  }
}

/** Referrer without query or fragment (no search terms or tokens leave the page). */
export function cleanReferrer(ref: string | null | undefined): string | null {
  if (!ref) return null;
  try {
    const u = new URL(ref);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    u.search = "";
    u.hash = "";
    return u.href.slice(0, MAX_URL_CHARS);
  } catch {
    return null;
  }
}

function hostOf(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function isInternalHost(refHost: string | null, host: string, extra: ReadonlyArray<string>): boolean {
  if (!refHost) return false;
  const h = host.toLowerCase();
  if (refHost === h || refHost.endsWith("." + h) || h.endsWith("." + refHost)) return true;
  for (const x of extra) {
    const d = x.toLowerCase().replace(/^\./, "");
    if (d && (refHost === d || refHost.endsWith("." + d))) return true;
  }
  return false;
}

function uuid(win: TagWindow): string | null {
  const c = win.crypto;
  if (!c) return null;
  if (typeof c.randomUUID === "function") return c.randomUUID();
  if (typeof c.getRandomValues !== "function") return null;
  const b = c.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  let s = "";
  for (let i = 0; i < 16; i++) {
    if (i === 4 || i === 6 || i === 8 || i === 10) s += "-";
    s += (b[i]! + 0x100).toString(16).slice(1);
  }
  return s;
}

function getCookie(win: TagWindow, name: string): string | null {
  const all = win.document.cookie ? win.document.cookie.split(/;\s*/) : [];
  for (const part of all) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i) === name) return decodeURIComponent(part.slice(i + 1));
  }
  return null;
}

function writeCookie(win: TagWindow, cfg: TagConfig, name: string, value: string, maxAgeSeconds: number): void {
  let c = name + "=" + encodeURIComponent(value) + "; Max-Age=" + Math.floor(maxAgeSeconds) + "; Path=/; SameSite=Lax";
  if (cfg.cookieDomain) c += "; Domain=" + cfg.cookieDomain;
  if (win.location.protocol === "https:") c += "; Secure";
  win.document.cookie = c;
}

function navigationType(win: TagWindow): string {
  try {
    const entries = win.performance && win.performance.getEntriesByType ? win.performance.getEntriesByType("navigation") : [];
    const t = entries[0] && entries[0].type;
    if (t) return t;
  } catch {
    /* older browsers: treat as a plain navigation */
  }
  return "navigate";
}

interface PageState {
  id: string;
  url: string;
  referrer: string | null;
  campaign: Campaign;
  landing: boolean;
  visibleMs: number;
  visibleSince: number | null;
  sentSeconds: number;
  /** Consent-based evidence fixed at the first consented moment on a landing page. */
  evidence: { session_key: string; visitor: { seen_before: boolean } } | null;
}

export function installTag(win: TagWindow, config: TagConfig | null | undefined): OvervoidTagApi | null {
  if (win.overvoid) return win.overvoid; // Tag Manager may fire the tag more than once
  if (!config || typeof config.endpoint !== "string" || !config.endpoint) return null;
  if (!uuid(win)) return null; // no secure random source: send nothing rather than weak ids
  const cfg = config;
  const doc = win.document;
  const sessionSeconds = (typeof cfg.sessionTimeoutMinutes === "number" ? cfg.sessionTimeoutMinutes : TAG_DEFAULT_VALUES.sessionTimeoutMinutes) * 60;
  const visitorSeconds = (typeof cfg.visitorCookieDays === "number" ? cfg.visitorCookieDays : TAG_DEFAULT_VALUES.visitorCookieDays) * 86400;
  const internal = (cfg.internalHosts || []).concat(cfg.cookieDomain ? [cfg.cookieDomain] : []);
  const clock = (): number => (win.performance && typeof win.performance.now === "function" ? win.performance.now() : Date.now());
  let page: PageState | null = null;

  function send(ev: TagEvent): void {
    const body = JSON.stringify(ev);
    let queued = false;
    try {
      if (typeof win.navigator.sendBeacon === "function") queued = win.navigator.sendBeacon(cfg.endpoint, body);
    } catch {
      queued = false;
    }
    if (queued || typeof win.fetch !== "function") return;
    try {
      win.fetch(cfg.endpoint, { method: "POST", body, keepalive: true, mode: "cors", credentials: "omit", headers: { "Content-Type": "text/plain;charset=UTF-8" } }).catch(() => undefined);
    } catch {
      /* nothing else to try */
    }
  }

  /** Consent state now, and the identifiers it allows for this page. */
  function identity(p: PageState): { consent: ConsentState; session_key?: string; visitor?: { seen_before: boolean } } {
    const consent = readConsent(win);
    if (consent === "denied") {
      if (getCookie(win, COOKIE_VISITOR) !== null) writeCookie(win, cfg, COOKIE_VISITOR, "", 0);
      if (getCookie(win, COOKIE_SESSION) !== null) writeCookie(win, cfg, COOKIE_SESSION, "", 0);
      return { consent };
    }
    if (consent !== "granted") return { consent };
    if (p.landing && !p.evidence) {
      // This page starts a visit: a fresh session key, and the visitor's history as it stood before the visit.
      const seenBefore = getCookie(win, COOKIE_VISITOR) !== null;
      if (!seenBefore) writeCookie(win, cfg, COOKIE_VISITOR, "1", visitorSeconds); // set once, never extended
      p.evidence = { session_key: uuid(win)!, visitor: { seen_before: seenBefore } };
    }
    const key = p.evidence ? p.evidence.session_key : getCookie(win, COOKIE_SESSION);
    if (!key) return { consent };
    writeCookie(win, cfg, COOKIE_SESSION, key, sessionSeconds); // activity keeps the visit's session alive
    return p.evidence ? { consent, session_key: key, visitor: p.evidence.visitor } : { consent, session_key: key };
  }

  function startVisible(): void {
    if (page && page.visibleSince === null && doc.visibilityState === "visible") page.visibleSince = clock();
  }

  function stopVisible(): void {
    if (page && page.visibleSince !== null) {
      page.visibleMs += Math.max(0, clock() - page.visibleSince);
      page.visibleSince = null;
    }
  }

  function flush(): void {
    const p = page;
    if (!p) return;
    stopVisible();
    const seconds = Math.round(p.visibleMs / 100) / 10;
    if (seconds > p.sentSeconds) {
      p.sentSeconds = seconds;
      const id = uuid(win);
      if (id) send({ v: CONTRACT_VERSION, event_id: id, type: "engagement", source: "tag", occurred_at: new Date().toISOString(), page_url: p.url, referrer: p.referrer, campaign: p.campaign, tag_version: TAG_VERSION, page_event_id: p.id, engaged_seconds: seconds, ...identity(p) });
    }
    startVisible();
  }

  function pageView(): void {
    const previous = page;
    if (previous) flush(); // a route change in a single-page app ends the previous virtual page
    const id = uuid(win);
    if (!id) return;
    const href = win.location.href;
    let referrer: string | null;
    let landing: boolean;
    if (previous) {
      referrer = cleanReferrer(previous.url);
      landing = false;
    } else {
      referrer = cleanReferrer(doc.referrer);
      const nav = navigationType(win);
      landing = (nav === "navigate" || nav === "prerender") && !isInternalHost(hostOf(referrer), win.location.hostname, internal);
    }
    const p: PageState = { id, url: cleanPageUrl(href), referrer, campaign: campaignOf(href), landing, visibleMs: 0, visibleSince: null, sentSeconds: 0, evidence: null };
    page = p;
    send({ v: CONTRACT_VERSION, event_id: id, type: "page_view", source: "tag", occurred_at: new Date().toISOString(), page_url: p.url, referrer: p.referrer, campaign: p.campaign, tag_version: TAG_VERSION, landing, ...identity(p) });
    startVisible();
  }

  const api: OvervoidTagApi = { version: TAG_VERSION, pageView, flush };
  win.overvoid = api;

  doc.addEventListener("visibilitychange", () => {
    if (doc.visibilityState === "hidden") flush();
    else startVisible();
  });
  win.addEventListener("pagehide", () => flush());
  win.addEventListener("pageshow", (e?: { persisted?: boolean }) => {
    if (e && e.persisted) startVisible(); // restored from the back/forward cache: the same page continues
  });

  if (doc.prerendering) {
    // A prerendered page is counted only once the visitor actually opens it.
    doc.addEventListener("prerenderingchange", () => pageView());
  } else {
    pageView();
  }
  return api;
}
