/**
 * Public web emulator for tests and simulation: any number of virtual sites, each with its own robots.txt and pages,
 * served by one handler that dispatches on the request's host (register the handler on the router for every host).
 * Pages can redirect (Location header, as a server would) or answer any status. Plain public files: no
 * authentication, nothing can be written.
 */
import type { EmulatedRequest, EmulatedResponse } from "./router";

export interface WebPage {
  status?: number;
  html?: string;
  contentType?: string;
  /** Redirect target (absolute or relative); status defaults to 301. */
  redirect?: string;
  headers?: Record<string, string>;
}
export interface WebSite {
  robotsTxt: string | null;
  robotsStatus?: number;
  pages: Map<string, WebPage>;
}

export interface WebEmulator {
  host: string;
  handle: (req: EmulatedRequest) => EmulatedResponse;
  sites: Map<string, WebSite>;
  site(host: string, robotsTxt?: string | null): WebSite;
  page(url: string, page: WebPage | string): void;
}

export function createWebEmulator(opts: { now: () => Date; host?: string }): WebEmulator {
  const host = opts.host ?? "web.emulator.local";
  const sites = new Map<string, WebSite>();
  const emu: WebEmulator = {
    host,
    sites,
    site(h, robotsTxt = "User-agent: *\nDisallow:\n") {
      let s = sites.get(h);
      if (!s) {
        s = { robotsTxt, pages: new Map() };
        sites.set(h, s);
      }
      return s;
    },
    page(url, page) {
      const u = new URL(url);
      emu.site(u.host).pages.set(`${u.pathname}${u.search}`, typeof page === "string" ? { html: page } : page);
    },
    handle(req): EmulatedResponse {
      const s = sites.get(req.url.host);
      if (!s) return { status: 404, body: "no such site", headers: { "content-type": "text/plain" } };
      if (req.method !== "GET" && req.method !== "HEAD") return { status: 405, body: "method not allowed", headers: { allow: "GET, HEAD", "content-type": "text/plain" } };
      if (req.url.pathname === "/robots.txt") {
        if (s.robotsTxt === null) return { status: s.robotsStatus ?? 404, body: "not found", headers: { "content-type": "text/plain" } };
        return { status: s.robotsStatus ?? 200, body: s.robotsTxt, headers: { "content-type": "text/plain; charset=utf-8" } };
      }
      const p = s.pages.get(`${req.url.pathname}${req.url.search}`) ?? s.pages.get(req.url.pathname);
      if (!p) return { status: 404, body: "<!doctype html><title>Not found</title><h1>Not found</h1>", headers: { "content-type": "text/html; charset=utf-8" } };
      if (p.redirect) return { status: p.status ?? 301, body: "", headers: { location: p.redirect, ...p.headers } };
      return { status: p.status ?? 200, body: p.html ?? "", headers: { "content-type": p.contentType ?? "text/html; charset=utf-8", ...p.headers } };
    },
  };
  return emu;
}
