/**
 * A minimal browser for running the tag's release file (one IIFE) unchanged: a cookie jar shared across page loads,
 * a dataLayer, visibility and page lifecycle events, prerendering, navigation type, and sendBeacon captured.
 * Each `open` is a fresh page (a new script realm), as a real page load is.
 */
import vm from "node:vm";
import { randomUUID, getRandomValues } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

export const RELEASE_TAG = path.resolve(import.meta.dirname, "../../packages/tracking-tag/release/overvoid-tag.min.js");

export interface Beacon {
  url: string;
  body: any;
}

type Listener = (e?: any) => void;

export class FakeBrowser {
  /** Milliseconds since the browser started: drives performance.now() and cookie expiry. */
  t = 0;
  cookies = new Map<string, { value: string; expiresAt: number }>();
  cookieWrites: string[] = [];
  beacons: Beacon[] = [];
  constructor(
    public endpoint = "https://overvoid.example/api/events",
    readonly code = readFileSync(RELEASE_TAG, "utf8"),
  ) {}

  advance(seconds: number): void {
    this.t += seconds * 1000;
  }

  cookieHeader(): string {
    const out: string[] = [];
    for (const [k, v] of this.cookies) if (v.expiresAt > this.t) out.push(`${k}=${v.value}`);
    return out.join("; ");
  }

  writeCookie(s: string): void {
    this.cookieWrites.push(s);
    const [pair, ...attrs] = s.split(/;\s*/);
    const i = pair!.indexOf("=");
    const name = pair!.slice(0, i);
    const value = pair!.slice(i + 1);
    const maxAge = attrs.find((a) => /^max-age=/i.test(a));
    const seconds = maxAge ? Number(maxAge.split("=")[1]) : Infinity;
    if (seconds <= 0) this.cookies.delete(name);
    else this.cookies.set(name, { value, expiresAt: this.t + seconds * 1000 });
  }

  /** Load a page with the tag. `consent` sets window.overvoidConsent; `dataLayer` entries are gtag argument lists. */
  open(url: string, opts: { referrer?: string; navType?: string; prerendering?: boolean; consent?: string; dataLayer?: unknown[][]; config?: Record<string, unknown> } = {}): FakePage {
    return new FakePage(this, url, opts);
  }

  /** Beacons sent so far, parsed, optionally of one type. */
  events(type?: string): any[] {
    return this.beacons.map((b) => b.body).filter((e) => !type || e.type === type);
  }
}

/** gtag() pushes an arguments object, not an array; reproduce that shape. */
function gtagArgs(list: unknown[]): unknown {
  return (function (..._a: unknown[]) {
    // eslint-disable-next-line prefer-rest-params
    return arguments;
  })(...list);
}

export class FakePage {
  private docListeners = new Map<string, Listener[]>();
  private winListeners = new Map<string, Listener[]>();
  readonly window: Record<string, any>;
  readonly document: Record<string, any>;

  constructor(
    private browser: FakeBrowser,
    url: string,
    opts: { referrer?: string; navType?: string; prerendering?: boolean; consent?: string; dataLayer?: unknown[][]; config?: Record<string, unknown> },
  ) {
    const u = new URL(url);
    const b = browser;
    const doc: Record<string, any> = {
      referrer: opts.referrer ?? "",
      visibilityState: opts.prerendering ? "hidden" : "visible",
      prerendering: !!opts.prerendering,
      currentScript: null,
      addEventListener: (type: string, fn: Listener) => this.docListeners.set(type, [...(this.docListeners.get(type) ?? []), fn]),
    };
    Object.defineProperty(doc, "cookie", {
      get: () => b.cookieHeader(),
      set: (s: string) => {
        b.writeCookie(s);
      },
    });
    const win: Record<string, any> = {
      document: doc,
      location: { href: u.href, hostname: u.hostname, protocol: u.protocol },
      navigator: {
        sendBeacon: (to: string, data: string) => {
          b.beacons.push({ url: to, body: JSON.parse(data) });
          return true;
        },
      },
      crypto: { randomUUID, getRandomValues: (a: Uint8Array<ArrayBuffer>) => getRandomValues(a) },
      performance: { now: () => b.t, getEntriesByType: (t: string) => (t === "navigation" ? [{ type: opts.navType ?? "navigate" }] : []) },
      addEventListener: (type: string, fn: Listener) => this.winListeners.set(type, [...(this.winListeners.get(type) ?? []), fn]),
      dataLayer: (opts.dataLayer ?? []).map(gtagArgs),
      overvoidTagConfig: { endpoint: b.endpoint, ...opts.config },
      URL,
      URLSearchParams,
    };
    if (opts.consent !== undefined) win.overvoidConsent = opts.consent;
    win.window = win;
    this.window = win;
    this.document = doc;
    const ctx = vm.createContext(win);
    vm.runInContext(b.code, ctx);
  }

  private fire(target: "doc" | "win", type: string, e?: unknown): void {
    for (const fn of (target === "doc" ? this.docListeners : this.winListeners).get(type) ?? []) fn(e);
  }

  /** The site's consent banner reports a choice (gtag('consent', 'update', ...)). */
  consentUpdate(analytics_storage: "granted" | "denied"): void {
    this.window.dataLayer.push(gtagArgs(["consent", "update", { analytics_storage }]));
  }

  hide(): void {
    this.document.visibilityState = "hidden";
    this.fire("doc", "visibilitychange");
  }

  show(): void {
    this.document.visibilityState = "visible";
    this.fire("doc", "visibilitychange");
  }

  activate(): void {
    this.document.prerendering = false;
    this.document.visibilityState = "visible";
    this.fire("doc", "prerenderingchange");
  }

  /** Stay `seconds` on the page, then leave it (hidden, then pagehide). */
  leaveAfter(seconds: number): void {
    this.browser.advance(seconds);
    this.hide();
    this.fire("win", "pagehide", { persisted: false });
  }
}
